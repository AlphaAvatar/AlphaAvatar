/**
 * A configuration set up from the App, one Setup under way per saved Host and bundle (Setup ·
 * first use: B0, BName, BCheck, BUnknown, BDefault; adding later: MStep, MCheck, MChecked; then
 * REnabled and the start): created with its name and Avatar ID (as `config init` makes it, never
 * the default), then its features and models, its credentials, checked as saved, enabled as the
 * person chooses once that check passed, the Host restarted where what was installed needs it,
 * and the Avatar started. Each step is confirmed apart; where the Setup stands is kept on this
 * device (`SetupFlow`), so a page left, the App restarted or the Host restarted goes on at the
 * same step of the same bundle.
 *
 * - **Its own check only.** The check that enables it is asked under the Setup's ID (the held
 *   request's `purpose`) and only that one is taken up here. A check that passed is kept with
 *   each file's revision as it read them (`checked`), and enabling sends them: the Host makes the
 *   bundle the default only while they are unchanged, comparing under the lock its writes take;
 *   one saved since refuses it, and it is checked again.
 * - **Enabled as the person chooses.** A passed check offers enabling it or keeping the current
 *   default (MChecked), as it finishes and as it is taken up again; it never enables on its own.
 * - **Every end has a way on.** A check that failed, ended with its summary alone or was refused
 *   is let go only as the person checks again, with a new request; one no reading can tell is
 *   stopped only as they ask, its unknown result kept first, and checked anew only as confirmed.
 * - **What it keeps comes first.** A record that cannot be read is said so and read again, never
 *   replaced by a new Setup (its check stays its own); a save that fails stops what depends on it
 *   (a check is never asked under an ID not kept, a stopped check is let go only once its unknown
 *   result is kept, an enable is sent only once its asking is kept).
 * - **An enable not known stays not known.** Its asking is kept before it is sent; an answer lost
 *   is kept as unknown. Shown again, in this page or after the App restarts, the Host's default is
 *   read first, nothing set: this bundle, enabled; another, or none, or not read, still not
 *   confirmed (BEnableReadFail), read again as the person asks, never sent again.
 * - **A new check after a stopped one is read first.** Its settings are read again from the same
 *   Host (BRead), and only then may the person confirm a new check (BNew).
 * - **Created, or not, as the Host shows.** A name taken is said, with one free to use instead; a
 *   creation whose answer was lost is known by the configurations read again.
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

/** Making the checked bundle the default: not asked, under way, done, refused as a file the check
 * read was saved since (`changed`: checked again first), failed (`before`: the default kept, null
 * where none is set, undefined where not read), not known (the Host's default not read since), or
 * not confirmed: an earlier request's answer lost and the Host's default read as another
 * (`current`, null: none), for the person to decide. */
export type Enabling =
  | { readonly state: "none" | "setting" | "enabled" | "unknown" | "changed" }
  | { readonly state: "failed"; readonly code: string; readonly before: string | null | undefined }
  | { readonly state: "unconfirmed"; readonly current: string | null };

/** What the Setup's own check that ended said: as `checkOf` reads it, or ended with its summary
 * alone (its result not kept, so not known to have passed). */
export type FlowCheck = BundleCheck | { readonly state: "summary"; readonly ended: string };

export interface BundleSetupState {
  readonly creation: Creation;
  /** Where the Setup stands, as kept (null: none yet, or not read). */
  readonly flow: SetupFlow | null;
  /** Its record on this device: not read yet, being read, read (or begun and kept), or not
   * readable (`failed`: read again, never replaced). */
  readonly record: "none" | "reading" | "read" | "failed";
  /** The last save this device was asked failed: what depended on it was not done. */
  readonly unsaved: boolean;
  /** After a check stopped unknown, its settings read again from the same Host before a new check
   * (BStopped → BRead → BNew): not asked, being read, read (a new check may be confirmed), or not
   * read (BReadFail). */
  readonly reread: "none" | "reading" | "read" | "failed";
  /** The Setup's own check, as the Host answers it. */
  readonly asked: TrackedState<"check">;
  /** What its check that ended said (null: none ended, or let go). */
  readonly check: FlowCheck | null;
  readonly enabling: Enabling;
  /** Once enabled: whether the Host must restart before the Avatar starts. */
  readonly restart: RestartNeed;
}

/** The steps of a Setup, in order. */
const STAGES: readonly FlowStage[] = ["settings", "credentials", "check", "restart", "start"];

