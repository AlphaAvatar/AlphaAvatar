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
  return new OriginalFile({ port: { operate }, operations, kind: "profiles", name: "alpha/plugins/foundation/voice/main", hostId: () => HOST, ended: () => undefined, now: () => 1000 });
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
