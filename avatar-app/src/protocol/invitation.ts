/**
 * Connection invitations, as a Host makes them (avatar-host management/components/pairing/invitation.py):
 * one link with what a device needs to reach the Host and ask to pair. Version 2:
 *
 *     alphaavatar://pair?v=2&ik=IDENTITY_KEY&code=CODE&g=GENERATION&expires=TIME&r=ROUTE[&r=ROUTE...][&spki=PIN]
 *
 * It names the Host by its identity key (its host_id follows from it), which every connection
 * is then checked by: a document the key signed, a challenge it signs. It is no network path
 * (a route must be reachable). Nothing in it outlives the code: never a credential.
 */
import { HostAddressError, normalizeHostAddress } from "./address";

export const INVITATION_VERSION = 2;

export interface Invitation {
  /** The first route: the address to reach, https:// or http:// on loopback. */
  readonly url: string;
  readonly routes: readonly string[];
  readonly code: string;
  /** Which of the Host's codes it is: a request sent again once that code ended (the Host
   * restarted, a new code made) names it, and is told the code ended, never counted as a wrong
   * code against the current one. */
  readonly generation: string;
  /** When the code ends, as an instant (ms). */
  readonly expiresAt: number;
  /** The Host's identity key (SPKI DER, base64url). */
  readonly identityKey: string;
  /** The SPKI pin of the certificate the Host serves itself, when it serves its own. */
  readonly spki: string | null;
}

/**
 * - `not_invitation`: not an AlphaAvatar invitation at all: nothing is read from it.
 * - `unsupported`: another version of the format.
 * - `invalid`: an invitation missing a field or holding one that cannot be used.
 */
export type InvitationProblem = "not_invitation" | "unsupported" | "invalid";

export class InvitationError extends Error {
  override readonly name = "InvitationError";

  constructor(
    readonly problem: InvitationProblem,
    message: string,
  ) {
    super(message);
  }
}

const LOOPBACK = /^http:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?$/;
const PIN = /^[A-Za-z0-9_-]{43}$/;
const KEY = /^[A-Za-z0-9_-]{40,200}$/;
const GENERATION = /^[0-9a-f]{16}$/;
const PREFIX = "alphaavatar://pair?";

function field(query: URLSearchParams, name: string): string {
  const value = query.get(name);
  if (value === null || value.trim() === "") {
    throw new InvitationError("invalid", `The invitation has no ${name}`);
  }
  return value.trim();
}

function route(text: string): string {
  let url: string;
  try {
    url = normalizeHostAddress(text);
  } catch (error) {
    if (error instanceof HostAddressError) throw new InvitationError("invalid", error.message);
    throw error;
  }
  if (!url.startsWith("https://") && !LOOPBACK.test(url)) {
    throw new InvitationError("invalid", "An invitation's address is https://, or http:// on the same machine");
  }
  return url;
}

/** Read an invitation link (as scanned, opened or pasted). Whether its code has expired is
 * `expired`'s to say, against the App's clock. */
export function parseInvitation(text: string): Invitation {
  const link = text.trim();
  if (!link.toLowerCase().startsWith(PREFIX)) {
    throw new InvitationError("not_invitation", "This is not an AlphaAvatar invitation");
  }
  const query = new URLSearchParams(link.slice(PREFIX.length));
  if (field(query, "v") !== String(INVITATION_VERSION)) {
    throw new InvitationError("unsupported", "This invitation is of a version this App cannot read");
  }

  const routes = query.getAll("r").map((given) => route(given.trim()));
  if (routes.length === 0) throw new InvitationError("invalid", "The invitation names no address");
  const expiresAt = Date.parse(field(query, "expires"));
  if (Number.isNaN(expiresAt)) throw new InvitationError("invalid", "The invitation's expiry is not a time");
  const identityKey = field(query, "ik");
  if (!KEY.test(identityKey)) throw new InvitationError("invalid", "The invitation's identity key is not one");
  const spki = query.get("spki");
  if (spki !== null && !PIN.test(spki)) {
    throw new InvitationError("invalid", "The invitation's certificate key is not a SHA-256 pin");
  }

  const generation = field(query, "g");
  if (!GENERATION.test(generation)) throw new InvitationError("invalid", "The invitation's code generation is not one");
  return { url: routes[0]!, routes, code: field(query, "code"), generation, expiresAt, identityKey, spki };
}

/** Whether an invitation names a route another device can use: one not on this computer's own
 * loopback (`127.0.0.0/8`, `::1`, `localhost`), which a phone would take for itself. */
export function reachesOtherDevices(invitation: Pick<Invitation, "routes">): boolean {
  return invitation.routes.some((route) => {
    const host = new URL(route).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return !(host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host));
  });
}

export function expired(invitation: Pick<Invitation, "expiresAt">, now: number): boolean {
  return now >= invitation.expiresAt;
}

/** A pin shown for a person to compare: its hex, in groups of four. */
export function pinForPeople(pin: string): string {
  const raw = atob(pin.replace(/-/g, "+").replace(/_/g, "/") + "=");
  const hex = Array.from(raw, (character) => character.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return (hex.match(/.{1,4}/g) ?? []).join(" ").toUpperCase();
}
