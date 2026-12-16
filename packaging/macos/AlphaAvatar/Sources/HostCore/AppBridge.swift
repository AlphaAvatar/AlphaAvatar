// The App window's bridge, its native side (log §68.10): what the App's own window in the
// desktop application reaches, as the iOS App reaches its native module, and nothing of the Host
// window's (no pairing decision, no first authorization opened, no system authentication). Who
// may call at all (that window, its main frame, its scheme) is checked by the application before
// a message reaches here; here each operation is declared and its arguments checked.
//
// - `transport.*`, `crypto.*`: the native transport to Hosts (the iOS module's contract, the
//   same Swift code: `TransportPort`), and the Host identity's P-256 and SHA-256.
// - `records.*`: the application's records (`RecordFile`, in its Application Support).
// - `secrets.*`: the Keychain (`SecretVault`), this device only; never the records.
// - `local.*`: this computer's Host: the management service as the application runs it, and its
//   link (`LocalLink`: the reads a managing App makes, over the Host's local socket).
// - `nearby.*`: the Hosts announced on this network (`NearbyPort`: the shared DNS-SD browse),
//   candidates only, each change of what a browse found sent to the page by the application.
import Foundation

/// The native transport, as the iOS module's contract has it, in JSON.
public protocol TransportPort: Sendable {
    func open(runtime: String, owner: String)
    func send(owner: String, id: String, request: JSONObject) async -> JSONObject
    func cancel(owner: String, id: String)
    func close(owner: String) async
    func observe(owner: String, id: String, request: JSONObject) async -> JSONObject
    func networkKind() -> String
}

/// Browsing the Hosts announced on this network (DNS-SD `_alphaavatar._tcp`), as the iOS module's
/// `browse`/`endBrowse` do: a browse named by the page, its findings sent to the page as events by
/// the application around it (`{type: "nearby", ...}`), until it is ended.
public protocol NearbyPort: Sendable {
    func browse(id: String)
    func end(id: String)
}

/// The Host identity's cryptography, natively (CryptoKit on macOS).
public protocol CryptoPort: Sendable {
    func verifyP256(spki: String, signature: String, data: String) -> Bool
    /// SHA-256 of `data`, base64url without padding.
    func sha256(_ data: Data) -> String
}

/// The Keychain, as the App keeps its secrets: readable after the first unlock, this device only.
public protocol SecretVault: Sendable {
    func get(_ key: String) throws -> String?
    func set(_ key: String, _ value: String) throws
    func delete(_ key: String) throws
}

/// The application's records: a JSON object of strings in one file of its own (0600), written
/// whole and atomically, so a failed write leaves the last one.
public actor RecordFile {
    let file: URL
    private var loaded: [String: String]?

    public init(file: URL) {
        self.file = file
    }

    private func all() throws -> [String: String] {
        if let loaded { return loaded }
        guard FileManager.default.fileExists(atPath: file.path) else { return [:] }
        let data = try Data(contentsOf: file)
        guard let read = try JSONSerialization.jsonObject(with: data) as? [String: String] else { throw BridgeError.invalid("records") }
        loaded = read
        return read
    }

    private func write(_ records: [String: String]) throws {
        let directory = file.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let data = try JSONSerialization.data(withJSONObject: records, options: [.sortedKeys])
        try data.write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        loaded = records
    }

    public func get(_ key: String) throws -> String? { try all()[key] }

    public func set(_ key: String, _ value: String) throws {
        var records = try all()
        records[key] = value
        try write(records)
    }

    public func delete(_ key: String) throws {
        var records = try all()
        guard records.removeValue(forKey: key) != nil else { return }
        try write(records)
    }
}

/// What the App window's bridge serves, from the application around it.
public struct AppBridgeContext: Sendable {
    public let transport: TransportPort
    public let crypto: CryptoPort
    public let records: RecordFile
    public let secrets: SecretVault
    public let link: LocalLink
    /// The management service, as `ServiceState.json` has it (`start`: started first, if needed).
    public let service: @Sendable (_ start: Bool) async -> JSONObject
    public let devicesAndAccess: @Sendable () async -> Void
    /// Browsing this network; nil where the application gives none (`nearby.*` then unsupported).
    public let nearby: NearbyPort?

