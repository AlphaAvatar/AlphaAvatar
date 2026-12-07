// The request target on the Host's local socket (review of 6690486b, item 2): what the link
// checks is exactly what is written, and a target that could end the request line (a control
// character, a space, a line break) or carry another request is refused before anything is
// written to the socket; a lawful query still passes.
import Foundation
import XCTest
@testable import HostCore

final class RequestTargetTests: XCTestCase {
    static let smuggling = [
        "/api/host/status?x=1\r\n\r\nPOST /api/pairing/local/open HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}",
        "/api/host/status?x=1 HTTP/1.1\r\nX-Extra: y",
        "/api/host/status?x=\n",
        "/api/host/status?x=\u{0}",
        "/api/host/status?x=\t",
        "/api/host/status?x=a b",
        "/api/host/status#fragment",
        "/api/host/status?x=%zz",
        "/api/host/status?x=é",
        "/api/host/status\r\n",
        "api/host/status",
    ]

    func testTheLinkRefusesATargetThatCouldCarryAnotherRequestBeforeTheSocket() async throws {
        let host = FakeHost()
        let link = LocalLink(transport: { host })
        for target in Self.smuggling {
            XCTAssertFalse(LocalLink.permits("GET", target), target.debugDescription)
            do {
                _ = try await link.send("GET", target, body: nil)
                XCTFail(target.debugDescription)
            } catch LinkError.refused {}
        }
        XCTAssertTrue(host.sent.isEmpty, "\(host.sent)")
    }

    func testALawfulQueryPassesAsItWasChecked() async throws {
        let host = FakeHost()
        let link = LocalLink(transport: { host })
        let target = "/api/operations?limit=5&cursor=a%2Fb:c@d!$'()*+,;=-._~/?"
        XCTAssertTrue(LocalLink.permits("GET", target))
        _ = try await link.send("GET", target, body: nil)
        _ = try await link.send("GET", "/api/host/status", body: nil)
        XCTAssertEqual(host.sent.map(\.path), [target, "/api/host/status"]) // Written as checked
    }

    func testTheSocketTransportWritesNoTargetThatIsNotOne() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("rt-\(UInt32.random(in: 0...UInt32.max))")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: directory) }
        let socket = directory.appendingPathComponent("s").path
        let server = try OneShotServer(path: socket, answer: "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
        let transport = UnixSocketTransport(socketPath: socket, version: "0.7.0", protocolRevision: "p", timeout: 2)
        for target in Self.smuggling {
            do {
                _ = try await transport.send("GET", target, body: nil)
                XCTFail(target.debugDescription)
            } catch TransportError.malformed {}
        }
        do {
            _ = try await transport.send("GET\r\nX: y", "/hello", body: nil)
            XCTFail("method")
        } catch TransportError.malformed {}
        XCTAssertEqual(server.received(), "") // Nothing written
        let answer = try await transport.send("GET", "/hello?a=1", body: nil)
        XCTAssertEqual(answer.status, 200)
        XCTAssertTrue(server.received().hasPrefix("GET /hello?a=1 HTTP/1.1\r\n"))
    }
}
