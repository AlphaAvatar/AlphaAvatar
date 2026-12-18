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
    expect(preferences.snapshot()).toEqual({ loaded: true, language: "system", reduceMotion: false, reduceTransparency: false, saved: { language: "system", reduceMotion: false, reduceTransparency: false }, save: "saved", saves: { language: "saved", reduceMotion: "saved", reduceTransparency: "saved" } });
  });

  it("chosen in an earlier run: restored, the same on every load", async () => {
    (await loaded()).choose("zh-Hans");
    await settle();

    const next = new AppPreferences({ records });
    const loading = next.load();
    expect(next.load()).toBe(loading);
    await loading;
    expect(next.snapshot()).toEqual({ loaded: true, language: "zh-Hans", reduceMotion: false, reduceTransparency: false, saved: { language: "zh-Hans", reduceMotion: false, reduceTransparency: false }, save: "saved", saves: { language: "saved", reduceMotion: "saved", reduceTransparency: "saved" } });
  });

  it.each([["not JSON"], ['{"language":"fr"}'], ["[]"], ['{"language":null}']])("a record it cannot read (%s): the system's", async (text) => {
    records.values.set(KEY, text);
    expect((await loaded()).snapshot().language).toBe("system");
  });

  it("the store unreadable: shown all the same, following the system; whether anything is saved, unknown", async () => {
    records.faults.fail("get");
    expect((await loaded()).snapshot()).toEqual({ loaded: true, language: "system", reduceMotion: false, reduceTransparency: false, saved: null, save: "unknown", saves: { language: "unknown", reduceMotion: "unknown", reduceTransparency: "unknown" } });
  });
});

describe("choosing", () => {
  it("shown at once, then saved", async () => {
    const preferences = await loaded();
    const release = records.faults.hold("set");
    preferences.choose("en");
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: { language: "system" }, save: "saving" });

    release();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: { language: "en" }, save: "saved" });
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "en", reduceMotion: false, reduceTransparency: false });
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

    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: { language: "zh-Hans" }, save: "saved" });
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "zh-Hans", reduceMotion: false, reduceTransparency: false });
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
    expect(preferences.snapshot()).toEqual({ loaded: true, language: "zh-Hans", reduceMotion: false, reduceTransparency: false, saved: { language: "system", reduceMotion: false, reduceTransparency: false }, save: "failed", saves: { language: "failed", reduceMotion: "saved", reduceTransparency: "saved" } });

    preferences.retry();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: { language: "zh-Hans" }, save: "saved" });
  });

  it("read back, written after all: saved", async () => {
    const preferences = await loaded();
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    preferences.choose("en");
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: { language: "en" }, save: "saved" });
  });

  it("not even read back: unknown; checking reads it again, choosing nothing again", async () => {
    const preferences = await loaded();
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get");
    preferences.choose("zh-Hans");
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: { language: "system" }, save: "unknown" });

    const writes = records.writes;
    const release = records.faults.hold("get");
    preferences.check();
    expect(preferences.snapshot().save).toBe("checking");
    release();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "zh-Hans", saved: { language: "zh-Hans" }, save: "saved" });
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
    expect(preferences.snapshot()).toMatchObject({ language: "en", saved: { language: "en" }, save: "saved" });
  });
});

describe("the App's own Reduce motion and Reduce transparency (Figma Group / Accessibility 5702:97910)", () => {
  it("off until chosen; chosen, shown at once and saved with the language in one record; restored by the next start", async () => {
    const preferences = await loaded();
    expect(preferences.snapshot()).toMatchObject({ reduceMotion: false, reduceTransparency: false });
    preferences.choose("zh-Hans");
    preferences.reduce("motion", true);
    expect(preferences.snapshot()).toMatchObject({ reduceMotion: true, reduceTransparency: false, save: "saving" });
    preferences.reduce("transparency", true);
    await settle();
    expect(preferences.snapshot()).toMatchObject({ reduceMotion: true, reduceTransparency: true, saved: { language: "zh-Hans", reduceMotion: true, reduceTransparency: true }, save: "saved" });
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "zh-Hans", reduceMotion: true, reduceTransparency: true });

    const next = await loaded();
    expect(next.snapshot()).toMatchObject({ language: "zh-Hans", reduceMotion: true, reduceTransparency: true, save: "saved" });
    next.reduce("motion", false);
    await settle();
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "zh-Hans", reduceMotion: false, reduceTransparency: true });
  });

  it.each([['{"language":"en","reduceMotion":"yes"}'], ['{"language":"en","reduceTransparency":1}'], ['{"language":"en"}']])("a reduction it cannot read (%s) is off, the language kept", async (text) => {
    records.values.set(KEY, text);
    expect((await loaded()).snapshot()).toMatchObject({ language: "en", reduceMotion: false, reduceTransparency: false });
  });

  it("the same as saved: nothing written; a save that fails: read back, not saved, the choice still shown, saved again on Save again", async () => {
    const preferences = await loaded();
    preferences.reduce("motion", false);
    await settle();
    expect(records.writes).toBe(0);

    records.faults.fail("set");
    preferences.reduce("transparency", true);
    await settle();
    expect(preferences.snapshot()).toMatchObject({ reduceTransparency: true, saved: { reduceTransparency: false }, save: "failed" });
    preferences.retry();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ reduceTransparency: true, saved: { reduceTransparency: true }, save: "saved" });
  });
});

