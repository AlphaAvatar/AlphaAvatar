/** Invitations v2 as a Host makes them, read by the App: what it takes, and what it refuses. */
import { describe, expect, it } from "@jest/globals";

import { InvitationError, expired, parseInvitation, pinForPeople, reachesOtherDevices } from "../../src/protocol";

const PIN = "aF5vNmwIl8YqJJy7_bu2oyOiQ2LUgXFNbpiAEksh27I";
const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEL8zjCQW2sy7VAMHITQkupElJ8yEauPy5XI-vBAvrgcr18KW9qKiiFlUqdkbP_uutOpc6ZWIwNQqowW48D-H-LQ";

function link(fields: [string, string][]): string {
  return `alphaavatar://pair?${new URLSearchParams(fields).toString()}`;
}

const VALID: [string, string][] = [
  ["v", "2"],
  ["ik", KEY],
  ["code", "ABCD-EFGH"],
  ["g", "0123456789abcdef"],
  ["expires", "2026-12-01T00:10:00+00:00"],
  ["r", "https://192.168.1.20:8091"],
  ["r", "https://mac.example:8443"],
  ["spki", PIN],
];

const without = (name: string) => VALID.filter(([key]) => key !== name);
const replaced = (name: string, value: string) => [...without(name), [name, value] as [string, string]];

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
  it("gives its routes, the code and its end, the identity key to check by, and the certificate key to pin", () => {
    expect(parseInvitation(`  ${link(VALID)}\n`)).toEqual({
      url: "https://192.168.1.20:8091",
      routes: ["https://192.168.1.20:8091", "https://mac.example:8443"],
      code: "ABCD-EFGH",
      generation: "0123456789abcdef",
      expiresAt: Date.parse("2026-12-01T00:10:00Z"),
      identityKey: KEY,
      spki: PIN,
    });
    const loopback = parseInvitation(link([...without("spki").filter(([key]) => key !== "r"), ["r", "http://127.0.0.1:8091"]]));
    expect(loopback).toMatchObject({ url: "http://127.0.0.1:8091", spki: null });
  });

  it("is refused when it is not one, of another version, or holds what cannot be used", () => {
    expect(problem("https://evil.example/pair?code=1")).toBe("not_invitation");
    expect(problem("alphaavatar://other?v=2")).toBe("not_invitation");
    expect(problem(link(replaced("v", "1")))).toBe("unsupported"); // An earlier build's, with no identity key.
    expect(problem(link([...without("r"), ["r", "http://192.168.1.20:8091"]]))).toBe("invalid"); // Plain HTTP off loopback.
    expect(problem(link([...without("r"), ["r", "https://user:pw@host.example"]]))).toBe("invalid");
    expect(problem(link(without("r")))).toBe("invalid");
    expect(problem(link(replaced("spki", "short")))).toBe("invalid");
    expect(problem(link(replaced("ik", "not a key")))).toBe("invalid");
    expect(problem(link(without("ik")))).toBe("invalid");
    expect(problem(link(replaced("expires", "soon")))).toBe("invalid");
    expect(problem(link(without("code")))).toBe("invalid");
    expect(problem(link(without("g")))).toBe("invalid"); // Which code it is, to be told it ended
    expect(problem(link(replaced("g", "not-one")))).toBe("invalid");
  });

  it("holds no credential: nothing in it outlives its code", () => {
    const read = parseInvitation(link(VALID));
    expect(Object.keys(read).sort()).toEqual(["code", "expiresAt", "generation", "identityKey", "routes", "spki", "url"]);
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

describe("an invitation another device can use", () => {
  const routes = (...given: string[]) => parseInvitation(link([...without("r"), ...given.map((route): [string, string] => ["r", route])]));

  it("names a route off this computer's loopback", () => {
    expect(reachesOtherDevices(routes("https://192.168.1.20:8091"))).toBe(true);
    expect(reachesOtherDevices(routes("https://127.0.0.1:8091", "https://mac.example:8443"))).toBe(true);
  });

  it("is not one with this computer's loopback only: a phone would take it for itself", () => {
    expect(reachesOtherDevices(routes("https://127.0.0.1:8091"))).toBe(false);
    expect(reachesOtherDevices(routes("https://127.8.9.10:8091", "https://localhost:8443"))).toBe(false);
    expect(reachesOtherDevices(routes("https://[::1]:8091"))).toBe(false);
  });
});
