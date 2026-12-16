#if canImport(AppKit)
import Foundation

// The shared transport's request and outcome types on macOS (Shared/PinningTransport.swift:
// avatar-app/modules/alphaavatar-transport/apple; on iOS, the Expo module's records of the same).
// Foundation only: the App window's bridge (Native.swift) reads and writes them as JSON, and the
// transport's connection tests' probe (Sources/TransportProbe) builds them as the bridge does.

/// A request as the shared transport takes it (on iOS, the Expo module's record of the same).
struct TransportRequest {
    var method = "GET"
    var url = ""
    var headers: [String: String] = [:]
    var body: String?
    var timeoutMs: Double = 10_000
    var pin: String?
    var relayEndpoint: RelayEndpoint?
}

/// An observing exchange's request: nothing in it can carry a secret.
struct ObserveRequest {
    var url = ""
    var version = ""
    var `protocol` = ""
    var timeoutMs: Double = 5_000
    var relayEndpoint: RelayEndpoint?
}

/// An exchange's result: an answer (`ok`), or the failure and why; never thrown.
struct TransportOutcome: Sendable {
    var ok = false
    var status = 0
    var text = ""
    var tls: String?
    var spki: String?
    var failure: String?
    var message: String?

    static func answer(status: Int, text: String, tls: String?, spki: String?) -> TransportOutcome {
        TransportOutcome(ok: true, status: status, text: text, tls: tls, spki: spki)
    }

    static func failed(_ failure: String, _ message: String, spki: String? = nil) -> TransportOutcome {
        TransportOutcome(spki: spki, failure: failure, message: message)
    }
}
#endif
