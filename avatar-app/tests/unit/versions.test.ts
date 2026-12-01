/**
 * Whether this App and a Host may talk: release versions compared by their numbers, the protocol
 * revision only within one release, and what the App says to do in each case.
 */
import { describe, expect, it } from "@jest/globals";

import { versionAdvice } from "../../src/components/versions";
import { APP_VERSIONS, PROTOCOL, RELEASE_VERSION, relation, release } from "../../src/protocol";
import { UNCONFIRMED, compatibilityOf, unreadable } from "../../src/services/connection/connection-view";

describe("versions", () => {
  it("compare by their numbers, never as text", () => {
    expect(relation({ version: "0.10.0", protocol: "a" }, { version: "0.9.9", protocol: "b" })).toBe("app_older");
    expect(relation({ version: "0.9.9", protocol: "a" }, { version: "0.10.0", protocol: "b" })).toBe("host_older");
    expect(relation({ version: "1.2.3", protocol: "a" }, { version: "1.2.3", protocol: "a" })).toBe("same");
    expect(relation({ version: "1.2.3", protocol: "a" }, { version: "1.2.3", protocol: "b" })).toBe("protocol_differs");
    expect(relation({ version: "1.2", protocol: "a" }, { version: "1.2.3", protocol: "a" })).toBe("unrecognized");
    expect(release("01.2.3")).toBeNull();
    expect(release("1.12.0")).toEqual([1, 12, 0]);
  });

  it("are this App's package version and its generated protocol revision", () => {
    expect(APP_VERSIONS).toEqual({ version: RELEASE_VERSION, protocol: PROTOCOL });
    expect(release(RELEASE_VERSION)).not.toBeNull();
    expect(PROTOCOL).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("what the App says to do", () => {
  it("names which to upgrade, a build mismatch, or that compatibility cannot be confirmed", () => {
    const host = (version: string, protocol = PROTOCOL) => compatibilityOf({ version, protocol });
    expect(versionAdvice(host("0.0.1")).title).toBe("Upgrade the Host");
    expect(versionAdvice(host("0.0.1")).text).toContain(`Upgrade the Host to ${RELEASE_VERSION}`);
    expect(versionAdvice(host("99.0.0")).title).toBe("Upgrade this App");
    expect(versionAdvice(host("99.0.0")).text).toContain("Upgrade the App to 99.0.0");
    expect(versionAdvice(host(RELEASE_VERSION, "0".repeat(16))).title).toBe("Development builds do not match");
    expect(versionAdvice(UNCONFIRMED).title).toBe("Compatibility cannot be confirmed");
    expect(versionAdvice(UNCONFIRMED).text).toContain("Nothing was sent");
    expect(versionAdvice(unreadable("status")).title).toBe("Unexpected answer");
  });
});
