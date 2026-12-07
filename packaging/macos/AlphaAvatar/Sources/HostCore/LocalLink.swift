// This computer's Host for the App's own window (the desktop application's), reached through the
// Host's local socket: the owner's channel, which the native side holds and never lends whole.
// What the App's pages send through it is checked against what a managing App does now (reads:
// the Host, its Avatar, its configuration, its operations); nothing that decides access (pairing
// decisions, the first authorization's window, devices, invitations) ever passes: those are the
// owner window's, after the system's authentication. The local socket is taken for this user's
// Host only when it and its directory belong to this user.
import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

public enum LinkError: Error, Equatable {
    /// Not a request the App's window may send through this computer's Host link.
    case refused(String)
    /// No Host of this user runs (or its socket is not this user's).
    case unavailable
}

public struct LocalLink: Sendable {
    /// The reads a managing App sends (stage 1.2): by method and path pattern.
    static let allowed: [(String, String)] = [
        ("GET", "^/hello$"),
        ("GET", "^/api/host/identity$"),
        ("GET", "^/api/host/status$"),
        ("GET", "^/api/avatar$"),
        ("GET", "^/api/configs(/[A-Za-z0-9_.-]+)?$"),
        ("GET", "^/api/operations(/[A-Za-z0-9_-]+)?$"),
    ]

    let transport: @Sendable () async -> HostTransport?

    public init(transport: @escaping @Sendable () async -> HostTransport?) {
        self.transport = transport
    }

    /// Whether the App's window may send this: its method and its path (no query considered,
    /// none of `..`).
    public static func permits(_ method: String, _ path: String) -> Bool {
        let bare = String(path.split(separator: "?", maxSplits: 1).first ?? "")
        guard !bare.contains(".."), !bare.contains("//") else { return false }
        return allowed.contains { $0.0 == method && bare.range(of: $0.1, options: .regularExpression) != nil }
    }

    public func send(_ method: String, _ path: String, body: Data?) async throws -> HTTPResponse {
        guard Self.permits(method, path) else { throw LinkError.refused("\(method) \(path)") }
        guard let transport = await transport() else { throw LinkError.unavailable }
        return try await transport.send(method, path, body: body)
    }
}

public enum LocalOwnership {
    /// The socket and the directory holding it belong to this user, the directory open to no
    /// one else: this user's Host's, not another user's on the same computer.
    public static func ownedByThisUser(_ socketPath: String) -> Bool {
        var socketInfo = stat()
        var directoryInfo = stat()
        let directory = (socketPath as NSString).deletingLastPathComponent
        guard lstat(socketPath, &socketInfo) == 0, lstat(directory, &directoryInfo) == 0 else { return false }
        let me = getuid()
        let isSocket = (socketInfo.st_mode & S_IFMT) == S_IFSOCK
        let isDirectory = (directoryInfo.st_mode & S_IFMT) == S_IFDIR
        let closed = (directoryInfo.st_mode & 0o077) == 0
        return isSocket && isDirectory && closed && socketInfo.st_uid == me && directoryInfo.st_uid == me
    }
}
