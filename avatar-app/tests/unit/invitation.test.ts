/** Invitations as a Host makes them, read by the App: what it takes, and what it refuses. */
import { describe, expect, it } from "@jest/globals";

import { InvitationError, expired, parseInvitation, pinForPeople } from "../../src/protocol";

const PIN = "aF5vNmwIl8YqJJy7_bu2oyOiQ2LUgXFNbpiAEksh27I";
const HOST = "0123456789abcdef0123456789abcdef";

function link(fields: Record<string, string>): string {
  return `alphaavatar://pair?${new URLSearchParams(fields).toString()}`;
}

const VALID = {
  v: "1",
  url: "https://192.168.1.20:8091",
  code: "ABCD-EFGH",
  expires: "2026-12-01T00:10:00+00:00",
  host: HOST,
  fp: "69BA-954C-7F4A-9A6B",
  spki: PIN,
};

function problem(text: string): string {
  try {
    parseInvitation(text);
  } catch (error) {
    if (error instanceof InvitationError) return error.problem;
    throw error;
  }
  return "read";
}

describe("an invitation", () => {
  it("gives the address, the code and its end, the Host to expect and the key to pin", () => {
    expect(parseInvitation(`  ${link(VALID)}\n`)).toEqual({
      url: "https://192.168.1.20:8091",
      code: "ABCD-EFGH",
      expiresAt: Date.parse("2026-12-01T00:10:00Z"),
      hostId: HOST,
      fingerprint: "69BA-954C-7F4A-9A6B",
      spki: PIN,
    });
    const { spki: _, ...noPin } = VALID;
    expect(parseInvitation(link({ ...noPin, url: "http://127.0.0.1:8091" })).spki).toBeNull();
  });

  it("is refused when it is not one, of another version, or holds what cannot be used", () => {
    expect(problem("https://evil.example/pair?code=1")).toBe("not_invitation");
    expect(problem("alphaavatar://other?v=1")).toBe("not_invitation");
    expect(problem(link({ ...VALID, v: "2" }))).toBe("unsupported");
    expect(problem(link({ ...VALID, url: "http://192.168.1.20:8091" }))).toBe("invalid"); // Plain HTTP off loopback.
    expect(problem(link({ ...VALID, url: "https://user:pw@host.example" }))).toBe("invalid");
    expect(problem(link({ ...VALID, spki: "short" }))).toBe("invalid");
    expect(problem(link({ ...VALID, host: "not-hex" }))).toBe("invalid");
    expect(problem(link({ ...VALID, expires: "soon" }))).toBe("invalid");
    const { code: _, ...noCode } = VALID;
    expect(problem(link(noCode))).toBe("invalid");
  });

  it("ends when its code does, and shows its key for people as hex in fours", () => {
    const invitation = parseInvitation(link(VALID));
    expect(expired(invitation, invitation.expiresAt - 1)).toBe(false);
    expect(expired(invitation, invitation.expiresAt)).toBe(true);
    expect(pinForPeople(PIN)).toMatch(/^([0-9A-F]{4} ){15}[0-9A-F]{4}$/);
    // As the Host's CLI shows it (avatar-host tls.pin_for_people), for people to compare.
    expect(pinForPeople(PIN).startsWith("685E 6F36 6C08 97C6")).toBe(true);
  });
});
