// AlphaAvatar, the macOS desktop application: the App in its own window, this computer's Host
// connected without pairing (the application runs its management service, or uses the one
// running already), and Devices & access, where the system verifies whoever is at this computer
// before any other device is allowed. Elsewhere this target only says it is macOS's.
#if canImport(AppKit)
import AppKit

@main
enum Application {
    /// On the main actor, as AppKit is.
    @MainActor
    static func main() {
        if CommandLine.arguments.contains("--self-check") {
            // The bundle as built: its runtime and pages where the application reads them (CI).
            exit(Bundled.selfCheck() ? 0 : 1)
        }
        let application = NSApplication.shared
        let delegate = AppDelegate() // Held here for as long as the application runs
        application.delegate = delegate
        application.setActivationPolicy(.regular)
        application.run()
    }
}
#else
@main
enum Application {
    static func main() {
        print("AlphaAvatar's desktop application runs on macOS")
    }
}
#endif
