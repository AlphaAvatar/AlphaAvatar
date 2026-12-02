import type { ConnectionState, IdentityValue, Observed } from "../services/connection/connection-view";
import { versionAdvice } from "./versions";

export interface Line {
  readonly label: string;
  readonly value: string;
}

/** Why what answered did not show the Host's identity, in words. */
export const IDENTITY_PROBLEMS: Record<Exclude<IdentityValue["problem"], null | "transport">, string> = {
  malformed: "its document cannot be read",
  signature: "the signature is not the identity's",
  identity: "another identity key signed it",
  expired: "its document has expired (or this device's clock is wrong)",
  not_yet_valid: "its document is not valid yet (or this device's clock is wrong)",
  replayed: "an older document than one already seen",
  nonce: "the challenge answered is not the one sent",
  binding: "the signature is not bound to this connection",
  not_listed: "this connection's TLS key is not one it lists",
  unsupported: "this platform cannot check it",
};

/** A fact as shown: current, marked "last seen", or unknown. */
function shown<T>(observed: Observed<T>, text: (value: T) => string): string {
  if (observed.freshness === "unknown") return "Unknown";
  return observed.freshness === "current" ? text(observed.value) : `Last seen: ${text(observed.value)}`;
}

/** The chosen Host's connection, axis by axis, in words: no axis for another, what was not
 * read unknown, what was read before marked as such. */
export function connectionLines(state: ConnectionState): Line[] {
  const link = {
    unknown: "Not checked yet",
    reachable: "Reachable",
    unreachable:
      state.link.reason === "offline"
        ? "Unreachable: this device is offline"
        : state.link.reason === "no_route"
          ? "No address: the Host withdrew its own; pair again or add one"
        : state.link.reason === "timeout"
          ? "Unreachable: no answer in time"
          : "Unreachable (the Host may be stopped)",
    stopping: "The Host is shutting down",
    redirected: "The address redirects: not followed",
    unsupported: "This platform cannot check a Host (no Host transport, or no secure context)",
  }[state.link.state];
  const route =
    state.route === null
      ? "None taken yet"
      : `${{ local: "This device", lan: "Local network", remote: "Remote" }[state.route.kind]}: ${state.route.address}`;
  return [
    { label: "Network", value: link },
    { label: "Route", value: route },
    {
      label: "Secure transport",
      value: shown(state.transport, (value) =>
        ({
          plain_loopback: "Plain HTTP on this device only",
          system_trusted: "A certificate this device trusts",
          pinned: value.listed === false ? "A pinned key the Host's identity does not list" : "A certificate key the Host's identity signs for",
          untrusted: "Not trusted: nothing is sent",
        })[value.state],
      ),
    },
    {
      label: "Host identity",
      value: shown(state.identity, (value) =>
        ({
          new: "Not paired yet",
          verified: "Signed by the saved Host's identity",
          changed: "Another Host answers here (another identity key)",
          unverified:
            value.problem === "transport" || value.problem === null
              ? "Cannot be checked over this connection"
              : `Not shown: ${IDENTITY_PROBLEMS[value.problem]}`,
        })[value.state],
      ),
    },
    { label: "Version", value: shown(state.compatibility, (value) => (value.state === "compatible" ? `Same version (${value.app.version})` : versionAdvice(value).text)) },
    {
      label: "Authorization",
      value: shown(state.authorization, (value) =>
        ({
          unpaired: "Not paired",
          pairing: "Pairing not finished",
          withheld: "Credential held back",
          authorized: "Authorized",
          insufficient: "Not enough access",
          rejected: "Refused by the Host: pair again",
          storage_failed: "The credential cannot be read from secure storage",
        })[value.state],
      ),
    },
    { label: "Avatar", value: shown(state.avatar, (value) => value.state) },
  ];
}
