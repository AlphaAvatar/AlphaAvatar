import Foundation
import XCTest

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
  private var work: URL!
  private var servers: Process!
  private var input: Pipe!
  private var log: URL!
  private var ports: [String: Int] = [:]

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
    work = FileManager.default.temporaryDirectory.appendingPathComponent("relay-transport-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
    log = work.appendingPathComponent("servers.jsonl")
    try startServers()
  }

  override func tearDownWithError() throws {
    try? input?.fileHandleForWriting.close()
    if let servers, servers.isRunning { servers.terminate() }
    servers?.waitUntilExit()
    if let work { try? FileManager.default.removeItem(at: work) }
  }

  /// The servers started, their ports read from their first line.
  private func startServers() throws {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    let script = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("relay_servers.py")
    process.arguments = ["python3", "-I", script.path, folder.path, log.path]
    let output = Pipe()
    input = Pipe()
    process.standardOutput = output
    process.standardInput = input
    try process.run()
    servers = process

    var line = Data()
    let deadline = Date().addingTimeInterval(20)
    while !line.contains(UInt8(ascii: "\n")), Date() < deadline {
      let chunk = output.fileHandleForReading.availableData
      if chunk.isEmpty { break }
      line.append(chunk)
    }
    let parsed = try JSONSerialization.jsonObject(with: line) as? [String: Int]
    ports = try XCTUnwrap(parsed, "The servers gave no ports: \(String(decoding: line, as: UTF8.self))")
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
    XCTAssertTrue(FileManager.default.isExecutableFile(atPath: probe.path), "TransportProbe is not built at \(probe.path)")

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

    let sign = Process()
    sign.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
    sign.arguments = ["--force", "--sign", "-", "--timestamp=none", app.path]
    try sign.run()
    sign.waitUntilExit()
    XCTAssertEqual(sign.terminationStatus, 0, "codesign could not sign \(app.path)")
    return app
  }

  /// The probe in `app` run once with `arguments`: its outcome.
  private func probe(_ app: URL, _ arguments: [String]) throws -> [String: Any] {
    let process = Process()
    process.executableURL = app.appendingPathComponent("Contents/MacOS/TransportProbe")
    process.arguments = arguments
    let output = Pipe()
    process.standardOutput = output
    let ended = DispatchSemaphore(value: 0)
    process.terminationHandler = { _ in ended.signal() }
    try process.run()
    let data = output.fileHandleForReading.readDataToEndOfFile()
    if ended.wait(timeout: .now() + 60) == .timedOut {
      process.terminate()
      XCTFail("The probe did not end within 60 s")
    }
    let line = String(decoding: data, as: UTF8.self).split(separator: "\n").last.map(String.init) ?? ""
    let parsed = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
    return try XCTUnwrap(parsed, "The probe printed no outcome: \(line)")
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
