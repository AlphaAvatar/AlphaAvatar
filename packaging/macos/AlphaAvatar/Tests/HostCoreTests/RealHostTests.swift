// HostCore against a real Host: the bundled (or a checkout's) Python running `alphaavatar host
// start` in a temporary home, a browser's local request made at its local entry over TCP, and
// the Host application's decisions through the local socket. Run when ALPHAAVATAR_HOST_PYTHON
// names a Python with AlphaAvatar's Host installed; the system's authentication is a stand-in.
import Foundation
import XCTest
@testable import HostCore
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// Where a real-Host test has got to, written at once: on standard error (unbuffered), and on its
/// own to the file `ALPHAAVATAR_TEST_PROGRESS` names, each line flushed to disk before the test
/// goes on. A run cut short (killed at a timeout, say) keeps the last step it reached there,
/// whatever becomes of the test's own output.
func reached(_ step: String) {
    let line = Data("RealHostTests: \(step)\n".utf8)
    FileHandle.standardError.write(line)
    guard let path = ProcessInfo.processInfo.environment["ALPHAAVATAR_TEST_PROGRESS"] else { return }
    let file = open(path, O_WRONLY | O_CREAT | O_APPEND, 0o644)
    guard file >= 0 else { return }
    defer { close(file) }
    _ = line.withUnsafeBytes { write(file, $0.baseAddress, $0.count) }
    fsync(file)
}

final class RealHostTests: XCTestCase {
    var home: URL!
    var supervisor: ServiceSupervisor!
    var commands: BundledCommands!

    override func setUp() async throws {
        guard let python = ProcessInfo.processInfo.environment["ALPHAAVATAR_HOST_PYTHON"] else {
            throw XCTSkip("ALPHAAVATAR_HOST_PYTHON names no Python with the Host")
        }
        home = FileManager.default.temporaryDirectory.appendingPathComponent("hh-\(UInt32.random(in: 0...UInt32.max))")
        let settings = home.appendingPathComponent("settings/host")
        try FileManager.default.createDirectory(at: settings, withIntermediateDirectories: true)
        try "management:\n  local_port: 0\n".write(to: settings.appendingPathComponent("settings.yaml"), atomically: true, encoding: .utf8)
        var environment = ProcessInfo.processInfo.environment
        environment["ALPHAAVATAR_HOME"] = home.path
        environment["ALPHAAVATAR_MODEL_OFFLINE"] = "1"
        environment["PYTHONDONTWRITEBYTECODE"] = "1"
        commands = BundledCommands(python: URL(fileURLWithPath: python), environment: environment)
        supervisor = ServiceSupervisor(commands: commands)
        reached("home \(home.path)") // Where a diagnosis finds this test's own Host
    }

    override func tearDown() async throws {
        reached("tear down: stopping the Host")
        if let supervisor { _ = await supervisor.stop() }
        reached("tear down: removing its home")
        if let home { try? FileManager.default.removeItem(at: home) }
        reached("tear down: done")
    }

    /// The Host just started, as `host locate` finds it in this test's home: its pid, for a
    /// diagnosis of a hang to find its process.
    func noted(_ step: String) async {
        let pid = (try? await commands.locate())?.running?.pid
        reached("\(step): Host pid \(pid.map { "\($0)" } ?? "none")")
    }

    /// A first device's request, as the local entry's own page makes it.
    func ask(_ local: String, _ id: String, _ credentialSha256: String, _ client: Located.Client) throws -> Int {
        let body = "{\"device_name\":\"Family browser\",\"scopes\":[\"manage\",\"pair\"],\"credential_sha256\":\"\(credentialSha256)\"}"
        let headers = ["Origin": local, "Sec-Fetch-Site": "same-origin", "AlphaAvatar-Version": client.version, "AlphaAvatar-Protocol": client.protocol]
        return try TCP.request(local, "PUT", "/api/pairing/local/\(id)", body: body, headers: headers)
    }

