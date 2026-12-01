import ExpoModulesCore

/// The App's HTTP transport to its Hosts on iOS (plan §13.10, §13.14 step 5). One exchange per
/// `send`: a redirect is never followed, so nothing meant for the Host reaches another address.
/// A request with an SPKI pin trusts only a certificate with that public key, whoever vouches
/// for it; one without trusts what the system trusts. The deadline covers the answer's body too,
/// and a cancelled exchange resolves as `aborted`.
public final class AlphaAvatarTransportModule: Module {
  private let transport = PinningTransport()

  public func definition() -> ModuleDefinition {
    Name("AlphaAvatarTransport")

    AsyncFunction("send") { (id: String, request: TransportRequest) async -> TransportOutcome in
      await self.transport.send(id: id, request: request)
    }

    Function("cancel") { (id: String) in
      self.transport.cancel(id: id)
    }
  }
}

/// A request as the JavaScript side gives it.
struct TransportRequest: Record {
  @Field var method: String = "GET"
  @Field var url: String = ""
  @Field var headers: [String: String] = [:]
  @Field var body: String? = nil
  @Field var timeoutMs: Double = 10_000
  @Field var pin: String? = nil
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
    var outcome = TransportOutcome()
    outcome.ok = true
    outcome.status = status
    outcome.text = text
    outcome.tls = tls
    outcome.spki = spki
    return outcome
  }

  static func failed(_ failure: String, _ message: String, spki: String? = nil) -> TransportOutcome {
    var outcome = TransportOutcome()
    outcome.failure = failure
    outcome.message = message
    outcome.spki = spki
    return outcome
  }
}
