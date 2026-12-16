import Foundation
import XCTest

@testable import HostCore

/// KD-63 in the desktop application: the owner window sets this computer's Host's remote access
/// (on its network, from outside, by a relay), verified only, each change sent once and read back
/// by its request ID; the App window lists nearby Hosts through a port the application gives, and
/// its transport takes a relay only of the form the iOS module takes.
final class OwnerRemoteAccessTests: XCTestCase {
    private let change: String = "cmVtb3RlLWNoYW5nZS0wMD"  // 22 base64url characters

    private func recovery(_ host: FakeHost, _ session: OwnerSession = OwnerSession()) -> Recovery {
        let api = HostAPI(transport: host)
        return Recovery(api: { api }, session: session, authenticator: FakeAuthenticator(.verified))
    }

    func testNothingIsReadOrChangedUntilVerifiedNorOnceItLapsed() async {
        let host = FakeHost()
        let clock = TestClock()
        let recovery = recovery(host, OwnerSession(lasts: 60, now: { clock.now }))
        let read = await recovery.remote(host: hostA, requestId: nil, baseRevision: nil)
        let changed = await recovery.changeRemote(host: hostA, nearby: true, outside: false, relay: false, baseRevision: 0, requestId: change)
        XCTAssertEqual(read["outcome"] as? String, "not_verified")
        XCTAssertEqual(changed["outcome"] as? String, "not_verified")
        XCTAssertTrue(host.sent.isEmpty)
        _ = await recovery.verify()
        clock.now = clock.now.addingTimeInterval(61)
        let lapsed = await recovery.changeRemote(host: hostA, nearby: true, outside: false, relay: false, baseRevision: 0, requestId: change)
        XCTAssertEqual(lapsed["outcome"] as? String, "not_verified")
        XCTAssertTrue(host.sent.isEmpty)
    }

    func testAChangeIsSentOnceWholeAndReadBackByItsRequestNeverSentAgain() async throws {
        let host = FakeHost()
        let recovery = recovery(host)
        _ = await recovery.verify()
        host.answers["PUT /api/remote/setting"] = .some(nil) // Its answer lost
        let lost = await recovery.changeRemote(host: hostA, nearby: true, outside: false, relay: true, baseRevision: 3, requestId: change)
        XCTAssertEqual(lost["outcome"] as? String, "unknown")
        XCTAssertEqual(host.sent.map { "\($0.method) \($0.path)" }, ["PUT /api/remote/setting"])
        let body = try XCTUnwrap(host.sent[0].body.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? JSONObject })
        XCTAssertEqual(body["nearby"] as? Bool, true)
        XCTAssertEqual(body["outside"] as? Bool, false)
        XCTAssertEqual(body["relay"] as? Bool, true)
        XCTAssertEqual(body["base_revision"] as? Int, 3)
        XCTAssertEqual(body["request_id"] as? String, change)

        // Read back by its request: the setting asked with it, and the status; nothing sent again.
        let query = "/api/remote/setting?request_id=\(change)&base_revision=3"
        host.answers["GET \(query)"] = (200, ["setting": ["revision": 4], "request": ["state": "applied"]])
        host.answers["GET /api/remote/status"] = (200, ["state": "off", "nearby": ["state": "announced"]])
        let read = await recovery.remote(host: hostA, requestId: change, baseRevision: 3)
        XCTAssertEqual(read["outcome"] as? String, "done")
        XCTAssertEqual(((read["setting"] as? JSONObject)?["request"] as? JSONObject)?["state"] as? String, "applied")
        XCTAssertEqual(((read["status"] as? JSONObject)?["nearby"] as? JSONObject)?["state"] as? String, "announced")
        XCTAssertEqual(host.sent.map(\.path), ["/api/remote/setting", query, "/api/remote/status"])
        XCTAssertEqual(host.sent.filter { $0.method == "PUT" }.count, 1)
        XCTAssertEqual(Set(host.sent.compactMap(\.host)), [hostA])
    }

    func testAnotherHostRefusesHavingDoneNothingARefusalIsItsCode() async {
        let host = FakeHost()
        let recovery = recovery(host)
        _ = await recovery.verify()
        let other = String(repeating: "b", count: 32)
        let elsewhere = await recovery.changeRemote(host: other, nearby: true, outside: true, relay: false, baseRevision: 0, requestId: change)
        XCTAssertEqual(elsewhere["code"] as? String, "other_host")
        let read = await recovery.remote(host: other, requestId: nil, baseRevision: nil)
        XCTAssertEqual(read["code"] as? String, "other_host")
        XCTAssertTrue(host.sent.isEmpty)
        host.answers["PUT /api/remote/setting"] = (409, ["error": ["code": "revision_conflict", "message": "", "details": NSNull()]])
        let conflict = await recovery.changeRemote(host: hostA, nearby: false, outside: false, relay: false, baseRevision: 0, requestId: change)
        XCTAssertEqual(conflict["outcome"] as? String, "refused")
        XCTAssertEqual(conflict["code"] as? String, "revision_conflict")
    }

    func testTheBridgeTakesTheChangesArgumentsAsTheySayNothingElse() async throws {
        let host = FakeHost()
        let api = HostAPI(transport: host)
        let keeper = DecisionKeeper(file: nil)
        let auth = FakeAuthenticator()
        let bridge = BridgeRouter(
            context: BridgeContext(api: { api }, host: { [:] }, service: { _ in [:] }, openApp: {}, close: {}),
            flow: DecisionFlow(api: { api }, keeper: keeper, authenticator: auth, phase: { _, _ in }),
            keeper: keeper,
            recovery: Recovery(api: { api }, session: OwnerSession(), authenticator: auth),
            authenticator: auth
        )
        let whole: JSONObject = ["hostId": hostA, "nearby": true, "outside": false, "relay": false, "baseRevision": 0, "requestId": change]
        var wrong: [JSONObject] = [
            ["op": "remote", "args": [:]],
            ["op": "remote", "args": ["hostId": "not-a-host-id"]],
            ["op": "remote", "args": ["hostId": hostA, "requestId": change]], // Both or neither
            ["op": "remote", "args": ["hostId": hostA, "baseRevision": 2]],
            ["op": "remote", "args": ["hostId": hostA, "requestId": "short", "baseRevision": 2]],
            ["op": "remote", "args": ["hostId": hostA, "requestId": change, "baseRevision": -1]],
        ]
        for name in ["hostId", "nearby", "outside", "relay", "baseRevision", "requestId"] {
            var missing = whole
            missing[name] = nil
            wrong.append(["op": "changeRemote", "args": missing])
        }
        for (name, value) in [("nearby", "true"), ("relay", 1), ("baseRevision", "0"), ("baseRevision", 1.5), ("requestId", "../x")] as [(String, Any)] {
            var changed = whole
            changed[name] = value
            wrong.append(["op": "changeRemote", "args": changed])
        }
        for message in wrong {
            do {
                _ = try await bridge.handle(message)
                XCTFail("\(message)")
            } catch BridgeError.invalid {}
        }
        XCTAssertTrue(host.sent.isEmpty)
        // Well formed, never verified: nothing sent.
        let answer = try await bridge.handle(["op": "changeRemote", "args": whole]) as? JSONObject
        XCTAssertEqual(answer?["outcome"] as? String, "not_verified")
        XCTAssertTrue(host.sent.isEmpty)
    }
}

