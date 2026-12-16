#if canImport(AppKit)
import CryptoKit
import Foundation
import HostCore
import Security

// The App window's native parts on macOS: the transport shared with the iOS App
// (Shared/PinningTransport.swift: avatar-app/modules/alphaavatar-transport/apple) behind the App
// window's bridge (its request and outcome types in Transport.swift), CryptoKit, and the Keychain.

/// The relay a request names (`{host, port}`, checked by the bridge: `AppBridgeRouter.request`);
/// nil for none.
private func relayOf(_ request: JSONObject) -> RelayEndpoint? {
    guard let relay = request["relay"] as? JSONObject, let host = relay["host"] as? String, let port = relay["port"] as? Int
    else { return nil }
    return RelayEndpoint(host: host, port: port)
}

extension TransportOutcome {
    /// As the App window's bridge answers it: absent values are null.
    var json: JSONObject {
        [
            "ok": ok, "status": status, "text": text, "tls": tls ?? NSNull(), "spki": spki ?? NSNull(),
            "failure": failure ?? NSNull(), "message": message ?? NSNull(),
        ]
    }
}

/// The shared transport, as the App window's bridge drives it; the network path it watches.
struct PinningPort: TransportPort {
    let network: NetworkPath

    func open(runtime: String, owner: String) { PinningTransport.shared.open(runtime: runtime, owner: owner) }

    func send(owner: String, id: String, request: JSONObject) async -> JSONObject {
        var made = TransportRequest()
        made.method = request["method"] as? String ?? "GET"
        made.url = request["url"] as? String ?? ""
        made.headers = request["headers"] as? [String: String] ?? [:]
        made.body = request["body"] as? String
        made.timeoutMs = request["timeoutMs"] as? Double ?? 10_000
        made.pin = request["pin"] as? String
        made.relayEndpoint = relayOf(request)
        return await PinningTransport.shared.send(owner: owner, id: id, request: made).json
    }

    func cancel(owner: String, id: String) { PinningTransport.shared.cancel(owner: owner, id: id) }

    func close(owner: String) async { PinningTransport.shared.close(owner: owner) }

    func observe(owner: String, id: String, request: JSONObject) async -> JSONObject {
        var made = ObserveRequest()
        made.url = request["url"] as? String ?? ""
        made.version = request["version"] as? String ?? ""
        made.protocol = request["protocol"] as? String ?? ""
        made.timeoutMs = request["timeoutMs"] as? Double ?? 5_000
        made.relayEndpoint = relayOf(request)
        return await PinningTransport.shared.observe(owner: owner, id: id, request: made).json
    }

    func networkKind() -> String { network.current }
}

struct NativeCrypto: CryptoPort {
    func verifyP256(spki: String, signature: String, data: String) -> Bool {
        IdentitySignature.verify(spki: spki, signature: signature, data: data)
    }

    func sha256(_ data: Data) -> String {
        Data(SHA256.hash(data: data)).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

/// The App's secrets in the Keychain (generic passwords of this application's service), readable
/// after the first unlock, on this device only: never synchronized, never in the records.
struct KeychainVault: SecretVault {
    static let service = "AlphaAvatar"

    struct Failure: Error {
        let status: OSStatus
    }

    private func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service, kSecAttrAccount as String: key]
    }

    func get(_ key: String) throws -> String? {
        var found: AnyObject?
        var asked = query(key)
        asked[kSecReturnData as String] = true
        asked[kSecMatchLimit as String] = kSecMatchLimitOne
        let status = SecItemCopyMatching(asked as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data else { throw Failure(status: status) }
        return String(data: data, encoding: .utf8)
    }

    func set(_ key: String, _ value: String) throws {
        let data = Data(value.utf8)
        let updated = SecItemUpdate(query(key) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if updated == errSecSuccess { return }
        guard updated == errSecItemNotFound else { throw Failure(status: updated) }
        var added = query(key)
        added[kSecValueData as String] = data
        added[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(added as CFDictionary, nil)
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    func delete(_ key: String) throws {
        let status = SecItemDelete(query(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }
}
#endif
