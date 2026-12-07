import { Platform } from "react-native";

import { desktopBridge } from "../desktop/app-window";

/** What this App runs as: a page in a browser, the desktop application's App window (macOS), or
 * the App on a phone or tablet (iOS). Not what it renders with: the desktop window renders the
 * Web build, but keeps its secrets and reaches Hosts as a native App does. */
export type ClientKind = "browser" | "desktop" | "mobile";

export function clientKind(): ClientKind {
  if (desktopBridge() !== null) return "desktop";
  return Platform.OS === "web" ? "browser" : "mobile";
}
