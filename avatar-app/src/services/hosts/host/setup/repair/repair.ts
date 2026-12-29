/**
 * Repairing a configuration after an update (Setup): how the Host says its last upgrade ended
 * (`GET /api/setup/upgrade`), and each bundle checked again as start would load it, `config
 * check` asked as an operation through `OperationTracker` (taken up again after a restart, never
 * sent again blindly). The Host's evidence alone decides: an upgrade updated with bundles to
 * repair, pending until the configuration is repaired and the same command runs again on the
 * Host, failed or stopped with what stays installed; a bundle passes only once its check says
 * so, never for want of one. Nothing here migrates, writes or guesses a setting: each setting at
 * fault is located (bundle, section and part, file, line) for the form or the file's text to
 * repair.
 */
import { HostError, type LastUpgrade, type OperationView, type UpgradeProblem } from "../../../../../protocol";
import type { HeldOperation } from "../../operations/held-operations";
import type { HostOperations, OperationsPort } from "../../operations/host-operations";
import { supervisorPort } from "../../avatar/avatar-control";
import type { HostEntry } from "../../../host-registry";
import type { AppServices } from "../../../../runtime";
import { OperationTracker, type TrackedState } from "../../operations/operation-tracker";

/** How the last upgrade ended as last read (null: none is kept, or the Host runs from no
 * installed package); `problem`, what it keeps is no outcome. */
export type UpgradeRead =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly upgrade: LastUpgrade | null; readonly problem: string | null; readonly at: number }
  | { readonly state: "failed"; readonly code: string; readonly message: string };

/** A bundle as its last check here said it: passed, refused with its settings at fault, or not
 * told (what ended the check). */
export type BundleCheck =
  | { readonly state: "passed" }
  | { readonly state: "refused"; readonly problems: readonly UpgradeProblem[]; readonly detail: string | null }
  | { readonly state: "untold"; readonly detail: string };

export interface RepairState {
  readonly upgrade: UpgradeRead;
  /** Each bundle's check asked from here, by its name, as its operation ended. */
  readonly checks: Readonly<Record<string, BundleCheck>>;
  readonly asked: TrackedState<"check">;
}

/** What a `config check` operation's result says of its bundle. */
export function checkOf(operation: OperationView): BundleCheck {
  if (operation.state !== "succeeded") return { state: "untold", detail: operation.error?.message ?? operation.state };
  const result = (operation.result ?? {}) as { readonly check?: { readonly valid?: boolean; readonly error?: Record<string, unknown> } };
  const check = result.check ?? {};
  if (check.valid === true) return { state: "passed" };
  const error = check.error ?? {};
  const keys = ["location", "problem", "section", "part", "file", "line"] as const;
  const origins = (Array.isArray(error["origins"]) ? error["origins"] : []) as Record<string, unknown>[];
  const problems = origins.map((origin) => Object.fromEntries(keys.map((key) => [key, origin[key] ?? null])) as unknown as UpgradeProblem);
  const detail = typeof error["diagnostic"] === "string" ? error["diagnostic"] : null;
  return error["configuration"] === true ? { state: "refused", problems, detail } : { state: "untold", detail: detail ?? "config check did not say" };
}

export class Repair {
  readonly #port: OperationsPort;
  readonly #tracker: OperationTracker<"check">;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: RepairState;
  #leaving = new AbortController();

  constructor({ port, operations, hostId, now = Date.now }: { readonly port: OperationsPort; readonly operations: HostOperations; readonly hostId: () => string | null; readonly now?: () => number }) {
    this.#port = port;
    this.#now = now;
    // A Setup's own check (`purpose`) is that Setup's to take up, never Repair's.
    const changeOf = (held: HeldOperation) => (held.endpoint === "configs.check" && held.purpose === undefined ? "check" : null);
    this.#tracker = new OperationTracker<"check">(operations, { hostId, changeOf, ended: () => this.#checked() });
    this.#state = { upgrade: { state: "reading" }, checks: {}, asked: this.#tracker.snapshot() };
    this.#tracker.subscribe(() => this.#set({ asked: this.#tracker.snapshot() }));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): RepairState => this.#state;

  #set(change: Partial<RepairState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** A check ended: what it said, under its bundle (its operation's target). */
  #checked(): void {
    const asked = this.#tracker.snapshot();
    if (asked.step !== "ended" || asked.operation === null) return;
    const bundle = asked.operation.target["target"];
    if (typeof bundle === "string") this.#set({ checks: { ...this.#state.checks, [bundle]: checkOf(asked.operation) } });
  }

  /** The page is shown: a check asked from here taken up, the upgrade read. */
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

  /** Read how the last upgrade ended. */
  async read(): Promise<void> {
    const signal = this.#leaving.signal;
    this.#set({ upgrade: { state: "reading" } });
    try {
      const answer = await this.#port.operate((client, own) => client.setupUpgrade({ signal: own }), signal);
      if (!signal.aborted) this.#set({ upgrade: { state: "read", upgrade: answer.upgrade, problem: answer.problem, at: this.#now() } });
    } catch (error) {
      if (signal.aborted) return;
      const code = error instanceof HostError ? (error.detail.code ?? error.kind) : "unreachable";
      this.#set({ upgrade: { state: "failed", code, message: error instanceof Error ? error.message : String(error) } });
    }
  }

  /** Check `bundle` again as start would load it now (asked once, written down first). */
  check(bundle: string): Promise<void> {
    return this.#tracker.ask("check", () => ({ endpoint: "configs.check", body: { target: bundle, overrides: [] } }));
  }

  /** Read again a check not known, or not followed: never asked anew. */
  checkAsked(): Promise<void> {
    return this.#tracker.check();
  }

  /** The check's end was shown, or no reading can tell: let it go. */
  done(): Promise<void> {
    return this.#tracker.done();
  }
}

/** A saved Host's repair after an update: over its own connection, its checks kept under its entry. */
export function repairOf(entry: HostEntry, { connections, hostOperations }: Pick<AppServices, "connections" | "hostOperations">): Repair {
  const supervisor = () => connections.of(entry.id);
  const port = supervisorPort(supervisor);
  const operations = hostOperations(port, entry.id, entry.credential.persistence ?? "remembered");
  return new Repair({ port, operations, hostId: () => entry.identity.hostId });
}
