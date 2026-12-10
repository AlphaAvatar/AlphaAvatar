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
///   granted, in its alert or in Settings), and `allowed` is answered once it gets through;
///   `ended` when it fails or is ended (`end`), as a page that no longer needs it ends it.
final class LocalNetwork: @unchecked Sendable {
  private let lock = NSLock()
  private let connection: NWConnection
  private let watching: Bool
  private var answer: CheckedContinuation<String, Never>?

  private init(_ connection: NWConnection, watching: Bool) {
    self.connection = connection
    self.watching = watching
  }

  /// Answer once: the connection ended and let go of (its handler holds this probe).
  fileprivate func finish(_ said: String) {
    let waiting: CheckedContinuation<String, Never>? = lock.withLock {
      let taken = answer
      answer = nil
      return taken
    }
    guard let waiting else { return }
    connection.stateUpdateHandler = nil
    connection.cancel()
    waiting.resume(returning: said)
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

  private func run(_ continuation: CheckedContinuation<String, Never>, on queue: DispatchQueue) {
    lock.withLock { answer = continuation }
    connection.stateUpdateHandler = { [self] state in changed(state) }
    connection.start(queue: queue)
  }

  static func check(host: String, port: Int, timeoutMs: Double) async -> String {
    guard let probe = probe(host: host, port: port, watching: false) else { return "unknown" }
    let queue = DispatchQueue(label: "alphaavatar.local-network")
    return await withCheckedContinuation { continuation in
      probe.run(continuation, on: queue)
      queue.asyncAfter(deadline: .now() + .milliseconds(Int(max(0, timeoutMs)))) { [probe] in
        probe.finish("unknown")
      }
    }
  }

  static func watch(id: String, host: String, port: Int) async -> String {
    guard let probe = probe(host: host, port: port, watching: true) else { return "ended" }
    guard LocalNetworkWatches.shared.add(id, probe) else { return "ended" }
    let queue = DispatchQueue(label: "alphaavatar.local-network.watch")
    let said = await withCheckedContinuation { continuation in probe.run(continuation, on: queue) }
    _ = LocalNetworkWatches.shared.remove(id)
    return said
  }

  /// End the watch `id` (it answers `ended`); for one not watching, nothing.
  static func end(id: String) {
    LocalNetworkWatches.shared.remove(id)?.finish("ended")
  }

  /// End every watch (the module going away).
  static func endAll() {
    for probe in LocalNetworkWatches.shared.removeAll() { probe.finish("ended") }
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

  func remove(_ id: String) -> LocalNetwork? {
    lock.withLock { probes.removeValue(forKey: id) }
  }

  func removeAll() -> [LocalNetwork] {
    lock.withLock {
      let all = Array(probes.values)
      probes.removeAll()
      return all
    }
  }
}
