/**
 * The App's two storage boundaries. Ordinary records (a Host's name, address, confirmed
 * identity, trust) and secrets (a device's credential, with its pairing request) never share one: a
 * secret is written only through a `SecretStore`, never in plain text to anything else.
 *
 * Each platform supplies both; nothing above this layer calls a platform's storage API.
 */

/** Where a secret is kept on a platform that tells them apart (the Web): for this browser
 * session only, the default, or remembered in this browser because the user chose it. A
 * platform with one place for secrets (the iOS Keychain) keeps every secret remembered. */
export type SecretPersistence = "session" | "remembered";

/** Why storage failed. `unavailable`: this platform or context has no secure store (a Web page
 * without IndexedDB or WebCrypto, for instance); nothing falls back to a weaker one. */
export type StorageFailure = "unavailable" | "read_failed" | "write_failed" | "corrupt";

/**
 * What a failed operation left behind: `unchanged`, nothing it was asked to change; `partial`,
 * some of it (the message says what); `unknown`, the platform cannot say, and the caller reads
 * back what is there before it relies on it.
 */
export type StorageOutcome = "unchanged" | "partial" | "unknown";

export class StorageError extends Error {
  override readonly name = "StorageError";

  /** `message` names the store and the operation, never a value. */
  constructor(
    readonly failure: StorageFailure,
    message: string,
    readonly outcome: StorageOutcome = "unchanged",
  ) {
    super(message);
  }
}

/** Ordinary, non-secret data, as text under a key. */
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Secrets under names of the letters, digits, `.`, `-` and `_`. Every operation resolves only
 * once the platform has done it; a failure rejects with a `StorageError` and never reports
 * success.
 */
export interface SecretStore {
  /** The persistence `set` keeps secrets with when asked for `persistence`. */
  readonly persistences: readonly SecretPersistence[];
  get(name: string): Promise<string | null>;
  /** How the secret is kept, or null when there is none. */
  persistenceOf(name: string): Promise<SecretPersistence | null>;
  set(name: string, value: string, persistence: SecretPersistence): Promise<void>;
  delete(name: string): Promise<void>;
  /** Every secret name this store holds, so that secrets nobody refers to can be removed. */
  names(): Promise<string[]>;
  /** Release what the store holds open (the Web's database connection), as the App's runtime
   * ends; it is not used afterwards (the Web's then fails `unavailable`). What is stored stays. */
  close(): Promise<void>;
}

const NAME = /^[A-Za-z0-9._-]{1,200}$/;

/** A secret's name, checked: names reach platform APIs and storage keys. */
export function secretName(name: string): string {
  if (!NAME.test(name)) {
    throw new RangeError("A secret's name is 1 to 200 letters, digits, '.', '-' or '_'");
  }
  return name;
}
