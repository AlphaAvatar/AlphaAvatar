// The bridge's native side, as the window's pages reach it: the operations it declares, their
// arguments checked, nothing else. A page passes no "authenticated" mark and none is taken: the
// operations that decide or open verify by themselves (`DecisionFlow`, `Recovery`). Who may call
// at all (the application's own pages, their main frame) is checked by the application before
// a message reaches here.
import Foundation

public enum BridgeError: Error, Equatable {
    case unsupported(String)
    case invalid(String)
    case unavailable
}

/// What the bridge serves, from the application around it.
public struct BridgeContext: Sendable {
    public let api: @Sendable () async -> HostAPI?
    public let host: @Sendable () async -> JSONObject
    public let service: @Sendable (_ start: Bool) async -> JSONObject
    public let openApp: @Sendable () async -> Void
    public let close: @Sendable () async -> Void

    public init(
        api: @escaping @Sendable () async -> HostAPI?,
        host: @escaping @Sendable () async -> JSONObject,
        service: @escaping @Sendable (_ start: Bool) async -> JSONObject,
        openApp: @escaping @Sendable () async -> Void,
        close: @escaping @Sendable () async -> Void
    ) {
        self.api = api
        self.host = host
        self.service = service
        self.openApp = openApp
        self.close = close
    }
}

public final class BridgeRouter: @unchecked Sendable {
    static let operations: Set<String> = [
        "pairing", "decision", "held", "approve", "reject", "outcome", "cancelAuthentication", "settled", "close",
        "host", "service", "openApp", "verify", "openLocal", "closeLocal", "localOperation", "session", "codeOperation", "invite", "devices", "revoke",
        "remote", "changeRemote",
    ]

    let context: BridgeContext
    let flow: DecisionFlow
    let keeper: DecisionKeeper
    let recovery: Recovery
    let authenticator: Authenticator

    public init(context: BridgeContext, flow: DecisionFlow, keeper: DecisionKeeper, recovery: Recovery, authenticator: Authenticator) {
        self.context = context
        self.flow = flow
        self.keeper = keeper
        self.recovery = recovery
        self.authenticator = authenticator
    }

    private static func string(_ args: JSONObject, _ name: String, _ pattern: String) throws -> String {
        guard let value = args[name] as? String, value.range(of: "^\(pattern)$", options: .regularExpression) != nil else {
            throw BridgeError.invalid(name)
        }
        return value
    }

    static func requestId(_ args: JSONObject) throws -> String { try string(args, "requestId", "[A-Za-z0-9_-]{16,64}") }
    static func sha(_ args: JSONObject) throws -> String { try string(args, "credentialSha256", "[0-9a-f]{64}") }
    static func operation(_ args: JSONObject) throws -> String { try string(args, "operation", "[A-Za-z0-9_-]{22}") }
    static func host(_ args: JSONObject) throws -> String { try string(args, "hostId", "[a-z2-7]{32}") }
    static func device(_ args: JSONObject) throws -> String { try string(args, "deviceId", "[0-9a-f]{16}") }
    /// The code generation an invitation replaces (16 hex digits), or none (`null`): always given.
    static func replaces(_ args: JSONObject) throws -> String? {
        guard args.keys.contains("replaces") else { throw BridgeError.invalid("replaces") }
        return args["replaces"] is NSNull ? nil : try string(args, "replaces", "[0-9a-f]{16}")
    }
    /// A remote access change's request ID (22 base64url characters, the page's own).
    static func remoteRequest(_ args: JSONObject) throws -> String { try string(args, "requestId", "[A-Za-z0-9_-]{22}") }

    /// A boolean named `name`, a JSON boolean only (never a number standing for one).
    static func flag(_ args: JSONObject, _ name: String) throws -> Bool {
        guard let value = args[name] else { throw BridgeError.invalid(name) }
        #if canImport(Darwin)
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { throw BridgeError.invalid(name) }
        return number.boolValue
        #else
        guard let flag = value as? Bool else { throw BridgeError.invalid(name) }
        return flag
        #endif
    }

    /// A revision: a whole number, 0 or more (never a boolean standing for one).
    static func revision(_ args: JSONObject) throws -> Int {
        guard let value = args["baseRevision"] else { throw BridgeError.invalid("baseRevision") }
        #if canImport(Darwin)
        if let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() { throw BridgeError.invalid("baseRevision") }
        #endif
        guard let revision = value as? Int, revision >= 0 else { throw BridgeError.invalid("baseRevision") }
        return revision
    }

