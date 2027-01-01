import Foundation

/// The App's Web export as the application serves it under its own scheme: a file within the
/// export, else (a route, no extension) its index.html; never anything outside it.
public struct PageFiles {
    public let root: URL

    public init(root: URL) {
        self.root = root
    }

    public func file(for path: String) -> URL? {
        let base = root.standardizedFileURL.resolvingSymlinksInPath()
        let decoded = path.removingPercentEncoding ?? path
        let candidate = base.appendingPathComponent(String(decoded.drop(while: { $0 == "/" }))).standardizedFileURL.resolvingSymlinksInPath()
        guard candidate.path == base.path || candidate.path.hasPrefix(base.path + "/") else { return nil }
        var directory: ObjCBool = false
        if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &directory), !directory.boolValue {
            return candidate
        }
        // A route of the single-page export: its document.
        return candidate.pathExtension.isEmpty ? base.appendingPathComponent("index.html") : nil
    }

    /// Where a link the pages open in a new window may go (the sign-in's approval page,
    /// Installation help): the system's browser, for an HTTPS address with a host and no user
    /// information; nil for anything else (another scheme, a file, the application's own), which
    /// goes nowhere.
    public static func external(_ url: URL?) -> URL? {
        guard let url, url.scheme?.lowercased() == "https", let host = url.host, !host.isEmpty, url.user == nil, url.password == nil
        else { return nil }
        return url
    }

    public static func type(of file: URL) -> String {
        switch file.pathExtension.lowercased() {
        case "html": return "text/html"
        case "js": return "text/javascript"
        case "css": return "text/css"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "ico": return "image/x-icon"
        case "ttf": return "font/ttf"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
