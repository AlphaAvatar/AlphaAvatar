import Foundation
import XCTest

/// The shared transport reaching a Host by a direct route (no relay) over HTTPS, pinned or
/// observing, as the App does on macOS: the Host on loopback, its own self-signed certificate,
/// reached by its IPv4 and IPv6 addresses and by a qualified name the workflow points at
/// 127.0.0.1 for the run (/etc/hosts, ALPHAAVATAR_NAMED_TEST_HOST), from application bundles
/// carrying the App's Info.plist. Every such exchange takes its own connection over
/// Network.framework (apple/DirectRoute.swift), where ATS has no say: the right pin is answered, a
/// wrong one sends nothing past the handshake, observing reads the key with no credential. What
/// each took shows in the request the Host received: its own connection asks for no content
/// coding and closes (`Accept-Encoding: identity`, `Connection: close`); URLSession asks for gzip.
/// The causes are shown too, by URLSession alone, pinned (the probe's `session` mode, test code
/// only): refused at the name under the App's ATS (KD-64), and at an address the bundle's ATS
/// leaves to ATS, as the App's leaves a public address (KD-68).
final class DirectRouteTests: TransportCase {
  private var hostName = ""

  override func setUpWithError() throws {
    guard let found = ProcessInfo.processInfo.environment["ALPHAAVATAR_NAMED_TEST_HOST"], !found.isEmpty else {
      try notRun("ALPHAAVATAR_NAMED_TEST_HOST unset: no name points at the Host on loopback (the macOS workflow sets one up)")
      return
    }
    hostName = found
    try super.setUpWithError()
  }

  private var host: Int { ports["host"] ?? 0 }
  private var byName: String { "https://\(hostName):\(host)" }
  private var byAddress: String { "https://127.0.0.1:\(host)" }
  private var byIPv6: String { "https://[::1]:\(ports["host6"] ?? 0)" }

  /// The fields of the requests the Host received, lowercased (an authorization only as "present").
  private func requests() -> [[String: String]] {
    seen("host-request").map { ($0["fields"] as? [String: String]) ?? [:] }
  }

  /// The App's ATS dictionary without NSAllowsLocalNetworking: loopback left to ATS, as the App's
  /// own dictionary leaves a public address (KD-68).
  private func withoutLocalNetworking() throws -> [String: Any] {
    let text = try String(contentsOf: Self.appInfo, encoding: .utf8)
    let info = try XCTUnwrap(try PropertyListSerialization.propertyList(from: Data(text.utf8), format: nil) as? [String: Any])
    var security = try XCTUnwrap(info["NSAppTransportSecurity"] as? [String: Any], "the App has no ATS dictionary")
    XCTAssertNotNil(security.removeValue(forKey: "NSAllowsLocalNetworking"), "the App's ATS no longer allows local networking: \(security)")
    return security
  }

  /// Taken by its own connection, not by URLSession: the request the Host received says so.
  private func assertItsOwnConnection(_ fields: [String: String]?, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(fields?["connection"], "close", "not its own connection: \(String(describing: fields))", file: file, line: line)
    XCTAssertEqual(fields?["accept-encoding"], "identity", "not its own connection: \(String(describing: fields))", file: file, line: line)
  }

  func testTheRightPinIsAnsweredByName() throws {
    let app = try bundle("App")
    let outcome = try probe(app, ["send", "\(byName)/hello", "--pin-of", certificate("host")])

    assertTheAppsExceptions(outcome)
    XCTAssertEqual(outcome["ok"] as? Bool, true, "\(outcome)")
    XCTAssertEqual(outcome["status"] as? Int, 200)
    XCTAssertEqual(outcome["tls"] as? String, "pinned")
    XCTAssertEqual(outcome["spki"] as? String, outcome["pin"] as? String)
    XCTAssertEqual(seen("host-request").map { $0["line"] as? String }, ["GET /hello HTTP/1.1"])
    XCTAssertEqual(requests().first?["host"], "\(hostName):\(host)")
    assertItsOwnConnection(requests().first)
  }

  func testAWrongPinSendsNothingByName() throws {
    let app = try bundle("App")
    let outcome = try probe(app, [
      "send", "\(byName)/api/secret", "--pin-of", certificate("other"),
      "--header", "Authorization:Bearer not-for-this-key", "--body", "{\"code\":\"123456\"}",
    ])

    XCTAssertEqual(outcome["ok"] as? Bool, false, "\(outcome)")
    XCTAssertEqual(outcome["failure"] as? String, "untrusted", "\(outcome)")
    XCTAssertNotNil(outcome["spki"] as? String, "the key refused is said")
    XCTAssertNotEqual(outcome["spki"] as? String, outcome["pin"] as? String, "the key refused is the Host's, not the one pinned")
    XCTAssertEqual(seen("host-bytes").count, 0, "something reached the Host after its handshake: \(seen())")
    XCTAssertEqual(seen("host-request").count, 0)
  }

  func testObservingByNameReadsTheKeyWithNoCredential() throws {
    let app = try bundle("App")
    // Observing takes no pin: `--pin-of` only prints the Host's, to compare.
    let outcome = try probe(app, ["observe", "\(byName)/hello", "--pin-of", certificate("host")])

    XCTAssertEqual(outcome["ok"] as? Bool, true, "\(outcome)")
    XCTAssertNil(outcome["tls"] as? String, "observed, never trusted")
    XCTAssertEqual(outcome["spki"] as? String, outcome["pin"] as? String)
    let fields = try XCTUnwrap(requests().first, "\(seen())")
    XCTAssertNil(fields["authorization"], "an observing exchange carries no credential: \(fields)")
    XCTAssertEqual(fields["alphaavatar-version"], "probe")
    assertItsOwnConnection(fields)
  }

