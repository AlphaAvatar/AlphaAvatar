/**
 * Connection invitations, as a Host makes them (avatar-host management/access/invitation.py):
 * one link with what a device needs to reach the Host and ask to pair. Version 1:
 *
 *     alphaavatar://pair?v=1&url=URL&code=CODE&expires=TIME&host=HOST_ID&fp=FINGERPRINT[&spki=PIN]
 *
 * An invitation is no network path (the address must be reachable) and no proof of who answers
 * there: the device still checks the transport, then compares the Host it finds with the one
 * named here. Nothing in it outlives the code: never a token or a credential.
 */
import { HostAddressError, normalizeHostAddress } from "./address";

export const INVITATION_VERSION = 1;

export interface Invitation {
  /** The address to reach: https://, or http:// on loopback. */
  readonly url: string;
  readonly code: string;
  /** When the code ends, as an instant (ms). */
  readonly expiresAt: number;
  readonly hostId: string;
  readonly fingerprint: string;
  /** The SPKI pin of the certificate the Host serves itself, when it serves its own. */
  readonly spki: string | null;
}

/**
 * - `not_invitation`: not an AlphaAvatar invitation at all: nothing is read from it.
 * - `unsupported`: a later version of the format.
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
const HOST_ID = /^[0-9a-f]{8,64}$/;
const PREFIX = "alphaavatar://pair?";

function field(query: URLSearchParams, name: string): string {
  const value = query.get(name);
  if (value === null || value.trim() === "") {
    throw new InvitationError("invalid", `The invitation has no ${name}`);
  }
  return value.trim();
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

  let url: string;
  try {
    url = normalizeHostAddress(field(query, "url"));
  } catch (error) {
    if (error instanceof HostAddressError) throw new InvitationError("invalid", error.message);
    throw error;
  }
  if (!url.startsWith("https://") && !LOOPBACK.test(url)) {
    throw new InvitationError(
      "invalid",
      "An invitation's address is https://, or http:// on the same machine",
    );
  }

  const expiresAt = Date.parse(field(query, "expires"));
  if (Number.isNaN(expiresAt)) throw new InvitationError("invalid", "The invitation's expiry is not a time");
  const hostId = field(query, "host");
  if (!HOST_ID.test(hostId)) throw new InvitationError("invalid", "The invitation's Host ID is not one");
  const spki = query.get("spki");
  if (spki !== null && !PIN.test(spki)) {
    throw new InvitationError("invalid", "The invitation's certificate key is not a SHA-256 pin");
  }

  return { url, code: field(query, "code"), expiresAt, hostId, fingerprint: field(query, "fp"), spki };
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
