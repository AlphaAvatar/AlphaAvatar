import { keychainSecretStore } from "./keychain-secret-store";
import type { SecretStore } from "./types";

/** This platform's secret store. iOS: the Keychain. */
export function createSecretStore(): SecretStore {
  return keychainSecretStore();
}
