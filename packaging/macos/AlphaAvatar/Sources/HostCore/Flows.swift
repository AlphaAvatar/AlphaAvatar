// What the native side does for the pages: deciding a request (the system's authentication
// bound to the request shown, then the Host's record of it), and Devices & access (verifying the
// person at this computer, then opening or closing the local window). Each outcome is said as it
// is: cancelled or failed authentication decides nothing; no answer is unknown.
import Foundation

public enum AuthResult: Equatable, Sendable { case verified, canceled, failed }

/// The operating system's authentication of whoever uses this computer (LocalAuthentication on
/// macOS): its prompt, and ending it.
public protocol Authenticator: Sendable {
    func authenticate(reason: String) async -> AuthResult
    func cancel()
}

public final class DecisionFlow: @unchecked Sendable {
    let api: @Sendable () async -> HostAPI?
    let keeper: DecisionKeeper
    let authenticator: Authenticator
    /// Told as a decision moves on (`requestId`, `phase`): the pages hear it as an event.
    let phase: @Sendable (String, String) -> Void

    public init(api: @escaping @Sendable () async -> HostAPI?, keeper: DecisionKeeper, authenticator: Authenticator, phase: @escaping @Sendable (String, String) -> Void) {
        self.api = api
        self.keeper = keeper
        self.authenticator = authenticator
        self.phase = phase
    }

    /// The request as the Host has it now, bound to what was shown; or why not.
    private enum Bound {
        case read(JSONObject, RequestFacts)
        case not(Outcome)
    }

    private func bound(_ api: HostAPI, _ requestId: String, _ shown: ShownRequest) async -> Bound {
        let read: (raw: JSONObject, facts: RequestFacts)?
        do {
            read = try await api.request(requestId)
        } catch let refusal as HostRefusal where refusal.code == "other_host" {
            return .not(.refused("other_host")) // Another Host answers here: nothing sent to it
        } catch {
            return .not(.refused("unreadable")) // Nothing sent: nothing decided
        }
        if let code = Binding.refusal(requestId, shown: shown, read: read?.facts) { return .not(.refused(code)) }
        return .read(read!.raw, read!.facts)
    }

    /// Approve request `requestId` of Host `host` (the one the page showed it from), as shown:
    /// every call is that Host's only (another answering refuses, having done nothing), and the
    /// decision held names it.
    public func approve(_ requestId: String, shown: ShownRequest, host: String) async -> Outcome {
        guard let api = await api()?.addressed(to: host) else { return .refused("unreadable") }
        guard await keeper.held() == nil else { return .busy }
        let raw: JSONObject, facts: RequestFacts
        switch await bound(api, requestId, shown) {
        case let .read(found, read): (raw, facts) = (found, read)
        case let .not(outcome): return outcome // Nothing begun, nothing sent
        }
        guard await keeper.begin(.approve, hostId: host, requestId: requestId, credentialSha256: shown.credentialSha256, request: raw) else {
            return .busy
        }

        phase(requestId, "authenticating")
        switch await authenticator.authenticate(reason: Binding.reason(facts)) {
        case .verified: break
        case .canceled:
            await keeper.finish(.canceled)
            return .canceled
        case .failed:
            await keeper.finish(.notVerified)
            return .notVerified
        }

        // Read again: the same request, still to decide, as shown.
        if case let .not(outcome) = await bound(api, requestId, shown) {
            await keeper.finish(outcome)
            return outcome
        }
        do {
            try await keeper.recording()
        } catch {
            await keeper.finish(.refused("not_written"))
            return .refused("not_written")
        }
        phase(requestId, "recording")
        let outcome: Outcome
        do {
            let answer = try await api.approve(requestId, expected: shown)
            let device = (answer["device"] as? JSONObject)?["id"] as? String
            outcome = device.map { .approved(deviceId: $0) } ?? .unknown
        } catch let refusal as HostRefusal {
            outcome = .refused(refusal.code)
        } catch {
            outcome = .unknown
        }
        await keeper.finish(outcome)
        return outcome
    }

