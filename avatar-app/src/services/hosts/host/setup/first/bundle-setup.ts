/**
 * A configuration set up from the App, one Setup under way per saved Host and bundle (Setup ·
 * first use: BName, its five steps 01 Parts to 05 Credentials, the check, MChecked; then RReading,
 * RStart and the start's states 05I): created with its name and Avatar ID (as `config init` makes
 * it, never the default), then its parts, their installation, its capabilities and the local
 * inference they need, its models and its credentials, each its own page (`FlowStage`); checked as
 * saved, each check as the Host reports it (`checkRun`); enabled as the person chooses once that
 * check passed; the Host restarted where what was installed needs it; and the Avatar started here,
 * confirmed once. Each step is confirmed apart; where the Setup stands is kept on this device
 * (`SetupFlow`), so a page left, the App restarted or the Host restarted goes on at the same step
 * of the same bundle.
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
 *   confirmed (BEnableReadFail; AUnavailable where the Host is not read), read again as the
 *   person asks, never sent again. Tracking it can be stopped as they confirm (AEnd), its unknown
 *   result kept first (AStopFail where that cannot be kept); then the Host is read only as asked
 *   (AStopped, ARead, AReadFail): this bundle the default is said, and the Setup goes on as the
 *   person chooses (AActive); another, the current default kept or a new enable confirmed
 *   (ACurrent, AConfirm), compared by the Host against the files the check read like any other;
 *   a file saved since, that check let go, checked again first (a new check, the unknown result
 *   kept and shown, then a new enable confirmed). Another default, or none, is not the request
 *   failing: its result stays unknown.
 * - **Enabled is kept as such.** Once the Host made it the default and this device kept its next
 *   step, the Setup goes on to it (the Host's restart, or the start). A step this device could not
 *   keep is saved again (ASaveFail) or the Host read again, only reading (ARecover, ARecoverFail):
 *   a default changed since is said, never set back (AChanged); enabling is not offered again.
 * - **A refusal is kept before what it allows.** An enable the Host refused is kept as such on
 *   this device before checking again, enabling again or keeping the default is offered; not kept,
 *   the refusal is shown with saving it again only, which asks the Host nothing.
 * - **Refused as the Host stopped, reviewed again.** A check, an enable or a creation the Host
 *   refused as it stopped or restarted (`host_stopping`) started nothing; once the page reconnected
 *   to the same Host, it goes back to where it is confirmed (the steps, the passed check, the
 *   name), never sent again on its own.
 * - **Stopping this setup ends only its guidance here.** Its saved configuration, credentials and
 *   the Host's default stay as they are, and a result not known stays not known: it is allowed
 *   only with nothing of its own held or tracked.
 * - **A new check after a stopped one is read first.** Its settings are read again from the same
 *   Host (BRead), and only then may the person confirm a new check (BNew).
 * - **Created, or not, as the Host shows.** A name taken is said, with one free to use instead; a
 *   creation whose answer was lost is known by the configurations read again.
 * - **Started only once the Host is ready, confirmed once.** Enabled, whether the Host must restart
 *   first and the Avatar's state are read from the same Host; the start is asked only with neither
 *   restart needed nor an Avatar running, bound to each file its check read, under the Setup's ID.
 *   Its answer lost, it is read back, never sent again; no reading can tell, its tracking stops
 *   only as the person confirms, its unknown result kept on this device first (`startStopped`;
 *   not kept, still tracked), and a new start is offered only after the Host is read again, not
 *   running and ready. Started, the Setup is finished and the Avatar shown as it runs.
 */
import { HostError, type AvatarView, type CheckItem, type ConfigList, type OperationView, type SetupForm } from "../../../../../protocol";
import { randomKey } from "../../../../../platform/crypto/random";
import type { AppServices } from "../../../../runtime";
import type { HostEntry } from "../../../host-registry";
import { supervisorPort } from "../../avatar/avatar-control";
import { RestartNeedReader, type RestartNeed } from "../../host-restart";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import { FLOW_STAGES, type CheckResult, type FlowStage, type Reached, type ScopedFlows, type SetupFlow } from "../edit/drafts";
import { fieldAtLocation, fileOf, locationOf, sectionNodes } from "../edit/form-model";
import { checkOf, type BundleCheck } from "../repair/repair";

