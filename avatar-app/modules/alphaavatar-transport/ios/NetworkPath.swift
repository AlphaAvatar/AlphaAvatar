import Foundation
import Network

/// The device's network path, as `NWPathMonitor` reports it (log §30.4.4): its kind, read at any
/// time, and each change of it after the first report (which is what it was when watching
/// began, not a change). Route probing in the App follows it: each change starts probing again,
/// and `cellular` leaves the routes of a local network untried.
final class NetworkPath: @unchecked Sendable {
  private let lock = NSLock()
  private let queue = DispatchQueue(label: "alphaavatar.network")
  private var monitor: NWPathMonitor?
  private var kind = "unknown"
  // What was last reported (its kind and interfaces): an update that changes neither is no change.
  private var seen: String?

  var current: String { lock.withLock { kind } }

  /// The kind of a path: `none` only when it cannot be satisfied (`unsatisfied`); `unknown` for one
  /// a connection may bring up (`requiresConnection`, a VPN on demand say), so that the routes are
  /// tried and can bring it up; else the kind of interface it uses.
  static func kind(of path: NWPath) -> String {
    if path.status == .unsatisfied { return "none" }
    guard path.status == .satisfied else { return "unknown" }
    if path.usesInterfaceType(.wifi) { return "wifi" }
    if path.usesInterfaceType(.wiredEthernet) { return "wired" }
    if path.usesInterfaceType(.cellular) { return "cellular" }
    return "unknown"
  }

  private func update(_ path: NWPath, _ changed: @Sendable (String) -> Void) {
    let found = NetworkPath.kind(of: path)
    let signature = "\(found)|\(path.availableInterfaces.map { $0.name }.joined(separator: ","))"
    let report: Bool = lock.withLock {
      // Stopped meanwhile, or nothing changed.
      guard monitor != nil, signature != seen else { return false }
      let first = seen == nil
      seen = signature
      kind = found
      return !first
    }
    if report { changed(found) }
  }

  /// Watch the path, `changed` called with each change. Once: a second start changes nothing.
  func start(_ changed: @escaping @Sendable (String) -> Void) {
    lock.withLock {
      guard monitor == nil else { return }
      let watching = NWPathMonitor()
      watching.pathUpdateHandler = { [weak self] path in self?.update(path, changed) }
      monitor = watching
      watching.start(queue: queue)
    }
  }

  func stop() {
    lock.withLock {
      monitor?.cancel()
      monitor = nil
      seen = nil
      kind = "unknown"
    }
  }
}
