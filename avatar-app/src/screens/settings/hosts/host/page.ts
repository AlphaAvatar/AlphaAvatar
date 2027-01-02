import type { Activity } from "../../../../components/content/blocks";
import type { ButtonProps } from "../../../../components/controls/inputs";
import type { Messages } from "../../../../i18n";
import type { ConnectionState } from "../../../../services/hosts/host/connection/connection-view";
import type { TrackedState } from "../../../../services/hosts/host/operations/operation-tracker";
import type { HostEntry } from "../../../../services/hosts/host-registry";
import type { ClientProfile } from "../../../../services/runtime";

export interface HostPageProps {
  readonly entry: HostEntry;
  /** About this Host only (see useManagedHost). */
  readonly connection: ConnectionState;
  readonly now: number;
  /** What this App is (a browser's limits said only in a browser). */
  readonly client: ClientProfile;
  /** Why it could not be made the Host Settings manages. */
  readonly problem: string | null;
  /** Choose it again, after `problem`. */
  readonly onRetry: () => void;
  /** This computer's Host, in the desktop application: its Devices & access (the application's
   * own window, where the system verifies whoever is at this computer). */
  readonly onDevicesAndAccess?: () => void;
}

/** Check again: offered while supervision runs over this Host (not before it is the one chosen, not
 * in the background, not stopped). */
export function refreshAction(connection: ConnectionState, onRefresh: () => void, text: Pick<Messages["host"], "checkNow" | "checking">): ButtonProps {
  return { label: text.checkNow, onPress: onRefresh, icon: "refresh", busy: connection.checking ? text.checking : null, disabled: connection.supervision !== "active" };
}

/** What a page's heading says of the request it follows (the shared status mark): the original
 * request being read, or sent, or followed as the Host runs it; its tracking interrupted; its
 * result not known, or not read now; this device's record of it not written. None once it ended
 * or nothing is asked (the page says how it ended), nor where the page counts it more exactly (a
 * total, a check list). */
export function trackedActivity(asked: TrackedState<string>): Activity | undefined {
  switch (asked.step) {
    case "reading":
      return "read";
    case "sending":
      return "run";
    case "accepted":
      // Followed with a measure of its own (a total, a check list): that, never a mark beside it.
      if (asked.stale) return "interrupted";
      return asked.operation.checks !== null || (asked.operation.progress?.total ?? null) !== null ? undefined : "run";
    case "unknown":
      return asked.why === "unreadable" ? "failed" : "unknown";
    case "storage":
      return "failed";
    case "ended":
    case "refused":
      return asked.settling === true ? "run" : undefined;
    default:
      return undefined;
  }
}
