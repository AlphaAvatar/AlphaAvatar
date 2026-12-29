/**
 * A Host's credentials in Setup: what a bundle's parts read (the form's `needs`: each variable,
 * what reads it, whether it is set and where from) and what the Host stores (`GET
 * /api/credentials`, names alone), and each change the person confirms written on that Host
 * (`credentials.write`): asked once, written down first, taken up again after a restart, never
 * sent again blindly (`OperationTracker`). Values are typed here and sent once; none is ever read
 * back, shown or kept in this App's records.
 *
 * - **One write at a time, the Host's.** The Host's credentials are one for all its bundles: a
 *   write asked from any bundle's page is taken up on each, and none is asked over one not known.
 * - **Ended as the Host says.** A write ends as the Host tells it, whole or as it keeps it without
 *   its result; told saved, the Host's credentials are read again. A saved key says nothing of
 *   whether its service works: the configuration is checked apart.
 * - **Not known, never guessed.** Lost, it is read back by its request ID as long as the Host can
 *   tell; once no reading can, the person may stop tracking it: nothing is canceled or sent again,
 *   and its result stays unknown here, kept (`stopped`), until a new change is confirmed after the
 *   Host's current credentials were read again, or the person keeps the key as it now is (a key
 *   there proves nothing of the earlier write). Stopped, the Host's credentials are read again
 *   before anything new; while they cannot be read, nothing is written.
 * - **A confirmation holds for the key as it was read.** What the person is adding, replacing or
 *   removing (`edit`) is kept here, over the key's source and state as read (`basis`): read again
 *   with either changed, it is set aside for good (`setAside`), as it is once a change is stopped,
 *   the key kept, or a write asked; nothing typed or confirmed before comes back.
 */
import { HostError, type Credentials, type SetupForm } from "../../../../../protocol";
import type { AppServices } from "../../../../runtime";
import type { HostEntry } from "../../../host-registry";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { endedAs, OperationTracker, type TrackedState } from "../../operations/operation-tracker";
import type { ScopedStopped, StoppedChange } from "../edit/drafts";

export type CredentialNeed = SetupForm["needs"][number];

/** A need's source and state as read: what a confirmation over it holds for ("gone": no longer
 * read). */
export function basisOf(need: CredentialNeed | undefined): string {
  return need === undefined ? "gone" : `${need.source ?? ""}|${need.state}|${need.stored}`;
}

/** What the person is doing before anything is sent, over the key `name` as read (`basis`):
 * typing a key to add (`add`) and confirming it (`typed`), managing a saved one (`manage`, a new
 * value typed) and confirming its replacement (`replace`) or removal (`delete`), keeping it
 * (`kept`), and after a change stopped unknown, the key as the Host holds it now (`current`,
 * `empty`) and the confirmation to change it anew (`confirm`). */
export type CredentialEdit =
  | { readonly kind: "add" | "typed" | "manage" | "replace"; readonly name: string; readonly value: string; readonly basis: string }
  | { readonly kind: "kept" | "delete" | "confirm" | "current" | "empty"; readonly name: string; readonly basis: string };

/** What was read: the bundle's needs and the Host's credentials, or why not. */
export type CredentialsRead =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly needs: readonly CredentialNeed[]; readonly credentials: Credentials; readonly at: number }
  | { readonly state: "failed"; readonly code: string; readonly message: string };

export interface HostCredentialsState {
  readonly read: CredentialsRead;
  /** The write asked from here (or from another bundle's page of this Host), as the Host answers it. */
  readonly asked: TrackedState<"write">;
  /** A write whose tracking was stopped with its result unknown (null: none), kept until a new
   * change is confirmed; `kept` false where this device could not keep or read it. */
  readonly stopped: StoppedChange | null;
  readonly kept: boolean;
  /** What the person is doing, before anything is sent (null: the list). */
  readonly edit: CredentialEdit | null;
  /** An edit set aside as the key was read again changed: said once, until the next edit. */
  readonly setAside: boolean;
  /** What the write asked from here did, for its end to say (null: none, or taken up). */
  readonly wrote: "add" | "replace" | "remove" | null;
}

/** What `asked` wrote, as the Host's operation names it (null: not known from it). */
export function writtenOf(asked: TrackedState<"write">): { readonly set: readonly string[]; readonly remove: readonly string[] } | null {
  const operation = asked.step === "accepted" || asked.step === "ended" ? asked.operation : null;
  const target = operation?.target as { readonly set?: unknown; readonly remove?: unknown } | undefined;
  if (target === undefined || !Array.isArray(target.set) || !Array.isArray(target.remove)) return null;
  return { set: target.set as string[], remove: target.remove as string[] };
}

export class HostCredentials {
  readonly #port: OperationsPort;
  readonly #tracker: OperationTracker<"write">;
  readonly #stopped: ScopedStopped;
  readonly #bundle: string;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: HostCredentialsState;
  #leaving = new AbortController();