/** The first of `name`, `name2`, `name3`… that `taken` does not hold. */
export function freeName(name: string, taken: readonly string[]): string {
  for (let index = 2; ; index += 1) if (!taken.includes(`${name}${index}`)) return `${name}${index}`;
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
      record: "none",
      unsaved: false,
      reread: "none",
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

  /** Keep `flow` as where the Setup stands, then show it: true once kept. Not kept, nothing of it
   * is shown as moved on, and what depends on it is not done (`unsaved`). */
  async #save(flow: SetupFlow | null, bundle: string): Promise<boolean> {
    try {
      await this.#flows.put(bundle, flow);
    } catch {
      this.#set({ unsaved: true });
      return false;
    }
    this.#set({ flow, unsaved: false, record: flow === null ? "none" : "read" });
    return true;
  }

  /** Where it stands changed, over the record as kept now (another page of it may have moved it
   * on), where it is this Setup's: true once kept. A record that cannot be read is not written. */
  async #change(change: Partial<SetupFlow>): Promise<boolean> {
    const flow = this.#state.flow;
    if (flow === null) return false;
    let kept: SetupFlow | null;
    try {
      kept = await this.#flows.get(flow.bundle);
    } catch {
      this.#set({ unsaved: true });
      return false;
    }
    const current = kept !== null && kept.id === flow.id ? kept : flow;
    return this.#save({ ...current, ...change, at: this.#now() }, flow.bundle);
  }

  /** The Setup of `bundle` taken up: one kept goes on where it stood; none kept, a new one
   * (`origin`, at `stage`) kept before anything else. One that cannot be read is said so, nothing
   * new begun over it and nothing of it taken up, until it is read. */
  async #begin(bundle: string, origin: SetupFlow["origin"], stage: FlowStage = "settings"): Promise<void> {
    this.#set({ record: "reading" });
    let flow: SetupFlow | null;
    try {
      flow = await this.#flows.get(bundle);
    } catch {
      this.#set({ record: "failed" });
      return;
    }
    if (flow === null) {
      const begun: SetupFlow = { id: this.#newId(), bundle, origin, stage, checked: null, stopped: null, enabling: null, at: this.#now() };
      if (!(await this.#save(begun, bundle))) return this.#set({ record: "none" });
    } else this.#set({ flow, record: "read" });

    // Its own check taken up, where one is held; an enable not known read from the Host first;
    // once enabled, whether to restart read.
    this.#tracker.start();
    const kept = this.#state.flow!;
    if (kept.enabling !== null) void this.readDefault();
    if (kept.stage === "restart" || kept.stage === "start") void this.#restart.read();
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

  /** Its own check ended: what it said. Passed, kept with that request and what it read before
   * the request is let go (not kept: held, taken up again to keep it); then the person chooses
   * whether to enable it (MChecked). */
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
    if (!(await this.#change({ checked: { key: held.key, files }, stopped: null }))) return;
    await this.#tracker.done(); // Kept with the Setup: the request is let go.
  }

  /** The page is shown: the Setup kept for its bundle read and taken up where it stands; one not
   * kept begun for a bundle that exists. `from`: the step the person just finished on its own page
   * (its features and models saved, its credentials gone through): the Setup moves on past it,
   * only forward, once kept. Shown again after a failure, everything is read again. */
  open(from: "settings" | "credentials" | null = null): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    const bundle = this.#state.flow?.bundle ?? this.#bundle;
    if (bundle === null) return;
    const next = from === null ? "settings" : STAGES[STAGES.indexOf(from) + 1]!;
    void this.#begin(bundle, "existing", next).then(() => {
      const flow = this.#state.flow;
      if (from !== null && flow !== null && STAGES.indexOf(next) > STAGES.indexOf(flow.stage)) void this.#change({ stage: next });
    });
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

  /** The Setup goes on at `stage`, as the person moved on: true once kept. */
  advance(stage: FlowStage): Promise<boolean> {
    return this.#change({ stage });
  }

  /** Check the bundle as start would load it, saved as it is, with a new request of the Setup's
   * own, once its stage is kept. A check of its own that ended (shown) or was refused is let go
   * first; one not known is read back instead (`checkAsked`), and one stopped unknown is checked
   * anew only by `newCheck`. */
  async check(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.stopped !== null) return;
    const asked = this.#tracker.snapshot();
    if (asked.step === "ended" || asked.step === "refused") await this.#tracker.done();
    if (this.#tracker.snapshot().step !== "idle") return;
    if (!(await this.#change({ stage: "check", checked: null, enabling: null }))) return;
    this.#set({ check: null, enabling: { state: "none" } });
    const bundle = flow.bundle;
    await this.#tracker.ask("check", () => ({ endpoint: "configs.check", body: { target: bundle, overrides: [] } }), `setup.${flow.id}`);
  }

  /** Read again a check of its own not known: by its operation, else by its request ID; never
   * asked anew. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  /** Stop tracking its check no reading can tell any longer: nothing canceled or asked again. Its
   * unknown result is kept first; only then is the request let go (not kept, it stays held and
   * shown; let go only in part, it is shown again when taken up, the unknown result kept). */
  async stopCheck(): Promise<void> {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "unknown" || !asked.final) return;
    if (!(await this.#change({ stopped: { at: this.#now() }, checked: null }))) return;
    await this.#tracker.done();
  }

  /** After a check stopped unknown, its saved settings read again from the same Host (the
   * connection verifies it is that Host), before a new check is offered; only reads. */
  async readAgain(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.stopped === null) return;
    this.#set({ reread: "reading" });
    try {
      const listed = await this.#listed();
      this.#set({ reread: listed.bundles.some((bundle) => bundle.name === flow.bundle) ? "read" : "failed" });
    } catch {
      this.#set({ reread: "failed" });
    }
  }

  /** The new check not confirmed now (BNew, Not now): back to the stopped result. */
  notNow(): void {
    this.#set({ reread: "none" });
  }

  /** A new check, as the person confirmed after one stopped unknown: only once its settings were
   * read again, with nothing of its own still held (read back first), and once the unknown result
   * is let go on this device. */
  async newCheck(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.stopped === null || this.#state.reread !== "read" || this.#tracker.snapshot().step !== "idle") return;
    if (!(await this.#change({ stopped: null }))) return;
    this.#set({ reread: "none" });
    await this.check();
  }

  /** Make the checked bundle the default, this step alone, as the person chose: only after a check
   * of its own passed, sending the revisions it read (the Host refuses it over a file saved since:
   * checked again). Its asking is kept before it is sent; an answer lost is kept as unknown and the
   * Host's default read (`readDefault`), never set again on its own. */
  async enable(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.checked === null) return;
    if (!(await this.#change({ enabling: "asked" }))) return;
    const signal = this.#leaving.signal;
    const reviewed = flow.checked.files;
    this.#set({ enabling: { state: "setting" } });
    const before = await this.#listed().then(
      (listed) => listed.default_bundle,
      () => undefined,
    );
    try {
      await this.#port.operate((client, own) => client.setDefault(flow.bundle, { signal: own, reviewed }), signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof HostError && error.detail.status !== undefined) {
        const code = error.detail.code ?? error.kind;
        if (code === "configuration_changed") {
          await this.#change({ checked: null, enabling: null });
          this.#set({ enabling: { state: "changed" } });
        } else {
          await this.#change({ enabling: null });
          this.#set({ enabling: { state: "failed", code, before } });
        }
        return;
      }
      await this.#change({ enabling: "unknown" });
      return this.readDefault();
    }
    await this.#enabled();
  }

  /** Enabled: on to the Host's restart, where what was installed needs one, or the start. */
  async #enabled(): Promise<void> {
    this.#set({ enabling: { state: "enabled" } });
    await this.#change({ stage: "restart", enabling: null });
    await this.#restart.read();
  }

  /** A default not known read from the Host as it is now, nothing set: this bundle, enabled;
   * another (or none), not confirmed, for the person to decide; not read, not known still. */
  async readDefault(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null) return;
    this.#set({ enabling: { state: "unknown" } });
    try {
      const listed = await this.#listed();
      if (listed.default_bundle === flow.bundle) return this.#enabled();
      this.#set({ enabling: { state: "unconfirmed", current: listed.default_bundle } });
    } catch {
      this.#set({ enabling: { state: "unknown" } });
    }
  }

  /** The current default kept, as the person chose after a passed check (MChecked) or a known
   * failure to change it: the Setup stays, checked, for enabling later. An enable not known is not
   * let go this way: it is read from the Host until confirmed. True when nothing is held. */
  async keepDefault(): Promise<boolean> {
    return this.#state.flow !== null && this.#state.flow.enabling === null;
  }

  /** Whether the Host must restart first, read again. */
  readRestart(): Promise<void> {
    return this.#restart.read();
  }

  /** The Setup is finished (handed to the Avatar's start) or dropped: no longer kept. Only with
   * nothing of its own held: a check under way is read back first. True once let go. */
  async finish(): Promise<boolean> {
    const flow = this.#state.flow;
    if (flow === null || this.#tracker.snapshot().step !== "idle") return false;
    return this.#save(null, flow.bundle);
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
