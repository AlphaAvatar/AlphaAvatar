import Foundation
import XCTest
@testable import HostCore

/// Review of 50ea5e3d's successor (5b476a87), items 1 and 2: the native side reaches whichever
/// Host answers this computer's socket at each call, so a decision and each change of the local
/// window name the Host they are meant for (`AlphaAvatar-Host`). Another Host answering refuses,
/// having done nothing; what it answers is never taken for the first Host's records; a decision
/// held keeps its Host across a window closed and the application restarted.
final class AddressedHostTests: XCTestCase {
    private func keeper(_ file: URL? = nil) -> DecisionKeeper { DecisionKeeper(file: file) }

    func testADecisionMeantForAnotherHostDecidesNothingWhereItLands() async throws {
        let b = FakeHost()
        b.hostId = hostB // B answers the socket; the page showed A's request
        let held = keeper()
        let flow = DecisionFlow(api: { HostAPI(transport: b) }, keeper: held, authenticator: FakeAuthenticator(.verified), phase: { _, _ in })
        let approved = await flow.approve(requestId, shown: shown, host: hostA)
        XCTAssertEqual(approved, .refused("other_host"))
        let rejected = await flow.reject(requestId, host: hostA)
        XCTAssertEqual(rejected, .refused("other_host"))
        XCTAssertTrue(b.decisions.isEmpty) // No approval or rejection reached B
        XCTAssertFalse(b.misaddressed.isEmpty)
        let none = await held.held()
        XCTAssertNil(none)
    }

    func testAHeldDecisionKeepsItsHostThroughARestartAndOnlyItsHostEndsIt() async throws {
        let file = temporaryFile("decision.json")
        let first = keeper(file)
        _ = await first.begin(.approve, hostId: hostA, requestId: requestId, credentialSha256: shown.credentialSha256, request: ["id": requestId])
        try await first.recording()
        await first.finish(.unknown)

        let restarted = keeper(file) // The application opened again
        let found = await restarted.held()
        XCTAssertEqual(found?.hostId, hostA)
        XCTAssertEqual(found?.json["hostId"] as? String, hostA)
        await restarted.settle(requestId, hostId: hostB) // Another Host's reading: kept
        let kept = await restarted.held()
        XCTAssertNotNil(kept)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path))
        await restarted.settle(requestId, hostId: hostA)
        let gone = await restarted.held()
        XCTAssertNil(gone)
    }

    func testADecisionWrittenDownBeforeHostsWereNamedIsKeptWithNoHost() async throws {
        let file = temporaryFile("decision.json")
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        let request = Data("{}".utf8).base64EncodedString()
        let old = "{\"decision\":\"approve\",\"phase\":\"recording\",\"requestId\":\"\(requestId)\",\"credentialSha256\":\"\(shown.credentialSha256)\",\"request\":\"\(request)\"}"
        try Data(old.utf8).write(to: file)
        let found = await keeper(file).held()
        XCTAssertEqual(found?.phase, .unknown)
        XCTAssertNil(found?.hostId)
        XCTAssertTrue(found?.json["hostId"] is NSNull)
    }

    func testReadsMeantForAnotherHostSaySoNeverItsRecords() async throws {
        let b = FakeHost()
        b.hostId = hostB
        let router = BridgeRouter(
            context: BridgeContext(api: { HostAPI(transport: b) }, host: { [:] }, service: { _ in [:] }, openApp: {}, close: {}),
            flow: DecisionFlow(api: { HostAPI(transport: b) }, keeper: keeper(), authenticator: FakeAuthenticator(), phase: { _, _ in }),
            keeper: keeper(),
            recovery: Recovery(api: { HostAPI(transport: b) }, session: OwnerSession(), authenticator: FakeAuthenticator()),
            authenticator: FakeAuthenticator()
        )
        let decision = try await router.handle(["op": "decision", "args": ["requestId": requestId, "credentialSha256": shown.credentialSha256, "hostId": hostA]]) as? JSONObject
        XCTAssertEqual(decision?["other_host"] as? Bool, true)
        let operation = try await router.handle(["op": "localOperation", "args": ["operation": "b3Blbi1vcGVyYXRpb24tMQ", "hostId": hostA]]) as? JSONObject
        XCTAssertEqual(operation?["other_host"] as? Bool, true) // Never null: B's "not found" is not A's
        // Addressed to the Host answering, as ever.
        let own = try await router.handle(["op": "decision", "args": ["requestId": requestId, "credentialSha256": shown.credentialSha256, "hostId": hostB]]) as? JSONObject
        XCTAssertNil(own?["other_host"])
    }

    func testTheLocalWindowOfAnotherHostIsNeverChanged() async throws {
        let b = FakeHost()
        b.hostId = hostB
        let session = OwnerSession()
        let auth = FakeAuthenticator(.verified)
        _ = await session.verify(auth)
        let recovery = Recovery(api: { HostAPI(transport: b) }, session: session, authenticator: auth)
        let closed = await recovery.change(open: false, operation: "Y2xvc2Utb3BlcmF0aW9uLQ", host: hostA)
        XCTAssertEqual(closed["outcome"] as? String, "refused")
        XCTAssertEqual(closed["code"] as? String, "other_host")
        XCTAssertTrue(b.sent.isEmpty) // Nothing reached B as a change
        XCTAssertEqual(b.misaddressed.map(\.path), ["/api/pairing/local/close"])
    }

    func testTheHostIsWrittenOnlyAsAHostIDBeforeAnythingIsSent() throws {
        let transport = UnixSocketTransport(socketPath: "/nonexistent/socket", version: "0.7.0", protocolRevision: "p")
        let head = String(decoding: transport.request("GET", "/api/pairing", body: nil, host: hostA), as: UTF8.self)
        XCTAssertTrue(head.contains("AlphaAvatar-Host: \(hostA)\r\n"))
        XCTAssertThrowsError(try transport.exchange("GET", "/api/pairing", body: nil, host: hostA + "\r\nX-Injected: 1")) { error in
            XCTAssertEqual(error as? TransportError, .malformed) // Refused before connecting
        }
    }
}
