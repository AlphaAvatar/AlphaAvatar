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
  },
  web: {
    bundler: "metro",
    output: "single",
  },
  plugins: ["expo-router"],
});
