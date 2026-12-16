import Foundation
import XCTest

/// The shared transport reaching a Host by a direct route whose address is a DNS name (KD-64), as
/// the App does on macOS: the Host on loopback, its own self-signed certificate, reached by a
/// qualified name the workflow points at 127.0.0.1 for the run (/etc/hosts,
/// ALPHAAVATAR_NAMED_TEST_HOST), from an application bundle carrying the App's Info.plist. ATS
/// guards such a name, so URLSession's pin cannot accept that certificate there; the transport
/// takes the exchange over Network.framework (apple/NamedRoute.swift) instead. The right pin is
/// answered, a wrong one sends nothing past the handshake, observing reads the key with no
/// credential, and an IP address still goes by URLSession. What each took shows in the request
/// the Host received: the named route asks for no content coding and closes its connection
/// (`Accept-Encoding: identity`, `Connection: close`); URLSession asks for gzip. The root cause is
/// shown too: URLSession alone, pinned, under the App's ATS, refused at the name, answered at the
/// address (the probe's `session` mode, test code only).
final class NamedRouteTests: TransportCase {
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

  /// The fields of the requests the Host received, lowercased (an authorization only as "present").
  private func requests() -> [[String: String]] {
    seen("host-request").map { ($0["fields"] as? [String: String]) ?? [:] }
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
    XCTAssertEqual(requests().first?["connection"], "close", "not the named route: \(requests())")
    XCTAssertEqual(requests().first?["accept-encoding"], "identity", "not the named route: \(requests())")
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
    XCTAssertEqual(fields["connection"], "close", "not the named route: \(fields)")
  }

  func testAnAddressStillGoesByURLSession() throws {
    let app = try bundle("App")
    let outcome = try probe(app, ["send", "\(byAddress)/hello", "--pin-of", certificate("host")])

    XCTAssertEqual(outcome["ok"] as? Bool, true, "\(outcome)")
    XCTAssertEqual(outcome["tls"] as? String, "pinned")
    let fields = try XCTUnwrap(requests().first, "\(seen())")
    XCTAssertNotEqual(fields["accept-encoding"], "identity", "an address is URLSession's: \(fields)")
    XCTAssertTrue((fields["accept-encoding"] ?? "").contains("gzip"), "an address is URLSession's: \(fields)")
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
}
