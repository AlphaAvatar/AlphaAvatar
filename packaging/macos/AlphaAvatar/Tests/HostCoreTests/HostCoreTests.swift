import Foundation
import XCTest
@testable import HostCore
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

final class TransportTests: XCTestCase {
    func testAnAnswerIsReadByItsLengthOrItsChunks() throws {
        let plain = try HTTPResponse.parse(Data("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}extra".utf8))
        XCTAssertEqual(plain, HTTPResponse(status: 200, body: Data("{}".utf8)))
        let chunked = try HTTPResponse.parse(Data("HTTP/1.1 409 Conflict\r\nTransfer-Encoding: chunked\r\n\r\n3\r\n{\"a\r\n2\r\n\"}\r\n0\r\n\r\n".utf8))
        XCTAssertEqual(chunked.status, 409)
        XCTAssertEqual(String(data: chunked.body, encoding: .utf8), "{\"a\"}")
        XCTAssertThrowsError(try HTTPResponse.parse(Data("not http".utf8)))
    }

    func testEveryChangeIsJSONAndEveryRequestCarriesItsVersions() {
        let transport = UnixSocketTransport(socketPath: "/tmp/none", version: "0.7.0", protocolRevision: "abc")
        let post = String(data: transport.request("POST", "/api/pairing/local/open", body: nil), encoding: .utf8)!
        XCTAssertTrue(post.hasPrefix("POST /api/pairing/local/open HTTP/1.1\r\n"))
        XCTAssertTrue(post.contains("AlphaAvatar-Version: 0.7.0\r\nAlphaAvatar-Protocol: abc\r\n"))
        XCTAssertTrue(post.hasSuffix("Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"))
        let get = String(data: transport.request("GET", "/api/pairing", body: nil), encoding: .utf8)!
        XCTAssertFalse(get.contains("Content-Length"))
    }

    func testItTalksHTTPOverTheLocalSocket() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("hc-\(UInt32.random(in: 0...UInt32.max))")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let path = directory.appendingPathComponent("s").path
        let server = try OneShotServer(path: path, answer: "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\n\r\n{\"ok\":true}")
        let transport = UnixSocketTransport(socketPath: path, version: "0.7.0", protocolRevision: "abc", timeout: 5)
        let answer = try await transport.send("PUT", "/api/pairing/local/window", body: Data("{\"shown\":true}".utf8))
        XCTAssertEqual(answer.status, 200)
        XCTAssertEqual(String(data: answer.body, encoding: .utf8), "{\"ok\":true}")
        XCTAssertTrue(server.received().contains("{\"shown\":true}"))
        do {
            _ = try await UnixSocketTransport(socketPath: directory.appendingPathComponent("none").path, version: "v", protocolRevision: "p").send("GET", "/hello", body: nil)
            XCTFail("no socket: no answer")
        } catch let error as TransportError {
            guard case .unreachable = error else { return XCTFail("\(error)") }
        }
    }
}

final class BindingTests: XCTestCase {
    let read = RequestFacts(["id": requestId, "kind": "local", "state": "pending", "device_name": "Family browser", "comparison_code": "714206", "credential_sha256": String(repeating: "a", count: 64), "scopes": ["pair", "manage"]])!

    func testOnlyTheSameRequestStillToDecideIsApproved() {
        XCTAssertNil(Binding.refusal(requestId, shown: shown, read: read))
        XCTAssertEqual(Binding.refusal(requestId, shown: shown, read: nil), "not_found")
        var other = read.raw
        other["comparison_code"] = "130572"
        XCTAssertEqual(Binding.refusal(requestId, shown: shown, read: RequestFacts(other)), "pairing_mismatch")
        other = read.raw
        other["credential_sha256"] = String(repeating: "b", count: 64)
        XCTAssertEqual(Binding.refusal(requestId, shown: shown, read: RequestFacts(other)), "pairing_mismatch")
        other = read.raw
        other["scopes"] = ["manage"]
        XCTAssertEqual(Binding.refusal(requestId, shown: shown, read: RequestFacts(other)), "pairing_mismatch")
        other = read.raw
        other["state"] = "approved"
        XCTAssertEqual(Binding.refusal(requestId, shown: shown, read: RequestFacts(other)), "pairing_decided")
        other = read.raw
        other["kind"] = "invitation" // Another device's, invited: decided here too
        XCTAssertNil(Binding.refusal(requestId, shown: shown, read: RequestFacts(other)))
        other["kind"] = "unknown_kind"
        XCTAssertEqual(Binding.refusal(requestId, shown: shown, read: RequestFacts(other)), "pairing_mismatch")
    }

    func testThePromptSaysWhoAsksTheCodeAndWhatItGrants() {
        XCTAssertEqual(Binding.reason(read), "approve “Family browser” (code 714 206) to manage device access and manage this Host")
    }
}

final class KeeperTests: XCTestCase {
    func testOneAtATimeWrittenBeforeItIsSentAndFoundAgainAsUnknown() async throws {
        let file = temporaryFile("decision.json")
        let keeper = DecisionKeeper(file: file)
        let began = await keeper.begin(.approve, hostId: hostA, requestId: requestId, credentialSha256: shown.credentialSha256, request: ["id": requestId])
        XCTAssertTrue(began)
        let second = await keeper.begin(.reject, hostId: hostA, requestId: requestId, credentialSha256: shown.credentialSha256, request: [:])
        XCTAssertFalse(second)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path)) // Not before recording
        try await keeper.recording()
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))

        // The application stopped while it was recorded: found again, as unknown.
        let restarted = DecisionKeeper(file: file)
        let found = await restarted.held()
        XCTAssertEqual(found?.phase, .unknown)
        XCTAssertEqual(found?.requestId, requestId)
        let outcome = await restarted.outcome()
        XCTAssertEqual(outcome, .unknown)
        await restarted.settle("another-request-id-0000", hostId: hostA)
        let kept = await restarted.held()
        XCTAssertNotNil(kept)
        await restarted.settle(requestId, hostId: hostA)
        let gone = await restarted.held()
        XCTAssertNil(gone)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    }

    func testAnOutcomeKnownLetsItGoAndWakesWhoWaits() async throws {
        let keeper = DecisionKeeper(file: nil)
        _ = await keeper.begin(.approve, hostId: hostA, requestId: requestId, credentialSha256: shown.credentialSha256, request: [:])
        async let waited = keeper.outcome()
        try await Task.sleep(nanoseconds: 50_000_000)
        await keeper.finish(.approved(deviceId: "d1"))
        let outcome = await waited
        XCTAssertEqual(outcome, .approved(deviceId: "d1"))
        let held = await keeper.held()
        XCTAssertNil(held)
    }
}