/// A browse as a test sees it: each call kept.
final class FakeNearbyPort: NearbyPort, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var calls: [String] = []
    func browse(id: String) { lock.withLock { calls.append("browse \(id)") } }
    func end(id: String) { lock.withLock { calls.append("end \(id)") } }
}

final class AppNearbyTests: XCTestCase {
    private func router(nearby: NearbyPort?, transport: FakeTransportPort = FakeTransportPort()) -> AppBridgeRouter {
        let link = LocalLink(transport: { nil })
        return AppBridgeRouter(context: AppBridgeContext(
            transport: transport, crypto: FakeCrypto(), records: RecordFile(file: temporaryFile("records.json")),
            secrets: MemoryVault(), link: link, service: { _ in [:] }, devicesAndAccess: {}, nearby: nearby))
    }

    func testABrowseIsTheApplicationsToRunNoneWithoutItAnIDAsSaid() async throws {
        do {
            _ = try await router(nearby: nil).handle(["op": "nearby.browse", "args": ["id": "b1"]])
            XCTFail("unsupported")
        } catch BridgeError.unsupported {}
        let port = FakeNearbyPort()
        let bridge = router(nearby: port)
        _ = try await bridge.handle(["op": "nearby.browse", "args": ["id": "b1"]])
        _ = try await bridge.handle(["op": "nearby.end", "args": ["id": "b1"]])
        for args in [[:], ["id": "../x y"], ["id": 1]] as [JSONObject] {
            do {
                _ = try await bridge.handle(["op": "nearby.browse", "args": args])
                XCTFail("\(args)")
            } catch BridgeError.invalid {}
        }
        XCTAssertEqual(port.calls, ["browse b1", "end b1"])
    }

    func testARelayIsTakenOnlyOfTheFormTheIOSModuleTakes() async throws {
        let transport = FakeTransportPort()
        let bridge = router(nearby: nil, transport: transport)
        let base: JSONObject = ["method": "GET", "url": "https://\(hostA).relay.invalid/hello", "headers": [:] as [String: String], "timeoutMs": 5_000.0, "pin": "k"]
        var relayed = base
        relayed["relay"] = ["host": "relay.example.org", "port": 443] as JSONObject
        _ = try await bridge.handle(["op": "transport.send", "args": ["owner": "o1", "id": "x1", "request": relayed]])
        var direct = base
        direct["relay"] = NSNull()
        _ = try await bridge.handle(["op": "transport.send", "args": ["owner": "o1", "id": "x2", "request": direct]])
        XCTAssertEqual(transport.requests.count, 2)
        let wrong: [Any] = [
            ["host": "relay.example.org"], ["host": "", "port": 443], ["host": "relay.example.org", "port": 0],
            ["host": "relay.example.org", "port": 70_000], ["host": "relay.example.org", "port": 443, "token": "x"], "relay.example.org:443",
        ]
        for relay in wrong {
            var request = base
            request["relay"] = relay
            do {
                _ = try await bridge.handle(["op": "transport.send", "args": ["owner": "o1", "id": "x3", "request": request]])
                XCTFail("\(relay)")
            } catch BridgeError.invalid {}
        }
        XCTAssertEqual(transport.requests.count, 2)
    }
}
