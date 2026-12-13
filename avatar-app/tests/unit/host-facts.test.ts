/**
 * A Host's facts in words: each axis apart, unknown kept unknown, what was seen before marked
 * "Last seen" with its time; versions say which side to update; a server error is no version
 * problem; routes, 401 and 403 as the Figma handoff words them; in the page's language.
 */
import { describe, expect, it } from "@jest/globals";

import * as facts from "../../src/components/host/facts";
import { clockTime, pendingState, type FactText } from "../../src/components/host/facts";
import * as versions from "../../src/components/host/versions";
import { en } from "../../src/i18n/messages/en";
import { zhHans } from "../../src/i18n/messages/zh-Hans";
import { APP_VERSIONS } from "../../src/protocol";
import { UNCONFIRMED, compatibilityOf, current, lastSeen, unreadable } from "../../src/services/connection/connection-view";
import { NOW, avatarView, configList, connected, lost, runOf, savedHost, BROWSER, MOBILE } from "../support/screens";

const text = (fact: { title: string; lines?: readonly string[] }) => [fact.title, ...(fact.lines ?? [])].join("\n");

type Args<F> = F extends (...args: [...infer A, FactText]) => unknown ? A : never;
const EN = en.host.facts;
const bound =
  <F extends (...args: never[]) => unknown>(f: F) =>
  (...args: [...Args<F>] | [...Args<F>, FactText]): ReturnType<F> =>
    (f as unknown as (...all: unknown[]) => ReturnType<F>)(...(args.length === f.length ? args : [...args, EN]));
const authorizationFact = bound(facts.authorizationFact);
const avatarFact = bound(facts.avatarFact);
const compatibilityFact = bound(facts.compatibilityFact);
const connectionInUse = bound(facts.connectionInUse);
const hostSummary = bound(facts.hostSummary);
const identityFact = bound(facts.identityFact);
const linkFact = bound(facts.linkFact);
const routesFact = bound(facts.routesFact);
const runningConfigFact = bound(facts.runningConfigFact);
const restartFact = bound(facts.restartFact);
const versionAdvice = (value: Parameters<typeof versions.versionAdvice>[0], text = EN.versions) => versions.versionAdvice(value, text);

