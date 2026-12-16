// The Host's management API as the Host application uses it, through the local socket: the
// requests to decide, what became of one, the decisions, and the local window. Answers the page
// reads are passed on as the Host gave them (the page checks them against the protocol).
import Foundation

/// A refusal the Host gave, by its status and code (`{"error": {"code"}}`): nothing was done.
public struct HostRefusal: Error, Equatable {
    public let status: Int
    public let code: String
}

public typealias JSONObject = [String: Any]

public struct HostAPI: Sendable {
    let transport: HostTransport
    /// The Host its calls are meant for (`addressed(to:)`): another one answering refuses them
    /// (`HostRefusal` `other_host`), having done nothing. Nil: whichever Host answers.
    public let host: String?

    public init(transport: HostTransport, host: String? = nil) {
        self.transport = transport
        self.host = host
    }

    /// The same API, its calls meant for Host `host` only (nil: whichever answers).
    public func addressed(to host: String?) -> HostAPI { HostAPI(transport: transport, host: host) }

    /// The JSON the Host answered; a refusal thrown as `HostRefusal`, no answer as `TransportError`.
    func call(_ method: String, _ path: String, _ body: JSONObject? = nil) async throws -> JSONObject {
        let data = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        let answer = try await transport.send(method, path, body: data, host: host)
        let parsed = answer.body.isEmpty ? [:] : try JSONSerialization.jsonObject(with: answer.body)
        guard let object = parsed as? JSONObject else { throw TransportError.malformed }
        guard (200..<300).contains(answer.status) else {
            let code = (object["error"] as? JSONObject)?["code"] as? String ?? "refused"
            // A 5xx says nothing of what was done: not a refusal.
            if answer.status >= 500 { throw TransportError.unreachable("the Host failed (\(answer.status))") }
            throw HostRefusal(status: answer.status, code: code)
        }
        return object
    }

    public func pairing() async throws -> JSONObject { try await call("GET", "/api/pairing") }

    /// The request as the Host's own user reads it now, raw and as facts; nil when it has none
    /// under that ID.
    public func request(_ id: String) async throws -> (raw: JSONObject, facts: RequestFacts)? {
        let view = try await pairing()
        let requests = view["requests"] as? [JSONObject] ?? []
        guard let raw = requests.first(where: { $0["id"] as? String == id }), let facts = RequestFacts(raw) else {
            return nil
        }
        return (raw, facts)
    }

    public func decision(_ id: String, credentialSha256: String) async throws -> JSONObject {
        try await call("GET", "/api/pairing/requests/\(id)/decision?credential_sha256=\(credentialSha256)")
    }

    /// Approve naming it in full, as it was shown: the Host refuses (409 `pairing_mismatch`) a
    /// request that is not that one.
    public func approve(_ id: String, expected: ShownRequest) async throws -> JSONObject {
        let named: JSONObject = [
            "comparison_code": expected.comparisonCode,
            "credential_sha256": expected.credentialSha256,
            "scopes": expected.scopes,
        ]
        return try await call("POST", "/api/pairing/requests/\(id)/approve", named)
    }

    public func reject(_ id: String) async throws -> JSONObject {
        try await call("POST", "/api/pairing/requests/\(id)/reject", [:])
    }

    /// Open (or close) the local window, as operation `operation` (an ID made for it, by which
    /// what became of it is read: `localOperation`).
    public func openLocal(operation: String) async throws -> JSONObject {
        try await call("POST", "/api/pairing/local/open", ["operation": operation])
    }

    public func closeLocal(operation: String) async throws -> JSONObject {
        try await call("POST", "/api/pairing/local/close", ["operation": operation])
    }

    /// What became of an open or a close (`LocalOperation`); a refusal `not_found` when the Host
    /// knows none (it restarted since, or never had it).
    public func localOperation(_ operation: String) async throws -> JSONObject {
        try await call("GET", "/api/pairing/local/operations/\(operation)")
    }

    /// What became of the invitation asked for as `operation` (`CodeOperation`): never makes one.
    public func codeOperation(_ operation: String) async throws -> JSONObject {
        try await call("GET", "/api/pairing/codes/operations/\(operation)")
    }

    /// A new invitation (`IssuedCode`): the code before it invalidated, made only while that is
    /// still `replaces` (its generation as last seen; nil: none), else `pairing_code_changed`.
    public func newCode(operation: String, replaces: String?) async throws -> JSONObject {
        try await call("POST", "/api/pairing/codes", ["operation": operation, "replaces": replaces ?? NSNull()])
    }

    /// The paired devices (`DeviceList`).
    public func devices() async throws -> JSONObject { try await call("GET", "/api/devices") }

    /// Revoke a device (`DeviceAnswer`).
    public func revoke(_ deviceId: String) async throws -> JSONObject {
        try await call("DELETE", "/api/devices/\(deviceId)")
    }

    /// Remote access's setting (`RemoteSetting`); with `requestId` and `baseRevision`, what became
    /// of the change made under that request ID, read back (never sent again; reading back may seal
    /// a change not applied, the Host's own write of no effect).
    public func remoteSetting(requestId: String?, baseRevision: Int?) async throws -> JSONObject {
        guard let requestId, let baseRevision else { return try await call("GET", "/api/remote/setting") }
        return try await call("GET", "/api/remote/setting?request_id=\(requestId)&base_revision=\(baseRevision)")
    }

    /// How remote access stands (`RemoteStatus`).
    public func remoteStatus() async throws -> JSONObject { try await call("GET", "/api/remote/status") }

    /// Set remote access's whole setting over `baseRevision`, under the page's `requestId`
    /// (`RemoteSetting`): sent once; an answer lost is read back by `requestId`.
    public func changeRemote(nearby: Bool, outside: Bool, relay: Bool, baseRevision: Int, requestId: String) async throws -> JSONObject {
        let body: JSONObject = [
            "nearby": nearby, "outside": outside, "relay": relay, "base_revision": baseRevision, "request_id": requestId,
        ]
        return try await call("PUT", "/api/remote/setting", body)
    }

    public func windowShown(_ shown: Bool) async throws {
        _ = try await call("PUT", "/api/pairing/local/window", ["shown": shown])
    }

    public func status() async throws -> JSONObject { try await call("GET", "/api/host/status") }
}
