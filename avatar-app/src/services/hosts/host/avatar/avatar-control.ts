/**
 * Starting and stopping a Host's Avatar from its page (Batch 3): each a long operation asked
 * through `HostOperations`, so the rules of what this App asked hold here as everywhere:
 *
 * - **Shown again, read back.** The page shown again, or the App restarted, takes up the newest
 *   start or stop this App asked of the Host and has not let go: followed when its operation is
 *   known, read back by its request ID otherwise. Nothing is asked anew by itself.
 * - **Not known is not known.** A request sent and unanswered is never taken for one that did not
 *   run, and never asked again under another request ID: it is read back (`check`), and sent
 *   again, the same request, only once the Host's record proves it was never accepted.
 * - **Leaving cancels nothing.** Leaving the page (`leave`) stops the waiting; the work is the
 *   Host's. A start or stop is let go (`done`) only once its end was shown.
 * - **Nothing new over what is held.** While this device cannot read what it keeps, or keeps a
 *   request not let go, nothing new is asked: what is kept is read back first.
 */
import type { BorrowedSupervisor } from "../connection/connection-supervisor";
import type { OperationAsk } from "../connection/host-client";
import type { HostEntry } from "../../host-registry";
import type { AppServices } from "../../../runtime";
import type { HostOperations, OperationsPort } from "../operations/host-operations";
import { OperationTracker, type TrackedState } from "../operations/operation-tracker";

export type { NotKnown } from "../operations/operation-tracker";

export type AvatarChange = "start" | "stop";

export type AvatarControlState = TrackedState<AvatarChange>;

const ENDPOINTS: Record<OperationAsk["endpoint"], AvatarChange | null> = {
  "avatar.start": "start",
  "avatar.stop": "stop",
  "configs.check": null,
  "configs.write": null,
  "setup.save": null,
  "setup.install": null,
  "credentials.write": null,
  "credentials.sign_in": null,
  "credentials.sign_in_cleanup": null,
  "host.restart": null,
  "doctor.run": null,
};

/** A Host's supervisor as the operations' port, looked up at each use (the App just started, it
 * may not be made yet): the Host as it is now, verified as its saved entry. */
export function supervisorPort(supervisor: () => Pick<BorrowedSupervisor, "operate">): OperationsPort {
  return { operate: (work, signal) => supervisor().operate(work, { signal }) };
}

export class HostAvatar {
  readonly #tracker: OperationTracker<AvatarChange>;

  /** `hostId`: the identity of the Host its connection verified (null while not known); `refresh`:
   * read the Avatar again (once a start or stop ended). */
  constructor(operations: HostOperations, { hostId, refresh }: { readonly hostId: () => string | null; readonly refresh: () => void }) {
    // A Setup's own start (`purpose`) is that Setup's to follow and let go, never this page's: the
    // Avatar is read from the Host here as it runs, and the Host refuses another start under way.
    this.#tracker = new OperationTracker(operations, { hostId, changeOf: (held) => (held.purpose === undefined ? ENDPOINTS[held.endpoint] : null), ended: refresh });
  }

  readonly subscribe = (listener: () => void): (() => void) => this.#tracker.subscribe(listener);

  readonly snapshot = (): AvatarControlState => this.#tracker.snapshot();

  /** The page is shown: take up the newest start or stop asked from here and not let go. */
  start(): void {
    this.#tracker.start();
  }

  /** The page left: stop waiting, nothing else. */
  leave(): void {
    this.#tracker.leave();
  }

  /** Ask the Host to start the Avatar on `target` (a bundle, bound to its `revision` as reviewed:
   * loaded at another, the start fails, nothing run) or to stop the run `run` (the one shown):
   * written down first, then sent once, against the Host's record as read now. Anything still
   * held is read back instead: nothing new is asked over it. */
  ask(change: AvatarChange, { target = null, revision = null, run = null }: { readonly target?: string | null; readonly revision?: string | null; readonly run?: string | null } = {}): Promise<void> {
    return this.#tracker.ask(change, () => {
      const reviewed = target !== null && revision !== null ? { [`bundles/${target}`]: revision } : {};
      return change === "start" ? { endpoint: "avatar.start", body: { target, overrides: [], reviewed } } : { endpoint: "avatar.stop", body: { run } };
    });
  }

  /** Read again what is not known, not read, or could not be followed: by its operation, else by
   * its request ID; never asked anew. What this device keeps unreadable is read again first. */
  check(): Promise<void> {
    return this.#tracker.check();
  }

  /** Its end was shown, or that no reading can tell what it did: let the request go, the page back
   * to the Avatar as read. Not let go (this device could not write it): kept, said so. */
  done(): Promise<void> {
    return this.#tracker.done();
  }
}

/** The Avatar control of a saved Host's page: over its own connection, what it asks kept under
 * its entry (its bodies as its credential is kept). */
export function avatarControl(entry: HostEntry, { connections, hostOperations }: Pick<AppServices, "connections" | "hostOperations">): HostAvatar {
  const supervisor = () => connections.of(entry.id);
  const operations = hostOperations(supervisorPort(supervisor), entry.id, entry.credential.persistence ?? "remembered");
  return new HostAvatar(operations, { hostId: () => entry.identity.hostId, refresh: () => supervisor().refresh() });
}
