/**
 * This computer's Host, as the desktop application reaches it (macOS: AlphaAvatar), for the App's
 * own window there: the application runs the Host's management service (or uses the one already
 * running for this user) and links the App to it through the Host's local socket, the channel of
 * the Host's own user, which it holds and never lends whole. Only the reads a managing App makes
 * pass (the native side refuses any other request), and no credential goes, none being needed:
 * so this computer's Host is connected without an address, a port, pairing or a prompt. Nothing
 * that decides access passes: approving a device, opening the first authorization, revoking
 * one are the application's Devices & access, where the system verifies whoever is at this
 * computer. Anywhere else (a browser, iOS) there is none.
 */
import { desktopBridge } from "./app-window";
import type { HttpTransport } from "../http";

/** The management service on this computer, as the desktop application sees it. `owned`: the
 * application started it (quitting the application stops it); else it was running already (a
 * terminal, a service unit) and is left so. `other_version`: a Host of another release runs for
 * this user's home: not connected to. */
export interface LocalService {
  readonly state: "running" | "starting" | "stopping" | "stopped" | "failed" | "other_version";
  readonly owned: boolean;
  /** Why it stopped or could not start, as the Host said it. */
  readonly problem: string | null;
}

export interface LocalHostLink {
  /** This computer's name, as the operating system gives it. */
  readonly computerName: string;
  /** The management service, as it is now. */
  service(): Promise<LocalService>;
  /** Start it, where it is stopped or failed (the Avatar is another matter). */
  start(): Promise<LocalService>;
  /** Requests to this computer's Host over the link, whatever their URL's origin: only the
   * reads a managing App makes pass; no credential goes, none is needed. */
  readonly transport: HttpTransport;
  /** Open Devices & access, the application's own window. */
  devicesAndAccess(): Promise<void>;
  /** Told when the service changed (started, stopped, another instance found): read again. */
  subscribe(listener: () => void): () => void;
}

/** The desktop application's link, in the App's own window there; null anywhere else. */
export function platformLocalHost(): LocalHostLink | null {
  return desktopBridge()?.localHost ?? null;
}
