/**
 * A configuration file's own text in Setup (`GET` and `PUT /api/configs/{kind}/{name}`): the
 * advanced way to edit what the form cannot, or what the Host refused to save from it. Read as
 * the Host shows it, credentials masked; editable only where the Host says the text shown is the
 * file's (`editable`): one holding a credential's value, masked, is never saved from here, nor is
 * a text built from it. Saved as an operation (`config.write`) over the revision it was read at,
 * through `OperationTracker`: written down first, taken up again after a restart, never sent again
 * blindly; a file saved meanwhile refuses it, its text to be read again.
 */
import { HostError, type ConfigText } from "../../../../../protocol";
import type { HeldOperation } from "../../operations/held-operations";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostEntry } from "../../../host-registry";
import type { AppServices } from "../../../../runtime";
import { OperationTracker, type TrackedState } from "../../operations/operation-tracker";

export type FileKind = ConfigText["kind"];

/** The file as last read: being read, read, or why not (`config_not_yaml`'s line and revision
 * in `details`; `unreachable`: no answer). */
export type TextRead =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly file: ConfigText; readonly at: number }
  | { readonly state: "failed"; readonly code: string; readonly details: unknown; readonly message: string };

export interface OriginalFileState {
  readonly read: TextRead;
  /** The text as edited here (null: not edited). Kept on this page alone. */
  readonly edited: string | null;
  readonly asked: TrackedState<"write">;
}

/** A configuration file's name in the home (`configs/profiles/a/b/c.yaml`, as a check locates a
 * setting) as the API names it: its kind and name; null for another path. */
export function fileNamed(file: string): { readonly kind: FileKind; readonly name: string } | null {
  const found = /^(?:configs\/)?(bundles|profiles)\/(.+?)(?:\.ya?ml)?$/.exec(file);
  return found === null ? null : { kind: found[1] as FileKind, name: found[2]! };
}

export class OriginalFile {
  readonly #port: OperationsPort;
  readonly #tracker: OperationTracker<"write">;
  readonly #kind: FileKind;
  readonly #name: string;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: OriginalFileState;
  #leaving = new AbortController();

  constructor({
    port,
    operations,
    kind,
    name,
    hostId,
    ended,
    now = Date.now,
  }: {
    readonly port: OperationsPort;
    readonly operations: HostOperations;
    readonly kind: FileKind;
    readonly name: string;
    readonly hostId: () => string | null;
    readonly ended: () => void;
    readonly now?: () => number;
  }) {
    this.#port = port;
    this.#kind = kind;
    this.#name = name;
    this.#now = now;
    const changeOf = (held: HeldOperation) => (held.endpoint === "configs.write" && held.params?.["kind"] === kind && held.params?.["name"] === name ? "write" : null);
    this.#tracker = new OperationTracker<"write">(operations, {
      hostId,
      changeOf,
      ended: () => {
        ended();
        const asked = this.#tracker.snapshot();
        if (asked.step === "ended" && asked.operation?.state === "succeeded") this.#set({ edited: null });
        if (asked.step === "ended") void this.read();
      },
    });
    this.#state = { read: { state: "reading" }, edited: null, asked: this.#tracker.snapshot() };
    this.#tracker.subscribe(() => this.#set({ asked: this.#tracker.snapshot() }));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): OriginalFileState => this.#state;

  #set(change: Partial<OriginalFileState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** The page is shown: a write asked from here taken up, the file read. */
  open(): void {
    if (this.#leaving.signal.aborted) this.#leaving = new AbortController();
    this.#tracker.start();
    void this.read();
  }

  /** The page left: the waiting stops, nothing canceled. */
  leave(): void {
    this.#leaving.abort();
    this.#tracker.leave();
  }

  /** Read the file as the Host shows it now. */
  async read(): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ read: { state: "reading" } });
    try {
      const file = await this.#port.operate((client, own) => client.readConfig(this.#kind, this.#name, { signal: own }), signal);
      if (!signal.aborted) this.#set({ read: { state: "read", file, at: this.#now() } });
    } catch (error) {
      if (signal.aborted) return;
      const known = error instanceof HostError;
      this.#set({
        read: {
          state: "failed",
          code: known ? (error.detail.code ?? error.kind) : "unreachable",
          details: known ? (error.detail.details ?? null) : null,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  /** The text as edited (back to the file's: not edited). */
  edit(text: string): void {
    const read = this.#state.read;
    this.#set({ edited: read.state === "read" && read.file.text === text ? null : text });
  }

  /** Save the text edited, over the revision read: only a file the Host says is shown as it is. */
  save(): Promise<void> {
    const read = this.#state.read;
    const text = this.#state.edited;
    if (read.state !== "read" || !read.file.editable || text === null) return Promise.resolve();
    const body = { text, base_revision: read.file.revision };
    return this.#tracker.ask("write", () => ({ endpoint: "configs.write", params: { kind: this.#kind, name: this.#name }, body }));
  }

  /** Read again a write not known, or not followed: never asked anew. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  /** The write's end was shown, or no reading can tell: let it go, the file read again. */
  async done(): Promise<void> {
    await this.#tracker.done();
    if (this.#tracker.snapshot().step === "idle") await this.read();
  }
}

/** A saved Host's file `kind`/`name`: over its own connection, a write kept under its entry. */
export function originalFile(entry: HostEntry, kind: FileKind, name: string, { connections, hostOperations }: Pick<AppServices, "connections" | "hostOperations">): OriginalFile {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const operations = hostOperations(port, entry.id, entry.credential.persistence ?? "remembered");
  return new OriginalFile({ port, operations, kind, name, hostId: () => entry.identity.hostId, ended: () => supervisor().refresh() });
}
