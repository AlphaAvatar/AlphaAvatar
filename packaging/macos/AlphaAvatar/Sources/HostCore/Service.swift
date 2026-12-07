// The management service and who owns it. The Host application runs the bundled CLI: `host
// locate` says whether a Host runs for this application home (ApplicationPaths, as `host start`
// chooses it) and the versions its requests carry. A Host running already (a terminal, a service
// unit) is used as it is and never stopped by quitting the application; one the application
// started is its own, stopped when it quits. One Host per home: `host start` refuses a second, and
// a port in use stops it (said so), never another port in its place.
import Foundation

public struct Located: Decodable, Equatable, Sendable {
    public struct Client: Decodable, Equatable, Sendable {
        public let version: String
        public let `protocol`: String
    }

    public struct Running: Decodable, Equatable, Sendable {
        public let pid: Int
        public let socket: String
        public let local: String?
        public let version: String?
        public let hostId: String?

        enum CodingKeys: String, CodingKey {
            case pid, socket, local, version
            case hostId = "host_id"
        }
    }

    public let home: String
    public let client: Client
    public let running: Running?
}

/// A `host start` this application began.
public protocol HostProcess: AnyObject, Sendable {
    var isRunning: Bool { get }
    /// What it wrote last (its reason, when it stopped).
    var output: String { get }
    func terminate()
    func waitUntilExit() async -> Int32
}

/// The bundled CLI.
public protocol HostCommands: Sendable {
    func locate() async throws -> Located
    func start() throws -> HostProcess
    /// `host stop`: its exit code.
    func stop() async throws -> Int32
}

public struct ServiceState: Equatable, Sendable {
    public enum State: String, Sendable { case running, starting, stopping, stopped, failed, other_version }

    public var state: State
    public var owned: Bool
    public var local: String?
    public var problem: String?

    public var json: JSONObject {
        ["state": state.rawValue, "owned": owned, "local": local ?? NSNull(), "problem": problem ?? NSNull()]
    }

    /// As the App window sees it: no address (it reaches the Host by the link only).
    public var forApp: JSONObject {
        ["state": state.rawValue, "owned": owned, "problem": problem ?? NSNull()]
    }
}

