import Foundation
import Network
import Security
import os

// Shared by the iOS App and the macOS desktop application, as all of apple/ is (iOS: this
// module's pod; macOS: its Sources/AlphaAvatar/Shared links here). Each platform supplies
// `TransportRequest`, `ObserveRequest` and `TransportOutcome` (iOS: the Expo records in
// ios/AlphaAvatarTransportModule.swift; macOS: packaging/macos/AlphaAvatar/Sources/AlphaAvatar/Native.swift):
// read here, never changed in place, an outcome made only by `.answer` or `.failed`. Each
// request's relay, if any, is its `relayEndpoint`.

/// A relay a request goes through (KD-63): an HTTPS proxy at `host`:`port` speaking HTTP/1.1
/// CONNECT, its own certificate trusted by the system. Inside the tunnel the exchange's TLS is
/// the Host's own, judged by the exchange's policy (its pin) as on any route: the relay carries
/// bytes it cannot read. The request's URL names the Host (`<host_id>.relay.invalid`), which the
/// relay reads from CONNECT only to find the Host linked to it.
struct RelayEndpoint: Hashable, Sendable {
  let host: String
  let port: Int

  /// Usable: a host named, a port in range.
  var valid: Bool { !host.isEmpty && (1...65_535).contains(port) }

  /// The domain a relay's Host is named under inside its tunnel (RFC 6761's `.invalid`: never
  /// resolved, never anyone's). It is the App's one ATS exception (NSExceptionDomains
  /// `relay.invalid`, with its subdomains one label deep: app.config.ts and the macOS
  /// Info.plist): there ATS lets the pin judge the Host's own certificate, which it refuses
  /// elsewhere for a qualified name. Its other side, plain HTTP, is never sent: `named` and
  /// `PinningTransport.refusal` admit only HTTPS to such a name, and only through a relay.
  static let domain = "relay.invalid"

  /// Whether `host` is under `domain` (at any depth, or the domain itself; a final dot too).
  static func under(_ host: String) -> Bool {
    var name = host.lowercased()
    if name.hasSuffix(".") { name.removeLast() }
    return name == domain || name.hasSuffix("." + domain)
  }

  /// Whether `host` names a Host as a relay does: one label (its host_id) under `domain`, as the
  /// exception covers it.
  static func named(_ host: String) -> Bool {
    let name = host.lowercased()
    guard name.hasSuffix("." + domain) else { return false }
    let label = name.dropLast(domain.count + 1)
    return !label.isEmpty && !label.contains(".")
  }
}

/// Whether this system can send through a relay: Network.framework's CONNECT proxy for
/// URLSession is iOS 17 and macOS 14 (the App declares iOS 16.4 and macOS 13).
private func relaySupported() -> Bool {
  if #available(iOS 17.0, macOS 14.0, *) { return true }
  return false
}

/// The proxy configuration that sends a session's connections through `relay`: CONNECT over TLS
/// to the relay, verified by the system's trust (the default TLS options), the relay's name its
/// server name. Never failing over to a connection without it (Network's default, said here).
@available(iOS 17.0, macOS 14.0, *)
private func connectProxy(_ relay: RelayEndpoint) -> ProxyConfiguration? {
  guard let port = NWEndpoint.Port(rawValue: UInt16(relay.port)) else { return nil }
  let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(relay.host), port: port)
  var proxy = ProxyConfiguration(httpCONNECTProxy: endpoint, tlsOptions: NWProtocolTLS.Options())
  proxy.allowFailover = false
  return proxy
}

/// How a certificate was trusted: by the system, by the pin, or only observed; and its own pin.
struct Trust {
  let kind: String
  let spki: String?
}

/// How a session (or a direct route's exchange) judges the certificates its connections show: one
/// policy per session, never two.
enum Policy: Equatable {
  /// Only a certificate with this key, whoever vouches for it.
  case pinned(String)
  /// What the system trusts: chain and host name.
  case system
  /// Any, only to read its key: an observing exchange's, over which nothing secret is sent.
  case observing
}

