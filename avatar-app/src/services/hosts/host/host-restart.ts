/**
 * Restarting a Host from the App (`host.restart`): asked once, written down first, taken up again
 * after the App restarts, never sent again blindly (`OperationTracker`). The Host writes its
 * operation's end, then closes and starts again as it was started, with the packages current
 * holds. So the restart is known done only once the connection reads the Host again: started
 * after its operation ended (`back`); not within `RECOVERY_MS`, it is said not back yet (`late`),
 * still watched. An answer lost as the Host closed is read back by its request ID once the Host
 * answers again.
 *
 * - **Asked for the running Avatar too.** The Host refuses a restart over a running or starting
 *   Avatar unless asked to stop it (`stopAvatar`), as the person confirms its sessions end.
 * - **Read again while it comes back.** Until it is back or late, the connection is checked again
 *   every `REFRESH_MS`, so its return is seen as soon as it answers.
 * - **Back is not ready.** Back, what it runs is read again (`setup.parts`' `environment`): ready
 *   only where it runs what current holds; one still reporting a restart needed is not.
 */
import type { AppServices } from "../../runtime";
import type { HostEntry } from "../host-registry";
import { supervisorPort } from "./avatar/avatar-control";
import type { BorrowedSupervisor } from "./connection/connection-supervisor";
import type { HostOperations } from "./operations/host-operations";
import { endedAs, OperationTracker, type TrackedState } from "./operations/operation-tracker";

/** How long a Host restarted has to be read started again before it is said not back yet. */
export const RECOVERY_MS = 120_000;
/** How often the connection is checked again while a restarted Host comes back. */
export const REFRESH_MS = 2_000;

/** Whether a Host restarted from here is back: none ended yet (null); its operation ended as
 * succeeded at `endedAt`, and the Host read started since (`back`), not yet (`waiting`), or not
 * within `RECOVERY_MS` (`late`). */
export interface RestartReturn {
  readonly endedAt: string;
  readonly state: "waiting" | "back" | "late";
  /** Once back: what it runs, read again (`checking`), runs what current holds (`ready`), still
   * reports a restart needed (`stale`), or could not be read (`unread`); null before. */
  readonly ready: "checking" | "ready" | "stale" | "unread" | null;
}

export interface HostRestartState {
  readonly asked: TrackedState<"restart">;
  readonly back: RestartReturn | null;
}

type Supervisor = Pick<BorrowedSupervisor, "operate" | "snapshot" | "subscribe" | "refresh">;

/** When `asked`'s operation ended, as the Host says it, where it ended as succeeded. */
function endedAt(asked: TrackedState<"restart">): string | null {
  if (endedAs(asked) !== "succeeded" || asked.step !== "ended") return null;
  return asked.operation?.ended_at ?? asked.summary?.ended_at ?? null;
}

/** Where a restart asked from this device stands while it is not confirmed back, for a page that
 * shows the Host (null: none, or confirmed back, or it never happened): asked, under way, or
 * ended with the Host not read started again (`restarting`); its result not known, the Host not
 * back in time, or back with what it runs not read as current (`checking`). */
export function restartShown(state: HostRestartState): "restarting" | "checking" | null {
  const { asked, back } = state;
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") return "restarting";
  if (asked.step === "unknown" || asked.step === "storage") return "checking";
  if (asked.step !== "ended" || endedAs(asked) !== "succeeded") return null;
  if (back === null || back.state === "waiting") return "restarting";
  if (back.state === "late" || back.ready !== "ready") return "checking";
  return null;
}

export class HostRestart {
  readonly #tracker: OperationTracker<"restart">;
  readonly #supervisor: () => Supervisor;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: HostRestartState;
  /** When the Host was first seen not back after its operation ended (null: not waiting). */
  #waitingSince: number | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #unsubscribe: (() => void) | null = null;
  /** The Host's start time when a lost answer was last read back: read back once per return. */
  #checkedAt: string | null = null;
  /** What it runs as read once back, by the start time it was read at. */
  #ready: { readonly at: string; readonly state: NonNullable<RestartReturn["ready"]> } | null = null;

