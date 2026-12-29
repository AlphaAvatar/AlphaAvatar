/**
 * A configuration set up from the App, one Setup under way per saved Host and bundle (Setup ·
 * first use: B0, BName, BCheck, BUnknown, BDefault; adding later: MStep, MCheck, MChecked; then
 * REnabled and the start): created with its name and Avatar ID (as `config init` makes it, never
 * the default), then its features and models, its credentials, checked as saved and only then
 * enabled, the Host restarted where what was installed needs it, and the Avatar started. Each
 * step is confirmed apart; where the Setup stands is kept on this device (`SetupFlow`), so a page
 * left, the App restarted or the Host restarted goes on at the same step of the same bundle.
 *
 * - **Its own check only.** The check that enables it is asked under the Setup's ID (the held
 *   request's `purpose`) and only that one is taken up here: another bundle's, Repair's or an
 *   earlier Setup's check never enables this one. A check that passed is kept with each file's
 *   revision as it read them (`checked`); enabling reads them again first, and one saved since is
 *   checked again, nothing enabled.
 * - **Every end has a way on.** A check that failed, ended with its summary alone, was refused or
 *   could not be told is let go only as the person checks again, with a new request; one no
 *   reading can tell is stopped only as they ask, its result kept as unknown here until they start
 *   a new check. Nothing is asked again on its own.
 * - **Created, or not, as the Host shows.** A name taken is said, with one free to use instead; a
 *   creation whose answer was lost is known by the configurations read again.
 * - **Enabled only once checked.** A default not set after a passed check is retried alone; one
 *   not known is read from the Host's default, never set again on its own.
 * - **Started only once the Host is ready.** Enabled, whether the Host must restart first is read;
 *   until it is read not needed, the Avatar is not started from here.
 */
import { HostError, type ConfigList, type OperationView } from "../../../../../protocol";
import { randomKey } from "../../../../../platform/crypto/random";
import type { AppServices } from "../../../../runtime";
import type { HostEntry } from "../../../host-registry";
import { supervisorPort } from "../../avatar/avatar-control";
import { RestartNeedReader, type RestartNeed } from "../../host-restart";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import type { FlowStage, ScopedFlows, SetupFlow } from "../edit/drafts";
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

/** Making the checked bundle the default: not asked, under way, done, failed (`before`: the
 * default kept, null where none is set), not known, or not asked as a file was saved since the
 * check read it (`changed`: checked again first). */
export type Enabling =
  | { readonly state: "none" | "setting" | "enabled" | "unknown" | "changed" }
  | { readonly state: "failed"; readonly code: string; readonly before: string | null };

/** What the Setup's own check that ended said: as `checkOf` reads it, or ended with its summary
 * alone (its result not kept, so not known to have passed). */
export type FlowCheck = BundleCheck | { readonly state: "summary"; readonly ended: string };

export interface BundleSetupState {
  readonly creation: Creation;
  /** Where the Setup stands, as kept (null: none yet, or not read). */
  readonly flow: SetupFlow | null;
  /** False where this device could not read or keep it: said so, the Setup going on here. */
  readonly kept: boolean;
  /** The Setup's own check, as the Host answers it. */
  readonly asked: TrackedState<"check">;
  /** What its check that ended said (null: none ended, or let go). */
  readonly check: FlowCheck | null;
  readonly enabling: Enabling;
  /** Once enabled: whether the Host must restart before the Avatar starts. */
  readonly restart: RestartNeed;
}

/** The first of `name`, `name2`, `name3`… that `taken` does not hold. */
export function freeName(name: string, taken: readonly string[]): string {
  for (let index = 2; ; index += 1) if (!taken.includes(`${name}${index}`)) return `${name}${index}`;
}

/** The files `files` (a check's, by `bundles/<name>` and `profiles/<name>`) not at their revision
 * in `listed` now: changed, gone, or one the listing does not name. */
