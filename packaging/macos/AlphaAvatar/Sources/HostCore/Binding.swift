// An approval is bound to the request its approver was shown: the native side reads the request
// itself before the system's authentication and again after it, and approves only the same
// request (its ID, comparison code, credential hash and scopes), made on this computer or with
// an invitation, still pending, naming those values to the Host, which refuses any other.
import Foundation

public struct ShownRequest: Equatable, Sendable {
    public let comparisonCode: String
    public let credentialSha256: String
    public let scopes: [String]

    public init(comparisonCode: String, credentialSha256: String, scopes: [String]) {
        self.comparisonCode = comparisonCode
        self.credentialSha256 = credentialSha256
        self.scopes = scopes
    }
}

/// What of a request the binding reads, from the Host's own view of it.
public struct RequestFacts: Equatable, Sendable {
    /// The kinds of request the Host's own user decides here: one made on this computer, and
    /// one made with an invitation (another device).
    public static let decidable: Set<String> = ["local", "invitation"]

    public let id: String
    public let kind: String
    public let state: String
    public let deviceName: String
    public let comparisonCode: String
    public let credentialSha256: String
    public let scopes: [String]

    public init?(_ raw: JSONObject) {
        guard let id = raw["id"] as? String, let kind = raw["kind"] as? String, let state = raw["state"] as? String,
              let name = raw["device_name"] as? String, let code = raw["comparison_code"] as? String,
              let hash = raw["credential_sha256"] as? String, let scopes = raw["scopes"] as? [String]
        else { return nil }
        self.id = id
        self.kind = kind
        self.state = state
        self.deviceName = name
        self.comparisonCode = code
        self.credentialSha256 = hash
        self.scopes = scopes
    }
}

public enum Binding {
    /// Why `read` is not the request shown as `requestId`, still to decide (a Host code); nil
    /// when it is.
    public static func refusal(_ requestId: String, shown: ShownRequest, read: RequestFacts?) -> String? {
        guard let read else { return "not_found" }
        guard read.id == requestId, RequestFacts.decidable.contains(read.kind) else { return "pairing_mismatch" }
        guard read.state == "pending" else { return "pairing_decided" }
        let same = read.comparisonCode == shown.comparisonCode
            && read.credentialSha256 == shown.credentialSha256
            && Set(read.scopes) == Set(shown.scopes)
        return same ? nil : "pairing_mismatch"
    }

    /// The system prompt's reason: who asks, the code to compare, and what it grants.
    public static func reason(_ read: RequestFacts) -> String {
        let code = read.comparisonCode.prefix(3) + " " + read.comparisonCode.dropFirst(3)
        let access = read.scopes.map { $0 == "pair" ? "manage device access" : $0 == "manage" ? "manage this Host" : $0 }
        return "approve “\(read.deviceName)” (code \(code)) to \(access.joined(separator: " and "))"
    }
}
