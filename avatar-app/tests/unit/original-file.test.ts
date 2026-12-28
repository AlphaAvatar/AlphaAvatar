/**
 * A configuration file's text edited in Setup (Batch 3 Setup unit C review): the edit kept over
 * the file it was made over and saved over that revision alone; a file saved meanwhile merged
 * with it, line by line, overlaps the person's to decide; a write the Host tells ended without
 * its result taken as it says.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type ConfigText, type EndedOperationView, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { conflictsOf, merge3, mergedText } from "../../src/services/hosts/host/setup/file/merge";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { OriginalFile } from "../../src/services/hosts/host/setup/file/original-file";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");
const R1 = `sha256:${"1".repeat(64)}`;
const R2 = `sha256:${"2".repeat(64)}`;
const R3 = `sha256:${"3".repeat(64)}`;
const TEXT = ["# Voice, by hand", "stt:", "  plugin: openai_segment  # mine", "  init_config:", "    language: zh", "tts:", "  plugin: openai", ""].join("\n");

describe("merging a text edited with the text saved meanwhile", () => {
  it("takes what one side changed, once what both changed alike, and leaves the rest to decide", () => {
    const mine = TEXT.replace("language: zh", "language: en");
    const theirs = TEXT.replace("plugin: openai\n", "plugin: voiceai\n");
    const merged = merge3(TEXT, mine, theirs);
    expect(conflictsOf(merged)).toEqual([]);
    expect(mergedText(merged, [])).toBe(TEXT.replace("language: zh", "language: en").replace("plugin: openai\n", "plugin: voiceai\n"));
    expect(mergedText(merge3(TEXT, mine, mine), [])).toBe(mine);

    const other = TEXT.replace("language: zh", "language: de");
    const overlapping = merge3(TEXT, mine, other);
    expect(conflictsOf(overlapping)).toEqual([{ kind: "conflict", base: ["    language: zh"], mine: ["    language: en"], theirs: ["    language: de"] }]);
    expect(mergedText(overlapping, [null])).toBeNull();
    expect(mergedText(overlapping, ["theirs"])).toBe(other);
    // Lines added at the same place, otherwise, overlap too.
    const added = (line: string) => TEXT.replace("tts:\n", `${line}\ntts:\n`);
    expect(conflictsOf(merge3(TEXT, added("# a"), added("# b")))).toHaveLength(1);
  });

  it("keeps each side's changes to lines next to each other, and leaves only the lines both changed to decide", () => {
    const base = "a\nb\nc\nd";
    const adjacent = merge3(base, "A\nb\nc\nd", "a\nB\nc\nd");
    expect(conflictsOf(adjacent)).toEqual([]);
    expect(mergedText(adjacent, [])).toBe("A\nB\nc\nd");

    // Only b changed on both sides: a, changed here alone, and c, saved meanwhile alone, stay whatever is decided for b.
    const around = merge3(base, "A\nB1\nc\nd", "a\nB2\nC\nd");
    expect(conflictsOf(around)).toEqual([{ kind: "conflict", base: ["b"], mine: ["B1"], theirs: ["B2"] }]);
    expect(mergedText(around, ["mine"])).toBe("A\nB1\nC\nd");
    expect(mergedText(around, ["theirs"])).toBe("A\nB2\nC\nd");
  });

  it("places lines added beside lines the other side changed; lines added at one place, or inside what the other replaced, are to decide", () => {
    const base = "a\nb\nc";
    expect(mergedText(merge3(base, "a\nX\nb\nc", "a\nB\nc"), [])).toBe("a\nX\nB\nc");
    expect(mergedText(merge3(base, "a\nb\nX\nc", "a\nB\nc"), [])).toBe("a\nB\nX\nc");
    expect(mergedText(merge3(base, "X\na\nb\nc", "A\nb\nc"), [])).toBe("X\nA\nb\nc");
    expect(mergedText(merge3(base, "a\nb\nc\nX", "a\nb\nC"), [])).toBe("a\nb\nC\nX");
    expect(mergedText(merge3(base, "a\nX\nb\nc", "a\nX\nb\nc"), [])).toBe("a\nX\nb\nc");
    expect(conflictsOf(merge3(base, "a\nX\nb\nc", "a\nY\nb\nc"))).toEqual([{ kind: "conflict", base: [], mine: ["X"], theirs: ["Y"] }]);
    // Two lines replaced by one elsewhere; a line added between them here.
    expect(conflictsOf(merge3("a\nb\nc\nd", "a\nb\nY\nc\nd", "a\nZ\nd"))).toEqual([{ kind: "conflict", base: ["b", "c"], mine: ["b", "Y", "c"], theirs: ["Z"] }]);
  });
});

/** The Host as the page sees it: the file as it is now, and what it answers a write. */
class Host {
  file: ConfigText = { kind: "profiles", name: "alpha/plugins/foundation/voice/main", revision: R1, text: TEXT, editable: true, problem: null };
  readonly asked: OperationAsk[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async () => {
    throw new HostError("conflict", "saved since", { status: 409, code: "revision_conflict" });
  };
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });

  client(): HostClient {
    return {
      readConfig: async () => this.file,
      startOperation: (ask: OperationAsk) => {
        this.asked.push(ask);
        return this.start(ask);
      },
      operationRequest: (key: string) => this.request(key),
      operations: async () => ({ operations: [], journal: READING }),
      operation: async () => {
        throw new HostError("unreachable", "no route");
      },
    } as unknown as HostClient;
  }
}