final class DecisionFlowTests: XCTestCase {
    func flow(_ host: FakeHost, _ auth: FakeAuthenticator, file: URL? = nil) -> (DecisionFlow, DecisionKeeper) {
        let keeper = DecisionKeeper(file: file)
        let api = HostAPI(transport: host)
        return (DecisionFlow(api: { api }, keeper: keeper, authenticator: auth, phase: { _, _ in }), keeper)
    }

    func testApprovesTheRequestShownNamingItAfterTheSystemVerified() async throws {
        let host = FakeHost()
        let auth = FakeAuthenticator(.verified)
        let (flow, keeper) = flow(host, auth)
        let outcome = await flow.approve(requestId, shown: shown, host: hostA)
        XCTAssertEqual(outcome, .approved(deviceId: "d1"))
        XCTAssertEqual(auth.reasons.count, 1)
        XCTAssertEqual(host.decisions.count, 1)
        let body = try JSONSerialization.jsonObject(with: Data(host.decisions[0].body!.utf8)) as! JSONObject
        XCTAssertEqual(body["comparison_code"] as? String, "714206")
        XCTAssertEqual(body["credential_sha256"] as? String, shown.credentialSha256)
        XCTAssertEqual(host.reads, 2) // Read before and after the system's prompt
        let held = await keeper.held()
        XCTAssertNil(held)
    }

    func testCancelledOrFailedAuthenticationDecidesNothing() async {
        for (result, outcome) in [(AuthResult.canceled, Outcome.canceled), (.failed, .notVerified)] {
            let host = FakeHost()
            let (flow, keeper) = flow(host, FakeAuthenticator(result))
            let decided = await flow.approve(requestId, shown: shown, host: hostA)
            XCTAssertEqual(decided, outcome)
            XCTAssertTrue(host.decisions.isEmpty)
            let held = await keeper.held()
            XCTAssertNil(held)
        }
    }

    func testARequestChangedWhileTheSystemVerifiedIsNotApproved() async {
        let host = FakeHost()
        let auth = FakeAuthenticator(.verified)
        auth.during = { host.request["comparison_code"] = "130572" }
        let (changing, _) = flow(host, auth)
        let decided = await changing.approve(requestId, shown: shown, host: hostA)
        XCTAssertEqual(decided, .refused("pairing_mismatch"))
        XCTAssertTrue(host.decisions.isEmpty)

        let shownOther = FakeHost()
        shownOther.request["scopes"] = ["manage"] // Not what the page showed
        let (other, _) = flow(shownOther, FakeAuthenticator(.verified))
        let refused = await other.approve(requestId, shown: shown, host: hostA)
        XCTAssertEqual(refused, .refused("pairing_mismatch"))
        XCTAssertTrue(shownOther.decisions.isEmpty)
    }

    func testNoAnswerToTheDecisionIsUnknownKeptAndNoneBegunBesideIt() async {
        let host = FakeHost()
        host.decide = nil // The exchange broke after it was sent
        let file = temporaryFile("decision.json")
        let (flow, keeper) = flow(host, FakeAuthenticator(.verified), file: file)
        let decided = await flow.approve(requestId, shown: shown, host: hostA)
        XCTAssertEqual(decided, .unknown)
        let held = await keeper.held()
        XCTAssertEqual(held?.phase, .unknown)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        let again = await flow.approve(requestId, shown: shown, host: hostA)
        XCTAssertEqual(again, .busy)
        let rejected = await flow.reject(requestId, host: hostA)
        XCTAssertEqual(rejected, .busy)
        XCTAssertEqual(host.decisions.count, 1) // Never sent again
    }

    func testTheHostsRefusalIsSaidAsItsCode() async {
        let host = FakeHost()
        host.decide = (409, ["error": ["code": "pairing_mismatch", "message": "", "details": [:]]])
        let (flow, keeper) = flow(host, FakeAuthenticator(.verified))
        let decided = await flow.approve(requestId, shown: shown, host: hostA)
        XCTAssertEqual(decided, .refused("pairing_mismatch"))
        let held = await keeper.held()
        XCTAssertNil(held)
    }

    func testRejectingRecordsTheRejectionOnly() async {
        let host = FakeHost()
        host.decide = (200, ["request": [:]])
        let auth = FakeAuthenticator(.verified)
        let (flow, _) = flow(host, auth)
        let decided = await flow.reject(requestId, host: hostA)
        XCTAssertEqual(decided, .rejected)
        XCTAssertTrue(host.decisions[0].path.hasSuffix("/reject"))
        XCTAssertTrue(auth.reasons.isEmpty)
    }
}

final class RecoveryTests: XCTestCase {
    func testNothingIsOpenedUntilVerifiedNorOnceItLapsed() async {
        let host = FakeHost()
        let api = HostAPI(transport: host)
        let clock = TestClock()
        let session = OwnerSession(lasts: 60, now: { clock.now })
        let auth = FakeAuthenticator(.canceled)
        let recovery = Recovery(api: { api }, session: session, authenticator: auth)
        let locked = await recovery.change(open: true, operation: "b3Blbi1vcGVyYXRpb24tMQ", host: hostA)
        XCTAssertEqual(locked["outcome"] as? String, "not_verified")
        let canceled = await recovery.verify()
        XCTAssertEqual(canceled, "canceled")
        auth.result = .verified
        let verified = await recovery.verify()
        XCTAssertEqual(verified, "verified")
        let opened = await recovery.change(open: true, operation: "b3Blbi1vcGVyYXRpb24tMQ", host: hostA)
        XCTAssertEqual(opened["outcome"] as? String, "done")
        XCTAssertEqual(host.sent.last?.path, "/api/pairing/local/open")
        clock.now = clock.now.addingTimeInterval(61)
        let lapsed = await recovery.change(open: false, operation: "Y2xvc2Utb3BlcmF0aW9uLQ", host: hostA)
        XCTAssertEqual(lapsed["outcome"] as? String, "not_verified")
    }

