#if canImport(AppKit)
import AppKit
import HostCore

/// The application: its two windows, its menus, and what it owns (log §68.10).
///
/// Opening it shows the App, which connects this computer's Host by itself: the application
/// uses the management service running for this user, or starts its own, and links the App to it
/// (`LocalLink`: the reads a managing App makes, over the Host's local socket). Devices & access
/// (the owner window) opens only on demand: from the App, from the menu, or when a browser on
/// this computer asks for access. Closing a window leaves the application and the service
/// running; quitting stops the service only if this application started it; Stop management
/// service stops it whoever started it. The management service is not the Avatar: nothing here
/// starts or stops an Avatar.
///
/// All of it runs on the main thread (`@MainActor`): AppKit declares its delegate methods one by
/// one as the main actor's, which does not make the class so, and its menu actions and windows
/// are the main thread's too. The Host is reached off it, by the supervisor (an actor of its own).
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let authenticator = SystemAuthenticator()
    private let keeper = DecisionKeeper(file: Bundled.support.appendingPathComponent("decision.json"))
    private let session = OwnerSession()
    private let network = NetworkPath()
    private let supervisor = ServiceSupervisor(commands: BundledCommands(python: Bundled.python))
    private var app: PageWindow!
    private var owner: PageWindow!
    private var statusItem: NSStatusItem?
    private var watching: Task<Void, Never>?
    /// What each reading of the Host calls for (HostCore, tested there).
    private var watch = HostWatch()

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
            DispatchQueue.main.async { [self] in self?.owner.dispatch(["type": "phase", "requestId": requestId, "phase": phase]) }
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
                openApp: { [weak self] in await self?.app.front("/") },
                close: { [weak self] in await self?.owner.close() }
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
                devicesAndAccess: { [weak self] in await self?.owner.show("/host-window/recovery") },
                nearby: NearbyBrowsing(found: { [weak self] event in
                    DispatchQueue.main.async { [self] in self?.nearbyFound(event) }
                })
            )
        )
    }

    /// What a browse of this network found, sent to the App page as it sends the network path:
    /// `{"type": "nearby", "id", "state", "problem", "found": [{"name", "hostId", "address",
    /// "resolution"}]}`.
    private func nearbyFound(_ event: NearbyEvent) {
        var detail = event.json
        detail["type"] = "nearby"
        app.dispatch(detail)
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
            DispatchQueue.main.async { [self] in self?.app.dispatch(["type": "network", "kind": kind]) }
        }
        makeMainMenu()
        makeMenu()
        app.show("/")
        watching = Task {
            _ = await supervisor.start() // Uses one running already; else starts its own
            await serviceChanged()
            await watchHost()
        }
    }

    /// Read the service again; tell the App window when it changed (started, stopped, another
    /// instance found), so that it finds this computer's Host again.
    private func serviceChanged() async {
        let state = await supervisor.refresh()
        await MainActor.run {
            self.refreshMenu()
            if self.watch.changed(state) { self.app.dispatch(["type": "local"]) }
            self.owner.dispatch(["type": "changed"])
        }
    }

    /// While the application runs: each 2 s, the Host's status and pairing as its socket answers
    /// them, and what `HostWatch` says they call for.
    private func watchHost() async {
        while !Task.isCancelled {
            let api = await api()
            let status = try? await api?.status()
            let view = try? await api?.pairing()
            let tick = await MainActor.run { self.watch.tick(status: status) }
            if tick.findAgain { await MainActor.run { self.app.dispatch(["type": "local"]) } }
            if tick.refresh { await serviceChanged() }
            if let view, let waiting = HostWatch.waiting(in: view) {
                await MainActor.run {
                    if self.watch.bringUp(for: waiting) { self.owner.show("/host-window/request") }
                    self.owner.dispatch(["type": "request", "requestId": waiting])
                }
            }
            try? await Task.sleep(nanoseconds: 2_000_000_000)
        }
    }

    // The menus

    /// The menu bar's: the application's own (Hide, Quit) and Edit, without which a window's text
    /// fields take no editing shortcut (⌘X ⌘C ⌘V ⌘A ⌘Z): AppKit sends a key equivalent only through
    /// a menu item, whose action goes to the focused field (WebKit's among them) by the responder
    /// chain (KD-69).
    private func makeMainMenu() {
        let main = NSMenu()
        let application = NSMenu()
        application.addItem(withTitle: "Hide AlphaAvatar", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        application.addItem(.separator())
        application.addItem(withTitle: "Quit AlphaAvatar", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        main.addItem(withTitle: "AlphaAvatar", action: nil, keyEquivalent: "").submenu = application

        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        main.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
        NSApplication.shared.mainMenu = main
    }

    /// The status item's (a further way in; the App window is the application's own).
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
        Discovery.endAll()
        Task {
            try? await api()?.windowShown(false)
            await supervisor.quit() // Its own service only
            await MainActor.run { NSApp.reply(toApplicationShouldTerminate: true) }
        }
        return .terminateLater
    }
}
#endif
