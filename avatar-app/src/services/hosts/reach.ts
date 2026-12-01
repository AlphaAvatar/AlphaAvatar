/**
 * Reaching a Host by its identity, the one way pairing and connection supervision both do it,
 * before anything secret goes to it (log §42.2, §43, §44):
 *
 * - its signed document, over the connection as the saved Host's trust has it (held to its
 *   key, where keys are seen);
 * - where that connection's certificate is one nothing vouches for (another key than the one
 *   held to: a TLS key changed; or a Host's own certificate at first contact), over an
 *   observing connection (native): evidence only once signed and listing the key it showed;
 * - then how the connection is trusted from now on, and the client every request after it goes
 *   over (held to the key the document listed, where keys are seen);
 * - `recordReached`: what changed (a newer document, the keys it lists, how it is trusted)
 *   recorded on the saved Host, whose identity and credential stay as they are.
 */
import type { PlatformCrypto } from "../../platform/crypto";
import { HostError } from "../../protocol";
import type { CallOptions, HostClient } from "./host-client";
import type { BorrowedRegistry, HostEntry } from "./host-registry";
import { bound, keyed, observeIdentity, verifyIdentity, type Expected, type Verified } from "./verify";

export type TrustKind = "system" | "pinned" | "loopback";

export interface Reached {
  readonly verified: Verified;
  /** Over an observing connection: the key it showed is followed. */
  readonly observed: boolean;
  /** Whether connections are held to a key from now on (the document's, whoever vouches for
   * its certificate). */
  readonly held: boolean;
  /** How it is trusted from now on, as the saved Host records it: for `pinned`, the keys the
   * document lists, the one this connection showed first (the one requests are held to). */
  readonly trust: { readonly kind: TrustKind; readonly pins: readonly string[] };
  /** The client every request after it goes over. */
  readonly sending: HostClient;
}

/** Whether `error` is a certificate nothing vouches for (or another key than the one held to),
 * which observing may get past. */
export function untrusted(error: unknown): boolean {
  return error instanceof HostError && error.kind === "untrusted";
}

/**
 * Reach the Host `client` is for. `observe`: whether an observing connection may be made, where
 * the transport has one (for a known identity; or at a first contact the user then confirms by
 * fingerprint); `observeFirst`: the connection was already refused (its `/hello`), so the
 * document is observed at once.
 */
export async function reach(
  client: HostClient,
  expected: Expected,
  crypto: PlatformCrypto,
  now: number,
  { observe, observeFirst = false, ...options }: CallOptions & { readonly observe: boolean; readonly observeFirst?: boolean },
): Promise<Reached> {
  const observable = observe && client.canObserve;
  let verified: Verified | null = null;
  if (!observeFirst || !observable) {
    try {
      verified = await verifyIdentity(client, expected, crypto, now, options);
    } catch (error) {
      if (!(untrusted(error) && observable)) throw error;
    }
  }
  const observed = verified === null;
  verified ??= await observeIdentity(client, expected, crypto, now, options);

  const held = observed || keyed(client) || verified.tls === "pinned";
  const kind: TrustKind = held ? "pinned" : verified.tls === "system" ? "system" : "loopback";
  const { spki, document } = verified;
  const pins = held && spki !== null ? [spki, ...document.tls_spki.filter((pin) => pin !== spki)] : [];
  return { verified, observed, held, trust: { kind, pins }, sending: bound(client, verified) };
}

/** Record on the saved Host `entry` what `reached` found that it does not have: a newer
 * document's sequence, the keys it lists, how it is trusted. A change of the key requests are
 * held to changes the connection, which supervision follows. A failure to record changes
 * nothing: the next reach records it again. */
export async function recordReached(registry: BorrowedRegistry, entry: HostEntry, reached: Reached): Promise<void> {
  const { document } = reached.verified;
  const { kind, pins } = reached.trust;
  const same =
    entry.identity.sequence === document.sequence &&
    entry.transport?.kind === kind &&
    JSON.stringify(entry.transport.pins) === JSON.stringify(pins);
  if (same || entry.identity.fingerprint === null) return;
  try {
    await registry.confirmIdentity({
      address: entry.address,
      record: entry.id,
      identity: {
        hostId: document.host_id,
        identityKey: document.identity_key,
        fingerprint: entry.identity.fingerprint,
        sequence: document.sequence,
      },
      trust: { kind, pins },
    });
  } catch {
    // Kept as it was: the next reach records it again.
  }
}
