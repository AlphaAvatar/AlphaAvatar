/**
 * A bundle's credentials filled by signing in to their service on the chosen Host
 * (`credentials.sign_in`), as the Host offers it (each method, the service's name and the
 * variables it fills, `credentials.sign_ins`): the Host signs in in a temporary home of its own; the person approves on
 * this device, at the page its step gives this device alone; chooses the project here, then
 * confirms what is saved where; and the Host writes the server, key and secret in one commit and
 * signs its temporary session out. Nothing secret reaches this App: no key, no secret, no session.
 *
 * - **Asked once, its own request.** Written down first, then sent once, and taken up again after
 *   the page is left or the App restarts (`OperationTracker`); a request whose answer was lost is
 *   read back, never sent again. Each sign-in is a new request, as the person asks.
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
import { HostError, type SetupForm, type SignInMethod, type SignInStep, type SignIns } from "../../../../../protocol";
import type { AppServices } from "../../../../runtime";
import type { HostEntry } from "../../../host-registry";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import type { ScopedStopped, StoppedChange } from "../edit/drafts";

/** What a sign-in asked from here is: the sign-in, or a cleanup of what earlier ones left. */
export type SignInChange = "sign_in" | "cleanup";

/** What was read before anything is asked: the method as the Host offers it, the variables it
 * would fill (by role, from the bundle's needs), and what earlier sign-ins left. */
export type SignInOffer =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly method: SignInMethod | null; readonly fills: Readonly<Record<string, string>> | null; readonly saved: boolean; readonly pending: SignIns["pending"] }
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

/** The variables `method` fills (as the Host says it does), where this bundle reads every one
 * of them (null: it does not, so this sign-in is not this bundle's). */
export function fillsOf(needs: SetupForm["needs"], method: SignInMethod): Readonly<Record<string, string>> | null {
  const read = new Set(needs.map((need) => need.name));
  return Object.values(method.fills).every((name) => read.has(name)) ? method.fills : null;
}

/** The phase a step is read again at: where it says something new (the link, the projects). */
const STEP_PHASES = new Set(["signing_in", "choosing"]);

export class CredentialSignIn {
  readonly #port: OperationsPort;
  readonly #tracker: OperationTracker<SignInChange>;
  readonly #stopped: ScopedStopped;
  readonly #bundle: string;
  readonly #method: string;
  readonly #listeners = new Set<() => void>();
  #state: CredentialSignInState;
  #leaving = new AbortController();
  /** The operation and phase its step was last read for. */
  #stepFor: string | null = null;