    func testEachChangeIsSentAsTheOperationThePageNamedAndReadByIt() async throws {
        let host = FakeHost()
        let api = HostAPI(transport: host)
        let session = OwnerSession()
        let recovery = Recovery(api: { api }, session: session, authenticator: FakeAuthenticator(.verified))
        _ = await recovery.verify()
        let operation = "b3Blbi1vcGVyYXRpb24tMQ"
        host.answers["POST /api/pairing/local/open"] = .some(nil) // The answer lost
        let lost = await recovery.change(open: true, operation: operation, host: hostA)
        XCTAssertEqual(lost["outcome"] as? String, "unknown")
        let sentBody = try XCTUnwrap(host.sent.last?.body)
        XCTAssertTrue(sentBody.contains(operation)) // Sent under the page's ID

        host.answers["GET /api/pairing/local/operations/\(operation)"] = (200, ["operation": operation, "kind": "open", "state": "pending", "window": NSNull(), "request": NSNull()])
        let pending = try await recovery.operation(operation, host: hostA) as? JSONObject
        XCTAssertEqual(pending?["state"] as? String, "pending")
        host.answers["GET /api/pairing/local/operations/\(operation)"] = (404, ["error": ["code": "not_found", "message": "no", "details": NSNull()]])
        let unknown = try await recovery.operation(operation, host: hostA)
        XCTAssertTrue(unknown is NSNull) // The Host knows none: said so, never "nothing happened"
        host.answers["GET /api/pairing/local/operations/\(operation)"] = .some(nil)
        do {
            _ = try await recovery.operation(operation, host: hostA)
            XCTFail("unreadable")
        } catch {}
    }
}

final class OwnerAccessTests: XCTestCase {
    func recovery(_ host: FakeHost, _ session: OwnerSession = OwnerSession()) -> Recovery {
        let api = HostAPI(transport: host)
        return Recovery(api: { api }, session: session, authenticator: FakeAuthenticator(.verified))
    }

    func testNoInvitationNorRevocationUntilVerifiedNorOnceItLapsed() async {
        let host = FakeHost()
        let clock = TestClock()
        let recovery = recovery(host, OwnerSession(lasts: 60, now: { clock.now }))
        let invited = await recovery.invite(host: hostA, operation: "Y29kZS1vcGVyYXRpb24tMQ", replaces: nil)
        let revoked = await recovery.revoke("0123456789abcdef", host: hostA)
        XCTAssertEqual(invited["outcome"] as? String, "not_verified")
        XCTAssertEqual(revoked["outcome"] as? String, "not_verified")
        XCTAssertTrue(host.sent.isEmpty)
        _ = await recovery.verify()
        clock.now = clock.now.addingTimeInterval(61)
        let lapsed = await recovery.invite(host: hostA, operation: "Y29kZS1vcGVyYXRpb24tMQ", replaces: nil)
        XCTAssertEqual(lapsed["outcome"] as? String, "not_verified")
        XCTAssertTrue(host.sent.isEmpty)
    }

    /// Review of 69161a32, item 1: the device list is a protected review. Never verified, the
    /// verification cancelled or failed, or lapsed: nothing is read from the Host, and the page
    /// is told which (never verified, or lapsed since).
    func testTheDeviceListIsReadOnlyWhileVerifiedNothingSentOtherwise() async throws {
        let host = FakeHost()
        let clock = TestClock()
        let auth = FakeAuthenticator(.canceled)
        let api = HostAPI(transport: host)
        let recovery = Recovery(api: { api }, session: OwnerSession(lasts: 60, now: { clock.now }), authenticator: auth)
        host.answers["GET /api/devices"] = (200, ["devices": [] as [JSONObject]])
        let never = try await recovery.devices(host: hostA) as? JSONObject
        XCTAssertEqual(never?["outcome"] as? String, "not_verified")
        XCTAssertEqual(never?["lapsed"] as? Bool, false)
        _ = await recovery.verify() // Cancelled
        auth.result = .failed
        _ = await recovery.verify() // Failed
        let refused = try await recovery.devices(host: hostA) as? JSONObject
        XCTAssertEqual(refused?["lapsed"] as? Bool, false)
        XCTAssertTrue(host.sent.isEmpty)
        auth.result = .verified
        _ = await recovery.verify()
        let read = try await recovery.devices(host: hostA) as? JSONObject
        XCTAssertNotNil(read?["devices"])
        XCTAssertEqual(host.sent.map(\.path), ["/api/devices"])
        clock.now = clock.now.addingTimeInterval(61)
        let lapsed = try await recovery.devices(host: hostA) as? JSONObject
        XCTAssertEqual(lapsed?["outcome"] as? String, "not_verified")
        XCTAssertEqual(lapsed?["lapsed"] as? Bool, true)
        XCTAssertEqual(host.sent.count, 1)
    }

