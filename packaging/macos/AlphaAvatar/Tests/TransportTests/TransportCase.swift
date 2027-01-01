import Foundation
import XCTest

/// What a process wrote to stdout so far, read as it comes, under its lock; `done` signalled
/// once, when stdout ends or what came satisfies `enough`.
private final class Reading: @unchecked Sendable {
  private let lock = NSLock()
  private var data = Data()
  private var told = false
  private let enough: ((Data) -> Bool)?
  let done = DispatchSemaphore(value: 0)

  init(enough: ((Data) -> Bool)?) {
    self.enough = enough
  }

  var output: Data { lock.withLock { data } }

  func read(_ chunk: Data) {
    let tell = lock.withLock { () -> Bool in
      data.append(chunk)
      guard !told, chunk.isEmpty || (enough?(data) ?? false) else { return false }
      told = true
      return true
    }
    if tell { done.signal() }
  }
}

/// A process run with its output read as it comes (never by a read that waits for its end) and
/// a hard limit: past it, ended (SIGTERM, then SIGKILL two seconds later). `output` is what it
/// wrote to stdout by then; `status` nil when it had to be ended. stderr goes to `errors`, a file.
private struct Ran {
  let output: Data
  let status: Int32?

  /// Run `executable`; `input`, when given, is its stdin, left open (the caller closes it).
  static func run(
    _ executable: URL, _ arguments: [String], limit: TimeInterval, errors: URL, input: Pipe? = nil,
    until first: ((Data) -> Bool)? = nil
  ) throws -> (process: Process, ran: Ran) {
    let process = Process()
    process.executableURL = executable
    process.arguments = arguments
    _ = FileManager.default.createFile(atPath: errors.path, contents: nil)
    process.standardError = try FileHandle(forWritingTo: errors)
    if let input { process.standardInput = input }
    let output = Pipe()
    process.standardOutput = output

    // Read as it comes: done when stdout ends, or (with `first`) once what came satisfies it.
    let reading = Reading(enough: first)
    output.fileHandleForReading.readabilityHandler = { handle in
      let chunk = handle.availableData
      if chunk.isEmpty { handle.readabilityHandler = nil }
      reading.read(chunk)
    }
    try process.run()

    var status: Int32?
    if reading.done.wait(timeout: .now() + limit) == .timedOut {
      process.terminate()
      Thread.sleep(forTimeInterval: 2)
      if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    } else if first == nil {
      // stdout ended: the process ends with it, or is ended.
      let deadline = Date().addingTimeInterval(5)
      while process.isRunning, Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
      if process.isRunning {
        process.terminate()
      } else {
        status = process.terminationStatus
      }
    } else {
      status = 0  // Still running, as it should: what came satisfied `first`.
    }
    return (process, Ran(output: reading.output, status: status))
  }
}

/// What the transport's connection tests share (RelayTransportTests, DirectRouteTests): the
/// servers they connect to (relay_servers.py, its certificates relay_certificates.sh's, in
/// ALPHAAVATAR_RELAY_TEST_DIR), what those saw, and TransportProbe run from an application bundle
/// carrying the App's Info.plist. A case that cannot run says why: skipped where nothing requires
/// it (a computer without the workflow's setup), a failure where the workflow says it must run
/// (ALPHAAVATAR_TRANSPORT_TESTS_REQUIRED=1): a skip never stands for a pass.
class TransportCase: XCTestCase {
  var folder: URL!
  var trusted = false
  /// Where this test keeps what it saw (the servers' log and errors, each probe's): under the
  /// workflow's directory, kept for its artifact.
  var record: URL!
  /// The application bundles it assembles, removed when it ends.
  var work: URL!
  var servers: Process?
  var input: Pipe?
  var log: URL!
  var ports: [String: Int] = [:]
  var probes = 0

  /// The package's directory, and the App's Info.plist beside it.
  static let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
  static let appInfo = package.deletingLastPathComponent().appendingPathComponent("Info.plist")

  override func setUpWithError() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let path = environment["ALPHAAVATAR_RELAY_TEST_DIR"], !path.isEmpty else {
      try notRun("ALPHAAVATAR_RELAY_TEST_DIR unset: the test certificates were not made (the macOS workflow makes them)")
      return
    }
    folder = URL(fileURLWithPath: path)
    trusted = environment["ALPHAAVATAR_RELAY_TEST_TRUSTED"] == "1"
    let test = self.name.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
    record = folder.appendingPathComponent("runs/\(test.joined(separator: "-"))")
    try FileManager.default.createDirectory(at: record, withIntermediateDirectories: true)
    work = FileManager.default.temporaryDirectory.appendingPathComponent("relay-transport-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
    log = record.appendingPathComponent("servers.jsonl")
    try startServers()
  }

  override func tearDownWithError() throws {
    try? input?.fileHandleForWriting.close()  // The servers end when their stdin closes
    if let servers {
      let deadline = Date().addingTimeInterval(5)
      while servers.isRunning, Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
      if servers.isRunning { servers.terminate() }
      Thread.sleep(forTimeInterval: 0.5)
      if servers.isRunning { kill(servers.processIdentifier, SIGKILL) }
    }
    if let work { try? FileManager.default.removeItem(at: work) }
  }