    /// A change to read back: its request ID and base revision, both or neither (`null` or absent).
    static func readBack(_ args: JSONObject) throws -> (requestId: String, baseRevision: Int)? {
        let given = { (name: String) in args[name] != nil && !(args[name] is NSNull) }
        switch (given("requestId"), given("baseRevision")) {
        case (false, false): return nil
        case (true, true): return (try remoteRequest(args), try revision(args))
        default: throw BridgeError.invalid("requestId")
        }
    }

    /// A Host ID, or none (`null`: a decision held from before Hosts were named).
    static func optionalHost(_ args: JSONObject) throws -> String? { args["hostId"] is NSNull || args["hostId"] == nil ? nil : try host(args) }

    static func shown(_ args: JSONObject) throws -> ShownRequest {
        let code = try string(args, "comparisonCode", "[0-9]{6}")
        guard let scopes = args["scopes"] as? [String], !scopes.isEmpty, Set(scopes).isSubset(of: ["manage", "pair"]) else {
            throw BridgeError.invalid("scopes")
        }
        return ShownRequest(comparisonCode: code, credentialSha256: try sha(args), scopes: scopes)
    }

    private func api() async throws -> HostAPI {
        guard let api = await context.api() else { throw BridgeError.unavailable }
        return api
    }

    /// One message, `{op, args}`: its answer, JSON as the page reads it.
    public func handle(_ message: Any) async throws -> Any {
        guard let message = message as? JSONObject, let op = message["op"] as? String else { throw BridgeError.invalid("message") }
        guard Self.operations.contains(op) else { throw BridgeError.unsupported(op) }
        let args = message["args"] as? JSONObject ?? [:]
        switch op {
        case "pairing":
            return try await api().pairing()
        case "decision":
            // Addressed to the Host the decision was made on: another one answering is said so,
            // never read as that Host's records.
            let api = try await api().addressed(to: try Self.optionalHost(args))
            do {
                return try await api.decision(try Self.requestId(args), credentialSha256: try Self.sha(args))
            } catch let refusal as HostRefusal where refusal.code == "other_host" {
                return ["other_host": true] as JSONObject
            }
        case "held":
            return await keeper.held()?.json ?? NSNull()
        case "approve":
            return await flow.approve(try Self.requestId(args), shown: try Self.shown(args), host: try Self.host(args)).json
        case "reject":
            return await flow.reject(try Self.requestId(args), host: try Self.host(args)).json
        case "outcome":
            return await keeper.outcome().json
        case "cancelAuthentication":
            authenticator.cancel()
            return [:] as JSONObject
        case "settled":
            await keeper.settle(try Self.requestId(args), hostId: try Self.optionalHost(args))
            return [:] as JSONObject
        case "close":
            await context.close()
            return [:] as JSONObject
        case "host":
            return await context.host()
        case "service":
            guard let action = args["action"] as? String, action == "start" || action == "stop" else { throw BridgeError.invalid("action") }
            return await context.service(action == "start")
        case "openApp":
            await context.openApp()
            return [:] as JSONObject
        case "verify":
            return await recovery.verify()
        case "openLocal":
            return await recovery.change(open: true, operation: try Self.operation(args), host: try Self.host(args))
        case "closeLocal":
            return await recovery.change(open: false, operation: try Self.operation(args), host: try Self.host(args))
        case "localOperation":
            return try await recovery.operation(try Self.operation(args), host: try Self.host(args))
        case "session":
            return await recovery.sessionState()
        case "codeOperation":
            return try await recovery.codeOperation(try Self.operation(args), host: try Self.host(args))
        case "invite":
            return await recovery.invite(host: try Self.host(args), operation: try Self.operation(args), replaces: try Self.replaces(args))
        case "devices":
            return try await recovery.devices(host: try Self.host(args))
        case "revoke":
            return await recovery.revoke(try Self.device(args), host: try Self.host(args))
        case "remote":
            let host = try Self.host(args)
            let read = try Self.readBack(args)
            return await recovery.remote(host: host, requestId: read?.requestId, baseRevision: read?.baseRevision)
        case "changeRemote":
            return await recovery.changeRemote(
                host: try Self.host(args), nearby: try Self.flag(args, "nearby"), outside: try Self.flag(args, "outside"),
                relay: try Self.flag(args, "relay"), baseRevision: try Self.revision(args), requestId: try Self.remoteRequest(args))
        default:
            throw BridgeError.unsupported(op)
        }
    }
}