/** A bundle's name as the Host takes one: lowercase letters, digits, hyphens and underscores. */
export const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** The Avatar's states a start begins from: not running, stopped or ended failed. */
const STARTABLE: ReadonlySet<AvatarView["state"]> = new Set(["stopped", "failed"]);

/** The Host's code for a request bound to files one of which was saved since. */
const CHANGED = "configuration_changed";

/** The creation: none asked, under way, created, the name taken (`free`: one to use instead),
 * refused, or not known (its answer lost and the configurations not read since). */
export type Creation =
  | { readonly state: "none" }
  | { readonly state: "creating"; readonly name: string }
  | { readonly state: "created"; readonly name: string }
  | { readonly state: "taken"; readonly name: string; readonly free: string }
  | { readonly state: "refused"; readonly name: string; readonly code: string; readonly message: string }
  | { readonly state: "unknown"; readonly name: string };

/** An enable the Host refused, as it is shown: a file the check read saved since (`changed`:
 * checked again first); the Host stopping or restarting (`stopping`: nothing started); or another
 * failure (`before`: the default kept, null where none is set, undefined where not read). */
export type RefusedEnabling =
  | { readonly state: "changed" | "stopping" }
  | { readonly state: "failed"; readonly code: string; readonly before: string | null | undefined };

/** Making the checked bundle the default:
 * - not asked; under way; refused (`RefusedEnabling`), or refused with that refusal not kept on
 *   this device (`refusalUnsaved`: `keep`, what is kept again, asking the Host nothing);
 * - not known: being read (`unknown`), not read (`unavailable`), or read as another default
 *   (`unconfirmed`, `current`, null: none); its stop not kept (`stopUnsaved`); no longer tracked
 *   as the person chose, its result unknown still (`stopped`: the default as read since, this
 *   bundle or another, undefined where not read since; `reading`; `failed`, that read failed);
 * - done, its progress being kept (`enabled`), or the step after it not kept on this device
 *   (`kept: false`), then read again only: `recovering`, `recoverFailed`, or `moved` (the default
 *   another since, `current`). */
export type Enabling =
  | { readonly state: "none" | "setting" | "unknown" | "unavailable" | "changed" | "stopping" | "stopUnsaved" | "recovering" | "recoverFailed" }
  | { readonly state: "enabled"; readonly kept: boolean }
  | { readonly state: "failed"; readonly code: string; readonly before: string | null | undefined }
  | { readonly state: "refusalUnsaved"; readonly refused: RefusedEnabling; readonly keep: Partial<SetupFlow> }
  | { readonly state: "unconfirmed" | "moved"; readonly current: string | null }
  | { readonly state: "stopped"; readonly current: string | null | undefined; readonly reading: boolean; readonly failed: boolean };

/** What the Setup's own check that ended said: as `checkOf` reads it, or ended with its summary
 * alone (its result not kept, so not known to have passed). */
export type FlowCheck = BundleCheck | { readonly state: "summary"; readonly ended: string };

/** What the Setup asks the Host itself: its check, and the Avatar's start once it is enabled. */
export type FlowChange = "check" | "start";

/** The Setup's check as it stands, as its operation reports it: each check in the order first
 * reported, how many there are where that is known (null: only the current stage is), whether
 * the Host has taken it (`accepted`: it runs or ended; else it is being asked or read back), and
 * whether they are its end's (`ended`). Empty while nothing is reported. */
export interface CheckRun {
  readonly total: number | null;
  readonly items: readonly CheckItem[];
  readonly accepted: boolean;
  readonly ended: boolean;
}

/** The Setup's check as `asked`'s operation reports it: while it runs, as the operation's
 * `checks` (the newest reading); ended, as its result keeps them. */
export function checkRun(asked: TrackedState<FlowChange>): CheckRun {
  if (asked.step !== "accepted" && asked.step !== "ended") return { total: null, items: [], accepted: false, ended: false };
  const operation = asked.operation;
  if (asked.change !== "check" || operation === null) return { total: null, items: [], accepted: true, ended: asked.step === "ended" };
  if (operation.checks !== null) return { total: operation.checks.total, items: operation.checks.items, accepted: true, ended: false };
  const kept = (operation.result as { readonly check?: { readonly checks?: readonly CheckItem[] } } | null)?.check?.checks;
  return kept === undefined ? { total: null, items: [], accepted: true, ended: asked.step === "ended" } : { total: kept.length, items: kept, accepted: true, ended: true };
}

