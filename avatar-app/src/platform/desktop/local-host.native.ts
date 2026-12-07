import type { LocalHostLink } from "./local-host";

export type { LocalHostLink, LocalService } from "./local-host";

/** iOS: no Host runs on the phone; its Hosts are paired. */
export function platformLocalHost(): LocalHostLink | null {
  return null;
}