    func testEachIsSentOnceToTheHostItNamesItsAnswerKept() async throws {
        let host = FakeHost()
        let recovery = recovery(host)
        _ = await recovery.verify()
        host.answers["POST /api/pairing/codes"] = (201, ["code": "ABCD2345", "generation": "0123456789abcdef"])
        let invited = await recovery.invite(host: hostA, operation: "Y29kZS1vcGVyYXRpb24tMQ", replaces: nil)
        XCTAssertEqual(invited["outcome"] as? String, "done")
        XCTAssertEqual((invited["answer"] as? JSONObject)?["code"] as? String, "ABCD2345")
        host.answers["DELETE /api/devices/0123456789abcdef"] = (200, ["device": ["id": "0123456789abcdef"]])
        let revoked = await recovery.revoke("0123456789abcdef", host: hostA)
        XCTAssertEqual(revoked["outcome"] as? String, "done")
        XCTAssertEqual(host.sent.map { "\($0.method) \($0.path)" }, ["POST /api/pairing/codes", "DELETE /api/devices/0123456789abcdef"])
        XCTAssertEqual(host.sent.map(\.host), [hostA, hostA])
        XCTAssertTrue(host.sent[0].body?.contains("Y29kZS1vcGVyYXRpb24tMQ") == true) // Named by the page's operation
        XCTAssertTrue(host.sent[0].body?.contains("\"replaces\"") == true) // And what it replaces, always said
    }

    func testAnotherHostRefusesHavingDoneNothingAnAnswerLostIsUnknownARefusalItsCode() async throws {
        let host = FakeHost()
        let recovery = recovery(host)
        _ = await recovery.verify()
        let other = String(repeating: "b", count: 32)
        let elsewhere = await recovery.revoke("0123456789abcdef", host: other)
        XCTAssertEqual(elsewhere["outcome"] as? String, "refused")
        XCTAssertEqual(elsewhere["code"] as? String, "other_host")
        XCTAssertTrue(host.sent.isEmpty)
        host.answers["POST /api/pairing/codes"] = .some(nil)
        let lost = await recovery.invite(host: hostA, operation: "Y29kZS1vcGVyYXRpb24tMQ", replaces: nil)
        XCTAssertEqual(lost["outcome"] as? String, "unknown")
        host.answers["DELETE /api/devices/0123456789abcdef"] = (404, ["error": ["code": "not_found", "message": "", "details": NSNull()]])
        let gone = await recovery.revoke("0123456789abcdef", host: hostA)
        XCTAssertEqual(gone["code"] as? String, "not_found")
        host.answers["POST /api/pairing/codes"] = (503, ["error": ["code": "host_stopping", "message": "", "details": NSNull()]])
        let failed = await recovery.invite(host: hostA, operation: "Y29kZS1vcGVyYXRpb24tMQ", replaces: nil)
        XCTAssertEqual(failed["outcome"] as? String, "unknown") // A 5xx says nothing of what was done
    }

    /// Review of 4e7903e3, item 4: the verification as it stands is told without asking any Host,
    /// so a page can lock what it protects while no Host answers.
    func testTheSessionIsToldWithoutAnyHostAndEndsWhenItLapses() async {
        let host = FakeHost()
        let clock = TestClock()
        let api = HostAPI(transport: host)
        let recovery = Recovery(api: { api }, session: OwnerSession(lasts: 60, now: { clock.now }), authenticator: FakeAuthenticator(.verified))
        let never = await recovery.sessionState()
        XCTAssertEqual(never["state"] as? String, "unverified")
        _ = await recovery.verify()
        let verified = await recovery.sessionState()
        XCTAssertEqual(verified["state"] as? String, "verified")
        XCTAssertEqual(verified["endsAt"] as? Double, (clock.now.timeIntervalSince1970 + 60) * 1000)
        clock.now = clock.now.addingTimeInterval(61)
        let lapsed = await recovery.sessionState()
        XCTAssertEqual(lapsed["state"] as? String, "lapsed")
        XCTAssertTrue(lapsed["endsAt"] is NSNull)
        XCTAssertTrue(host.sent.isEmpty) // No Host was asked
    }

    /// Review of 4e7903e3, item 1: an invitation is recovered by asking, never by making it
    /// again: one the Host does not know is said so (null), nothing made.
    func testAnInvitationIsRecoveredByAskingNeverMadeAgain() async throws {
        let host = FakeHost()
        let recovery = recovery(host)
        let locked = try await recovery.codeOperation("Y29kZS1vcGVyYXRpb24tMQ", host: hostA) as? JSONObject
        XCTAssertEqual(locked?["outcome"] as? String, "not_verified")
        XCTAssertTrue(host.sent.isEmpty)
        _ = await recovery.verify()
        host.answers["GET /api/pairing/codes/operations/Y29kZS1vcGVyYXRpb24tMQ"] = (200, ["state": "done", "operation": "Y29kZS1vcGVyYXRpb24tMQ"])
        let found = try await recovery.codeOperation("Y29kZS1vcGVyYXRpb24tMQ", host: hostA) as? JSONObject
        XCTAssertEqual(found?["state"] as? String, "done")
        host.answers["GET /api/pairing/codes/operations/Y29kZS1vcGVyYXRpb24tMQ"] = (404, ["error": ["code": "not_found", "message": "", "details": NSNull()]])
        let unknown = try await recovery.codeOperation("Y29kZS1vcGVyYXRpb24tMQ", host: hostA)
        XCTAssertTrue(unknown is NSNull)
        let elsewhere = try await recovery.codeOperation("Y29kZS1vcGVyYXRpb24tMQ", host: hostB) as? JSONObject
        XCTAssertEqual(elsewhere?["other_host"] as? Bool, true)
        XCTAssertFalse(host.sent.contains { $0.method == "POST" }) // Never made again
    }

    func testDevicesAreReadFromTheHostTheyAreAskedOfAnotherSaysSo() async throws {
        let host = FakeHost()
        let recovery = recovery(host)
        _ = await recovery.verify()
        host.answers["GET /api/devices"] = (200, ["devices": [["id": "0123456789abcdef"]]])
        let listed = try await recovery.devices(host: hostA) as? JSONObject
        XCTAssertEqual((listed?["devices"] as? [JSONObject])?.count, 1)
        let other = try await recovery.devices(host: String(repeating: "b", count: 32)) as? JSONObject
        XCTAssertEqual(other?["other_host"] as? Bool, true)
        host.answers["GET /api/devices"] = .some(nil)
        do {
            _ = try await recovery.devices(host: hostA)
            XCTFail("unreadable")
        } catch {}
    }
}