    public init(
        transport: TransportPort, crypto: CryptoPort, records: RecordFile, secrets: SecretVault, link: LocalLink,
        service: @escaping @Sendable (_ start: Bool) async -> JSONObject,
        devicesAndAccess: @escaping @Sendable () async -> Void,
        nearby: NearbyPort? = nil
    ) {
        self.transport = transport
        self.crypto = crypto
        self.records = records
        self.secrets = secrets
        self.link = link
        self.service = service
        self.devicesAndAccess = devicesAndAccess
        self.nearby = nearby
    }
}

public final class AppBridgeRouter: @unchecked Sendable {
    static let operations: Set<String> = [
        "transport.open", "transport.send", "transport.cancel", "transport.close", "transport.observe", "transport.networkKind",
        "crypto.verifyP256", "crypto.sha256",
        "records.get", "records.set", "records.delete",
        "secrets.get", "secrets.set", "secrets.delete",
        "local.service", "local.start", "local.send", "local.devicesAndAccess",
        "nearby.browse", "nearby.end",
    ]
    static let methods: Set<String> = ["GET", "POST", "PUT", "PATCH", "DELETE"]
    /// A record or a secret is at most this long (the saved Hosts are far smaller).
    static let valueLimit = 1 << 20

    let context: AppBridgeContext

    public init(context: AppBridgeContext) {
        self.context = context
    }

    private static func string(_ args: JSONObject, _ name: String, _ pattern: String) throws -> String {
        guard let value = args[name] as? String, value.range(of: "^\(pattern)$", options: .regularExpression) != nil else {
            throw BridgeError.invalid(name)
        }
        return value
    }

    static func key(_ args: JSONObject) throws -> String { try string(args, "key", "[A-Za-z0-9._-]{1,200}") }
    static func owner(_ args: JSONObject, _ name: String) throws -> String { try string(args, name, "[A-Za-z0-9._/-]{1,200}") }

    static func value(_ args: JSONObject) throws -> String {
        guard let value = args["value"] as? String, value.utf8.count <= valueLimit else { throw BridgeError.invalid("value") }
        return value
    }

    /// A relay as a request names it: absent or null (direct), or `{host, port}` (a host of at most
    /// 253 characters, a port in range), nothing else.
    static func relayValid(_ request: JSONObject) -> Bool {
        guard let relay = request["relay"], !(relay is NSNull) else { return true }
        guard let relay = relay as? JSONObject, Set(relay.keys) == ["host", "port"],
              let host = relay["host"] as? String, !host.isEmpty, host.utf8.count <= 253,
              let port = relay["port"] as? Int, (1...65_535).contains(port)
        else { return false }
        return true
    }

    /// A transport request as the iOS module takes it: an http(s) URL, a known method, headers and
    /// a body of strings, a deadline, at most a pin and a relay.
    static func request(_ args: JSONObject, observing: Bool) throws -> JSONObject {
        guard let request = args["request"] as? JSONObject, let url = request["url"] as? String,
              let scheme = URL(string: url)?.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let timeout = request["timeoutMs"] as? Double, timeout > 0, timeout <= 120_000,
              relayValid(request)
        else { throw BridgeError.invalid("request") }
        if observing {
            guard request["version"] is String, request["protocol"] is String else { throw BridgeError.invalid("request") }
            return request
        }
        guard let method = request["method"] as? String, methods.contains(method),
              request["headers"] as? [String: String] != nil,
              request["body"] == nil || request["body"] is NSNull || (request["body"] as? String)?.utf8.count ?? .max <= valueLimit,
              request["pin"] == nil || request["pin"] is NSNull || request["pin"] is String
        else { throw BridgeError.invalid("request") }
        return request
    }

