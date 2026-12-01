import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes, randomUUID } from "expo-crypto";

/** A new random identifier (a UUID), from the platform's secure random source. */
export function randomId(): string {
  return randomUUID();
}

/** `bytes` random bytes from the platform's secure random source, as base64url without
 * padding: a pairing device key, say. */
export function randomKey(bytes = 32): string {
  let text = "";
  getRandomBytes(bytes).forEach((byte) => (text += String.fromCharCode(byte)));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The SHA-256 of `text` (as UTF-8), in lowercase hex. */
export function sha256Hex(text: string): Promise<string> {
  return digestStringAsync(CryptoDigestAlgorithm.SHA256, text);
}
