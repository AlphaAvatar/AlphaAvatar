/**
 * A bundle's credentials filled by signing in to their service on the chosen Host
 * (`credentials.sign_in`), as the Host offers it (each method, the service's name and the
 * variables it fills, `credentials.sign_ins`): the Host signs in in a temporary home of its own; the person approves on
 * this device, at the page its step gives this device alone; chooses the project here, then
 * confirms what is saved where; and the Host writes the server, key and secret in one commit and
 * signs its temporary session out. Nothing secret reaches this App: no key, no secret, no session.
 *
 * - **Asked once, its own request.** Written down first, with where it was asked from (a first
 *   Setup's credentials step, or the credentials page) and for which bundle, then sent once, and
 *   taken up again after the page is left or the App restarts (`OperationTracker`): read back by
 *   its operation, else its request ID, never sent again, even where the Host's record proves it
 *   never arrived (then nothing ran, and signing in again is the person's to ask). Each sign-in is
 *   a new request, as the person asks.
 * - **Its end let go here first.** An end shown is let go on this device before the page moves on
 *   to where it was asked from: how it ended written down beside the request (with what the page
 *   goes on to, and the records a check let go), those records kept unknown, then the request let
 *   go. One that could not be is written again alone, nothing asked of the Host again, also once
 *   the page is shown again or the App restarted.
 * - **Read as it moves.** The link, the account and the projects are read from the sign-in's step
 *   as its operation moves on (the Host gives them to the device that asked alone, and keeps none
 *   of them): once the Host restarted, or the sign-in ended, there is nothing more to read.
 * - **Chosen as confirmed.** A project is picked, then what saving it does is confirmed (the
 *   server, the variables, what the Host holds under them now), and only then sent.
 * - **What it left is said.** A sign-in that ended with something left (its session not signed
 *   out, a key it made not deleted), here or earlier (`pending`), is said with what it still
 *   leaves; cleaning up again is asked as the person asks (its shown end let go first, never over
 *   it), and letting go only of a record the page shows, as they decide for it.
 * - **History first.** What this device keeps of a sign-in whose tracking was stopped (its result
 *   unknown) is read before anything is asked: while it is being read, or could not be read, no
 *   sign-in is asked; one kept is followed by the Host's current credentials, read, before a new
 *   action is confirmed.
 */
import { HostError, type OperationView, type FormPart, type NeededCredential, type SetupForm, type SignInMethod, type SignInStep, type SignIns } from "../../../../../protocol";
import type { AppServices } from "../../../../runtime";
import type { HostEntry } from "../../../host-registry";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import type { ScopedStopped, StoppedChange } from "../edit/drafts";

/** What a sign-in asked from here is: the sign-in, or a cleanup of what earlier ones left. */
export type SignInChange = "sign_in" | "cleanup";

/** Where a sign-in was asked from, and for which bundle: a first Setup's credentials step, or
 * the credentials page (what its end returns to). */
export interface SignInOrigin {
  readonly from: "setup" | "credentials";
  readonly bundle: string;
}

/** The origin as a held request's purpose says it (`sign_in.<from>.<bundle>`). */
const PURPOSE = /^sign_in\.(setup|credentials)\.(.+)$/;

function purposeOf(origin: SignInOrigin): string {
  return `sign_in.${origin.from}.${origin.bundle}`;
}

function originOf(purpose: string | undefined): SignInOrigin | null {
  const found = purpose === undefined ? null : PURPOSE.exec(purpose);
  return found === null ? null : { from: found[1] as SignInOrigin["from"], bundle: found[2]! };
}

/** What was read before anything is asked: the method as the Host offers it, the variables it
 * would fill (by role, from the bundle's needs), and what earlier sign-ins left. */
export type SignInOffer =
  | { readonly state: "reading" }
  | {
      readonly state: "read";
      readonly method: SignInMethod | null;
      readonly fills: Readonly<Record<string, string>> | null;
      readonly saved: boolean;
      readonly pending: SignIns["pending"];
      /** The bundle's credentials as the Host read them with it, and its parts, which name the
       * parts reading each (a first Setup's step lists them). */
      readonly needs: readonly NeededCredential[];
      readonly parts: readonly FormPart[];
    }
  | { readonly state: "failed"; readonly code: string; readonly message: string };