  /** The credentials `bundle` of the Host `hostId` reads, over `port`; what it asks kept by
   * `operations`; what it stopped tracking by `stopped`; `ended`: what a write changed is to be
   * read again. */
  constructor({
    port,
    operations,
    stopped,
    bundle,
    hostId,
    ended,
    now = Date.now,
  }: {
    readonly port: OperationsPort;
    readonly operations: HostOperations;
    readonly stopped: ScopedStopped;
    readonly bundle: string;
    readonly hostId: () => string | null;
    readonly ended: () => void;
    readonly now?: () => number;
  }) {
    this.#port = port;
    this.#stopped = stopped;
    this.#bundle = bundle;
    this.#now = now;
    this.#tracker = new OperationTracker<"write">(operations, {
      hostId,
      changeOf: (held) => (held.endpoint === "credentials.write" ? "write" : null),
      ended: () => {
        ended();
        if (endedAs(this.#tracker.snapshot()) === "succeeded") void this.read();
      },
    });
    this.#state = { read: { state: "reading" }, asked: this.#tracker.snapshot(), stopped: null, kept: true, edit: null, setAside: false, wrote: null };
    this.#tracker.subscribe(() => this.#set({ asked: this.#tracker.snapshot() }));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): HostCredentialsState => this.#state;

  get bundle(): string {
    return this.#bundle;
  }

  #set(change: Partial<HostCredentialsState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** The page is shown: a write asked from here taken up, what was stopped read, the needs and
   * the Host's credentials read. */
  open(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    this.#tracker.start();
    void this.#stopped.get("credentials").then(
      (stopped) => this.#set({ stopped }),
      () => this.#set({ kept: false }),
    );
    void this.read();
  }

  /** The page left: the waiting stops, nothing canceled. */
  leave(): void {
    this.#leaving.abort();
    this.#tracker.leave();
  }

  /** Read the bundle's needs (its form, as start reads it) and the Host's credentials again. */
  async read(): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ read: { state: "reading" } });
    try {
      const [form, credentials] = await Promise.all([
        this.#port.operate((client, own) => client.setupForm(this.#bundle, { signal: own }), signal),
        this.#port.operate((client, own) => client.credentials({ signal: own }), signal),
      ]);
      if (signal.aborted) return;
      // An edit over a key now read with another source or state is set aside, never shown again.
      const edit = this.#state.edit;
      const moved = edit !== null && basisOf(form.needs.find((one) => one.name === edit.name)) !== edit.basis;
      this.#set({ read: { state: "read", needs: form.needs, credentials, at: this.#now() }, ...(moved ? { edit: null, setAside: true } : {}) });
    } catch (error) {
      if (signal.aborted) return;
      const known = error instanceof HostError;
      this.#set({ read: { state: "failed", code: known ? (error.detail.code ?? error.kind) : "unreachable", message: error instanceof Error ? error.message : String(error) } });
    }
  }

  /** The person moves on to `edit` (null: back to the list), over the key as read now. */
  edit(edit: CredentialEdit | null): void {
    this.#set({ edit, setAside: false });
  }

  /** Store `set` (names to values) and remove `remove` on the Host, as the person confirmed:
   * written down first, then sent once; what was typed is let go as it is asked. A change kept as
   * stopped goes: this is a new one. */
  async write(set: Readonly<Record<string, string>>, remove: readonly string[]): Promise<void> {
    if (Object.keys(set).length === 0 && remove.length === 0) return;
    const wrote = Object.keys(set).length === 0 ? "remove" : this.#state.edit?.kind === "replace" ? "replace" : "add";
    this.#set({ edit: null, setAside: false, wrote });
    if (this.#state.stopped !== null) {
      await this.#stopped.put("credentials", null).catch(() => undefined);
      this.#set({ stopped: null });
    }
    await this.#tracker.ask("write", () => ({ endpoint: "credentials.write", body: { set: { ...set }, remove: [...remove] } }));
  }

  /** Read again a write not known: by its operation, else by its request ID; never sent again. */
  check(): Promise<void> {
    return this.#tracker.check();
  }

  /** Its end was shown: let it go, back to the list, the credentials read again. */
  async done(): Promise<void> {
    this.#set({ edit: null, wrote: null });
    await this.#tracker.done();
    if (this.#tracker.snapshot().step === "idle") await this.read();
  }

  /** Stop tracking a write no reading can tell any longer: nothing canceled or sent again; its
   * result kept as unknown here, until a new change. */
  async stop(): Promise<void> {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "unknown" || !asked.final) return;
    const names = writtenOf(asked) ?? { set: [], remove: [] };
    const stopped = { names: [...names.set, ...names.remove], at: this.#now() };
    // Nothing typed or confirmed before the stop comes back: the Host is read, then a new change.
    this.#set({ edit: null, setAside: false, wrote: null });
    try {
      await this.#stopped.put("credentials", stopped);
      this.#set({ stopped, kept: true });
    } catch {
      this.#set({ stopped, kept: false });
    }
    await this.#tracker.done();
    await this.read();
  }

  /** The key as the Host holds it now kept, as the person chose after a change stopped unknown:
   * the earlier change is let go, nothing written. */
  async keep(): Promise<void> {
    this.#set({ edit: null, setAside: false });
    if (this.#state.stopped === null) return;
    try {
      await this.#stopped.put("credentials", null);
      this.#set({ stopped: null, kept: true });
    } catch {
      this.#set({ kept: false });
    }
  }
}

/** The credentials of `bundle` of a saved Host: over its own connection, what it asks kept under
 * its entry (its bodies as its credential is kept). */
export function hostCredentials(entry: HostEntry, bundle: string, { connections, hostOperations, drafts }: Pick<AppServices, "connections" | "hostOperations" | "drafts">): HostCredentials {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const persistence = entry.credential.persistence ?? "remembered";
  return new HostCredentials({
    port,
    operations: hostOperations(port, entry.id, persistence),
    stopped: drafts.stopped(entry.id, persistence),
    bundle,
    hostId: () => entry.identity.hostId,
    ended: () => supervisor().refresh(),
  });
}
