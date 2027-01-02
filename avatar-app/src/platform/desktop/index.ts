/** The desktop application's bridges (macOS: AlphaAvatar), each given only to its own window:
 * the App window's (`app-window`), with its link to this computer's Host (`local-host`), and the
 * owner window's, Devices & access (`host-window`). Anywhere else (a browser, iOS): none. */
export { desktopBridge, type DesktopBridge } from "./app-window";
export { hostWindowBridge } from "./host-window";
export type { HeldDecision, HostInfo, HostService, HostWindowBridge, HostWindowOutcome, LocalChange, OtherHost, OwnerChange, OwnerSession, ShownRequest, Unverified, Verification } from "./host-window";
export { platformLocalHost, type LocalHostLink, type LocalService } from "./local-host";
export { windowFrame, type WindowFrame } from "./window-frame";