  constructor({
    port,
    operations,
    stopped,
    bundle,
    method,
    hostId,
    ended,
  }: {
    readonly port: OperationsPort;
    readonly operations: HostOperations;
    readonly stopped: ScopedStopped;
    readonly bundle: string;
    readonly method: string;
    readonly hostId: () => string | null;
    readonly ended: () => void;
  }) {
    this.#port = port;
    this.#stopped = stopped;
    this.#bundle = bundle;
    this.#method = method;
    this.#tracker = new OperationTracker<SignInChange>(operations, {
      hostId,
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

  get method(): string {
    return this.#method;
  }

  #set(change: Partial<CredentialSignInState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** The sign-in asked from here moved: its step read again where it says something new. */
  #moved(): void {
    const asked = this.#tracker.snapshot();
    this.#set({ asked });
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
  async readHistory(): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ history: { state: "reading" } });
    try {
      const stopped = await this.#stopped.get(STOPPED);
      if (!signal.aborted) this.#set({ history: { state: "read", stopped } });
    } catch {
      if (!signal.aborted) this.#set({ history: { state: "failed" } });
    }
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
      const method = offered.methods.find((one) => one.method === this.#method) ?? null;
      const fills = method === null ? null : fillsOf(form.needs, method);
      // Saved already: every variable it fills holds a value, as start reads it.
      const saved = fills !== null && Object.values(fills).every((name) => form.needs.some((need) => need.name === name && need.state === "set"));
      this.#set({ offer: { state: "read", method, fills, saved, pending: offered.pending } });
    } catch (error) {
      if (signal.aborted) return;
      const known = error instanceof HostError;
      this.#set({ offer: { state: "failed", code: known ? (error.detail.code ?? error.kind) : "unreachable", message: error instanceof Error ? error.message : String(error) } });
    }
  }

  /** Sign in, as the person asked: a new request, written down first, sent once; only once this
   * device's history is read and holds no sign-in stopped unknown (a new action confirmed first). */
  async start(): Promise<void> {
    const offer = this.#state.offer;
    if (offer.state !== "read" || offer.method === null || !offer.method.available || offer.fills === null) return;
    const history = this.#state.history;
    if (history.state !== "read" || history.stopped !== null) return;
    this.#set({ step: { state: "none" }, picked: null, choice: { state: "none" } });
    await this.#tracker.ask("sign_in", () => ({ endpoint: "credentials.sign_in", body: { method: this.#method } }));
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

  /** Its end was shown: the request let go, what the Host offers read again. */
  done(): Promise<void> {
    return this.#tracker.done();
  }

  /** Stop tracking a sign-in no reading can tell any longer, as the person confirmed: nothing
   * canceled, signed out or deleted. Its unknown result is kept first (not kept: tracked still,
   * `kept` false); only then is the request let go. */
  async stopTracking(): Promise<void> {
    const asked = this.#state.asked;
    if (asked.step !== "unknown" || !asked.final) return;
    const offer = this.#state.offer;
    const names = offer.state === "read" && offer.fills !== null ? Object.values(offer.fills) : [];
    const stopped: StoppedChange = { names, at: Date.now() };
    try {
      await this.#stopped.put(STOPPED, stopped);
    } catch {
      return this.#set({ kept: false });
    }
    this.#set({ history: { state: "read", stopped }, kept: true, current: { state: "none" } });
    await this.#tracker.done();
  }

  /** After tracking stopped: what the Host holds under the variables the method fills, read only. */
  async readCurrent(): Promise<void> {
    const offer = this.#state.offer;
    if (offer.state !== "read" || offer.fills === null) return;
    const signal = this.#leaving.signal;
    const names = Object.values(offer.fills);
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
    await this.#tracker.ask("cleanup", () => ({ endpoint: "credentials.sign_in_cleanup", body: { forget: [...forget] } }));
  }

  /** Follow-up stopped for earlier sign-ins (what they left let go, never confirmed): kept here
   * as an earlier operation whose results stay unknown, written first (not written: `kept` false,
   * nothing else done); then the shown end let go and the Host's current credentials read, before
   * any new action is confirmed (CForgotten, then CCurrent or CReadOnly, then CNew). */
  async afterForgotten(): Promise<void> {
    const asked = this.#state.asked;
    if (asked.step !== "ended" || asked.change !== "cleanup") return;
    const offer = this.#state.offer;
    const names = offer.state === "read" && offer.fills !== null ? Object.values(offer.fills) : [];
    const stopped: StoppedChange = { names, at: Date.now() };
    try {
      await this.#stopped.put(STOPPED, stopped);
    } catch {
      return this.#set({ kept: false });
    }
    this.#set({ history: { state: "read", stopped }, kept: true, current: { state: "none" } });
    await this.#tracker.done();
    if (this.#tracker.snapshot().step === "idle") await this.readCurrent();
  }

  /** What an ended request left, cleaned up again as the person asked (its session signed out, a
   * key it made checked; nothing signed in or made anew): its shown end let go first, and only
   * once that is written down here is the cleanup asked, a request of its own. */
  async retryCleanup(): Promise<void> {
    if (this.#state.asked.step !== "ended") return;
    await this.#tracker.done();
    if (this.#tracker.snapshot().step !== "idle") return; // Not let go: kept, said; nothing asked
    await this.#tracker.ask("cleanup", () => ({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } }));
  }
}

/** How a sign-in asked from here ended, as its operation says (null: not ended). */
export function signInEnded(asked: TrackedState<SignInChange>): { readonly state: string; readonly code: string | null; readonly result: Readonly<Record<string, unknown>> | null } | null {
  const state = endedAs(asked);
  if (state === null || asked.step !== "ended") return null;
  const operation = asked.operation;
  return { state, code: operation?.error?.code ?? asked.summary?.error?.code ?? null, result: (operation?.result as Readonly<Record<string, unknown>> | null | undefined) ?? null };
}

/** The sign-in `method` filling `bundle`'s credentials on a saved Host, over its own connection. */
export function credentialSignIn(entry: HostEntry, bundle: string, method: string, { connections, hostOperations, drafts }: Pick<AppServices, "connections" | "hostOperations" | "drafts">): CredentialSignIn {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const persistence = entry.credential.persistence ?? "remembered";
  return new CredentialSignIn({
    port,
    operations: hostOperations(port, entry.id, persistence),
    stopped: drafts.stopped(entry.id, persistence),
    bundle,
    method,
    hostId: () => entry.identity.hostId,
    ended: () => supervisor().refresh(),
  });
}
