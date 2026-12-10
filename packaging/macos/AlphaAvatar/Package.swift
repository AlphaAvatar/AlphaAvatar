// swift-tools-version: 5.9
// The macOS desktop application (AlphaAvatar). HostCore holds what is decided and checked (the
// Host's local socket and the link the App window gets to it, the binding of an approval to the
// request shown, the decision held across windows and restarts, the management service's
// ownership, both bridges' operations, the App window's records), Foundation only, built and
// tested on any platform. AlphaAvatar is the application around it (AppKit, WebKit,
// LocalAuthentication, Security, Network, CryptoKit); its native transport is the Swift it shares
// with the iOS App (Sources/AlphaAvatar/Shared, a link to avatar-app/modules/alphaavatar-transport/
// apple: one copy for both). Elsewhere it builds as a stub, without Shared/.
import PackageDescription

#if os(macOS)
let elsewhere: [String] = []
#else
let elsewhere = ["Shared"]
#endif

let package = Package(
    name: "AlphaAvatar",
    platforms: [.macOS(.v13)],
    products: [.executable(name: "AlphaAvatar", targets: ["AlphaAvatar"])],
    targets: [
        .target(name: "HostCore"),
        .executableTarget(name: "AlphaAvatar", dependencies: ["HostCore"], exclude: elsewhere),
        .testTarget(name: "HostCoreTests", dependencies: ["HostCore"]),
    ]
)
