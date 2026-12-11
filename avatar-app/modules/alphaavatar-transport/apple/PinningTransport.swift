import Foundation
import Security
import os

// Shared by the iOS App and the macOS desktop application, as all of apple/ is (iOS: this
// module's pod; macOS: its Sources/AlphaAvatar/Shared links here). Each platform supplies
// `TransportRequest`, `ObserveRequest` and `TransportOutcome` (iOS: the Expo records in
// ios/AlphaAvatarTransportModule.swift; macOS: packaging/macos/AlphaAvatar/Sources/AlphaAvatar/Native.swift):
// read here, never changed in place, an outcome made only by `.answer` or `.failed`.

/// How a certificate was trusted: by the system, by the pin, or only observed; and its own pin.
private struct Trust {
  let kind: String
  let spki: String?
}

/// How a session judges the certificates its connections show: one policy per session, never two.
private enum Policy: Equatable {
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
private final class Exchange: @unchecked Sendable {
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

/// One URLSession for one address and one policy. A connection is reused, and its certificate
/// is judged when the connection is made, not for each request on it: every connection of this
/// session is judged by its one policy, and the session keeps how it last trusted one. Its
/// mutable state is read and written under its lock only, hence `@unchecked Sendable`.
private final class TrustingSession: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  let policy: Policy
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
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    return URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
  }()

  init(policy: Policy) {
    self.policy = policy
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
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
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

/// One JS transport instance: its exchanges and URLSessions, which only it cancels or closes.
/// Read and written under `PinningTransport`'s lock.
private final class Owner {
  /// The JS runtime that opened it.
  let runtime: String
  /// One session per address; a new pin replaces the address's session.
  var sessions: [String: TrustingSession] = [:]
  var running: [String: (task: URLSessionTask, exchange: Exchange)] = [:]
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
/// JS can no longer run. A second owner of the same runtime leaves the first alone. Its owners
/// are read and written under its lock only, hence `@unchecked Sendable`.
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
      for (task, exchange) in running {
        exchange.end(.aborted)
        task.cancel()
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

  func send(owner ownerId: String, id: String, request: TransportRequest) async -> TransportOutcome {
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
          trusting = TrustingSession(policy: policy)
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
              session: trusting))
        }
        reference.identifier = task.taskIdentifier
        trusting.register(task.taskIdentifier, exchange)
        owner.running[id] = (task, exchange)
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
  /// redirect, over a URLSession of its own that accepts any certificate only to report its key,
  /// and is invalidated once it answers. Nothing secret can go on it: none is given.
  func observe(owner ownerId: String, id: String, request: ObserveRequest) async -> TransportOutcome {
    guard let url = URL(string: request.url), let scheme = url.scheme?.lowercased(),
      scheme == "https" || scheme == "http", let host = url.host, !host.isEmpty,
      Self.observedPaths.contains(url.path), url.query == nil, url.fragment == nil, url.user == nil
    else { return .failed("aborted", "Only a Host's identity is observed") }

    var made = URLRequest(url: url)
    made.httpMethod = "GET"
    made.setValue(request.version, forHTTPHeaderField: "AlphaAvatar-Version")
    made.setValue(request.protocol, forHTTPHeaderField: "AlphaAvatar-Protocol")
    made.httpShouldHandleCookies = false
    made.cachePolicy = .reloadIgnoringLocalCacheData
    made.timeoutInterval = max(request.timeoutMs / 1000, 1)

    let exchange = Exchange()
    let reference = TaskReference()
    let trusting = TrustingSession(policy: .observing)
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
            session: trusting)
          // Observed, not trusted: the key it saw, and no trust. Made anew, never changed in
          // place: the platform's outcome type may be a value (macOS) or a record (iOS).
          continuation.resume(
            returning: outcome.ok
              ? .answer(status: outcome.status, text: outcome.text, tls: nil, spki: outcome.spki)
              : outcome)
        }
        reference.identifier = task.taskIdentifier
        trusting.register(task.taskIdentifier, exchange)
        owner.running[id] = (task, exchange)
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
    let found = lock.withLock { () -> (task: URLSessionTask, exchange: Exchange)? in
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
    found.task.cancel()
    Diagnostics.note("cancelled id=\(id) task=\(found.task.taskIdentifier)")
  }
}