  /// The servers started, their ports read from their first line (within 20 s).
  func startServers() throws {
    let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("relay_servers.py")
    let errors = record.appendingPathComponent("servers.err")
    let stdin = Pipe()
    input = stdin
    let (process, ran) = try Ran.run(
      URL(fileURLWithPath: "/usr/bin/env"), ["python3", "-I", script.path, folder.path, log.path],
      limit: 20, errors: errors, input: stdin, until: { $0.contains(UInt8(ascii: "\n")) })
    servers = process
    let line = String(decoding: ran.output, as: UTF8.self)
    let parsed = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Int]
    let said = (try? String(contentsOf: errors, encoding: .utf8)) ?? ""
    ports = try XCTUnwrap(parsed, "The servers gave no ports within 20 s: \(line) \(said)")
  }

  /// What the servers saw so far.
  func seen() -> [[String: Any]] {
    let text = (try? String(contentsOf: log, encoding: .utf8)) ?? ""
    return text.split(separator: "\n").compactMap {
      try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
    }
  }

  func seen(_ kind: String) -> [[String: Any]] { seen().filter { $0["kind"] as? String == kind } }

  /// An application bundle named `name` holding the probe, with the App's Info.plist, its ATS
  /// dictionary replaced by `transportSecurity` when given; signed ad hoc as a whole.
  func bundle(_ name: String, transportSecurity: [String: Any]? = nil) throws -> URL {
    let products = Bundle(for: Self.self).bundleURL.deletingLastPathComponent()
    let probe = products.appendingPathComponent("TransportProbe")
    // Not built is a failure, never a skip.
    _ = try XCTUnwrap(
      FileManager.default.isExecutableFile(atPath: probe.path) ? probe : nil, "TransportProbe is not built at \(probe.path)")

    let app = work.appendingPathComponent("\(name).app")
    let macOS = app.appendingPathComponent("Contents/MacOS")
    try FileManager.default.createDirectory(at: macOS, withIntermediateDirectories: true)
    try FileManager.default.copyItem(at: probe, to: macOS.appendingPathComponent("TransportProbe"))

    var text = try String(contentsOf: Self.appInfo, encoding: .utf8)
    for (placeholder, value) in [("@BUNDLE_ID@", "io.alphaavatar.transport-probe.\(name)"), ("@VERSION@", "0.0.0"), ("@BUILD@", "1")] {
      text = text.replacingOccurrences(of: placeholder, with: value)
    }
    var info = try XCTUnwrap(
      try PropertyListSerialization.propertyList(from: Data(text.utf8), format: nil) as? [String: Any])
    info["CFBundleExecutable"] = "TransportProbe"
    info["CFBundleName"] = name
    if let transportSecurity { info["NSAppTransportSecurity"] = transportSecurity }
    let plist = try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
    try plist.write(to: app.appendingPathComponent("Contents/Info.plist"))

    let errors = record.appendingPathComponent("codesign-\(name).err")
    let (_, signed) = try Ran.run(
      URL(fileURLWithPath: "/usr/bin/codesign"), ["--force", "--sign", "-", "--timestamp=none", app.path],
      limit: 60, errors: errors)
    let said = (try? String(contentsOf: errors, encoding: .utf8)) ?? ""
    XCTAssertEqual(signed.status, 0, "codesign could not sign \(app.path) within 60 s: \(said)")
    return app
  }

  /// The probe in `app` run once with `arguments` (within 60 s; its own exchange ends at 15 s):
  /// its outcome, kept with what it wrote to stderr.
  func probe(_ app: URL, _ arguments: [String]) throws -> [String: Any] {
    probes += 1
    let errors = record.appendingPathComponent("probe-\(probes).err")
    let (_, ran) = try Ran.run(
      app.appendingPathComponent("Contents/MacOS/TransportProbe"), arguments, limit: 60, errors: errors)
    try? ran.output.write(to: record.appendingPathComponent("probe-\(probes).json"))
    XCTAssertNotNil(ran.status, "The probe did not end within 60 s: \(arguments)")
    let line = String(decoding: ran.output, as: UTF8.self).split(separator: "\n").last.map(String.init) ?? ""
    let parsed = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
    let said = (try? String(contentsOf: errors, encoding: .utf8)) ?? ""
    return try XCTUnwrap(parsed, "The probe printed no outcome (status \(String(describing: ran.status))): \(line) \(said)")
  }

  func certificate(_ name: String) -> String { folder.appendingPathComponent("\(name).pem").path }
  func relay(_ which: String) -> String { "localhost:\(ports[which] ?? 0)" }

  func requireTrust() throws {
    if !trusted {
      try notRun("The relay's test authority could not be trusted on this system for the run: this case needs a relay the system trusts")
    }
  }

  /// The App's Info.plist as the probe's process read it: the one exception, for relay names.
  func assertTheAppsExceptions(_ outcome: [String: Any], file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(outcome["exceptions"] as? [String], ["relay.invalid"], "\(outcome)", file: file, line: line)
  }

  /// Not run, for `why`: a failure where the workflow requires every case, else a skip.
  func notRun(_ why: String) throws {
    if ProcessInfo.processInfo.environment["ALPHAAVATAR_TRANSPORT_TESTS_REQUIRED"] == "1" {
      XCTFail("Required, not run: \(why)")
      throw CaseNotRun(why: why)
    }
    throw XCTSkip(why)
  }
}

/// A required case that could not run (already recorded as a failure).
struct CaseNotRun: Error {
  let why: String
}