/** What a check that ended read, for the next to keep from it: each file's revision, the
 * environment installed, and the parts' checks that passed or stood kept (null: its files changed
 * as it read them, or not answered). */
function readOf(operation: OperationView): SetupFlow["lastCheck"] {
  const result = operation.result as { readonly files?: Readonly<Record<string, string>> | null; readonly environment?: string | null; readonly check?: { readonly checks?: readonly CheckItem[] } } | null;
  const files = result?.files ?? null;
  if (files === null || result?.environment === undefined) return null;
  const stood = (result.check?.checks ?? []).filter((item) => item.scope === "part" && (item.state === "passed" || (item.state === "skipped" && item.reason === "unchanged")));
  return { files, environment: result.environment, checks: stood.map((item) => item.id) };
}

/** How many of the services a check reached answered, of how many its parts declare (none: a
 * total of none); null where its checks are not known. */
function reachedOf(operation: OperationView): Reached | null {
  const checks = (operation.result as { readonly check?: { readonly checks?: readonly CheckItem[] } } | null)?.check?.checks;
  if (checks === undefined) return null;
  const services = checks.filter((item) => item.kind === "reachability");
  return { passed: services.filter((item) => item.state === "passed").length, total: services.length };
}

/** How its configuration and models checks ended, as a check's answer lists them (null: not
 * listed). */
function resultsOf(operation: OperationView): readonly CheckResult[] | null {
  const checks = (operation.result as { readonly check?: { readonly checks?: readonly CheckItem[] } } | null)?.check?.checks;
  if (checks === undefined) return null;
  return checks.flatMap((item) => (item.scope === "configuration" || item.scope === "models" ? [{ scope: item.scope, state: item.state, reason: item.reason, detail: item.detail }] : []));
}

/** What the Setup's own check that ended said, as `checkOf` reads a check; where its answer lists
 * its checks and is not valid, refused whatever failed (a package missing as well as a setting),
 * each check saying what repairs it. */
function setupCheckOf(operation: OperationView): BundleCheck {
  const read = checkOf(operation);
  if (read.state !== "untold" || operation.state !== "succeeded") return read;
  const check = (operation.result as { readonly check?: { readonly valid?: boolean; readonly checks?: unknown } } | null)?.check;
  return check?.valid === false && Array.isArray(check.checks) ? { state: "refused", problems: [], detail: read.detail } : read;
}

/** Where a check that needs attention is repaired: at the step of this Setup holding it (its
 * installation, its credentials, the switch or the model it is), else where the setting it names
 * is edited: in the editor, at the field typing it (`server`: a service's address, by the
 * setting its module says it is written at), or, a setting none types, in its file's text at the
 * line writing it; else, the part itself at fault, at the parts. */
export type RepairAt = { readonly kind: "step"; readonly stage: FlowStage } | { readonly kind: "field"; readonly location: string; readonly server: boolean } | { readonly kind: "file"; readonly file: string; readonly line: number };

/** Where `item` is repaired (`RepairAt`), as `form`, the bundle's, says where its setting is;
 * null where nothing here repairs it: a service no setting here addresses (a provider's own, one
 * whose reaching cannot be told, or a server no field types, never sent to its file's text), or
 * the form not read. */
export function repairAt(item: CheckItem, form: SetupForm | null): RepairAt | null {
  // A part the configuration selects not installed is the parts' install; what a part loaded
  // still lacks, the packages its capabilities' local inference needs among it, the whole's.
  if (item.remedy === "install") return { kind: "step", stage: item.scope === "configuration" ? "install" : "capabilities" };
  if (item.remedy === "credentials") return { kind: "step", stage: "credentials" };
  if (item.remedy === null) return null;
  const server = item.kind === "reachability";
  const at = item.locations[0] ?? item.part ?? "";
  const under = (path: readonly string[]) => at === locationOf(path) || at.startsWith(`${locationOf(path)}.`);
  if (form?.switches.some((one) => under(one.path)) === true) return { kind: "step", stage: "capabilities" };
  if (form?.models.some((one) => under(one.path)) === true) return { kind: "step", stage: "models" };
  if (form !== null && at !== "" && at !== item.part) {
    if (fieldAtLocation(sectionNodes(form).map((one) => one.node), at) !== null) return { kind: "field", location: at, server };
    const written = form.written.find((key) => locationOf(key.path) === at);
    const file = written === undefined ? null : fileOf(form, written.path);
    if (!server && written !== undefined && file !== null) return { kind: "file", file, line: written.line };
  }
  return server ? null : { kind: "step", stage: "parts" };
}

