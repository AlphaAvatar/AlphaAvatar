/**
 * WebCrypto as the platform's cryptography for Host identities: SHA-256, and P-256 / SHA-256
 * signature verification (P1363, r || s). The browser's and Node's; iOS has its own
 * (`crypto.native.ts`).
 */

/** What the services verify a Host's signatures with. */
export interface PlatformCrypto {
  sha256(data: Uint8Array): Promise<Uint8Array>;
  verify(spki: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
}

/** WebCrypto's, as `PlatformCrypto`. */
export function webCrypto(subtle: SubtleCrypto): PlatformCrypto {
  return {
    async sha256(data) {
      return new Uint8Array(await subtle.digest("SHA-256", data as BufferSource));
    },
    async verify(spki, signature, data) {
      let key: CryptoKey;
      try {
        key = await subtle.importKey("spki", spki as BufferSource, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      } catch {
        return false;
      }
      return subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature as BufferSource, data as BufferSource);
    },
  };
}
