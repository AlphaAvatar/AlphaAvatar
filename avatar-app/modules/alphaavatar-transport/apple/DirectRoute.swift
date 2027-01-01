import Foundation
import Network
import Security

// Shared by the iOS App and the macOS desktop application, as all of apple/ is.

/// A direct route (no relay) over HTTPS whose certificate the exchange's pin judges, or that an
/// observing exchange only reads, whatever its address: an IP address, a local name, a qualified
/// DNS name. App Transport Security cannot be relied on to let a pin accept the Host's own
/// certificate under URLSession: at a qualified name it lets a delegate tighten trust, never
/// loosen it (KD-64; Apple: "You cannot loosen server trust requirements for an ATS-protected
/// domain"), and at a public IP address it refused that certificate after the pin had matched,
/// NSAllowsLocalNetworking notwithstanding (KD-68). ATS does not apply to Network.framework: such
/// an exchange is made here, over NWConnection with TLS whose verify block is the pin (or,
/// observing, only reads the key). URLSession keeps a relay's routes (their own exception,
/// `relay.invalid`), plain HTTP, and the exchanges the system's trust judges.
enum DirectRoute {
  /// `url`'s host as a connection names it: an IPv6 address without its brackets.
  static func host(_ url: URL) -> String? {
    guard var host = url.host, !host.isEmpty else { return nil }
    if host.hasPrefix("["), host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
    return host.isEmpty ? nil : host
  }

  /// Whether `host` is an IP address, not a name.
  static func address(_ host: String) -> Bool {
    IPv4Address(host) != nil || IPv6Address(host) != nil
  }

  /// The request line's target: the URL's own path and query, as written.
  private static func target(_ url: URL) -> String {
    let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    let path = components?.percentEncodedPath ?? ""
    let query = components?.percentEncodedQuery.map { "?\($0)" } ?? ""
    return (path.isEmpty ? "/" : path) + query
  }

  /// Whether `text` can be sent in a request's head as is: no line break, no NUL.
  private static func plain(_ text: String) -> Bool {
    !text.unicodeScalars.contains { $0 == "\r" || $0 == "\n" || $0 == "\0" }
  }

  /// The HTTP/1.1 request of `method` to `url` with `headers` and `body`, as written on the
  /// connection; nil when it cannot be written as asked (a field with a line break, say). The
  /// fields this exchange owns are its own, whatever the caller gives: the Host addressed (an
  /// IPv6 address in brackets, as in a URL), the body's length, no content coding, the
  /// connection closed after its answer.
  static func request(_ url: URL, method: String, headers: [String: String], body: Data?) -> Data? {
    guard let host = DirectRoute.host(url), !method.isEmpty, plain(method), !method.contains(" ") else { return nil }
    let owned: Set<String> = ["host", "connection", "content-length", "transfer-encoding", "accept-encoding"]
    let written = IPv6Address(host) != nil ? "[\(host)]" : host
    var head = "\(method) \(target(url)) HTTP/1.1\r\n"
    head += "Host: \(written)\(url.port.map { ":\($0)" } ?? "")\r\n"
    for (name, value) in headers.sorted(by: { $0.key < $1.key }) where !owned.contains(name.lowercased()) {
      guard !name.isEmpty, plain(name), !name.contains(":"), !name.contains(" "), plain(value) else { return nil }
      head += "\(name): \(value)\r\n"
    }
    if let body {
      head += "Content-Length: \(body.count)\r\n"
    } else if ["POST", "PUT", "PATCH"].contains(method.uppercased()) {
      head += "Content-Length: 0\r\n"
    }
    head += "Accept-Encoding: identity\r\nConnection: close\r\n\r\n"
    return Data(head.utf8) + (body ?? Data())
  }
}

/// One exchange by a direct route (`DirectRoute`): one TLS connection of its own (no other
/// exchange's, never reused), one HTTP/1.1 request on it once the handshake is done, and its
/// answer, then closed. The connection's certificate is judged in the handshake by the exchange's
/// policy: the pin (the Host's key, whoever vouches for it, or else refused: nothing is sent), or,
/// observing, any certificate, only to read its key. TLS 1.2 at least, ATS's cipher suites, a
/// name (never an address) as the server name; no proxy, no cookie, no redirect followed (a 3xx
/// is the answer), no retry: what is sent is sent once. While it runs its connection's handlers
/// hold it (nothing else need: its owner may be closed meanwhile), until it ends and lets them
/// go. Its mutable state is read and written under its lock only, hence `@unchecked Sendable`.
final class DirectExchange: @unchecked Sendable {
  typealias Finished = @Sendable (Data?, HTTPURLResponse?, Error?) -> Void

  private let url: URL
  private let request: Data
  private let connection: NWConnection
  private let queue = DispatchQueue(label: "alphaavatar.direct-route")
  private let lock = NSLock()
  private var reading: HTTPResponseReading
  private var finished: Finished?
  private var started = false
  private var cancelled = false

