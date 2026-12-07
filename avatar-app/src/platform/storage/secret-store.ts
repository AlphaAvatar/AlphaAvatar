import { desktopBridge } from "../desktop/app-window";
import { keychainSecretStore } from "./keychain-secret-store";
import type { SecretStore } from "./types";
import { webSecretStore } from "./web-secret-store";

/** This platform's secret store. The Web: IndexedDB and WebCrypto. The desktop application's App
 * window: the Keychain, through its bridge, kept as the iOS App keeps it. */
export function createSecretStore(): SecretStore {
  const desktop = desktopBridge();
  return desktop !== null ? keychainSecretStore(desktop.secrets) : webSecretStore();
}