final class BridgeTests: XCTestCase {
    func router(_ host: FakeHost = FakeHost()) -> BridgeRouter {
        let api = HostAPI(transport: host)
        let keeper = DecisionKeeper(file: nil)
        let auth = FakeAuthenticator()
        let context = BridgeContext(api: { api }, host: { ["name": "Mac"] }, service: { _ in [:] }, openApp: {}, close: {})
        return BridgeRouter(
            context: context,
            flow: DecisionFlow(api: { api }, keeper: keeper, authenticator: auth, phase: { _, _ in }),
            keeper: keeper,
            recovery: Recovery(api: { api }, session: OwnerSession(), authenticator: auth),
            authenticator: auth
        )
    }

    func testOnlyTheOperationsItDeclaresWithArgumentsAsTheySay() async throws {
        let bridge = router()
        do {
            _ = try await bridge.handle(["op": "evaluate", "args": [:]])
            XCTFail("undeclared")
        } catch BridgeError.unsupported {}
        let wrong: [JSONObject] = [
            ["op": "approve", "args": ["requestId": requestId, "comparisonCode": "714206", "credentialSha256": "x", "scopes": ["manage"]]],
            ["op": "approve", "args": ["requestId": "../../etc", "comparisonCode": "714206", "credentialSha256": shown.credentialSha256, "scopes": ["manage"]]],
            ["op": "approve", "args": ["requestId": requestId, "comparisonCode": "714206", "credentialSha256": shown.credentialSha256, "scopes": ["owner"]]],
            ["op": "approve", "args": ["requestId": requestId, "comparisonCode": "71420", "credentialSha256": shown.credentialSha256, "scopes": ["manage"], "authenticated": true]],
            ["op": "service", "args": ["action": "restart"]],
            ["op": "openLocal", "args": [:]], // An open names its operation
            ["op": "closeLocal", "args": ["operation": "short"]],
            ["op": "localOperation", "args": ["operation": "b3Blbi1vcGVyYXRpb24tMQ/../x", "hostId": hostA]],
            // Every write and every read of an operation names the Host it is meant for.
            ["op": "approve", "args": ["requestId": requestId, "comparisonCode": "714206", "credentialSha256": shown.credentialSha256, "scopes": ["manage"]]],
            ["op": "reject", "args": ["requestId": requestId]],
            ["op": "openLocal", "args": ["operation": "b3Blbi1vcGVyYXRpb24tMQ"]],
            ["op": "closeLocal", "args": ["operation": "b3Blbi1vcGVyYXRpb24tMQ", "hostId": "not-a-host-id"]],
            ["op": "localOperation", "args": ["operation": "b3Blbi1vcGVyYXRpb24tMQ", "hostId": hostA.uppercased()]],
            ["op": "decision", "args": ["requestId": requestId, "credentialSha256": shown.credentialSha256, "hostId": "x"]],
            // Devices & access: each names its Host, and a device by its ID only.
            ["op": "invite", "args": [:]],
            ["op": "invite", "args": ["hostId": hostA]], // An invitation names its operation
            ["op": "invite", "args": ["hostId": hostA, "operation": "Y29kZS1vcGVyYXRpb24tMQ"]], // ... and what it replaces
            ["op": "invite", "args": ["hostId": hostA, "operation": "Y29kZS1vcGVyYXRpb24tMQ", "replaces": "nothex"]],
            ["op": "codeOperation", "args": ["operation": "Y29kZS1vcGVyYXRpb24tMQ"]],
            ["op": "codeOperation", "args": ["operation": "../x", "hostId": hostA]],
            ["op": "devices", "args": ["hostId": "not-a-host-id"]],
            ["op": "revoke", "args": ["deviceId": "0123456789abcdef"]],
            ["op": "revoke", "args": ["deviceId": "../self", "hostId": hostA]],
            ["op": "revoke", "args": ["deviceId": "0123456789ABCDEF", "hostId": hostA]],
        ]
        for message in wrong {
            do {
                _ = try await bridge.handle(message)
                XCTFail("\(message)")
            } catch BridgeError.invalid {}
        }
    }

    func testAnApprovalGoesThroughTheFlowAndHeldIsNullWithNone() async throws {
        let host = FakeHost()
        let bridge = router(host)
        let held = try await bridge.handle(["op": "held", "args": [:]])
        XCTAssertTrue(held is NSNull)
        let answer = try await bridge.handle(["op": "approve", "args": ["requestId": requestId, "comparisonCode": "714206", "credentialSha256": shown.credentialSha256, "scopes": ["manage", "pair"], "hostId": hostA]]) as! JSONObject
        XCTAssertEqual(answer["outcome"] as? String, "approved")
        XCTAssertEqual(host.decisions.count, 1)
    }
}

final class ServiceTests: XCTestCase {
    final class Commands: HostCommands, @unchecked Sendable {
        var located: Located
        var started: [FakeProcess] = []
        var stops = 0
        var comesUp = true

        init(running: Located.Running?) {
            located = Located(home: "/h", client: .init(version: "0.7.0", protocol: "p"), running: running)
        }

        func locate() async throws -> Located { located }
        func start() throws -> HostProcess {
            let process = FakeProcess()
            started.append(process)
            if comesUp { located = Located(home: "/h", client: located.client, running: .init(pid: 9, socket: "/s", local: "http://127.0.0.1:8091", version: "0.7.0", hostId: "h")) }
            return process
        }
        func stop() async throws -> Int32 {
            stops += 1
            started.forEach { $0.isRunning = false } // Its own Host stops as asked
            return 0
        }
    }

    final class FakeProcess: HostProcess, @unchecked Sendable {
        var isRunning = true
        var output = ""
        var terminated = 0
        func terminate() { terminated += 1; isRunning = false }
        func waitUntilExit() async -> Int32 { 0 }
    }

    let running = Located.Running(pid: 7, socket: "/s", local: "http://127.0.0.1:8091", version: "0.7.0", hostId: "h")

