import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes, randomUUID } from "expo-crypto";

/** A new random identifier (a UUID), from the platform's secure random source. */
export function randomId(): string {
  return randomUUID();
}

/** `bytes` random bytes from the platform's secure random source, as base64url without
 * padding: a pairing request's ID (16), a device credential or a challenge's nonce (32). */
export function randomKey(bytes: number): string {
  let text = "";
  getRandomBytes(bytes).forEach((byte) => (text += String.fromCharCode(byte)));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The SHA-256 of `text` (as UTF-8), in lowercase hex. */
export function sha256Hex(text: string): Promise<string> {
  return digestStringAsync(CryptoDigestAlgorithm.SHA256, text);
}
