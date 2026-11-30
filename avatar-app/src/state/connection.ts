import { useSyncExternalStore } from "react";

import type { ConnectionSupervisor } from "../services/connection-supervisor";
import {
  configurationOf,
  type ConfigurationFacts,
  type ConnectionView,
} from "../services/connection-view";

export interface ConnectionState extends ConnectionView {
  /** The configuration as facts, from the Avatar's run and the configuration list. */
  readonly configuration: ConfigurationFacts;
}

export function connectionState(view: ConnectionView): ConnectionState {
  return { ...view, configuration: configurationOf(view) };
}

/** The connection to the chosen Host, axis by axis; rendered again when it changes. */
export function useConnection(supervisor: ConnectionSupervisor): ConnectionState {
  const view = useSyncExternalStore(supervisor.subscribe, supervisor.snapshot, supervisor.snapshot);
  return connectionState(view);
}
