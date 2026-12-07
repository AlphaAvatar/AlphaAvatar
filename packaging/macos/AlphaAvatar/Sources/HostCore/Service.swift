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
    /// Which Host runs, while one does: its ID, process and socket. Another Host in the same place
    /// (the same release, socket and address) is another instance, and is found again as such.
    public var instance: String? = nil

    public var json: JSONObject {
        ["state": state.rawValue, "owned": owned, "local": local ?? NSNull(), "problem": problem ?? NSNull()]
    }

    /// As the App window sees it: no address (it reaches the Host by the link only).
    public var forApp: JSONObject {
        ["state": state.rawValue, "owned": owned, "problem": problem ?? NSNull()]
    }

    static let stopped = ServiceState(state: .stopped, owned: false, local: nil, problem: nil)
}

/// The management service and its one operation at a time. A start or a stop is the
/// supervisor's own operation, never two at once: a start asked while one is under way joins it,
/// anything else waits for it to end; a stop (or quitting) asked while a start waits for its Host
/// ends that start first, its process with it. A refresh never overwrites what an operation is
/// doing, and an operation ending clears only what it began itself.
public actor ServiceSupervisor {
    private enum Kind { case start, stop }

    private struct Operation {
        let id: Int
        let kind: Kind
        let task: Task<ServiceState, Never>
    }

    private let commands: HostCommands
    private let patience: TimeInterval
    /// The Host process this application started, while it is its own.
    private var process: HostProcess?
    private var located: Located?
    private var current = ServiceState.stopped
    /// The start or stop under way.
    private var operation: Operation?
    private var operations = 0
    /// A start under way was ended (a stop, quitting): it ends as stopped, not as failed.
    private var abandoned = false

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

    // Reading

    /// The state `found` shows (nil: the CLI could not be run), as this supervisor keeps it.
    private func apply(_ found: Located?) -> ServiceState {
        guard let found else {
            current = ServiceState(state: .failed, owned: false, local: nil, problem: "The Host's command could not be run")
            return current
        }
        located = found
        let own = process?.isRunning == true
        if let running = found.running {
            let same = running.version == nil || running.version == found.client.version
            let instance = "\(running.hostId ?? "?")|\(running.pid)|\(running.socket)"
            current = ServiceState(state: same ? .running : .other_version, owned: own, local: running.local, problem: nil, instance: instance)
        } else if let process, !process.isRunning {
            current = ServiceState(state: .failed, owned: false, local: nil, problem: process.output.isEmpty ? nil : process.output)
            self.process = nil
        } else if own {
            current = ServiceState(state: .starting, owned: true, local: nil, problem: nil)
        } else if current.state != .failed {
            current = .stopped
        }
        return current
    }

    /// Read the Host running for this home now; while an operation is under way (or one began
    /// while it was read), what that operation says stands.
    @discardableResult
    public func refresh() async -> ServiceState {
        guard operation == nil else { return current }
        let began = operations
        let found = try? await commands.locate()
        guard operation == nil, operations == began else { return current }
        return apply(found)
    }

    // Operations

    /// Run `kind` alone: one of the same kind under way is joined; another is waited for first.
    private func exclusive(_ kind: Kind) async -> ServiceState {
        while let running = operation {
            if running.kind == kind { return await running.task.value }
            _ = await running.task.value
        }
        operations += 1
        let id = operations
        let task = Task { await self.perform(kind, id) }
        operation = Operation(id: id, kind: kind, task: task)
        return await task.value
    }

    private func perform(_ kind: Kind, _ id: Int) async -> ServiceState {
        let state = kind == .start ? await starting() : await stopping()
        if operation?.id == id { operation = nil }
        return state
    }

    /// A start under way is ended: its process too (its Host not up yet, its socket not to be
    /// asked), and it ends as stopped.
    private func abandonStart() {
        guard operation?.kind == .start else { return }
        abandoned = true
        if let process, process.isRunning { process.terminate() }
    }

    private func starting() async -> ServiceState {
        abandoned = false
        let found = apply(try? await commands.locate())
        guard found.state == .stopped || found.state == .failed else { return found }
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
        while Date() < deadline, started.isRunning, !abandoned {
            if let found = try? await commands.locate(), found.running != nil, !abandoned, started.isRunning {
                return apply(found)
            }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        if started.isRunning { started.terminate() } // Did not come up in time, or ended
        _ = await started.waitUntilExit()
        if process === started { process = nil }
        if abandoned {
            current = .stopped
        } else {
            current = ServiceState(state: .failed, owned: false, local: nil, problem: started.output.isEmpty ? "The management service did not start" : started.output)
        }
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

    private func stopping() async -> ServiceState {
        current.state = .stopping
        if let own = process {
            if own.isRunning { await end(own) }
            if process === own { process = nil }
        } else {
            _ = try? await commands.stop() // One running already: stopped as asked
        }
        current = .stopped
        return apply(try? await commands.locate())
    }

    /// Start it, unless one runs: owned by this application. Asked while a start is under way,
    /// the same start.
    public func start() async -> ServiceState {
        await exclusive(.start)
    }

    /// Stop it: its own, or one running already (by `host stop`). A start under way ends first.
    public func stop() async -> ServiceState {
        abandonStart()
        return await exclusive(.stop)
    }

    /// Quitting the application: a start under way ends; its own service stops; one it did not
    /// start keeps running.
    public func quit() async {
        abandonStart()
        while let running = operation { _ = await running.task.value }
        guard let process, process.isRunning else { return }
        _ = await exclusive(.stop)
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
