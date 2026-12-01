/**
 * A Host's identity, as this App checks it (avatar-host management/security/identity.py): a
 * P-256 key, its public key the SPKI DER in base64url (`identity_key`), its `host_id` the
 * base32 of that key's SHA-256's first 20 bytes, its fingerprint the hash's first 64 bits.
 * What it signs (its document, a challenge) is checked over the exact bytes of the text it
 * signed (ECDSA P-256 / SHA-256, P1363 r || s): the text is never made again here.
 *
 * The cryptography is the platform's (`IdentityCrypto`: WebCrypto, CryptoKit): nothing here
 * holds a key or a secret.
 */
import {
  challengeSchema,
  hostDocumentSchema,
  type Challenge,
  type HostDocument,
  type SignedChallenge,
  type SignedDocument,
} from "./generated";

/** What the platform verifies with. */
export interface IdentityCrypto {
  sha256(data: Uint8Array): Promise<Uint8Array>;
  /** Whether `signature` (P1363, 64 bytes) is `spki`'s (DER) over `data`. */
  verify(spki: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
}

/**
 * Why what a Host signed is refused:
 * - `malformed`: not base64url, not JSON, not the form signed;
 * - `signature`: not the identity's signature over these bytes;
 * - `identity`: signed by the key, but naming another identity than the one expected;
 * - `expired`, `not_yet_valid`: a document outside its validity (this device's clock allowing);
 * - `replayed`: a document older than one already seen from this Host;
 * - `nonce`: a challenge not of the nonce sent;
 * - `binding`: a challenge not bound to this connection's TLS key, or its origin.
 */
export type SignedProblem =
  | "malformed"
  | "signature"
  | "identity"
  | "expired"
  | "not_yet_valid"
  | "replayed"
  | "nonce"
  | "binding";

export class SignedError extends Error {
  override readonly name = "SignedError";

  constructor(
    readonly problem: SignedProblem,
    message: string,
  ) {
    super(message);
  }
}

const B64URL = /^[A-Za-z0-9_-]+$/;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
/** How far this device's clock may be from the Host's. */
export const CLOCK_SKEW_MS = 5 * 60_000;

/** Base64url without padding, as bytes; null for anything else, or a non-canonical form. */
export function fromBase64url(text: string): Uint8Array | null {
  if (!B64URL.test(text) || text.length % 4 === 1) return null;
  let raw: string;
  try {
    raw = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
  return toBase64url(bytes) === text ? bytes : null;
}

export function toBase64url(bytes: Uint8Array): string {
  let text = "";
  bytes.forEach((byte) => (text += String.fromCharCode(byte)));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/** The host_id an identity key names; null for no key. */
export async function hostIdOf(identityKey: string, crypto: IdentityCrypto): Promise<string | null> {
  const key = fromBase64url(identityKey);
  return key === null ? null : base32((await crypto.sha256(key)).slice(0, 20));
}

/** An identity's fingerprint, to compare by eye with what the Host shows. */
export async function fingerprintOf(identityKey: string, crypto: IdentityCrypto): Promise<string | null> {
  const key = fromBase64url(identityKey);
  if (key === null) return null;
  const hex = Array.from((await crypto.sha256(key)).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return (hex.toUpperCase().match(/.{4}/g) ?? []).join("-");
}

async function signed(text: string, signature: string, identityKey: string, crypto: IdentityCrypto): Promise<unknown> {
  const key = fromBase64url(identityKey);
  const raw = fromBase64url(signature);
  if (key === null) throw new SignedError("malformed", "The identity key is not one");
  if (raw === null || raw.length !== 64) throw new SignedError("signature", "The signature is not one");
  if (!(await crypto.verify(key, raw, utf8(text)))) {
    throw new SignedError("signature", "It is not signed by the Host's identity");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new SignedError("malformed", "What was signed is not JSON");
  }
}

export interface DocumentCheck {
  /** The identity it must be: one recorded, or an invitation's. */
  readonly identityKey: string;
  /** The highest sequence seen of this Host: a lower one is an old document replayed. */
  readonly sequence: number;
  readonly now: number;
}

/** A Host's document, verified: signed by `identityKey`, naming it, valid now, and no older
 * than one seen. */
export async function readDocument(answer: SignedDocument, check: DocumentCheck, crypto: IdentityCrypto): Promise<HostDocument> {
  const parsed = hostDocumentSchema.safeParse(await signed(answer.document, answer.signature, check.identityKey, crypto));
  if (!parsed.success) throw new SignedError("malformed", "The document is not one this App reads");
  const document = parsed.data;
  if (document.identity_key !== check.identityKey || document.host_id !== (await hostIdOf(check.identityKey, crypto))) {
    throw new SignedError("identity", "The document names another identity");
  }

  const issued = Date.parse(document.issued_at);
  const expires = Date.parse(document.expires_at);
  if (Number.isNaN(issued) || Number.isNaN(expires)) throw new SignedError("malformed", "The document's times are not times");
  if (check.now > expires + CLOCK_SKEW_MS) throw new SignedError("expired", "The Host's document has expired");
  if (check.now < issued - CLOCK_SKEW_MS) throw new SignedError("not_yet_valid", "The Host's document is not valid yet: check this device's clock");
  if (document.sequence < check.sequence) {
    throw new SignedError("replayed", "The Host's document is older than one already seen");
  }
  return document;
}

/** What a challenge must be bound to: the TLS key this connection presented (a pinned native
 * connection, which sees it), or else the origin reached. */
export type ChallengeBinding = { readonly tlsSpki: string } | { readonly origin: string };

export interface ChallengeCheck {
  readonly identityKey: string;
  readonly hostId: string;
  readonly nonce: string;
  readonly binding: ChallengeBinding;
}

/** A challenge's answer, verified: signed by the identity, of this nonce, bound to this
 * connection. */
export async function readChallenge(answer: SignedChallenge, check: ChallengeCheck, crypto: IdentityCrypto): Promise<Challenge> {
  const parsed = challengeSchema.safeParse(await signed(answer.challenge, answer.signature, check.identityKey, crypto));
  if (!parsed.success) throw new SignedError("malformed", "The challenge is not one this App reads");
  const challenge = parsed.data;
  if (challenge.host_id !== check.hostId) throw new SignedError("identity", "The challenge names another Host");
  if (challenge.nonce !== check.nonce) throw new SignedError("nonce", "The challenge is not of the nonce sent");
  const bound =
    "tlsSpki" in check.binding
      ? challenge.tls_spki === check.binding.tlsSpki
      : challenge.origin !== null && challenge.origin === check.binding.origin.toLowerCase();
  if (!bound) throw new SignedError("binding", "The challenge is not bound to this connection");
  return challenge;
}
