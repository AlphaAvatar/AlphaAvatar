// The management service's operations under one owner (review of 6690486b, item 4): a start
// waiting for its Host's socket is not taken for stopped by a refresh, a second start joins it,
// a stop or a quit meanwhile ends it, and no operation ending clears what a later one owns. The
// CLI is a stand-in whose Host comes up only when the test says so.
import Foundation
import XCTest
@testable import HostCore

/// The bundled CLI as a test drives it: `host start` spawns a process whose Host is reachable
/// only once `up` is called; `host stop` stops this home's Host.
final class SlowCommands: HostCommands, @unchecked Sendable {
    private let lock = NSLock()
    private var running: Located.Running?
    private var processes: [ServiceTests.FakeProcess] = []
    private var stopped = 0
    /// While true, `host stop` waits (its Host still answering) until it is set false.
    var stopHeld = false

    init(running: Located.Running? = nil) {
        self.running = running
    }

    var started: [ServiceTests.FakeProcess] { lock.withLock { processes } }
    var stops: Int { lock.withLock { stopped } }

    /// The latest process's Host is listening now, as `host_id` `hostId`.
    func up(hostId: String = "h1") {
        lock.withLock {
            let pid = 100 + processes.count
            running = .init(pid: pid, socket: "/s", local: "http://127.0.0.1:8091", version: "0.7.0", hostId: hostId)
        }
    }

    /// Another Host now runs for this home (started outside the application).
    func replace(hostId: String, pid: Int) {
        lock.withLock { running = .init(pid: pid, socket: "/s", local: "http://127.0.0.1:8091", version: "0.7.0", hostId: hostId) }
    }

    func locate() async throws -> Located {
        lock.withLock { Located(home: "/h", client: .init(version: "0.7.0", protocol: "p"), running: running) }
    }

    func start() throws -> HostProcess {
        lock.withLock {
            let process = ServiceTests.FakeProcess()
            processes.append(process)
            return process
        }
    }

    func stop() async throws -> Int32 {
        while lock.withLock({ stopHeld }) { try? await Task.sleep(nanoseconds: 10_000_000) }
        return lock.withLock {
            stopped += 1
            running = nil
            processes.forEach { $0.isRunning = false }
            return 0
        }
    }
}

