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

var arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count >= 2, ["send", "observe"].contains(arguments[0]) else {
  usage("send|observe URL [--pin-of CERT.pem] [--relay HOST:PORT] [--header NAME:VALUE] [--body TEXT]")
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
