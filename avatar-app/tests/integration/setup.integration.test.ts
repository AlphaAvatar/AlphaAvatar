/**
 * Editing a saved bundle against a real Host (Batch 3 Setup unit C), as this App's Setup does it:
 * a bundle edited by hand read back into the form (a value outside the offered ones, comments,
 * a mapping the form does not type), one field changed and saved, every other byte kept; a
 * profile chosen at the revision the form offered it, and one changed since refused; a file
 * changed during editing merged, the overlap the person's to decide; a save whose answer was
 * lost read back after the App restarted, never asked again; an installation refused where this
 * Host's Setup installs nothing; the last upgrade as the Host keeps it; a file's text read masked
 * and never saved where it holds a credential's value, saved where it does not; a bundle whose
 * written value this version refuses read with it left out and located. After the unit's review:
 * a text edited here and saved meanwhile elsewhere merged, both kept; a refused value repaired to
 * the default shown written; a section the bundle writes itself switched to a profile with its
 * removal confirmed, the rest kept, then edited in the profile; a task's server of one's own
 * saved where its module declares it.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceCredential, HostError } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations, type OperationsPort } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { SetupEditor } from "../../src/services/hosts/host/setup/edit/setup-editor";
import { OriginalFile } from "../../src/services/hosts/host/setup/file/original-file";
import { MemoryRecords, MemorySecrets, faultyDrafts } from "../support/stores";
import { Recorder } from "./support/fixtures";
import { startHost, type RunningHost } from "./support/host";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const hash = async (text: string) => sha256(text);
const requestId = () => randomBytes(16).toString("base64url");
const LANGUAGE = ["voice", "stt", "init_config", "language"];
const MODEL = ["voice", "stt", "init_config", "model"];

async function until(test: () => boolean, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error("Not reached in time");
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("Setup's editing of a saved bundle on a real Host", () => {
  let host: RunningHost;
  let recorder: Recorder;
  let client: HostClient;
  let paired: HostClient;
  let hostId: string;
  let identityKey: string;
  let records: MemoryRecords;
  let secrets: MemorySecrets;
  let locks = 0;
  const save = (name: string) => recorder.save(name, host, hostId, identityKey);
  const profile = (bundle: string, section: string) => join(host.home, "configs", "profiles", bundle, "plugins", "foundation", section, "main.yaml");

  /** An editor of `bundle` on this device, its records and secrets kept across "restarts";
   * `only`, the one setting it edits alone; `failing`, when this device's drafts fail. */
  function editorOf(bundle: string, port: OperationsPort = { operate: (work, signal) => work(paired, signal) }, { only = null, failing = { read: false, write: false } }: { readonly only?: string | null; readonly failing?: { read: boolean; write: boolean } } = {}): SetupEditor {
    locks += 1;
    const store = new HeldOperations({ records, secrets, lock: runtimeLock(`setup-it-${locks}`), sha256: hash });
    const operations = new HostOperations(port, store.scope("entry", "remembered"), { sha256: hash });
    const drafts = faultyDrafts(new SetupDrafts({ secrets }).scope("entry", "remembered"), failing);
    return new SetupEditor({ port, operations, drafts, bundle, hostId: () => hostId, ended: () => undefined, only });
  }

  beforeAll(async () => {
    host = await startHost();
    recorder = new Recorder(fetchTransport());
    client = new HostClient({ baseUrl: host.url, transport: recorder.transport });
    const made = await host.local("POST", "/api/pairing/codes");
    const code = (made.json as { code: string }).code;
    const credential = new DeviceCredential(randomBytes(32).toString("base64url"));
    const id = requestId();
    await client.submitPairing(id, { code, deviceName: "Setup test", scopes: ["manage"], credentialSha256: sha256(credential.reveal()) });
    expect((await host.approve(id)).status).toBe(200);
    paired = client.withCredential(credential);
    hostId = (await paired.status()).host_id;
    const { signed } = await client.identity();
    identityKey = (JSON.parse(signed.document) as { identity_key: string }).identity_key;
    for (const name of ["alpha", "beta", "gamma", "delta"]) {
      expect((await host.local("POST", "/api/configs/bundles", { name, avatar_id: name })).status).toBe(201);
    }
    records = new MemoryRecords();
    secrets = new MemorySecrets();
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("reads a bundle edited by hand back into the form and saves one field, every other byte kept", async () => {
    const file = profile("alpha", "voice");
    const before = await readFile(file, "utf8");
    // By hand: a model the form does not offer, comments, and an MCP server the form does not type.
    const edited = before.replace(/model: gpt-4o-transcribe/, "model: my-own-transcriber  # kept as written") + "\n# A note of mine, kept.\n";
    await writeFile(file, edited);
    await paired.setupForm("alpha");
    await save("setup-form");
    const editor = editorOf("alpha");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    const read = editor.snapshot().form;
    if (read.state !== "read") throw new Error("Not read");
    const asked = read.form.models.find((model) => model.path.join(".") === MODEL.join("."));
    expect(asked).toMatchObject({ kind: "setting", value: "my-own-transcriber", custom: true });

    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.check();
    await save("setup-review");
    expect(editor.snapshot().review).toMatchObject({ state: "checked", review: { reaches: ["alpha"] } });
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ step: "ended", change: "save", operation: { state: "succeeded" } });
    const after = await readFile(file, "utf8");
    expect(after).toContain("model: my-own-transcriber  # kept as written");
    expect(after).toContain("# A note of mine, kept.");
    expect(after).toContain("language: en");
    // Nothing else changed: the hand-written file with the language alone set.
    expect(after).toBe(edited.replace("language: null", "language: en"));
    await editor.done();
    expect(editor.snapshot().asked).toEqual({ step: "idle" });
    await until(() => editor.snapshot().form.state === "read");
    expect(editor.snapshot().draft?.changes).toEqual([]);
    editor.leave();
  });

  it("chooses a profile at the revision the form offered it; one changed since refuses the check, the draft merged", async () => {
    const quiet = join(host.home, "configs", "profiles", "beta", "plugins", "foundation", "voice", "quiet.yaml");
    await writeFile(quiet, await readFile(profile("beta", "voice"), "utf8"));
    const editor = editorOf("beta");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.choose("voice", "beta/plugins/foundation/voice/quiet");
    await until(() => editor.snapshot().draft?.profiles.length === 1);
    await writeFile(quiet, `${await readFile(quiet, "utf8")}# Changed after the form read it.\n`);
    await editor.check();
    expect(editor.snapshot().review).toMatchObject({ state: "refused", code: "revision_conflict" });
    // Read again: the profile chosen changed itself since, so choosing it is the person's again.
    expect(editor.snapshot().draft!.profileConflicts).toEqual([expect.objectContaining({ section: "voice", mine: expect.objectContaining({ name: "beta/plugins/foundation/voice/quiet" }) })]);
    editor.decideProfile("voice", "mine");
    await until(() => editor.snapshot().draft?.profiles.length === 1 && editor.snapshot().draft?.profileConflicts.length === 0);
    await editor.check();
    expect(editor.snapshot().review.state).toBe("checked");
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    expect(await readFile(join(host.home, "configs", "bundles", "beta.yaml"), "utf8")).toContain("voice: beta/plugins/foundation/voice/quiet");
    await editor.done();
    editor.leave();
  });

  it("merges a file changed during editing: what did not overlap kept, the overlap the person's to decide", async () => {
    const file = profile("gamma", "voice");
    const editor = editorOf("gamma");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "de");
    editor.set(MODEL, "whisper-1");
    await until(() => editor.snapshot().draft?.changes.length === 2);
    // Someone else, meanwhile: the same model changed, and a comment of theirs.
    const theirs = (await readFile(file, "utf8")).replace("model: gpt-4o-transcribe", "model: gpt-4o-mini-transcribe  # theirs") + "# Their comment.\n";
    await writeFile(file, theirs);
    await editor.check();
    await until(() => (editor.snapshot().draft?.conflicts.length ?? 0) === 1);
    expect(editor.snapshot().draft!.conflicts[0]).toMatchObject({ path: MODEL, theirs: "gpt-4o-mini-transcribe" });
    editor.decide(MODEL, "mine");
    await until(() => editor.snapshot().draft?.conflicts.length === 0);
    await editor.check();
    expect(editor.snapshot().review.state).toBe("checked");
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    const after = await readFile(file, "utf8");
    expect(after).toContain("language: de");
    expect(after).toContain("model: whisper-1  # theirs"); // Their line's comment kept
    expect(after).toContain("# Their comment.");
    await editor.done();
    editor.leave();
  });

  /** A port to the Host whose answer to a request started is lost (the request reaches it). */
  const losing = (): OperationsPort => ({
    operate: (work, signal) =>
      work(
        new Proxy(paired, {
          get(target, key, receiver) {
            if (key !== "startOperation") return Reflect.get(target, key, receiver) as unknown;
            return async (...args: Parameters<HostClient["startOperation"]>) => {
              await target.startOperation(...args);
              throw new HostError("timeout", "The answer was lost");
            };
          },
        }),
        signal,
      ),
  });

  it("reads back a save whose answer was lost after the App restarted, and never asks it again", async () => {
    const lost = losing();
    const first = editorOf("delta", lost);
    first.open();
    await until(() => first.snapshot().form.state === "read");
    first.set(LANGUAGE, "fr");
    await until(() => first.snapshot().draft?.changes.length === 1);
    await first.check();
    await first.save();
    expect(first.snapshot().asked).toEqual({ step: "unknown", change: "save", why: "no_answer", final: false });
    first.leave();

    // The App restarted: the same request read back by its ID, followed to its end.
    const again = editorOf("delta");
    again.open();
    await until(() => again.snapshot().asked.step === "ended");
    expect(again.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    const saves = (await paired.operations("setup.save")).operations.filter((one) => one.target["bundle"] === "delta");
    expect(saves).toHaveLength(1);
    expect(await readFile(profile("delta", "voice"), "utf8")).toContain("language: fr");
    await again.done();
    again.leave();
  });

  it("a7f52003 review: two changes, one saved alone, its answer lost; the App restarted while this device can't read the draft: the Host's save kept, the draft neither made anew, written nor removed, the request kept; read again, finished here alone, never asked again", async () => {
    await host.local("POST", "/api/configs/bundles", { name: "iota", avatar_id: "iota" });
    const drafts = new SetupDrafts({ secrets }).scope("entry", "remembered");
    const kept = async () => (await drafts.get("iota"))?.changes.map((one) => [one.path.join("."), one.value]);
    const other = editorOf("iota");
    other.open();
    await until(() => other.snapshot().form.state === "read" && other.snapshot().draft !== null);
    other.set(LANGUAGE, "de");
    await until(() => other.snapshot().draft?.changes.length === 1);
    other.leave();
    for (const deadline = Date.now() + 30_000; (await kept())?.length !== 1; ) {
      if (Date.now() > deadline) throw new Error("Not kept in time");
      await new Promise((done) => setTimeout(done, 20));
    }
    const alone = editorOf("iota", losing(), { only: MODEL.join(".") });
    alone.open();
    await until(() => alone.snapshot().draft?.changes.length === 1);
    alone.set(MODEL, "whisper-1");
    await until(() => alone.snapshot().draft?.changes.length === 2);
    await alone.check();
    await alone.save();
    expect(alone.snapshot().asked).toMatchObject({ step: "unknown", change: "save" });
    alone.leave();
    const both = [
      [LANGUAGE.join("."), "de"],
      [MODEL.join("."), "whisper-1"],
    ];
    expect(await kept()).toEqual(both);

    // Restarted, the draft not readable: the Host's success read back and kept, nothing else done.
    const failing = { read: true, write: false };
    const again = editorOf("iota", undefined, { failing });
    again.open();
    await until(() => again.snapshot().finish === "failed");
    expect(again.snapshot()).toMatchObject({ asked: { step: "ended", operation: { state: "succeeded" } }, draft: null, kept: "unreadable" });
    expect(await readFile(profile("iota", "voice"), "utf8")).toContain("model: whisper-1");
    expect(await kept()).toEqual(both);
    expect(await again.done()).toBe(false);
    expect(again.snapshot()).toMatchObject({ asked: { step: "ended" }, kept: "unreadable" });

    // Read again: what it sent let go of the draft, the other change kept over the saved file.
    failing.read = false;
    await again.read();
    expect(again.snapshot().finish).toBe("done");
    expect(await kept()).toEqual([[LANGUAGE.join("."), "de"]]);
    expect(await again.done()).toBe(true);
    expect(again.snapshot().draft?.changes.map((one) => [one.path.join("."), one.value])).toEqual([[LANGUAGE.join("."), "de"]]);
    expect(again.snapshot().draft?.conflicts).toEqual([]);
    expect(await readFile(profile("iota", "voice"), "utf8")).not.toContain("language: de");
    const saves = (await paired.operations("setup.save")).operations.filter((one) => one.target["bundle"] === "iota");
    expect(saves).toHaveLength(1);
    again.leave();
    await drafts.remove("iota");
  });

  it("is refused an installation plan where this Host's Setup installs nothing, so no installation is asked, and reads the last upgrade as kept", async () => {
    expect(await paired.setupParts()).toMatchObject({ installs: false, environment: null });
    await save("setup-parts");
    const editor = editorOf("alpha");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    expect(editor.snapshot().parts).toMatchObject({ installs: false, environment: null });
    editor.set(LANGUAGE, "it");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.plan();
    expect(editor.snapshot().plan).toMatchObject({ state: "refused", code: "install_unavailable" });
    await editor.install(); // No plan read for this draft: nothing asked (review of 154e78a3, MReview)
    expect(editor.snapshot().asked).toEqual({ step: "idle" });
    editor.leave();
    expect(await paired.setupUpgrade()).toEqual({ upgrade: null, problem: null });
    await save("setup-upgrade");
  });

  it("reads a file holding a credential's value masked and never saves it; saves a text it shows as it is", async () => {
    const file = join(host.home, "configs", "profiles", "alpha", "plugins", "foundation", "context", "main.yaml");
    const before = await readFile(file, "utf8");
    await writeFile(file, `${before}api_key: \${avatar.id}\n`);
    const port: OperationsPort = { operate: (work, signal) => work(paired, signal) };
    locks += 1;
    const store = new HeldOperations({ records, secrets, lock: runtimeLock(`setup-it-${locks}`), sha256: hash });
    const operations = new HostOperations(port, store.scope("entry", "remembered"), { sha256: hash });
    const masked = new OriginalFile({ port, operations, kind: "profiles", name: "alpha/plugins/foundation/context/main", edits: new SetupDrafts({ secrets }).edits("entry", "remembered"), hostId: () => hostId, ended: () => undefined });
    masked.open();
    await until(() => masked.snapshot().read.state === "read");
    const shown = masked.snapshot().read;
    if (shown.state !== "read") throw new Error("Not read");
    expect(shown.file.editable).toBe(false);
    expect(shown.file.text).toContain("api_key: '[redacted]'");
    masked.edit(`${shown.file.text}# mine\n`);
    await masked.save(); // Never sent: the text shown is not the file's
    expect(masked.snapshot().asked).toEqual({ step: "idle" });
    expect(await readFile(file, "utf8")).toBe(`${before}api_key: \${avatar.id}\n`);
    masked.leave();

    await writeFile(file, before);
    const plain = new OriginalFile({ port, operations, kind: "profiles", name: "alpha/plugins/foundation/context/main", edits: new SetupDrafts({ secrets }).edits("entry", "remembered"), hostId: () => hostId, ended: () => undefined });
    plain.open();
    await until(() => plain.snapshot().read.state === "read");
    plain.edit(`${before}# A note written in the App.\n`);
    await plain.save();
    await until(() => plain.snapshot().asked.step === "ended");
    expect(plain.snapshot().asked).toMatchObject({ change: "write", operation: { state: "succeeded" } });
    expect(await readFile(file, "utf8")).toBe(`${before}# A note written in the App.\n`);
    await plain.done();
    plain.leave();
  });

  /** A new bundle `name` (as config init makes one) and its bundle file. */
  async function bundleOf(name: string): Promise<string> {
    expect((await host.local("POST", "/api/configs/bundles", { name, avatar_id: name })).status).toBe(201);
    return join(host.home, "configs", "bundles", `${name}.yaml`);
  }

  /** A text's page of `name` over a paired connection, what it asks kept on this device. */
  function textOf(name: string): OriginalFile {
    locks += 1;
    const port: OperationsPort = { operate: (work, signal) => work(paired, signal) };
    const store = new HeldOperations({ records, secrets, lock: runtimeLock(`setup-it-${locks}`), sha256: hash });
    const operations = new HostOperations(port, store.scope("entry", "remembered"), { sha256: hash });
    return new OriginalFile({ port, operations, kind: "profiles", name, edits: new SetupDrafts({ secrets }).edits("entry", "remembered"), hostId: () => hostId, ended: () => undefined });
  }

  it("merges a text edited here with what was saved meanwhile elsewhere: never saved over it, both changes kept", async () => {
    await bundleOf("epsilon");
    const file = profile("epsilon", "voice");
    const before = await readFile(file, "utf8");
    const page = textOf("epsilon/plugins/foundation/voice/main");
    page.open();
    await until(() => page.snapshot().read.state === "read");
    // Here: the language. Meanwhile, on the Host: the speech synthesis, and a note.
    page.edit(before.replace("    language: null\n", "    language: en  # set in the App\n"));
    const theirs = before.replace("  plugin: openai\n", "  plugin: openai  # kept by hand\n").concat("# A note written on the Host.\n");
    await writeFile(file, theirs);
    await page.save();
    await until(() => page.snapshot().asked.step === "refused" || page.snapshot().asked.step === "ended");
    expect(await readFile(file, "utf8")).toBe(theirs); // Refused: nothing written over it
    await page.done();
    await until(() => page.snapshot().merged);
    await page.save();
    await until(() => page.snapshot().asked.step === "ended");
    expect(page.snapshot().asked).toMatchObject({ change: "write", operation: { state: "succeeded" } });
    const after = await readFile(file, "utf8");
    expect(after).toBe(theirs.replace("    language: null\n", "    language: en  # set in the App\n"));
    page.leave();
  });

  it("writes the default shown in place of a value refused, the file's comments and other lines kept", async () => {
    await bundleOf("zeta");
    const file = profile("zeta", "voice");
    const refused = (await readFile(file, "utf8")).replace("    max_concurrent_requests: 4\n", "    max_concurrent_requests: many  # by hand\n");
    await writeFile(file, refused);
    const editor = editorOf("zeta");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    const read = editor.snapshot().form;
    if (read.state !== "read") throw new Error("Not read");
    expect(read.form.refused.map((one) => one.location)).toEqual(["voice.stt.init_config.max_concurrent_requests"]);
    const path = ["voice", "stt", "init_config", "max_concurrent_requests"];
    const shown = (read.form.values as { voice: { stt: { init_config: { max_concurrent_requests: number } } } }).voice.stt.init_config.max_concurrent_requests;
    editor.set(path, shown);
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.check();
    expect(editor.snapshot().review).toMatchObject({ state: "checked" });
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    expect(await readFile(file, "utf8")).toBe(refused.replace("max_concurrent_requests: many  # by hand", `max_concurrent_requests: ${shown}  # by hand`));
    editor.leave();
  });

  it("switches a section the bundle writes itself to a profile only confirmed, the rest kept; then edits it in the profile", async () => {
    const bundle = await bundleOf("eta");
    const voice = profile("eta", "voice");
    const own = await readFile(voice, "utf8");
    // By hand: the bundle writes voice itself, its profile no longer named; a comment elsewhere.
    const body = own.split("\n").filter((line) => !line.startsWith("#") && line !== "").map((line) => `  ${line}`).join("\n");
    const written = (await readFile(bundle, "utf8")).replace("  voice: eta/plugins/foundation/voice/main\n", "").replace("avatar:\n", "# Kept: written by hand.\navatar:\n").concat(`voice:\n  # Mine, in the bundle.\n${body}\n`);
    await writeFile(bundle, written);
    const editor = editorOf("eta");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    const read = editor.snapshot().form;
    if (read.state !== "read") throw new Error("Not read");
    expect(read.form.sections.find((one) => one.section === "voice")?.file).toBe("bundles/eta");
    editor.choose("voice", "eta/plugins/foundation/voice/main");
    await until(() => editor.snapshot().draft?.profiles.length === 1);
    editor.set(["voice", "stt", "init_config", "language"], "en"); // Not while the switch waits
    expect(editor.snapshot().draft?.changes).toEqual([]);
    await editor.check();
    expect(editor.snapshot().review).toMatchObject({ state: "checked" });
    await editor.save(); // Not confirmed: nothing sent
    expect(editor.snapshot().asked).toEqual({ step: "idle" });
    await editor.save({ replacing: true });
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    const switched = await readFile(bundle, "utf8");
    expect(switched).not.toContain("# Mine, in the bundle.");
    expect(switched).toContain("# Kept: written by hand.");
    expect(switched).toContain("voice: eta/plugins/foundation/voice/main");
    expect(await readFile(voice, "utf8")).toBe(own);

    // Read again: the section is the profile's, and edited there.
    await editor.done();
    await until(() => editor.snapshot().form.state === "read" && editor.snapshot().draft?.profiles.length === 0);
    editor.set(["voice", "stt", "init_config", "language"], "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.check();
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(await readFile(voice, "utf8")).toBe(own.replace("    language: null\n", "    language: en\n"));
    expect(await readFile(bundle, "utf8")).toBe(switched);
    editor.leave();
  });

  it("saves a task's server of one's own and its key's variable where the task's module declares them", async () => {
    await bundleOf("theta");
    const file = join(host.home, "configs", "profiles", "theta", "plugins", "foundation", "loop", "main.yaml");
    const before = await readFile(file, "utf8");
    const editor = editorOf("theta");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    const read = editor.snapshot().form;
    if (read.state !== "read") throw new Error("Not read");
    const task = read.form.models.find((one) => one.kind === "llm" && one.path.join(".") === "loop.init_config.model");
    if (task === undefined || task.kind !== "llm") throw new Error("No loop model");
    editor.set(task.server_path, "http://127.0.0.1:8000/v1");
    editor.set(task.key_path, "MY_SERVER_KEY");
    await until(() => editor.snapshot().draft?.changes.length === 2);
    await editor.check();
    expect(editor.snapshot().review).toMatchObject({ state: "checked" });
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    expect(await readFile(file, "utf8")).toBe(before.replace("      base_url: null\n      api_key_env: null\n", "      base_url: http://127.0.0.1:8000/v1\n      api_key_env: MY_SERVER_KEY\n"));
    editor.leave();
  });

  it("reads a bundle whose written value this version refuses, that setting left out and located", async () => {
    const file = profile("gamma", "voice");
    await writeFile(file, (await readFile(file, "utf8")).replace("stt:\n", "stt:\n  model_size: written-value\n"));
    const form = await paired.setupForm("gamma");
    expect(form.refused).toEqual([{ location: "voice.stt.model_size", problem: "is not a setting of this version", file: "configs/profiles/gamma/plugins/foundation/voice/main.yaml", line: expect.any(Number) }]);
    expect(JSON.stringify(form)).not.toContain("written-value");
  });
});
