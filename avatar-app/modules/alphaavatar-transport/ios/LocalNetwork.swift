import Foundation
import Network

/// iOS's Local Network privacy setting for this App, as a TCP connection to a device on the local
/// network finds it (plan §13.11; TN3179); nothing is sent over the connection. There is no API
/// to read the setting, and while the system's alert is up it may deny an operation before the
/// person has answered: so `localNetworkDenied` says only that the App may not reach it now
/// (`blocked`), never whether the person has decided.
///
/// - `check`: within a deadline. `blocked` when the connection waits with its path unsatisfied
///   for `localNetworkDenied`; `allowed` once it got through (ready, or refused by the host
///   itself: reached, nothing listening there); `unknown` otherwise (no answer in time, another
///   reason): never a guess either way.
/// - `watch`: no deadline. The connection is let wait (the system retries it once access is
///   granted, in its alert or in Settings), and `allowed` is told once it gets through; `ended`
///   when it fails or is ended (`end`, `endAll`), as a page that no longer needs it ends it.
///
/// A probe ends once (`said`), under its lock with its connection's start: one ended before it
/// started never starts, and one started is always one its end reaches. A watch is registered
/// and started before `watch` returns, so an `end` made after it (the JavaScript thread calls
/// both, in order) always finds it.
final class LocalNetwork: @unchecked Sendable {
  private let lock = NSLock()
  private let connection: NWConnection
  private let watching: Bool
  /// How it ends, once decided; and who is told, until then.
  private var said: String?
  private var told: (@Sendable (String) -> Void)?

  private init(_ connection: NWConnection, watching: Bool) {
    self.connection = connection
    self.watching = watching
  }

  /// End it, once: its connection cancelled (one not started yet never starts) and let go of
  /// (its handler holds this probe), and who waits told outside the lock.
  fileprivate func finish(_ end: String) {
    let tell: (@Sendable (String) -> Void)? = lock.withLock {
      guard said == nil else { return nil }
      said = end
      connection.stateUpdateHandler = nil
      connection.cancel()
      let taken = told
      told = nil
      return taken
    }
    tell?(end)
  }

  private func changed(_ state: NWConnection.State) {
    switch state {
    case .ready:
      finish("allowed")
    case .waiting(let error):
      if case .posix(let code) = error, code == .ECONNREFUSED {
        finish("allowed")
      } else if !watching, connection.currentPath?.unsatisfiedReason == .localNetworkDenied {
        finish("blocked")
      }
    // Else waiting: a check ends at its deadline; a watch waits on.
    case .failed, .cancelled:
      finish(watching ? "ended" : "unknown")
    default:
      break
    }
  }

  private static func probe(host: String, port: Int, watching: Bool) -> LocalNetwork? {
    guard (1...65_535).contains(port), let port = NWEndpoint.Port(rawValue: UInt16(port)) else {
      return nil
    }
    return LocalNetwork(NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp), watching: watching)
  }

  /// Start it, `told` its end; how it ended instead, when it ended before starting.
  private func run(on queue: DispatchQueue, told: @escaping @Sendable (String) -> Void) -> String? {
    lock.withLock {
      if let said { return said }
      self.told = told
      connection.stateUpdateHandler = { [self] state in changed(state) }
      connection.start(queue: queue)
      return nil
    }
  }

  static func check(host: String, port: Int, timeoutMs: Double) async -> String {
    guard let probe = probe(host: host, port: port, watching: false) else { return "unknown" }
    let queue = DispatchQueue(label: "alphaavatar.local-network")
    return await withCheckedContinuation { continuation in
      if let said = probe.run(on: queue, told: { continuation.resume(returning: $0) }) {
        continuation.resume(returning: said)
        return
      }
      queue.asyncAfter(deadline: .now() + .milliseconds(Int(max(0, timeoutMs)))) { [probe] in
        probe.finish("unknown")
      }
    }
  }

  /// Watch `id`, registered and started before this returns; `told` its end once: `allowed`, or
  /// `ended` (an address it cannot take, an `id` already watching, failed, ended).
  static func watch(id: String, host: String, port: Int, told: @escaping @Sendable (String) -> Void) {
    guard let probe = probe(host: host, port: port, watching: true), LocalNetworkWatches.shared.add(id, probe) else {
      told("ended")
      return
    }
    let queue = DispatchQueue(label: "alphaavatar.local-network.watch")
    let ending: @Sendable (String) -> Void = { said in
      LocalNetworkWatches.shared.remove(id, probe)
      told(said)
    }
    if let said = probe.run(on: queue, told: ending) { ending(said) }
  }

  /// End the watch `id` (told `ended`); for one not watching (ended already), nothing.
  static func end(id: String) {
    LocalNetworkWatches.shared.take(id)?.finish("ended")
  }

  /// End every watch (the module going away).
  static func endAll() {
    for probe in LocalNetworkWatches.shared.takeAll() { probe.finish("ended") }
  }
}

/// The watches under way, by the ID their caller gave.
private final class LocalNetworkWatches: @unchecked Sendable {
  static let shared = LocalNetworkWatches()
  private let lock = NSLock()
  private var probes: [String: LocalNetwork] = [:]

  /// False when `id` is watching already.
  func add(_ id: String, _ probe: LocalNetwork) -> Bool {
    lock.withLock {
      guard probes[id] == nil else { return false }
      probes[id] = probe
      return true
    }
  }

  func take(_ id: String) -> LocalNetwork? {
    lock.withLock { probes.removeValue(forKey: id) }
  }

  /// Forget `id`, when it is still `probe` (it ended).
  func remove(_ id: String, _ probe: LocalNetwork) {
    lock.withLock {
      if probes[id] === probe { probes.removeValue(forKey: id) }
    }
  }

  func takeAll() -> [LocalNetwork] {
    lock.withLock {
      let all = Array(probes.values)
      probes.removeAll()
      return all
    }
  }
}
