import type { SecretStore } from "./types";
import { webSecretStore } from "./web-secret-store";

/** This platform's secret store. The Web: IndexedDB and WebCrypto. */
export function createSecretStore(): SecretStore {
  return webSecretStore();
}
