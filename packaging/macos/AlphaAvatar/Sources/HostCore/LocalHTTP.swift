// HTTP/1.1 to the Host's local socket: whoever reaches it is the Host's own user, as the CLI is.
// One exchange per connection (Connection: close), its own timeout; nothing but this socket.
import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

/// A request's target as it is written on the Host's socket: origin-form (RFC 9112, 3.2.1), an
/// absolute path and at most a query, of the characters a URI allows there and nothing else: no
/// control character, space or line break (which could end the request line and carry another
/// request), no fragment, `%` only before two hex digits. Checked as written and written as
/// checked: nothing is decoded or normalized in between.
public struct RequestTarget: Equatable, Sendable {
    // pchar = unreserved / pct-encoded / sub-delims / ":" / "@"; a query adds "/" and "?".
    static let form = #"\A(?:/(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})*)+(?:\?(?:[A-Za-z0-9._~!$&'()*+,;=:@/?-]|%[0-9A-Fa-f]{2})*)?\z"#
    static let method = #"\A[A-Z]{1,16}\z"#

    public let text: String
    /// The path, up to its query.
    public let path: String

    public init?(_ text: String) {
        guard text.utf8.count <= 4_096, text.range(of: Self.form, options: .regularExpression) != nil else { return nil }
        self.text = text
        path = String(text.prefix { $0 != "?" })
    }

    /// Whether `method` is a method token (upper-case letters only, as every method the Host
    /// answers is).
    public static func isMethod(_ method: String) -> Bool {
        method.range(of: Self.method, options: .regularExpression) != nil
    }
}

public struct HTTPResponse: Sendable, Equatable {
    public let status: Int
    public let body: Data

    public init(status: Int, body: Data) {
        self.status = status
        self.body = body
    }
}

public enum TransportError: Error, Equatable {
    /// No answer: the socket is not there, refused, or the exchange broke or timed out. Whatever
    /// was asked may or may not have been done.
    case unreachable(String)
    /// An answer that is not HTTP.
    case malformed
}

public protocol HostTransport: Sendable {
    /// `host`: the Host the request is meant for (its `host_id`), named to it
    /// (`AlphaAvatar-Host`): another Host answering refuses it (`other_host`); nil names none.
    func send(_ method: String, _ path: String, body: Data?, host: String?) async throws -> HTTPResponse
}

extension HostTransport {
    func send(_ method: String, _ path: String, body: Data?) async throws -> HTTPResponse {
        try await send(method, path, body: body, host: nil)
    }
}

