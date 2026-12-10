/**
 * Links the system opens, as Expo Router reads them on iOS (src/app/+native-intent.ts; review of
 * 4a8557c9). Expo Router's own reading of a deep link (`extractExpoPathFromURL`, then
 * `parseQueryParams`, both its own code here) decodes the query twice: the Host's invitation,
 * whose expiry is `…+00:00`, came out unreadable, as the iOS App run 48608534634 showed ("This is
 * not a connection invitation"). Through the App's native intent it is read as written, every
 * route kept, whether it started the App or came while it ran.
 */
import { describe, expect, it } from "@jest/globals";
import { extractExpoPathFromURL } from "expo-router/build/fork/extractPathFromURL";
import { parseQueryParams } from "expo-router/build/fork/getStateFromPath-forks";

import { redirectSystemPath } from "../../src/app/+native-intent";
import { invitationOf } from "../../src/app/pair";
import { InvitationError, parseInvitation } from "../../src/protocol";

const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEU8JGTrjL27y3oa8SaPC6nhnhedgACcnE7D3jj2695u_ls8psb4vpEXDiH-PFwzo_4RGioFRLWbHUDfvNI627fQ";
const EXPIRES = "2026-12-10T18:30:29.016687+00:00"; // As the Host writes it
const ROUTES = ["https://192.0.2.10:8092", "http://127.0.0.1:8092"];
/** The Host's invitation link, encoded as the Host encodes it (Python's urlencode). */
const LINK =
  `alphaavatar://pair?v=2&ik=${KEY}&code=ABCD-EFGH&g=392f6b50edbd4886&expires=${encodeURIComponent(EXPIRES)}` +
  ROUTES.map((route) => `&r=${encodeURIComponent(route)}`).join("");

/** The route's parameters, as Expo Router reads a URL it is given (its path, then its query). */
function paramsOf(url: string) {
  const path = extractExpoPathFromURL([], url);
  const at = path.startsWith("/") ? path : `/${path}`;
  expect(at.split("?")[0]).toBe("/pair");
  return parseQueryParams(at, { name: "pair" } as never, undefined, undefined) ?? {};
}

describe("the system's links, as Expo Router reads them on iOS", () => {
  it.each([true, false])("the Host's invitation, starting the App (%s) or coming while it runs: read as written, its expiry and every route kept", (initial) => {
    const read = parseInvitation(invitationOf(paramsOf(redirectSystemPath({ path: LINK, initial })))!);
    expect(read).toMatchObject({ routes: ROUTES, code: "ABCD-EFGH", generation: "392f6b50edbd4886", identityKey: KEY, expiresAt: Date.parse(EXPIRES) });
  });

  it("without it, Expo Router's own reading changes the expiry (`+` read as a space): the invitation unreadable", () => {
    const params = paramsOf(LINK);
    expect(params.expires).toBe(EXPIRES.replace("+", " "));
    expect(() => parseInvitation(invitationOf(params)!)).toThrow(InvitationError);
  });

  it.each([
    ["alphaavatar:///pair?v=2&x=a%2Bb", "/pair?v=2&x=a%2Bb"],
    ["alphaavatar://pair", "/pair"],
    ["ALPHAAVATAR://pair?v=2#here", "/pair?v=2#here"],
    ["https://example.com/pair?v=2", "https://example.com/pair?v=2"],
    ["exp://192.168.1.2:8081/--/pair?v=2", "exp://192.168.1.2:8081/--/pair?v=2"],
  ])("%s: routed as %s", (path, routed) => {
    expect(redirectSystemPath({ path, initial: false })).toBe(routed);
  });
});
