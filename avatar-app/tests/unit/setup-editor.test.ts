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
import { HostError, type EndedOperationView, type InstallPlan, type Journal, type OperationRequestAnswer, type OperationView, type SaveForm, type SaveReview, type SetupForm } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { chooseProfile, decide, decideProfile, formValue, newDraft, rebase, replacing, revert, saveOf, setValue, shownValue, stale, switching } from "../../src/services/hosts/host/setup/edit/draft";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { fieldAt, sectionNodes } from "../../src/services/hosts/host/setup/edit/form-model";
import { SetupEditor } from "../../src/services/hosts/host/setup/edit/setup-editor";
import { MemoryRecords, MemorySecrets, faultyDrafts } from "../support/stores";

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
    const context = FORM.profiles.find((one) => one.fits.some((fit) => fit.section === "context"))!;
    let draft = setValue(newDraft(FORM, 1), FORM, LANGUAGE, "en", 2);
    draft = chooseProfile(draft, { ...FORM, sections: FORM.sections.map((one) => (one.section === "context" ? { ...one, file: "bundles/alpha" } : one)) }, "context", context.name.replace(/^profiles\//, ""), 3);
    const asked: SaveForm = saveOf(draft, ["alpha"]);
    expect(asked.changes).toEqual([{ path: LANGUAGE, value: "en" }, { path: ["context"], remove: true }]);
    expect(asked.profiles).toEqual({ context: context.name.replace(/^profiles\//, "") });
    expect(asked.revisions[context.name]).toBe(context.revision);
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

  it("keeps a profile choice left to decide: its section neither edited nor switched meanwhile, the choice never dropped", () => {
    const voice = FORM.profiles.find((one) => one.name === VOICE)!;
    const name = voice.name.replace(/^profiles\//, "");
    const written = { ...FORM, sections: FORM.sections.map((one) => (one.section === "voice" ? { ...one, file: "bundles/alpha" } : one)) };
    const latest = { ...written, profiles: written.profiles.map((one) => (one.name === voice.name ? { ...one, revision: `sha256:${"7".repeat(64)}` } : one)) };
    const merged = rebase(chooseProfile(newDraft(written, 1), written, "voice", name, 2), latest, 3);
    expect(switching(merged, "voice")).toEqual(merged.profileConflicts[0]!.mine);
    expect(setValue(merged, latest, LANGUAGE, "en", 4)).toBe(merged);
    expect(chooseProfile(merged, latest, "voice", null, 4)).toBe(merged);
    // Where a change of the section would keep it from being chosen again, the choice stays to decide.
    const blocked = { ...merged, changes: [{ path: LANGUAGE, value: "en", remove: false, base: null }] };
    expect(decideProfile(blocked, latest, "voice", "mine", 5)).toBe(blocked);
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
  /** Its form not read: the Host answers a read of it with a failure. */
  formFails = false;
  /** Readings of the form, and plans, each answered when the test settles it (none left: at once). */
  formAnswers: Promise<SetupForm>[] = [];
  planAnswers: Promise<InstallPlan>[] = [];
  reviews: SaveForm[] = [];
  review: (body: SaveForm) => Promise<SaveReview> = async (body) => ({ bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [], ...(body ? {} : {}) });
  readonly asked: { readonly key: string; readonly ask: OperationAsk }[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async (ask) => operation(ask.endpoint === "setup.install" ? "setup.install" : "setup.save", "running", 1);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  /** What the next waits answer, each when it settles; none left: a read of it fails. */
  waits: (OperationView | Promise<OperationView>)[] = [];
  readonly canceled: string[] = [];
  readonly plans: SaveForm[] = [];
  /** Stopping or restarting: the connection refuses every call before sending it. */
  stopping = false;

  client(): HostClient {
    return {
      setupForm: async () => {
        if (this.formFails) throw new HostError("unreachable", "no route");
        const answer = this.formAnswers.shift();
        return answer === undefined ? this.form : await answer;
      },
      setupPlan: async (_name: string, body: SaveForm) => {
        this.plans.push(body);
        const answer = this.planAnswers.shift();
        if (answer !== undefined) return await answer;
        return { holds: false, packages: 4, download_bytes: 32_000_000, local_inference_packages: 0, local_inference_up_to_bytes: 0, local_inference_exact: false, room_bytes: 8_600_000_000, needs_bytes: 128_000_000, machine: [], unpublished: false };
      },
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
    progress: null, checks: null,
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
const draftsOf = new WeakMap<MemoryRecords, SetupDrafts>();
/** An editor of bundle alpha on this device (`records` and its secrets: a restart keeps both;
 * one store of drafts for the device, as the App has); `only`, the one setting it edits alone;
 * `failing`, when this device's drafts fail to be read or written. */
function editorOf(records: MemoryRecords, host: Host, only: string | null = null, failing = { read: false, write: false }) {
  locks += 1;
  const secrets = secretsOf.get(records) ?? new MemorySecrets();
  secretsOf.set(records, secrets);
  const shared = draftsOf.get(records) ?? new SetupDrafts({ secrets });
  draftsOf.set(records, shared);
  const store = new HeldOperations({ records, secrets, lock: runtimeLock(`setup-${locks}`), sha256 });
  const client = host.client();
  const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) =>
    signal.aborted ? Promise.reject(signal.reason) : host.stopping ? Promise.reject(new HostError("host_stopping", "stopping", { status: 503, code: "host_stopping" })) : work(client, signal);
  const operations = new HostOperations({ operate }, store.scope("entry-1", "remembered"), { sha256 });
  const drafts = shared.scope("entry-1", "remembered");
  const ended = { count: 0 };
  const editor = new SetupEditor({ port: { operate }, operations, drafts: faultyDrafts(drafts, failing), bundle: "alpha", hostId: () => HOST, ended: () => (ended.count += 1), only, now: () => 1000 });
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

  it("a7c08e6e review: done only once the request is let go here and the form read again; else false, where it stands shown", async () => {
    const host = new Host();
    host.waits = [operation("setup.save", "succeeded", 2, { result: { files: [] } })];
    const records = new MemoryRecords();
    const { editor, operations } = editorOf(records, host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.check();
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");

    // Not let go on this device: not done, the request still held and said so.
    records.faults.fail("set");
    expect(await editor.done()).toBe(false);
    expect(editor.snapshot().asked).toMatchObject({ step: "storage", change: "save" });
    expect(await operations.held()).toHaveLength(1);

    // Its letting go alone written again, nothing read from the Host (review of 171becca); the form
    // not read: not done either, its failure shown.
    host.formFails = true;
    await editor.checkAsked();
    expect(editor.snapshot().asked).toEqual({ step: "idle" });
    expect(await editor.done()).toBe(false);
    expect(editor.snapshot().asked).toEqual({ step: "idle" });
    expect(editor.snapshot().form.state).toBe("failed");
    expect(await operations.held()).toEqual([]);

    // Read again: done.
    host.formFails = false;
    expect(await editor.done()).toBe(true);
    expect(editor.snapshot().form.state).toBe("read");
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

  it("reads the installation plan before installing, for saved settings with no change too", async () => {
    const host = new Host();
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    await editor.plan();
    expect(host.plans).toEqual([expect.objectContaining({ changes: [], profiles: {}, stage: "whole" })]);
    expect(editor.snapshot().plan).toMatchObject({ state: "planned", stage: "whole", plan: { packages: 4 }, draft: editor.snapshot().draft });
    expect(host.asked).toEqual([]); // Nothing installed by reading it
  });

  it("plans and installs a first Setup's parts alone, the installation asked at the stage its plan was read for", async () => {
    const host = new Host();
    host.waits = [operation("setup.install", "succeeded", 2)];
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    await editor.plan("parts");
    expect(host.plans.at(-1)).toMatchObject({ stage: "parts" });
    await editor.install();
    expect(host.asked.at(-1)!.ask).toMatchObject({ endpoint: "setup.install", params: { name: "alpha" }, body: { stage: "parts" } });
  });

  it("33403078 review: undoes a section's changes alone as asked, so its source can be chosen again; other sections' changes stay", async () => {
    const host = new Host();
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    editor.set(MODEL, "whisper-1");
    editor.set(["memory", "init_config", "tool", "enabled"], false);
    await until(() => editor.snapshot().draft?.changes.length === 3);
    editor.revertSection("voice");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    expect(editor.snapshot().draft!.changes.map((change) => change.path[0])).toEqual(["memory"]);
    // Its source can now be chosen.
    editor.choose("voice", null);
    await until(() => editor.snapshot().draft?.profiles.length === 1);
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
    await editor.install(); // No plan read for this draft: nothing asked
    expect(host.asked).toEqual([]);
    await editor.plan();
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

describe("answers arriving late (review of ad7a96fc)", () => {
  /** A promise the test settles. */
  const later = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => (resolve = done));
    return { promise, resolve };
  };

  it("a reading of the form answering after a newer one was asked never takes its place; nor a plan read for an older draft", async () => {
    const host = new Host();
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    const older = later<SetupForm>();
    const newer = later<SetupForm>();
    host.formAnswers = [older.promise, newer.promise];
    const first = editor.read();
    const second = editor.read();
    const renamed = { ...FORM, values: { ...FORM.values, renamed: true } } as SetupForm;
    newer.resolve(renamed);
    await second;
    older.resolve(FORM);
    await first;
    expect(editor.snapshot().form).toMatchObject({ state: "read", form: renamed });

    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    const slow = later<InstallPlan>();
    const quick = later<InstallPlan>();
    host.planAnswers = [slow.promise, quick.promise];
    const planned = (packages: number): InstallPlan => ({ holds: false, packages, download_bytes: 0, local_inference_packages: 0, local_inference_up_to_bytes: 0, local_inference_exact: false, room_bytes: 1, needs_bytes: 0, machine: [], unpublished: false });
    const one = editor.plan("parts");
    const two = editor.plan("whole");
    quick.resolve(planned(2));
    await two;
    slow.resolve(planned(9));
    await one;
    expect(editor.snapshot().plan).toMatchObject({ state: "planned", stage: "whole", plan: { packages: 2 } });
  });
});

describe("one setting edited alone, as a service's address is (25162a86 review)", () => {
  const ALONE = MODEL.join(".");
  /** A draft kept before on this device: `LANGUAGE`, and `model` there too where given. */
  async function kept(records: MemoryRecords, host: Host, model?: string) {
    const { editor } = editorOf(records, host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    if (model !== undefined) editor.set(MODEL, model);
    await until(() => editor.snapshot().draft?.changes.length === (model === undefined ? 1 : 2));
    editor.leave();
  }
  const paths = (draft: { readonly changes: readonly { readonly path: readonly string[]; readonly value: unknown }[] } | null | undefined) => draft?.changes.map((one) => [one.path.join("."), one.value]);

  it("checks and saves that change alone; once saved, every other change kept, over the files it wrote, never taken for saved", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    await kept(records, host);
    const { editor, drafts } = editorOf(records, host, ALONE);
    editor.open();
    await until(() => editor.snapshot().draft?.changes.length === 1);
    editor.set(MODEL, "whisper-1");
    await until(() => editor.snapshot().draft?.changes.length === 2);
    await editor.check();
    expect(host.reviews.at(-1)?.changes).toEqual([{ path: MODEL, value: "whisper-1" }]);
    expect(editor.snapshot().review.state).toBe("checked");

    // Saved, the file it wrote read again: only what it sent let go.
    host.waits = [operation("setup.save", "succeeded", 2, { result: { files: [] } })];
    host.form = changed(FORM, MODEL, "whisper-1"); // The file as the save writes it
    await editor.save();
    expect(host.asked.map((one) => (one.ask as { body: SaveForm }).body.changes)).toEqual([[{ path: MODEL, value: "whisper-1" }]]);
    await until(() => editor.snapshot().asked.step === "ended" && editor.snapshot().form.state === "read" && editor.snapshot().draft?.revisions[VOICE] === host.form.files.find((one) => one.name === VOICE)!.revision);
    expect(paths(editor.snapshot().draft)).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(editor.snapshot().draft?.conflicts).toEqual([]);
    expect(paths(await drafts.get("alpha"))).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(await editor.done()).toBe(true);
    expect(paths(editor.snapshot().draft)).toEqual([[LANGUAGE.join("."), "en"]]);
  });

  it("its answer lost, read back after a restart by a page editing the whole draft: still only what it sent let go", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    await kept(records, host);
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const first = editorOf(records, host, ALONE);
    first.editor.open();
    await until(() => first.editor.snapshot().draft?.changes.length === 1);
    first.editor.set(MODEL, "whisper-1");
    await until(() => first.editor.snapshot().draft?.changes.length === 2);
    await first.editor.check();
    await first.editor.save();
    expect(first.editor.snapshot().asked).toMatchObject({ step: "unknown", change: "save" });
    first.editor.leave();

    const summary: EndedOperationView = { id: "op1", kind: "setup.save", state: "succeeded", error: null, key: null, requested_by: null, created_at: "2026-12-28T00:00:00Z", ended_at: "2026-12-28T00:00:01Z" };
    host.request = async (key) => ({ key, found: "ended", operation: null, ended: { ...summary, key }, journal: READING });
    host.form = changed(FORM, MODEL, "whisper-1");
    const again = editorOf(records, host);
    again.editor.open();
    await until(() => again.editor.snapshot().asked.step === "ended" && again.editor.snapshot().draft?.revisions[VOICE] === host.form.files.find((one) => one.name === VOICE)!.revision);
    expect(paths(again.editor.snapshot().draft)).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(paths(await again.drafts.get("alpha"))).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(host.asked).toHaveLength(1);
  });

  it("undone, put back as the draft held it when the page opened: an earlier change of it too, every other change as it was", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    await kept(records, host, "earlier-model");
    const { editor, drafts } = editorOf(records, host, ALONE);
    editor.open();
    await until(() => editor.snapshot().draft?.changes.length === 2);
    editor.set(MODEL, "whisper-1");
    await until(() => editor.snapshot().draft?.changes.some((one) => one.value === "whisper-1") === true);
    editor.restore();
    await until(() => editor.snapshot().draft?.changes.some((one) => one.value === "earlier-model") === true);
    const back = [
      [LANGUAGE.join("."), "en"],
      [ALONE, "earlier-model"],
    ];
    expect(paths(editor.snapshot().draft)).toEqual(back);
    expect(paths(await drafts.get("alpha"))).toEqual(back);

    // None there before: undone, none there, the other change kept.
    const fresh = new MemoryRecords();
    await kept(fresh, host);
    const alone = editorOf(fresh, host, ALONE);
    alone.editor.open();
    await until(() => alone.editor.snapshot().draft?.changes.length === 1);
    alone.editor.set(MODEL, "whisper-1");
    await until(() => alone.editor.snapshot().draft?.changes.length === 2);
    alone.editor.restore();
    await until(() => alone.editor.snapshot().draft?.changes.length === 1);
    expect(paths(await alone.drafts.get("alpha"))).toEqual([[LANGUAGE.join("."), "en"]]);
  });

  it("is saved only as confirmed for it: changed since its check, or merged over a newer reading, checked again first", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    await kept(records, host);
    const { editor } = editorOf(records, host, ALONE);
    editor.open();
    await until(() => editor.snapshot().draft?.changes.length === 1);
    editor.set(MODEL, "whisper-1");
    await until(() => editor.snapshot().draft?.changes.length === 2);
    await editor.check();
    editor.set(MODEL, "whisper-2");
    expect(editor.snapshot().review.state).toBe("none");
    await editor.save();
    expect(host.asked).toEqual([]);

    // Changed while its check was under way: that answer is not its own.
    let answer: (review: SaveReview) => void = () => undefined;
    host.review = () => new Promise((done) => (answer = done));
    const checking = editor.check();
    editor.set(MODEL, "whisper-1");
    answer({ bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [] });
    await checking;
    expect(editor.snapshot().review.state).toBe("none");
    host.review = async () => ({ bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [] });

    // Checked again, then the files changed elsewhere and were read again: asked again too.
    await editor.check();
    expect(editor.snapshot().review.state).toBe("checked");
    host.form = changed(FORM, LANGUAGE, "de");
    await editor.read();
    expect(editor.snapshot().review.state).toBe("none");
    await editor.save();
    expect(host.asked).toEqual([]);
  });

  it("refused for a file saved since: its own overlap left to the person, every other change kept; nothing checked until it is decided", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    await kept(records, host);
    const { editor } = editorOf(records, host, ALONE);
    editor.open();
    await until(() => editor.snapshot().draft?.changes.length === 1);
    editor.set(MODEL, "whisper-1");
    await until(() => editor.snapshot().draft?.changes.length === 2);
    host.form = changed(FORM, MODEL, "gpt-4o-mini-transcribe");
    host.review = async () => {
      throw new HostError("conflict", "changed", { status: 409, code: "revision_conflict", details: {} });
    };
    await editor.check();
    await until(() => (editor.snapshot().draft?.conflicts.length ?? 0) === 1);
    expect(paths(editor.snapshot().draft)).toEqual([[LANGUAGE.join("."), "en"]]);
    await editor.check();
    expect(host.reviews).toHaveLength(1);
    host.review = async () => ({ bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [] });
    editor.decide(MODEL, "mine");
    await editor.check();
    expect(host.reviews.at(-1)?.changes).toEqual([{ path: MODEL, value: "whisper-1" }]);
  });
});

describe("a save that succeeded, finished on this device only once its draft is (a7f52003 review)", () => {
  const ALONE = MODEL.join(".");
  const paths = (draft: { readonly changes: readonly { readonly path: readonly string[]; readonly value: unknown }[] } | null | undefined) => draft?.changes.map((one) => [one.path.join("."), one.value]);
  const summary: EndedOperationView = { id: "op1", kind: "setup.save", state: "succeeded", error: null, key: null, requested_by: null, created_at: "2026-12-28T00:00:00Z", ended_at: "2026-12-28T00:00:01Z" };

  /** Two changes kept, one of them saved alone with its answer lost; the App then restarted, the
   * Host saying it succeeded and its file as the save wrote it. */
  async function savedOneOfTwo(records: MemoryRecords, host: Host) {
    const { editor } = editorOf(records, host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    editor.leave();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const alone = editorOf(records, host, ALONE);
    alone.editor.open();
    await until(() => alone.editor.snapshot().draft?.changes.length === 1);
    alone.editor.set(MODEL, "whisper-1");
    await until(() => alone.editor.snapshot().draft?.changes.length === 2);
    await alone.editor.check();
    await alone.editor.save();
    expect(alone.editor.snapshot().asked).toMatchObject({ step: "unknown", change: "save" });
    alone.editor.leave();
    host.request = async (key) => ({ key, found: "ended", operation: null, ended: { ...summary, key }, journal: READING });
    host.form = changed(FORM, MODEL, "whisper-1");
  }
  const both = [
    [LANGUAGE.join("."), "en"],
    [ALONE, "whisper-1"],
  ];

  it("its draft not read as the App takes its success up again: none made over it, nothing written or let go, said so; finished again here alone, never sent again", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    await savedOneOfTwo(records, host);
    const failing = { read: true, write: false };
    const again = editorOf(records, host, null, failing);
    again.editor.open();
    await until(() => again.editor.snapshot().finish === "failed");
    expect(again.editor.snapshot()).toMatchObject({ asked: { step: "ended", change: "save" }, draft: null, kept: "unreadable" });
    expect(paths(await again.drafts.get("alpha"))).toEqual(both); // The record as it was
    expect(await again.editor.done()).toBe(false); // Not let go: the request still says what it sent
    expect(await again.operations.held()).toHaveLength(1);
    expect(again.editor.snapshot().kept).toBe("unreadable");

    // Read again: what it sent let go of the draft, the other change kept over the saved file.
    failing.read = false;
    await again.editor.read();
    expect(again.editor.snapshot()).toMatchObject({ finish: "done", kept: "kept" });
    expect(paths(again.editor.snapshot().draft)).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(paths(await again.drafts.get("alpha"))).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(await again.editor.done()).toBe(true);
    expect(await again.operations.held()).toEqual([]);
    expect(host.asked).toHaveLength(1);
  });

  it("its draft not written: the record not overwritten nor removed, said so, the request kept until it is", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    await savedOneOfTwo(records, host);
    const failing = { read: false, write: true };
    const again = editorOf(records, host, null, failing);
    again.editor.open();
    await until(() => again.editor.snapshot().finish === "failed");
    expect(again.editor.snapshot().kept).toBe("unwritable");
    expect(paths(await again.drafts.get("alpha"))).toEqual(both);
    again.editor.set(LANGUAGE, "de"); // Nothing changed until it is finished
    expect(paths(again.editor.snapshot().draft)).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(await again.editor.done()).toBe(false);
    expect(await again.operations.held()).toHaveLength(1);

    failing.write = false;
    expect(await again.editor.done()).toBe(true);
    expect(paths(await again.drafts.get("alpha"))).toEqual([[LANGUAGE.join("."), "en"]]);
    expect(await again.operations.held()).toEqual([]);
    expect(host.asked).toHaveLength(1);
  });

  it("a draft not read on opening: none shown or made over it, nothing written in its place, said so until it is read", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    const { editor } = editorOf(records, host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    editor.leave();
    const failing = { read: true, write: false };
    const again = editorOf(records, host, null, failing);
    again.editor.open();
    await until(() => again.editor.snapshot().form.state === "read" && again.editor.snapshot().kept === "unreadable");
    expect(again.editor.snapshot().draft).toBeNull();
    again.editor.set(MODEL, "whisper-1");
    await again.editor.check();
    expect(host.reviews).toEqual([]);
    expect(paths(await again.drafts.get("alpha"))).toEqual([[LANGUAGE.join("."), "en"]]);
    failing.read = false;
    await again.editor.read();
    expect(again.editor.snapshot().kept).toBe("kept");
    expect(paths(again.editor.snapshot().draft)).toEqual([[LANGUAGE.join("."), "en"]]);
  });
});

describe("an address's change, its conflict and what it is over, one state (a7f52003 review)", () => {
  const ALONE = MODEL.join(".");
  it("typed or undone where a newer reading left it to decide: decided by that, one state over the latest", () => {
    const latest = changed(FORM, MODEL, "gpt-4o-mini-transcribe");
    const left = rebase(setValue(newDraft(FORM, 1), FORM, MODEL, "whisper-1", 1), latest, 2);
    expect(left.conflicts.map((one) => one.path)).toEqual([MODEL]);
    const typed = setValue(left, latest, MODEL, "whisper-2", 3);
    expect(typed.conflicts).toEqual([]);
    expect(typed.changes).toEqual([{ path: MODEL, value: "whisper-2", remove: false, base: "gpt-4o-mini-transcribe" }]);
    expect(setValue(left, latest, MODEL, "gpt-4o-mini-transcribe", 3)).toMatchObject({ changes: [], conflicts: [] });
    expect(revert(left, MODEL, 3)).toMatchObject({ changes: [], conflicts: [] });
  });

  it("cancelled after the Host's file changed elsewhere: the input from before put back over the latest reading, one state for the setting; the latest kept, nothing of it left to save", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    // Kept from before: this setting's change, and another's.
    const { editor } = editorOf(records, host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    editor.set(MODEL, "earlier-model");
    await until(() => editor.snapshot().draft?.changes.length === 2);
    editor.leave();

    // Typed here, the file changed elsewhere meanwhile, found by the check.
    const alone = editorOf(records, host, ALONE);
    alone.editor.open();
    await until(() => alone.editor.snapshot().draft?.changes.length === 2);
    alone.editor.set(MODEL, "whisper-1");
    await until(() => alone.editor.snapshot().draft?.changes.some((one) => one.value === "whisper-1") === true);
    host.form = changed(FORM, MODEL, "gpt-4o-mini-transcribe");
    host.review = async () => {
      throw new HostError("conflict", "changed", { status: 409, code: "revision_conflict", details: {} });
    };
    await alone.editor.check();
    await until(() => (alone.editor.snapshot().draft?.conflicts.length ?? 0) === 1);

    // Cancelled: the earlier input, merged over what the file holds now; never beside it.
    alone.editor.restore();
    await until(() => alone.editor.snapshot().draft?.conflicts[0]?.mine.value === "earlier-model");
    const back = alone.editor.snapshot().draft!;
    expect(back.changes.map((one) => one.path.join("."))).toEqual([LANGUAGE.join(".")]);
    expect(back.conflicts.map((one) => [one.path.join("."), one.mine.value, one.theirs])).toEqual([[ALONE, "earlier-model", "gpt-4o-mini-transcribe"]]);
    alone.editor.leave();

    // Opened again, the latest kept: nothing of it left to check or save; the other change kept.
    host.review = async () => ({ bundle: "alpha", files: [], reaches: ["alpha"], unread_bundles: [], unavailable: [], dependencies: [] });
    const reopened = editorOf(records, host, ALONE);
    reopened.editor.open();
    await until(() => (reopened.editor.snapshot().draft?.conflicts.length ?? 0) === 1);
    // Cancelled at once: what was left to decide is the input it opened over, kept as it was.
    reopened.editor.restore();
    expect(reopened.editor.snapshot().draft?.conflicts.map((one) => one.mine.value)).toEqual(["earlier-model"]);
    reopened.editor.decide(MODEL, "theirs");
    await until(() => reopened.editor.snapshot().draft?.conflicts.length === 0);
    expect(reopened.editor.snapshot().draft?.changes.map((one) => one.path.join("."))).toEqual([LANGUAGE.join(".")]);
    const reviews = host.reviews.length;
    await reopened.editor.check();
    await reopened.editor.save();
    expect(host.reviews).toHaveLength(reviews);
    expect(host.asked).toEqual([]);
    expect((await reopened.drafts.get("alpha"))?.changes.map((one) => one.path.join("."))).toEqual([LANGUAGE.join(".")]);

    // Typed again over the latest: one change, over what the file holds now.
    reopened.editor.set(MODEL, "whisper-2");
    await until(() => reopened.editor.snapshot().draft?.changes.length === 2);
    expect(reopened.editor.snapshot().draft?.changes.find((one) => one.path.join(".") === ALONE)?.base).toBe("gpt-4o-mini-transcribe");
    expect(reopened.editor.snapshot().draft?.conflicts).toEqual([]);
  });
});

describe("an installation refused as the Host stopped (review of 154e78a3, MReview)", () => {
  it("drops the plan read before the Host stopped: nothing is installed until the latest plan is read for the draft", async () => {
    const host = new Host();
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.plan();
    host.stopping = true;
    await editor.install();
    expect(editor.snapshot().asked).toMatchObject({ step: "refused", change: "install", code: "host_stopping" });
    expect(editor.snapshot().plan).toEqual({ state: "none" });

    // Reviewed: the request let go; installing is asked only over a plan read again.
    host.stopping = false;
    await editor.done();
    await editor.install();
    expect(host.asked).toEqual([]); // The refused one never reached the Host; nothing since
    expect(host.plans).toHaveLength(1);
    await editor.plan();
    expect(host.plans).toHaveLength(2);
    void editor.install();
    await until(() => host.asked.length === 1);
    expect(host.asked[0]!.ask).toMatchObject({ endpoint: "setup.install", params: { name: "alpha" } });
  });
});

describe("a draft checked again and saved as the files hold it", () => {
  const voice = (form: SetupForm, path: readonly string[], value: unknown, revision: string) => {
    const read = changed(form, path, value);
    return { ...read, files: read.files.map((one) => (one.name === VOICE ? { ...one, revision } : one)) };
  };

  it("checks a conflict left to decide again on every reading: shown and decided at what the files hold now", () => {
    const draft = setValue(newDraft(FORM, 1), FORM, LANGUAGE, "en", 2);
    const once = voice(FORM, LANGUAGE, "de", `sha256:${"1".repeat(64)}`);
    const left = rebase(draft, once, 3);
    expect(left.conflicts.map((one) => one.theirs)).toEqual(["de"]);

    // Saved again elsewhere: the overlap shows the value the files hold now, not the one before.
    const twice = voice(FORM, LANGUAGE, "fr", `sha256:${"2".repeat(64)}`);
    const again = rebase(left, twice, 4);
    expect(again.conflicts.map((one) => one.theirs)).toEqual(["fr"]);
    expect(again.revisions[VOICE]).toBe(`sha256:${"2".repeat(64)}`);
    // Decided over what is read now, the save is bound to that reading's revisions.
    const decided = decide(again, twice, LANGUAGE, "mine", 5);
    expect(decided.changes).toEqual([expect.objectContaining({ path: LANGUAGE, value: "en", base: "fr" })]);
    expect(saveOf(decided).revisions[VOICE]).toBe(`sha256:${"2".repeat(64)}`);

    // Set back where the draft read it: no overlap is left, the change stands.
    const back = voice(FORM, LANGUAGE, formValue(FORM, LANGUAGE), `sha256:${"3".repeat(64)}`);
    expect(rebase(again, back, 6)).toMatchObject({ conflicts: [], changes: [expect.objectContaining({ path: LANGUAGE, value: "en" })] });
    // Set elsewhere to what the draft sets: nothing is left to change.
    const theirs = voice(FORM, LANGUAGE, "en", `sha256:${"4".repeat(64)}`);
    expect(rebase(again, theirs, 7)).toMatchObject({ conflicts: [], changes: [] });
  });

  it("writes the default shown in place of a value refused, which the file still holds", () => {
    const location = LANGUAGE.join(".");
    const refused = { ...FORM, refused: [{ location, problem: "is not one of the values it takes", file: `configs/${VOICE}.yaml`, line: 12 }] };
    const shown = formValue(refused, LANGUAGE);
    const draft = setValue(newDraft(refused, 1), refused, LANGUAGE, shown, 2);
    expect(saveOf(draft).changes).toEqual([{ path: LANGUAGE, value: shown }]);
    // Where nothing was refused, setting what is read changes nothing.
    expect(setValue(newDraft(FORM, 1), FORM, LANGUAGE, shown, 2).changes).toEqual([]);
  });

  it("switches a section the bundle writes itself only with its removal, confirmed, and edits it only once saved", async () => {
    const inline = { ...FORM, sections: FORM.sections.map((one) => (one.section === "voice" ? { ...one, file: "bundles/alpha" } : one)) };
    const name = VOICE.replace(/^profiles\//, "");
    const draft = chooseProfile(newDraft(inline, 1), inline, "voice", name, 2);
    expect(replacing(draft, draft.profiles[0]!)).toBe(true);
    expect(saveOf(draft)).toMatchObject({ changes: [{ path: ["voice"], remove: true }], profiles: { voice: name } });
    // Until the switch is saved and read again, the section is not edited.
    expect(setValue(draft, inline, LANGUAGE, "en", 3)).toBe(draft);
    // A section with changes of its own is not switched: they are saved or undone first.
    const edited = setValue(newDraft(inline, 1), inline, LANGUAGE, "en", 2);
    expect(chooseProfile(edited, inline, "voice", name, 3)).toBe(edited);

    // Saved only once the person confirmed what it removes.
    const host = new Host();
    host.form = inline;
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.choose("voice", name);
    await until(() => editor.snapshot().draft?.profiles.length === 1);
    await editor.check();
    await editor.save();
    expect(host.asked).toHaveLength(0);
    await editor.save({ replacing: true });
    expect(host.asked.map((one) => one.ask.body)).toEqual([expect.objectContaining({ changes: [{ path: ["voice"], remove: true }], profiles: { voice: name } })]);
  });

  it("a profile chosen, saved elsewhere meanwhile and left for later: the section stays locked, and keeping the choice chooses it again", async () => {
    const voice = FORM.profiles.find((one) => one.name === VOICE)!;
    const name = VOICE.replace(/^profiles\//, "");
    const inline = { ...FORM, sections: FORM.sections.map((one) => (one.section === "voice" ? { ...one, file: "bundles/alpha" } : one)) };
    const host = new Host();
    host.form = inline;
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.choose("voice", name);
    await until(() => editor.snapshot().draft?.profiles.length === 1);

    const revision = `sha256:${"7".repeat(64)}`;
    host.form = { ...inline, profiles: inline.profiles.map((one) => (one.name === voice.name ? { ...one, revision } : one)) };
    await editor.read();
    await until(() => editor.snapshot().draft?.profileConflicts.length === 1);
    // Left to decide later; meanwhile the section is not edited.
    editor.set(LANGUAGE, "en");
    expect(editor.snapshot().draft?.changes).toEqual([]);
    editor.decideProfile("voice", "mine");
    expect(editor.snapshot().draft).toMatchObject({ changes: [], conflicts: [], profileConflicts: [], profiles: [expect.objectContaining({ section: "voice", name, revision })] });
  });
});

/** A secret store whose writes and removals each wait for `release`, in any order asked. */
class SlowSecrets extends MemorySecrets {
  readonly waiting: (() => void)[] = [];

  #held<T>(work: () => Promise<T>): Promise<T> {
    return new Promise<void>((done) => this.waiting.push(done)).then(work);
  }

  override set(name: string, value: string, persistence: "session" | "remembered") {
    return this.#held(() => super.set(name, value, persistence));
  }

  override delete(name: string) {
    return this.#held(() => super.delete(name));
  }
}

describe("a draft's writes on this device", () => {
  it("land in the order asked: a later change, a discard or a save is never undone by an earlier write", async () => {
    const secrets = new SlowSecrets();
    const drafts = new SetupDrafts({ secrets }).scope("entry-1", "remembered");
    const first = setValue(newDraft(FORM, 1), FORM, LANGUAGE, "en", 2);
    const second = setValue(first, FORM, LANGUAGE, "de", 3);
    const writes = [drafts.put(first), drafts.put(second), drafts.remove("alpha"), drafts.put(second)];
    const reading = drafts.get("alpha");
    // Each waits its turn: the store is asked for one at a time, the later ones released first.
    for (let released = 0; released < 4; released += 1) {
      await until(() => secrets.waiting.length === 1);
      secrets.waiting.shift()!();
    }
    await Promise.all(writes);
    expect(await reading).toEqual(second);
    const discarded = drafts.remove("alpha");
    await until(() => secrets.waiting.length === 1);
    secrets.waiting.shift()!();
    await discarded;
    expect(await drafts.get("alpha")).toBeNull();
  });

  it("discarded right after rapid changes, are found gone on the page opened again, whichever write ends first", async () => {
    const records = new MemoryRecords();
    const secrets = new SlowSecrets();
    secretsOf.set(records, secrets);
    const host = new Host();
    const first = editorOf(records, host);
    first.editor.open();
    await until(() => first.editor.snapshot().form.state === "read");
    first.editor.set(LANGUAGE, "en");
    first.editor.set(MODEL, "whisper-1");
    let discarded = false;
    void first.editor.discard().then(() => (discarded = true));
    // The store ends the latest of what it was asked first: each write waits its turn, so the
    // discard is never followed by a write asked before it.
    for (let tries = 0; !discarded && tries < 400; tries += 1) {
      await new Promise((done) => setTimeout(done, 0));
      secrets.waiting.pop()?.();
    }
    expect(discarded).toBe(true);
    first.editor.leave();
    const again = editorOf(records, host);
    again.editor.open();
    await until(() => again.editor.snapshot().form.state === "read" && again.editor.snapshot().draft !== null);
    expect(again.editor.snapshot().draft?.changes).toEqual([]);
    expect(await again.drafts.get("alpha")).toBeNull();
  });

  it("are not changed while a save asked from here is under way: what it sent is what it lets go", async () => {
    const host = new Host();
    host.waits = [new Promise<OperationView>(() => undefined)];
    const { editor } = editorOf(new MemoryRecords(), host);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    editor.set(LANGUAGE, "en");
    await until(() => editor.snapshot().draft?.changes.length === 1);
    await editor.check();
    void editor.save();
    await until(() => editor.snapshot().asked.step === "accepted");
    const sent = editor.snapshot().draft;
    editor.set(MODEL, "whisper-1");
    expect(editor.snapshot().draft).toBe(sent);
  });

  it("saved, and told so only as the Host keeps the save without its result, are let go", async () => {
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

    const summary: EndedOperationView = { id: "op1", kind: "setup.save", state: "succeeded", error: null, key: null, requested_by: null, created_at: "2026-12-28T00:00:00Z", ended_at: "2026-12-28T00:00:01Z" };
    host.request = async (key) => ({ key, found: "ended", operation: null, ended: { ...summary, key }, journal: READING });
    const again = editorOf(records, host);
    again.editor.open();
    await until(() => again.editor.snapshot().asked.step === "ended");
    await until(() => again.editor.snapshot().draft?.changes.length === 0);
    expect(await again.drafts.get("alpha")).toBeNull();
    expect(host.asked).toHaveLength(1);
  });
});
