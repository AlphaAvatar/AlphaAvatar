#if canImport(AppKit)
import AppKit
import HostCore
import WebKit

/// One of the application's two windows, each a WKWebView of the App's own pages from this
/// bundle, under a scheme of its own, going nowhere else (a link they open in a new window goes
/// to the system's browser, HTTPS only: `PageFiles.external`), keeping no browser storage, with
/// one message handler of its own that answers its main frame only:
///
/// - `app`: the App (`alphaavatar-app://`, handler `alphaavatarApp`): the App window's bridge
///   (`AppBridgeRouter`): storage, the native transport, this computer's Host's link.
/// - `owner`: Devices & access and a local request's review (`alphaavatar-host://`, handler
///   `alphaavatarHost`): the Host window's bridge (`BridgeRouter`), where the system verifies
///   whoever is at this computer.
///
/// Neither window's pages can reach the other's handler: each is registered on its own window
/// only, and checks the message came from its own scheme. Closing a window is only closing it.
///
/// Each window is drawn as the design's (Settings, windows and approval, §1): the system keeps its
/// edge, corners, shadow, title (in the Window menu and to assistive technologies, not drawn again)
/// and its buttons; the App's canvas runs under the title bar, whose height the pages are told
/// (`alphaavatarFrame`, then `{type: "frame", top}` as it changes: 0 in full screen, where the system
/// hides it), so that they keep their content below it. The band above their content stays empty
/// and the system's: dragging, a double click as the system is set, resizing, full screen. Its
/// content never gets smaller than the design's least (`minimum`, in points), a saved size
/// smaller than that (restored by the system) grown to it.
///
/// Its delegate methods are written as the SDK declares them (Xcode 16: `@MainActor @Sendable`
/// handlers): `decidePolicyFor` is optional, so a signature that only nearly matched would be
/// left uncalled, and navigation not restricted.
@MainActor
final class PageWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, WKURLSchemeHandler {
    struct Kind {
        let scheme: String
        let handler: String
        let event: String
        let title: String
        let size: NSSize
        /// Its content's least size: the main window's 640 by 440, the approval window's 416 by 360.
        let minimum: NSSize
    }

    static let app = Kind(scheme: "alphaavatar-app", handler: "alphaavatarApp", event: "alphaavatar-app", title: "AlphaAvatar", size: NSSize(width: 1280, height: 860), minimum: NSSize(width: 640, height: 440))
    static let owner = Kind(scheme: "alphaavatar-host", handler: "alphaavatarHost", event: "alphaavatar-host", title: "AlphaAvatar · Devices & access", size: NSSize(width: 1180, height: 820), minimum: NSSize(width: 416, height: 360))

    /// The App's canvas (#02040B), under the title bar too.
    private static let canvas = NSColor(srgbRed: 2 / 255, green: 4 / 255, blue: 11 / 255, alpha: 1)

    private let kind: Kind
    private let pages: PageFiles
    private let handle: (Any) async throws -> Any
    /// Told when the window is shown or closed.
    private let shown: (Bool) -> Void
    /// Run before the pages' own scripts (the App window: this computer's name).
    private let prelude: String?
    private var window: NSWindow?
    private var webView: WKWebView?

    init(kind: Kind, pages: PageFiles, prelude: String? = nil, handle: @escaping (Any) async throws -> Any, shown: @escaping (Bool) -> Void = { _ in }) {
        self.kind = kind
        self.pages = pages
        self.prelude = prelude
        self.handle = handle
        self.shown = shown
    }

    var isVisible: Bool { window?.isVisible == true }

    /// Show the window at a page of it (`/`, `/host-window/request`, ...): loaded only when it is
    /// not that page already, so a page the user is on is not reloaded; that page is told it is
    /// shown again (`{type: "shown"}`), and reads again what it shows (another Host may answer
    /// this computer since it was hidden).
    func show(_ path: String) {
        let view = webView ?? makeWindow()
        if view.url == nil || view.url?.path != path {
            view.load(URLRequest(url: URL(string: "\(kind.scheme)://app\(path)")!))
        } else {
            dispatch(["type": "shown"])
        }
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        shown(true)
    }

