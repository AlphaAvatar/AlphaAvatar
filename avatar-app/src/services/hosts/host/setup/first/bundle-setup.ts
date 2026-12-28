/**
 * A configuration set up from the App (Setup · first use: B0, BName, BCheck, BUnknown, BDefault):
 * created with its name and Avatar ID (as `config init` makes it), then its parts, installation,
 * capabilities, models and credentials on their own pages, then checked and enabled. Each step
 * is its own, confirmed apart: creating installs and starts nothing; enabling checks the saved
 * configuration (`config check`, an operation through `OperationTracker`: taken up again after a
 * restart, never sent again blindly) and only once it passed makes it the default.
 *
 * - **Created, or not, as the Host shows.** A name taken is said, with one free to use instead; a
 *   creation whose answer was lost is known by the configurations read again: there, created;
 *   not there, not created.
 * - **Enabled only once checked.** A check that failed leaves the default as it was; the default
 *   not changed after a passed check is retried alone, nothing saved again; one not known is read
 *   from the Host's default.
 */
import { HostError, type OperationView } from "../../../../../protocol";
import type { AppServices } from "../../../../runtime";
import type { HostEntry } from "../../../host-registry";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import { checkOf, type BundleCheck } from "../repair/repair";

/** A bundle's name as the Host takes one: lowercase letters, digits, hyphens and underscores. */
export const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** The creation: none asked, under way, created, the name taken (`free`: one to use instead),
 * refused, or not known (its answer lost and the configurations not read since). */
export type Creation =
  | { readonly state: "none" }
  | { readonly state: "creating"; readonly name: string }
  | { readonly state: "created"; readonly name: string }
  | { readonly state: "taken"; readonly name: string; readonly free: string }
  | { readonly state: "refused"; readonly name: string; readonly code: string; readonly message: string }
  | { readonly state: "unknown"; readonly name: string };

/** Making the checked bundle the default: not asked, under way, done, failed (the previous default
 * kept), or not known. */
export type Enabling = { readonly state: "none" | "setting" | "enabled" | "unknown" } | { readonly state: "failed"; readonly code: string };

export interface BundleSetupState {
  readonly creation: Creation;
  readonly asked: TrackedState<"check">;
  /** What the check asked from here said of the bundle (null: none ended). */
  readonly check: BundleCheck | null;
  readonly enabling: Enabling;
}

/** The first of `name`, `name2`, `name3`… that `taken` does not hold. */
export function freeName(name: string, taken: readonly string[]): string {
  for (let index = 2; ; index += 1) if (!taken.includes(`${name}${index}`)) return `${name}${index}`;
}

export class BundleSetup {
  readonly #port: OperationsPort;
  readonly #tracker: OperationTracker<"check">;
  readonly #listeners = new Set<() => void>();
  #state: BundleSetupState;
  #leaving = new AbortController();
  /** The bundle the check asked from here is of: made the default once it passed. */
  #bundle: string | null;