  /// The exchange of `method` to `url` (HTTPS, a direct route) with `headers` and `body`, its
  /// certificate judged by `policy` and what it learns kept in `exchange`; nil when its request
  /// cannot be written (a field with a line break, say): then nothing is sent.
  init?(url: URL, method: String, headers: [String: String], body: Data?, policy: Policy, exchange: Exchange) {
    guard let host = DirectRoute.host(url), url.scheme?.lowercased() == "https",
      let port = NWEndpoint.Port(rawValue: UInt16(clamping: url.port ?? 443)), port.rawValue != 0,
      let request = DirectRoute.request(url, method: method, headers: headers, body: body)
    else { return nil }
    self.url = url
    self.request = request
    self.reading = HTTPResponseReading(method: method.uppercased())

    let tls = NWProtocolTLS.Options()
    let security = tls.securityProtocolOptions
    // SNI carries a name only (RFC 6066): an address is sent none.
    if !DirectRoute.address(host) { sec_protocol_options_set_tls_server_name(security, host) }
    sec_protocol_options_set_min_tls_protocol_version(security, .TLSv12)
    sec_protocol_options_append_tls_ciphersuite_group(security, .ats)
    sec_protocol_options_add_tls_application_protocol(security, "http/1.1")
    // In the handshake, before any of the request is written: the pin, or observing, the key read.
    sec_protocol_options_set_verify_block(
      security,
      { _, presented, complete in
        let trust = sec_trust_copy_ref(presented).takeRetainedValue()
        let spki = leafPin(trust)
        switch policy {
        case .pinned(let pin):
          if let spki, spki == pin {
            exchange.trusted(Trust(kind: "pinned", spki: spki))
            complete(true)
          } else {
            exchange.refuse(spki)
            complete(false)
          }
        case .observing:
          exchange.trusted(Trust(kind: "observed", spki: spki))
          complete(true)
        case .system:
          complete(false)  // Never made here: the system's trust is URLSession's, under ATS
        }
      }, queue)
    let parameters = NWParameters(tls: tls)
    parameters.preferNoProxies = true
    connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: parameters)
  }

  /// The exchange ended (once): the connection cancelled, `finished` told.
  private func end(_ data: Data?, _ response: HTTPURLResponse?, _ error: Error?) {
    let told = lock.withLock { () -> Finished? in
      let told = finished
      finished = nil
      return told
    }
    guard let told else { return }
    connection.stateUpdateHandler = nil
    connection.cancel()
    told(data, response, error)
  }

  /// What a connection's failure is, as URLSession would say it (the transport's outcomes read
  /// URLError codes): a pin refused is told by the exchange itself, before this.
  private static func failure(_ error: NWError) -> URLError {
    switch error {
    case .dns: return URLError(.cannotFindHost)
    case .tls: return URLError(.secureConnectionFailed)
    case .posix(let code) where code == .ETIMEDOUT: return URLError(.timedOut)
    default: return URLError(.cannotConnectToHost)
    }
  }

  private func receive() {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { data, _, complete, error in
      if let error, !complete {
        self.end(nil, nil, Self.failure(error))
        return
      }
      let step = self.lock.withLock { self.reading.take(data ?? Data(), closed: complete) }
      switch step {
      case .more:
        self.receive()
      case .failed:
        self.end(nil, nil, URLError(.badServerResponse))
      case .done:
        let (status, headers, body) = self.lock.withLock { (self.reading.status, self.reading.headers, self.reading.body) }
        let response = HTTPURLResponse(url: self.url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
        self.end(body, response, response == nil ? URLError(.badServerResponse) : nil)
      }
    }
  }

  private func send() {
    connection.send(
      content: request,
      completion: .contentProcessed { error in
        if let error {
          self.end(nil, nil, Self.failure(error))
        } else {
          self.receive()
        }
      })
  }

  /// Run it: `finished` is told once, with the answer or why there is none (at once, cancelled,
  /// when it was cancelled before it started).
  func start(_ finished: @escaping Finished) {
    let early = lock.withLock { () -> Bool in
      self.finished = finished
      started = true
      return cancelled
    }
    if early {
      end(nil, nil, URLError(.cancelled))
      return
    }
    // Held by its connection until `end` lets it go: an exchange always ends (answered, failed,
    // or cancelled: its deadline is never far).
    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        self.send()
      case .waiting(let error), .failed(let error):
        // Waiting would wait for another network: this exchange ends now, as URLSession's would.
        self.end(nil, nil, Self.failure(error))
      case .cancelled:
        self.end(nil, nil, URLError(.cancelled))
      default:
        break
      }
    }
    connection.start(queue: queue)
  }

  /// End it now (its deadline, or its caller): the connection cancelled, told as cancelled; before
  /// it started, it ends as it starts.
  func cancel() {
    let running = lock.withLock { () -> Bool in
      cancelled = true
      return started
    }
    if running { connection.cancel() }
  }
}
