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

/// The shared transport reaching a Host through a relay (KD-63), as the App does on macOS: over
/// real TLS on loopback, run by TransportProbe from inside an application bundle these tests
/// assemble, so that App Transport Security applies that bundle's Info.plist to the connection.
/// The App's own Info.plist (packaging/macos/Info.plist) admits the Host's pinned certificate
/// under `<host_id>.relay.invalid`; the right pin is answered, a wrong one sends nothing past the
/// handshake, a relay whose certificate the system does not trust carries nothing (no other way
/// tried), and names under `relay.invalid` go nowhere but through a relay, over HTTPS. The same
/// connection with the Info.plist the App had before (local networking only) shows what the
/// exception changes.
///
/// The servers are relay_servers.py's, their certificates relay_certificates.sh's, made by the
/// macOS workflow in ALPHAAVATAR_RELAY_TEST_DIR, its authority trusted by this system for the run
/// (ALPHAAVATAR_RELAY_TEST_TRUSTED=1 when that could be done). Without the directory, these
/// tests are skipped; without the trust, those that need a relay the system trusts are.
final class RelayTransportTests: XCTestCase {
  /// A host_id's form: 32 base32 characters.
  static let hostId = "abcdefghijklmnopqrstuvwxyz234567"
  static var relayed: String { "https://\(hostId).relay.invalid" }

  private var folder: URL!
  private var trusted = false
  /// Where this test keeps what it saw (the servers' log and errors, each probe's): under the
  /// workflow's directory, kept for its artifact.
  private var record: URL!
  /// The application bundles it assembles, removed when it ends.
  private var work: URL!
  private var servers: Process?
  private var input: Pipe?
  private var log: URL!
  private var ports: [String: Int] = [:]
  private var probes = 0

  /// The package's directory, and the App's Info.plist beside it.
  private static let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
  private static let appInfo = package.deletingLastPathComponent().appendingPathComponent("Info.plist")