/** Whether `asked`, a start, failed or was refused because a file it was bound to was saved after
 * its check: what passed is no longer what is saved, so it is checked again before any start. */
export function startChanged(asked: TrackedState<FlowChange>): boolean {
  if (asked.step === "refused") return asked.code === CHANGED;
  if (asked.step !== "ended") return false;
  return (asked.operation?.error?.code ?? asked.summary?.error?.code) === CHANGED;
}

/** The Avatar as read before it is started: not read, being read (with what the Host must restart
 * for), read, or not read (`failed`: nothing starts until it is). */
export type AvatarRead =
  | { readonly state: "none" | "reading" }
  | { readonly state: "read"; readonly avatar: AvatarView }
  | { readonly state: "failed"; readonly message: string };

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
  /** The Setup's own check, or the Avatar's start it asked, as the Host answers it. */
  readonly asked: TrackedState<FlowChange>;
  /** A check asked again after one ended or passed: every check runs again, as each reads the
   * whole configuration (said, so the person knows why it is not only what changed). */
  readonly rechecking: boolean;
  /** The Avatar as read before its start (its state, whether one is running). */
  readonly avatar: AvatarRead;
  /** The Avatar started by this Setup, the Setup finished: as its start just succeeded (`now`),
   * or as this device kept it earlier (`earlier`: how it runs now is the Avatar page's to say);
   * null: not started by it. */
  readonly started: "now" | "earlier" | null;
  /** How many of its services the check this start was bound to reached (null: none declared,
   * or not known), kept as it started. */
  readonly reached: Reached | null;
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