    public func reject(_ requestId: String, host: String) async -> Outcome {
        guard let api = await api()?.addressed(to: host) else { return .refused("unreadable") }
        let read: (raw: JSONObject, facts: RequestFacts)?
        do {
            read = try await api.request(requestId)
        } catch let refusal as HostRefusal where refusal.code == "other_host" {
            return .refused("other_host")
        } catch {
            return .refused("unreadable")
        }
        guard let read, RequestFacts.decidable.contains(read.facts.kind) else { return .refused("not_found") }
        guard read.facts.state == "pending" else { return .refused("pairing_decided") }
        guard await keeper.begin(.reject, hostId: host, requestId: requestId, credentialSha256: read.facts.credentialSha256, request: read.raw) else {
            return .busy
        }
        do {
            try await keeper.recording()
        } catch {
            await keeper.finish(.refused("not_written"))
            return .refused("not_written")
        }
        phase(requestId, "recording")
        let outcome: Outcome
        do {
            _ = try await api.reject(requestId)
            outcome = .rejected
        } catch let refusal as HostRefusal {
            outcome = .refused(refusal.code)
        } catch {
            outcome = .unknown
        }
        await keeper.finish(outcome)
        return outcome
    }
}

/// The person at this computer, verified for Devices & access for a short while: a page never
/// asserts it, and once it lapses nothing is opened or closed until verified again.
public actor OwnerSession {
    private var until: Date?
    private let lasts: TimeInterval
    private let now: @Sendable () -> Date

    public init(lasts: TimeInterval = 300, now: @escaping @Sendable () -> Date = { Date() }) {
        self.lasts = lasts
        self.now = now
    }

    public func verify(_ authenticator: Authenticator) async -> AuthResult {
        let result = await authenticator.authenticate(reason: "open Devices & access on this computer")
        until = result == .verified ? now().addingTimeInterval(lasts) : nil
        return result
    }

    public func valid() -> Bool { until.map { now() < $0 } ?? false }

    /// Whether a verification has lapsed since (not cancelled, failed or never made).
    public func lapsed() -> Bool { until.map { now() >= $0 } ?? false }

    /// When the verification ends (milliseconds since 1970), while it lasts; nil otherwise.
    public func endsAt() -> Double? { valid() ? until.map { $0.timeIntervalSince1970 * 1000 } : nil }
}

public final class Recovery: @unchecked Sendable {
    let api: @Sendable () async -> HostAPI?
    let session: OwnerSession
    let authenticator: Authenticator

    public init(api: @escaping @Sendable () async -> HostAPI?, session: OwnerSession, authenticator: Authenticator) {
        self.api = api
        self.session = session
        self.authenticator = authenticator
    }

    public func verify() async -> String {
        switch await session.verify(authenticator) {
        case .verified: return "verified"
        case .canceled: return "canceled"
        case .failed: return "not_verified"
        }
    }

    /// Open (or close) the local window of Host `host` (the one the page shows), verified only,
    /// as operation `operation` (an ID the page made: a result not known is read by it,
    /// `operation(_:host:)`, never by one reading of the window); as the bridge answers it
    /// (`LocalChange`). Another Host answering refuses it (`other_host`), having done nothing.
    public func change(open: Bool, operation: String, host: String) async -> JSONObject {
        guard await session.valid() else { return ["outcome": "not_verified"] }
        guard let api = await api()?.addressed(to: host) else { return ["outcome": "refused", "code": "host_unavailable"] }
        do {
            let answer = open ? try await api.openLocal(operation: operation) : try await api.closeLocal(operation: operation)
            return ["outcome": "done", "window": answer["window"] ?? NSNull()]
        } catch let refusal as HostRefusal {
            return ["outcome": "refused", "code": refusal.code]
        } catch {
            return ["outcome": "unknown"]
        }
    }

    /// A new invitation on Host `host` (the one the page shows), verified only, as operation
    /// `operation` (an ID the page made), replacing the code the page saw (`replaces`): the Host
    /// makes it only while that is still its current code, so that one arriving late never ends a
    /// newer one. One whose answer was lost is asked about (`codeOperation`), never made again.
    public func invite(host: String, operation: String, replaces: String?) async -> JSONObject {
        await changed(host) { try await $0.newCode(operation: operation, replaces: replaces) }
    }

    /// Revoke device `deviceId` on Host `host`, verified only: what the Host answered, or not
    /// known. A revocation is the same however often it is sent: asked again, the Host revokes
    /// it, or says it is gone (`not_found`).
    public func revoke(_ deviceId: String, host: String) async -> JSONObject {
        await changed(host) { try await $0.revoke(deviceId) }
    }