  override func setUpWithError() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let path = environment["ALPHAAVATAR_RELAY_TEST_DIR"], !path.isEmpty else {
      throw XCTSkip("ALPHAAVATAR_RELAY_TEST_DIR unset: the relay's test certificates were not made (the macOS workflow makes them)")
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
  private func startServers() throws {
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
  private func seen() -> [[String: Any]] {
    let text = (try? String(contentsOf: log, encoding: .utf8)) ?? ""
    return text.split(separator: "\n").compactMap {
      try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
    }
  }

  private func seen(_ kind: String) -> [[String: Any]] { seen().filter { $0["kind"] as? String == kind } }

  /// An application bundle named `name` holding the probe, with the App's Info.plist, its ATS
  /// dictionary replaced by `transportSecurity` when given; signed ad hoc as a whole.
  private func bundle(_ name: String, transportSecurity: [String: Any]? = nil) throws -> URL {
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
  private func probe(_ app: URL, _ arguments: [String]) throws -> [String: Any] {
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

  private func certificate(_ name: String) -> String { folder.appendingPathComponent("\(name).pem").path }
  private func relay(_ which: String) -> String { "localhost:\(ports[which] ?? 0)" }

  private func requireTrust() throws {
    if !trusted {
      throw XCTSkip("The relay's test authority could not be trusted on this system for the run: this case needs a relay the system trusts")
    }
  }

  /// The App's Info.plist as the probe's process read it: the one exception, for relay names.
  private func assertTheAppsExceptions(_ outcome: [String: Any], file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(outcome["exceptions"] as? [String], ["relay.invalid"], "\(outcome)", file: file, line: line)
  }

  func testTheRightPinIsAnsweredThroughATrustedRelay() throws {
    try requireTrust()
    let app = try bundle("App")
    let outcome = try probe(app, ["send", "\(Self.relayed)/hello", "--pin-of", certificate("host"), "--relay", relay("relay")])

    assertTheAppsExceptions(outcome)
    XCTAssertEqual(outcome["ok"] as? Bool, true, "\(outcome)")
    XCTAssertEqual(outcome["status"] as? Int, 200)
    XCTAssertEqual(outcome["tls"] as? String, "pinned")
    XCTAssertEqual(outcome["spki"] as? String, outcome["pin"] as? String)
    XCTAssertEqual(seen("connect").map { $0["line"] as? String }, ["CONNECT \(Self.hostId).relay.invalid:443 HTTP/1.1"])
    XCTAssertEqual(seen("host-request").map { $0["line"] as? String }, ["GET /hello HTTP/1.1"])
  }

  func testAWrongPinSendsNothingPastTheHandshake() throws {
    try requireTrust()
    let app = try bundle("App")
    let outcome = try probe(app, [
      "send", "\(Self.relayed)/api/secret", "--pin-of", certificate("other"), "--relay", relay("relay"),
      "--header", "Authorization:Bearer not-for-this-key", "--body", "{\"code\":\"123456\"}",
    ])

    assertTheAppsExceptions(outcome)
    XCTAssertEqual(outcome["ok"] as? Bool, false, "\(outcome)")
    XCTAssertEqual(outcome["failure"] as? String, "untrusted")
    XCTAssertNotEqual(outcome["spki"] as? String, outcome["pin"] as? String, "the key refused is the Host's, not the one pinned")
    XCTAssertEqual(seen("connect").count, 1, "the tunnel was made: the pin, not the relay, refused it")
    XCTAssertEqual(seen("host-bytes").count, 0, "something reached the Host after its handshake: \(seen())")
    XCTAssertEqual(seen("host-request").count, 0)
  }

  func testARelayTheSystemDoesNotTrustCarriesNothing() throws {
    let app = try bundle("App")
    let outcome = try probe(app, ["send", "\(Self.relayed)/hello", "--pin-of", certificate("host"), "--relay", relay("rogue")])

    assertTheAppsExceptions(outcome)
    XCTAssertEqual(outcome["ok"] as? Bool, false, "\(outcome)")
    XCTAssertTrue(["network", "untrusted"].contains(outcome["failure"] as? String ?? ""), "\(outcome)")
    XCTAssertEqual(seen("connect").count, 0, "a CONNECT reached a relay whose certificate was refused: \(seen())")
    XCTAssertEqual(seen("relay-handshake").count, 0, "\(seen())")
    XCTAssertEqual(seen("host-handshake").count, 0, "the Host was reached another way: \(seen())")
  }

  func testRelayNamesGoNowhereButThroughARelayOverHTTPS() throws {
    let app = try bundle("App")
    let host = "localhost:\(ports["host"] ?? 0)"
    let refused: [[String]] = [
      // Plain HTTP to a relay name, through the relay: what the ATS exception would let through.
      ["send", "http://\(Self.hostId).relay.invalid/hello", "--relay", relay("relay")],
      // A relay name without its relay.
      ["send", "\(Self.relayed)/hello", "--pin-of", certificate("host")],
      ["observe", "\(Self.relayed)/hello"],
      // A relay for a name that is no relay name.
      ["send", "https://\(host)/hello", "--pin-of", certificate("host"), "--relay", relay("relay")],
      // Two labels under relay.invalid: past what the exception covers.
      ["send", "https://a.\(Self.hostId).relay.invalid/hello", "--pin-of", certificate("host"), "--relay", relay("relay")],
    ]
    for arguments in refused {
      let outcome = try probe(app, arguments)
      XCTAssertEqual(outcome["ok"] as? Bool, false, "\(arguments): \(outcome)")
      XCTAssertEqual(outcome["failure"] as? String, "network", "\(arguments): \(outcome)")
    }
    XCTAssertTrue(seen().isEmpty, "something was sent: \(seen())")
  }

  func testObservingThroughATrustedRelayReadsTheHostsKey() throws {
    try requireTrust()
    let app = try bundle("App")
    // Observing takes no pin: `--pin-of` only prints the Host's, to compare.
    let outcome = try probe(app, ["observe", "\(Self.relayed)/hello", "--relay", relay("relay"), "--pin-of", certificate("host")])

    assertTheAppsExceptions(outcome)
    XCTAssertEqual(outcome["ok"] as? Bool, true, "\(outcome)")
    XCTAssertNil(outcome["tls"] as? String, "observed, never trusted")
    XCTAssertEqual(outcome["spki"] as? String, outcome["pin"] as? String)
  }

  /// K2 as it was: the App's earlier ATS dictionary (local networking only) leaves the Host's
  /// certificate under a relay name to ATS, which lets no pin accept it: the right pin, through a
  /// relay the system trusts, sends nothing. Shown here only where ATS applies to the probe's
  /// bundle as it does to an application's; otherwise said so, and skipped.
  func testWithoutTheExceptionATSRefusesThePinnedHost() throws {
    try requireTrust()
    let app = try bundle("Before", transportSecurity: ["NSAllowsLocalNetworking": true])
    let outcome = try probe(app, ["send", "\(Self.relayed)/hello", "--pin-of", certificate("host"), "--relay", relay("relay")])

    XCTAssertEqual(outcome["exceptions"] as? [String], [], "\(outcome)")
    if outcome["ok"] as? Bool == true {
      throw XCTSkip("ATS let the pin accept the Host here without the exception: K2 is not reproduced in this process (\(outcome))")
    }
    XCTAssertEqual(seen("host-request").count, 0, "\(seen())")
  }
}
