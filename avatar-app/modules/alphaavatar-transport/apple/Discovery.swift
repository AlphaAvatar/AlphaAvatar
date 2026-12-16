import Foundation
import Network

// Shared by the iOS App and the macOS desktop application, as all of apple/ is.

/// One Host announced on this network, as the announcement says it: a candidate only. Its name
/// and `hostId` (the TXT record's `id`) are anyone's to claim; `address` is where it answered a
/// TCP connection (nothing sent over it). A page shows it to be chosen; the Host's identity is
/// proved afterwards, by its signed document, as for any address entered by hand.
/// `resolution`: `resolving` (no try has ended yet), `resolved` (`address` found; it is non-nil
/// exactly then) or `failed` (the last try found none; tried again on its own a few times, then
/// left until the browse starts again or the service is announced anew).
struct NearbyFound: Equatable, Sendable {
  let name: String
  let hostId: String?
  let address: String?
  let resolution: String
}

/// What one browse has found, each time it changes: `ready` (browsing; `found` may be empty),
/// `blocked` (the Local Network privacy setting refuses it, TN3179) or `failed` (`problem`).
struct NearbyEvent: Sendable {
  let id: String
  let state: String
  let problem: String?
  let found: [NearbyFound]

  /// As the page reads it: absent values are null.
  var json: [String: Any] {
    [
      "id": id,
      "state": state,
      "problem": problem ?? NSNull(),
      "found": found.map { one -> [String: Any] in
        [
          "name": one.name, "hostId": one.hostId ?? NSNull(), "address": one.address ?? NSNull(),
          "resolution": one.resolution,
        ]
      },
    ]
  }
}

/// A browse of the Hosts announced on this network (DNS-SD `_alphaavatar._tcp` in `local.`, as a
/// Host announces itself when its owner lets devices on its network reach it), from `browse`
/// until `end`. Each change of what it found is told as a `NearbyEvent`: a service seen or gone,
/// its address resolved or not, the browse blocked or failed. At most `limit` services are kept,
/// and `resolving` addresses resolved at a time, each within `resolveWait`. A service whose try
/// found no address is `failed` at once (a state the page can say, with its own Retry: a new
/// browse) and tried again on its own after each of `retries`, then no more until it is
/// announced anew (its name or `id` changed, or gone and back) or the browse ends.
///
/// Nothing found is trusted, fetched or remembered here. An address is resolved by opening a TCP
/// connection to the service and reading where it reached, then closing it, nothing sent.
///
/// Its state is read and written under its lock only, from its queue and the caller's (`end`),
/// hence `@unchecked Sendable`; who is told is told outside the lock.
final class Discovery: @unchecked Sendable {
  static let serviceType = "_alphaavatar._tcp"
  static let domain = "local."
  static let limit = 32
  static let resolving = 4
  /// Each address: IPv4 first for half of it, then either family.
  static let resolveWait = 3.0
  /// After a try that found no address, the next one this much later (seconds); after the last,
  /// none.
  static let retries: [Double] = [5, 15, 45]
  /// `kDNSServiceErr_PolicyDenied` (dns_sd.h): the system refused it for Local Network privacy.
  static let policyDenied: Int32 = -65570
  private static let hostId = try? NSRegularExpression(pattern: "^[a-z2-7]{32}$")

  /// How a service's address stands, as `NearbyFound.resolution` says it.
  private enum Resolution: String {
    case resolving, resolved, failed
  }

  /// One service seen: as announced, where it answered once resolved, how that stands, the tries
  /// that found none since it was announced (anew), and its retry waiting, if any. `generation`
  /// rises each time it is announced anew: a retry of an earlier one does nothing.
  private struct Seen {
    var name: String
    var hostId: String?
    var address: String?
    var resolution = Resolution.resolving
    var failures = 0
    var generation = 0
    var retry: DispatchWorkItem?
  }

  private let id: String
  private let browser: NWBrowser
  private let queue: DispatchQueue
  private let lock = NSLock()

  // Under the lock: who is told (until it ends), how the browse stands, the services seen in the
  // order they came, and the resolutions running or waiting for a turn.
  private var told: (@Sendable (NearbyEvent) -> Void)?
  private var state = "ready"
  private var problem: String?
  private var seen: [NWEndpoint: Seen] = [:]
  private var order: [NWEndpoint] = []
  private var running: [NWEndpoint: NWConnection] = [:]
  private var waiting: [NWEndpoint] = []

  private init(id: String, told: @escaping @Sendable (NearbyEvent) -> Void) {
    let parameters = NWParameters()
    parameters.includePeerToPeer = false
    self.id = id
    self.browser = NWBrowser(
      for: .bonjourWithTXTRecord(type: Self.serviceType, domain: Self.domain), using: parameters)
    self.queue = DispatchQueue(label: "alphaavatar.discovery")
    self.told = told
  }