export class BundleSetup {
  readonly #port: OperationsPort;
  readonly #flows: ScopedFlows;
  readonly #tracker: OperationTracker<FlowChange>;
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
    // Its own check and start alone: each asked under its ID, never another's of the same kind.
    const own = (purpose: string | undefined) => this.#state.flow !== null && purpose === `setup.${this.#state.flow.id}`;
    const changes: Partial<Record<string, FlowChange>> = { "configs.check": "check", "avatar.start": "start" };
    this.#tracker = new OperationTracker<FlowChange>(operations, {
      hostId,
      changeOf: (held) => (own(held.purpose) ? (changes[held.endpoint] ?? null) : null),
      ended: () => {
        ended();
        const asked = this.#tracker.snapshot();
        void (asked.step === "ended" && asked.change === "start" ? this.#started() : this.#checked());
      },
    });
    this.#state = {
      creation: bundle === null ? { state: "none" } : { state: "created", name: bundle },
      flow: null,
      record: "none",
      unsaved: false,
      reread: "none",
      asked: this.#tracker.snapshot(),
      rechecking: false,
      avatar: { state: "none" },
      started: null,
      reached: null,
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
  async #begin(bundle: string, origin: SetupFlow["origin"], stage: FlowStage = "parts"): Promise<void> {
    this.#set({ record: "reading" });
    let flow: SetupFlow | null;
    try {
      flow = await this.#flows.get(bundle);
    } catch {
      this.#set({ record: "failed" });
      return;
    }
    if (flow === null) {
      const begun: SetupFlow = { id: this.#newId(), bundle, origin, stage, checked: null, stopped: null, enabling: null, startStopped: null, started: null, lastCheck: null, at: this.#now() };
      if (!(await this.#save(begun, bundle))) return this.#set({ record: "none" });
    } else this.#set({ flow, record: "read" });

    // Its own check taken up, where one is held; an enable not known read from the Host first;
    // once enabled, whether to restart read.
    this.#tracker.start();
    const kept = this.#state.flow!;
    if (kept.started !== null) {
      // Started already: finished, only its record on this device left to let go; nothing read.
      this.#set({ started: "earlier", reached: kept.checked?.reached ?? null });
      void this.#finishStarted();
      return;
    }
    if (kept.enabling === "stopped") this.#set({ enabling: { state: "stopped", current: undefined, reading: false, failed: false } });
    else if (kept.enabling !== null) void this.readDefault();
    if (kept.stage === "restart" || kept.stage === "start") void this.readBeforeStart();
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
    if (asked.step !== "ended" || asked.change !== "check" || flow === null) return;
    const operation: OperationView | null = asked.operation;
    if (operation === null) {
      // Its summary alone: how it ended, not what the check said.
      this.#set({ check: { state: "summary", ended: endedAs(asked) ?? "" } });
      return;
    }
    const check = setupCheckOf(operation);
    this.#set({ check });
    const read = readOf(operation);
    if (check.state !== "passed") {
      // What it read kept for the next check (not kept: that one checks every part again).
      await this.#change({ lastCheck: read });
      return;
    }
    const files = (operation.result as { readonly files?: Readonly<Record<string, string>> | null } | null)?.files ?? null;
    const held = this.#tracker.held();
    if (files === null || held === null) {
      // The files changed while it read them: what passed is not known to be what is saved.
      this.#set({ enabling: { state: "changed" } });
      return;
    }
    if (!(await this.#change({ checked: { key: held.key, files, reached: reachedOf(operation), results: resultsOf(operation) }, stopped: null, lastCheck: read }))) return;
    await this.#tracker.done(); // Kept with the Setup: the request is let go.
  }

  /** The page is shown: the Setup kept for its bundle read and taken up where it stands; one not
   * kept begun for a bundle that exists, at its parts. `from`: the step the person just finished
   * on its own page (its credentials gone through): the Setup moves on past it, only forward,
   * once kept. Shown again after a failure, everything is read again. */
  open(from: "credentials" | null = null): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    const bundle = this.#state.flow?.bundle ?? this.#bundle;
    if (bundle === null) return;
    const next = from === null ? "parts" : FLOW_STAGES[FLOW_STAGES.indexOf(from) + 1]!;
    void this.#begin(bundle, "existing", next).then(() => {
      const flow = this.#state.flow;
      if (from !== null && flow !== null && FLOW_STAGES.indexOf(next) > FLOW_STAGES.indexOf(flow.stage)) void this.#change({ stage: next });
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

  /** A creation refused as the Host stopped or restarted, reviewed once the page reconnected to
   * the same Host: back to its name, where the person creates it again. */
  reviewCreate(): void {
    const creation = this.#state.creation;
    if (creation.state === "refused" && creation.code === "host_stopping") this.#set({ creation: { state: "none" } });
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

  /** The Setup goes on at `stage`, as the person moved on: true once kept. A check of its own
   * that ended without a pass kept (one that needs attention, refused, or passed over files saved
   * since) is let go first, as checking again does: repaired at that step, then checked anew. */
  async advance(stage: FlowStage): Promise<boolean> {
    const asked = this.#tracker.snapshot();
    const passed = this.#state.check?.state === "passed" && this.#state.enabling.state !== "changed";
    if ((asked.step === "refused" || (asked.step === "ended" && !passed)) && asked.change === "check") await this.#tracker.done();
    return this.#change({ stage });
  }

  /** Check the bundle as start would load it, saved as it is, with a new request of the Setup's
   * own, once its stage is kept. A check of its own that ended (shown) or was refused is let go
   * first; one not known is read back instead (`checkAsked`), and one stopped unknown is checked
   * anew only by `newCheck`. */
  async check(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.stopped !== null || flow.enabling === "asked" || flow.enabling === "unknown") return;
    const asked = this.#tracker.snapshot();
    if (asked.step === "ended" || asked.step === "refused") await this.#tracker.done();
    if (this.#tracker.snapshot().step !== "idle") return;
    // An enable no longer tracked stays as such, and shown so: its result is not known still; a
    // check that passes leads to the Host read first and a new enable confirmed (ACurrent, AConfirm).
    const again = this.#state.check !== null || flow.checked !== null;
    if (!(await this.#change({ stage: "check", checked: null, enabling: flow.enabling }))) return;
    this.#set({ check: null, rechecking: again, enabling: flow.enabling === "stopped" ? { state: "stopped", current: undefined, reading: false, failed: false } : { state: "none" } });
    const bundle = flow.bundle;
    // The credentials it needs checked too, they are its last step's, and the services its parts
    // reach; the parts' checks its last check passed kept where nothing they read changed.
    const keep = flow.lastCheck === null ? null : { ...flow.lastCheck, checks: [...flow.lastCheck.checks] };
    await this.#tracker.ask("check", () => ({ endpoint: "configs.check", body: { target: bundle, overrides: [], credentials: true, reach: true, keep } }), `setup.${flow.id}`);
  }

  /** Its check refused as the Host stopped or restarted, reviewed once the page reconnected to the
   * same Host: let go, back to its steps, where the person checks again (never sent on its own). */
  async reviewCheck(): Promise<void> {
    const asked = this.#tracker.snapshot();
    if (asked.step === "refused" && asked.code === "host_stopping") await this.#tracker.done();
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
   * Host's default read (`readDefault`), never set again on its own. After one no longer tracked,
   * a new request, as the person confirmed; refused, the earlier one is kept as it was. */
  async enable(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.checked === null || (flow.enabling !== null && flow.enabling !== "stopped")) return;
    // An earlier one no longer tracked stays unknown where this one is known not to have run.
    const prior = flow.enabling;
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
        if (code === CHANGED) return this.#refused({ state: "changed" }, { checked: null, enabling: prior });
        return this.#refused(code === "host_stopping" ? { state: "stopping" } : { state: "failed", code, before }, { enabling: prior });
      }
      await this.#change({ enabling: "unknown" });
      return this.readDefault();
    }
    await this.#enabled();
  }

  /** Enabled: on to the Host's restart, where what was installed needs one, or the start. That
   * step not kept, enabled still (`kept: false`): saved again or the Host read again, never
   * enabled anew. */
  async #enabled(): Promise<void> {
    this.#set({ enabling: { state: "enabled", kept: true } });
    if (!(await this.#change({ stage: "restart", enabling: null }))) return this.#set({ enabling: { state: "enabled", kept: false } });
    // Kept: on to the step itself, the Host's restart or the start, as its environment is read.
    this.#set({ enabling: { state: "none" } });
    await this.readBeforeStart();
  }

  /** An enable the Host refused, known not to have run: kept on this device first (the request
   * let go, an earlier one no longer tracked kept as it was), then shown, with what it allows. Not
   * kept, the refusal is shown with saving it again only (`refusalUnsaved`): the page offers
   * nothing that depends on it, and nothing is asked of the Host again. */
  async #refused(refused: RefusedEnabling, keep: Partial<SetupFlow>): Promise<void> {
    if (!(await this.#change(keep))) return this.#set({ enabling: { state: "refusalUnsaved", refused, keep } });
    this.#set({ enabling: refused });
  }

  /** A refused enable not kept on this device, kept again: only saved, never sent again. */
  async saveRefusal(): Promise<void> {
    const enabling = this.#state.enabling;
    if (enabling.state === "refusalUnsaved") await this.#refused(enabling.refused, enabling.keep);
  }

  /** Enabled, the step after it not kept: kept again. */
  async saveEnabled(): Promise<void> {
    const enabling = this.#state.enabling;
    if (enabling.state === "enabled" && !enabling.kept) await this.#enabled();
  }

  /** Enabling refused as the Host stopped or restarted, reviewed once the page reconnected to the
   * same Host: back to the passed check (or the enable no longer tracked), where the person
   * chooses again. */
  reviewEnable(): void {
    if (this.#state.enabling.state !== "stopping") return;
    this.#set({ enabling: this.#state.flow?.enabling === "stopped" ? { state: "stopped", current: undefined, reading: false, failed: false } : { state: "none" } });
  }

  /** Stop tracking an enable no reading confirmed, as the person confirmed: nothing canceled or
   * sent again. Its unknown result is kept first (not kept: tracked still, `stopUnsaved`); then
   * the Host is read only as asked, from nothing read since. */
  async stopEnable(): Promise<void> {
    const flow = this.#state.flow;
    const enabling = this.#state.enabling.state;
    if (flow === null || (flow.enabling !== "asked" && flow.enabling !== "unknown") || (enabling !== "unavailable" && enabling !== "unconfirmed" && enabling !== "stopUnsaved")) return;
    if (!(await this.#change({ enabling: "stopped" }))) return this.#set({ enabling: { state: "stopUnsaved" } });
    this.#set({ enabling: { state: "stopped", current: undefined, reading: false, failed: false } });
  }

  /** The Host's default read as this bundle after tracking stopped (AActive): on with the Setup as
   * the person chose, as enabled; nothing sent. */
  async continueEnabled(): Promise<void> {
    const flow = this.#state.flow;
    const enabling = this.#state.enabling;
    if (flow !== null && enabling.state === "stopped" && enabling.current === flow.bundle) await this.#enabled();
  }

  /** Enabled, the step after it not kept: the Host read again, only reading. This bundle the
   * default, kept as enabled; another, said (`moved`), never set back; not read, said. */
  async recover(): Promise<void> {
    const flow = this.#state.flow;
    const enabling = this.#state.enabling;
    if (flow === null || !((enabling.state === "enabled" && !enabling.kept) || enabling.state === "recoverFailed" || enabling.state === "moved")) return;
    this.#set({ enabling: { state: "recovering" } });
    try {
      const listed = await this.#listed();
      if (listed.default_bundle === flow.bundle) return this.#enabled();
      this.#set({ enabling: { state: "moved", current: listed.default_bundle } });
    } catch {
      this.#set({ enabling: { state: "recoverFailed" } });
    }
  }

  /** Enabled once, the default another since (AChanged): kept as it is, the Setup kept at its
   * check, to enable later. True once kept. */
  async keepMoved(): Promise<boolean> {
    if (this.#state.enabling.state !== "moved") return false;
    if (!(await this.#change({ enabling: null }))) return false;
    this.#set({ enabling: { state: "none" } });
    return true;
  }

  /** A default not known read from the Host as it is now, nothing set: tracked, this bundle is
   * enabled, another (or none) not confirmed, not read said so (`unavailable`); no longer tracked,
   * whatever is read is only shown, for the person to decide. */
  async readDefault(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null) return;
    const enabling = this.#state.enabling;
    if (flow.enabling === "stopped") {
      // No longer tracked: read as asked, and only shown (this bundle too: AActive).
      const last = enabling.state === "stopped" ? enabling.current : undefined;
      this.#set({ enabling: { state: "stopped", current: last, reading: true, failed: false } });
      try {
        const listed = await this.#listed();
        this.#set({ enabling: { state: "stopped", current: listed.default_bundle, reading: false, failed: false } });
      } catch {
        this.#set({ enabling: { state: "stopped", current: undefined, reading: false, failed: true } });
      }
      return;
    }
    this.#set({ enabling: { state: "unknown" } });
    try {
      const listed = await this.#listed();
      if (listed.default_bundle === flow.bundle) return this.#enabled();
      this.#set({ enabling: { state: "unconfirmed", current: listed.default_bundle } });
    } catch {
      this.#set({ enabling: { state: "unavailable" } });
    }
  }

  /** The current default kept, as the person chose after a passed check (MChecked), a known
   * failure to change it, or an enable no longer tracked: the Setup stays where it is, checked, for
   * enabling later (an earlier result not known kept as such). An enable still tracked is not let
   * go this way: it is read from the Host until confirmed or stopped. True when nothing is held. */
  async keepDefault(): Promise<boolean> {
    const enabling = this.#state.flow?.enabling;
    return enabling === null || enabling === "stopped";
  }

  /** Whether this setup may be stopped now: nothing of its own held (a check under way, or not
   * known, read back first) and no enable tracked (stopped first). */
  canFinish(): boolean {
    const flow = this.#state.flow;
    return flow !== null && this.#tracker.snapshot().step === "idle" && (flow.enabling === null || flow.enabling === "stopped");
  }

  /** Whether the Host must restart first, read again. */
  readRestart(): Promise<void> {
    return this.#restart.read();
  }

  /** Before the Avatar is started (RReading): whether the Host must restart first, and the
   * Avatar's state, each read again from the same Host (the connection verifies it is that
   * Host); nothing started. */
  async readBeforeStart(): Promise<void> {
    this.#set({ avatar: { state: "reading" } });
    const signal = this.#leaving.signal;
    const avatar = this.#port.operate((client, own) => client.avatar({ signal: own }), signal).then(
      (view): AvatarRead => ({ state: "read", avatar: view }),
      (error: unknown): AvatarRead => ({ state: "failed", message: error instanceof Error ? error.message : String(error) }),
    );
    const [read] = await Promise.all([avatar, this.#restart.read()]);
    if (!signal.aborted) this.#set({ avatar: read });
  }

  /** Start the Avatar on the enabled bundle, as the person confirmed once (RStart): only with
   * the Host read not to need a restart and the Avatar read not running, nothing of its own held
   * and none started from here already;
   * bound to each file as its check read it, so a file saved since refuses it, nothing run.
   * Asked under the Setup's ID, written down first, sent once: an answer lost is read back. */
  async start(): Promise<void> {
    const flow = this.#state.flow;
    const { restart, avatar } = this.#state;
    if (flow === null || flow.stage !== "start" || flow.checked === null || flow.started !== null || this.#state.started !== null || this.#tracker.snapshot().step !== "idle") return;
    if (restart.state !== "read" || restart.needed || avatar.state !== "read" || !STARTABLE.has(avatar.avatar.state)) return;
    // The earlier start no longer tracked is superseded once a new one is asked over the Host read
    // not running it; not kept, nothing is asked.
    if (flow.startStopped !== null && !(await this.#change({ startStopped: null }))) return;
    const reviewed = flow.checked.files;
    await this.#tracker.ask("start", () => ({ endpoint: "avatar.start", body: { target: flow.bundle, overrides: [], reviewed } }), `setup.${flow.id}`);
  }

  /** A start that succeeded and is kept as such: its request let go, then the Setup's record;
   * either not done stays as it is (shown so, done again as asked), never a start again. */
  async #finishStarted(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || flow.started === null) return;
    await this.#tracker.done();
    if (this.#tracker.snapshot().step === "idle") await this.#save(null, flow.bundle);
  }

  /** Its start ended: succeeded, the Avatar shown as it runs and the Setup finished: that kept on
   * this device first, before its request, the only other evidence of it, is let go (not kept,
   * the request stays held and shown so); else its end shown, for the person to read the Host
   * again before another. */
  async #started(): Promise<void> {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "ended" || asked.change !== "start") return;
    if (endedAs(asked) !== "succeeded") return;
    const flow = this.#state.flow;
    if (flow === null) return;
    this.#set({ started: flow.started === null ? "now" : "earlier", reached: flow.checked?.reached ?? null });
    if (flow.started === null && !(await this.#change({ started: { at: this.#now() } }))) return;
    await this.#finishStarted();
    // Read again as it runs: its calls are the runtime's to say, never the start's.
    void this.readBeforeStart();
  }

  /** A start that succeeded, finished again on this device as the person asked: its success kept
   * first where it is not yet, then its request and the Setup's record let go. Its request not
   * read back yet (not known for want of the Host, or not followed, or this device could not
   * write it), it is read back first, by its operation, else its request ID: finished as it is
   * read ended. Never a start again; nothing new is asked of the Host. */
  async finishStarted(): Promise<void> {
    const flow = this.#state.flow;
    if (flow === null || this.#state.started === null) return;
    const asked = this.#tracker.snapshot();
    // Its end kept where letting it go could not be written: only that is written again, below.
    const unread = (asked.step === "storage" && asked.finishing === undefined) || asked.step === "accepted" || (asked.step === "unknown" && !asked.final);
    if (unread) return this.#tracker.check();
    if (flow.started === null && !(await this.#change({ started: { at: this.#now() } }))) return;
    await this.#finishStarted();
  }

  /** Stop tracking its start no reading can tell any longer, as the person confirmed (RStartEnd):
   * nothing canceled or stopped on the Host. Its unknown result is kept on this device first, then
   * the request let go; not kept, it stays tracked (RStartStopFail), to save again. */
  async stopStart(): Promise<void> {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "unknown" || asked.change !== "start" || !asked.final) return;
    if (!(await this.#change({ startStopped: { at: this.#now() } }))) return;
    this.#set({ avatar: { state: "none" } });
    await this.#tracker.done();
  }

  /** A start that ended without succeeding, shown: let go, and the Host read again before
   * another start is offered. Failed as a file was saved after its check, what passed is no longer
   * what is saved: back to the check, checked anew as the person asked. */
  async startShown(): Promise<void> {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "ended" && asked.step !== "refused") return;
    if (asked.change !== "start") return;
    const changed = startChanged(asked);
    await this.#tracker.done();
    if (!changed) return this.readBeforeStart();
    if (await this.#change({ stage: "check", checked: null })) await this.check();
  }

  /** The Setup is finished (handed to the Avatar's start) or stopped as the person confirmed: no
   * longer kept on this device, nothing on the Host changed or canceled. Only as `canFinish`
   * allows. True once let go. */
  async finish(): Promise<boolean> {
    const flow = this.#state.flow;
    if (flow === null || !this.canFinish()) return false;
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
