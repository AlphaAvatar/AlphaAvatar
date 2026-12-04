/**
 * A Host's facts in words: each axis apart, unknown kept unknown, what was seen before marked
 * "Last seen" with its time; versions say which side to update; a server error is no version
 * problem; routes, 401, 403 and configuration as the Figma handoff words them.
 */
import { describe, expect, it } from "@jest/globals";

import {
  authorizationFact,
  avatarFact,
  clockTime,
  compatibilityFact,
  diagnosticFact,
  hostSummary,
  identityFact,
  pendingState,
  restartFact,
  routesFact,
  runningConfigFact,
  savedConfigFact,
} from "../../src/components/host/facts";
import { versionAdvice } from "../../src/components/host/versions";
import { APP_VERSIONS } from "../../src/protocol";
import { UNCONFIRMED, compatibilityOf, current, unreadable } from "../../src/services/connection/connection-view";
import { NOW, avatarView, configList, connected, lost, runOf, savedHost } from "../support/screens";

const text = (fact: { title: string; lines?: readonly string[] }) => [fact.title, ...(fact.lines ?? [])].join("\n");

describe("a Host's facts", () => {
  it("say unknown for what was never read, and never a value for it", () => {
    const entry = savedHost();
    const state = pendingState(entry);
    expect(identityFact(state, entry, NOW)).toMatchObject({ caption: "Identity · Unknown", title: "Not checked yet" });
    expect(compatibilityFact(state, NOW)).toMatchObject({ caption: "Compatibility · Unknown", title: "Compatibility unknown" });
    expect(avatarFact(state, NOW)).toMatchObject({ caption: "Avatar · Unknown", title: "Unknown" });
    expect(runningConfigFact(state, NOW).title).toBe("Unknown");
    expect(savedConfigFact(state, NOW).title).toBe("Unknown");
    expect(restartFact(state, NOW).title).toBe("Unknown");
    expect(routesFact(state, entry, NOW, false).title).toBe("Checking routes");
  });

  it("mark facts current with when they were checked, and facts from before the connection was lost as last seen, with their time", () => {
    const entry = savedHost();
    const now = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW - 5_000) });
    expect(avatarFact(now, NOW)).toMatchObject({ caption: "Avatar · Current", title: "Running", tone: "running" });
    expect(text(avatarFact(now, NOW))).toContain("Checked just now.");

    const then = lost(now);
    const avatar = avatarFact(then, NOW);
    expect(avatar.caption).toBe(`Avatar · Last seen ${clockTime(NOW - 5_000)}`);
    expect(avatar.title).toBe("Last seen: Running");
    expect(text(avatar)).toContain("this does not mean the Avatar stopped");
    expect(text(avatar)).not.toMatch(/^Stopped/m);
    expect(identityFact(then, entry, NOW).title).toBe("Last seen: My Mac verified");
  });

  it("say stopped only for a current answer that says so", () => {
    const entry = savedHost();
    expect(avatarFact(connected(entry), NOW).title).toBe("Stopped");
    expect(avatarFact(lost(connected(entry)), NOW).title).toBe("Last seen: Stopped");
    expect(routesFact(lost(connected(entry)), entry, NOW, false).lines).toContain("A failed request cannot show whether the Host or its Avatar stopped.");
  });

  it("name which side to update, matching builds for the same version, and guess nothing when the version is unreadable", () => {
    const older = { ...APP_VERSIONS, version: "0.0.1" };
    const newer = { ...APP_VERSIONS, version: "99.0.0" };
    expect(versionAdvice(compatibilityOf(older)).title).toBe("Update the Host to match this App");
    expect(versionAdvice(compatibilityOf(newer)).title).toBe("Update this App to match the Host");
    expect(versionAdvice(compatibilityOf({ ...APP_VERSIONS, protocol: "0".repeat(16) }))).toMatchObject({
      title: "These builds do not match",
      text: expect.stringContaining("Use matching App and Host builds"),
    });
    const unknown = versionAdvice(UNCONFIRMED);
    expect(unknown.title).toBe("Compatibility unknown");
    expect(unknown.text).toContain("No upgrade target is guessed");
    expect(unknown.text).not.toMatch(/Update|Upgrade the/);
    expect(versionAdvice(unreadable("status")).title).toBe("Unexpected answer");
    expect(versionAdvice(compatibilityOf(APP_VERSIONS)).title).toBe("Compatible");
  });

  it("call a server error (a 5xx, at /hello too) a temporary unavailability, apart from compatibility, with no update", () => {
    const entry = savedHost();
    const state = connected(entry, { compatibility: { freshness: "unknown" } });
    const failing = { ...state, link: { ...state.link, state: "reachable" as const, reason: "server" as const } };
    const routes = routesFact(failing, entry, NOW, false);
    expect(routes.title).toBe("The connection is temporarily unavailable");
    expect(text(routes)).toContain("No update is needed");
    expect(compatibilityFact(failing, NOW).title).toBe("Compatibility unknown");
  });

  it("tell a backup route answering, a route failing, and no route at all apart, one Host throughout", () => {
    const entry = savedHost({
      routes: [
        { address: "https://my-mac.local:8091", source: "manual", trust: null },
        { address: "https://my-mac-backup.local:8443", source: "host", trust: null },
      ],
    });
    const backup = connected(entry, { route: { address: "https://my-mac-backup.local:8443", kind: "lan", network: "wifi" } });
    const routes = routesFact(backup, entry, NOW, false);
    expect(routes.title).toBe("Connected via backup route");
    expect(routes.lines).toEqual(expect.arrayContaining(["Current: https://my-mac-backup.local:8443 (local network)", "Not taken this time: https://my-mac.local:8091", "Same Host identity, verified over this route."]));

    expect(routesFact(connected(entry), entry, NOW, false).title).toBe("Connected");
    const failed = routesFact(lost(connected(entry)), entry, NOW, false);
    expect(failed.title).toBe("No route answered");
    expect(failed.lines).toContain("Tried 2 saved routes.");

    const none = savedHost({ routes: [], address: null });
    const nowhere = routesFact(lost(connected(none), "no_route"), none, NOW, false);
    expect(nowhere.title).toBe("No available route");
    expect(text(nowhere)).toContain("Add an address");
  });

  it("say a browser could not connect without naming a cause it cannot see, and offer no bypass", () => {
    const entry = savedHost();
    const routes = routesFact(lost(connected(entry)), entry, NOW, true);
    expect(routes.title).toBe("The browser could not connect");
    expect(text(routes)).toContain("There is no bypass");
  });

  it("keep a 403 apart from a 401, and pairing again only after a 401's credential was removed", () => {
    const entry = savedHost();
    const forbidden = authorizationFact(connected(entry, { authorization: current({ state: "insufficient", scopes: ["manage"], because: null, cleanup: null, storage: null }, NOW) }), entry, NOW);
    expect(forbidden.title).toBe("This device lacks management permission");
    expect(text(forbidden)).toContain("Pairing again is not the fix");

    const rejected = (cleanup: "cleared" | "unknown" | null) =>
      authorizationFact(connected(entry, { authorization: current({ state: "rejected", scopes: [], because: null, cleanup, storage: null }, NOW) }), entry, NOW);
    expect(rejected("cleared").title).toBe("This device's authorization was rejected");
    expect(text(rejected("cleared"))).toContain("pair again to manage this Host");
    expect(text(rejected("unknown"))).toContain("outcome unknown");
    expect(text(rejected(null))).toContain("Removing it from this device…");
  });

  it("say a credential that cannot be read is not \"not paired\"", () => {
    const entry = savedHost();
    const fact = authorizationFact(connected(entry, { authorization: current({ state: "storage_failed", scopes: [], because: null, cleanup: null, storage: "read_failed" }, NOW) }), entry, NOW);
    expect(fact.title).toBe("Couldn't read this device's access");
    expect(text(fact)).toContain('This is not "not paired"');
  });

  it("show an explicit file's run as running with its real source, and no bundle as not established unconfigured", () => {
    const entry = savedHost();
    const state = connected(entry, {
      avatar: current(avatarView({ state: "running", run: runOf({ source: { bundle: null, default: false, file: "/home/owner/configs/custom.yaml" }, target: "/home/owner/configs/custom.yaml" }) }), NOW),
      configs: current(configList(), NOW),
    });
    expect(runningConfigFact(state, NOW)).toMatchObject({ title: "Explicit file · custom.yaml", lines: expect.arrayContaining(["Running · Source: /home/owner/configs/custom.yaml"]) });
    const saved = savedConfigFact(state, NOW);
    expect(saved.title).toBe("No bundles found");
    expect(text(saved)).toContain("does not establish that the Host is unconfigured");
    expect(text(saved)).toContain("Default bundle: not set.");
    expect(text(saved)).not.toMatch(/not configured|unconfigured\./);
  });

  it("never label a bundle started by name the default", () => {
    const entry = savedHost();
    const named = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf({ source: { bundle: "lab", default: false, file: null }, target: "lab" }) }), NOW) });
    expect(runningConfigFact(named, NOW).title).toBe("Bundle · lab");
    expect(text(runningConfigFact(named, NOW))).toContain("not the default bundle");
    const byDefault = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW) });
    expect(text(runningConfigFact(byDefault, NOW))).toContain("Started as the default bundle.");
  });

  it("show a failure during configuration by its stage and reported message, and nothing more", () => {
    const entry = savedHost();
    const failure = { code: "config_invalid", message: "loop.init_config.model is missing", problems: null, stage: "configuration" };
    const state = connected(entry, { avatar: current(avatarView({ state: "failed", run: runOf({ state: "failed", failure }) }), NOW) });
    expect(text(avatarFact(state, NOW))).toContain("Last attempt failed during configuration · loop.init_config.model is missing");
    expect(runningConfigFact(state, NOW).title).toBe("Not running");
    expect(text(runningConfigFact(state, NOW))).toContain("Last attempt failed during configuration");
    expect(text(runningConfigFact(state, NOW))).not.toMatch(/invalid/i);
  });

  it("say saved changes need a restart, and keep the diagnostic input unknown", () => {
    const entry = savedHost();
    const state = connected(entry, { avatar: current(avatarView({ restart_required: true, changed_files: ["bundles/home.yaml"] }), NOW) });
    expect(restartFact(state, NOW)).toMatchObject({ title: "Saved changes require restart", lines: expect.arrayContaining(["Changed: bundles/home.yaml"]) });
    expect(diagnosticFact()).toMatchObject({ caption: "Diagnostic input · Unknown", title: "Unknown" });
  });

  it("show another Host's state for no saved Host but its own", () => {
    const mine = savedHost();
    const other = savedHost({ id: "host-b", name: "Lab Mac" });
    const state = connected(other);
    expect(hostSummary(mine, state).title).toBe("Paired · manage");
    expect(hostSummary(mine, state).lines).toEqual(["Checked when you open it: only the Host being managed is checked."]);
    expect(hostSummary(other, state).title).toBe("Connected · Paired · manage");
  });

  it("say what answered instead when another identity answers, or the key is not one the Host lists", () => {
    const entry = savedHost();
    const changed = identityFact(connected(entry, { identity: current({ state: "changed", recordedHostId: "hostid-a", observedHostId: "hostid-x", fingerprint: null, problem: null }, NOW) }), entry, NOW);
    expect(changed.title).toBe("Another Host answered");
    expect(text(changed)).toContain("Your saved access was not sent");
    const unlisted = identityFact(connected(entry, { identity: current({ state: "unverified", recordedHostId: "hostid-a", observedHostId: null, fingerprint: null, problem: "not_listed" }, NOW) }), entry, NOW);
    expect(unlisted.title).toBe("Connection key not authorized");
  });
});
