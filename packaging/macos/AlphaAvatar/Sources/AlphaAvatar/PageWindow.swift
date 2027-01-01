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
    }

    static let app = Kind(scheme: "alphaavatar-app", handler: "alphaavatarApp", event: "alphaavatar-app", title: "AlphaAvatar", size: NSSize(width: 1280, height: 860))
    static let owner = Kind(scheme: "alphaavatar-host", handler: "alphaavatarHost", event: "alphaavatar-host", title: "AlphaAvatar · Devices & access", size: NSSize(width: 1180, height: 820))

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
        configuration.websiteDataStore = .nonPersistent() // No browser storage: the App's is the application's
        let view = WKWebView(frame: NSRect(origin: .zero, size: kind.size), configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        let window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = kind.title
        window.contentView = view
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.center()
        self.window = window
        self.webView = view
        return view
    }

    // Closing

    func windowWillClose(_ notification: Notification) { shown(false) }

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