  /** `hostId`: the identity its connection verified (null while not known); `supervisor`: its
   * connection, looked up at each use. */
  constructor(operations: HostOperations, { hostId, supervisor, now = Date.now }: { readonly hostId: () => string | null; readonly supervisor: () => Supervisor; readonly now?: () => number }) {
    this.#supervisor = supervisor;
    this.#now = now;
    this.#tracker = new OperationTracker(operations, {
      hostId,
      changeOf: (held) => (held.endpoint === "host.restart" ? "restart" : null),
      ended: () => supervisor().refresh(),
    });
    this.#state = { asked: this.#tracker.snapshot(), back: null };
    this.#tracker.subscribe(() => this.#update());
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): HostRestartState => this.#state;

  /** Whether the Host is read started after `ended`, as its connection has it now. */
  #started(ended: string): boolean {
    const host = this.#supervisor().snapshot().host;
    return host.freshness === "current" && Date.parse(host.value.startedAt) > Date.parse(ended);
  }

  #update(): void {
    const asked = this.#tracker.snapshot();
    const ended = endedAt(asked);
    let back: RestartReturn | null = null;
    if (ended !== null) {
      if (this.#started(ended)) {
        back = { endedAt: ended, state: "back", ready: this.#readyOf() };
        this.#waitingSince = null;
      } else {
        this.#waitingSince ??= this.#now();
        back = { endedAt: ended, state: this.#now() - this.#waitingSince >= RECOVERY_MS ? "late" : "waiting", ready: null };
      }
    } else {
      this.#waitingSince = null;
    }
    this.#readBack(asked);
    this.#watch(back !== null && back.state !== "back");
    this.#state = { asked, back };
    for (const listener of this.#listeners) listener();
  }

  /** What the Host started again runs, read once for each start: `checking` until read. */
  #readyOf(): RestartReturn["ready"] {
    const host = this.#supervisor().snapshot().host;
    if (host.freshness !== "current") return null;
    const at = host.value.startedAt;
    if (this.#ready?.at === at) return this.#ready.state;
    this.#ready = { at, state: "checking" };
    void Promise.resolve()
      .then(() => this.#supervisor().operate((client, signal) => client.setupParts({ signal }), {}))
      .then(
        (parts): NonNullable<RestartReturn["ready"]> => (parts.environment?.restart_required ? "stale" : "ready"),
        (): NonNullable<RestartReturn["ready"]> => "unread",
      )
      .then((state) => {
        if (this.#ready?.at !== at) return;
        this.#ready = { at, state };
        this.#update();
      });
    return "checking";
  }

  /** Check again, as the person asked (RStale, a restart pending verification): the same Host
   * verified again by its connection, the original restart read back where its result is not
   * known, and what the Host runs read again; never a restart asked. */
  recheck(): void {
    this.#supervisor().refresh();
    void this.#tracker.check();
    this.#ready = null;
    this.#update();
  }

  /** A request whose answer was lost as the Host closed, read back once it answers again. */
  #readBack(asked: TrackedState<"restart">): void {
    const host = this.#supervisor().snapshot().host;
    const lost = asked.step === "unknown" || (asked.step === "accepted" && asked.stale);
    if (!lost || host.freshness !== "current" || host.value.startedAt === this.#checkedAt) return;
    this.#checkedAt = host.value.startedAt;
    void this.#tracker.check();
  }

  /** Check the connection again every `REFRESH_MS` while `waiting`; stop once not. */
  #watch(waiting: boolean): void {
    if (waiting && this.#timer === null) {
      this.#timer = setInterval(() => {
        this.#supervisor().refresh();
        this.#update();
      }, REFRESH_MS);
    } else if (!waiting && this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  /** The page is shown: the newest restart asked from here and not let go taken up, the
   * connection followed. */
  start(): void {
    this.#unsubscribe ??= this.#supervisor().subscribe(() => this.#update());
    this.#tracker.start();
  }

  /** The page left: the waiting stops, nothing else. */
  leave(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.#watch(false);
    this.#tracker.leave();
  }

  /** Ask the Host to restart: written down first, then sent once, against the Host's record as
   * read now; `stopAvatar`, the person agreed that its running Avatar stops. Anything still held
   * is read back instead: nothing new is asked over it. */
  ask({ stopAvatar }: { readonly stopAvatar: boolean }): Promise<void> {
    return this.#tracker.ask("restart", () => ({ endpoint: "host.restart", body: { stop_avatar: stopAvatar } }));
  }

  /** Read again what is not known: by its operation, else by its request ID; never asked anew. */
  check(): Promise<void> {
    return this.#tracker.check();
  }

  /** Its end was shown: let the request go. */
  done(): Promise<void> {
    return this.#tracker.done();
  }
}

/** Whether a Host must restart before its Avatar uses what was installed, as `setup.parts`' `environment`
 * says it: being read, not read (`failed`: nothing starts until it is), or read (`needed`). A Host
 * that runs from no installed package has nothing to restart for: not needed. */
export type RestartNeed = { readonly state: "reading" } | { readonly state: "failed"; readonly message: string } | { readonly state: "read"; readonly needed: boolean };

/** `RestartNeed` read over a Host's connection, again as asked; until it reads not needed, a start
 * is held back (the Host refuses one too, `restart_required`). */
export class RestartNeedReader {
  readonly #supervisor: () => Pick<Supervisor, "operate">;
  readonly #listeners = new Set<() => void>();
  #state: RestartNeed = { state: "reading" };
  #reading = new AbortController();

  constructor(supervisor: () => Pick<Supervisor, "operate">) {
    this.#supervisor = supervisor;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly snapshot = (): RestartNeed => this.#state;

  #set(state: RestartNeed): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** Read it (again): reading until the Host answers. */
  async read(): Promise<void> {
    this.#reading.abort();
    const reading = (this.#reading = new AbortController());
    this.#set({ state: "reading" });
    try {
      const parts = await this.#supervisor().operate((client, signal) => client.setupParts({ signal }), { signal: reading.signal });
      if (!reading.signal.aborted) this.#set({ state: "read", needed: parts.environment?.restart_required ?? false });
    } catch (error) {
      if (!reading.signal.aborted) this.#set({ state: "failed", message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The page left: the reading stops. */
  leave(): void {
    this.#reading.abort();
  }
}

/** Whether a saved Host must restart first, read over its own connection. */
export function restartNeed(entry: HostEntry, { connections }: Pick<AppServices, "connections">): RestartNeedReader {
  return new RestartNeedReader(() => connections.of(entry.id));
}

/** The restart of a saved Host: over its own connection, what it asks kept under its entry. */
export function hostRestart(entry: HostEntry, { connections, hostOperations }: Pick<AppServices, "connections" | "hostOperations">): HostRestart {
  const supervisor = () => connections.of(entry.id);
  const operations = hostOperations(supervisorPort(supervisor), entry.id, entry.credential.persistence ?? "remembered");
  return new HostRestart(operations, { hostId: () => entry.identity.hostId, supervisor });
}