final class ServiceOwnershipTests: XCTestCase {
    private func until(_ what: String, _ holds: () -> Bool) async throws {
        for _ in 0..<200 {
            if holds() { return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("not \(what)")
    }

    func testARefreshWhileItsHostComesUpDoesNotTakeTheStartForStopped() async throws {
        let commands = SlowCommands()
        let supervisor = ServiceSupervisor(commands: commands, patience: 5)
        let starting = Task { await supervisor.start() }
        try await until("spawned") { commands.started.count == 1 }
        let refreshed = await supervisor.refresh()
        XCTAssertEqual(refreshed.state, .starting)
        XCTAssertTrue(refreshed.owned)
        commands.up()
        let state = await starting.value
        XCTAssertEqual(state.state, .running)
        XCTAssertTrue(state.owned)
    }

    func testAStartAskedAgainWhileTheFirstWaitsJoinsIt() async throws {
        let commands = SlowCommands()
        let supervisor = ServiceSupervisor(commands: commands, patience: 5)
        let first = Task { await supervisor.start() }
        try await until("spawned") { commands.started.count == 1 }
        let second = Task { await supervisor.start() }
        try await Task.sleep(nanoseconds: 100_000_000)
        commands.up()
        let (a, b) = await (first.value, second.value)
        XCTAssertEqual(a.state, .running)
        XCTAssertEqual(b.state, .running)
        XCTAssertEqual(commands.started.count, 1) // One process, never a second
    }

    func testAStopWhileItStartsEndsTheStartAndLeavesNothingRunning() async throws {
        let commands = SlowCommands()
        let supervisor = ServiceSupervisor(commands: commands, patience: 5)
        let starting = Task { await supervisor.start() }
        try await until("spawned") { commands.started.count == 1 }
        let stopped = await supervisor.stop()
        XCTAssertEqual(stopped.state, .stopped)
        let started = await starting.value
        XCTAssertEqual(started.state, .stopped) // Ended by the stop: no failure to report
        XCTAssertEqual(commands.started.count, 1)
        XCTAssertFalse(commands.started[0].isRunning)
        // Stopped as asked: the start it ended is no failure to report afterwards.
        let state = await supervisor.state()
        XCTAssertEqual(state.state, .stopped)
    }

    func testARefreshWhileItStopsDoesNotTakeTheStopForRunning() async throws {
        let commands = SlowCommands()
        let supervisor = ServiceSupervisor(commands: commands, patience: 5)
        let starting = Task { await supervisor.start() }
        try await until("spawned") { commands.started.count == 1 }
        commands.up()
        _ = await starting.value
        commands.stopHeld = true // Its Host still answers while it stops
        let stopping = Task { await supervisor.stop() }
        try await Task.sleep(nanoseconds: 100_000_000)
        let refreshed = await supervisor.refresh()
        XCTAssertEqual(refreshed.state, .stopping)
        commands.stopHeld = false
        let stopped = await stopping.value
        XCTAssertEqual(stopped.state, .stopped)
    }

    func testQuittingWhileItStartsEndsItsOwnProcessOnly() async throws {
        let commands = SlowCommands()
        let supervisor = ServiceSupervisor(commands: commands, patience: 5)
        let starting = Task { await supervisor.start() }
        try await until("spawned") { commands.started.count == 1 }
        await supervisor.quit()
        _ = await starting.value
        XCTAssertFalse(commands.started[0].isRunning)
    }

    func testAStartThatFailsWhileAnotherIsAskedLosesNothingItOwns() async throws {
        let commands = SlowCommands()
        let supervisor = ServiceSupervisor(commands: commands, patience: 5)
        let first = Task { await supervisor.start() }
        try await until("spawned") { commands.started.count == 1 }
        let second = Task { await supervisor.start() }
        try await Task.sleep(nanoseconds: 100_000_000)
        commands.started.first?.output = "port in use"
        commands.started.first?.isRunning = false // The first one's Host failed
        try await Task.sleep(nanoseconds: 400_000_000)
        commands.up() // A Host of a later start, if one was made, comes up
        _ = await (first.value, second.value)
        await supervisor.quit()
        // Whatever it started, none of its own is left running unowned.
        XCTAssertTrue(commands.started.allSatisfy { !$0.isRunning }, "\(commands.started.map(\.isRunning))")
    }

    func testAHostRunningOutsideIsNeverStoppedByQuittingEvenAfterAFailedStart() async throws {
        let commands = SlowCommands(running: .init(pid: 7, socket: "/s", local: "http://127.0.0.1:8091", version: "0.7.0", hostId: "outside"))
        let supervisor = ServiceSupervisor(commands: commands, patience: 5)
        let state = await supervisor.start()
        XCTAssertFalse(state.owned)
        let again = await supervisor.start()
        XCTAssertEqual(again.state, .running)
        await supervisor.quit()
        XCTAssertEqual(commands.stops, 0)
        XCTAssertTrue(commands.started.isEmpty)
    }

    func testAnotherHostInTheSamePlaceIsAnotherInstance() async throws {
        // Replaced with the same version, socket and address, never seen stopped (item 8).
        let commands = SlowCommands(running: .init(pid: 7, socket: "/s", local: "http://127.0.0.1:8091", version: "0.7.0", hostId: "first"))
        let supervisor = ServiceSupervisor(commands: commands)
        let before = await supervisor.refresh()
        commands.replace(hostId: "second", pid: 8)
        let after = await supervisor.refresh()
        XCTAssertEqual(before.state, .running)
        XCTAssertEqual(after.state, .running)
        XCTAssertNotEqual(before, after)
        XCTAssertNotEqual(before.instance, after.instance)
    }
}