/** The step of the sign-in asked from here, as last read. */
export type StepRead = { readonly state: "none" | "reading" } | { readonly state: "read"; readonly step: SignInStep } | { readonly state: "failed"; readonly code: string };

/** What this device keeps of a sign-in whose tracking the person stopped (its result unknown):
 * being read, read (`stopped`, null: none kept), or not readable: nothing is asked until read. */
export type SignInHistory = { readonly state: "reading" | "failed" } | { readonly state: "read"; readonly stopped: StoppedChange | null };

export interface CredentialSignInState {
  readonly offer: SignInOffer;
  readonly asked: TrackedState<SignInChange>;
  readonly step: StepRead;
  /** The project picked, being confirmed before it is sent (null: none). */
  readonly picked: string | null;
  /** The choice sent: not yet, under way, or refused (`code`). */
  readonly choice: { readonly state: "none" | "sending" } | { readonly state: "failed"; readonly code: string };
  /** A sign-in whose tracking the person stopped, kept until a new action is confirmed. */
  readonly history: SignInHistory;
  /** False where this device could not write that record (stopping, or letting it go). */
  readonly kept: boolean;
  /** The Host's credentials the method fills, read after tracking stopped: complete or not. */
  readonly current: { readonly state: "none" | "reading" | "failed" } | { readonly state: "read"; readonly complete: boolean };
}

/** What this device keeps of a sign-in whose tracking was stopped, by what it changes. */
const STOPPED = "sign_in";

/** That record could not be read: never taken for none. */
const UNREAD = Symbol("unread");

/** The variables `method` fills (as the Host says it does), where this bundle reads every one
 * of them (null: it does not, so this sign-in is not this bundle's). */
export function fillsOf(needs: SetupForm["needs"], method: SignInMethod): Readonly<Record<string, string>> | null {
  const read = new Set(needs.map((need) => need.name));
  return Object.values(method.fills).every((name) => read.has(name)) ? method.fills : null;
}

/** The phase a step is read again at: where it says something new (the link, the projects). */
const STEP_PHASES = new Set(["signing_in", "choosing"]);

/** What an end shown is let go for: back where it was asked from, or a cleanup of what it left. */
type Then = "return" | "cleanup";

/** The records a result of a check of earlier sign-ins let go (never confirmed), whatever it
 * says of the others. */
function resultLetGo(result: unknown): readonly { readonly operation: string; readonly project: string | null }[] {
  const cleanups = (result as { readonly cleanups?: unknown } | null | undefined)?.cleanups;
  if (!Array.isArray(cleanups)) return [];
  return (cleanups as readonly Readonly<Record<string, unknown>>[])
    .filter((one) => one.forgotten === true || one.key === "forgotten" || one.session === "forgotten")
    .map((one) => ({ operation: String(one.operation), project: typeof one.project === "string" ? one.project : null }));
}

/** What of an ended operation this device keeps with how it ended: of a check of earlier
 * sign-ins, the records it let go (their operation and project, nothing secret); nothing else. */
function keptOf(operation: OperationView): unknown {
  if (operation.kind !== "credentials.sign_in_cleanup") return undefined;
  return { cleanups: resultLetGo(operation.result).map((one) => ({ ...one, forgotten: true })) };
}

/** The records a check of earlier sign-ins let go (never confirmed), as its result names them
 * (or as this device kept them, where its end was taken up from its record), whatever it says
 * of the others (none: it is not such a check, or let nothing go). */
function letGoOf(asked: TrackedState<SignInChange>): readonly { readonly operation: string; readonly project: string | null }[] {
  const end = asked.step === "storage" ? asked.finishing : asked;
  if (end?.step !== "ended" || end.change !== "cleanup") return [];
  return resultLetGo(end.operation?.result ?? end.kept);
}