    func testFirstAuthorizationThroughTheHostApplication() async throws {
        reached("first authorization: starting the Host")
        let started = await supervisor.start()
        await noted("first authorization: started")
        XCTAssertEqual(started.state, .running, started.problem ?? "")
        XCTAssertTrue(started.owned)
        let transport = await supervisor.transport()
        let api = HostAPI(transport: try XCTUnwrap(transport))
        let local = try XCTUnwrap(started.local)
        let client = try await commands.locate().client
        let keeper = DecisionKeeper(file: home.appendingPathComponent("decision.json"))
        let auth = FakeAuthenticator(.canceled)
        let flow = DecisionFlow(api: { api }, keeper: keeper, authenticator: auth, phase: { _, _ in })
        let status = try await api.status()
        let mine = try XCTUnwrap(status["host_id"] as? String)
        reached("The pairing a page reviews names its Host in the same answer as its…")
        // The pairing a page reviews names its Host in the same answer as its requests.
        let listed = try await api.pairing()
        XCTAssertEqual(listed["host_id"] as? String, mine)

        reached("A request; the system's prompt cancelled, then failed: nothing…")
        // A request; the system's prompt cancelled, then failed: nothing decided.
        let sha = String(repeating: "c", count: 64)
        XCTAssertEqual(try ask(local, "Zm9yLXRoZS10ZXN0LTAwMQ", sha, client), 200)
        let read = try await api.request("Zm9yLXRoZS10ZXN0LTAwMQ")
        let facts = try XCTUnwrap(read?.facts)
        let shown = ShownRequest(comparisonCode: facts.comparisonCode, credentialSha256: sha, scopes: ["manage", "pair"])
        let canceled = await flow.approve(facts.id, shown: shown, host: mine)
        XCTAssertEqual(canceled, .canceled)
        auth.result = .failed
        let failed = await flow.approve(facts.id, shown: shown, host: mine)
        XCTAssertEqual(failed, .notVerified)
        let still = try await api.request(facts.id)
        XCTAssertEqual(still?.facts.state, "pending")

        reached("Not what was shown: refused, by this side before anything is sent")
        // Not what was shown: refused, by this side before anything is sent.
        auth.result = .verified
        let other = ShownRequest(comparisonCode: facts.comparisonCode == "000000" ? "000001" : "000000", credentialSha256: sha, scopes: ["manage", "pair"])
        let mismatch = await flow.approve(facts.id, shown: other, host: mine)
        XCTAssertEqual(mismatch, .refused("pairing_mismatch"))

        reached("Rejected; then another request, approved as shown")
        // Rejected; then another request, approved as shown.
        let rejected = await flow.reject(facts.id, host: mine)
        XCTAssertEqual(rejected, .rejected)
        let sha2 = String(repeating: "d", count: 64)
        XCTAssertEqual(try ask(local, "Zm9yLXRoZS10ZXN0LTAwMg", sha2, client), 200)
        let secondRead = try await api.request("Zm9yLXRoZS10ZXN0LTAwMg")
        let second = try XCTUnwrap(secondRead?.facts)
        let approved = await flow.approve(second.id, shown: ShownRequest(comparisonCode: second.comparisonCode, credentialSha256: sha2, scopes: ["manage", "pair"]), host: mine)
        guard case let .approved(deviceId) = approved else { return XCTFail("\(approved)") }

        reached("Devices & access: verified, open the window for one request, close it…")
        // Devices & access: verified, open the window for one request, close it again.
        let recovery = Recovery(api: { api }, session: OwnerSession(), authenticator: auth)
        let locked = await recovery.change(open: true, operation: "bG9ja2VkLW9wZXJhdGlvbi", host: mine)
        XCTAssertEqual(locked["outcome"] as? String, "not_verified")
        let verified = await recovery.verify()
        XCTAssertEqual(verified, "verified")
        let opened = await recovery.change(open: true, operation: "b3Blbi1vcGVyYXRpb24tMQ", host: mine)
        XCTAssertEqual((opened["window"] as? JSONObject)?["reopened"] as? Bool, true)
        reached("Meant for another Host: refused by this one before anything is done…")
        // Meant for another Host: refused by this one before anything is done; its window stays open,
        // and a read meant for another Host is said so, never this Host's "not found".
        let misaddressed = await recovery.change(open: false, operation: "b3RoZXItaG9zdC1jbG9zZS0", host: hostB)
        XCTAssertEqual(misaddressed["code"] as? String, "other_host")
        let elsewhere = try await recovery.operation("b3Blbi1vcGVyYXRpb24tMQ", host: hostB) as? JSONObject
        XCTAssertEqual(elsewhere?["other_host"] as? Bool, true)
        let stillOpen = try await recovery.operation("b3Blbi1vcGVyYXRpb24tMQ", host: mine) as? JSONObject
        XCTAssertTrue((stillOpen?["window"] as? JSONObject)?["ended"] is NSNull)
        let closed = await recovery.change(open: false, operation: "Y2xvc2Utb3BlcmF0aW9uLQ", host: mine)
        XCTAssertTrue(closed["window"] is NSNull)
        reached("Each found again by its operation: the open done, its window closed…")
        // Each found again by its operation: the open done, its window closed since; the close done.
        let openedOperation = try await recovery.operation("b3Blbi1vcGVyYXRpb24tMQ", host: mine) as? JSONObject
        XCTAssertEqual(openedOperation?["state"] as? String, "done")
        XCTAssertEqual((openedOperation?["window"] as? JSONObject)?["ended"] as? String, "closed")
        let closedOperation = try await recovery.operation("Y2xvc2Utb3BlcmF0aW9uLQ", host: mine) as? JSONObject
        XCTAssertEqual(closedOperation?["kind"] as? String, "close")
        reached("Each answer names the Host that gave it: the pages never combine two…")
        // Each answer names the Host that gave it: the pages never combine two Hosts' answers.
        let hostId = try await api.status()["host_id"] as? String
        XCTAssertNotNil(hostId)
        XCTAssertEqual(closedOperation?["host_id"] as? String, hostId)
        let answered = try await api.decision(second.id, credentialSha256: sha2)
        XCTAssertEqual(answered["host_id"] as? String, hostId)

        reached("The Host restarted: the request gone, the device it approved says so")
        // The Host restarted: the request gone, the device it approved says so.
        reached("restarting the Host: stopping it")
        _ = await supervisor.stop()
        reached("restarting the Host: starting it")
        let again = await supervisor.start()
        await noted("restarting the Host: started")
        XCTAssertEqual(again.state, .running)
        let restartedTransport = await supervisor.transport()
        let restarted = HostAPI(transport: try XCTUnwrap(restartedTransport))
        reached("Restarted, it keeps no operation: said to be unknown, never that…")
        // Restarted, it keeps no operation: said to be unknown, never that nothing was done.
        let forgotten = try await Recovery(api: { restarted }, session: OwnerSession(), authenticator: auth).operation("b3Blbi1vcGVyYXRpb24tMQ", host: mine)
        XCTAssertTrue(forgotten is NSNull)
        let decision = try await restarted.decision(second.id, credentialSha256: sha2)
        XCTAssertTrue(decision["request"] is NSNull)
        XCTAssertEqual((decision["device"] as? JSONObject)?["id"] as? String, deviceId)

        reached("Devices & access as the owner: invite, list and revoke, verified, on the Host named")
        let owner = Recovery(api: { restarted }, session: OwnerSession(), authenticator: auth)
        let unverified = await owner.invite(host: mine, operation: "Y29kZS1vcGVyYXRpb24tMQ", replaces: nil)
        XCTAssertEqual(unverified["outcome"] as? String, "not_verified")
        let protected = try await owner.devices(host: mine) as? JSONObject
        XCTAssertEqual(protected?["outcome"] as? String, "not_verified") // A protected review
        _ = await owner.verify()
        let invited = await owner.invite(host: mine, operation: "Y29kZS1vcGVyYXRpb24tMQ", replaces: nil)
        XCTAssertEqual(invited["outcome"] as? String, "done")
        let issued = try XCTUnwrap(invited["answer"] as? JSONObject)
        XCTAssertEqual(issued["host_id"] as? String, mine)
        let generation = try XCTUnwrap(issued["generation"] as? String)
        // Its answer lost: asked again by the same operation, the same invitation, not a second.
        // Its answer lost: recovered by asking, the same invitation, never made again.
        let recovered = try await owner.codeOperation("Y29kZS1vcGVyYXRpb24tMQ", host: mine) as? JSONObject
        XCTAssertEqual(recovered?["state"] as? String, "done")
        XCTAssertEqual((recovered?["issued"] as? JSONObject)?["generation"] as? String, generation)
        XCTAssertEqual((recovered?["issued"] as? JSONObject)?["code"] as? String, issued["code"] as? String)
        let unknown = try await owner.codeOperation("dW5rbm93bi1vcGVyYXRpb2", host: mine)
        XCTAssertTrue(unknown is NSNull) // A Host knowing none makes none
        let session = await owner.sessionState()
        XCTAssertEqual(session["state"] as? String, "verified")
        let held = try await owner.devices(host: mine) as? JSONObject
        XCTAssertTrue(((held?["devices"] as? [JSONObject]) ?? []).contains { $0["id"] as? String == deviceId })
        let misaddressedRevoke = await owner.revoke(deviceId, host: hostB)
        XCTAssertEqual(misaddressedRevoke["code"] as? String, "other_host")
        let revoked = await owner.revoke(deviceId, host: mine)
        XCTAssertEqual(revoked["outcome"] as? String, "done")
        let after = try await owner.devices(host: mine) as? JSONObject
        XCTAssertFalse(((after?["devices"] as? [JSONObject]) ?? []).contains { $0["id"] as? String == deviceId })
    }