    /// Show the window where it is (loading its first page if it has none).
    func front(_ first: String) {
        if webView?.url == nil { show(first) } else {
            window?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            shown(true)
        }
    }

    func close() { window?.performClose(nil) }

    /// An event for the pages (`{type, ...}`), on their window.
    func dispatch(_ detail: JSONObject) {
        guard let webView, let data = try? JSONSerialization.data(withJSONObject: detail), let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('\(kind.event)', { detail: \(json) }))")
    }

    private func makeWindow() -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(self, forURLScheme: kind.scheme)
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: kind.handler)
        if let prelude {
            configuration.userContentController.addUserScript(WKUserScript(source: prelude, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        // The title bar's height as the window first has it (28 points), before the page's scripts run.
        configuration.userContentController.addUserScript(WKUserScript(source: "globalThis.alphaavatarFrame = { top: 28 };", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        configuration.websiteDataStore = .nonPersistent() // No browser storage: the App's is the application's
        let view = WKWebView(frame: NSRect(origin: .zero, size: kind.size), configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.setValue(false, forKey: "drawsBackground") // The window's canvas shows while a page loads
        let window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = kind.title
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = Self.canvas
        window.contentMinSize = kind.minimum
        window.contentView = view
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.center()
        // Its size and place as the person left them; never below its least (a smaller one saved
        // earlier, or by an older build, grown to it).
        window.setFrameAutosaveName(kind.scheme)
        let content = window.contentRect(forFrameRect: window.frame).size
        if content.width < kind.minimum.width || content.height < kind.minimum.height {
            window.setContentSize(NSSize(width: max(content.width, kind.minimum.width), height: max(content.height, kind.minimum.height)))
        }
        self.window = window
        self.webView = view
        return view
    }

    /// The title bar's height over the content, in points (0 in full screen, where it is hidden).
    private func titlebarHeight() -> Double {
        guard let window, !window.styleMask.contains(.fullScreen) else { return 0 }
        return Double(max(0, window.frame.height - window.contentLayoutRect.height))
    }

    /// The pages told the title bar's height as it is now.
    private func frameChanged() {
        let top = titlebarHeight()
        webView?.evaluateJavaScript("globalThis.alphaavatarFrame = { top: \(top) };")
        dispatch(["type": "frame", "top": top])
    }

    // Closing

    func windowWillClose(_ notification: Notification) { shown(false) }

    // Its frame: the title bar's height told to the pages as it changes

    func windowDidResize(_ notification: Notification) { frameChanged() }
    func windowDidEnterFullScreen(_ notification: Notification) { frameChanged() }
    func windowDidExitFullScreen(_ notification: Notification) { frameChanged() }

    /// A page loaded: told the title bar's height as the window has it now.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { frameChanged() }

    // Navigation: this window's scheme only

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.scheme == kind.scheme ? .allow : .cancel)
    }

    /// A link a page opens in a new window (`window.open`, as the App opens a link, at a press):
    /// the system's browser, HTTPS only; never a window of this application (KD-70).
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = PageFiles.external(action.request.url) { _ = NSWorkspace.shared.open(url) }
        return nil
    }

    // The bridge

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        // Its own pages only: this window, its main frame, its scheme.
        guard message.webView === webView, message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == kind.scheme else {
            replyHandler(nil, "not this window's page")
            return
        }
        let body = message.body
        Task { @MainActor in
            do {
                replyHandler(try await self.handle(body), nil)
            } catch {
                replyHandler(nil, "\(error)")
            }
        }
    }

    // Pages from the bundle

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.host == "app", let file = pages.file(for: url.path), let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let headers = [
            "Content-Type": PageFiles.type(of: file),
            // Every Host is reached through the bridge: a page here fetches nothing.
            "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "Cache-Control": "no-store",
        ]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
#endif
