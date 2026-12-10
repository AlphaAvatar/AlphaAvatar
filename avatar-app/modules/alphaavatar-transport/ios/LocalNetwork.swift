import Foundation
import Network

/// Whether iOS's Local Network privacy setting lets this App reach a device on the local network
/// (plan §13.11), as a TCP connection there finds it within a deadline; nothing is sent over it.
/// `denied` only when the system says so: the connection's path unsatisfied for
/// `localNetworkDenied` (so too while its prompt is still up, the first time). `allowed` once it
/// got through: ready, or refused by the host itself (reached, nothing listening there). `unknown`
/// for anything else (no answer in time, another reason): never a guess either way.
final class LocalNetwork: @unchecked Sendable {
  private let lock = NSLock()
  private let connection: NWConnection
  private var answer: CheckedContinuation<String, Never>?

  private init(_ connection: NWConnection) {
    self.connection = connection
  }

  /// Answer once: the connection ended and let go of (its handler holds this probe).
  private func finish(_ said: String) {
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
      if connection.currentPath?.unsatisfiedReason == .localNetworkDenied {
        finish("denied")
      } else if case .posix(let code) = error, code == .ECONNREFUSED {
        finish("allowed")
      }
    case .failed, .cancelled:
      finish("unknown")
    default:
      break
    }
  }

  static func check(host: String, port: Int, timeoutMs: Double) async -> String {
    guard (1...65_535).contains(port), let port = NWEndpoint.Port(rawValue: UInt16(port)) else {
      return "unknown"
    }
    let probe = LocalNetwork(NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp))
    let queue = DispatchQueue(label: "alphaavatar.local-network")
    return await withCheckedContinuation { continuation in
      probe.lock.withLock { probe.answer = continuation }
      probe.connection.stateUpdateHandler = { [probe] state in probe.changed(state) }
      probe.connection.start(queue: queue)
      queue.asyncAfter(deadline: .now() + .milliseconds(Int(max(0, timeoutMs)))) { [probe] in
        probe.finish("unknown")
      }
    }
  }
}
