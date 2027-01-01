import Foundation

// The shared transport (Shared/: avatar-app/modules/alphaavatar-transport/apple) driven once, as
// the App window's bridge drives it, for its connection tests (Tests/TransportTests). They run
// it from inside an application bundle they assemble, so that App Transport Security applies
// that bundle's Info.plist: the App's own, or another. One exchange; its outcome, and the ATS
// exception domains this process reads from its bundle, printed as one JSON line. It reads no
// stdin and no socket of its own: the exchange ends by its deadline (15 s), and the whole probe
// by `limit` whatever happens, its outcome then `probe-timeout`.
//
//   TransportProbe send URL [--pin-of CERT.pem] [--relay HOST:PORT] [--header NAME:VALUE]... [--body TEXT]
//   TransportProbe observe URL [--relay HOST:PORT]
//   TransportProbe session URL --pin-of CERT.pem
//
// `session` is test code only, never the App's path: one exchange by URLSession alone, pinned in
// its delegate, as the transport made every exchange before KD-64 (and every one to an address
// before KD-68), to show what App Transport Security does with it: at a qualified name, or at an
// address the bundle's ATS dictionary leaves to ATS.

/// The pin of the certificate in the PEM file at `path`, as the App pins a Host's.
private func pin(ofCertificateAt path: String) -> String? {
  guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { return nil }
  let base64 = text.split(separator: "\n").filter { !$0.hasPrefix("-----") }.joined()
  guard let der = Data(base64Encoded: base64) else { return nil }
  return SubjectPublicKeyInfo.pin(certificate: der)
}

/// `HOST:PORT` as a relay; nil when it is not one.
private func relay(_ text: String) -> RelayEndpoint? {
  guard let colon = text.lastIndex(of: ":"), let port = Int(text[text.index(after: colon)...]) else { return nil }
  return RelayEndpoint(host: String(text[..<colon]), port: port)
}

/// The exception domains of the ATS dictionary this process's bundle has (none without one).
private func exceptionDomains() -> [String] {
  let security = Bundle.main.object(forInfoDictionaryKey: "NSAppTransportSecurity") as? [String: Any]
  let domains = security?["NSExceptionDomains"] as? [String: Any]
  return (domains?.keys).map { $0.sorted() } ?? []
}

private func printed(_ object: [String: Any]) {
  let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{}".utf8)
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}

/// The most the probe runs, whatever its exchange does (seconds).
private let limit = 30.0

private func usage(_ why: String) -> Never {
  FileHandle.standardError.write(Data("TransportProbe: \(why)\n".utf8))
  exit(2)
}

/// `session`'s delegate: the server's certificate accepted only when its key is the pinned one,
/// as the transport's URLSession delegate does; whether it was asked, and whether the key matched.
private final class PinOnly: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  private let pin: String
  private let lock = NSLock()
  private var asked = false
  private var matched = false

  init(pin: String) {
    self.pin = pin
  }

  var judged: (asked: Bool, matched: Bool) { lock.withLock { (asked, matched) } }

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
    let same = leafPin(trust) == pin
    lock.withLock {
      asked = true
      matched = same
    }
    completionHandler(same ? .useCredential : .cancelAuthenticationChallenge, same ? URLCredential(trust: trust) : nil)
  }
}

/// `session`: one GET of `url` by URLSession alone, pinned to `pin`.
private func session(_ url: String, pin: String) async -> [String: Any] {
  guard let target = URL(string: url) else { usage("not a URL: \(url)") }
  let delegate = PinOnly(pin: pin)
  let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
  defer { session.invalidateAndCancel() }
  var request = URLRequest(url: target)
  request.timeoutInterval = 15
  do {
    let (_, response) = try await session.data(for: request)
    let judged = delegate.judged
    return [
      "ok": true, "status": (response as? HTTPURLResponse)?.statusCode ?? 0, "asked": judged.asked,
      "matched": judged.matched,
    ]
  } catch {
    let failure = error as NSError
    let judged = delegate.judged
    return [
      "ok": false, "failure": "\(failure.domain) \(failure.code)", "asked": judged.asked, "matched": judged.matched,
    ]
  }
}

var arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count >= 2, ["send", "observe", "session"].contains(arguments[0]) else {
  usage("send|observe|session URL [--pin-of CERT.pem] [--relay HOST:PORT] [--header NAME:VALUE] [--body TEXT]")
}
let mode = arguments.removeFirst()
let url = arguments.removeFirst()
var pinned: String?
var through: RelayEndpoint?
var headers: [String: String] = [:]
var body: String?
while !arguments.isEmpty {
  let flag = arguments.removeFirst()
  guard !arguments.isEmpty else { usage("\(flag) takes a value") }
  let value = arguments.removeFirst()
  switch flag {
  case "--pin-of":
    guard let found = pin(ofCertificateAt: value) else { usage("no certificate's pin in \(value)") }
    pinned = found
  case "--relay":
    guard let found = relay(value) else { usage("--relay takes HOST:PORT") }
    through = found
  case "--header":
    let parts = value.split(separator: ":", maxSplits: 1).map(String.init)
    guard parts.count == 2 else { usage("--header takes NAME:VALUE") }
    headers[parts[0]] = parts[1]
  case "--body":
    body = value
  default:
    usage("unknown \(flag)")
  }
}

DispatchQueue.global().asyncAfter(deadline: .now() + limit) {
  printed(["ok": false, "failure": "probe-timeout", "message": "The probe ran past \(Int(limit)) s"])
  exit(3)
}
if mode == "session" {
  guard let pinned else { usage("session takes --pin-of") }
  var found = await session(url, pin: pinned)
  found["pin"] = pinned
  found["exceptions"] = exceptionDomains()
  printed(found)
  exit(0)
}

PinningTransport.shared.open(runtime: "probe", owner: "probe")
let outcome: TransportOutcome
if mode == "send" {
  var request = TransportRequest()
  request.method = body == nil ? "GET" : "POST"
  request.url = url
  request.headers = headers
  request.body = body
  request.timeoutMs = 15_000
  request.pin = pinned
  request.relayEndpoint = through
  outcome = await PinningTransport.shared.send(owner: "probe", id: "probe", request: request)
} else {
  var request = ObserveRequest()
  request.url = url
  request.version = "probe"
  request.protocol = "probe"
  request.timeoutMs = 15_000
  request.relayEndpoint = through
  outcome = await PinningTransport.shared.observe(owner: "probe", id: "probe", request: request)
}
PinningTransport.shared.close(owner: "probe")

printed([
  "ok": outcome.ok, "status": outcome.status, "text": outcome.text, "tls": outcome.tls ?? NSNull(),
  "spki": outcome.spki ?? NSNull(), "failure": outcome.failure ?? NSNull(), "message": outcome.message ?? NSNull(),
  "pin": pinned ?? NSNull(), "bundle": Bundle.main.bundlePath, "exceptions": exceptionDomains(),
])
exit(0)
