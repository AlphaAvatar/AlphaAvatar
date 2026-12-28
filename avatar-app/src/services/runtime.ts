import type { PlatformCrypto } from "../platform/crypto";
import type { LocalHostLink } from "../platform/desktop";
import { systemClock, type AppActivity, type ClientKind, type Clock, type Diagnostics } from "../platform/environment";
import type { OwnedTransport } from "../platform/http";
import type { DeviceNetwork, LocalNetwork, NearbyBrowser } from "../platform/network";
import type { KeyValueStore, SecretPersistence, SecretStore, StorageLock } from "../platform/storage";
import { HeldChanges } from "./hosts/host/access/held-changes";
import { ReachEvidence } from "./hosts/host/access/remote/evidence";
import { ConnectionPool, type BorrowedConnections } from "./hosts/host/connection/connection-pool";
import { LocalHostService, type BorrowedLocalHost } from "./hosts/add/this-computer/local-host";
import type { BorrowedSupervisor } from "./hosts/host/connection/connection-supervisor";
import { HostRegistry, type BorrowedRegistry } from "./hosts/host-registry";
import { NearbyHosts, type BorrowedNearby } from "./hosts/add/nearby/nearby";
import { RouteProber } from "./hosts/host/connection/routes";
import { HeldOperations } from "./hosts/host/operations/held-operations";
import { HostOperations, type OperationsPort } from "./hosts/host/operations/host-operations";
import { AppPreferences, type BorrowedPreferences } from "./preferences/app-preferences";
import { SaveModes, type BorrowedSaveModes } from "./hosts/host/connection/save-mode/save-mode";
import { PairingService, type BorrowedPairing } from "./hosts/add/pairing/pairing";
import { SetupDrafts } from "./hosts/host/setup/edit/drafts";

/** What the App's runtime runs on. It owns these: the services only borrow them. */
export interface AppPlatform {
  readonly records: KeyValueStore;
  readonly secrets: SecretStore;
  /** The lock every writer of the saved Hosts holds. */
  readonly lock: StorageLock;
  /** Null where the platform has no Host transport (an iOS build without its native module). */
  readonly transport: OwnedTransport | null;
  readonly activity: AppActivity;
  /** The device's network, which route probing follows. */
  readonly network: DeviceNetwork;
  readonly newId: () => string;
  /** `bytes` random bytes, base64url: request IDs, credentials, nonces. */
  readonly newKey: (bytes: number) => string;
  readonly sha256: (text: string) => Promise<string>;
  /** Null where the platform cannot check a Host's identity: nothing is sent to one then. */
  readonly crypto: PlatformCrypto | null;
  readonly clock?: Clock;
  /** The origin a Web page was served from (null natively): where a Host's local entry may be. */
  readonly pageOrigin?: string | null;
  /** The desktop application's link to this computer's Host; null elsewhere. */
  readonly localHost?: LocalHostLink | null;
  /** What this App runs as (a browser when not said). */
  readonly client?: ClientKind;
  /** The platform's Local Network setting (iOS); none elsewhere. */
  readonly localNetwork?: LocalNetwork | null;
  /** Browsing this network for announced Hosts (iOS); none where the platform cannot. */
  readonly nearby?: NearbyBrowser | null;
  /** Diagnostics on demand (an iOS build made for them); none elsewhere. */
  readonly diagnostics?: Diagnostics | null;
}

/**
 * What this App is, as its pages say it: from what its platform actually does, never from what
 * it renders with (the desktop window renders the Web build).
 * - `sessionSecrets`: a secret can be kept for a tab's session only (a browser): the pages offer
 *   to remember it; elsewhere every secret is saved (the Keychain), and no such choice is shown.
 * - `seesKeys`: its transport sees the TLS key a Host presents, and holds requests to it (iOS,
 *   the desktop application); a browser trusts what it trusts, and sees no key.
 * - `deviceName`: the name it asks a Host to pair under, unless the user gives another.
 */
export interface ClientProfile {
  readonly kind: ClientKind;
  readonly sessionSecrets: boolean;
  readonly seesKeys: boolean;
  readonly deviceName: string;
}

