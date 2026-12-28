import type { SecretPersistence } from "../../../../../platform/storage";
import { HostRegistryError, type BorrowedRegistry, type MovedCredential } from "../../../host-registry";

export type { SecretPersistence };

/**
 * Where a Host's save-mode move stands (Figma O42–O47), one per saved Host:
 * - `moving`: the new copy being written and read back, then named by the record (O43);
 * - `failed`: not moved, the earlier copy still the one used (O44; `retry` moves again):
 *   `reason`, the new copy not written and read back (`not_saved`), or this device's record still
 *   naming the earlier copy once read (`kept`);
 * - `unknown`: whether the record names the new copy cannot be told yet (O45; `check` reads it);
 * - `checking`: reading which copy the record names, and removing the other (O45, O47);
 * - `moved`: the new copy is the one used, read there; `cleanup` says whether the earlier one was
 *   removed (O46, or O47 with `check` to remove it again);
 * - `missing`: no copy of the credential is on this device now (the Host refused it and it was
 *   removed, say): nothing was moved, and there is nothing to use.
 * `move` is this attempt's ID, said on the page; `to`, the way asked for.
 */
export type SaveModeStep =
  | { readonly step: "idle" }
  | { readonly step: "moving" | "unknown" | "checking" | "missing"; readonly move: string; readonly to: SecretPersistence }
  | { readonly step: "failed"; readonly move: string; readonly to: SecretPersistence; readonly reason: "not_saved" | "kept" }
  | { readonly step: "moved"; readonly move: string; readonly to: SecretPersistence; readonly cleanup: "done" | "incomplete" };

const IDLE: SaveModeStep = { step: "idle" };

export type BorrowedSaveModes = Pick<SaveModes, "of" | "subscribe" | "move" | "check" | "dismiss">;

/**
 * Save-mode moves of the saved Hosts' credentials, within this origin's store, kept apart from
 * any page: a page that leaves and comes back finds its move as it stands. One move per Host at
 * a time; the registry's lock orders it against every other change (another tab's too). Moving
 * sends nothing to a Host, makes no pairing and changes no Host's grant. A restart needs nothing
 * of this: the record names the copy in use, and loading removes the other.
 */
export class SaveModes {
  readonly #registry: BorrowedRegistry;
  readonly #newId: () => string;
  readonly #steps = new Map<string, SaveModeStep>();
  readonly #listeners = new Set<() => void>();

  constructor({ registry, newId }: { readonly registry: BorrowedRegistry; readonly newId: () => string }) {
    this.#registry = registry;
    this.#newId = newId;
  }

  of = (id: string): SaveModeStep => this.#steps.get(id) ?? IDLE;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(id: string, step: SaveModeStep): void {
    if (step.step === "idle") this.#steps.delete(id);
    else this.#steps.set(id, step);
    this.#listeners.forEach((listener) => listener());
  }

  /** What the record names decides, once the copy it names is there: storage that cannot say
   * whether it is keeps the move not known (checked again), never taken for either. */
  #settledAs(id: string, move: string, to: SecretPersistence, moved: MovedCredential): void {
    const { state } = moved.entry.credential;
    if (state === "unknown") this.#set(id, { step: "unknown", move, to });
    else if (state === "none" || moved.named === null) this.#set(id, { step: "missing", move, to });
    else if (moved.named === to) this.#set(id, { step: "moved", move, to, cleanup: moved.cleanup });
    else this.#set(id, { step: "failed", move, to, reason: "kept" });
  }

  /** Move `id`'s credential to be kept `to` (again, after a failure: a new attempt). */
  move = async (id: string, to: SecretPersistence): Promise<void> => {
    const current = this.of(id);
    if (current.step === "moving" || current.step === "checking") return;
    const move = this.#newId().slice(0, 8);
    this.#set(id, { step: "moving", move, to });
    try {
      this.#settledAs(id, move, to, await this.#registry.moveCredential(id, to));
    } catch (error) {
      if (error instanceof HostRegistryError && error.outcome === "unknown") this.#set(id, { step: "unknown", move, to });
      // No credential of the Host here to move (the Host refused it and it was removed, say).
      else if (error instanceof HostRegistryError && error.kind === "not_found") this.#set(id, { step: "missing", move, to });
      else this.#set(id, { step: "failed", move, to, reason: "not_saved" });
    }
  };

  /** Read which copy the record names, and remove the other (`unknown`, or `moved` whose earlier
   * copy stayed): the same move, settled; never moved again. Unreadable, it stays as it was. */
  check = async (id: string): Promise<void> => {
    const current = this.of(id);
    if (current.step !== "unknown" && !(current.step === "moved" && current.cleanup === "incomplete")) return;
    const { move, to } = current;
    this.#set(id, { step: "checking", move, to });
    try {
      this.#settledAs(id, move, to, await this.#registry.settleMove(id));
    } catch {
      this.#set(id, current);
    }
  };

  /** Done with what the page showed (Continue, Finish, Keep current mode): back to none, unless
   * something is still under way or not known. */
  dismiss = (id: string): void => {
    const current = this.of(id);
    if (current.step === "failed" || current.step === "moved" || current.step === "missing") this.#set(id, IDLE);
  };
}
