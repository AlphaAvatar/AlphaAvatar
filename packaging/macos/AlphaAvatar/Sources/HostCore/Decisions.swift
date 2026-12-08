// The decision the native side holds: one at a time, under way (authenticating, recording) or
// recorded with no reliable answer (unknown). It is the native side's, not a page's: a page
// closed, or the application restarted, finds it again and checks the original request; nothing
// is decided again meanwhile. It is written down before a decision is sent to the Host, and kept
// until its outcome is known (by its answer, or by a page that read what became of it). It names
// the Host it was made on: what another Host answers says nothing of it, and never ends it.
import Foundation

public enum Outcome: Equatable, Sendable {
    case approved(deviceId: String)
    case rejected
    case canceled
    case notVerified
    case refused(String)
    case unknown
    case busy

    /// As the bridge answers it (`HostWindowOutcome` in the App's platform/desktop/host-window.ts).
    public var json: JSONObject {
        switch self {
        case let .approved(deviceId): return ["outcome": "approved", "deviceId": deviceId]
        case .rejected: return ["outcome": "rejected"]
        case .canceled: return ["outcome": "canceled"]
        case .notVerified: return ["outcome": "not_verified"]
        case let .refused(code): return ["outcome": "refused", "code": code]
        case .unknown: return ["outcome": "unknown"]
        case .busy: return ["outcome": "busy"]
        }
    }
}

public struct HeldDecision: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case approve, reject }
    public enum Phase: String, Codable, Sendable { case authenticating, recording, unknown }

    public let decision: Kind
    public var phase: Phase
    /// The Host it was made on (`host_id`); nil for one written down before Hosts were named
    /// (only what that request's own records say ends it then).
    public let hostId: String?
    public let requestId: String
    public let credentialSha256: String
    /// The request as the Host had it when the decision began (its JSON), for a page to show.
    public let request: Data

    public var json: JSONObject {
        let shown = (try? JSONSerialization.jsonObject(with: request)) ?? [:]
        return ["decision": decision.rawValue, "phase": phase.rawValue, "hostId": hostId ?? NSNull(), "request": shown]
    }
}

public actor DecisionKeeper {
    private let file: URL?
    private var current: HeldDecision?
    private var waiting: [CheckedContinuation<Outcome, Never>] = []

    /// `file`: where a decision being recorded is written down. One found there (the application
    /// stopped while it was recorded) is held as unknown.
    public init(file: URL?) {
        self.file = file
        if let file, let data = try? Data(contentsOf: file), var found = try? JSONDecoder().decode(HeldDecision.self, from: data) {
            found.phase = .unknown
            current = found
        }
    }

    public func held() -> HeldDecision? { current }

    /// Begin a decision: refused (false) while another is held.
    public func begin(_ decision: HeldDecision.Kind, hostId: String, requestId: String, credentialSha256: String, request: JSONObject) -> Bool {
        guard current == nil else { return false }
        let raw = (try? JSONSerialization.data(withJSONObject: request)) ?? Data("{}".utf8)
        current = HeldDecision(decision: decision, phase: .authenticating, hostId: hostId, requestId: requestId, credentialSha256: credentialSha256, request: raw)
        return true
    }

    /// About to send the decision: written down first. Not written, it is not sent.
    public func recording() throws {
        guard var held = current else { return }
        held.phase = .recording
        if let file {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(held).write(to: file, options: .atomic)
        }
        current = held
    }

    /// Its outcome: known, it is let go; unknown, it is kept (written down) until settled.
    public func finish(_ outcome: Outcome) {
        if outcome == .unknown {
            current?.phase = .unknown
            if let file, let held = current { try? JSONEncoder().encode(held).write(to: file, options: .atomic) }
        } else {
            current = nil
            if let file { try? FileManager.default.removeItem(at: file) }
        }
        let woken = waiting
        waiting = []
        woken.forEach { $0.resume(returning: outcome) }
    }

    /// The outcome of the decision under way, once it ends; at once for one not known (or none).
    public func outcome() async -> Outcome {
        guard let held = current, held.phase != .unknown else { return .unknown }
        return await withCheckedContinuation { waiting.append($0) }
    }

    /// A page read what became of this decision from the Host it was made on (`hostId`): let go,
    /// if it is the one held, not known, and that Host's. Another Host's reading never ends it.
    public func settle(_ requestId: String, hostId: String?) {
        guard let held = current, held.requestId == requestId, held.phase == .unknown else { return }
        if let made = held.hostId, made != hostId { return }
        current = nil
        if let file { try? FileManager.default.removeItem(at: file) }
    }
}