    func testOnlyTheSocketOfThisUsersHostIsUsed() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("svc-\(UInt32.random(in: 0...UInt32.max))")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: directory) }
        let socket = directory.appendingPathComponent("host.sock").path
        _ = try OneShotServer(path: socket, answer: "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
        let supervisor = ServiceSupervisor(commands: Commands(running: .init(pid: 7, socket: socket, local: nil, version: "0.7.0", hostId: "h")))
        await supervisor.refresh()
        let owned = await supervisor.transport()
        XCTAssertNotNil(owned)
        // Its directory open to others (or another user's): not taken for this user's Host.
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: directory.path)
        let open = await supervisor.transport()
        XCTAssertNil(open)
    }

    func testAHostRunningAlreadyIsUsedNeverStoppedByQuitting() async {
        let commands = Commands(running: running)
        let supervisor = ServiceSupervisor(commands: commands)
        let state = await supervisor.start()
        XCTAssertEqual(state.state, .running)
        XCTAssertFalse(state.owned)
        XCTAssertTrue(commands.started.isEmpty) // Never a second one
        await supervisor.quit()
        XCTAssertEqual(commands.stops, 0)
    }

    func testOneItStartedIsItsOwnStoppedWhenItQuits() async {
        let commands = Commands(running: nil)
        let supervisor = ServiceSupervisor(commands: commands)
        let state = await supervisor.start()
        XCTAssertEqual(state.state, .running)
        XCTAssertTrue(state.owned)
        await supervisor.quit()
        XCTAssertEqual(commands.stops, 1) // Asked through its socket, no signal needed
        XCTAssertEqual(commands.started.first?.terminated, 0)
        XCTAssertEqual(commands.started.first?.isRunning, false)
    }

    func testAnotherVersionRunningIsSaidSo() async {
        let other = Located.Running(pid: 7, socket: "/s", local: nil, version: "0.6.9", hostId: "h")
        let supervisor = ServiceSupervisor(commands: Commands(running: other))
        let state = await supervisor.refresh()
        XCTAssertEqual(state.state, .other_version)
        let transport = await supervisor.transport()
        XCTAssertNil(transport) // Nothing asked of it
    }

    func testAStartThatEndsSaysWhy() async {
        let commands = Commands(running: nil)
        commands.comesUp = false
        let supervisor = ServiceSupervisor(commands: commands, patience: 0.5)
        Task {
            try? await Task.sleep(nanoseconds: 100_000_000)
            commands.started.first?.output = "The local entry's port 8091 is in use"
            commands.started.first?.isRunning = false
        }
        let state = await supervisor.start()
        XCTAssertEqual(state.state, .failed)
        XCTAssertEqual(state.problem, "The local entry's port 8091 is in use")
    }
}

extension RequestFacts {
    var raw: JSONObject {
        ["id": id, "kind": kind, "state": state, "device_name": deviceName, "comparison_code": comparisonCode, "credential_sha256": credentialSha256, "scopes": scopes]
    }
}

/// A Unix socket server answering one request with `answer`, keeping what it received.
final class OneShotServer: @unchecked Sendable {
    private let lock = NSLock()
    private var got = ""

    init(path: String, answer: String) throws {
        #if os(Linux)
        let descriptor = socket(AF_UNIX, Int32(SOCK_STREAM.rawValue), 0)
        #else
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        #endif
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8)
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes); $0[bytes.count] = 0 }
        let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard bound == 0, listen(descriptor, 1) == 0 else { throw TransportError.unreachable("server") }
        Thread.detachNewThread {
            let client = accept(descriptor, nil, nil)
            var buffer = [UInt8](repeating: 0, count: 65_536)
            let read = buffer.withUnsafeMutableBytes { Glue.read(client, $0.baseAddress!, $0.count) }
            self.lock.lock()
            self.got = String(decoding: buffer[0..<max(read, 0)], as: UTF8.self)
            self.lock.unlock()
            _ = answer.withCString { write(client, $0, strlen($0)) }
            close(client)
            close(descriptor)
        }
    }

    func received() -> String {
        lock.lock()
        defer { lock.unlock() }
        return got
    }
}

final class TestClock: @unchecked Sendable {
    var now = Date()
}

final class PageFilesTests: XCTestCase {
    func testOnlyTheExportItsRoutesToItsDocumentNothingOutside() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("pages-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root.appendingPathComponent("_expo/static/js"), withIntermediateDirectories: true)
        try "<!doctype html>".write(to: root.appendingPathComponent("index.html"), atomically: true, encoding: .utf8)
        try "js".write(to: root.appendingPathComponent("_expo/static/js/entry.js"), atomically: true, encoding: .utf8)
        try "secret".write(to: root.deletingLastPathComponent().appendingPathComponent("secret-\(root.lastPathComponent)"), atomically: true, encoding: .utf8)
        let pages = PageFiles(root: root)
        XCTAssertEqual(pages.file(for: "/_expo/static/js/entry.js")?.lastPathComponent, "entry.js")
        XCTAssertEqual(pages.file(for: "/host-window/request")?.lastPathComponent, "index.html")
        XCTAssertNil(pages.file(for: "/missing.js"))
        XCTAssertNil(pages.file(for: "/../secret-\(root.lastPathComponent)"))
        XCTAssertNil(pages.file(for: "/%2e%2e/secret-\(root.lastPathComponent)"))
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("escape.txt"), withDestinationURL: root.deletingLastPathComponent().appendingPathComponent("secret-\(root.lastPathComponent)"))
        XCTAssertNil(pages.file(for: "/escape.txt"))
    }

    func testOnlyAnHTTPSLinkLeavesForTheBrowser() {
        let link = "https://cloud.livekit.io/cli/confirm-auth?t=abc"
        XCTAssertEqual(PageFiles.external(URL(string: link))?.absoluteString, link)
        XCTAssertNotNil(PageFiles.external(URL(string: "HTTPS://docs.alphaavatar.io/en/v0.7.0/quickstart")))
        for refused in [
            "http://cloud.livekit.io/cli/confirm-auth", "alphaavatar-app://app/", "alphaavatar-host://app/", "alphaavatar://pair?v=2",
            "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "https:///no-host", "https://user:pass@example.com/",
        ] {
            XCTAssertNil(PageFiles.external(URL(string: refused)), refused)
        }
        XCTAssertNil(PageFiles.external(nil))
    }
}