/// A Host's ID as `AlphaAvatar-Host` names it: 32 base32 characters, nothing else written.
public enum HostID {
    public static func valid(_ id: String) -> Bool { id.range(of: #"\A[a-z2-7]{32}\z"#, options: .regularExpression) != nil }
}

/// The local socket the Host's run file names, with the release version and protocol revision
/// every request to it carries (`alphaavatar host locate`).
public struct UnixSocketTransport: HostTransport {
    public let socketPath: String
    public let version: String
    public let protocolRevision: String
    public let timeout: TimeInterval

    public init(socketPath: String, version: String, protocolRevision: String, timeout: TimeInterval = 30) {
        self.socketPath = socketPath
        self.version = version
        self.protocolRevision = protocolRevision
        self.timeout = timeout
    }

    public func send(_ method: String, _ path: String, body: Data?, host: String?) async throws -> HTTPResponse {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global().async {
                do {
                    continuation.resume(returning: try self.exchange(method, path, body: body, host: host))
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    /// The request as written: every change JSON (one of no fields `{}`), as the Host requires.
    func request(_ method: String, _ path: String, body: Data?, host: String? = nil) -> Data {
        let changes = ["POST", "PUT", "PATCH", "DELETE"].contains(method)
        let sent = body ?? (changes ? Data("{}".utf8) : nil)
        var head = "\(method) \(path) HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n"
        head += "AlphaAvatar-Version: \(version)\r\nAlphaAvatar-Protocol: \(protocolRevision)\r\n"
        if let host { head += "AlphaAvatar-Host: \(host)\r\n" }
        if let sent {
            head += "Content-Type: application/json\r\nContent-Length: \(sent.count)\r\n"
        }
        var data = Data((head + "\r\n").utf8)
        if let sent { data.append(sent) }
        return data
    }

    func exchange(_ method: String, _ path: String, body: Data?, host: String? = nil) throws -> HTTPResponse {
        // Nothing that is not one method, one request target and one Host ID is ever written.
        guard RequestTarget.isMethod(method), RequestTarget(path) != nil else { throw TransportError.malformed }
        if let host, !HostID.valid(host) { throw TransportError.malformed }
        let descriptor = try connected()
        defer { close(descriptor) }
        try writeAll(descriptor, request(method, path, body: body, host: host))
        return try HTTPResponse.parse(try readAll(descriptor))
    }

    private func connected() throws -> Int32 {
        #if os(Linux)
        let descriptor = socket(AF_UNIX, Int32(SOCK_STREAM.rawValue), 0)
        #else
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        #endif
        guard descriptor >= 0 else { throw TransportError.unreachable("no socket") }
        var wait = timeval(tv_sec: Int(timeout), tv_usec: 0)
        setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &wait, socklen_t(MemoryLayout<timeval>.size))
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let path = Array(socketPath.utf8)
        let room = MemoryLayout.size(ofValue: address.sun_path)
        guard path.count < room else {
            close(descriptor)
            throw TransportError.unreachable("socket path too long")
        }
        withUnsafeMutableBytes(of: &address.sun_path) { bytes in
            bytes.copyBytes(from: path)
            bytes[path.count] = 0
        }
        let joined = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard joined == 0 else {
            close(descriptor)
            throw TransportError.unreachable(String(cString: strerror(errno)))
        }
        return descriptor
    }

    private func writeAll(_ descriptor: Int32, _ data: Data) throws {
        try data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            var sent = 0
            while sent < raw.count {
                let wrote = write(descriptor, raw.baseAddress! + sent, raw.count - sent)
                guard wrote > 0 else { throw TransportError.unreachable("write failed") }
                sent += wrote
            }
        }
    }

    private func readAll(_ descriptor: Int32) throws -> Data {
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 16_384)
        while true {
            let read = buffer.withUnsafeMutableBytes { Glue.read(descriptor, $0.baseAddress!, $0.count) }
            if read == 0 { return data }
            guard read > 0 else { throw TransportError.unreachable("no answer") }
            data.append(contentsOf: buffer[0..<read])
        }
    }
}

/// The C `read`, named apart from the methods called read here.
enum Glue {
    static func read(_ descriptor: Int32, _ buffer: UnsafeMutableRawPointer, _ count: Int) -> Int {
        #if canImport(Darwin)
        return Darwin.read(descriptor, buffer, count)
        #else
        return Glibc.read(descriptor, buffer, count)
        #endif
    }
}

extension HTTPResponse {
    /// A whole answer: its status line, its headers, its body (by its length, or chunked).
    static func parse(_ data: Data) throws -> HTTPResponse {
        guard let end = data.range(of: Data("\r\n\r\n".utf8)) else { throw TransportError.malformed }
        guard let head = String(data: data[data.startIndex..<end.lowerBound], encoding: .utf8) else {
            throw TransportError.malformed
        }
        let lines = head.components(separatedBy: "\r\n")
        let status = lines.first?.split(separator: " ")
        guard let status, status.count >= 2, status[0].hasPrefix("HTTP/1."), let code = Int(status[1]) else {
            throw TransportError.malformed
        }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            headers[name] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        var body = Data(data[end.upperBound...])
        if headers["transfer-encoding"]?.lowercased() == "chunked" {
            body = try dechunked(body)
        } else if let length = headers["content-length"].flatMap(Int.init) {
            guard body.count >= length else { throw TransportError.malformed }
            body = body.prefix(length)
        }
        return HTTPResponse(status: code, body: body)
    }

    static func dechunked(_ data: Data) throws -> Data {
        var out = Data()
        var at = data.startIndex
        while true {
            guard let line = data[at...].range(of: Data("\r\n".utf8)),
                  let text = String(data: data[at..<line.lowerBound], encoding: .ascii),
                  let size = Int(text.split(separator: ";")[0].trimmingCharacters(in: .whitespaces), radix: 16)
            else { throw TransportError.malformed }
            if size == 0 { return out }
            let start = line.upperBound
            guard data.distance(from: start, to: data.endIndex) >= size + 2 else { throw TransportError.malformed }
            let stop = data.index(start, offsetBy: size)
            out.append(data[start..<stop])
            at = data.index(stop, offsetBy: 2)
        }
    }
}
