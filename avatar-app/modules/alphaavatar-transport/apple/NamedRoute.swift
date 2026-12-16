import Foundation
import Network
import Security

// Shared by the iOS App and the macOS desktop application, as all of apple/ is.

/// A direct route by DNS name (KD-64): its address a qualified name (a Host's `management.url`, a
/// dynamic DNS name) where the Host serves its own certificate. App Transport Security guards such
/// a name: under it URLSession lets a delegate tighten trust, never loosen it, so a pin cannot
/// accept the Host's own certificate there (Apple: "You cannot loosen server trust requirements
/// for an ATS-protected domain"). ATS does not apply to Network.framework: an exchange pinned to,
/// or observing, such a name is made here, over NWConnection with TLS whose verify block is the
/// pin (or, observing, only reads the key); every other exchange stays with URLSession: an IP
/// address, an unqualified or `.local` name (NSAllowsLocalNetworking), a relay's name (its own
/// exception), and any exchange the system's trust judges.
enum NamedRoute {
  /// Whether a direct route to `host` is made here: a qualified DNS name, not an IP address, not
  /// unqualified, not under `.local`, not a relay's name.
  static func takes(_ host: String) -> Bool {
    var name = host.lowercased()
    if name.hasSuffix(".") { name.removeLast() }
    guard !name.isEmpty, !name.contains(":"), IPv4Address(name) == nil, IPv6Address(name) == nil else { return false }
    guard name.contains(".") else { return false }  // Unqualified
    if name == "local" || name.hasSuffix(".local") { return false }
    return !RelayEndpoint.under(name)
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
  /// fields this exchange owns are its own, whatever the caller gives: the Host addressed, the
  /// body's length, no content coding, the connection closed after its answer.
  static func request(_ url: URL, method: String, headers: [String: String], body: Data?) -> Data? {
    guard let host = url.host, !method.isEmpty, plain(method), !method.contains(" ") else { return nil }
    let owned: Set<String> = ["host", "connection", "content-length", "transfer-encoding", "accept-encoding"]
    var head = "\(method) \(target(url)) HTTP/1.1\r\n"
    head += "Host: \(host)\(url.port.map { ":\($0)" } ?? "")\r\n"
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

/// An HTTP/1.1 response read as its bytes come (`take`): its head, then its body by
/// Content-Length, by chunked transfer coding, or until the connection closes; at most
/// `HTTPResponseReading.bodyLimit` bytes of body. Interim (1xx) answers are passed over. No content
/// coding is asked for, so none is undone.
struct HTTPResponseReading {
  enum Step: Equatable {
    case more, done
    case failed(String)
  }

  static let headLimit = 64 * 1024
  static let bodyLimit = 16 * 1024 * 1024
  private static let lineEnd = Data("\r\n".utf8)
  private static let headEnd = Data("\r\n\r\n".utf8)

  private(set) var status = 0
  private(set) var headers: [String: String] = [:]
  private(set) var body = Data()
  private var buffer = Data()
  private let bodiless: Bool

  // How the body ends, once the head is read: its length, chunked, or the connection's close.
  private var length: Int?
  private var chunked = false
  private var headRead = false
  /// Chunked: the bytes left of the chunk being read (nil: its size line is next); `trailer`
  /// once the last chunk was read.
  private var chunk: Int?
  private var trailer = false

  init(method: String) {
    bodiless = method == "HEAD"
  }

  /// `chunk` received (`closed`: the connection ended after it): whether the response is whole,
  /// needs more, or cannot be read.
  mutating func take(_ chunk: Data, closed: Bool) -> Step {
    buffer.append(chunk)
    if !headRead {
      switch readHead() {
      case .done: break
      case .more: return closed ? .failed("The Host closed the connection before its answer") : .more
      case .failed(let why): return .failed(why)
      }
    }
    return readBody(closed: closed)
  }

  /// The head, when all of it is here: its status and fields, and how its body ends.
  private mutating func readHead() -> Step {
    while true {
      guard let end = buffer.range(of: Self.headEnd) else {
        return buffer.count > Self.headLimit ? .failed("The Host's answer has too large a head") : .more
      }
      let head = String(decoding: buffer[buffer.startIndex..<end.lowerBound], as: UTF8.self)
      buffer = Data(buffer[end.upperBound...])
      var lines = head.components(separatedBy: "\r\n")
      let first = lines.removeFirst().split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
      guard first.count >= 2, first[0].hasPrefix("HTTP/1."), let code = Int(first[1]), (100...599).contains(code)
      else { return .failed("The Host's answer is not HTTP/1.1") }
      if code == 101 { return .failed("The Host switched protocols") }
      if code < 200 { continue }  // Interim: the answer follows

      var fields: [String: String] = [:]
      for line in lines {
        guard let colon = line.firstIndex(of: ":") else { return .failed("The Host's answer has a malformed field") }
        let name = line[..<colon].trimmingCharacters(in: .whitespaces)
        let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        if let known = fields.keys.first(where: { $0.caseInsensitiveCompare(name) == .orderedSame }) {
          fields[known] = "\(fields[known] ?? ""), \(value)"
        } else {
          fields[name] = value
        }
      }
      status = code
      headers = fields
      headRead = true

      let field = { (name: String) in fields.first { $0.key.caseInsensitiveCompare(name) == .orderedSame }?.value }
      if bodiless || code == 204 || code == 304 {
        length = 0
      } else if let coding = field("Transfer-Encoding")?.lowercased() {
        guard coding.split(separator: ",").last?.trimmingCharacters(in: .whitespaces) == "chunked" else {
          return .failed("The Host's answer has a transfer coding that is not chunked")
        }
        chunked = true
      } else if let text = field("Content-Length") {
        guard let count = Int(text), count >= 0 else { return .failed("The Host's answer has no usable length") }
        guard count <= Self.bodyLimit else { return .failed("The Host's answer is too large") }
        length = count
      }
      return .done
    }
  }

  private mutating func readBody(closed: Bool) -> Step {
    if let length {
      if buffer.count >= length {
        body = Data(buffer.prefix(length))
        return .done
      }
      return closed ? .failed("The Host closed the connection before the end of its answer") : .more
    }
    if !chunked {
      if buffer.count > Self.bodyLimit { return .failed("The Host's answer is too large") }
      if closed {
        body = buffer
        return .done
      }
      return .more
    }

    while true {
      if trailer {
        // The trailer's fields, if any, end with an empty line.
        if buffer.starts(with: Self.lineEnd) || buffer.range(of: Self.headEnd) != nil { return .done }
        if buffer.count > Self.headLimit { return .failed("The Host's answer has too large a trailer") }
        return closed ? .failed("The Host closed the connection before the end of its answer") : .more
      }
      if let left = chunk {
        guard buffer.count >= left + 2 else {
          return closed ? .failed("The Host closed the connection before the end of its answer") : .more
        }
        guard buffer[buffer.startIndex + left..<buffer.startIndex + left + 2] == Self.lineEnd else {
          return .failed("The Host's answer has a malformed chunk")
        }
        body.append(buffer.prefix(left))
        buffer = Data(buffer.dropFirst(left + 2))
        chunk = nil
        continue
      }
      guard let end = buffer.range(of: Self.lineEnd) else {
        if buffer.count > 1024 { return .failed("The Host's answer has a malformed chunk") }
        return closed ? .failed("The Host closed the connection before the end of its answer") : .more
      }
      let line = String(decoding: buffer[buffer.startIndex..<end.lowerBound], as: UTF8.self)
      buffer = Data(buffer[end.upperBound...])
      let text = line.split(separator: ";", maxSplits: 1).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
      guard let size = Int(text, radix: 16), size >= 0 else { return .failed("The Host's answer has a malformed chunk") }
      if size == 0 {
        trailer = true
        continue
      }
      guard body.count + size <= Self.bodyLimit else { return .failed("The Host's answer is too large") }
      chunk = size
    }
  }
}

/// One exchange by a named route (`NamedRoute`): one TLS connection of its own (no other
/// exchange's, never reused), one HTTP/1.1 request on it once the handshake is done, and its
/// answer, then closed. The connection's certificate is judged in the handshake by the exchange's
/// policy: the pin (the Host's key, whoever vouches for it, or else refused: nothing is sent), or,
/// observing, any certificate, only to read its key. TLS 1.2 at least, ATS's cipher suites, the
/// name as the server name; no proxy, no cookie, no redirect followed (a 3xx is the answer), no
/// retry: what is sent is sent once. While it runs its connection's handlers hold it (nothing
/// else need: its owner may be closed meanwhile), until it ends and lets them go. Its mutable
/// state is read and written under its lock only, hence `@unchecked Sendable`.
final class NamedRouteExchange: @unchecked Sendable {
  typealias Finished = @Sendable (Data?, HTTPURLResponse?, Error?) -> Void

  private let url: URL
  private let request: Data
  private let connection: NWConnection
  private let queue = DispatchQueue(label: "alphaavatar.named-route")
  private let lock = NSLock()
  private var reading: HTTPResponseReading
  private var finished: Finished?
  private var started = false
  private var cancelled = false

  /// The exchange of `method` to `url` (HTTPS, a named route) with `headers` and `body`, its
  /// certificate judged by `policy` and what it learns kept in `exchange`; nil when its request
  /// cannot be written (a field with a line break, say): then nothing is sent.
  init?(url: URL, method: String, headers: [String: String], body: Data?, policy: Policy, exchange: Exchange) {
    guard let host = url.host, url.scheme?.lowercased() == "https",
      let port = NWEndpoint.Port(rawValue: UInt16(clamping: url.port ?? 443)), port.rawValue != 0,
      let request = NamedRoute.request(url, method: method, headers: headers, body: body)
    else { return nil }
    self.url = url
    self.request = request
    self.reading = HTTPResponseReading(method: method.uppercased())

    let tls = NWProtocolTLS.Options()
    let security = tls.securityProtocolOptions
    sec_protocol_options_set_tls_server_name(security, host)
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