final class LocalLinkTests: XCTestCase {
    func testTheAppWindowReadsTheHostNeverDecidesAccess() async throws {
        for (method, path) in [("GET", "/hello"), ("GET", "/api/host/identity"), ("GET", "/api/host/status"), ("GET", "/api/avatar"), ("GET", "/api/configs"), ("GET", "/api/operations/op-1")] {
            XCTAssertTrue(LocalLink.permits(method, path), "\(method) \(path)")
        }
        let refused = [
            ("POST", "/api/pairing/requests/Zm9yLXRoZS10ZXN0LTAwMQ/approve"), ("POST", "/api/pairing/local/open"), ("POST", "/api/pairing/local/close"),
            ("PUT", "/api/pairing/local/window"), ("GET", "/api/pairing"), ("GET", "/api/devices"), ("DELETE", "/api/devices/d1"),
            ("POST", "/api/pairing/codes"), ("POST", "/api/avatar/start"), ("GET", "/api/configs/../pairing"), ("GET", "/api/host/status/../../pairing"),
        ]
        for (method, path) in refused {
            XCTAssertFalse(LocalLink.permits(method, path), "\(method) \(path)")
        }
        let host = FakeHost()
        let link = LocalLink(transport: { host })
        do {
            _ = try await link.send("POST", "/api/pairing/local/open", body: nil)
            XCTFail("refused")
        } catch LinkError.refused {}
        XCTAssertTrue(host.sent.isEmpty) // Never reached the socket
        _ = try await link.send("GET", "/api/host/status", body: nil)
        XCTAssertEqual(host.sent.map(\.path), ["/api/host/status"])
        do {
            _ = try await LocalLink(transport: { nil }).send("GET", "/hello", body: nil)
            XCTFail("unavailable")
        } catch LinkError.unavailable {}
    }

    func testOnlyASocketOfThisUserInAClosedDirectoryIsTaken() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("own-\(UInt32.random(in: 0...UInt32.max))")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let path = directory.appendingPathComponent("s").path
        _ = try OneShotServer(path: path, answer: "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
        XCTAssertTrue(LocalOwnership.ownedByThisUser(path))
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: directory.path)
        XCTAssertFalse(LocalOwnership.ownedByThisUser(path)) // Open to others
        XCTAssertFalse(LocalOwnership.ownedByThisUser(directory.appendingPathComponent("none").path))
        let file = directory.appendingPathComponent("file")
        try "x".write(to: file, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        XCTAssertFalse(LocalOwnership.ownedByThisUser(file.path)) // Not a socket
    }
}

/// The native transport as a test sees it: each call kept, an answer given.
final class FakeTransportPort: TransportPort, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var calls: [String] = []
    private(set) var requests: [JSONObject] = []

    private func keep(_ call: String, _ request: JSONObject? = nil) {
        lock.withLock {
            calls.append(call)
            if let request { requests.append(request) }
        }
    }

    func open(runtime: String, owner: String) { keep("open \(runtime) \(owner)") }
    func send(owner: String, id: String, request: JSONObject) async -> JSONObject {
        keep("send \(owner) \(id)", request)
        return ["ok": true, "status": 200, "text": "{}", "tls": "pinned", "spki": "k", "failure": NSNull(), "message": NSNull()]
    }
    func cancel(owner: String, id: String) { keep("cancel \(owner) \(id)") }
    func close(owner: String) async { keep("close \(owner)") }
    func observe(owner: String, id: String, request: JSONObject) async -> JSONObject {
        keep("observe \(owner) \(id)", request)
        return ["ok": true, "status": 200, "text": "{}", "tls": NSNull(), "spki": "k", "failure": NSNull(), "message": NSNull()]
    }
    func networkKind() -> String { "wifi" }
}

struct FakeCrypto: CryptoPort {
    func verifyP256(spki: String, signature: String, data: String) -> Bool { spki == "good" }
    func sha256(_ data: Data) -> String { "digest-of-\(data.count)" }
}

final class MemoryVault: SecretVault, @unchecked Sendable {
    private let lock = NSLock()
    private(set) var items: [String: String] = [:]
    func get(_ key: String) throws -> String? { lock.withLock { items[key] } }
    func set(_ key: String, _ value: String) throws { lock.withLock { items[key] = value } }
    func delete(_ key: String) throws { _ = lock.withLock { items.removeValue(forKey: key) } }
}

final class AppBridgeTests: XCTestCase {
    private func router(host: FakeHost? = FakeHost(), file: URL = temporaryFile("records.json"), vault: MemoryVault = MemoryVault(), transport: FakeTransportPort = FakeTransportPort(), devices: (@Sendable () async -> Void)? = nil) -> AppBridgeRouter {
        let link = LocalLink(transport: { host })
        let service: @Sendable (Bool) async -> JSONObject = { start in
            ServiceState(state: start ? .running : .stopped, owned: start, local: "http://127.0.0.1:8091", problem: nil).forApp
        }
        return AppBridgeRouter(context: AppBridgeContext(transport: transport, crypto: FakeCrypto(), records: RecordFile(file: file), secrets: vault, link: link, service: service, devicesAndAccess: devices ?? {}))
    }

    private func ask(_ router: AppBridgeRouter, _ op: String, _ args: JSONObject = [:]) async throws -> Any {
        try await router.handle(["op": op, "args": args])
    }

