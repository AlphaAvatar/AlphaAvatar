import Foundation
import Security

/// How a certificate was trusted: by the system, or by the confirmed pin; and its own pin.
private struct Trust {
  let kind: String
  let spki: String?
}

/// What one exchange learned while it ran: how it ended early, how its certificate was
/// trusted, or the certificate it refused. Read and written from several queues.
private final class Exchange {
  enum Ending { case timedOut, aborted }

  private let lock = NSLock()
  private var ending: Ending?
  private var trust: Trust?
  private var refused: String??
  private var deadline: DispatchWorkItem?

  var endedAs: Ending? { lock.withLock { ending } }
  var trustedAs: Trust? { lock.withLock { trust } }
  /// The pin of a certificate it refused (nil inside when it could not be read); nil if none.
  var refusedPin: String?? { lock.withLock { refused } }

  func end(_ how: Ending) { lock.withLock { if ending == nil { ending = how } } }
  func trusted(_ how: Trust) { lock.withLock { trust = how } }
  func refuse(_ pin: String?) { lock.withLock { refused = .some(pin) } }

  /// End it as timed out after `ms`, by `cancel`: the whole exchange, its body included.
  func start(deadline ms: Double, cancel: @escaping () -> Void) {
    let item = DispatchWorkItem { [weak self] in
      self?.end(.timedOut)
      cancel()
    }
    lock.withLock { deadline = item }
    DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(Int(max(ms, 0))), execute: item)
  }

  func finished() { lock.withLock { deadline?.cancel() } }
}

/// The pin of the certificate that answered: the first of the chain the server sent.
private func leafPin(_ trust: SecTrust) -> String? {
  guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first
  else { return nil }
  return SubjectPublicKeyInfo.pin(certificate: SecCertificateCopyData(leaf) as Data)
}

/// One URLSession for one address and one pin. A connection is reused, and its certificate is
/// judged when the connection is made, not for each request on it: every connection of this
/// session is judged by its one pin, and the session keeps how it last trusted one.
private final class TrustingSession: NSObject, URLSessionTaskDelegate {
  let pin: String?

  private let lock = NSLock()
  private var exchanges: [Int: Exchange] = [:]
  private var latest: Trust?

  private(set) lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    return URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
  }()

  init(pin: String?) {
    self.pin = pin
    super.init()
  }

  var lastTrust: Trust? { lock.withLock { latest } }

  func register(_ identifier: Int, _ exchange: Exchange) {
    lock.withLock { exchanges[identifier] = exchange }
  }

  func forget(_ identifier: Int) {
    lock.withLock { _ = exchanges.removeValue(forKey: identifier) }
  }

  // No session-level challenge handler: URLSession then asks this one, per task, for the
  // server's trust too, so the exchange it concerns is known.
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = challenge.protectionSpace.serverTrust
    else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    let exchange = lock.withLock { exchanges[task.taskIdentifier] }
    let spki = leafPin(trust)

    // One policy per session, never both. With a pin, the key must be the pinned one, whatever
    // the system thinks of the certificate: a certificate an authority vouches for, with another
    // key, is refused (the same key renewed, or now vouched for, is accepted). Without a pin,
    // the system's trust: chain and host name. Either way this happens in the handshake, before
    // the request (its token, code, key or body) is sent.
    var trusted: Trust?
    if let pin {
      if let spki, spki == pin { trusted = Trust(kind: "pinned", spki: spki) }
    } else if SecTrustEvaluateWithError(trust, nil) {
      trusted = Trust(kind: "system", spki: spki)
    }
    guard let trusted else {
      exchange?.refuse(spki)
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    lock.withLock { latest = trusted }
    exchange?.trusted(trusted)
    completionHandler(.useCredential, URLCredential(trust: trust))
  }

  // Never followed: the redirect is the answer, and is refused as such, so the request's token,
  // pairing code, device key or body never reaches the address it points to.
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

/// The task an exchange runs, known once it is made: its completion needs its identifier.
private final class TaskReference {
  var identifier = -1
}

/// Where a redirect points, as an origin only (never its path, query or user information).
private func redirectOrigin(_ location: String?, from url: URL) -> String? {
  guard let location, let target = URL(string: location, relativeTo: url)?.absoluteURL,
    let scheme = target.scheme?.lowercased(), scheme == "http" || scheme == "https",
    let host = target.host, !host.isEmpty
  else { return nil }
  return target.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
}

final class PinningTransport {
  private let lock = NSLock()
  private var sessions: [String: TrustingSession] = [:]
  private var running: [String: (task: URLSessionTask, exchange: Exchange)] = [:]
  // A cancel can come before its send has begun (the two cross the bridge on different
  // queues): the send then ends at once.
  private var cancelledEarly: Set<String> = []

