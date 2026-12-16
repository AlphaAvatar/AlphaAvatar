import Foundation

// Shared by the iOS App and the macOS desktop application, as all of apple/ is; also built on its
// own, for its tests (packaging/macos/AlphaAvatar/Sources/ResponseReading, a link to this file).

/// An HTTP/1.1 response read as its bytes come (`take`): its head, then its body by
/// Content-Length, by chunked transfer coding, or until the connection closes; at most
/// `HTTPResponseReading.bodyLimit` bytes of body. Interim (1xx) answers are passed over. No content
/// coding is asked for, so none is undone.
///
/// Every length the answer gives is checked against what is left before it is added to anything
/// (KD-64 N1): an answer too large, or a length that cannot be read (signed, not decimal or
/// hexadecimal, beyond any integer), fails the exchange as an answer that cannot be read, never
/// the process. Foundation only, so that it is tested on any platform
/// (packaging/macos/AlphaAvatar/Tests/ResponseReadingTests).
struct HTTPResponseReading {
  enum Step: Equatable {
    case more, done
    case failed(String)
  }

  static let headLimit = 64 * 1024
  static let bodyLimit = 16 * 1024 * 1024
  /// The longest chunk-size line read (its size, extensions and all).
  static let chunkLineLimit = 1024
  private static let lineEnd = Data("\r\n".utf8)
  private static let headEnd = Data("\r\n\r\n".utf8)

  /// `text` as a length written in `radix` digits only (no sign, no space): nil when it is not
  /// one, or is more than any `Int` holds.
  private static func length(_ text: Substring, radix: Int) -> Int? {
    guard !text.isEmpty, text.allSatisfy({ $0.isASCII && $0.isHexDigit && (radix == 16 || $0.isNumber) }) else { return nil }
    return Int(text, radix: radix)
  }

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
        guard let count = Self.length(Substring(text), radix: 10) else { return .failed("The Host's answer has no usable length") }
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
        if buffer.count > Self.chunkLineLimit { return .failed("The Host's answer has a malformed chunk") }
        return closed ? .failed("The Host closed the connection before the end of its answer") : .more
      }
      let line = String(decoding: buffer[buffer.startIndex..<end.lowerBound], as: UTF8.self)
      buffer = Data(buffer[end.upperBound...])
      let text = line.split(separator: ";", maxSplits: 1).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
      guard let size = Self.length(Substring(text), radix: 16) else { return .failed("The Host's answer has a malformed chunk") }
      if size == 0 {
        trailer = true
        continue
      }
      // What is left of the limit first: the body read so far never exceeds it, so this cannot
      // overflow, whatever size the chunk claims.
      guard size <= Self.bodyLimit - body.count else { return .failed("The Host's answer is too large") }
      chunk = size
    }
  }
}
