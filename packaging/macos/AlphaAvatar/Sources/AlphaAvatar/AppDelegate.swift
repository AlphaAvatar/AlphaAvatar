#if canImport(AppKit)
import AppKit
import HostCore

/// The application: its two windows, its menu, and what it owns (log §68.10).
///
/// Opening it shows the App, which connects this computer's Host by itself: the application
/// uses the management service running for this user, or starts its own, and links the App to it
/// (`LocalLink`: the reads a managing App makes, over the Host's local socket). Devices & access
/// (the owner window) opens only on demand: from the App, from the menu, or when a browser on
/// this computer asks for access. Closing a window leaves the application and the service
/// running; quitting stops the service only if this application started it; Stop management
/// service stops it whoever started it. The management service is not the Avatar: nothing here
/// starts or stops an Avatar.
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let authenticator = SystemAuthenticator()
    private let keeper = DecisionKeeper(file: Bundled.support.appendingPathComponent("decision.json"))
    private let session = OwnerSession()
    private let network = NetworkPath()
    private lazy var supervisor = ServiceSupervisor(commands: BundledCommands(python: Bundled.python))
    private var app: PageWindow!
    private var owner: PageWindow!
    private var statusItem: NSStatusItem?
    private var watching: Task<Void, Never>?
    /// The local request the owner window was last brought up for: brought up once per request.
    private var shownFor: String?
    /// The service as the App window was last told of it.
    private var told: ServiceState?

    private func api() async -> HostAPI? {
        guard let transport = await supervisor.transport() else { return nil }
        return HostAPI(transport: transport)
    }

    private var computerName: String { Host.current().localizedName ?? "This Mac" }

    /// This computer's Host as the owner window's pages show it.
    private func host() async -> JSONObject {
        let service = await supervisor.state()
        var info: JSONObject = ["name": computerName, "hostId": NSNull(), "fingerprint": NSNull(), "service": service.json]
        if service.state == .running, let status = try? await api()?.status() {
            info["hostId"] = status["host_id"] ?? NSNull()
            info["fingerprint"] = status["fingerprint"] ?? NSNull()
        }
        return info
    }

    private func ownerRouter() -> BridgeRouter {
        let api: @Sendable () async -> HostAPI? = { [weak self] in await self?.api() }
        let flow = DecisionFlow(api: api, keeper: keeper, authenticator: authenticator) { [weak self] requestId, phase in
            DispatchQueue.main.async { self?.owner.dispatch(["type": "phase", "requestId": requestId, "phase": phase]) }
        }
        return BridgeRouter(
            context: BridgeContext(
                api: api,
                host: { [weak self] in await self?.host() ?? [:] },
                service: { [weak self] start in
                    guard let self else { return [:] }
                    _ = start ? await self.supervisor.start() : await self.supervisor.stop()
                    await self.serviceChanged()
                    return await self.host()
                },
                openApp: { [weak self] in await MainActor.run { self?.app.front("/") } },
                close: { [weak self] in await MainActor.run { self?.owner.close() } }
            ),
            flow: flow,
            keeper: keeper,
            recovery: Recovery(api: api, session: session, authenticator: authenticator),
            authenticator: authenticator
        )
    }

    private func appRouter() -> AppBridgeRouter {
        let supervisor = supervisor
        let link = LocalLink(transport: { await supervisor.transport() })
        return AppBridgeRouter(
            context: AppBridgeContext(
                transport: PinningPort(network: network),
                crypto: NativeCrypto(),
                records: RecordFile(file: Bundled.support.appendingPathComponent("records.json")),
                secrets: KeychainVault(),
                link: link,
                service: { [weak self] start in
                    guard let self else { return [:] }
                    var state = await self.supervisor.state()
                    if start, state.state == .stopped || state.state == .failed {
                        state = await self.supervisor.start()
                        await self.serviceChanged()
                    }
                    return state.forApp
                },
                devicesAndAccess: { [weak self] in await MainActor.run { self?.owner.show("/host-window/recovery") } }
            )
        )
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let pages = PageFiles(root: Bundled.pages)
        let ownerRouter = ownerRouter()
        owner = PageWindow(kind: PageWindow.owner, pages: pages, handle: { try await ownerRouter.handle($0) }) { [weak self] shown in
            Task { try? await self?.api()?.windowShown(shown) }
        }
        let appRouter = appRouter()
        let name = (try? JSONSerialization.data(withJSONObject: [computerName])).flatMap { String(data: $0, encoding: .utf8) } ?? "[\"This Mac\"]"
        app = PageWindow(kind: PageWindow.app, pages: pages, prelude: "window.alphaavatarComputer = \(name)[0];", handle: { try await appRouter.handle($0) })
        network.start { [weak self] kind in
            DispatchQueue.main.async { self?.app.dispatch(["type": "network", "kind": kind]) }
        }
        makeMenu()
        app.show("/")
        watching = Task {
            _ = await supervisor.start() // Uses one running already; else starts its own
            await serviceChanged()
            await watch()
        }
    }

    /// Tell the App window when the service changed (started, stopped, another found): it finds
    /// this computer's Host again.
    private func serviceChanged() async {
        let state = await supervisor.refresh()
        await MainActor.run {
            self.refreshMenu()
            if state != self.told {
                self.told = state
                self.app.dispatch(["type": "local"])
            }
            self.owner.dispatch(["type": "changed"])
        }
    }

    /// While the application runs: the service's state followed (read again, `host locate` being
    /// a process, when its socket stops or starts answering, and each 30 s, or 10 s while it does
    /// not answer); a browser's first request on this computer brings Devices & access up at its
    /// review, once.
    private func watch() async {
        var beat = 0
        var answered = false
        while !Task.isCancelled {
            let view = try? await api()?.pairing()
            if view != nil != answered || beat % (view != nil ? 15 : 5) == 0 { await serviceChanged() }
            answered = view != nil
            beat += 1
            if let view {
                let requests = view["requests"] as? [JSONObject] ?? []
                let waiting = requests.first { $0["kind"] as? String == "local" && $0["state"] as? String == "pending" }
                let id = waiting?["id"] as? String
                await MainActor.run {
                    if let id, id != self.shownFor {
                        self.shownFor = id
                        self.owner.show("/host-window/request")
                    }
                }
            }
            try? await Task.sleep(nanoseconds: 2_000_000_000)
        }
    }

    // The menu (a further way in; the App window is the application's own)

    private func makeMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "AlphaAvatar"
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
        statusItem = item
        refreshMenu()
    }

    func menuNeedsUpdate(_ menu: NSMenu) { refreshMenu() }

    private func refreshMenu() {
        guard let menu = statusItem?.menu else { return }
        menu.removeAllItems()
        menu.addItem(withTitle: "Open AlphaAvatar", action: #selector(openApp), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Devices & access", action: #selector(openRecovery), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Start management service", action: #selector(startService), keyEquivalent: "").target = self
        menu.addItem(withTitle: "Stop management service", action: #selector(stopService), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit AlphaAvatar", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    }

    @objc private func openApp() { app.front("/") }
    @objc private func openRecovery() { owner.show("/host-window/recovery") }
    @objc private func startService() { Task { _ = await supervisor.start(); await serviceChanged() } }
    @objc private func stopService() { Task { _ = await supervisor.stop(); await serviceChanged() } }

    // Lifecycle

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows { app.front("/") }
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        watching?.cancel()
        network.stop()
        Task {
            try? await api()?.windowShown(false)
            await supervisor.quit() // Its own service only
            await MainActor.run { NSApp.reply(toApplicationShouldTerminate: true) }
        }
        return .terminateLater
    }
}
#endif
