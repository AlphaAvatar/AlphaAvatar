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
 * - `reachRoute`: the same over one route, its version asked first: what a route probe tries
 *   (services/hosts/host/connection/routes.ts), each route over its own connection, nothing reused from another;
 * - `recordReached`: what changed (a newer document, the routes and keys it lists, how the
 *   route is trusted, the route to try first on this network) recorded on the saved Host, whose
 *   identity and credential stay as they are.
 */
import type { PlatformCrypto } from "../../../../platform/crypto";
import type { NetworkKind } from "../../../../platform/network";
import { APP_VERSIONS, HostError, normalizeHostAddress, relation, versionsOf, type Versions } from "../../../../protocol";
import type { CallOptions, HostClient } from "./host-client";
import type { BorrowedRegistry, HostEntry } from "../../host-registry";
import { plainLoopback } from "./routes";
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

/** A version not this App's: refused before anything else is asked. */
function refuseOther(versions: Versions): void {
  if (relation(versions) === "same") return;
  throw new HostError("version_mismatch", "The Host's version is not this App's", { versions: { host: versions, client: APP_VERSIONS } });
}

/** A refusal at `/hello` that is no Host's answer to it (another server, a proxy, a limit): an
 * error answered, to retry, never taken for another protocol. */
function atHello(error: unknown): unknown {
  if (!(error instanceof HostError) || error.transport) return error;
  if (["unconfirmed", "version_mismatch", "host_stopping", "server"].includes(error.kind)) return error;
  return new HostError("server", error.message, error.detail);
}

/** What one route says (`reachRoute`): the Host's versions (its `/hello`'s, or its document's
 * when observed, or not asked), and the Host reached over it. */
export interface RouteReached {
  readonly versions: Versions;
  readonly reached: Reached;
}

/**
 * Reach the Host `client` is for over its one route, nothing secret sent: its version first
 * (`/hello`, when `askHello`), then `reach`. Refused, nothing more asked or sent: a version not
 * this App's (`version_mismatch`); plain HTTP to another machine than this one (`untrusted`).
 * A certificate refused at `/hello` is observed at once, where `observe` allows it.
 */
export async function reachRoute(
  client: HostClient,
  expected: Expected,
  crypto: PlatformCrypto,
  now: () => number,
  { observe, askHello = true, signal }: CallOptions & { readonly observe: boolean; readonly askHello?: boolean },
): Promise<RouteReached> {
  let versions: Versions | null = null;
  let observeFirst = false;
  if (askHello) {
    try {
      versions = versionsOf((await client.hello({ signal })).hello);
    } catch (error) {
      // Refused in the handshake: the key changed, or a Host's own certificate at first.
      if (!(observe && untrusted(error) && client.canObserve)) throw atHello(error);
    }
    if (versions !== null) refuseOther(versions);
    observeFirst = versions === null;
  }
  const reached = await reach(client, expected, crypto, now(), { signal, observe, observeFirst });
  const { document } = reached.verified;
  versions ??= { version: document.version, protocol: document.protocol };
  if (askHello) refuseOther(versions);
  if (reached.trust.kind === "loopback" && !plainLoopback(client.baseUrl)) {
    throw new HostError("untrusted", "Plain HTTP to another machine is never trusted");
  }
  return { versions, reached };
}

/**
 * Reach this computer's Host over the desktop application's link (`client`, local): its version
 * first, then its document, signed by the identity expected, valid now, no older than one seen.
 * The link is the Host's local socket, this user's own: no TLS, no route, no key to hold to.
 */
export async function reachLocal(
  client: HostClient,
  expected: Expected,
  crypto: PlatformCrypto,
  now: () => number,
  { signal }: CallOptions = {},
): Promise<{ readonly versions: Versions; readonly verified: Verified }> {
  let versions: Versions;
  try {
    versions = versionsOf((await client.hello({ signal })).hello);
  } catch (error) {
    throw atHello(error);
  }
  refuseOther(versions);
  return { versions, verified: await verifyIdentity(client, expected, crypto, now(), { signal }) };
}

/** The routes a document lists, as the registry keeps them; those it cannot use left out. */
function listedRoutes(routes: readonly string[]): string[] {
  return routes.flatMap((route) => {
    try {
      return [normalizeHostAddress(route)];
    } catch {
      return [];
    }
  });
}

/**
 * Record on the saved Host `entry` what reaching it over `address` found that it does not have:
 * a newer document's sequence, the routes and keys it lists (and that this device verified it,
 * when the record has no such evidence yet), how that route is trusted, and the
 * route, as the one to try first on `network`. A change of the key requests are held to changes
 * the connection, which supervision follows. A failure to record changes nothing: the next
 * reach records it again.
 */
export async function recordReached(
  registry: BorrowedRegistry,
  entry: HostEntry,
  address: string,
  reached: Reached,
  network: NetworkKind | null,
): Promise<void> {
  const { document } = reached.verified;
  const { kind, pins } = reached.trust;
  const route = entry.routes.find((known) => known.address === address);
  const listed = listedRoutes(document.routes);
  const keys = new Set(document.tls_spki);
  // Nothing to record only when the saved Host has all of it already, the document's own
  // evidence too (N2): a record from before it (`documented` null), or one with another list, is
  // recorded once this document is verified again; the same evidence is never written again.
  const same =
    entry.identity.sequence === document.sequence &&
    entry.documented !== null &&
    JSON.stringify(entry.documented.routes) === JSON.stringify(listed) &&
    route?.trust?.kind === kind &&
    JSON.stringify(route.trust.pins) === JSON.stringify(pins) &&
    (network === null || network === "none" || entry.preferred[network] === address) &&
    listed.every((known) => entry.routes.some((saved) => saved.address === known)) &&
    entry.routes.every((saved) => saved.source === "manual" || listed.includes(saved.address)) &&
    entry.routes.every((saved) => saved.trust?.kind !== "pinned" || saved.trust.pins.every((pin) => keys.has(pin)));
  if (same || entry.identity.fingerprint === null) return;
  try {
    await registry.confirmIdentity({
      address,
      manual: false,
      record: entry.id,
      identity: {
        hostId: document.host_id,
        identityKey: document.identity_key,
        fingerprint: entry.identity.fingerprint,
        sequence: document.sequence,
      },
      trust: { kind, pins },
      listed: { routes: document.routes, tlsSpki: document.tls_spki },
      network,
    });
  } catch {
    // Kept as it was: the next reach records it again.
  }
}
