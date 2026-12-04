import type { ButtonProps } from "../../../components/controls/inputs";
import type { ConnectionState } from "../../../services/connection/connection-view";
import type { HostEntry } from "../../../services/hosts/host-registry";

export interface HostPageProps {
  readonly entry: HostEntry;
  /** About this Host only (see useManagedHost). */
  readonly connection: ConnectionState;
  readonly now: number;
  readonly web: boolean;
  /** Why it could not be made the Host Settings manages. */
  readonly problem: string | null;
  readonly onRefresh: () => void;
}

/** Check again: offered while supervision runs (not in the background, not stopped). */
export function refreshAction(connection: ConnectionState, onRefresh: () => void): ButtonProps {
  return { label: connection.checking ? "Checking…" : "Check now", onPress: onRefresh, icon: "refresh", disabled: connection.supervision !== "active" || connection.checking };
}
