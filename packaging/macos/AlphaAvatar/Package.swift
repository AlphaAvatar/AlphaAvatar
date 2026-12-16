// swift-tools-version: 5.9
// The macOS desktop application (AlphaAvatar). HostCore holds what is decided and checked (the
// Host's local socket and the link the App window gets to it, the binding of an approval to the
// request shown, the decision held across windows and restarts, the management service's
// ownership, both bridges' operations, the App window's records), Foundation only, built and
// tested on any platform. AlphaAvatar is the application around it (AppKit, WebKit,
// LocalAuthentication, Security, Network, CryptoKit); its native transport is the Swift it shares
// with the iOS App (Sources/AlphaAvatar/Shared, a link to avatar-app/modules/alphaavatar-transport/
// apple: one copy for both). Elsewhere it builds as a stub, without Shared/.
//
// ResponseReading is the transport's HTTP/1.1 answer reader alone (a link to its file in apple/),
// Foundation only: built and unit-tested on any platform (ResponseReadingTests), the same file the
// transport compiles. On macOS only, that transport's connection tests (TransportTests): TransportProbe is the
// transport alone (the same Shared/ link, and the request types of Sources/AlphaAvatar/
// Transport.swift), driven once as the App window's bridge drives it; the tests run it from inside
// an application bundle they assemble, so that App Transport Security applies that bundle's
// Info.plist (the App's own, or the one it had before) to the connection.
import PackageDescription

#if os(macOS)
let elsewhere: [String] = []
let probe: [Product] = [.executable(name: "TransportProbe", targets: ["TransportProbe"])]
let transport: [Target] = [
    .executableTarget(name: "TransportProbe"),
    // Depends on the probe so that it is built before the tests run it (never imported).
    .testTarget(
        name: "TransportTests", dependencies: ["TransportProbe"],
        exclude: ["relay_servers.py", "relay_certificates.sh", "bounded.pl"]),
]
#else
let elsewhere = ["Shared"]
let probe: [Product] = []
let transport: [Target] = []
#endif

let package = Package(
    name: "AlphaAvatar",
    platforms: [.macOS(.v13)],
    products: [.executable(name: "AlphaAvatar", targets: ["AlphaAvatar"])] + probe,
    targets: [
        .target(name: "HostCore"),
        .executableTarget(name: "AlphaAvatar", dependencies: ["HostCore"], exclude: elsewhere),
        .testTarget(name: "HostCoreTests", dependencies: ["HostCore"]),
        .target(name: "ResponseReading"),
        .testTarget(name: "ResponseReadingTests", dependencies: ["ResponseReading"]),
    ] + transport
)
