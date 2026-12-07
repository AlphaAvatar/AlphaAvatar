// What the application does each time it reads its Host (every 2 s, while it runs), decided here
// so that it is tested on any platform; the application only carries it out.
//
// - The App window is told to find this computer's Host again whenever another Host answers its
//   socket (another `host_id`, or the same started again: `started_at`), its service running
//   throughout or not, or the service's state changed: never trusting what answers by itself (the
//   App checks its identity, and another one is the user's to take).
// - The service is read again (`host locate`, a process of its own) when its socket stops or
//   starts answering, another Host answers, and otherwise every 30 s (10 s while it does not
//   answer).
// - Devices & access is brought up at a first device's request once per request, and told which
//   request waits each time, so its page, kept while the window is hidden, shows the new one.
import Foundation

public struct HostWatch: Sendable {
    public struct Tick: Equatable, Sendable {
        /// Read the service again.
        public let refresh: Bool
        /// Tell the App window to find this computer's Host again.
        public let findAgain: Bool
    }

    private var beat = 0
    private var answered: Bool?
    private var instance: String?
    private var told: ServiceState?
    private var broughtUpFor: String?

    public init() {}

    /// One reading: the Host's status as its socket answered it (nil: no answer).
    public mutating func tick(status: JSONObject?) -> Tick {
        let now = status != nil
        let seen = status.map { "\($0["host_id"] ?? "")|\($0["started_at"] ?? "")" }
        let another = answered != nil && seen != instance
        let flipped = answered != now
        let due = beat % (now ? 15 : 5) == 0
        answered = now
        instance = seen
        beat += 1
        return Tick(refresh: flipped || another || due, findAgain: another)
    }

    /// Whether the service's state is not the one the App window was last told of.
    public mutating func changed(_ state: ServiceState) -> Bool {
        defer { told = state }
        return told != state
    }

    /// Whether Devices & access is to be brought up for request `requestId`: once per request.
    public mutating func bringUp(for requestId: String) -> Bool {
        guard requestId != broughtUpFor else { return false }
        broughtUpFor = requestId
        return true
    }

    /// The first device's request waiting in a pairing view, if any.
    public static func waiting(in view: JSONObject) -> String? {
        let requests = view["requests"] as? [JSONObject] ?? []
        return requests.first { $0["kind"] as? String == "local" && $0["state"] as? String == "pending" }?["id"] as? String
    }
}