  func testAnAddressGoesByItsOwnConnection() throws {
    let app = try bundle("App")
    let outcome = try probe(app, ["send", "\(byAddress)/hello", "--pin-of", certificate("host")])

    XCTAssertEqual(outcome["ok"] as? Bool, true, "\(outcome)")
    XCTAssertEqual(outcome["tls"] as? String, "pinned")
    XCTAssertEqual(outcome["spki"] as? String, outcome["pin"] as? String)
    XCTAssertEqual(requests().first?["host"], "127.0.0.1:\(host)")
    assertItsOwnConnection(requests().first)
  }

  func testAWrongPinSendsNothingAtAnAddress() throws {
    let app = try bundle("App")
    let outcome = try probe(app, [
      "send", "\(byAddress)/api/secret", "--pin-of", certificate("other"),
      "--header", "Authorization:Bearer not-for-this-key", "--body", "{\"code\":\"123456\"}",
    ])

    XCTAssertEqual(outcome["failure"] as? String, "untrusted", "\(outcome)")
    XCTAssertNotEqual(outcome["spki"] as? String, outcome["pin"] as? String, "the key refused is the Host's, not the one pinned")
    XCTAssertEqual(seen("host-bytes").count, 0, "something reached the Host after its handshake: \(seen())")
  }

  /// An IPv6 address, as a Host's routes can name one: the Host field in brackets, as in the URL.
  func testAnIPv6AddressIsAnswered() throws {
    let app = try bundle("App")
    let sent = try probe(app, ["send", "\(byIPv6)/hello", "--pin-of", certificate("host")])
    let observed = try probe(app, ["observe", "\(byIPv6)/hello", "--pin-of", certificate("host")])

    XCTAssertEqual(sent["ok"] as? Bool, true, "\(sent)")
    XCTAssertEqual(sent["tls"] as? String, "pinned")
    XCTAssertEqual(observed["ok"] as? Bool, true, "\(observed)")
    XCTAssertEqual(observed["spki"] as? String, observed["pin"] as? String)
    XCTAssertEqual(requests().map { $0["host"] }, ["[::1]:\(ports["host6"] ?? 0)", "[::1]:\(ports["host6"] ?? 0)"])
    requests().forEach { assertItsOwnConnection($0) }
  }

  /// KD-68: an address the bundle's ATS leaves to ATS is answered all the same, pinned and
  /// observed, by the exchange's own connection.
  func testAnAddressLeftToATSIsAnswered() throws {
    let strict = try bundle("NoLocal", transportSecurity: withoutLocalNetworking())
    let sent = try probe(strict, ["send", "\(byAddress)/hello", "--pin-of", certificate("host")])
    let observed = try probe(strict, ["observe", "\(byAddress)/hello", "--pin-of", certificate("host")])

    assertTheAppsExceptions(sent)
    XCTAssertEqual(sent["ok"] as? Bool, true, "\(sent)")
    XCTAssertEqual(sent["tls"] as? String, "pinned")
    XCTAssertEqual(observed["ok"] as? Bool, true, "\(observed)")
    XCTAssertEqual(observed["spki"] as? String, observed["pin"] as? String)
    XCTAssertEqual(requests().count, 2, "\(seen())")
    requests().forEach { assertItsOwnConnection($0) }
  }

  /// KD-64's cause: URLSession alone, pinned to the Host's key, under the App's ATS. At the
  /// address (NSAllowsLocalNetworking) it is answered; at the name ATS refuses what the pin would
  /// accept, and nothing is sent.
  func testURLSessionAloneIsRefusedAtTheNameUnderTheAppsATS() throws {
    let app = try bundle("App")
    let atAddress = try probe(app, ["session", "\(byAddress)/hello", "--pin-of", certificate("host")])
    XCTAssertEqual(atAddress["ok"] as? Bool, true, "the pin alone, at the address: \(atAddress)")
    let before = seen("host-request").count

    let atName = try probe(app, ["session", "\(byName)/hello", "--pin-of", certificate("host")])
    assertTheAppsExceptions(atName)
    XCTAssertEqual(atName["ok"] as? Bool, false, "URLSession was answered at the name: KD-64's cause is not what it says (\(atName))")
    XCTAssertEqual(seen("host-request").count, before, "something was sent at the name: \(seen())")
  }

  /// KD-68's cause, on loopback: URLSession alone, pinned to the Host's key, at an address the
  /// bundle's ATS leaves to ATS, as the App's leaves a public address: refused, the pin matching
  /// whenever it was asked, and nothing sent. Where ATS lets it through on loopback, said so, and
  /// skipped: the case above (its own connection) does not depend on it.
  func testURLSessionAloneIsRefusedAtAnAddressLeftToATS() throws {
    let strict = try bundle("NoLocal", transportSecurity: withoutLocalNetworking())
    let outcome = try probe(strict, ["session", "\(byAddress)/hello", "--pin-of", certificate("host")])

    assertTheAppsExceptions(outcome)
    if outcome["ok"] as? Bool == true {
      throw XCTSkip("ATS let URLSession's pin accept the Host at \(byAddress) here: KD-68 is not reproduced on loopback (\(outcome))")
    }
    if outcome["asked"] as? Bool == true {
      XCTAssertEqual(outcome["matched"] as? Bool, true, "the pin, not ATS, refused it: \(outcome)")
    }
    XCTAssertEqual(seen("host-request").count, 0, "something was sent: \(seen())")
  }
}
