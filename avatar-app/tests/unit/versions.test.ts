/**
 * Whether this App and a Host may talk: release versions compared by their numbers, the protocol
 * revision only within one release, and what the App says to do in each case.
 */
import { describe, expect, it } from "@jest/globals";

import * as versions from "../../src/components/host/versions";
import { en } from "../../src/i18n/messages/en";
import { APP_VERSIONS, PROTOCOL, RELEASE_VERSION, relation, release } from "../../src/protocol";
import { UNCONFIRMED, compatibilityOf, unreadable } from "../../src/services/connection/connection-view";

const versionAdvice = (value: Parameters<typeof versions.versionAdvice>[0]) => versions.versionAdvice(value, en.host.facts.versions);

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
  it("names which side to update, a build mismatch, or that compatibility is unknown, with no target guessed", () => {
    const host = (version: string, protocol = PROTOCOL) => compatibilityOf({ version, protocol });
    expect(versionAdvice(host("0.0.1")).title).toBe("Update the Host to match this App");
    expect(versionAdvice(host("0.0.1")).text).toBe(`The Host runs 0.0.1; this App is ${RELEASE_VERSION}.`);
    expect(versionAdvice(host("99.0.0")).title).toBe("Update this App to match the Host");
    expect(versionAdvice(host("99.0.0")).text).toBe(`This App is ${RELEASE_VERSION}; the Host runs 99.0.0.`);
    expect(versionAdvice(host(RELEASE_VERSION, "0".repeat(16))).title).toBe("These builds do not match");
    expect(versionAdvice(UNCONFIRMED).title).toBe("Compatibility unknown");
    expect(versionAdvice(UNCONFIRMED).text).toContain("Nothing was sent but the version check");
    expect(versionAdvice(UNCONFIRMED).text).not.toContain(RELEASE_VERSION);
    expect(versionAdvice(unreadable("status")).title).toBe("Unexpected answer");
  });
});
