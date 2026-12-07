/** The platform's cryptography: checking a Host identity's signatures (`platform-crypto`:
 * WebCrypto in a browser, the native side on iOS and in the desktop application), and secure
 * randomness and SHA-256 (`random`). */
export { platformCrypto } from "./platform-crypto";
export { randomId, randomKey, sha256Hex } from "./random";
export { webCrypto, type PlatformCrypto } from "./web-crypto";
