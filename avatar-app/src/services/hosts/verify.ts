/**
 * Checking that what answers at an address is the Host an identity key names, before anything
 * secret goes to it (log §42.2). Nothing here sends a secret; the callers send one only once
 * `prove` succeeded on the same client, right before.
 *
 * - `verifyIdentity`: the Host's document, signed by that key, valid now, no older than one
 *   seen; over a pinned native connection, listing the TLS key this handshake presented.
 * - `observeIdentity` (native): the same document over an observing connection, to learn the
 *   key a Host serves now (its own self-signed certificate at first contact, or after it
 *   changed its TLS key): what it answers is evidence only if it is signed and lists the key
 *   the connection showed.
 * - `prove`: a fresh nonce the identity signs, bound to this connection: the TLS key it
 *   presented, where the platform sees it (a pinned native connection), else the origin
 *   reached, which the Host signs only as one of its routes. A browser sees no TLS key: there,
 *   what a certificate authority vouches for the origin is the guarantee (§30.4.3).
 */
import type { PlatformCrypto } from "../../platform/crypto";
import type { TlsTrust } from "../../platform/http";
import {
  SignedError,
  hostDocumentSchema,
  readChallenge,
  readDocument,
  type HostDocument,
  type SignedDocument,
  type SignedProblem,
} from "../../protocol";
import type { CallOptions, HostClient, SignedAnswer } from "./host-client";

/**
 * Why what answered is not shown to be the Host:
 * - a `SignedProblem` (see `SignedError`);
 * - `not_listed`: the TLS key the connection presented is not one the Host's document lists;
 * - `unsupported`: this platform cannot check (no cryptography, or no observing connection).
 */
export type IdentityProblem = SignedProblem | "not_listed" | "unsupported";

export class IdentityError extends Error {
  override readonly name = "IdentityError";

  constructor(
    readonly problem: IdentityProblem,
    message: string,
    /** The TLS key the connection presented, when one was seen. */
    readonly spki: string | null = null,
  ) {
    super(message);
  }
}

/** A Host's document, verified, and the connection it came over. */
export interface Verified {
  readonly document: HostDocument;
  readonly tls: TlsTrust | null;
  readonly spki: string | null;
}

export interface Expected {
  /** The identity it must be (recorded, or an invitation's); null at a first contact without
   * one (an address entered by hand): the document's own key, which the user then compares by
   * its fingerprint with what the Host shows. */
  readonly identityKey: string | null;
  /** The highest document sequence seen from this Host (0 for none). */
  readonly sequence: number;
}

/** The identity key a document says it is signed by, unchecked: what it is then checked by. */
function claimed(signed: SignedDocument): string {
  try {
    const parsed = hostDocumentSchema.safeParse(JSON.parse(signed.document));
    if (parsed.success) return parsed.data.identity_key;
  } catch {
    // Not JSON: refused as malformed below.
  }
  throw new SignedError("malformed", "The document is not one this App reads");
}

async function checked(answer: SignedAnswer<SignedDocument>, expected: Expected, crypto: PlatformCrypto, now: number, listed: boolean): Promise<Verified> {
  let document: HostDocument;
  try {
    // Another identity key than the one expected is another Host, whatever its signature.
    const named = claimed(answer.signed);
    if (expected.identityKey !== null && named !== expected.identityKey) {
      throw new SignedError("identity", "Another identity key answers here");
    }
    document = await readDocument(answer.signed, { identityKey: named, sequence: expected.sequence, now }, crypto);
  } catch (error) {
    if (error instanceof SignedError) throw new IdentityError(error.problem, error.message, answer.spki);
    throw error;
  }
  if (listed && (answer.spki === null || !document.tls_spki.includes(answer.spki))) {
    throw new IdentityError("not_listed", "The connection's TLS key is not one the Host's document lists", answer.spki);
  }
  return { document, tls: answer.tls, spki: answer.spki };
}

/** The Host's document, as `client` reaches it. */
export async function verifyIdentity(client: HostClient, expected: Expected, crypto: PlatformCrypto, now: number, options: CallOptions = {}): Promise<Verified> {
  const answer = await client.identity(options);
  return checked(answer, expected, crypto, now, answer.tls === "pinned");
}

/** The Host's document over an observing connection (native): it must list the key seen. */
export async function observeIdentity(client: HostClient, expected: Expected, crypto: PlatformCrypto, now: number, options: CallOptions = {}): Promise<Verified> {
  const answer = await client.observeIdentity(options);
  if (answer === null) throw new IdentityError("unsupported", "This platform cannot see a TLS key");
  return checked(answer, expected, crypto, now, true);
}

/** Prove, right before a secret is sent over `client`, that the identity answers there. */
export async function prove(
  client: HostClient,
  identity: { readonly identityKey: string; readonly hostId: string },
  crypto: PlatformCrypto,
  nonce: string,
  options: CallOptions = {},
): Promise<void> {
  const answer = await client.challenge(nonce, client.origin, options);
  if (answer.tls === "pinned" && answer.spki === null) {
    throw new IdentityError("binding", "The pinned connection showed no key to bind to");
  }
  const binding = answer.tls === "pinned" ? { tlsSpki: answer.spki! } : { origin: client.origin };
  try {
    await readChallenge(answer.signed, { ...identity, nonce, binding }, crypto);
  } catch (error) {
    if (error instanceof SignedError) throw new IdentityError(error.problem, error.message, answer.spki);
    throw error;
  }
}