  /// The session for an address and pin: a new pin replaces the address's session, whose
  /// connections were judged by the old one.
  private func session(origin: String, pin: String?) -> TrustingSession {
    lock.withLock {
      if let kept = sessions[origin], kept.pin == pin { return kept }
      sessions[origin]?.session.finishTasksAndInvalidate()
      let made = TrustingSession(pin: pin)
      sessions[origin] = made
      return made
    }
  }

  private static func outcome(
    _ data: Data?,
    _ response: URLResponse?,
    _ error: Error?,
    url: URL,
    timeoutMs: Double,
    exchange: Exchange,
    session: TrustingSession
  ) -> TransportOutcome {
    switch exchange.endedAs {
    case .timedOut: return .failed("timeout", "No answer within \(Int(timeoutMs)) ms")
    case .aborted: return .failed("aborted", "Canceled")
    case nil: break
    }
    if let refused = exchange.refusedPin {
      return .failed(
        "untrusted",
        "The certificate is neither one the system trusts nor the one confirmed for this Host",
        spki: refused)
    }
    if let error {
      switch (error as? URLError)?.code {
      case .serverCertificateUntrusted?, .serverCertificateHasBadDate?,
        .serverCertificateHasUnknownRoot?, .serverCertificateNotYetValid?:
        return .failed("untrusted", "The certificate is not one the system trusts")
      case .timedOut?:
        return .failed("timeout", "No answer within \(Int(timeoutMs)) ms")
      case .cancelled?:
        return .failed("aborted", "Canceled")
      default:
        // The underlying error is not passed on: it can quote the request.
        return .failed("network", "The Host could not be reached")
      }
    }
    guard let http = response as? HTTPURLResponse else {
      return .failed("network", "The Host gave no HTTP answer")
    }
    if (300..<400).contains(http.statusCode) {
      let target = redirectOrigin(http.value(forHTTPHeaderField: "Location"), from: url)
      return .failed(
        "redirected",
        target.map { "The address redirects to \($0), which is not followed" }
          ?? "The address answers with a redirect, which is not followed")
    }

    let text = String(decoding: data ?? Data(), as: UTF8.self)
    let trust = url.scheme?.lowercased() == "https" ? (exchange.trustedAs ?? session.lastTrust) : nil
    return .answer(status: http.statusCode, text: text, tls: trust?.kind, spki: trust?.spki)
  }

  func send(id: String, request: TransportRequest) async -> TransportOutcome {
    if lock.withLock({ cancelledEarly.remove(id) != nil }) {
      return .failed("aborted", "Canceled before it was sent")
    }
    guard let url = URL(string: request.url), let scheme = url.scheme?.lowercased(),
      scheme == "https" || scheme == "http", let host = url.host, !host.isEmpty
    else { return .failed("network", "The Host's address cannot be used") }

    var made = URLRequest(url: url)
    made.httpMethod = request.method
    for (name, value) in request.headers { made.setValue(value, forHTTPHeaderField: name) }
    if let body = request.body { made.httpBody = Data(body.utf8) }
    made.httpShouldHandleCookies = false
    made.cachePolicy = .reloadIgnoringLocalCacheData
    // URLSession's own timer is per pause in the data; the exchange's deadline covers it all.
    made.timeoutInterval = max(request.timeoutMs / 1000, 1)

    let origin = "\(scheme)://\(host):\(url.port ?? (scheme == "https" ? 443 : 80))"
    let trusting = session(origin: origin, pin: request.pin)
    let exchange = Exchange()
    let reference = TaskReference()
    return await withCheckedContinuation { (continuation: CheckedContinuation<TransportOutcome, Never>) in
      let task = trusting.session.dataTask(with: made) { [weak self] data, response, error in
        exchange.finished()
        trusting.forget(reference.identifier)
        self?.lock.withLock { _ = self?.running.removeValue(forKey: id) }
        continuation.resume(
          returning: Self.outcome(
            data, response, error, url: url, timeoutMs: request.timeoutMs, exchange: exchange,
            session: trusting))
      }
      reference.identifier = task.taskIdentifier
      trusting.register(task.taskIdentifier, exchange)
      let early = lock.withLock { () -> Bool in
        running[id] = (task, exchange)
        return cancelledEarly.remove(id) != nil
      }
      exchange.start(deadline: request.timeoutMs) { task.cancel() }
      if early { exchange.end(.aborted) }
      task.resume()
      if early { task.cancel() }
    }
  }

  func cancel(id: String) {
    let found = lock.withLock { () -> (task: URLSessionTask, exchange: Exchange)? in
      if let found = running[id] { return found }
      cancelledEarly.insert(id)
      return nil
    }
    guard let found else { return }
    found.exchange.end(.aborted)
    found.task.cancel()
  }
}
