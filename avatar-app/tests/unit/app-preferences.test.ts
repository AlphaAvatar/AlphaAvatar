/**
 * This App's preferences on this device (its interface language): the system's until something
 * is chosen; a choice shown at once and saved apart, in order, the last one standing; restored
 * by the next start; a save that fails read back before "not saved" is said, and "unknown" when
 * even that cannot be read, checked again without choosing again.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";

import { AppPreferences } from "../../src/services/preferences/app-preferences";
import { settle } from "../support/clock";
import { MemoryRecords } from "../support/stores";

const KEY = "alphaavatar.preferences";
let records: MemoryRecords;

beforeEach(() => {
  records = new MemoryRecords();
});

async function loaded(): Promise<AppPreferences> {
  const preferences = new AppPreferences({ records });
  await preferences.load();
  return preferences;
}

describe("the language, as loaded", () => {
  it("nothing saved: the system's, saved as it is", async () => {
    const preferences = new AppPreferences({ records });
    expect(preferences.snapshot().loaded).toBe(false);
    await preferences.load();
    expect(preferences.snapshot()).toEqual({ loaded: true, language: "system", saved: "system", save: "saved" });
  });

  it("chosen in an earlier run: restored, the same on every load", async () => {
    (await loaded()).choose("zh-Hans");
    await settle();

    const next = new AppPreferences({ records });
    const loading = next.load();
    expect(next.load()).toBe(loading);
    await loading;
    expect(next.snapshot()).toEqual({ loaded: true, language: "zh-Hans", saved: "zh-Hans", save: "saved" });
  });

  it.each([["not JSON"], ['{"language":"fr"}'], ["[]"], ['{"language":null}']])("a record it cannot read (%s): the system's", async (text) => {
    records.values.set(KEY, text);
    expect((await loaded()).snapshot().language).toBe("system");
  });

  it("the store unreadable: shown all the same, following the system; whether anything is saved, unknown", async () => {
    records.faults.fail("get");
    expect((await loaded()).snapshot()).toEqual({ loaded: true, language: "system", saved: "system", save: "unknown" });
  });
});

describe("choosing", () => {
  it("shown at once, then saved", async () => {
    const preferences = await loaded();
    const release = records.faults.hold("set");
    preferences.choose("en");
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: "system", save: "saving" });

    release();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: "en", save: "saved" });
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "en" });
  });

  it("chosen again before the first is saved: written in order, the last one standing, only its outcome shown", async () => {
    const preferences = await loaded();
    const release = records.faults.hold("set");
    const seen: string[] = [];
    preferences.subscribe(() => seen.push(`${preferences.snapshot().language}:${preferences.snapshot().save}`));
    preferences.choose("en");
    preferences.choose("zh-Hans");
    release();
    await settle();

    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: "zh-Hans", save: "saved" });
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "zh-Hans" });
    expect(seen.at(-1)).toBe("zh-Hans:saved");
    expect(seen).not.toContain("zh-Hans:failed");
  });

  it("the language already saved: nothing written", async () => {
    const preferences = await loaded();
    preferences.choose("system");
    await settle();
    expect(records.writes).toBe(0);
  });
});

describe("a save that fails", () => {
  it("read back, the earlier one still there: not saved, the chosen one still shown; saving again saves it", async () => {
    const preferences = await loaded();
    records.faults.fail("set");
    preferences.choose("zh-Hans");
    await settle();
    expect(preferences.snapshot()).toEqual({ loaded: true, language: "zh-Hans", saved: "system", save: "failed" });

    preferences.retry();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: "zh-Hans", save: "saved" });
  });

  it("read back, written after all: saved", async () => {
    const preferences = await loaded();
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    preferences.choose("en");
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: "en", save: "saved" });
  });

  it("not even read back: unknown; checking reads it again, choosing nothing again", async () => {
    const preferences = await loaded();
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get");
    preferences.choose("zh-Hans");
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: "system", save: "unknown" });

    const writes = records.writes;
    const release = records.faults.hold("get");
    preferences.check();
    expect(preferences.snapshot().save).toBe("checking");
    release();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: "zh-Hans", save: "saved" });
    expect(records.writes).toBe(writes);
  });

  it("a check outrun by a new choice: the choice's outcome shown, not the check's", async () => {
    const preferences = await loaded();
    records.faults.fail("set");
    records.faults.fail("get");
    preferences.choose("zh-Hans");
    await settle();
    expect(preferences.snapshot().save).toBe("unknown");

    const release = records.faults.hold("get");
    preferences.check();
    preferences.choose("en");
    release();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: "en", save: "saved" });
  });
});
