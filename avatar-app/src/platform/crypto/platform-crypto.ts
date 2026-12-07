/**
 * The platform's cryptography for Host identities, in a browser: WebCrypto (`web-crypto.ts`);
 * on iOS, `crypto.native.ts`. A browser page that is not a secure context (plain HTTP to another
 * machine) has none: it cannot check a Host's identity, and so sends nothing.
 */
import { desktopBridge } from "../desktop/app-window";
import { webCrypto, type PlatformCrypto } from "./web-crypto";


function b64url(bytes: Uint8Array): string {
  let text = "";
  bytes.forEach((byte) => (text += String.fromCharCode(byte)));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The platform's, or null where it has none (a page that is not a secure context). In the
 * desktop application's App window, its native one (CryptoKit), as on iOS. */
export function platformCrypto(): PlatformCrypto | null {
  const desktop = desktopBridge();
  if (desktop !== null) {
    return {
      sha256: (data) => desktop.sha256(data),
      verify: (spki, signature, data) => desktop.transport.verifyP256(b64url(spki), b64url(signature), b64url(data)),
    };
  }
  const subtle = globalThis.crypto?.subtle;
  return subtle === undefined ? null : webCrypto(subtle);
}