  /// The TXT record's `id`, when it is a Host ID's form; nil otherwise.
  private static func announcedId(_ metadata: NWBrowser.Result.Metadata) -> String? {
    guard case .bonjour(let record) = metadata, let value = record["id"], let pattern = hostId,
      pattern.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)) != nil
    else { return nil }
    return value
  }

  /// Where a connection reached, as an `https://` address: an IPv4 or global IPv6 address and the
  /// port; nil for anything else (a name, a link-local address, which needs its interface).
  private static func address(_ endpoint: NWEndpoint?) -> String? {
    guard case .hostPort(let host, let port)? = endpoint else { return nil }
    switch host {
    case .ipv4(let address):
      let text = String(describing: address).split(separator: "%").first.map(String.init) ?? ""
      return text.isEmpty ? nil : "https://\(text):\(port.rawValue)"
    case .ipv6(let address):
      guard !address.isLinkLocal else { return nil }
      let text = String(describing: address).split(separator: "%").first.map(String.init) ?? ""
      return text.isEmpty ? nil : "https://[\(text)]:\(port.rawValue)"
    default:
      return nil
    }
  }

  /// Under the lock: what it found now, as told.
  private func eventLocked() -> NearbyEvent {
    let found = order.compactMap { seen[$0] }.map {
      NearbyFound(name: $0.name, hostId: $0.hostId, address: $0.address, resolution: $0.resolution.rawValue)
    }
    return NearbyEvent(id: id, state: state, problem: problem, found: found)
  }

  /// Tell what it found now, unless it ended.
  private func tell() {
    let (event, who) = lock.withLock { () -> (NearbyEvent, (@Sendable (NearbyEvent) -> Void)?) in
      (eventLocked(), told)
    }
    who?(event)
  }

  private func changed(_ browsing: NWBrowser.State) {
    let (state, problem): (String, String?)
    switch browsing {
    case .ready:
      (state, problem) = ("ready", nil)
    case .waiting(let error), .failed(let error):
      if case .dns(let code) = error, code == Self.policyDenied {
        (state, problem) = ("blocked", nil)
      } else {
        (state, problem) = ("failed", String(describing: error))
      }
    default:
      return
    }
    lock.withLock {
      self.state = state
      self.problem = problem
    }
    tell()
  }

  /// Under the lock: the next resolutions started, up to `resolving` at a time.
  private func startWaitingLocked() {
    while running.count < Self.resolving, !waiting.isEmpty {
      let endpoint = waiting.removeFirst()
      guard seen[endpoint] != nil else { continue }
      resolveLocked(endpoint, ipv4Only: true)
    }
  }

  /// Under the lock: a TCP connection to `endpoint` (IPv4 only first), read once ready, never
  /// written to; at `resolveWait / 2` it gives up its try.
  private func resolveLocked(_ endpoint: NWEndpoint, ipv4Only: Bool) {
    let parameters = NWParameters.tcp
    if ipv4Only, let ip = parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options {
      ip.version = .v4
    }
    let connection = NWConnection(to: endpoint, using: parameters)
    running[endpoint] = connection
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      guard let self, let connection else { return }
      switch state {
      case .ready:
        self.resolved(endpoint, connection, Self.address(connection.currentPath?.remoteEndpoint), ipv4Only: ipv4Only)
      case .failed, .waiting:
        self.resolved(endpoint, connection, nil, ipv4Only: ipv4Only)
      default:
        break
      }
    }
    connection.start(queue: queue)
    queue.asyncAfter(deadline: .now() + Self.resolveWait / 2) { [weak self, weak connection] in
      guard let self, let connection else { return }
      self.resolved(endpoint, connection, nil, ipv4Only: ipv4Only)
    }
  }

  /// Under the lock: `endpoint` tried again `delay` seconds from now, unless by then it was
  /// announced anew, is gone, has a try running or waiting, or the browse ended.
  private func retryLocked(_ endpoint: NWEndpoint, after delay: Double, generation: Int) {
    let item = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.lock.withLock {
        guard self.told != nil, var one = self.seen[endpoint], one.generation == generation else { return }
        one.retry = nil
        self.seen[endpoint] = one
        guard self.running[endpoint] == nil, !self.waiting.contains(endpoint) else { return }
        self.waiting.append(endpoint)
        self.startWaitingLocked()
      }
    }
    seen[endpoint]?.retry = item
    queue.asyncAfter(deadline: .now() + delay, execute: item)
  }

  /// A try of `endpoint` ended (`address`: where it reached; nil: it did not): kept, or tried
  /// again in either family after an IPv4 try that found none. A try that found none leaves it
  /// `failed`, tried again later while `retries` last. Told when what was found changed. A try
  /// already ended or replaced changes nothing.
  private func resolved(_ endpoint: NWEndpoint, _ connection: NWConnection, _ address: String?, ipv4Only: Bool) {
    let changed = lock.withLock { () -> Bool in
      guard running[endpoint] === connection else { return false }
      running[endpoint] = nil
      connection.stateUpdateHandler = nil
      connection.cancel()
      guard told != nil, var one = seen[endpoint] else { return false }
      if address == nil, ipv4Only {
        resolveLocked(endpoint, ipv4Only: false)
        return false
      }

      let before = one.resolution
      if let address {
        one.address = address
        one.resolution = .resolved
        one.failures = 0
      } else {
        one.failures += 1
        one.resolution = .failed
      }
      seen[endpoint] = one
      if address == nil, one.failures <= Self.retries.count {
        retryLocked(endpoint, after: Self.retries[one.failures - 1], generation: one.generation)
      }
      startWaitingLocked()
      return one.resolution != before
    }
    if changed { tell() }
  }

  private func resultsChanged(_ results: Set<NWBrowser.Result>) {
    lock.withLock {
      guard told != nil else { return }
      var now: [NWEndpoint: NWBrowser.Result] = [:]
      for result in results {
        guard case .service = result.endpoint else { continue }
        now[result.endpoint] = result
      }
      // Gone: forgotten, their resolutions and retries ended.
      for endpoint in order where now[endpoint] == nil {
        seen.removeValue(forKey: endpoint)?.retry?.cancel()
        if let connection = running.removeValue(forKey: endpoint) {
          connection.stateUpdateHandler = nil
          connection.cancel()
        }
      }
      order.removeAll { now[$0] == nil }
      waiting.removeAll { now[$0] == nil }
      // Seen: kept up to `limit`, resolved once. Announced anew (another name or `id`): what
      // was found of it before is not its own any more, so it is resolved again from the start.
      for (endpoint, result) in now.sorted(by: { "\($0.key)" < "\($1.key)" }) {
        guard case .service(let name, _, _, _) = endpoint else { continue }
        let announced = Self.announcedId(result.metadata)
        if var one = seen[endpoint] {
          if one.name != name || one.hostId != announced {
            one.retry?.cancel()
            if let connection = running.removeValue(forKey: endpoint) {
              connection.stateUpdateHandler = nil
              connection.cancel()
            }
            one = Seen(name: name, hostId: announced, address: nil, generation: one.generation + 1)
            if !waiting.contains(endpoint) { waiting.append(endpoint) }
          }
          seen[endpoint] = one
        } else if order.count < Self.limit {
          seen[endpoint] = Seen(name: name, hostId: announced, address: nil)
          order.append(endpoint)
          waiting.append(endpoint)
        }
      }
      startWaitingLocked()
    }
    tell()
  }

  private func start() {
    browser.stateUpdateHandler = { [weak self] state in self?.changed(state) }
    browser.browseResultsChangedHandler = { [weak self] results, _ in self?.resultsChanged(results) }
    browser.start(queue: queue)
  }

  /// Ended: the browser and every resolution and retry cancelled, no one told any more.
  private func finish() {
    let connections = lock.withLock { () -> [NWConnection] in
      told = nil
      waiting.removeAll()
      for one in seen.values { one.retry?.cancel() }
      let all = Array(running.values)
      running.removeAll()
      return all
    }
    browser.stateUpdateHandler = nil
    browser.browseResultsChangedHandler = nil
    browser.cancel()
    for connection in connections {
      connection.stateUpdateHandler = nil
      connection.cancel()
    }
  }

  /// Browse as `id`, registered and started before this returns (a browse of that ID already
  /// running is ended first); each change of what it found is `told`, until `end`.
  static func browse(id: String, told: @escaping @Sendable (NearbyEvent) -> Void) {
    let browse = Discovery(id: id, told: told)
    Browses.shared.replace(id, browse)?.finish()
    browse.start()
  }

  /// End the browse `id`; for one not running (ended already), nothing.
  static func end(id: String) {
    Browses.shared.take(id)?.finish()
  }

  /// End every browse (the module going away).
  static func endAll() {
    for browse in Browses.shared.takeAll() { browse.finish() }
  }
}

/// The browses under way, by the ID their caller gave.
private final class Browses: @unchecked Sendable {
  static let shared = Browses()
  private let lock = NSLock()
  private var browses: [String: Discovery] = [:]

  /// Keep `browse` as `id`: the one it replaces, if any.
  func replace(_ id: String, _ browse: Discovery) -> Discovery? {
    lock.withLock {
      let old = browses[id]
      browses[id] = browse
      return old
    }
  }

  func take(_ id: String) -> Discovery? {
    lock.withLock { browses.removeValue(forKey: id) }
  }

  func takeAll() -> [Discovery] {
    lock.withLock {
      let all = Array(browses.values)
      browses.removeAll()
      return all
    }
  }
}