    /// The App window's link to this computer's Host, over its real socket: the reads a managing
    /// App makes answered with no credential; nothing that decides access reaches the Host; after
    /// the Host restarts, read again through the same link.
    func testTheAppWindowReadsThisComputersHostOverItsSocketOnly() async throws {
        reached("App window link: starting the Host")
        let started = await supervisor.start()
        await noted("App window link: started")
        XCTAssertEqual(started.state, .running)
        let supervisor = supervisor!
        let link = LocalLink(transport: { await supervisor.transport() })
        let bridge = AppBridgeRouter(context: AppBridgeContext(
            transport: FakeTransportPort(), crypto: FakeCrypto(), records: RecordFile(file: home.appendingPathComponent("app/records.json")),
            secrets: MemoryVault(), link: link,
            service: { _ in await supervisor.state().forApp }, devicesAndAccess: {}
        ))
        let read = { (method: String, path: String) async throws -> JSONObject in
            let answer = try await bridge.handle(["op": "local.send", "args": ["method": method, "path": path, "body": NSNull()]])
            return try XCTUnwrap(answer as? JSONObject)
        }

        for path in ["/hello", "/api/host/identity", "/api/host/status", "/api/configs"] {
            let answer = try await read("GET", path)
            XCTAssertEqual(answer["status"] as? Int, 200, path)
        }
        let statusAnswer = try await read("GET", "/api/host/status")
        let status = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data((statusAnswer["text"] as? String ?? "").utf8)) as? JSONObject)
        let hostId = try XCTUnwrap(status["host_id"] as? String)

        reached("Nothing that decides access passes, and the Host shows nothing done")
        // Nothing that decides access passes, and the Host shows nothing done.
        for (method, path) in [("POST", "/api/pairing/local/open"), ("POST", "/api/pairing/codes"), ("GET", "/api/pairing"), ("GET", "/api/devices")] {
            let refused = try await read(method, path)
            XCTAssertEqual(refused["failure"] as? String, "refused", "\(method) \(path)")
        }
        let owned = await supervisor.transport()
        let api = HostAPI(transport: try XCTUnwrap(owned))
        let pairing = try await api.pairing()
        reached("No window reopened (the first authorization's own stays as the Host…")
        // No window reopened (the first authorization's own stays as the Host made it), no code made.
        XCTAssertNotEqual((pairing["local_window"] as? JSONObject)?["reopened"] as? Bool, true)
        XCTAssertNil(pairing["code"] as? JSONObject)

        reached("The Host started again: the same Host, read through the same link")
        // The Host started again: the same Host, read through the same link.
        reached("The Host started again: stopping it")
        _ = await supervisor.stop()
        reached("The Host started again: stopped, read through the link")
        let stopped = try await read("GET", "/api/host/status")
        XCTAssertEqual(stopped["failure"] as? String, "unavailable")
        reached("The Host started again: starting it")
        _ = await supervisor.start()
        await noted("The Host started again: started")
        let againAnswer = try await read("GET", "/api/host/status")
        reached("The Host started again: read")
        let again = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data((againAnswer["text"] as? String ?? "").utf8)) as? JSONObject)
        XCTAssertEqual(again["host_id"] as? String, hostId)
    }
}

/// HTTP/1.1 over TCP to the local entry, as a browser on this computer would send it.
enum TCP {
    static func request(_ origin: String, _ method: String, _ path: String, body: String, headers: [String: String]) throws -> Int {
        let url = URL(string: origin)!
        #if os(Linux)
        let descriptor = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        #else
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        #endif
        defer { close(descriptor) }
        var wait = timeval(tv_sec: 30, tv_usec: 0) // An answer that does not come fails the test, never hangs it
        setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(UInt16(url.port!).bigEndian)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let joined = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard joined == 0 else { throw TransportError.unreachable("tcp") }
        var head = "\(method) \(path) HTTP/1.1\r\nHost: 127.0.0.1:\(url.port!)\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: \(body.utf8.count)\r\n"
        for (name, value) in headers { head += "\(name): \(value)\r\n" }
        let request = head + "\r\n" + body
        _ = request.withCString { write(descriptor, $0, strlen($0)) }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 16_384)
        while true {
            let read = buffer.withUnsafeMutableBytes { Glue.read(descriptor, $0.baseAddress!, $0.count) }
            if read <= 0 { break }
            data.append(contentsOf: buffer[0..<read])
        }
        return try HTTPResponse.parse(data).status
    }
}