describe("a Host's facts", () => {
  it("say unknown for what was never read, and never a value for it", () => {
    const entry = savedHost();
    const state = pendingState(entry);
    expect(identityFact(state, entry, NOW)).toMatchObject({ caption: "Identity · Unknown", title: "Not checked yet" });
    expect(compatibilityFact(state, NOW)).toMatchObject({ caption: "Compatibility · Unknown", title: "Compatibility unknown" });
    expect(avatarFact(state, NOW)).toMatchObject({ caption: "Avatar · Unknown", title: "Unknown" });
    expect(routesFact(state, entry, NOW, MOBILE).title).toBe("Checking routes");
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
    expect(routesFact(lost(connected(entry)), entry, NOW, MOBILE).lines).toContain("A failed request cannot show whether the Host or its Avatar stopped.");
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
    const routes = routesFact(failing, entry, NOW, MOBILE);
    expect(routes.title).toBe("The connection is temporarily unavailable");
    expect(text(routes)).toContain("No update is needed");
    expect(compatibilityFact(failing, NOW).title).toBe("Compatibility unknown");
  });

  it("tell another route answering, a route failing, and no route at all apart, one Host throughout; another route taken says only which (review of 3acfe649, item 8)", () => {
    const entry = savedHost({
      routes: [
        { address: "https://my-mac.local:8091", source: "manual", trust: null },
        { address: "https://my-mac-backup.local:8443", source: "host", trust: null },
      ],
    });
    const backup = connected(entry, { route: { address: "https://my-mac-backup.local:8443", kind: "lan", network: "wifi" } });
    const routes = routesFact(backup, entry, NOW, MOBILE);
    expect(routes.title).toBe("Connected");
    expect(routes.lines).toEqual(expect.arrayContaining(["Current: https://my-mac-backup.local:8443 (local network)", "Same Host identity, verified over this route."]));
    // Taken first, or this network's preferred: nothing says the usual one failed.
    expect(text(routes)).not.toMatch(/backup (route|connection)|unavailable|not taken/i);

    expect(routesFact(connected(entry), entry, NOW, MOBILE).title).toBe("Connected");
    const failed = routesFact(lost(connected(entry)), entry, NOW, MOBILE);
    expect(failed.title).toBe("No route answered");
    expect(failed.lines).toContain("Tried 2 saved routes.");

    const none = savedHost({ routes: [], address: null });
    const nowhere = routesFact(lost(connected(none), "no_route"), none, NOW, MOBILE);
    expect(nowhere.title).toBe("No available route");
    expect(text(nowhere)).toContain("Add an address");
  });

  it("say a browser could not connect without naming a cause it cannot see, and offer no bypass", () => {
    const entry = savedHost();
    const routes = routesFact(lost(connected(entry)), entry, NOW, BROWSER);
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

  it("show a failure during configuration by its stage and reported message, and nothing more", () => {
    const entry = savedHost();
    const failure = { code: "config_invalid", message: "loop.init_config.model is missing", problems: null, stage: "configuration" };
    const state = connected(entry, { avatar: current(avatarView({ state: "failed", run: runOf({ state: "failed", failure }) }), NOW) });
    expect(text(avatarFact(state, NOW))).toContain("Last attempt failed during configuration · loop.init_config.model is missing");
    expect(text(avatarFact(state, NOW))).not.toMatch(/invalid/i);
  });

  it("say the connection in use as the Overview does: the usual one, or the route taken, never the usual one unavailable without a failure seen (review of 3acfe649, item 8); else how it stands", () => {
    const entry = savedHost({
      routes: [
        { address: "https://my-mac.local:8091", source: "manual", trust: null },
        { address: "https://my-mac-backup.local:8443", source: "host", trust: null },
      ],
    });
    expect(connectionInUse(connected(entry), entry, MOBILE)).toEqual(["Usual connection in use"]);
    const backup = connected(entry, { route: { address: "https://my-mac-backup.local:8443", kind: "lan", network: "wifi" } });
    expect(connectionInUse(backup, entry, MOBILE)).toEqual(["Connected over https://my-mac-backup.local:8443"]);
    expect(connectionInUse(lost(connected(entry)), entry, MOBILE)).toEqual(["No route answered"]);
    expect(connectionInUse({ ...connected(entry), supervision: "disconnected" }, entry, MOBILE)).toEqual(["Disconnected on this device"]);
  });

  it("speak the page's language when given its text, English otherwise", () => {
    const entry = savedHost();
    const zh = zhHans.host.facts;
    expect(linkFact(connected(entry), MOBILE, zh).title).toBe("已连接");
    expect(identityFact(connected(entry), entry, NOW, zh)).toMatchObject({ caption: "身份 · 当前", title: "已核对 My Mac" });
    expect(text(avatarFact(connected(entry), NOW, zh))).toContain("刚刚确认。");
    expect(versionAdvice(UNCONFIRMED, zh.versions).title).toBe("兼容性未知");
    expect(routesFact(lost(connected(entry)), entry, NOW, MOBILE, zh).lines).toContain("请求失败无法说明 Host 或它的 Avatar 是否已停止。");
    expect(linkFact(connected(entry), MOBILE).title).toBe("Connected");
  });

  it("show a Host whose choice failed as not being checked, with nothing to check again", () => {
    const entry = savedHost();
    const pending = pendingState(entry, { checking: false });
    expect(routesFact(pending, entry, NOW, MOBILE).title).toBe("Not checked yet");
    expect(pending.supervision).toBe("idle");
  });

  it("show another Host's state for no saved Host but its own", () => {
    const mine = savedHost();
    const other = savedHost({ id: "host-b", name: "Lab Mac" });
    const state = connected(other);
    expect(hostSummary(mine, state).title).toBe("Paired · manage");
    expect(hostSummary(mine, state).lines).toEqual(["Not checked yet."]);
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

// Kept until the Avatar page takes them (review of 3acfe649, item 5), on Setup (review of
// effebfc3, item 3; Figma F00 run source 5587:22467): what runs and a restart waited for, as the
// Host reports each. The saved side is Setup's own cards, tested on that page with these states.
describe("a Host's running configuration", () => {
  it("show an explicit file's run as active with its file named, never its directory", () => {
    const entry = savedHost();
    const state = connected(entry, {
      avatar: current(avatarView({ state: "running", run: runOf({ source: { bundle: null, default: false, file: "/home/owner/configs/custom.yaml" }, target: "/home/owner/configs/custom.yaml" }) }), NOW),
      configs: current(configList(), NOW),
    });
    const running = runningConfigFact(state, NOW);
    expect(running).toMatchObject({ caption: "Active configuration · Current", title: "Explicit file · custom.yaml", lines: expect.arrayContaining(["Started from an explicit file."]) });
    expect(text(running)).not.toContain("/home/owner"); // No private directory (handoff 5587:24038)
  });

  it("say how a bundle was chosen (by name, or as the default at startup), and leave which bundle the saved default is to the saved configuration", () => {
    const entry = savedHost();
    const saved = current(configList({ bundles: [{ name: "home", revision: "1" }, { name: "lab", revision: "1" }], default_bundle: "home" }), NOW);
    const started = (bundle: string, chosenAsDefault: boolean) =>
      connected(entry, { configs: saved, avatar: current(avatarView({ state: "running", run: runOf({ source: { bundle, default: chosenAsDefault, file: null }, target: chosenAsDefault ? null : bundle }) }), NOW) });

    // The default bundle, named explicitly: started by name, never called the default for it.
    const named = runningConfigFact(started("home", false), NOW);
    expect(named.title).toBe("Bundle · home");
    expect(named.lines).toContain("Started by name.");
    expect(text(named)).not.toMatch(/default/i);

    expect(runningConfigFact(started("home", true), NOW).lines).toContain("Default at startup.");
    expect(text(runningConfigFact(started("lab", false), NOW))).not.toMatch(/default/i);
  });

  it("say a run ended as its last run: its source, how it was chosen, its state and failure as reported", () => {
    const entry = savedHost();
    const failure = { code: "x", message: "error: ValueError", problems: null, stage: "construct Host" };
    const state = connected(entry, { avatar: current(avatarView({ state: "failed", run: runOf({ state: "failed", source: { bundle: "lab", default: true, file: null }, target: null, failure }) }), NOW) });
    const last = runningConfigFact(state, NOW);
    expect(last).toMatchObject({ caption: "Last run · Current", title: "Bundle · lab" });
    expect(last.lines).toEqual(expect.arrayContaining(["Failed · Default at startup.", "Last attempt failed during construct Host · error: ValueError"]));
    expect(runningConfigFact(connected(entry), NOW)).toMatchObject({ title: "Not running", lines: expect.arrayContaining(["No run reported since the Host started."]) });
  });

  it("never show the running configuration under the bundles' freshness: an Avatar read now, bundles read before; one read before, its source said unknown now", () => {
    const entry = savedHost();
    const before = NOW - 5 * 60_000;
    const run = runOf({ source: { bundle: "home", default: false, file: null }, target: "home" });
    const state = connected(entry, {
      avatar: current(avatarView({ state: "running", run }), NOW),
      configs: lastSeen(current(configList({ bundles: [{ name: "home", revision: "1" }], default_bundle: "home" }), before)),
    });
    const running = runningConfigFact(state, NOW);
    expect(running.caption).toBe("Active configuration · Current");
    expect(text(running)).not.toMatch(/default bundle|saved/i);
    expect(text(running)).not.toContain(clockTime(before));

    const old = runningConfigFact(connected(entry, { avatar: lastSeen(current(avatarView({ state: "running", run }), before)) }), NOW);
    expect(old.title).toBe("Last seen: Bundle · home");
    expect(old.lines).toContain("Current source unknown.");
  });

  it("title a run starting with no source reported as such: what was asked for, not confirmed active", () => {
    const entry = savedHost();
    const starting = connected(entry, { avatar: current(avatarView({ state: "starting", run: runOf({ state: "starting", source: null, target: "lab" }) }), NOW) });
    expect(runningConfigFact(starting, NOW)).toMatchObject({ title: "Source not reported yet", lines: expect.arrayContaining(["Requested: lab · not confirmed active"]) });
    expect(restartFact(starting, NOW)).toMatchObject({ title: "Restart status unknown", lines: expect.arrayContaining(["Wait for this Host to report the active source and restart status."]) });
  });

  it("say a restart required, with the files changed, only as a current report says it", () => {
    const entry = savedHost();
    const state = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf(), restart_required: true, changed_files: ["bundles/home.yaml"] }), NOW) });
    expect(restartFact(state, NOW)).toMatchObject({ caption: "Avatar · Current", title: "Restart required", lines: expect.arrayContaining(["This Host reports a restart is needed. Saving did not change this run.", "Changed: bundles/home.yaml"]) });
  });

  it("read no restart required as none reported for a run, as not applicable with none, unknown before it is read and when the report is out of date", () => {
    const entry = savedHost();
    const none = restartFact(connected(entry, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW) }), NOW);
    expect(none.title).toBe("No restart reported");
    expect(text(none)).toContain("This does not establish that all saved settings are active.");
    // A new, empty Host: stopped, nothing run.
    expect(restartFact(connected(entry), NOW).title).toBe("No active run");
    expect(restartFact(connected(entry, { avatar: current(avatarView({ state: "failed", run: runOf({ state: "failed" }) }), NOW) }), NOW).title).toBe("No active run");
    expect(restartFact(pendingState(entry), NOW).title).toBe("Restart status unknown");
    const stale = restartFact(connected(entry, { avatar: lastSeen(current(avatarView({ state: "running", run: runOf(), restart_required: true }), NOW - 60_000)) }), NOW);
    expect(stale).toMatchObject({ title: "Restart status unknown", lines: ["The last report is out of date. Check the current Avatar state before acting."] });
    for (const state of [connected(entry), pendingState(entry)]) expect(text(restartFact(state, NOW))).not.toMatch(/have not changed/);
  });
});
