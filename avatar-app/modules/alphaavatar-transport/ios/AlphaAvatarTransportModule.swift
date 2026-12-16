import ExpoModulesCore
import Foundation

/// The App's HTTP transport to its Hosts on iOS (plan §13.10, §13.14 step 5). One exchange per
/// `send`: a redirect is never followed, so nothing meant for the Host reaches another address.
/// A request with an SPKI pin trusts only a certificate with that public key, whoever vouches
/// for it; one without trusts what the system trusts. The deadline covers the answer's body too,
/// and a cancelled exchange resolves as `aborted`. `observe` reads a Host's identity over any
/// certificate, only to learn its key (log §42.2), and `verifyP256` checks what the Host's
/// identity key signed, with CryptoKit.
///
/// Each JS transport instance is an owner within the JS runtime that opened it (see
/// `PinningTransport`): its exchanges and sessions are its own. This module instance reclaims
/// the owners of the runtimes it served when it is destroyed; and the first open from a new
/// runtime reclaims every other runtime's owners, whether or not a module was destroyed.
///
/// For as long as it lives it watches the device's network path (`NetworkPath`): `networkKind`
/// reads it, and `onNetworkChange` reports each change, sent from the path monitor's queue (so
/// the module is Sendable: `served` is under its lock, the rest never changes). `localNetwork`
/// tells whether the Local Network privacy setting lets the App reach an address now, and
/// `watchLocalNetwork` waits until it does (`LocalNetwork`): registered and started before it
/// returns, its end sent as `onLocalNetwork` (`{id, said}`); `endLocalNetwork` ends it.
///
/// A request may go through a relay (`relay`, KD-63: an HTTPS proxy speaking CONNECT; iOS 17
/// and later, else `unsupported`, unsent). `browse` lists the Hosts announced on this network
/// (`Discovery`), each change sent as `onNearby`, until `endBrowse`: candidates only.
public final class AlphaAvatarTransportModule: Module, @unchecked Sendable {
  private let lock = NSLock()
  private var served: Set<String> = []
  private let network = NetworkPath()

  public func definition() -> ModuleDefinition {
    Name("AlphaAvatarTransport")

    Events("onNetworkChange", "onLocalNetwork", "onNearby")

    OnCreate {
      self.network.start { [weak self] kind in
        self?.sendEvent("onNetworkChange", ["kind": kind])
      }
    }

    Function("networkKind") {
      self.network.current
    }

    // Diagnostics on demand (`Diagnostics`): whether this build has them, and a line of the
    // App's JavaScript, timed there.
    Function("diagnosing") {
      Diagnostics.enabled
    }

    Function("diagnose") { (line: String) in
      Diagnostics.record(line)
    }

    Function("open") { (runtime: String, owner: String) in
      self.lock.withLock { _ = self.served.insert(runtime) }
      PinningTransport.shared.open(runtime: runtime, owner: owner)
    }

    AsyncFunction("send") { (owner: String, id: String, request: TransportRequest) async -> TransportOutcome in
      await PinningTransport.shared.send(owner: owner, id: id, request: request)
    }

    Function("cancel") { (owner: String, id: String) in
      PinningTransport.shared.cancel(owner: owner, id: id)
    }

    AsyncFunction("close") { (owner: String) in
      PinningTransport.shared.close(owner: owner)
    }

    AsyncFunction("observe") { (owner: String, id: String, request: ObserveRequest) async -> TransportOutcome in
      await PinningTransport.shared.observe(owner: owner, id: id, request: request)
    }

    AsyncFunction("verifyP256") { (spki: String, signature: String, data: String) -> Bool in
      IdentitySignature.verify(spki: spki, signature: signature, data: data)
    }

    AsyncFunction("localNetwork") { (host: String, port: Int, timeoutMs: Double) async -> String in
      await LocalNetwork.check(host: host, port: port, timeoutMs: timeoutMs)
    }

    // Synchronous, as `endLocalNetwork` is: both on the JavaScript thread, in the order called.
    Function("watchLocalNetwork") { (id: String, host: String, port: Int) in
      LocalNetwork.watch(id: id, host: host, port: port) { [weak self] said in
        self?.sendEvent("onLocalNetwork", ["id": id, "said": said])
      }
    }

    Function("endLocalNetwork") { (id: String) in
      LocalNetwork.end(id: id)
    }

    // Synchronous, as `endBrowse` is: an end called after a browse always reaches it.
    Function("browse") { (id: String) in
      Discovery.browse(id: id) { [weak self] event in
        let found: [[String: Any?]] = event.found.map {
          ["name": $0.name, "hostId": $0.hostId, "address": $0.address, "resolution": $0.resolution]
        }
        self?.sendEvent("onNearby", ["id": event.id, "state": event.state, "problem": event.problem, "found": found])
      }
    }

    Function("endBrowse") { (id: String) in
      Discovery.end(id: id)
    }

    OnDestroy {
      self.network.stop()
      LocalNetwork.endAll()
      Discovery.endAll()
      let runtimes = self.lock.withLock { self.served }
      PinningTransport.shared.reclaim(runtimes: runtimes)
    }
  }
}

/// A relay as the JavaScript side names it: the proxy's host and port.
struct RelayRecord: Record {
  @Field var host: String = ""
  @Field var port: Int = 0
}

/// A request as the JavaScript side gives it.
struct TransportRequest: Record {
  @Field var method: String = "GET"
  @Field var url: String = ""
  @Field var headers: [String: String] = [:]
  @Field var body: String? = nil
  @Field var timeoutMs: Double = 10_000
  @Field var pin: String? = nil
  @Field var relay: RelayRecord? = nil

  var relayEndpoint: RelayEndpoint? { relay.map { RelayEndpoint(host: $0.host, port: $0.port) } }
}

/// An observing exchange as the JavaScript side gives it: nothing in it can carry a secret.
struct ObserveRequest: Record {
  @Field var url: String = ""
  @Field var version: String = ""
  @Field var `protocol`: String = ""
  @Field var timeoutMs: Double = 5_000
  @Field var relay: RelayRecord? = nil

  var relayEndpoint: RelayEndpoint? { relay.map { RelayEndpoint(host: $0.host, port: $0.port) } }
}

/// An exchange's result: an answer (`ok`), or the failure and why. Never thrown: every
/// outcome, cancellation included, resolves the call.
struct TransportOutcome: Record {
  @Field var ok: Bool = false
  @Field var status: Int = 0
  @Field var text: String = ""
  @Field var tls: String? = nil
  @Field var spki: String? = nil
  @Field var failure: String? = nil
  @Field var message: String? = nil

  static func answer(status: Int, text: String, tls: String?, spki: String?) -> TransportOutcome {
    let outcome = TransportOutcome()
    outcome.ok = true
    outcome.status = status
    outcome.text = text
    outcome.tls = tls
    outcome.spki = spki
    return outcome
  }

  static func failed(_ failure: String, _ message: String, spki: String? = nil) -> TransportOutcome {
    let outcome = TransportOutcome()
    outcome.failure = failure
    outcome.message = message
    outcome.spki = spki
    return outcome
  }
}
