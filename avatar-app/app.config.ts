// The App's Expo configuration. Its version is package.json's, which
// scripts/maintenance/version.py writes from the repository's VERSION and checks. A build's own
// identity and iOS build number are set where it is built, apart from the release version: for
// diagnosis only, never compared with a Host's.
import type { ConfigContext, ExpoConfig } from "expo/config";

import packageJson from "./package.json";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "AlphaAvatar",
  slug: "alphaavatar",
  version: packageJson.version,
  scheme: "alphaavatar",
  platforms: ["ios", "web"],
  userInterfaceStyle: "automatic",
  ios: {
    // The App icon (Brand System's): one opaque 1024-point square, its rounded outline the
    // system's; the iOS App workflow checks the icon set prebuild makes of it.
    icon: "./assets/app-icon/AppIcon-1024.png",
    // A development identifier until the signing decision is made (plan §17).
    bundleIdentifier: process.env.ALPHAAVATAR_IOS_BUNDLE_ID ?? "io.alphaavatar.app.dev",
    // CFBundleVersion: rising with each build made (a CI run number); Expo's default otherwise.
    buildNumber: process.env.ALPHAAVATAR_IOS_BUILD_NUMBER,
    supportsTablet: true,
    infoPlist: {
      // Asked when the App first reaches a Host on the local network (plan §13.11).
      NSLocalNetworkUsageDescription:
        "AlphaAvatar connects to the AlphaAvatar Host on your computer over your network.",
      // A Host reached directly serves its own certificate, trusted by the key the user
      // confirmed, over a connection ATS does not govern (modules/alphaavatar-transport,
      // apple/DirectRoute.swift); local networking is for plain HTTP to a Host on the local
      // network. Through a relay (KD-63) the Host is named `<host_id>.relay.invalid` inside the
      // relay's tunnel: a qualified name, where ATS lets no delegate loosen trust, so its pin could
      // never accept the Host's own certificate without this exception (Apple's
      // NSExceptionAllowsInsecureHTTPLoads: "...or to be able to loosen the server trust
      // evaluation requirements for HTTPS connections to the domain"). Only that domain, one
      // label deep; TLS 1.2 and forward secrecy kept (their defaults); the relay's own
      // certificate still the system's to trust; plain HTTP to it refused by the transport
      // before anything is sent (apple/PinningTransport.swift). The macOS Info.plist has the
      // same (packaging/macos/Info.plist); the iOS App workflow checks the built one.
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
        NSExceptionDomains: { "relay.invalid": { NSIncludesSubdomains: true, NSExceptionAllowsInsecureHTTPLoads: true } },
      },
      // The Hosts announced on the local network, browsed by DNS-SD (KD-63): only this service
      // type may be browsed (modules/alphaavatar-transport/apple/Discovery.swift).
      NSBonjourServices: ["_alphaavatar._tcp"],
      // Diagnostics, in a build made with ALPHAAVATAR_DIAGNOSTICS=1 only (the iOS App workflow):
      // route attempts and native exchanges noted in the system log (modules/alphaavatar-transport).
      ...(process.env.ALPHAAVATAR_DIAGNOSTICS === "1" ? { AlphaAvatarDiagnostics: true } : {}),
    },
  },
  web: {
    bundler: "metro",
    output: "single",
  },
  plugins: [
    "expo-router",
    // Scanning the computer's code only: no microphone, no recording.
    [
      "expo-camera",
      {
        cameraPermission: "AlphaAvatar uses the camera only to scan the connection code your computer shows.",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
  ],
  extra: {
    // Which build this is (a git description and CI run), for diagnosis; null when not set.
    buildId: process.env.ALPHAAVATAR_BUILD_ID ?? null,
  },
});