/// What one exchange learned while it ran: how it ended early, how its certificate was
/// trusted, or the certificate it refused. Read and written from several queues, under its lock
/// only, hence `@unchecked Sendable`.
final class Exchange: @unchecked Sendable {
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
func leafPin(_ trust: SecTrust) -> String? {
  guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first
  else { return nil }
  return SubjectPublicKeyInfo.pin(certificate: SecCertificateCopyData(leaf) as Data)
}

/// One URLSession for one address, one policy and one way there (direct, or through one relay).
/// A connection is reused, and its certificate is judged when the connection is made, not for
/// each request on it: every connection of this session is judged by its one policy, and the
/// session keeps how it last trusted one. Its mutable state is read and written under its lock
/// only, hence `@unchecked Sendable`.
private final class TrustingSession: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  let policy: Policy
  /// The relay its connections go through; nil: direct.
  let relay: RelayEndpoint?
  /// Its number in diagnostics' lines.
  let serial = Diagnostics.serial()

  private let lock = NSLock()
  private var exchanges: [Int: Exchange] = [:]
  private var latest: Trust?

  private(set) lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    // Through a relay: every connection a CONNECT tunnel there (admitted only where the system
    // has it: `relaySupported`). Never a proxy otherwise, whatever the system's settings say.
    if let relay, #available(iOS 17.0, macOS 14.0, *), let proxy = connectProxy(relay) {
      configuration.proxyConfigurations = [proxy]
    }
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    return URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
  }()

  init(policy: Policy, relay: RelayEndpoint? = nil) {
    self.policy = policy
    self.relay = relay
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
    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    // The relay's own certificate is the system's to judge (its default handling): the policy
    // here is the Host's, for the TLS inside the tunnel.
    guard !challenge.protectionSpace.isProxy(),
      challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = challenge.protectionSpace.serverTrust
    else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    let exchange = lock.withLock { exchanges[task.taskIdentifier] }
    let spki = leafPin(trust)

    // One policy per session. With a pin, the key must be the pinned one, whatever the system
    // thinks of the certificate: a certificate an authority vouches for, with another key, is
    // refused (the same key renewed, or now vouched for, is accepted). Without a pin, the
    // system's trust: chain and host name. Either way this happens in the handshake, before the
    // request (its credential, code or body) is sent. Observing accepts any certificate, only
    // to report its key: what answers counts once the Host's identity signed it as its own.
    var trusted: Trust?
    switch policy {
    case .pinned(let pin):
      if let spki, spki == pin { trusted = Trust(kind: "pinned", spki: spki) }
    case .system:
      if SecTrustEvaluateWithError(trust, nil) { trusted = Trust(kind: "system", spki: spki) }
    case .observing:
      trusted = Trust(kind: "observed", spki: spki)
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

  // Diagnostics: how each task's request went, as URLSession measured it (wall clock, ms).
  func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
    guard Diagnostics.enabled else { return }
    let at = { (date: Date?) in date.map { String(Diagnostics.ms($0)) } ?? "-" }
    var line = "metrics session=\(serial) task=\(task.taskIdentifier) start=\(at(metrics.taskInterval.start))"
    line += " ms=\(Int((metrics.taskInterval.duration * 1000).rounded())) transactions=\(metrics.transactionMetrics.count)"
    for (index, step) in metrics.transactionMetrics.enumerated() {
      line += " [\(index) fetch=\(at(step.fetchStartDate)) connect=\(at(step.connectStartDate))-\(at(step.connectEndDate))"
      line += " tls=\(at(step.secureConnectionStartDate))-\(at(step.secureConnectionEndDate)) request=\(at(step.requestStartDate))"
      line += " response=\(at(step.responseStartDate))-\(at(step.responseEndDate)) reused=\(step.isReusedConnection)"
      line += " protocol=\(step.networkProtocolName ?? "-") remote=\(step.remoteAddress ?? "-"):\(step.remotePort.map { "\($0)" } ?? "-")]"
    }
    Diagnostics.note(line)
  }

  // Never followed: the redirect is the answer, and is refused as such, so the request's
  // credential, pairing code or body never reaches the address it points to.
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

/// The task an exchange runs, known once it is made: its completion needs its identifier. Written
/// once, before the task resumes; read only after, by its completion: `@unchecked Sendable`.
private final class TaskReference: @unchecked Sendable {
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

/// Whether a send may begin: its owner unknown (closed, reclaimed, never opened), its exchange
/// cancelled before it began, or begun as `task`.
private enum Admission {
  case unknownOwner
  case cancelledEarly
  case running(URLSessionTask)
}

/// An exchange under way: what it learns, how it is ended (its URLSession task cancelled, or its
/// direct route's connection), and its name in diagnostics.
private struct Running {
  let exchange: Exchange
  let cancel: () -> Void
  let label: String
}

/// One JS transport instance: its exchanges and URLSessions, which only it cancels or closes.
/// Read and written under `PinningTransport`'s lock.
private final class Owner {
  /// The JS runtime that opened it.
  let runtime: String
  /// One session per address and way there (direct, or each relay); a new pin replaces it.
  var sessions: [String: TrustingSession] = [:]
  var running: [String: Running] = [:]
  /// A cancel can come before its send has begun (the two cross the bridge on different
  /// queues): the send then ends at once.
  var cancelledEarly: Set<String> = []

  init(runtime: String) {
    self.runtime = runtime
  }
}

/// The App's transport on iOS, one for the process: every owner (a JS transport instance) with
/// its exchanges and URLSessions. One JS runtime runs at a time, so a new one opening means
/// every other runtime is gone (reloaded): its owners are reclaimed, not left to a cleanup its
/// JS can no longer run. A second owner of the same runtime leaves the first alone. An exchange
/// pinned to, or observing, a direct route over HTTPS goes by a TLS connection of its own instead
/// of a URLSession, whatever its address (`DirectRoute`, KD-64, KD-68: under ATS a pin cannot be
/// relied on to accept the Host's own certificate). Its owners are read and written under its
/// lock only, hence `@unchecked Sendable`.
final class PinningTransport: @unchecked Sendable {
  static let shared = PinningTransport()

  private let lock = NSLock()
  private var owners: [String: Owner] = [:]
  private let log = Logger(subsystem: "io.alphaavatar.app", category: "transport")

  private static func outcome(
    _ data: Data?,
    _ response: URLResponse?,
    _ error: Error?,
    url: URL,
    timeoutMs: Double,
    exchange: Exchange,
    relayed: Bool,
    kept: Trust?
  ) -> TransportOutcome {
    let unreached = relayed ? "The Host could not be reached through its relay" : "The Host could not be reached"
    switch exchange.endedAs {
    case .timedOut: return .failed("timeout", "No answer within \(Int(timeoutMs)) ms")
    case .aborted: return .failed("aborted", "Canceled")
    case nil: break
    }
    if let refused = exchange.refusedPin {
      return .failed(
        "untrusted",
        "The certificate is neither one the system trusts nor the one pinned for this Host",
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
        return .failed("network", unreached)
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
    let trust = url.scheme?.lowercased() == "https" ? (exchange.trustedAs ?? kept) : nil
    return .answer(status: http.statusCode, text: text, tls: trust?.kind, spki: trust?.spki)
  }

  /// Diagnostics: exchange `id`'s task `task` completed, with its status or its error's code.
  private static func finished(_ id: String, _ task: Int, _ response: URLResponse?, _ error: Error?) {
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let code = (error as? URLError)?.code.rawValue ?? 0
    Diagnostics.note("done id=\(id) task=\(task) status=\(status) error=\(code)")
  }

  /// The owners `removed` ended: each exchange resolves `aborted`, each URLSession is invalidated
  /// (which also releases its delegate). Called without the lock held.
  private func end(_ removed: [(id: String, owner: Owner)], _ why: String) {
    for (_, owner) in removed {
      // No longer listed: nothing adds to them any more.
      let (running, sessions) = lock.withLock { (Array(owner.running.values), Array(owner.sessions.values)) }
      for one in running {
        one.exchange.end(.aborted)
        one.cancel()
      }
      for trusting in sessions { trusting.session.invalidateAndCancel() }
      log.info(
        "Owner \(why, privacy: .public): \(running.count) exchanges ended, \(sessions.count) sessions invalidated")
    }
  }

  /// Owner `owner` of JS runtime `runtime`; the owners of every other runtime are reclaimed first.
  func open(runtime: String, owner: String) {
    let stale = lock.withLock { () -> [(id: String, owner: Owner)] in
      let gone = owners.filter { $0.value.runtime != runtime }.map { (id: $0.key, owner: $0.value) }
      for (id, _) in gone { owners.removeValue(forKey: id) }
      if owners[owner] == nil { owners[owner] = Owner(runtime: runtime) }
      return gone
    }
    end(stale, "reclaimed: its JS runtime was replaced")
  }

  /// Every owner of `runtimes` ended: the module instance that served them is destroyed.
  func reclaim(runtimes: Set<String>) {
    let stale = lock.withLock { () -> [(id: String, owner: Owner)] in
      let gone = owners.filter { runtimes.contains($0.value.runtime) }.map { (id: $0.key, owner: $0.value) }
      for (id, _) in gone { owners.removeValue(forKey: id) }
      return gone
    }
    end(stale, "reclaimed: its module was destroyed")
  }

  /// Owner `owner` ended and forgotten; another owner is never touched. Again: nothing.
  func close(owner id: String) {
    let removed = lock.withLock { owners.removeValue(forKey: id) }
    guard let removed else { return }
    end([(id: id, owner: removed)], "closed")
  }

  /// Whether a request to `host` may go `relay`'s way (nil: direct) here: nil when it may, else
  /// the failure it ends with, unsent. A name under `RelayEndpoint.domain` goes only through a
  /// relay (it resolves nowhere else, and its ATS exception must never carry plain HTTP); through
  /// a relay, only HTTPS to such a name (the Host's host_id), and only where the system has a
  /// CONNECT proxy for URLSession (`unsupported` otherwise).
  private static func refusal(_ relay: RelayEndpoint?, scheme: String, host: String) -> TransportOutcome? {
    guard let relay else {
      if RelayEndpoint.under(host) {
        return .failed("network", "A Host behind a relay is reached only through its relay")
      }
      return nil
    }
    guard relaySupported() else {
      return .failed("unsupported", "This system cannot reach a Host through a relay (iOS 17 or macOS 14 needed)")
    }
    guard relay.valid, scheme == "https", RelayEndpoint.named(host) else {
      return .failed("network", "The relay's address cannot be used")
    }
    return nil
  }

  /// An exchange by a direct route (`DirectRoute`) for `owner`, named `id`: over its own TLS
  /// connection, its certificate judged by `policy` in the handshake, under the same owner,
  /// cancellation, deadline and outcomes as one by URLSession. `observing`: its answer is the key
  /// it saw, never a trust.
  private func direct(
    owner ownerId: String, id: String, url: URL, method: String, headers: [String: String], body: Data?,
    policy: Policy, timeoutMs: Double
  ) async -> TransportOutcome {
    let exchange = Exchange()
    guard
      let direct = DirectExchange(
        url: url, method: method, headers: headers, body: body, policy: policy, exchange: exchange)
    else { return .failed("network", "The request cannot be written for this Host's address") }

    return await withCheckedContinuation { (continuation: CheckedContinuation<TransportOutcome, Never>) in
      let admission = lock.withLock { () -> Admission? in
        guard let owner = owners[ownerId] else { return .unknownOwner }
        if owner.cancelledEarly.remove(id) != nil { return .cancelledEarly }
        owner.running[id] = Running(exchange: exchange, cancel: { direct.cancel() }, label: "direct")
        return nil
      }
      switch admission {
      case .unknownOwner?:
        continuation.resume(returning: .failed("aborted", "The transport was closed"))
        return
      case .cancelledEarly?:
        continuation.resume(returning: .failed("aborted", "Canceled before it was sent"))
        return
      default:
        break
      }
      Diagnostics.note("direct id=\(id) observing=\(policy == .observing)")
      exchange.start(deadline: timeoutMs) {
        Diagnostics.note("deadline id=\(id)")
        direct.cancel()
      }
      direct.start { [weak self] data, response, error in
        Self.finished(id, -1, response, error)
        exchange.finished()
        self?.lock.withLock { _ = self?.owners[ownerId]?.running.removeValue(forKey: id) }
        let outcome = Self.outcome(
          data, response, error, url: url, timeoutMs: timeoutMs, exchange: exchange, relayed: false, kept: nil)
        guard policy == .observing, outcome.ok else {
          continuation.resume(returning: outcome)
          return
        }
        // Observed, not trusted: the key it saw, and no trust.
        continuation.resume(
          returning: .answer(status: outcome.status, text: outcome.text, tls: nil, spki: outcome.spki))
      }
    }
  }

  /// The session key of an origin reached `relay`'s way: a relayed session is never a direct one.
  private static func key(_ origin: String, _ relay: RelayEndpoint?) -> String {
    relay.map { "\(origin) via \($0.host):\($0.port)" } ?? origin
  }

  func send(owner ownerId: String, id: String, request: TransportRequest) async -> TransportOutcome {
    guard let url = URL(string: request.url), let scheme = url.scheme?.lowercased(),
      scheme == "https" || scheme == "http", let host = url.host, !host.isEmpty
    else { return .failed("network", "The Host's address cannot be used") }
    let relay = request.relayEndpoint
    if let refused = Self.refusal(relay, scheme: scheme, host: host) { return refused }
    // Pinned and direct: by its own connection, where the pin judges whatever ATS says of the
    // address (KD-64, KD-68).
    if relay == nil, scheme == "https", let pin = request.pin {
      return await direct(
        owner: ownerId, id: id, url: url, method: request.method, headers: request.headers,
        body: request.body.map { Data($0.utf8) }, policy: .pinned(pin), timeoutMs: request.timeoutMs)
    }

    var made = URLRequest(url: url)
    made.httpMethod = request.method
    for (name, value) in request.headers { made.setValue(value, forHTTPHeaderField: name) }
    if let body = request.body { made.httpBody = Data(body.utf8) }
    made.httpShouldHandleCookies = false
    made.cachePolicy = .reloadIgnoringLocalCacheData
    // URLSession's own timer is per pause in the data; the exchange's deadline covers it all.
    made.timeoutInterval = max(request.timeoutMs / 1000, 1)

    let origin = Self.key("\(scheme)://\(host):\(url.port ?? (scheme == "https" ? 443 : 80))", relay)
    let exchange = Exchange()
    let reference = TaskReference()
    return await withCheckedContinuation { (continuation: CheckedContinuation<TransportOutcome, Never>) in
      // The session found and the task made under one lock: a close (which invalidates the
      // session after it is unlisted) cannot come between them.
      let admission = lock.withLock { () -> Admission in
        guard let owner = owners[ownerId] else { return .unknownOwner }
        if owner.cancelledEarly.remove(id) != nil { return .cancelledEarly }
        let policy = request.pin.map(Policy.pinned) ?? .system
        let trusting: TrustingSession
        if let kept = owner.sessions[origin], kept.policy == policy {
          trusting = kept
          Diagnostics.note("send id=\(id) session=\(trusting.serial) kept")
        } else {
          // Connections the old session made were judged by its pin: it ends with its tasks.
          owner.sessions[origin]?.session.finishTasksAndInvalidate()
          trusting = TrustingSession(policy: policy, relay: relay)
          owner.sessions[origin] = trusting
          Diagnostics.note("send id=\(id) session=\(trusting.serial) new")
        }
        let task = trusting.session.dataTask(with: made) { [weak self] data, response, error in
          Self.finished(id, reference.identifier, response, error)
          exchange.finished()
          trusting.forget(reference.identifier)
          self?.lock.withLock { _ = self?.owners[ownerId]?.running.removeValue(forKey: id) }
          continuation.resume(
            returning: Self.outcome(
              data, response, error, url: url, timeoutMs: request.timeoutMs, exchange: exchange,
              relayed: trusting.relay != nil, kept: trusting.lastTrust))
        }
        reference.identifier = task.taskIdentifier
        trusting.register(task.taskIdentifier, exchange)
        owner.running[id] = Running(exchange: exchange, cancel: { task.cancel() }, label: "task=\(task.taskIdentifier)")
        Diagnostics.note("task id=\(id) session=\(trusting.serial) task=\(task.taskIdentifier)")
        return .running(task)
      }
      switch admission {
      case .unknownOwner:
        continuation.resume(returning: .failed("aborted", "The transport was closed"))
      case .cancelledEarly:
        continuation.resume(returning: .failed("aborted", "Canceled before it was sent"))
      case .running(let task):
        exchange.start(deadline: request.timeoutMs) {
          Diagnostics.note("deadline id=\(id)")
          task.cancel()
        }
        Diagnostics.note("resume id=\(id)")
        task.resume()
        Diagnostics.note("resumed id=\(id)")
      }
    }
  }

  /// The two paths an observing exchange may ask: a Host's bootstrap and its signed identity.
  private static let observedPaths: Set<String> = ["/hello", "/api/host/identity"]

  /// An observing exchange of `owner`, named `id`: a GET of one of the two paths a Host is
  /// identified by, with no header but the two version headers, no body, no cookie and no
  /// redirect, accepting any certificate only to report its key: directly over HTTPS by its own
  /// connection (`DirectRoute`), otherwise over a URLSession of its own, invalidated once it
  /// answers. Nothing secret can go on it: none is given.
  func observe(owner ownerId: String, id: String, request: ObserveRequest) async -> TransportOutcome {
    guard let url = URL(string: request.url), let scheme = url.scheme?.lowercased(),
      scheme == "https" || scheme == "http", let host = url.host, !host.isEmpty,
      Self.observedPaths.contains(url.path), url.query == nil, url.fragment == nil, url.user == nil
    else { return .failed("aborted", "Only a Host's identity is observed") }
    let relay = request.relayEndpoint
    if let refused = Self.refusal(relay, scheme: scheme, host: host) { return refused }
    // Observing and direct: by its own connection, where its key is read whatever ATS says of the
    // address (KD-64, KD-68).
    if relay == nil, scheme == "https" {
      return await direct(
        owner: ownerId, id: id, url: url, method: "GET",
        headers: ["AlphaAvatar-Version": request.version, "AlphaAvatar-Protocol": request.protocol], body: nil,
        policy: .observing, timeoutMs: request.timeoutMs)
    }

    var made = URLRequest(url: url)
    made.httpMethod = "GET"
    made.setValue(request.version, forHTTPHeaderField: "AlphaAvatar-Version")
    made.setValue(request.protocol, forHTTPHeaderField: "AlphaAvatar-Protocol")
    made.httpShouldHandleCookies = false
    made.cachePolicy = .reloadIgnoringLocalCacheData
    made.timeoutInterval = max(request.timeoutMs / 1000, 1)

    let exchange = Exchange()
    let reference = TaskReference()
    let trusting = TrustingSession(policy: .observing, relay: relay)
    return await withCheckedContinuation { (continuation: CheckedContinuation<TransportOutcome, Never>) in
      let admission = lock.withLock { () -> Admission in
        guard let owner = owners[ownerId] else { return .unknownOwner }
        if owner.cancelledEarly.remove(id) != nil { return .cancelledEarly }
        Diagnostics.note("observe id=\(id) session=\(trusting.serial) new")
        let task = trusting.session.dataTask(with: made) { [weak self] data, response, error in
          Self.finished(id, reference.identifier, response, error)
          exchange.finished()
          trusting.forget(reference.identifier)
          // Its one exchange is over: the session, and every connection it made, end.
          trusting.session.finishTasksAndInvalidate()
          self?.lock.withLock { _ = self?.owners[ownerId]?.running.removeValue(forKey: id) }
          let outcome = Self.outcome(
            data, response, error, url: url, timeoutMs: request.timeoutMs, exchange: exchange,
            relayed: trusting.relay != nil, kept: trusting.lastTrust)
          // Observed, not trusted: the key it saw, and no trust. Made anew, never changed in
          // place: the platform's outcome type may be a value (macOS) or a record (iOS).
          continuation.resume(
            returning: outcome.ok
              ? .answer(status: outcome.status, text: outcome.text, tls: nil, spki: outcome.spki)
              : outcome)
        }
        reference.identifier = task.taskIdentifier
        trusting.register(task.taskIdentifier, exchange)
        owner.running[id] = Running(exchange: exchange, cancel: { task.cancel() }, label: "task=\(task.taskIdentifier)")
        Diagnostics.note("task id=\(id) session=\(trusting.serial) task=\(task.taskIdentifier)")
        return .running(task)
      }
      switch admission {
      case .unknownOwner:
        trusting.session.invalidateAndCancel()
        continuation.resume(returning: .failed("aborted", "The transport was closed"))
      case .cancelledEarly:
        trusting.session.invalidateAndCancel()
        continuation.resume(returning: .failed("aborted", "Canceled before it was sent"))
      case .running(let task):
        exchange.start(deadline: request.timeoutMs) {
          Diagnostics.note("deadline id=\(id)")
          task.cancel()
        }
        Diagnostics.note("resume id=\(id)")
        task.resume()
        Diagnostics.note("resumed id=\(id)")
      }
    }
  }

  /// End `owner`'s exchange `id`; another owner's is never touched.
  func cancel(owner ownerId: String, id: String) {
    Diagnostics.note("cancel id=\(id)")
    let found = lock.withLock { () -> Running? in
      guard let owner = owners[ownerId] else { return nil }
      if let found = owner.running[id] { return found }
      owner.cancelledEarly.insert(id)
      return nil
    }
    guard let found else {
      Diagnostics.note("cancelled id=\(id) running=false")
      return
    }
    found.exchange.end(.aborted)
    found.cancel()
    Diagnostics.note("cancelled id=\(id) \(found.label)")
  }
}
