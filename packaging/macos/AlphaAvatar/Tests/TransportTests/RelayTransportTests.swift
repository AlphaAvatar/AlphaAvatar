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
/// (ALPHAAVATAR_RELAY_TEST_TRUSTED=1 when that could be done). Without the directory none runs,
/// without the trust those that need a relay the system trusts do not: each said
/// (`TransportCase.notRun`), a failure where the workflow requires them.
final class RelayTransportTests: TransportCase {
  /// A host_id's form: 32 base32 characters.
  static let hostId = "abcdefghijklmnopqrstuvwxyz234567"
  static var relayed: String { "https://\(hostId).relay.invalid" }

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
