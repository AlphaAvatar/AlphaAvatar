import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes, randomUUID } from "expo-crypto";

import { desktopBridge } from "../desktop/app-window";

/** A new random identifier (a UUID, version 4), from the platform's secure random source. Made
 * from random bytes where the platform has no `randomUUID` (a page that is not a secure context,
 * as the desktop application's own scheme may be taken). */
export function randomId(): string {
  try {
    return randomUUID();
  } catch {
    const bytes = getRandomBytes(16);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}

/** `bytes` random bytes from the platform's secure random source, as base64url without
 * padding: a pairing request's ID (16), a device credential or a challenge's nonce (32). */
export function randomKey(bytes: number): string {
  let text = "";
  getRandomBytes(bytes).forEach((byte) => (text += String.fromCharCode(byte)));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The SHA-256 of `text` (as UTF-8), in lowercase hex: natively in the desktop application's
 * App window. */
export async function sha256Hex(text: string): Promise<string> {
  const desktop = desktopBridge();
  if (desktop === null) return digestStringAsync(CryptoDigestAlgorithm.SHA256, text);
  const digest = await desktop.sha256(new TextEncoder().encode(text));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
