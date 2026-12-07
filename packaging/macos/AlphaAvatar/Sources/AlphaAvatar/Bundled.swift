#if canImport(AppKit)
import AppKit
import HostCore

/// Where the bundle holds what the application runs: `Contents/Resources/runtime` (the Python,
/// with the Host, and `share/alphaavatar`: the manifest and the App's Web export).
enum Bundled {
    static var runtime: URL { Bundle.main.resourceURL!.appendingPathComponent("runtime") }
    static var python: URL { runtime.appendingPathComponent("python/bin/python3") }
    static var pages: URL { runtime.appendingPathComponent("share/alphaavatar/app") }

    /// The application's own state (not the Host's home, which stays where the Host keeps it):
    /// the App window's records and the decision the Host window holds.
    static var support: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("AlphaAvatar", isDirectory: true)
    }

    static func selfCheck() -> Bool {
        let manager = FileManager.default
        let found = [python.path, pages.appendingPathComponent("index.html").path, runtime.appendingPathComponent("share/alphaavatar/manifest.json").path]
            .allSatisfy { manager.fileExists(atPath: $0) }
        let files = PageFiles(root: pages)
        let mapped = files.file(for: "/welcome") != nil && files.file(for: "/host-window/request") != nil && files.file(for: "/../../etc/passwd") == nil
        print(found && mapped ? "AlphaAvatar: bundle complete" : "AlphaAvatar: bundle incomplete")
        return found && mapped
    }
}
#endif
