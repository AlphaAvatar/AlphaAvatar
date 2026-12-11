import Foundation
import os

/// Diagnostics on demand: on only in a build made with `ALPHAAVATAR_DIAGNOSTICS=1` (its
/// Info.plist's `AlphaAvatarDiagnostics`, app.config.ts), off otherwise (the macOS application
/// included). Lines go to the system log (subsystem `io.alphaavatar.app`, category
/// `diagnostics`, level notice), each led by `at=`: the wall clock in ms since the epoch, the one
/// time base this code, the App's JavaScript, the CI and the Host share (monotonic clocks of
/// different processes cannot be compared). Callers give only what may be read: never a query,
/// a code or a credential.
enum Diagnostics {
  static let enabled = Bundle.main.object(forInfoDictionaryKey: "AlphaAvatarDiagnostics") as? Bool == true
  private static let log = Logger(subsystem: "io.alphaavatar.app", category: "diagnostics")
  private static let serials = Serials()

  static func ms(_ date: Date) -> Int64 {
    Int64((date.timeIntervalSince1970 * 1000).rounded())
  }

  /// A line of this native code, timed now.
  static func note(_ line: @autoclosure () -> String) {
    guard enabled else { return }
    let text = "at=\(ms(Date())) native \(line())"
    log.notice("\(text, privacy: .public)")
  }

  /// A line of the App's JavaScript, timed there (it leads with its own `at=`).
  static func record(_ line: String) {
    guard enabled else { return }
    log.notice("\(line, privacy: .public)")
  }

  /// A number for a session, unique in the process, for its lines.
  static func serial() -> Int {
    serials.next()
  }
}

private final class Serials: @unchecked Sendable {
  private let lock = NSLock()
  private var last = 0

  func next() -> Int {
    lock.withLock {
      last += 1
      return last
    }
  }
}
