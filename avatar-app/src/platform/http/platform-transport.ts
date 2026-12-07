import { desktopBridge } from "../desktop/app-window";
import { randomId } from "../crypto/random";
import { fetchTransport } from "./fetch";
import { nativeTransport } from "./native-transport";
import type { OwnedTransport } from "./types";

/**
 * The Web's Host transport: the browser's fetch, which never follows a redirect. In the desktop
 * application's App window, the application's native transport instead (the iOS module's contract
 * and Swift code, over its bridge): a page there reaches no Host by fetch.
 */
export function platformTransport(): OwnedTransport | null {
  const desktop = desktopBridge();
  if (desktop !== null) return nativeTransport(desktop.transport, randomId(), randomId());
  return fetchTransport();
}