    /// Host `host`'s remote access, verified only: its setting (with `requestId` and
    /// `baseRevision`, what became of that change, read back, never sent again) and how it stands,
    /// as `{"outcome": "done", "setting", "status"}`; refused (the Host's code: `other_host` when
    /// another Host answers here now, nothing read), or not known.
    public func remote(host: String, requestId: String?, baseRevision: Int?) async -> JSONObject {
        guard await session.valid() else { return ["outcome": "not_verified"] }
        guard let api = await api()?.addressed(to: host) else { return ["outcome": "refused", "code": "host_unavailable"] }
        do {
            let setting = try await api.remoteSetting(requestId: requestId, baseRevision: baseRevision)
            let status = try await api.remoteStatus()
            return ["outcome": "done", "setting": setting, "status": status]
        } catch let refusal as HostRefusal {
            return ["outcome": "refused", "code": refusal.code]
        } catch {
            return ["outcome": "unknown"]
        }
    }

    /// Set Host `host`'s remote access (each way in: on its network, from outside, by a relay),
    /// verified only, over `baseRevision` under the page's `requestId`: sent once, what the Host
    /// answered, or not known (read back with `remote`, never sent again).
    public func changeRemote(
        host: String, nearby: Bool, outside: Bool, relay: Bool, baseRevision: Int, requestId: String
    ) async -> JSONObject {
        await changed(host) {
            try await $0.changeRemote(nearby: nearby, outside: outside, relay: relay, baseRevision: baseRevision, requestId: requestId)
        }
    }

    /// Host `host`'s devices, as its own user reads them, verified only: a protected review, read
    /// from the Host only while the verification lasts (`not_verified`, `lapsed` when it ended
    /// since; nothing sent). `{"other_host": true}` when another Host answers here now. Throws
    /// when no Host can be read.
    public func devices(host: String) async throws -> Any {
        guard await session.valid() else { return ["outcome": "not_verified", "lapsed": await session.lapsed()] as JSONObject }
        guard let api = await api()?.addressed(to: host) else { throw BridgeError.unavailable }
        do {
            return try await api.devices()
        } catch let refusal as HostRefusal where refusal.code == "other_host" {
            return ["other_host": true] as JSONObject
        }
    }

    /// A change of the owner's, verified only, sent once to Host `host`: done with its answer,
    /// refused (the Host's code), or not known.
    private func changed(_ host: String, _ change: (HostAPI) async throws -> JSONObject) async -> JSONObject {
        guard await session.valid() else { return ["outcome": "not_verified"] }
        guard let api = await api()?.addressed(to: host) else { return ["outcome": "refused", "code": "host_unavailable"] }
        do {
            return ["outcome": "done", "answer": try await change(api)]
        } catch let refusal as HostRefusal {
            return ["outcome": "refused", "code": refusal.code]
        } catch {
            return ["outcome": "unknown"]
        }
    }

    /// The verification as it stands, asked of no Host: verified (until `endsAt`), lapsed since,
    /// or not verified (never, cancelled or failed). A page shows what it protects by it alone,
    /// whether a Host answers or not.
    public func sessionState() async -> JSONObject {
        if let ends = await session.endsAt() { return ["state": "verified", "endsAt": ends] }
        return ["state": await session.lapsed() ? "lapsed" : "unverified", "endsAt": NSNull()]
    }

    /// What became of the invitation asked for as `operation` on Host `host` (`CodeOperation`),
    /// verified only (it carries the invitation): asked, never made again. Null when that Host
    /// has no record of it now (not arrived yet, restarted since, no longer kept), which says
    /// neither that it ended nor that it was never made, and makes nothing either;
    /// `{"other_host": true}` when another Host answers here now; `not_verified` (`lapsed`) when
    /// the verification ended, nothing asked.
    public func codeOperation(_ operation: String, host: String) async throws -> Any {
        guard await session.valid() else { return ["outcome": "not_verified", "lapsed": await session.lapsed()] as JSONObject }
        guard let api = await api()?.addressed(to: host) else { throw BridgeError.unavailable }
        do {
            return try await api.codeOperation(operation)
        } catch let refusal as HostRefusal where refusal.code == "not_found" {
            return NSNull()
        } catch let refusal as HostRefusal where refusal.code == "other_host" {
            return ["other_host": true] as JSONObject
        }
    }

    /// What became of operation `operation` (`LocalOperation`) on Host `host`, the one it was
    /// made on: null when that very Host knows none (restarted since, or never received it);
    /// `{"other_host": true}` when another Host answers here now (nothing of its is taken);
    /// throws when no Host can be read.
    public func operation(_ operation: String, host: String) async throws -> Any {
        guard let api = await api()?.addressed(to: host) else { throw BridgeError.unavailable }
        do {
            return try await api.localOperation(operation)
        } catch let refusal as HostRefusal where refusal.code == "not_found" {
            return NSNull()
        } catch let refusal as HostRefusal where refusal.code == "other_host" {
            return ["other_host": true] as JSONObject
        }
    }
}
