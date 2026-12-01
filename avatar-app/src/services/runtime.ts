import type { AppActivity } from "../platform/activity";
import type { Clock } from "../platform/clock";
import type { OwnedTransport } from "../platform/http";
import type { KeyValueStore, SecretStore, StorageLock } from "../platform/storage";
import { ConnectionSupervisor, type BorrowedSupervisor } from "./connection/connection-supervisor";
import { HostRegistry, type BorrowedRegistry } from "./hosts/host-registry";
import { PairingService, type BorrowedPairing } from "./pairing/pairing";

/** What the App's runtime runs on. It owns these: the services only borrow them. */
export interface AppPlatform {
  readonly records: KeyValueStore;
  readonly secrets: SecretStore;
  /** The lock every writer of the saved Hosts holds. */
  readonly lock: StorageLock;
  /** Null where the platform has no Host transport (an iOS build without its native module). */
  readonly transport: OwnedTransport | null;
  readonly activity: AppActivity;
  readonly newId: () => string;
  readonly newKey: () => string;
  readonly sha256: (text: string) => Promise<string>;
  readonly clock?: Clock;
}

/** The services as screens borrow them: one set per runtime, whatever screens come and go. */
export interface AppServices {
  readonly registry: BorrowedRegistry;
  readonly supervisor: BorrowedSupervisor;
  readonly pairing: BorrowedPairing;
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
 * Starting: the transport opened, the saved Hosts loaded, supervision started, a pairing
 * request kept from an earlier run waited for again. A step that fails ends what began, as
 * closing does. Closing: pairing (a poll or a token being kept is let end), supervision, the
 * saved Hosts (operations admitted are let end), then the transport (exchanges still under way
 * end) and the secret store. A close while starting stops it at its next step. Starting and
 * closing again wait for the same start or close; a closed runtime does not start again.
 *
 * A runtime that replaces another (Fast Refresh, in development) starts only once the other has
 * closed (`after`): a pairing the other still waits for, with a one-time token on its way, is
 * never waited for twice, and the saved Hosts are read as the other left them.
 *
 * Nothing here changes anything on a Host: ending the runtime never stops a Host or its Avatar.
 */
export class AppRuntime {
  readonly services: AppServices;

  readonly #platform: AppPlatform;
  readonly #after: Promise<unknown> | null;
  readonly #registry: HostRegistry;
  readonly #supervisor: ConnectionSupervisor;
  readonly #pairing: PairingService;

  #starting: Promise<void> | null = null;
  #closing: Promise<void> | null = null;
  #closed = false;

  /** `after`: the close of the runtimes this one replaces, which it waits for before starting. */
  constructor(platform: AppPlatform, { after = null }: { readonly after?: Promise<unknown> | null } = {}) {
    const { records, secrets, lock, transport, activity, newId, newKey, sha256, clock } = platform;
    this.#platform = platform;
    this.#after = after;
    this.#registry = new HostRegistry({ records, secrets, newId, lock });
    this.#supervisor = new ConnectionSupervisor({ registry: this.#registry, transport, activity, clock });
    this.#pairing = new PairingService({ registry: this.#registry, transport, activity, newKey, sha256, clock });
    this.services = { registry: this.#registry, supervisor: this.#supervisor, pairing: this.#pairing };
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
      this.#platform.transport?.open();
      await this.#registry.load();
      this.#stopIfClosing();
      this.#supervisor.start();
      const kept = this.#registry.snapshot().hosts.find((host) => host.pairing === "kept");
      if (kept !== undefined) await this.#pairing.resume(kept.id);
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
    await end(() => this.#supervisor.stop());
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
