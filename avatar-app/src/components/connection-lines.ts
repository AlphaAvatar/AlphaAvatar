import type { Observed, ConnectionState } from "../services/connection/connection-view";
import { versionAdvice } from "./versions";

export interface Line {
  readonly label: string;
  readonly value: string;
}

/** A fact as shown: current, marked "last seen", or unknown. */
function shown<T>(observed: Observed<T>, text: (value: T) => string): string {
  if (observed.freshness === "unknown") return "Unknown";
  return observed.freshness === "current" ? text(observed.value) : `Last seen: ${text(observed.value)}`;
}

/** The chosen Host's connection, axis by axis, in words: no axis for another, nothing called
 * "verified", what was not read unknown, what was read before marked as such. */
export function connectionLines(state: ConnectionState): Line[] {
  const link = {
    unknown: "Not checked yet",
    reachable: "Reachable",
    unreachable: state.link.reason === "timeout" ? "Unreachable: no answer in time" : "Unreachable (the Host may be stopped)",
    stopping: "The Host is shutting down",
    redirected: "The address redirects: not followed",
    unsupported: "This platform has no Host transport",
  }[state.link.state];
  return [
    { label: "Network", value: link },
    {
      label: "Secure transport",
      value: shown(state.transport, (value) =>
        ({
          plain_loopback: "Plain HTTP on this device only",
          system_trusted: "A certificate this device trusts",
          pinned: value.hostCertificate ? "The Host's own certificate, by its confirmed key" : "The confirmed certificate key",
          untrusted: "Not trusted: nothing is sent",
        })[value.state],
      ),
    },
    {
      label: "Host identity",
      value: shown(state.identity, (value) =>
        ({
          new: "Not saved yet",
          matches: "Host ID as saved (a public ID, not a proof)",
          changed: "Another Host ID answers here",
          moved: "Not confirmed at this address yet",
          unverified: "Cannot be checked over this connection",
        })[value.state],
      ),
    },
    { label: "Version", value: shown(state.compatibility, (value) => (value.state === "compatible" ? `Same version (${value.app.version})` : versionAdvice(value).text)) },
    {
      label: "Authorization",
      value: shown(state.authorization, (value) =>
        ({
          unpaired: "Not paired",
          withheld: "Token held back",
          authorized: "Authorized",
          insufficient: "Not enough access",
          rejected: "Refused by the Host: pair again",
          storage_failed: "The token cannot be read from secure storage",
        })[value.state],
      ),
    },
    { label: "Avatar", value: shown(state.avatar, (value) => value.state) },
  ];
}
