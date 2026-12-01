// The App's Expo configuration. Its version is package.json's, which
// scripts/maintenance/version.py writes from the repository's VERSION and checks.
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
    // A development identifier until the signing decision is made (plan §17).
    bundleIdentifier: process.env.ALPHAAVATAR_IOS_BUNDLE_ID ?? "io.alphaavatar.app.dev",
    supportsTablet: true,
    infoPlist: {
      // Asked when the App first reaches a Host on the local network (plan §13.11).
      NSLocalNetworkUsageDescription:
        "AlphaAvatar connects to the AlphaAvatar Host on your computer over your network.",
      // A Host on the local network serves its own certificate, trusted by the key the user
      // confirmed (modules/alphaavatar-transport); elsewhere a certificate the system trusts.
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    },
  },
  web: {
    bundler: "metro",
    output: "single",
  },
  plugins: ["expo-router"],
});
