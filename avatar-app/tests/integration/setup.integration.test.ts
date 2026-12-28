/**
 * Editing a saved bundle against a real Host (Batch 3 Setup unit C), as this App's Setup does it:
 * a bundle edited by hand read back into the form (a value outside the offered ones, comments,
 * a mapping the form does not type), one field changed and saved, every other byte kept; a
 * profile chosen at the revision the form offered it, and one changed since refused; a file
 * changed during editing merged, the overlap the person's to decide; a save whose answer was
 * lost read back after the App restarted, never asked again; an installation refused where this
 * Host's Setup installs nothing; the last upgrade as the Host keeps it; a file's text read masked
 * and never saved where it holds a credential's value, saved where it does not; a bundle whose
 * written value this version refuses read with it left out and located.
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
import { MemoryRecords, MemorySecrets } from "../support/stores";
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

  /** An editor of `bundle` on this device, its records and secrets kept across "restarts". */
  function editorOf(bundle: string, port: OperationsPort = { operate: (work, signal) => work(paired, signal) }): SetupEditor {
    locks += 1;
    const store = new HeldOperations({ records, secrets, lock: runtimeLock(`setup-it-${locks}`), sha256: hash });
    const operations = new HostOperations(port, store.scope("entry", "remembered"), { sha256: hash });
    const drafts = new SetupDrafts({ secrets }).scope("entry", "remembered");
    return new SetupEditor({ port, operations, drafts, bundle, hostId: () => hostId, ended: () => undefined });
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

  it("reads back a save whose answer was lost after the App restarted, and never asks it again", async () => {
    const lost: OperationsPort = {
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
    };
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

  it("is refused an installation where this Host's Setup installs nothing, and reads the last upgrade as kept", async () => {
    expect(await paired.setupParts()).toMatchObject({ installs: false, environment: null });
    await save("setup-parts");
    const editor = editorOf("alpha");
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    expect(editor.snapshot().parts).toMatchObject({ installs: false, environment: null });
    editor.set(LANGUAGE, "it");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.install();
    expect(editor.snapshot().asked).toMatchObject({ step: "refused", change: "install", code: "install_unavailable" });
    await editor.done();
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
    const masked = new OriginalFile({ port, operations, kind: "profiles", name: "alpha/plugins/foundation/context/main", hostId: () => hostId, ended: () => undefined });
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
    const plain = new OriginalFile({ port, operations, kind: "profiles", name: "alpha/plugins/foundation/context/main", hostId: () => hostId, ended: () => undefined });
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

  it("reads a bundle whose written value this version refuses, that setting left out and located", async () => {
    const file = profile("gamma", "voice");
    await writeFile(file, (await readFile(file, "utf8")).replace("stt:\n", "stt:\n  model_size: written-value\n"));
    const form = await paired.setupForm("gamma");
    expect(form.refused).toEqual([{ location: "voice.stt.model_size", problem: "is not a setting of this version", file: "configs/profiles/gamma/plugins/foundation/voice/main.yaml", line: expect.any(Number) }]);
    expect(JSON.stringify(form)).not.toContain("written-value");
  });
});