public actor ServiceSupervisor {
    private let commands: HostCommands
    private var process: HostProcess?
    private var located: Located?
    private var current = ServiceState(state: .stopped, owned: false, local: nil, problem: nil)
    private let patience: TimeInterval

    public init(commands: HostCommands, patience: TimeInterval = 30) {
        self.commands = commands
        self.patience = patience
    }

    public func state() -> ServiceState { current }

    /// The transport to the running Host, when it is this application's release and this
    /// user's (its socket and directory this user's own).
    public func transport() -> HostTransport? {
        guard current.state == .running, let located, let running = located.running else { return nil }
        guard LocalOwnership.ownedByThisUser(running.socket) else { return nil }
        return UnixSocketTransport(socketPath: running.socket, version: located.client.version, protocolRevision: located.client.protocol)
    }

    /// Read the Host running for this home now.
    @discardableResult
    public func refresh() async -> ServiceState {
        guard let found = try? await commands.locate() else {
            current = ServiceState(state: .failed, owned: false, local: nil, problem: "The Host's command could not be run")
            return current
        }
        located = found
        let owned = process?.isRunning == true
        if let running = found.running {
            let same = running.version == nil || running.version == found.client.version
            current = ServiceState(state: same ? .running : .other_version, owned: owned, local: running.local, problem: nil)
        } else if let process, !process.isRunning {
            current = ServiceState(state: .failed, owned: false, local: nil, problem: process.output.isEmpty ? nil : process.output)
            self.process = nil
        } else if current.state != .failed {
            current = ServiceState(state: .stopped, owned: false, local: nil, problem: nil)
        }
        return current
    }

    /// Start it, unless one runs: owned by this application.
    public func start() async -> ServiceState {
        await refresh()
        guard current.state == .stopped || current.state == .failed else { return current }
        let started: HostProcess
        do {
            started = try commands.start()
        } catch {
            current = ServiceState(state: .failed, owned: false, local: nil, problem: "\(error)")
            return current
        }
        process = started
        current = ServiceState(state: .starting, owned: true, local: nil, problem: nil)
        let deadline = Date().addingTimeInterval(patience)
        while Date() < deadline {
            if !started.isRunning { break }
            if let found = try? await commands.locate(), found.running != nil {
                located = found
                current = ServiceState(state: .running, owned: true, local: found.running?.local, problem: nil)
                return current
            }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        if started.isRunning { started.terminate() } // Did not come up in time
        _ = await started.waitUntilExit()
        process = nil
        current = ServiceState(state: .failed, owned: false, local: nil, problem: started.output.isEmpty ? "The management service did not start" : started.output)
        return current
    }

    /// Its own process ended: asked through its socket first (`host stop`), as any Host is; a
    /// signal only if it is still there after a while.
    private func end(_ process: HostProcess) async {
        _ = try? await commands.stop()
        let deadline = Date().addingTimeInterval(patience)
        while process.isRunning, Date() < deadline {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        if process.isRunning { process.terminate() }
        _ = await process.waitUntilExit()
    }

    /// Stop it: its own, or one running already (by `host stop`).
    public func stop() async -> ServiceState {
        current.state = .stopping
        if let process, process.isRunning {
            await end(process)
            self.process = nil
        } else {
            _ = try? await commands.stop()
        }
        current = ServiceState(state: .stopped, owned: false, local: nil, problem: nil)
        return await refresh()
    }

    /// Quitting the application: its own service stops; one it did not start keeps running.
    public func quit() async {
        guard let process, process.isRunning else { return }
        await end(process)
        self.process = nil
    }
}

/// The bundled CLI, run as processes: `<runtime>/python/bin/python3 -I -m alphaavatar.host.main`.
public struct BundledCommands: HostCommands {
    public let python: URL
    public let environment: [String: String]

    public init(python: URL, environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.python = python
        self.environment = environment
    }

    private func process(_ arguments: [String]) -> Process {
        let process = Process()
        process.executableURL = python
        process.arguments = ["-I", "-m", "alphaavatar.host.main"] + arguments
        process.environment = environment
        return process
    }

    private func run(_ arguments: [String]) async throws -> (Int32, Data) {
        let process = process(arguments)
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        try process.run()
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        return (process.terminationStatus, data)
    }

    public func locate() async throws -> Located {
        let (status, data) = try await run(["host", "locate"])
        guard status == 0 else { throw TransportError.malformed }
        return try JSONDecoder().decode(Located.self, from: data)
    }

    public func start() throws -> HostProcess {
        let started = process(["host", "start"])
        return try ChildProcess(started)
    }

    public func stop() async throws -> Int32 { try await run(["host", "stop"]).0 }
}

/// `host start` as this application's child: what it says last kept, for a failure's reason.
public final class ChildProcess: HostProcess, @unchecked Sendable {
    private let process: Process
    private let lock = NSLock()
    private var tail = ""

    init(_ process: Process) throws {
        self.process = process
        let pipe = Pipe()
        process.standardOutput = pipe
        process.standardError = pipe
        try process.run()
        // Its output read on a thread of its own, blocking, until it ends (EOF): the last of it
        // kept, a stopped Host's reason.
        let handle = pipe.fileHandleForReading
        Thread.detachNewThread { [weak self] in
            while true {
                let data = handle.availableData
                guard !data.isEmpty else { return }
                guard let self, let text = String(data: data, encoding: .utf8) else { continue }
                self.lock.lock()
                self.tail = String((self.tail + text).suffix(2_000))
                self.lock.unlock()
            }
        }
    }

    public var isRunning: Bool { process.isRunning }

    public var output: String {
        lock.lock()
        defer { lock.unlock() }
        return tail.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public func terminate() { process.terminate() }

    public func waitUntilExit() async -> Int32 {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                self.process.waitUntilExit()
                continuation.resume(returning: self.process.terminationStatus)
            }
        }
    }
}