let locks = 0;
function pageOf(records: MemoryRecords, secrets: MemorySecrets, host: Host): OriginalFile {
  locks += 1;
  const store = new HeldOperations({ records, secrets, lock: runtimeLock(`file-${locks}`), sha256 });
  const client = host.client();
  const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => (signal.aborted ? Promise.reject(signal.reason) : work(client, signal));
  const operations = new HostOperations({ operate }, store.scope("entry-1", "remembered"), { sha256 });
  const edits = new SetupDrafts({ secrets }).edits("entry-1", "remembered");
  return new OriginalFile({ port: { operate }, operations, kind: "profiles", name: "alpha/plugins/foundation/voice/main", edits, hostId: () => HOST, ended: () => undefined, now: () => 1000 });
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  expect(test()).toBe(true);
}

describe("a file's text edited and saved", () => {
  it("saved meanwhile elsewhere: never saved over the newer revision as edited; merged, then saved over it", async () => {
    const host = new Host();
    const page = pageOf(new MemoryRecords(), new MemorySecrets(), host);
    page.open();
    await until(() => page.snapshot().read.state === "read");
    // Here: the language. Meanwhile, elsewhere: the speech synthesis.
    page.edit(TEXT.replace("language: zh", "language: en"));
    host.file = { ...host.file, revision: R2, text: TEXT.replace("plugin: openai\n", "plugin: voiceai\n") };
    await page.save();
    expect(page.snapshot().asked).toMatchObject({ step: "refused", code: "revision_conflict" });
    expect(host.asked.map((ask) => ask.body)).toEqual([{ text: TEXT.replace("language: zh", "language: en"), base_revision: R1 }]);

    await page.done();
    await until(() => page.snapshot().merged);
    const both = TEXT.replace("language: zh", "language: en").replace("plugin: openai\n", "plugin: voiceai\n");
    expect(page.snapshot().edited).toEqual({ text: both, base: { revision: R2, text: host.file.text } });
    host.start = async (ask) => ({ id: "op1", kind: "config.write", target: {}, state: "succeeded", phase: "done", progress: null, cancellable: false, error: null, key: null, requested_by: null, created_at: "", started_at: null, ended_at: null, revision: 1, result: ask.body }) as unknown as OperationView;
    await page.save();
    expect(host.asked.at(-1)?.body).toEqual({ text: both, base_revision: R2 });
  });

  it("where both sides changed the same lines, saves nothing until the person decides each", async () => {
    const host = new Host();
    const page = pageOf(new MemoryRecords(), new MemorySecrets(), host);
    page.open();
    await until(() => page.snapshot().read.state === "read");
    page.edit(TEXT.replace("language: zh", "language: en"));
    host.file = { ...host.file, revision: R2, text: TEXT.replace("language: zh", "language: de") };
    await page.read();
    expect(page.snapshot().merge?.choices).toEqual([null]);
    await page.save();
    expect(host.asked).toEqual([]);
    page.decide(0, "mine");
    expect(page.snapshot()).toMatchObject({ merge: null, merged: true, edited: { text: TEXT.replace("language: zh", "language: en"), base: { revision: R2 } } });

    // Saved meanwhile once more: merged again over that revision, never over the one before.
    host.file = { ...host.file, revision: R3, text: TEXT.replace("language: zh", "language: de").replace("# Voice, by hand", "# Voice") };
    await page.read();
    expect(page.snapshot().edited).toEqual({ text: TEXT.replace("language: zh", "language: en").replace("# Voice, by hand", "# Voice"), base: { revision: R3, text: host.file.text } });
  });

  it("read again after a failed write and again once its end is shown: compared with the file as it is now, never as read before", async () => {
    const host = new Host();
    const page = pageOf(new MemoryRecords(), new MemorySecrets(), host);
    page.open();
    await until(() => page.snapshot().read.state === "read");
    const mine = TEXT.replace("language: zh", "language: en");
    page.edit(mine);
    // Saved elsewhere meanwhile: the write accepted, then refused over the newer revision; the file read again at once.
    host.file = { ...host.file, revision: R2, text: TEXT.replace("language: zh", "language: de") };
    const failed = { id: "op1", kind: "config.write", target: {}, state: "failed", phase: "failed", progress: null, cancellable: false, error: { code: "revision_conflict", message: "saved since" }, key: null, requested_by: null, created_at: "", started_at: null, ended_at: null, revision: 1, result: null };
    host.start = async () => failed as unknown as OperationView;
    await page.save();
    await until(() => page.snapshot().merge !== null);
    expect(page.snapshot().merge?.theirs.revision).toBe(R2);

    // Put back elsewhere as the edit began; its end shown, read again: nothing older is compared, the edit stays.
    host.file = { ...host.file, revision: R1, text: TEXT };
    await page.done();
    expect(page.snapshot()).toMatchObject({ read: { state: "read", file: { revision: R1 } }, merge: null, merged: false, edited: { text: mine, base: { revision: R1, text: TEXT } } });
    host.start = async (ask) => ({ ...failed, state: "succeeded", phase: "done", error: null, result: ask.body }) as unknown as OperationView;
    await page.save();
    expect(host.asked.at(-1)?.body).toEqual({ text: mine, base_revision: R1 });
  });

  it("read again at the same revision, keeps the overlaps decided so far", async () => {
    const host = new Host();
    const page = pageOf(new MemoryRecords(), new MemorySecrets(), host);
    page.open();
    await until(() => page.snapshot().read.state === "read");
    page.edit(TEXT.replace("language: zh", "language: en").replace("plugin: openai\n", "plugin: mine\n"));
    host.file = { ...host.file, revision: R2, text: TEXT.replace("language: zh", "language: de").replace("plugin: openai\n", "plugin: theirs\n") };
    await page.read();
    expect(page.snapshot().merge?.choices).toEqual([null, null]);
    page.decide(0, "mine");
    await page.read();
    expect(page.snapshot().merge?.choices).toEqual(["mine", null]);
  });

  it("kept on this device as it is edited: the App restarted finds it again, merged with the file as read then; saved, it goes", async () => {
    const records = new MemoryRecords();
    const secrets = new MemorySecrets();
    const host = new Host();
    const first = pageOf(records, secrets, host);
    first.open();
    await until(() => first.snapshot().read.state === "read");
    const mine = TEXT.replace("language: zh", "language: en");
    first.edit(mine);
    await until(() => [...secrets.values.keys()].some((name) => name.startsWith("alphaavatar.edit.")));
    first.leave();

    // Saved meanwhile elsewhere; the App restarted: the edit read back over its own revision, merged.
    host.file = { ...host.file, revision: R2, text: TEXT.replace("plugin: openai\n", "plugin: voiceai\n") };
    const again = pageOf(records, secrets, host);
    again.open();
    await until(() => again.snapshot().merged);
    const both = mine.replace("plugin: openai\n", "plugin: voiceai\n");
    expect(again.snapshot().edited).toEqual({ text: both, base: { revision: R2, text: host.file.text } });

    host.start = async (ask) => ({ id: "op1", kind: "config.write", target: {}, state: "succeeded", phase: "done", progress: null, cancellable: false, error: null, key: null, requested_by: null, created_at: "", started_at: null, ended_at: null, revision: 1, result: ask.body }) as unknown as OperationView;
    await again.save();
    await until(() => again.snapshot().edited === null);
    await until(() => ![...secrets.values.keys()].some((name) => name.startsWith("alphaavatar.edit.")));
  });

  it("told saved only as the Host keeps the write without its result, lets the edit go and asks nothing again", async () => {
    const records = new MemoryRecords();
    const secrets = new MemorySecrets();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const first = pageOf(records, secrets, host);
    first.open();
    await until(() => first.snapshot().read.state === "read");
    first.edit(TEXT.replace("language: zh", "language: en"));
    await first.save();
    expect(first.snapshot().asked).toMatchObject({ step: "unknown", why: "no_answer" });
    const summary: EndedOperationView = { id: "op1", kind: "config.write", state: "succeeded", error: null, key: null, requested_by: null, created_at: "", ended_at: "" };
    host.request = async (key) => ({ key, found: "ended", operation: null, ended: { ...summary, key }, journal: READING });
    await first.checkAsked();
    await until(() => first.snapshot().asked.step === "ended");
    expect(first.snapshot().edited).toBeNull();
    expect(host.asked).toHaveLength(1);
  });
});
