/**
 * Checking that what answers at an address is the Host an identity key names, before anything
 * secret goes to it (log §42.2, §43). Nothing here sends a secret; the callers send one only
 * once `prove` succeeded on the same client, right before.
 *
 * Where the transport sees TLS keys (native), a connection is bound to its key: the Host's
 * document must list the key it presented, the client then goes on held to that key (`bound`),
 * and the challenge is signed for that key. Whoever vouches for the certificate (an authority,
 * or none) changes nothing. A browser sees no key: its connection is bound to the origin it
 * reached, which the Host signs only as one of its routes, as far as a certificate the browser
 * trusts goes (§30.4.3).
 *
 * - `verifyIdentity`: the Host's document, signed by that key, valid now, no older than one
 *   seen; on a keyed connection, listing the key it presented.
 * - `observeIdentity` (native): the same over an observing connection, to learn the key a Host
 *   serves now (its own self-signed certificate at first contact, or after it changed its TLS
 *   key): evidence only if signed and listing the key the connection showed.
 * - `bound`: the client every request after a verified document goes over.
 * - `prove`: a fresh nonce the identity signs, bound to that client's connection.
 */
import type { PlatformCrypto } from "../../../../platform/crypto";
import type { TlsTrust } from "../../../../platform/http";
import {
  SignedError,
  hostDocumentSchema,
  readChallenge,
  readDocument,
  type HostDocument,
  type SignedDocument,
  type SignedProblem,
} from "../../../../protocol";
import type { CallOptions, HostClient, SignedAnswer } from "./host-client";

/**
 * Why what answered is not shown to be the Host:
 * - a `SignedProblem` (see `SignedError`); `binding` also for a keyed connection that showed no
 *   key, or a client not held to one;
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

/** Whether `client`'s connections are bound to TLS keys: an `https://` address over a transport
 * that sees them (native). */
export function keyed(client: HostClient): boolean {
  return client.seesKeys && client.baseUrl.startsWith("https://");
}

async function checked(answer: SignedAnswer<SignedDocument>, expected: Expected, crypto: PlatformCrypto, now: number, bind: boolean): Promise<Verified> {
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
  if (bind && answer.spki === null) {
    throw new IdentityError("binding", "The connection showed no TLS key to bind to");
  }
  if (bind && !document.tls_spki.includes(answer.spki!)) {
    throw new IdentityError("not_listed", "The connection's TLS key is not one the Host's document lists", answer.spki);
  }
  return { document, tls: answer.tls, spki: answer.spki };
}

/** The Host's document, as `client` reaches it. */
export async function verifyIdentity(client: HostClient, expected: Expected, crypto: PlatformCrypto, now: number, options: CallOptions = {}): Promise<Verified> {
  const answer = await client.identity(options);
  return checked(answer, expected, crypto, now, keyed(client));
}

/** A document the Host's identity `expected` signed (never none: a first contact has no such
 * copy), read where no connection to the Host was (its relay service's copy, log §117): signed
 * by that key, valid now, no older than one seen; bound to no connection, so it proves where
 * the Host says it is, never that this is it answering. */
export async function verifyDocument(answer: SignedAnswer<SignedDocument>, expected: Expected & { readonly identityKey: string }, crypto: PlatformCrypto, now: number): Promise<Verified> {
  return checked(answer, expected, crypto, now, false);
}

/** The Host's document over an observing connection (native): it must list the key seen. */
export async function observeIdentity(client: HostClient, expected: Expected, crypto: PlatformCrypto, now: number, options: CallOptions = {}): Promise<Verified> {
  const answer = await client.observeIdentity(options);
  if (answer === null) throw new IdentityError("unsupported", "This platform cannot see a TLS key");
  return checked(answer, expected, crypto, now, true);
}

/** The client to go on with once `verified`: on a keyed connection, held to the key the Host's
 * document listed and the connection presented, so that the challenge and every request with a
 * secret after it go over that key only; else (a browser, plain HTTP on this machine) the same
 * client. */
export function bound(client: HostClient, verified: Verified): HostClient {
  return keyed(client) && verified.spki !== null ? client.withPin(verified.spki) : client;
}

/** Prove, right before a secret is sent over `client`, that the identity answers there: on a
 * keyed connection, for the key the client is held to; else for the origin reached. */
export async function prove(
  client: HostClient,
  identity: { readonly identityKey: string; readonly hostId: string },
  crypto: PlatformCrypto,
  nonce: string,
  options: CallOptions = {},
): Promise<void> {
  const key = keyed(client) ? client.pin : null;
  if (keyed(client) && key === null) {
    throw new IdentityError("binding", "A connection not held to a TLS key carries no secret");
  }
  const answer = await client.challenge(nonce, client.origin, key, options);
  if (key !== null && answer.spki !== key) {
    throw new IdentityError("binding", "The challenge came over another TLS key", answer.spki);
  }
  const binding = key !== null ? { tlsSpki: key } : { origin: client.origin };
  try {
    await readChallenge(answer.signed, { ...identity, nonce, binding }, crypto);
  } catch (error) {
    if (error instanceof SignedError) throw new IdentityError(error.problem, error.message, answer.spki);
    throw error;
  }
}