export function changedSince(files: Readonly<Record<string, string>>, listed: ConfigList): readonly string[] {
  const revisionOf = (key: string): string | undefined => {
    const [kind, ...rest] = key.split("/");
    const name = rest.join("/");
    const found = kind === "bundles" ? listed.bundles : kind === "profiles" ? listed.profiles : [];
    return found.find((file) => file.name === name)?.revision;
  };
  return Object.entries(files)
    .filter(([key, revision]) => revisionOf(key) !== revision)
    .map(([key]) => key);
}

export class BundleSetup {
  readonly #port: OperationsPort;
  readonly #flows: ScopedFlows;
  readonly #tracker: OperationTracker<"check">;
  readonly #restart: RestartNeedReader;
  readonly #newId: () => string;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: BundleSetupState;
  #leaving = new AbortController();
  /** The bundle set up (null: none created yet). */
  #bundle: string | null;

  constructor({
    port,
    operations,
    flows,
    restart,
    bundle,
    hostId,
    ended,
    newId = () => randomKey(16),
    now = Date.now,
  }: {
    readonly port: OperationsPort;
    readonly operations: HostOperations;
    readonly flows: ScopedFlows;
    readonly restart: RestartNeedReader;
    readonly bundle: string | null;
    readonly hostId: () => string | null;
    readonly ended: () => void;
    readonly newId?: () => string;
    readonly now?: () => number;
  }) {
    this.#port = port;
    this.#flows = flows;
    this.#restart = restart;
    this.#bundle = bundle;
    this.#newId = newId;
    this.#now = now;
    // Its own check alone: one asked under its ID, never another's of the same kind.
    const own = (purpose: string | undefined) => this.#state.flow !== null && purpose === `setup.${this.#state.flow.id}`;
    this.#tracker = new OperationTracker<"check">(operations, {
      hostId,
      changeOf: (held) => (held.endpoint === "configs.check" && own(held.purpose) ? "check" : null),
      ended: () => {
        ended();
        void this.#checked();
      },
    });
    this.#state = {
      creation: bundle === null ? { state: "none" } : { state: "created", name: bundle },
      flow: null,
      kept: true,
      asked: this.#tracker.snapshot(),
      check: null,
      enabling: { state: "none" },
      restart: restart.snapshot(),
    };
    this.#tracker.subscribe(() => this.#set({ asked: this.#tracker.snapshot() }));
    restart.subscribe(() => this.#restarted());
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

  /** Keep `flow` as where the Setup stands; one this device could not keep is said so. */
  async #keep(flow: SetupFlow): Promise<void> {
    this.#set({ flow });
    try {
      await this.#flows.put(flow.bundle, flow);
      this.#set({ kept: true });
    } catch {
      this.#set({ kept: false });
    }
  }

  /** Where it stands changed: over the record as kept now (another page of it may have moved it
   * on), where it is this Setup's. */
  async #change(change: Partial<SetupFlow>): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null) return;
    const kept = await this.#flows.get(flow.bundle).catch(() => null);
    const current = kept !== null && kept.id === flow.id ? kept : flow;
    await this.#keep({ ...current, ...change, at: this.#now() });
  }

  /** The Setup of `bundle` begun: one kept goes on where it stood, else a new one (`origin`),
   * at `stage`. */
  async #begin(bundle: string, origin: SetupFlow["origin"], stage: FlowStage = "settings"): Promise<void> {
    let flow: SetupFlow | null = null;
    try {
      flow = await this.#flows.get(bundle);
    } catch {
      this.#set({ kept: false });
    }
    if (flow === null) {
      const begun: SetupFlow = { id: this.#newId(), bundle, origin, stage, checked: null, stopped: null, at: this.#now() };
      await this.#keep(begun);
    } else this.#set({ flow });
    // Its own check taken up, where one is held; once enabled, whether to restart read.
    this.#tracker.start();
    const now = this.#state.flow?.stage;
    if (now === "restart" || now === "start") void this.#restart.read();
  }

  /** Enabled and read: the stage it leads to, the Host's restart first where it needs one. */
  #restarted(): void {
    const restart = this.#restart.snapshot();
    this.#set({ restart });
    const stage = this.#state.flow?.stage;
    if (restart.state !== "read" || (stage !== "restart" && stage !== "start")) return;
    const next: FlowStage = restart.needed ? "restart" : "start";
    if (next !== stage) void this.#change({ stage: next });
  }

  /** Its own check ended: what it said; passed, kept with what it read, then enabled. */
  async #checked(): Promise<void> {
    const asked = this.#tracker.snapshot();
    const flow = this.#state.flow;
    if (asked.step !== "ended" || flow === null) return;
    const operation: OperationView | null = asked.operation;
    if (operation === null) {
      // Its summary alone: how it ended, not what the check said.
      this.#set({ check: { state: "summary", ended: endedAs(asked) ?? "" } });
      return;
    }
    const check = checkOf(operation);
    this.#set({ check });
    if (check.state !== "passed") return;
    const files = (operation.result as { readonly files?: Readonly<Record<string, string>> | null } | null)?.files ?? null;
    const held = this.#tracker.held();
    if (files === null || held === null) {
      // The files changed while it read them: what passed is not known to be what is saved.
      this.#set({ enabling: { state: "changed" } });
      return;
    }
    await this.#change({ checked: { key: held.key, files }, stopped: null });
    await this.#tracker.done(); // Kept with the Setup: the request is let go.
    await this.enable();
  }

  /** The page is shown: the Setup kept for its bundle read and taken up where it stands; one not
   * kept begun for a bundle that exists, at `begin` (a page that sent the person here says where:
   * checking it after its credentials). */
  open(begin: FlowStage = "settings"): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    const bundle = this.#state.flow?.bundle ?? this.#bundle;
    if (bundle !== null) void this.#begin(bundle, "existing", begin);
  }

  leave(): void {
    this.#leaving.abort();
    this.#tracker.leave();
    this.#restart.leave();
  }

  /** Create the bundle `name` for the Avatar `avatarId` (with its profiles), its Setup begun:
   * installs, enables and starts nothing. A name taken is said with one free; an answer lost is
   * read from the configurations. */
  async create(name: string, avatarId: string): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ creation: { state: "creating", name } });
    try {
      await this.#port.operate((client, own) => client.createBundle(name, avatarId, { signal: own }), signal);
      this.#bundle = name;
      this.#set({ creation: { state: "created", name } });
      await this.#begin(name, "new");
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof HostError && error.detail.status !== undefined) {
        const code = error.detail.code ?? error.kind;
        if (code === "exists") {
          const taken = await this.#listed().then((listed) => listed.bundles.map((bundle) => bundle.name)).catch(() => [name]);
          this.#set({ creation: { state: "taken", name, free: freeName(name, taken) } });
        } else this.#set({ creation: { state: "refused", name, code, message: error.message } });
        return;
      }
      this.#set({ creation: { state: "unknown", name } });
    }
  }

  #listed(): Promise<ConfigList> {
    return this.#port.operate((client, own) => client.configs({ signal: own }), this.#leaving.signal);
  }

  /** A creation not known, read from the configurations as they are now: there, created. */
  async recheck(): Promise<void> {
    const creation = this.#state.creation;
    if (creation.state !== "unknown") return;
    try {
      const listed = await this.#listed();
      if (listed.bundles.some((bundle) => bundle.name === creation.name)) {
        this.#bundle = creation.name;
        this.#set({ creation: { state: "created", name: creation.name } });
        await this.#begin(creation.name, "new");
      } else this.#set({ creation: { state: "none" } });
    } catch {
      this.#set({ creation });
    }
  }

  /** The Setup goes on at `stage`, as the person moved on. */
  advance(stage: FlowStage): Promise<void> {
    return this.#change({ stage });
  }

  /** Check the bundle as start would load it, saved as it is, with a new request of the Setup's
   * own; enabled once it passed. A check of its own that ended (shown) or was refused is let go
   * first; one not known is read back instead (`checkAsked`), and one stopped unknown is checked
   * anew only by `newCheck`. */
  async check(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.stopped !== null) return;
    const asked = this.#tracker.snapshot();
    if (asked.step === "ended" || asked.step === "refused") await this.#tracker.done();
    if (this.#tracker.snapshot().step !== "idle") return;
    await this.#change({ stage: "check", checked: null });
    this.#set({ check: null, enabling: { state: "none" } });
    const bundle = flow.bundle;
    await this.#tracker.ask("check", () => ({ endpoint: "configs.check", body: { target: bundle, overrides: [] } }), `setup.${flow.id}`);
  }

  /** Read again a check of its own not known: by its operation, else by its request ID; never
   * asked anew. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  /** Stop tracking its check no reading can tell any longer: nothing canceled or asked again;
   * its result kept as unknown here until the person starts a new check. */
  async stopCheck(): Promise<void> {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "unknown" || !asked.final) return;
    await this.#tracker.done();
    await this.#change({ stopped: { at: this.#now() }, checked: null });
  }

  /** A new check, as the person confirmed after one stopped unknown. */
  async newCheck(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.stopped === null) return;
    await this.#change({ stopped: null });
    await this.check();
  }

  /** Make the checked bundle the default, this step alone: only after a check of its own passed,
   * and only while each file it read is still at that revision (one saved since is checked
   * again). One not known is read from the Host's default (`readDefault`), never set again. */
  async enable(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.checked === null) return;
    const signal = this.#leaving.signal;
    this.#set({ enabling: { state: "setting" } });
    let before: string | null = null;
    try {
      const listed = await this.#listed();
      before = listed.default_bundle;
      if (changedSince(flow.checked.files, listed).length > 0) {
        await this.#change({ checked: null });
        this.#set({ enabling: { state: "changed" } });
        return;
      }
      await this.#port.operate((client, own) => client.setDefault(flow.bundle, { signal: own }), signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof HostError && error.detail.status !== undefined) {
        this.#set({ enabling: { state: "failed", code: error.detail.code ?? error.kind, before } });
        return;
      }
      return this.readDefault();
    }
    await this.#enabled();
  }

  /** Enabled: on to the Host's restart, where what was installed needs one, or the start. */
  async #enabled(): Promise<void> {
    this.#set({ enabling: { state: "enabled" } });
    await this.#change({ stage: "restart" });
    await this.#restart.read();
  }

  /** A default not known read from the Host as it is now: this bundle, enabled; another, not
   * known still. Nothing is set. */
  async readDefault(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null) return;
    try {
      const listed = await this.#listed();
      if (listed.default_bundle === flow.bundle) return this.#enabled();
      this.#set({ enabling: { state: "unknown" } });
    } catch {
      this.#set({ enabling: { state: "unknown" } });
    }
  }

  /** Whether the Host must restart first, read again. */
  readRestart(): Promise<void> {
    return this.#restart.read();
  }

  /** The Setup is finished (handed to the Avatar's start) or dropped: no longer kept. Only with
   * nothing of its own held: a check under way is read back first. */
  async finish(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || this.#tracker.snapshot().step !== "idle") return;
    try {
      await this.#flows.put(flow.bundle, null);
      this.#set({ flow: null, kept: true });
    } catch {
      this.#set({ kept: false });
    }
  }
}

/** The Setup of `bundle` (null: a new one) on a saved Host, over its own connection, where it
 * stands kept under its entry. */
export function bundleSetup(entry: HostEntry, bundle: string | null, { connections, hostOperations, drafts }: Pick<AppServices, "connections" | "hostOperations" | "drafts">): BundleSetup {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const persistence = entry.credential.persistence ?? "remembered";
  const operations = hostOperations(port, entry.id, persistence);
  return new BundleSetup({
    port,
    operations,
    flows: drafts.flows(entry.id, persistence),
    restart: new RestartNeedReader(supervisor),
    bundle,
    hostId: () => entry.identity.hostId,
    ended: () => supervisor().refresh(),
  });
}