/** The services as screens borrow them: one set per runtime, whatever screens come and go. */
export interface AppServices {
  readonly registry: BorrowedRegistry;
  /** The chosen Host's connection: the Host the managing pages show. */
  readonly supervisor: BorrowedSupervisor;
  /** Every saved Host's connection, each its own (`of`). */
  readonly connections: BorrowedConnections;
  /** This computer's Host, in the desktop application (unsupported elsewhere). */
  readonly localHost: BorrowedLocalHost;
  readonly client: ClientProfile;
  readonly pairing: BorrowedPairing;
  /** Changes sent to Hosts from Devices & access whose outcome is not known yet, kept apart
   * from any page. */
  readonly changes: HeldChanges;
  /** Long operations asked of Hosts (an Avatar's start or stop, a check, Doctor), written down
   * before they are sent and kept until what became of them is shown. */
  readonly operations: HeldOperations;
  /** The long operations of `scope` (a saved Host's entry ID) asked over `port`, their bodies
   * kept as `persistence`: with this runtime's request IDs and hashes, as the store checks them. */
  readonly hostOperations: (port: OperationsPort, scope: string, persistence: SecretPersistence) => HostOperations;
  /** Setup's drafts on this device, per saved Host and bundle, kept as secrets until sent and
   * saved or discarded. */
  readonly drafts: SetupDrafts;
  /** What this device found when it tried Hosts' routes from outside (remote access). */
  readonly evidence: ReachEvidence;
  /** This App's own preferences on this device (its interface language). */
  readonly preferences: BorrowedPreferences;
  /** Save-mode moves of the saved Hosts' credentials (the Web: this tab, or remembered). */
  readonly saveModes: BorrowedSaveModes;
  /** Hosts announced on this device's network: candidates for Add Host. */
  readonly nearby: BorrowedNearby;
}

/** Closing ended with parts that failed to close; the others were closed all the same. */
export class RuntimeCloseError extends Error {
  override readonly name = "RuntimeCloseError";

  constructor(readonly failures: readonly unknown[]) {
    super(`Closing the App's runtime: ${failures.length} part(s) failed to close`);
  }
}

/**
 * The App's runtime: the one owner of its services (the saved Hosts, the chosen Host's
 * supervision, pairing) and of the platform resources they run on (the Host transport, the
 * secret store). It makes them, starts them in order, and closes them in the reverse order;
 * the services borrow what is shared, and none closes what it borrows.
 *
 * Starting: the transport opened, the saved Hosts loaded, supervision started (every saved
 * Host's, at once), this computer's Host found (the desktop application), a pairing kept
 * from an earlier run gone on with (sent, waited for, confirmed or left, as far as it went). A
 * step that fails ends what began, as closing does. Closing: pairing (what it runs is
 * abandoned: what a later run needs is kept before anything is sent), supervision, the
 * saved Hosts (operations admitted are let end), then the transport (exchanges still under way
 * end) and the secret store. A close while starting stops it at its next step. Starting and
 * closing again wait for the same start or close; a closed runtime does not start again.
 *
 * A runtime that replaces another (Fast Refresh, in development) starts only once the other has
 * closed (`after`): a pairing the other still runs is never run twice at once, and the saved
 * Hosts are read as the other left them.
 *
 * Nothing here changes anything on a Host: ending the runtime never stops a Host or its Avatar.
 */
export class AppRuntime {
  readonly services: AppServices;

  readonly #platform: AppPlatform;
  readonly #after: Promise<unknown> | null;
  readonly #registry: HostRegistry;
  readonly #connections: ConnectionPool;
  readonly #pairing: PairingService;
  readonly #localHost: LocalHostService;
  readonly #preferences: AppPreferences;
  readonly #nearby: NearbyHosts;

  #starting: Promise<void> | null = null;
  #closing: Promise<void> | null = null;
  #closed = false;

