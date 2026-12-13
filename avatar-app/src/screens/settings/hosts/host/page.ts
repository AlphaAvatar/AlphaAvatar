import type { ButtonProps } from "../../../../components/controls/inputs";
import type { Messages } from "../../../../i18n";
import type { ConnectionState } from "../../../../services/connection/connection-view";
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
  return { label: connection.checking ? text.checking : text.checkNow, onPress: onRefresh, icon: "refresh", disabled: connection.supervision !== "active" || connection.checking };
}