  constructor({ port, operations, bundle, hostId, ended }: { readonly port: OperationsPort; readonly operations: HostOperations; readonly bundle: string | null; readonly hostId: () => string | null; readonly ended: () => void }) {
    this.#port = port;
    this.#bundle = bundle;
    this.#tracker = new OperationTracker<"check">(operations, {
      hostId,
      changeOf: (held) => (held.endpoint === "configs.check" ? "check" : null),
      ended: () => {
        ended();
        this.#checked();
      },
    });
    this.#state = { creation: bundle === null ? { state: "none" } : { state: "created", name: bundle }, asked: this.#tracker.snapshot(), check: null, enabling: { state: "none" } };
    this.#tracker.subscribe(() => this.#set({ asked: this.#tracker.snapshot() }));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): BundleSetupState => this.#state;

  #set(change: Partial<BundleSetupState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** The check ended: what it said; passed, the bundle made the default. */
  #checked(): void {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "ended") return;
    const operation: OperationView | null = asked.operation;
    if (operation === null) {
      this.#set({ check: endedAs(asked) === "succeeded" ? null : { state: "untold", detail: endedAs(asked) ?? "" } });
      return;
    }
    const check = checkOf(operation);
    this.#set({ check });
    if (check.state === "passed") void this.enable();
  }

  open(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    this.#tracker.start();
  }

  leave(): void {
    this.#leaving.abort();
    this.#tracker.leave();
  }

  /** Create the bundle `name` for the Avatar `avatarId` (with its profiles): installs and starts
   * nothing. A name taken is said with one free; an answer lost is read from the configurations. */
  async create(name: string, avatarId: string): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ creation: { state: "creating", name } });
    try {
      await this.#port.operate((client, own) => client.createBundle(name, avatarId, { signal: own }), signal);
      this.#bundle = name;
      this.#set({ creation: { state: "created", name } });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof HostError && error.detail.status !== undefined) {
        const code = error.detail.code ?? error.kind;
        if (code === "exists") {
          const taken = await this.#listed().catch(() => [name]);
          this.#set({ creation: { state: "taken", name, free: freeName(name, taken) } });
        } else this.#set({ creation: { state: "refused", name, code, message: error.message } });
        return;
      }
      this.#set({ creation: { state: "unknown", name } });
    }
  }

  async #listed(): Promise<readonly string[]> {
    const listed = await this.#port.operate((client, own) => client.configs({ signal: own }), this.#leaving.signal);
    return listed.bundles.map((bundle) => bundle.name);
  }

  /** A creation not known, read from the configurations as they are now: there, created. */
  async recheck(): Promise<void> {
    const creation = this.#state.creation;
    if (creation.state !== "unknown") return;
    try {
      const listed = await this.#listed();
      if (listed.includes(creation.name)) {
        this.#bundle = creation.name;
        this.#set({ creation: { state: "created", name: creation.name } });
      } else this.#set({ creation: { state: "none" } });
    } catch {
      this.#set({ creation });
    }
  }

  /** Check the bundle as start would load it, saved as it is; enabled once it passed. */
  check(): Promise<void> {
    const bundle = this.#bundle;
    if (bundle === null) return Promise.resolve();
    this.#set({ check: null, enabling: { state: "none" } });
    return this.#tracker.ask("check", () => ({ endpoint: "configs.check", body: { target: bundle, overrides: [] } }));
  }

  /** Make the checked bundle the default, this step alone: nothing saved or checked again. One
   * not known is read from the Host's default. */
  async enable(): Promise<void> {
    const bundle = this.#bundle;
    if (bundle === null) return;
    const signal = this.#leaving.signal;
    this.#set({ enabling: { state: "setting" } });
    try {
      await this.#port.operate((client, own) => client.setDefault(bundle, { signal: own }), signal);
      this.#set({ enabling: { state: "enabled" } });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof HostError && error.detail.status !== undefined) {
        this.#set({ enabling: { state: "failed", code: error.detail.code ?? error.kind } });
        return;
      }
      try {
        const listed = await this.#port.operate((client, own) => client.configs({ signal: own }), signal);
        this.#set({ enabling: listed.default_bundle === bundle ? { state: "enabled" } : { state: "unknown" } });
      } catch {
        this.#set({ enabling: { state: "unknown" } });
      }
    }
  }

  /** Read again a check not known: by its operation, else by its request ID; never asked anew. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  done(): Promise<void> {
    return this.#tracker.done();
  }
}

/** The setup of `bundle` (null: a new one) on a saved Host, over its own connection. */
export function bundleSetup(entry: HostEntry, bundle: string | null, { connections, hostOperations }: Pick<AppServices, "connections" | "hostOperations">): BundleSetup {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const operations = hostOperations(port, entry.id, entry.credential.persistence ?? "remembered");
  return new BundleSetup({ port, operations, bundle, hostId: () => entry.identity.hostId, ended: () => supervisor().refresh() });
}