  /** `after`: the close of the runtimes this one replaces, which it waits for before starting. */
  constructor(platform: AppPlatform, { after = null }: { readonly after?: Promise<unknown> | null } = {}) {
    const { records, secrets, lock, transport, activity, network, newId, newKey, sha256, crypto, clock, pageOrigin = null, localHost = null, client = "browser", localNetwork = null, nearby = null } = platform;
    this.#platform = platform;
    this.#after = after;
    this.#registry = new HostRegistry({ records, secrets, newId, lock });
    const registry = this.#registry;
    // One prober: what a route failed of on this network, supervision and pairing both know.
    const routes = new RouteProber({ network, clock: clock ?? systemClock, diagnostics: platform.diagnostics ?? null });
    // This network's Hosts: watched by Add Host, and by supervision while a saved Host's routes
    // all fail (its address changed); closed after the supervisors that borrow it.
    this.#nearby = new NearbyHosts({ browser: nearby, registry });
    this.#connections = new ConnectionPool({ registry, transport, crypto, newKey, activity, network, routes, clock, localHost: localHost?.transport ?? null, nearby: this.#nearby });
    this.#localHost = new LocalHostService({ registry, link: localHost, crypto, clock });
    this.#pairing = new PairingService({ registry, transport, crypto, activity, network, routes, newKey, sha256, clock, pageOrigin, localNetwork });
    this.#preferences = new AppPreferences({ records });
    const operations = new HeldOperations({ records, secrets, lock, sha256 });
    this.services = {
      registry: this.#registry,
      supervisor: this.#connections.chosen,
      connections: this.#connections,
      localHost: this.#localHost,
      pairing: this.#pairing,
      changes: new HeldChanges({ records, lock }),
      operations,
      hostOperations: (port, scope, persistence) => new HostOperations(port, operations.scope(scope, persistence), { newKey: () => newKey(16), sha256 }),
      drafts: new SetupDrafts({ secrets }),
      evidence: new ReachEvidence({ records, lock }),
      preferences: this.#preferences,
      saveModes: new SaveModes({ registry, newId: platform.newId }),
      nearby: this.#nearby,
      client: {
        kind: client,
        sessionSecrets: secrets.persistences.includes("session"),
        seesKeys: transport?.seesKeys ?? false,
        deviceName: client === "browser" ? "AlphaAvatar in a browser" : client === "desktop" ? `AlphaAvatar on ${localHost?.computerName ?? "this Mac"}` : "AlphaAvatar on iPhone",
      },
    };
  }

  /** Whether a close began: a start step after it does not run. */
  #stopIfClosing(): void {
    if (this.#closed) throw new Error("The App's runtime was closed while starting");
  }

  async #start(): Promise<void> {
    try {
      // How the replaced runtimes closed is theirs to report (where they were closed).
      await this.#after?.then(
        () => undefined,
        () => undefined,
      );
      this.#stopIfClosing();
      // The App's own preferences first (its language: pages wait for it), whatever else fails.
      const preferences = this.#preferences.load();
      this.#platform.transport?.open();
      await this.#registry.load();
      this.#stopIfClosing();
      this.#connections.start();
      this.#localHost.start();
      const kept = this.#registry.snapshot().hosts.find((host) => host.credential.state === "pairing");
      if (kept !== undefined) await this.#pairing.resume(kept.id);
      await preferences;
    } catch (error) {
      // Partly started: what began ends, as closing ends it (the error is the start's).
      await this.close().catch(() => undefined);
      throw error;
    }
  }

  async #close(): Promise<void> {
    this.#closed = true;
    const failures: unknown[] = [];
    const end = async (part: () => Promise<void> | void) => {
      try {
        await part();
      } catch (error) {
        failures.push(error);
      }
    };

    await end(() => this.#pairing.close());
    await end(() => this.#localHost.stop());
    await end(() => this.#connections.stop());
    await end(() => this.#nearby.close());
    await end(() => this.#registry.close());
    await end(() => this.#platform.transport?.close());
    await end(() => this.#platform.secrets.close());
    if (failures.length > 0) throw new RuntimeCloseError(failures);
  }

  // Lifecycle

  /** Start it: resolves once its services run; rejects, everything begun ended, if a step
   * fails (the saved Hosts' snapshot says why a load failed). */
  start(): Promise<void> {
    this.#starting ??= this.#start();
    return this.#starting;
  }

  /** Close it: resolves once every part is closed; rejects with `RuntimeCloseError` naming the
   * parts that failed to, the others closed all the same. */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }
}