    /// One message, `{op, args}`: its answer, JSON as the page reads it.
    public func handle(_ message: Any) async throws -> Any {
        guard let message = message as? JSONObject, let op = message["op"] as? String else { throw BridgeError.invalid("message") }
        guard Self.operations.contains(op) else { throw BridgeError.unsupported(op) }
        let args = message["args"] as? JSONObject ?? [:]
        switch op {
        case "transport.open":
            context.transport.open(runtime: try Self.owner(args, "runtime"), owner: try Self.owner(args, "owner"))
            return [:] as JSONObject
        case "transport.send":
            return await context.transport.send(owner: try Self.owner(args, "owner"), id: try Self.owner(args, "id"), request: try Self.request(args, observing: false))
        case "transport.cancel":
            context.transport.cancel(owner: try Self.owner(args, "owner"), id: try Self.owner(args, "id"))
            return [:] as JSONObject
        case "transport.close":
            await context.transport.close(owner: try Self.owner(args, "owner"))
            return [:] as JSONObject
        case "transport.observe":
            return await context.transport.observe(owner: try Self.owner(args, "owner"), id: try Self.owner(args, "id"), request: try Self.request(args, observing: true))
        case "transport.networkKind":
            return context.transport.networkKind()
        case "crypto.verifyP256":
            let part = { (name: String) throws -> String in try Self.string(args, name, "[A-Za-z0-9_-]{1,4096}") }
            return context.crypto.verifyP256(spki: try part("spki"), signature: try part("signature"), data: try part("data"))
        case "crypto.sha256":
            guard let encoded = args["data"] as? String, let data = Self.decoded(encoded), data.count <= Self.valueLimit else { throw BridgeError.invalid("data") }
            return context.crypto.sha256(data)
        case "records.get":
            return try await context.records.get(try Self.key(args)) ?? NSNull()
        case "records.set":
            try await context.records.set(try Self.key(args), try Self.value(args))
            return [:] as JSONObject
        case "records.delete":
            try await context.records.delete(try Self.key(args))
            return [:] as JSONObject
        case "secrets.get":
            return try context.secrets.get(try Self.key(args)) ?? NSNull()
        case "secrets.set":
            try context.secrets.set(try Self.key(args), try Self.value(args))
            return [:] as JSONObject
        case "secrets.delete":
            try context.secrets.delete(try Self.key(args))
            return [:] as JSONObject
        case "local.service":
            return await context.service(false)
        case "local.start":
            return await context.service(true)
        case "local.send":
            return await send(args)
        case "local.devicesAndAccess":
            await context.devicesAndAccess()
            return [:] as JSONObject
        case "nearby.browse":
            guard let nearby = context.nearby else { throw BridgeError.unsupported(op) }
            nearby.browse(id: try Self.owner(args, "id"))
            return [:] as JSONObject
        case "nearby.end":
            guard let nearby = context.nearby else { throw BridgeError.unsupported(op) }
            nearby.end(id: try Self.owner(args, "id"))
            return [:] as JSONObject
        default:
            throw BridgeError.unsupported(op)
        }
    }

    /// A request to this computer's Host over the link: an answer, or why there is none (a
    /// request the link refuses never reaches the socket).
    private func send(_ args: JSONObject) async -> JSONObject {
        guard let method = args["method"] as? String, let path = args["path"] as? String, path.hasPrefix("/") else {
            return ["ok": false, "failure": "refused"]
        }
        let body = (args["body"] as? String).map { Data($0.utf8) }
        do {
            let response = try await context.link.send(method, path, body: body)
            return ["ok": true, "status": response.status, "text": String(decoding: response.body, as: UTF8.self)]
        } catch LinkError.refused {
            return ["ok": false, "failure": "refused"]
        } catch LinkError.unavailable {
            return ["ok": false, "failure": "unavailable"]
        } catch {
            return ["ok": false, "failure": "network"]
        }
    }

    static func decoded(_ text: String) -> Data? {
        var standard = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while standard.count % 4 != 0 { standard += "=" }
        return Data(base64Encoded: standard)
    }
}