describe("review of 7eedba66, P2: each choice's own save", () => {
  it("a failed save of a reduction is never the language's: the language last saved is saved, the reduction not; a later language change shares the record's outcome", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    const preferences = await loaded();
    records.faults.fail("set");
    preferences.reduce("motion", true);
    await settle();
    const failed = preferences.snapshot();
    expect(failed.save).toBe("failed");
    expect(failed.saves).toEqual({ language: "saved", reduceMotion: "failed", reduceTransparency: "saved" });

    const release = records.faults.hold("set");
    preferences.choose("zh-Hans");
    expect(preferences.snapshot().saves).toEqual({ language: "saving", reduceMotion: "saving", reduceTransparency: "saved" });
    release();
    await settle();
    expect(preferences.snapshot().saves).toEqual({ language: "saved", reduceMotion: "saved", reduceTransparency: "saved" });
  });

  it("nothing read at all (the store unreadable): nothing known saved, every choice as the record, unknown", async () => {
    records.faults.fail("get");
    const preferences = await loaded();
    expect(preferences.snapshot().saves).toEqual({ language: "unknown", reduceMotion: "unknown", reduceTransparency: "unknown" });
  });
});

describe("review of ef7fd3b7, P2: a choice back to its saved value is saved only when no write since may have changed it", () => {
  it("English → 中文 → English quickly, the first written, the second failing and not read back: the language not known (中文 stored), never saved; choosing English again writes it", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    const preferences = await loaded();
    records.faults.fail("set", 1, { skip: 1 }); // The second write fails, undone
    records.faults.fail("get"); // and its read back
    preferences.choose("zh-Hans");
    preferences.choose("en");
    await settle();
    expect(JSON.parse(records.values.get(KEY)!).language).toBe("zh-Hans");
    expect(preferences.snapshot()).toMatchObject({ language: "en", save: "unknown", saved: { language: "zh-Hans" } });
    expect(preferences.snapshot().saves).toEqual({ language: "unknown", reduceMotion: "saved", reduceTransparency: "saved" });

    const writes = records.writes;
    preferences.choose("en"); // Not skipped: English is not known saved
    await settle();
    expect(records.writes).toBe(writes + 1);
    expect(JSON.parse(records.values.get(KEY)!).language).toBe("en");
    expect(preferences.snapshot().saves).toEqual({ language: "saved", reduceMotion: "saved", reduceTransparency: "saved" });
  });

  it("the same, read back later: not saved, 中文 as stored; saved again: saved", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    const preferences = await loaded();
    records.faults.fail("set", 1, { skip: 1 });
    records.faults.fail("get");
    preferences.choose("zh-Hans");
    preferences.choose("en");
    await settle();
    expect(preferences.snapshot().saves.language).toBe("unknown");

    preferences.check();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ language: "en", save: "failed", saved: { language: "zh-Hans" } });
    expect(preferences.snapshot().saves.language).toBe("failed");
    preferences.retry();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ save: "saved", saved: { language: "en" } });
    expect(preferences.snapshot().saves.language).toBe("saved");
  });

  it("the first write done though it said it failed, not read back; back to the original, its write and read back failing too: not known, never saved; read back: not saved, as stored", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    const preferences = await loaded();
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get");
    preferences.choose("zh-Hans");
    await settle();
    expect(preferences.snapshot().saves.language).toBe("unknown");

    records.faults.fail("set");
    records.faults.fail("get");
    preferences.choose("en");
    await settle();
    expect(JSON.parse(records.values.get(KEY)!).language).toBe("zh-Hans");
    expect(preferences.snapshot()).toMatchObject({ language: "en", save: "unknown" });
    expect(preferences.snapshot().saves).toEqual({ language: "unknown", reduceMotion: "saved", reduceTransparency: "saved" });

    preferences.check();
    await settle();
    expect(preferences.snapshot()).toMatchObject({ save: "failed", saved: { language: "zh-Hans" } });
    expect(preferences.snapshot().saves.language).toBe("failed");
  });

  it("back to the saved value while a write of another is under way: saving, not saved, until the writes settle", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    const preferences = await loaded();
    const release = records.faults.hold("set");
    preferences.choose("zh-Hans");
    preferences.choose("en");
    expect(preferences.snapshot().saves.language).toBe("saving"); // 中文 may still be written
    release();
    await settle();
    expect(preferences.snapshot().saves.language).toBe("saved");
    expect(JSON.parse(records.values.get(KEY)!).language).toBe("en");
  });
});
