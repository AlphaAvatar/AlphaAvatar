/**
 * Editing a saved bundle in Setup (Batch 3 Setup unit C): the form read as the Host's schemas
 * declare it; a draft of the person's changes alone, kept as a secret on this device, merged over
 * a newer reading (overlaps the person's to decide); checked, then saved or what it needs
 * installed, each asked once, written down first, taken up again after the App restarts, never
 * sent again blindly.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { StorageError } from "../../src/platform/storage/types";
import { HostError, type Journal, type OperationRequestAnswer, type OperationView, type SaveForm, type SaveReview, type SetupForm } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { chooseProfile, decide, decideProfile, formValue, newDraft, rebase, saveOf, setValue, shownValue, stale } from "../../src/services/hosts/host/setup/edit/draft";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { fieldAt, sectionNodes } from "../../src/services/hosts/host/setup/edit/form-model";
import { SetupEditor } from "../../src/services/hosts/host/setup/edit/setup-editor";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const FORM = (JSON.parse(readFileSync(join(__dirname, "../contract/fixtures/setup-form.json"), "utf8")) as { readonly body: SetupForm }).body;
const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const LANGUAGE = ["voice", "stt", "init_config", "language"];
const MODEL = ["voice", "stt", "init_config", "model"];
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");
const VOICE = "profiles/alpha/plugins/foundation/voice/main";

/** The form as read once a file changed: `values` and the revision of `file` as given. */
function changed(form: SetupForm, path: readonly string[], value: unknown, file = VOICE): SetupForm {
  const values = structuredClone(form.values) as Record<string, unknown>;
  let node = values;
  for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>;
  node[path[path.length - 1]!] = value;
  const files = form.files.map((one) => (one.name === file ? { ...one, revision: `sha256:${"9".repeat(64)}` } : one));
  const models = form.models.map((one) => (one.kind === "setting" && one.path.join(".") === path.join(".") ? { ...one, value: value as string } : one));
  return { ...form, values, files, models };
}

describe("a bundle's form, as its schemas declare it", () => {
  it("types each setting from the Host's schemas and each implementation's own, and leaves the untyped to the file's text", () => {
    const nodes = sectionNodes(FORM).map((one) => one.node);
    expect(fieldAt(nodes, LANGUAGE)).toMatchObject({ type: "text", nullable: true, pattern: "^(auto|[a-z]{2,3})$", title: "Language" });
    expect(fieldAt(nodes, MODEL)).toMatchObject({ type: "text", custom: true, options: ["gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"] });
    expect(fieldAt(nodes, ["runtime", "engine", "loop_limits", "max_model_steps"])).toMatchObject({ type: "integer" });
    expect(fieldAt(nodes, ["tools", "mcp", "servers"])).toBeNull(); // A mapping of entries
    const sections = sectionNodes(FORM).map((one) => one.section.section);
    expect(sections).toEqual(FORM.sections.map((one) => one.section));
  });
});