    func testTheAppWindowHasNothingOfTheHostWindows() async throws {
        let bridge = router()
        for op in ["approve", "reject", "verify", "openLocal", "closeLocal", "localOperation", "pairing", "decision", "service", "held", "local.open", "secrets.names"] {
            do {
                _ = try await ask(bridge, op, ["requestId": requestId])
                XCTFail(op)
            } catch BridgeError.unsupported {}
        }
        // Its management service is said with no address: the App reaches it by the link only.
        let service = try await ask(bridge, "local.service") as? JSONObject
        XCTAssertEqual(service?["state"] as? String, "stopped")
        XCTAssertNil(service?["local"])
        let got1 = try await ask(bridge, "local.start") as? JSONObject
        XCTAssertEqual(got1?["state"] as? String, "running")
    }

    func testThisComputersHostIsReadOverTheLinkNeverDecided() async throws {
        let host = FakeHost()
        let bridge = router(host: host)
        let read = try await ask(bridge, "local.send", ["method": "GET", "path": "/api/host/status", "body": NSNull()]) as? JSONObject
        XCTAssertEqual(read?["ok"] as? Bool, true)
        XCTAssertEqual(read?["status"] as? Int, 200)
        for (method, path) in [("POST", "/api/pairing/requests/\(requestId)/approve"), ("POST", "/api/pairing/local/open"), ("GET", "/api/pairing"), ("PUT", "/api/pairing/local/window"), ("GET", "api/host/status")] {
            let refused = try await ask(bridge, "local.send", ["method": method, "path": path, "body": "{}"]) as? JSONObject
            XCTAssertEqual(refused?["failure"] as? String, "refused", "\(method) \(path)")
        }
        XCTAssertEqual(host.sent.map(\.path), ["/api/host/status"]) // Nothing refused reached the socket
        let none = try await ask(router(host: nil), "local.send", ["method": "GET", "path": "/hello"]) as? JSONObject
        XCTAssertEqual(none?["failure"] as? String, "unavailable")
    }

    func testRecordsAreTheApplicationsOwnFileSecretsTheVaultsNeverTheRecords() async throws {
        let file = temporaryFile("records.json")
        let vault = MemoryVault()
        let bridge = router(file: file, vault: vault)
        _ = try await ask(bridge, "records.set", ["key": "alphaavatar.hosts", "value": "{\"version\":3}"])
        _ = try await ask(bridge, "secrets.set", ["key": "alphaavatar.credential.a.b", "value": "synthetic-secret"])
        let got2 = try await ask(bridge, "records.get", ["key": "alphaavatar.hosts"]) as? String
        XCTAssertEqual(got2, "{\"version\":3}")
        let got3 = try await ask(bridge, "secrets.get", ["key": "alphaavatar.credential.a.b"]) as? String
        XCTAssertEqual(got3, "synthetic-secret")
        let written = try String(contentsOf: file, encoding: .utf8)
        XCTAssertFalse(written.contains("synthetic-secret"))
        let mode = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int
        XCTAssertEqual(mode, 0o600)
        // Opened again (the application started again): the same records.
        let got4 = try await ask(router(file: file), "records.get", ["key": "alphaavatar.hosts"]) as? String
        XCTAssertEqual(got4, "{\"version\":3}")
        _ = try await ask(bridge, "records.delete", ["key": "alphaavatar.hosts"])
        let got8 = try await ask(bridge, "records.get", ["key": "alphaavatar.hosts"])
        XCTAssertTrue(got8 is NSNull)
        _ = try await ask(bridge, "secrets.delete", ["key": "alphaavatar.credential.a.b"])
        XCTAssertTrue(vault.items.isEmpty)
        for args in [["key": "../escape", "value": "x"], ["key": "ok", "value": String(repeating: "x", count: (1 << 20) + 1)], ["key": "ok"]] as [JSONObject] {
            do {
                _ = try await ask(bridge, "records.set", args)
                XCTFail("\(args["key"] ?? "")")
            } catch BridgeError.invalid {}
        }
    }

    func testTheTransportTakesWhatTheIOSModuleTakesNothingElse() async throws {
        let port = FakeTransportPort()
        let bridge = router(transport: port)
        _ = try await ask(bridge, "transport.open", ["runtime": "r1", "owner": "o1"])
        let request: JSONObject = ["method": "GET", "url": "https://host.test/hello", "headers": ["Accept": "application/json"], "body": NSNull(), "timeoutMs": 5000.0, "pin": "k"]
        let answer = try await ask(bridge, "transport.send", ["owner": "o1", "id": "o1/1", "request": request]) as? JSONObject
        XCTAssertEqual(answer?["tls"] as? String, "pinned")
        let got5 = try await ask(bridge, "transport.networkKind") as? String
        XCTAssertEqual(got5, "wifi")
        let got6 = try await ask(bridge, "crypto.verifyP256", ["spki": "good", "signature": "s", "data": "d"]) as? Bool
        XCTAssertEqual(got6, true)
        let got7 = try await ask(bridge, "crypto.sha256", ["data": "AAEC"]) as? String
        XCTAssertEqual(got7, "digest-of-3")
        let bad: [JSONObject] = [
            ["owner": "o1", "id": "o1/2", "request": request.merging(["url": "file:///etc/passwd"]) { $1 }],
            ["owner": "o1", "id": "o1/3", "request": request.merging(["method": "TRACE"]) { $1 }],
            ["owner": "o1", "id": "o1/4", "request": request.merging(["headers": ["Accept": 1]]) { $1 }],
            ["owner": "o 1", "id": "o1/5", "request": request],
        ]
        for args in bad {
            do {
                _ = try await ask(bridge, "transport.send", args)
                XCTFail("\(args)")
            } catch BridgeError.invalid {}
        }
        XCTAssertEqual(port.calls, ["open r1 o1", "send o1 o1/1"])
    }

    func testDevicesAndAccessIsOnlyOpenedNeverDecided() async throws {
        let opened = Box()
        let bridge = router(devices: { opened.count += 1 })
        _ = try await ask(bridge, "local.devicesAndAccess")
        XCTAssertEqual(opened.count, 1)
    }
}

final class Box: @unchecked Sendable {
    var count = 0
}