function letGoIn(asked: TrackedState<SignInChange>): boolean {
  return letGoOf(asked).length > 0;
}

export class CredentialSignIn {
  readonly #port: OperationsPort;
  readonly #tracker: OperationTracker<SignInChange>;
  readonly #stopped: ScopedStopped;
  readonly #bundle: string;
  /** Where this page is asked from (a held request's own origin comes first). */
  readonly #from: SignInOrigin["from"];
  /** The method asked for (null: the one the bundle's credentials name, as first read). */
  readonly #method: string | null;
  #resolved: string | null = null;
  readonly #listeners = new Set<() => void>();
  #state: CredentialSignInState;
  #leaving = new AbortController();
  /** The operation and phase its step was last read for. */
  #stepFor: string | null = null;
  /** The variables the method fills, as last read (what the Host's credentials are read for). */
  #names: readonly string[] = [];
  /** Writes of this device's record of earlier sign-ins: a reading begun before one is stale. */
  #historyWrites = 0;
  /** The reading of that record under way (null: none). */
  #historyReading: Promise<void> | null = null;
  /** Keeping the unknown of records a check let go, while under way (one at a time). */
  #keeping: Promise<boolean> | null = null;

  constructor({
    port,
    operations,
    stopped,
    bundle,
    from,
    method,
    hostId,
    ended,
  }: {
    readonly port: OperationsPort;
    readonly operations: HostOperations;
    readonly stopped: ScopedStopped;
    readonly bundle: string;
    readonly from: SignInOrigin["from"];
    readonly method: string | null;
    readonly hostId: () => string | null;
    readonly ended: () => void;
  }) {
    this.#port = port;
    this.#stopped = stopped;
    this.#bundle = bundle;
    this.#from = from;
    this.#method = method;
    // Never sent again: a request proved never accepted is the person's to ask anew.
    this.#tracker = new OperationTracker<SignInChange>(operations, {
      hostId,
      resend: false,
      keep: keptOf,
      changeOf: (held) => (held.endpoint === "credentials.sign_in" ? "sign_in" : held.endpoint === "credentials.sign_in_cleanup" ? "cleanup" : null),
      ended: () => {
        ended();
        void this.read();
      },
    });
    this.#state = { offer: { state: "reading" }, asked: this.#tracker.snapshot(), step: { state: "none" }, picked: null, choice: { state: "none" }, history: { state: "reading" }, kept: true, current: { state: "none" } };
    this.#tracker.subscribe(() => this.#moved());
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): CredentialSignInState => this.#state;

  get bundle(): string {
    return this.#bundle;
  }

  /** Where the request held here was asked from, as it was written down with it; with none held
   * (or one written before it said), this page's own. */
  get origin(): SignInOrigin {
    return originOf(this.#tracker.held()?.purpose) ?? { from: this.#from, bundle: this.#bundle };
  }

  /** The method this page signs in by: as asked, else as the bundle's credentials name it once
   * read ("" until then). */
  get method(): string {
    return this.#method ?? this.#resolved ?? "";
  }

  #set(change: Partial<CredentialSignInState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** The sign-in asked from here moved: its step read again where it says something new; a check
   * that let some record go has their unknown kept here as soon as it is seen. */
  #moved(): void {
    const asked = this.#tracker.snapshot();
    this.#set({ asked });
    if (letGoIn(asked)) void this.#keepLetGo();
    if (asked.step === "idle" || asked.step === "refused") this.#set({ step: { state: "none" }, picked: null, choice: { state: "none" } });
    if (asked.step !== "accepted" || asked.change !== "sign_in") return;
    const at = `${asked.operation.id}|${asked.operation.phase}`;
    if (STEP_PHASES.has(asked.operation.phase) && at !== this.#stepFor) {
      this.#stepFor = at;
      void this.readStep();
    }
  }

  /** The page is shown: a sign-in asked from here taken up, what the Host offers read. */
  open(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    this.#stepFor = null;
    this.#tracker.start();
    void this.readHistory();
    void this.read();
  }

  /** Read again what this device keeps of a sign-in whose tracking was stopped. */
  readHistory(): Promise<void> {
    const reading = this.#readHistory();
    this.#historyReading = reading;
    return reading.finally(() => {
      if (this.#historyReading === reading) this.#historyReading = null;
    });
  }

  async #readHistory(): Promise<void> {
    const signal = this.#leaving.signal;
    const writes = this.#historyWrites;
    this.#set({ history: { state: "reading" } });
    try {
      const stopped = await this.#stopped.get(STOPPED);
      // Written meanwhile: what this reading found is older than what is kept now.
      if (!signal.aborted && writes === this.#historyWrites) this.#set({ history: { state: "read", stopped } });
    } catch {
      if (!signal.aborted && writes === this.#historyWrites) this.#set({ history: { state: "failed" } });
    }
  }

  /** The variables the method fills: as the Host's offer says now, else as last read. */
  #namesNow(): readonly string[] {
    const offer = this.#state.offer;
    return offer.state === "read" && offer.fills !== null ? Object.values(offer.fills) : this.#names;
  }

  /** `stopped` written as this device's record of earlier sign-ins whose results stay unknown;
   * false where it could not be (`kept` false, nothing else changed). */
  async #keepUnknown(stopped: StoppedChange): Promise<boolean> {
    this.#historyWrites += 1;
    try {
      await this.#stopped.put(STOPPED, stopped);
    } catch {
      this.#set({ kept: false });
      return false;
    }
    this.#set({ history: { state: "read", stopped }, kept: true, current: { state: "none" } });
    return true;
  }

  /** This device's record of earlier sign-ins as read: what it holds (null: it holds none), read
   * to its end where it is still being read, and read again once where it could not be; `UNREAD`
   * where it still cannot be: never taken for one that holds nothing. */
  async #historyNow(): Promise<StoppedChange | null | typeof UNREAD> {
    for (let tries = 0; tries < 2; tries += 1) {
      const history = this.#state.history;
      if (history.state === "read") return history.stopped;
      const reading = this.#historyReading;
      await (history.state === "reading" && reading !== null ? reading : this.readHistory());
    }
    const history = this.#state.history;
    return history.state === "read" ? history.stopped : UNREAD;
  }

  /** The records a check let go merged into this device's record as read (its other records, the
   * credentials it names, when it began, kept as they are), written where that changes it. */
  async #keepLetGoNow(): Promise<boolean> {
    const earlier = await this.#historyNow();
    // Not read: nothing written over it, the end not let go; read again when it is retried.
    if (earlier === UNREAD) return false;
    const letGo = letGoOf(this.#state.asked);
    if (letGo.length === 0) return true;
    const records = [...(earlier?.records ?? [])];
    for (const one of letGo) if (!records.some((kept) => kept.operation === one.operation)) records.push(one);
    if (earlier !== null && this.#state.kept && records.length === (earlier.records ?? []).length) return true;
    const names = earlier !== null && earlier.names.length > 0 ? earlier.names : this.#namesNow();
    return this.#keepUnknown({ names, at: earlier?.at ?? Date.now(), records });
  }

  /** A check that let some record go (never confirmed): their unknown kept here before anything
   * lets that end go, asks another check or moves on, merged only into this device's record as
   * read to its end (one being read is waited for; one not readable is never written over). True
   * once kept (or nothing was let go); false where it could not be read or written, and then
   * nothing is let go or asked. */
  #keepLetGo(): Promise<boolean> {
    if (letGoOf(this.#state.asked).length === 0) return Promise.resolve(true);
    this.#keeping ??= this.#keepLetGoNow().finally(() => (this.#keeping = null));
    return this.#keeping;
  }

  /** The page left: the waiting stops, nothing canceled (the sign-in goes on on the Host). */
  leave(): void {
    this.#leaving.abort();
    this.#tracker.leave();
  }

  /** Read again what the Host offers, the variables the bundle would fill, and what is left. */
  async read(): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ offer: { state: "reading" } });
    try {
      const [offered, form] = await Promise.all([
        this.#port.operate((client, own) => client.signIns({ signal: own }), signal),
        this.#port.operate((client, own) => client.setupForm(this.#bundle, { signal: own }), signal),
      ]);
      if (signal.aborted) return;
      const wanted = this.#method ?? form.needs.find((need) => need.sign_in !== null && offered.methods.some((one) => one.method === need.sign_in?.method))?.sign_in?.method ?? null;
      this.#resolved = wanted;
      const method = offered.methods.find((one) => one.method === wanted) ?? null;
      const fills = method === null ? null : fillsOf(form.needs, method);
      if (fills !== null) this.#names = Object.values(fills);
      // Saved already: every variable it fills holds a value, as start reads it.
      const saved = fills !== null && Object.values(fills).every((name) => form.needs.some((need) => need.name === name && need.state === "set"));
      this.#set({ offer: { state: "read", method, fills, saved, pending: offered.pending, needs: form.needs, parts: form.parts } });
    } catch (error) {
      if (signal.aborted) return;
      const known = error instanceof HostError;
      this.#set({ offer: { state: "failed", code: known ? (error.detail.code ?? error.kind) : "unreachable", message: error instanceof Error ? error.message : String(error) } });
    }
  }

  /** Sign in, as the person asked: a new request, written down first, sent once; only once this
   * device's history is read and holds no sign-in stopped unknown (a new action confirmed first),
   * and no earlier sign-in has something left to look at first (`pending`). */
  async start(): Promise<void> {
    const offer = this.#state.offer;
    if (offer.state !== "read" || offer.method === null || !offer.method.available || offer.fills === null) return;
    if (offer.pending.length > 0 || this.#state.asked.step !== "idle") return;
    const history = this.#state.history;
    if (history.state !== "read" || history.stopped !== null) return;
    this.#set({ step: { state: "none" }, picked: null, choice: { state: "none" } });
    const asked = offer.method.method;
    await this.#tracker.ask("sign_in", () => ({ endpoint: "credentials.sign_in", body: { method: asked } }), purposeOf(this.origin));
  }

  /** The step of the sign-in under way, read again (the link, the account, the projects). */
  async readStep(): Promise<void> {
    const asked = this.#state.asked;
    if (asked.step !== "accepted" || asked.change !== "sign_in") return;
    const signal = this.#leaving.signal;
    const id = asked.operation.id;
    this.#set({ step: { state: "reading" } });
    try {
      const step = await this.#port.operate((client, own) => client.signInStep(id, { signal: own }), signal);
      if (!signal.aborted) this.#set({ step: { state: "read", step } });
    } catch (error) {
      if (signal.aborted) return;
      this.#set({ step: { state: "failed", code: error instanceof HostError ? (error.detail.code ?? error.kind) : "unreachable" } });
    }
  }

  /** A project picked (null: back to the list), to confirm before it is sent. */
  pick(project: string | null): void {
    this.#set({ picked: project, choice: { state: "none" } });
  }

  /** The project picked, sent as the person confirmed it: once; sent again, the same answers. */
  async choose(): Promise<void> {
    const asked = this.#state.asked;
    const picked = this.#state.picked;
    if (asked.step !== "accepted" || asked.change !== "sign_in" || picked === null) return;
    const signal = this.#leaving.signal;
    this.#set({ choice: { state: "sending" } });
    try {
      const step = await this.#port.operate((client, own) => client.chooseProject(asked.operation.id, picked, { signal: own }), signal);
      if (!signal.aborted) this.#set({ step: { state: "read", step }, choice: { state: "none" } });
    } catch (error) {
      if (signal.aborted) return;
      this.#set({ choice: { state: "failed", code: error instanceof HostError ? (error.detail.code ?? error.kind) : "unreachable" } });
    }
  }

  /** Ask the sign-in under way to stop: its session signed out, a key it made and did not keep
   * deleted, as the Host's end says. */
  cancel(): Promise<boolean> {
    return this.#tracker.cancel();
  }

  /** Read again a request not known: by its operation, else by its request ID; never sent again. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  /** The end shown let go here, for `then`: how it ended written down first, records a check let
   * go kept unknown next, then the request let go; true once let go. */
  async #letGo(then?: Then): Promise<boolean> {
    if (!(await this.#tracker.conclude(then))) return false;
    if (!(await this.#keepLetGo())) return false;
    await this.#tracker.done(then);
    return this.#tracker.snapshot().step === "idle";
  }

  /** Its end was shown: the request let go, what the Host offers read again; a check that let
   * some record go only once their unknown is kept here. */
  async done(): Promise<void> {
    await this.#letGo();
  }

  /** Its end, shown, let go here as the person asked to go on (this device's records alone); one
   * whose letting go could not be written, now or before the page was left, is written again for
   * what it was let go for then, nothing asked of the Host. Where it was asked from, once let go
   * (the page then returns there); null where it is not (kept, said so), or where it was let go
   * to clean up what it left (that cleanup asked now, the page staying on it). */
  async finish(): Promise<SignInOrigin | null> {
    const origin = this.origin; // As written down with the request, before it is let go
    const asked = this.#state.asked;
    const then: Then = asked.step === "storage" && asked.then === "cleanup" ? "cleanup" : "return";
    if (!(await this.#letGo(then))) return null;
    if (then === "return") return origin;
    await this.#cleanupLeft(origin);
    return null;
  }

  /** The unknown of records a check let go kept here again, as the person asked, where it could
   * not be the first time. */
  async keepLetGo(): Promise<void> {
    await this.#keepLetGo();
  }

  /** Stop tracking a sign-in no reading can tell any longer, as the person confirmed: nothing
   * canceled, signed out or deleted. Its unknown result is kept first (not kept: tracked still,
   * `kept` false); only then is the request let go. */
  async stopTracking(): Promise<void> {
    const asked = this.#state.asked;
    if (asked.step !== "unknown" || !asked.final) return;
    if (!(await this.#keepUnknown({ names: this.#namesNow(), at: Date.now() }))) return;
    await this.#tracker.done();
  }

  /** After tracking stopped: what the Host holds under the variables the method fills, read only:
   * those its record names (else as the offer last said), whether the offer is being read again
   * or not. */
  async readCurrent(): Promise<void> {
    const history = this.#state.history;
    const kept = history.state === "read" && history.stopped !== null ? history.stopped.names : [];
    const names = kept.length > 0 ? kept : this.#namesNow();
    if (names.length === 0) return;
    const signal = this.#leaving.signal;
    this.#set({ current: { state: "reading" } });
    try {
      const listed = await this.#port.operate((client, own) => client.credentials({ signal: own }), signal);
      if (signal.aborted) return;
      const complete = names.every((name) => listed.credentials.some((one) => one.name === name && one.source !== null));
      this.#set({ current: { state: "read", complete } });
    } catch {
      if (!signal.aborted) this.#set({ current: { state: "failed" } });
    }
  }

  /** A new action confirmed after one stopped unknown, once the Host's current credentials were
   * read: the earlier record let go here first (its result stays unknown on the Host's side).
   * True once let go. */
  async newAction(): Promise<boolean> {
    const history = this.#state.history;
    if (history.state !== "read" || history.stopped === null || this.#state.current.state !== "read") return false;
    this.#historyWrites += 1;
    try {
      await this.#stopped.put(STOPPED, null);
    } catch {
      this.#set({ kept: false });
      return false;
    }
    this.#set({ history: { state: "read", stopped: null }, kept: true, current: { state: "none" } });
    return true;
  }

  /** Clean up again what earlier sign-ins left, letting go only of those in `forget`, each one a
   * record the page shows (`pending`), as the person decided for it; any other is refused. */
  async cleanUp(forget: readonly string[] = []): Promise<void> {
    const offer = this.#state.offer;
    const shown = new Set(offer.state === "read" ? offer.pending.map((one) => one.operation) : []);
    if (!forget.every((operation) => shown.has(operation))) return;
    await this.#tracker.ask("cleanup", () => ({ endpoint: "credentials.sign_in_cleanup", body: { forget: [...forget] } }), purposeOf(this.origin));
  }

  /** Follow-up stopped for earlier sign-ins (what they left let go, never confirmed): their
   * unknown kept here first (not written: `kept` false, nothing else done); then the shown end
   * let go and the Host's current credentials read, in this one step, before any new action is
   * confirmed (CForgotten, then CCurrent or CReadOnly, then CNew). */
  async afterForgotten(): Promise<void> {
    const asked = this.#state.asked;
    const history = this.#state.history;
    const unknown = history.state === "read" && history.stopped !== null;
    if (asked.step !== "ended" || asked.change !== "cleanup" || !(letGoIn(asked) || unknown)) return;
    if (await this.#letGo()) await this.readCurrent();
  }

  /** What an ended request left, cleaned up again as the person asked (its session signed out, a
   * key it made checked; nothing signed in or made anew): its shown end let go first, and only
   * once that is written down here is the cleanup asked, a request of its own. */
  async retryCleanup(): Promise<void> {
    if (this.#state.asked.step !== "ended") return;
    const origin = this.origin; // As the ended one was asked, before it is let go
    if (!(await this.#letGo("cleanup"))) return; // Not let go: kept, said; nothing asked
    await this.#cleanupLeft(origin);
  }

  #cleanupLeft(origin: SignInOrigin): Promise<void> {
    return this.#tracker.ask("cleanup", () => ({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } }), purposeOf(origin));
  }
}

/** How signing in stands for a Setup's credentials step: being read (`checking`); what the Host
 * offers or this device's record not read (`unread`: read again, or leave); something to look at
 * first (`attention`: a request held, this device's record keeping a result unknown or not kept,
 * an earlier sign-in left something); offered, nothing saved yet
 * (`none`) or credentials saved already (`saved`: saved, never "signed in"); not offered on this
 * Host, the details typed only (`manual`); or no sign-in fills this bundle's credentials
 * (`absent`). Only `none` and `saved` offer connecting: nothing else is taken for "not set up". */
export type SignInEntry = "checking" | "unread" | "attention" | "none" | "saved" | "manual" | "absent";

export function signInEntry(state: CredentialSignInState): SignInEntry {
  const { asked, offer, history } = state;
  if (asked.step === "reading") return "checking";
  if (asked.step !== "idle") return "attention";
  if (offer.state === "reading" || history.state === "reading") return "checking";
  if (offer.state === "failed" || history.state === "failed") return "unread";
  if (history.state !== "read" || history.stopped !== null || !state.kept) return "attention";
  if (offer.pending.length > 0) return "attention";
  if (offer.method === null) return "absent";
  if (!offer.method.available || offer.fills === null) return "manual";
  return offer.saved ? "saved" : "none";
}

/** How a sign-in asked from here ended, as its operation says (null: not ended). */
export function signInEnded(asked: TrackedState<SignInChange>): { readonly state: string; readonly code: string | null; readonly result: Readonly<Record<string, unknown>> | null } | null {
  const state = endedAs(asked);
  if (state === null || asked.step !== "ended") return null;
  const operation = asked.operation;
  return { state, code: operation?.error?.code ?? asked.summary?.error?.code ?? null, result: (operation?.result as Readonly<Record<string, unknown>> | null | undefined) ?? null };
}

/** The sign-in `method` filling `bundle`'s credentials on a saved Host, over its own connection,
 * asked from `from` (a first Setup's credentials step, or the credentials page). */
export function credentialSignIn(entry: HostEntry, bundle: string, method: string | null, from: SignInOrigin["from"], { connections, hostOperations, drafts }: Pick<AppServices, "connections" | "hostOperations" | "drafts">): CredentialSignIn {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const persistence = entry.credential.persistence ?? "remembered";
  return new CredentialSignIn({
    port,
    operations: hostOperations(port, entry.id, persistence),
    stopped: drafts.stopped(entry.id, persistence),
    bundle,
    from,
    method,
    hostId: () => entry.identity.hostId,
    ended: () => supervisor().refresh(),
  });
}
