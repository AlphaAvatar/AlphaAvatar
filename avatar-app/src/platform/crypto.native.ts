/**
 * The platform's cryptography on iOS: SHA-256 from expo-crypto, P-256 verification from the
 * App's native module (CryptoKit). Without the module (Expo Go), none: nothing can be checked,
 * and nothing is sent.
 */
import { CryptoDigestAlgorithm, digest } from "expo-crypto";

import { nativeTransportModule } from "../../modules/alphaavatar-transport";
import type { PlatformCrypto } from "./web-crypto";

export type { PlatformCrypto } from "./web-crypto";

function b64url(bytes: Uint8Array): string {
  let text = "";
  bytes.forEach((byte) => (text += String.fromCharCode(byte)));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function platformCrypto(): PlatformCrypto | null {
  const module = nativeTransportModule();
  if (module === null) return null;
  return {
    async sha256(data) {
      return new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, data as BufferSource));
    },
    verify(spki, signature, data) {
      return module.verifyP256(b64url(spki), b64url(signature), b64url(data));
    },
  };
}
