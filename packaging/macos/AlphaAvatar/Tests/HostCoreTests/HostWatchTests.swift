// What the application does each time it reads its Host (review of 6690486b, items 3 and 8): the
// App window told to find this computer's Host again whenever another Host answers in the same
// place (its service running throughout), Devices & access brought up once per request and told
// which request waits each time, and the service read again only when due.
import Foundation
import XCTest
@testable import HostCore

final class HostWatchTests: XCTestCase {
    private func status(_ hostId: String, _ startedAt: String) -> JSONObject { ["host_id": hostId, "started_at": startedAt] }

    func testAnotherHostInTheSamePlaceRunningThroughoutIsFoundAgain() {
        var watch = HostWatch()
        let first = watch.tick(status: status("first", "t1"))
        XCTAssertTrue(first.refresh)
        XCTAssertFalse(watch.tick(status: status("first", "t1")).findAgain)
        // Replaced: the same socket answers throughout, never seen stopped.
        let replaced = watch.tick(status: status("second", "t2"))
        XCTAssertTrue(replaced.findAgain)
        XCTAssertTrue(replaced.refresh) // Its instance read again too
        XCTAssertFalse(watch.tick(status: status("second", "t2")).findAgain)
        // Started again (the same Host): found again as well; nothing is trusted by it.
        XCTAssertTrue(watch.tick(status: status("second", "t3")).findAgain)
    }

    func testTheServiceIsReadAgainWhenItsSocketStopsOrStartsAnsweringElseRarely() {
        var watch = HostWatch()
        XCTAssertTrue(watch.tick(status: status("h", "t")).refresh)
        let quiet = (0..<14).map { _ in watch.tick(status: status("h", "t")).refresh }
        XCTAssertEqual(quiet.filter { $0 }.count, 0)
        XCTAssertTrue(watch.tick(status: status("h", "t")).refresh) // Each 30 s
        let silent = watch.tick(status: nil)
        XCTAssertTrue(silent.refresh) // Stopped answering
        XCTAssertTrue(silent.findAgain)
        XCTAssertFalse(watch.tick(status: nil).refresh)
    }

    func testAServiceStateThatChangedTellsTheAppWindowOnce() {
        var watch = HostWatch()
        let running = ServiceState(state: .running, owned: true, local: "http://127.0.0.1:8091", problem: nil, instance: "h|7|/s")
        XCTAssertTrue(watch.changed(running))
        XCTAssertFalse(watch.changed(running))
        XCTAssertTrue(watch.changed(ServiceState(state: .running, owned: true, local: "http://127.0.0.1:8091", problem: nil, instance: "g|8|/s")))
    }

    func testDevicesAndAccessComesUpOncePerRequestAndIsToldWhichWaitsEachTime() {
        var watch = HostWatch()
        let view: JSONObject = ["requests": [["id": "A", "kind": "local", "state": "rejected"], ["id": "B", "kind": "local", "state": "pending"], ["id": "C", "kind": "invitation", "state": "pending"]]]
        XCTAssertEqual(HostWatch.waiting(in: view), "B")
        XCTAssertNil(HostWatch.waiting(in: ["requests": [["id": "C", "kind": "invitation", "state": "pending"]]]))
        XCTAssertTrue(watch.bringUp(for: "B"))
        XCTAssertFalse(watch.bringUp(for: "B")) // Once: the window may have been closed by its user
        XCTAssertTrue(watch.bringUp(for: "D"))
    }
}