describe("a draft of the person's changes alone", () => {
  it("holds a change over what the form read, none when set back, never a masked value", () => {
    let draft = newDraft(FORM, 1);
    draft = setValue(draft, FORM, LANGUAGE, "en", 2);
    expect(draft.changes).toEqual([{ path: LANGUAGE, value: "en", remove: false, base: null }]);
    expect(shownValue(draft, FORM, LANGUAGE)).toBe("en");
    expect(setValue(draft, FORM, LANGUAGE, null, 3).changes).toEqual([]);
    expect(setValue(draft, FORM, MODEL, "[redacted]", 4).changes).toHaveLength(1); // The language's alone
    // A task's provider and model as its `models` say them, never the masked values.
    const task = FORM.models.find((one) => one.kind === "llm" && one.path.includes("tasks"))!;
    expect(formValue(FORM, [...task.path, "model"])).toBe((task as { model: string }).model);
  });

  it("is saved over its own revisions, each profile chosen at the revision the form offered it", () => {
    const voice = FORM.profiles.find((one) => one.name === VOICE)!;
    let draft = setValue(newDraft(FORM, 1), FORM, LANGUAGE, "en", 2);
    draft = chooseProfile(draft, { ...FORM, sections: FORM.sections.map((one) => (one.section === "voice" ? { ...one, file: "bundles/alpha" } : one)) }, "voice", voice.name.replace(/^profiles\//, ""), 3);
    const asked: SaveForm = saveOf(draft, ["alpha"]);
    expect(asked.changes).toEqual([{ path: LANGUAGE, value: "en" }]);
    expect(asked.profiles).toEqual({ voice: voice.name.replace(/^profiles\//, "") });
    expect(asked.revisions[voice.name]).toBe(voice.revision);
    expect(asked.revisions["bundles/alpha"]).toBe(FORM.files.find((one) => one.name === "bundles/alpha")!.revision);
    expect(asked.reaches).toEqual(["alpha"]);
  });

  it("merged over a newer reading keeps what did not overlap, drops what the file holds already, and asks about the rest", () => {
    let draft = setValue(newDraft(FORM, 1), FORM, LANGUAGE, "en", 2);
    draft = setValue(draft, FORM, MODEL, "whisper-1", 3);
    draft = setValue(draft, FORM, ["runtime", "engine", "loop_limits", "max_model_steps"], 8, 4);

    // The file now: the model someone else changed, the steps as the draft sets them.
    let latest = changed(FORM, MODEL, "gpt-4o-mini-transcribe");
    latest = changed(latest, ["runtime", "engine", "loop_limits", "max_model_steps"], 8, "profiles/alpha/agent/runtime/main");
    const merged = rebase(draft, latest, 5);
    expect(merged.revisions).toEqual(Object.fromEntries(latest.files.map((one) => [one.name, one.revision])));
    expect(merged.changes.map((one) => one.path)).toEqual([LANGUAGE]);
    expect(merged.conflicts).toEqual([{ path: MODEL, mine: expect.objectContaining({ value: "whisper-1" }), theirs: "gpt-4o-mini-transcribe" }]);
    expect(saveOf(merged).changes).toEqual([{ path: LANGUAGE, value: "en" }]); // Nothing undecided is sent

    expect(decide(merged, latest, MODEL, "theirs", 6).changes.map((one) => one.path)).toEqual([LANGUAGE]);
    const mine = decide(merged, latest, MODEL, "mine", 6);
    expect(mine.conflicts).toEqual([]);
    expect(mine.changes.find((one) => one.path === MODEL)).toEqual({ path: MODEL, value: "whisper-1", remove: false, base: "gpt-4o-mini-transcribe" });
  });

  it("leaves to the person a profile chosen that changed itself since: chosen again at what it is now, or not", () => {
    const voice = FORM.profiles.find((one) => one.name === VOICE)!;
    const name = voice.name.replace(/^profiles\//, "");
    const written = { ...FORM, sections: FORM.sections.map((one) => (one.section === "voice" ? { ...one, file: "bundles/alpha" } : one)) };
    const draft = chooseProfile(newDraft(written, 1), written, "voice", name, 2);
    const latest = { ...written, profiles: written.profiles.map((one) => (one.name === voice.name ? { ...one, revision: `sha256:${"7".repeat(64)}` } : one)) };
    expect(stale(draft, latest)).toBe(true);
    const merged = rebase(draft, latest, 3);
    expect(merged.profiles).toEqual([]);
    expect(merged.profileConflicts).toEqual([{ section: "voice", mine: expect.objectContaining({ name, revision: voice.revision }), theirs: "bundles/alpha" }]);
    const again = decideProfile(merged, latest, "voice", "mine", 4);
    expect(again.profiles).toEqual([expect.objectContaining({ name, revision: `sha256:${"7".repeat(64)}` })]);
    expect(saveOf(again).revisions[voice.name]).toBe(`sha256:${"7".repeat(64)}`);
  });

  it("leaves to the person a change where either side is masked: whether it changed cannot be told", () => {
    const path = ["tools", "mcp", "servers"];
    const draft = { ...newDraft(FORM, 1), changes: [{ path, value: { docs: { url: "https://docs.example.org/mcp" } }, remove: false, base: "[hidden]" }] };
    expect(rebase(draft, FORM, 2).conflicts).toHaveLength(1);
    // Masked on both sides, alike as shown: never taken for unchanged.
    const task = FORM.models.find((one) => one.kind === "llm" && one.path.includes("tasks"))!;
    const backend = [...task.path, "backend"];
    expect(formValue(FORM, backend)).toBe("[hidden]");
    const hidden = { ...newDraft(FORM, 1), changes: [{ path: backend, value: "openai", remove: false, base: "[hidden]" }] };
    const merged = rebase(hidden, FORM, 2);
    expect(merged.changes).toEqual([]);
    expect(merged.conflicts).toEqual([expect.objectContaining({ path: backend, theirs: "[hidden]" })]);
  });
});

describe("drafts kept on this device", () => {
  it("are kept as secrets, one per bundle, and one in no known form is said so", async () => {
    const secrets = new MemorySecrets();
    const drafts = new SetupDrafts({ secrets }).scope("entry-1", "remembered");
    const draft = setValue(newDraft(FORM, 1), FORM, LANGUAGE, "en", 2);
    await drafts.put(draft);
    expect(await drafts.get("alpha")).toEqual(draft);
    expect(await drafts.bundles()).toEqual(["alpha"]);
    await secrets.set("alphaavatar.draft.entry-1.alpha", "{not json", "remembered");
    await expect(drafts.get("alpha")).rejects.toBeInstanceOf(StorageError);
    await drafts.remove("alpha");
    expect(await drafts.get("alpha")).toBeNull();
  });
});

/** The Host as an editor sees it. */
class Host {
  form: SetupForm = FORM;
  reviews: SaveForm[] = [];
  review: (body: SaveForm) => Promise<SaveReview> = async (body) => ({ bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [], ...(body ? {} : {}) });
  readonly asked: { readonly key: string; readonly ask: OperationAsk }[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async (ask) => operation(ask.endpoint === "setup.install" ? "setup.install" : "setup.save", "running", 1);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  /** What the next waits answer, each when it settles; none left: a read of it fails. */
  waits: (OperationView | Promise<OperationView>)[] = [];
  readonly canceled: string[] = [];

  client(): HostClient {
    return {
      setupForm: async () => this.form,
      setupParts: async () => ({ installs: true, parts: [], environment: null }),
      reviewSetup: async (_name: string, body: SaveForm) => {
        this.reviews.push(body);
        return this.review(body);
      },
      startOperation: (ask: OperationAsk, key: string) => {
        this.asked.push({ key, ask });
        return this.start(ask);
      },
      operationRequest: (key: string) => this.request(key),
      operations: async () => ({ operations: [], journal: READING }),
      operation: async () => {
        const next = this.waits.shift();
        if (next !== undefined) return await next;
        throw new HostError("unreachable", "no route");
      },
      cancelOperation: async (id: string) => {
        this.canceled.push(id);
        return operation("setup.install", "cancel_requested", 9);
      },
    } as unknown as HostClient;
  }
}

function operation(kind: OperationView["kind"], state: OperationView["state"], revision: number, more: Partial<OperationView> = {}): OperationView {
  return {
    id: "op1",
    kind,
    target: { bundle: "alpha" },
    state,
    phase: state,
    progress: null,
    cancellable: kind === "setup.install" && state === "running",
    error: null,
    key: null,
    requested_by: { kind: "device", device: "phone" },
    created_at: "2026-12-28T00:00:00Z",
    started_at: null,
    ended_at: null,
    revision,
    result: null,
    ...more,
  };
}

let locks = 0;
const secretsOf = new WeakMap<MemoryRecords, MemorySecrets>();
/** An editor of bundle alpha on this device (`records` and its secrets: a restart keeps both). */
function editorOf(records: MemoryRecords, host: Host) {
  locks += 1;
  const secrets = secretsOf.get(records) ?? new MemorySecrets();
  secretsOf.set(records, secrets);
  const store = new HeldOperations({ records, secrets, lock: runtimeLock(`setup-${locks}`), sha256 });
  const client = host.client();
  const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => (signal.aborted ? Promise.reject(signal.reason) : work(client, signal));
  const operations = new HostOperations({ operate }, store.scope("entry-1", "remembered"), { sha256 });
  const drafts = new SetupDrafts({ secrets }).scope("entry-1", "remembered");
  const ended = { count: 0 };
  const editor = new SetupEditor({ port: { operate }, operations, drafts, bundle: "alpha", hostId: () => HOST, ended: () => (ended.count += 1), now: () => 1000 });
  return { editor, operations, drafts, secrets, ended };
}

function operationIs(editor: SetupEditor, revision: number): boolean {
  const asked = editor.snapshot().asked;
  return asked.step === "accepted" && asked.operation.revision === revision;
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  expect(test()).toBe(true);
}

describe("editing a saved bundle", () => {
  it("keeps the draft, checks it, saves it as checked, then lets the draft go and reads the form again", async () => {
    const host = new Host();
    host.waits = [operation("setup.save", "succeeded", 2, { result: { files: [] } })];
    const { editor, drafts, operations } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    expect((await drafts.get("alpha"))?.changes).toHaveLength(1);

    await editor.check();
    expect(editor.snapshot().review.state).toBe("checked");
    const checked = saveOf(editor.snapshot().draft!, ["alpha"]);
    await editor.save();
    expect(host.asked).toEqual([{ key: expect.any(String), ask: { endpoint: "setup.save", params: { name: "alpha" }, body: checked } }]);
    await until(() => editor.snapshot().asked.step === "ended" && editor.snapshot().draft?.changes.length === 0);
    expect(await drafts.get("alpha")).toBeNull();
    expect(await operations.held()).toHaveLength(1); // Not let go until shown
    await editor.done();
    expect(editor.snapshot().asked).toEqual({ step: "idle" });
    expect(await operations.held()).toEqual([]);
  });

  it("refused for a file saved since, reads the form again and leaves the overlap to the person", async () => {
    const host = new Host();
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(MODEL, "whisper-1");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 2);
    host.form = changed(FORM, MODEL, "gpt-4o-mini-transcribe");
    host.review = async () => {
      throw new HostError("conflict", "changed", { status: 409, code: "revision_conflict", details: {} });
    };
    await editor.check();
    await until(() => (editor.snapshot().draft?.conflicts.length ?? 0) === 1);
    expect(editor.snapshot().review).toMatchObject({ state: "refused", code: "revision_conflict" });
    expect(editor.snapshot().draft?.changes.map((one) => one.path)).toEqual([LANGUAGE]);
    await editor.check(); // Nothing is checked while a conflict is undecided
    expect(host.reviews).toHaveLength(1);
  });

  it("finds a save whose answer was lost after a restart, reads it back, never sends it again blindly", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const first = editorOf(records, host);
    first.editor.open();
    await until(() => first.editor.snapshot().form.state === "read");
    first.editor.set(LANGUAGE, "en");
    await until(() => first.editor.snapshot().draft?.changes.length === 1);
    await first.editor.check();
    await first.editor.save();
    expect(first.editor.snapshot().asked).toEqual({ step: "unknown", change: "save", why: "no_answer", final: false });
    first.editor.leave();

    // The App restarted: the request read back by its ID, its operation followed; the draft kept.
    host.request = async (key) => ({ key, found: "operation", operation: operation("setup.save", "running", 2, { key }), ended: null, journal: READING });
    host.waits = [operation("setup.save", "succeeded", 3)];
    const again = editorOf(records, host);
    again.editor.open();
    await until(() => again.editor.snapshot().asked.step === "ended");
    expect(host.asked).toHaveLength(1);
  });

  it("whose body is gone from this device says it cannot be sent again, and lets it go only as no reading can tell", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const first = editorOf(records, host);
    first.editor.open();
    await until(() => first.editor.snapshot().form.state === "read");
    first.editor.set(LANGUAGE, "en");
    await until(() => first.editor.snapshot().draft?.changes.length === 1);
    await first.editor.check();
    await first.editor.save();
    first.editor.leave();
    for (const name of await first.secrets.names()) if (name.startsWith("alphaavatar.operation.")) await first.secrets.delete(name);

    // Proved never accepted, yet its body is gone: nothing is sent, it is not known for good.
    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
    const again = editorOf(records, host);
    again.editor.open();
    await until(() => again.editor.snapshot().asked.step === "unknown");
    expect(again.editor.snapshot().asked).toEqual({ step: "unknown", change: "save", why: "unsendable", final: true });
    expect(host.asked).toHaveLength(1);
    await again.editor.done(); // Stop tracking: nothing canceled, nothing decided; the form read again
    expect(again.editor.snapshot().asked).toEqual({ step: "idle" });
    expect(again.editor.snapshot().draft?.changes).toHaveLength(1); // The draft is still the person's
  });

  it("installs what the draft needs when asked, never saving it, and asks a cancellation the Host carries out", async () => {
    const host = new Host();
    let release: (seen: OperationView) => void = () => undefined;
    const canceled = new Promise<OperationView>((done) => (release = done));
    host.waits = [operation("setup.install", "running", 2, { progress: { completed: 10, total: 30, unit: "bytes", item: "second.whl" } }), canceled];
    const { editor, drafts } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    const asking = editor.install();
    await until(() => editor.snapshot().asked.step === "accepted" && operationIs(editor, 2));
    expect(editor.snapshot().asked).toMatchObject({ operation: { progress: { completed: 10, total: 30, item: "second.whl" } } });
    expect(await editor.cancel()).toBe(true);
    release(operation("setup.install", "canceled", 3));
    await asking;
    expect(host.asked[0]!.ask).toMatchObject({ endpoint: "setup.install", params: { name: "alpha" } });
    expect(host.canceled).toEqual(["op1"]);
    expect(editor.snapshot().asked).toMatchObject({ step: "ended", change: "install", operation: { state: "canceled" } });
    expect((await drafts.get("alpha"))?.changes).toHaveLength(1);
  });
});
