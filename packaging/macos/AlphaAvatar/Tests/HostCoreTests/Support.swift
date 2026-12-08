import Foundation
@testable import HostCore

/// A Host stand-in behind the transport: answers by method and path, and keeps what it was sent.
final class FakeHost: HostTransport, @unchecked Sendable {
    struct Sent: Equatable {
        let method: String
        let path: String
        let body: String?
        /// The Host it named (`AlphaAvatar-Host`), if any.
        var host: String? = nil
    }

    /// Its `host_id`: a request naming another is refused (`other_host`), as a Host does.
    var hostId = String(repeating: "a", count: 32)
    /// Requests it refused for naming another Host.
    private(set) var misaddressed: [Sent] = []

    private let lock = NSLock()
    private(set) var sent: [Sent] = []
    var request: JSONObject = [
        "id": "Zm9yLXRoZS10ZXN0LTAwMQ", "kind": "local", "state": "pending", "device_name": "Family browser",
        "comparison_code": "714206", "credential_sha256": String(repeating: "a", count: 64), "scopes": ["manage", "pair"],
    ]
    /// Answer to a decision: status and body, or nil for no answer (the exchange broke).
    var decide: (Int, JSONObject)? = (200, ["device": ["id": "d1"]])
    /// Before the second read of the request: what a test changes meanwhile.
    var reads = 0
    var onRead: ((Int) -> Void)?
    /// Answers by method and path, before any other: status and body, or nil for no answer.
    var answers: [String: (Int, JSONObject)?] = [:]

    func send(_ method: String, _ path: String, body: Data?, host: String?) async throws -> HTTPResponse {
        let made = Sent(method: method, path: path, body: body.flatMap { String(data: $0, encoding: .utf8) }, host: host)
        if let host, host != hostId {
            lock.withLock { misaddressed.append(made) }
            return try answer(421, ["error": ["code": "other_host", "message": "Another Host"]])
        }
        lock.withLock { sent.append(made) }
        if let planned = answers["\(method) \(path)"] {
            guard let planned else { throw TransportError.unreachable("broken") }
            return try answer(planned.0, planned.1)
        }
        if method == "GET", path == "/api/pairing" {
            reads += 1
            onRead?(reads)
            return try answer(200, ["code": NSNull(), "requests": [request], "first_authorization": "open", "local_window": NSNull()])
        }
        if method == "POST", path.hasSuffix("/approve") || path.hasSuffix("/reject") {
            guard let decide else { throw TransportError.unreachable("broken") }
            return try answer(decide.0, decide.1)
        }
        return try answer(200, [:])
    }

    var decisions: [Sent] { sent.filter { $0.method == "POST" } }

    private func answer(_ status: Int, _ body: JSONObject) throws -> HTTPResponse {
        HTTPResponse(status: status, body: try JSONSerialization.data(withJSONObject: body))
    }
}

final class FakeAuthenticator: Authenticator, @unchecked Sendable {
    var result: AuthResult
    private(set) var reasons: [String] = []
    private(set) var cancels = 0
    var during: (() -> Void)?

    init(_ result: AuthResult = .verified) { self.result = result }

    func authenticate(reason: String) async -> AuthResult {
        reasons.append(reason)
        during?()
        return result
    }

    func cancel() { cancels += 1 }
}

let shown = ShownRequest(comparisonCode: "714206", credentialSha256: String(repeating: "a", count: 64), scopes: ["manage", "pair"])
let requestId = "Zm9yLXRoZS10ZXN0LTAwMQ"
/// The Host a FakeHost is by default, and another.
let hostA = String(repeating: "a", count: 32)
let hostB = String(repeating: "b", count: 32)

func temporaryFile(_ name: String) -> URL {
    FileManager.default.temporaryDirectory.appendingPathComponent("hostcore-\(UUID().uuidString)").appendingPathComponent(name)
}
