/**
 * The platform's cryptography for Host identities, in a browser: WebCrypto (`web-crypto.ts`);
 * on iOS, `crypto.native.ts`. A browser page that is not a secure context (plain HTTP to another
 * machine) has none: it cannot check a Host's identity, and so sends nothing.
 */
import { webCrypto, type PlatformCrypto } from "./web-crypto";

export type { PlatformCrypto } from "./web-crypto";

/** The platform's, or null where it has none (a page that is not a secure context). */
export function platformCrypto(): PlatformCrypto | null {
  const subtle = globalThis.crypto?.subtle;
  return subtle === undefined ? null : webCrypto(subtle);
}
