/**
 * Setup's model and server fields against a real Host (review of 2b15ffb9, P2), as the pages'
 * editors write them: a bundle's task or speech setting on a server of one's own, its key's
 * variable the one `alphaavatar setup` names after that server or one of the person's own, taken
 * back to the provider's service in the picker. The key's variable follows where its key is sent:
 * the Host's own check passes the result, the provider reads its own variable again, and a
 * variable of one's own is never read for the provider; cancelled, nothing changes. The stored
 * keys are never touched (none is stored here: the variables are names only).
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { TextProvider } from "../../src/i18n";
import { fetchTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceCredential, type ServerSetting, type TaskModel } from "../../src/protocol";
import { ServerEditor, TaskModelEditor } from "../../src/screens/settings/hosts/host/setup/edit/fields";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations, type OperationsPort } from "../../src/services/hosts/host/operations/host-operations";
import { formValue, shownValue } from "../../src/services/hosts/host/setup/edit/draft";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { SetupEditor } from "../../src/services/hosts/host/setup/edit/setup-editor";
import { useSnapshot } from "../../src/services/react";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { HOST_BIN, startHost, type RunningHost } from "./support/host";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

// Node's own fetch, as the pages' environment keeps it: the one Expo installs cannot reach a Host.
declare const nodeFetch: typeof fetch;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const hash = async (text: string) => sha256(text);
const requestId = () => randomBytes(16).toString("base64url");
const SERVER = "http://127.0.0.1:8000/v1";
const SPEECH_SERVER = "https://stt.example/v1";
const press = (name: string) => act(async () => fireEvent.press(screen.getByLabelText(name)));
const radio = (name: string) => act(async () => fireEvent.press(screen.getByRole("radio", { name })));

async function until(test: () => boolean, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error("Not reached in time");
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** The variable `alphaavatar setup` names after `url`, as the Host's own code names it. */
async function serverKey(url: string): Promise<string> {
  const python = join(dirname(HOST_BIN), "python");
  const code = "import sys; from alphaavatar.agents.utils.env_utils import server_key; print(server_key(sys.argv[1]))";
  const { stdout } = await promisify(execFile)(python, ["-B", "-c", code, url], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ALPHAAVATAR_MODEL_OFFLINE: "1" } });
  return stdout.trim();
}

/** The field a page shows for `path`, over `editor`'s form and draft, as the pages compose it. */
function Field({ editor, path }: { readonly editor: SetupEditor; readonly path: string }) {
  const state = useSnapshot(editor);
  if (state.form.state !== "read" || state.draft === null) return null;
  const { form } = state.form;
  const draft = state.draft;
  const model = form.models.find((one) => one.path.join(".") === path);
  if (model === undefined) throw new Error(`No field at ${path}`);
  const onSet = (at: readonly string[], value: unknown) => editor.set(at, value);
  return (
    <TextProvider language="en" system="en">
      {model.kind === "server" ? (
        <ServerEditor setting={model} label="Recognition server" value={shownValue(draft, form, model.path)} keyValue={shownValue(draft, form, model.key_path)} readKey={formValue(form, model.key_path)} onSet={onSet} />
      ) : model.kind === "setting" ? null : (
        <TaskModelEditor model={model} label="Main model" valueOf={(at) => shownValue(draft, form, at)} readOf={(at) => formValue(form, at)} onSet={onSet} />
      )}
    </TextProvider>
  );
}

describe("Setup's model and server fields back to a provider's service, checked by a real Host (review of 2b15ffb9, P2)", () => {
  let host: RunningHost;
  let paired: HostClient;
  let hostId: string;
  let records: MemoryRecords;
  let secrets: MemorySecrets;
  let locks = 0;
  const loop = (bundle: string) => join(host.home, "configs", "profiles", bundle, "plugins", "foundation", "loop", "main.yaml");
  const voice = (bundle: string) => join(host.home, "configs", "profiles", bundle, "plugins", "foundation", "voice", "main.yaml");

  function editorOf(bundle: string): SetupEditor {
    locks += 1;
    const port: OperationsPort = { operate: (work, signal) => work(paired, signal) };
    const store = new HeldOperations({ records, secrets, lock: runtimeLock(`setup-fields-it-${locks}`), sha256: hash });
    const operations = new HostOperations(port, store.scope("entry", "remembered"), { sha256: hash });
    const drafts = new SetupDrafts({ secrets }).scope("entry", "remembered");
    return new SetupEditor({ port, operations, drafts, bundle, hostId: () => hostId, ended: () => undefined, only: null });
  }

  /** A new bundle `name`, its file at `file` holding `server` and the variable `key` where
   * `config init` writes the first of them unset (`indent`: theirs). */
  async function bundleWith(name: string, file: (bundle: string) => string, indent: string, server: string, key: string): Promise<string> {
    expect((await host.local("POST", "/api/configs/bundles", { name, avatar_id: name })).status).toBe(201);
    const text = await readFile(file(name), "utf8");
    expect(text).toContain(`${indent}base_url: null\n`);
    expect(text).toContain(`${indent}api_key_env: null\n`);
    await writeFile(file(name), text.replace(`${indent}base_url: null\n`, `${indent}base_url: ${server}\n`).replace(`${indent}api_key_env: null\n`, `${indent}api_key_env: ${key}\n`));
    return readFile(file(name), "utf8");
  }

  async function opened(bundle: string): Promise<SetupEditor> {
    const editor = editorOf(bundle);
    editor.open();
    await until(() => editor.snapshot().form.state === "read");
    return editor;
  }

  /** What the bundle's form says its parts read, by variable name. */
  const needs = async (bundle: string) => (await paired.setupForm(bundle)).needs.map((need) => need.name);

  beforeAll(async () => {
    host = await startHost();
    const client = new HostClient({ baseUrl: host.url, transport: fetchTransport(nodeFetch) });
    const made = await host.local("POST", "/api/pairing/codes");
    const code = (made.json as { code: string }).code;
    const credential = new DeviceCredential(randomBytes(32).toString("base64url"));
    const id = requestId();
    await client.submitPairing(id, { code, deviceName: "Setup fields test", scopes: ["manage"], credentialSha256: sha256(credential.reveal()) });
    expect((await host.approve(id)).status).toBe(200);
    paired = client.withCredential(credential);
    hostId = (await paired.status()).host_id;
    records = new MemoryRecords();
    secrets = new MemorySecrets();
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("a task on a server of one's own, its key in the variable setup names after it: left there as the provider's, the Host refuses it; chosen back in the picker, checked and saved, the provider reads its own again", async () => {
    const key = await serverKey(SERVER);
    await bundleWith("kappa", loop, "      ", SERVER, key);

    // As it was: the server's variable left behind, the address alone cleared, the Host refuses it.
    const editor = await opened("kappa");
    const read = editor.snapshot().form;
    if (read.state !== "read") throw new Error("Not read");
    const task = read.form.models.find((one) => one.kind === "llm" && one.path.join(".") === "loop.init_config.model") as TaskModel | undefined;
    if (task === undefined) throw new Error("No loop model");
    expect(task.server).toBe(SERVER);
    editor.set([...task.path, "model"], "gpt-5-mini");
    editor.set(task.server_path, null);
    await editor.check();
    // Refused where the task is: its variable named after a server its URL no longer is.
    expect(editor.snapshot().review).toMatchObject({ state: "refused", code: "config_refused", details: { fields: ["loop.init_config.model"] } });
    editor.revert([...task.path, "model"]);
    editor.revert(task.server_path);
    await until(() => editor.snapshot().draft?.changes.length === 0);

    await render(<Field editor={editor} path="loop.init_config.model" />);
    await press(`Main model, Own server · ${SERVER} · ${task.model}`);
    const openai = task.providers.find((one) => one.server)!;
    const other = openai.models.find((name) => name !== task.model)!;
    await radio(openai.title);
    await radio(other);
    const draft = editor.snapshot().draft!;
    expect(draft.changes.map((change) => [change.path.join("."), change.value])).toEqual([
      ["loop.init_config.model.provider", openai.name],
      ["loop.init_config.model.model", other],
      ["loop.init_config.model.extra.base_url", null],
      ["loop.init_config.model.extra.api_key_env", null],
    ].filter(([path]) => path !== "loop.init_config.model.provider" || openai.name !== task.provider));
    await editor.check();
    expect(editor.snapshot().review).toMatchObject({ state: "checked" });
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    const saved = await readFile(loop("kappa"), "utf8");
    expect(saved).toContain("      base_url: null\n      api_key_env: null\n");
    expect(saved).not.toContain(key);
    editor.leave();
    screen.unmount();
  });

  it("a variable of one's own for the server: never read for the provider once back to its service; cancelled first, nothing changed", async () => {
    const own = await bundleWith("lambda", loop, "      ", SERVER, "MY_SERVER_KEY");
    expect(await needs("lambda")).toContain("MY_SERVER_KEY");
    const editor = await opened("lambda");
    const read = editor.snapshot().form;
    if (read.state !== "read") throw new Error("Not read");
    const task = read.form.models.find((one) => one.kind === "llm" && one.path.join(".") === "loop.init_config.model") as TaskModel;
    const openai = task.providers.find((one) => one.server)!;
    const other = openai.models.find((name) => name !== task.model)!;
    const field = `Main model, Own server · ${SERVER} · ${task.model}`;
    await render(<Field editor={editor} path="loop.init_config.model" />);

    // Cancelled: nothing of the draft, the file or what it reads changed.
    await press(field);
    await radio(openai.title);
    await press("Cancel");
    expect(editor.snapshot().draft?.changes).toEqual([]);
    expect(screen.getByLabelText(field)).toBeTruthy();

    await press(field);
    await radio(openai.title);
    await radio(other);
    await editor.check();
    expect(editor.snapshot().review).toMatchObject({ state: "checked" });
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    expect(await readFile(loop("lambda"), "utf8")).toBe(own.replace(`      base_url: ${SERVER}\n      api_key_env: MY_SERVER_KEY\n`, "      base_url: null\n      api_key_env: null\n").replace(`model: ${task.model}\n`, `model: ${other}\n`));
    const after = await needs("lambda");
    expect(after).not.toContain("MY_SERVER_KEY");
    expect(after).toContain("OPENAI_API_KEY");
    editor.leave();
    screen.unmount();
  });

  it("speech's server of one's own, its key in the variable setup names after it: the provider's service chosen, checked and saved, the server's variable gone with it", async () => {
    const key = await serverKey(SPEECH_SERVER);
    const own = await bundleWith("mu", voice, "    ", SPEECH_SERVER, key);
    const editor = await opened("mu");
    const read = editor.snapshot().form;
    if (read.state !== "read") throw new Error("Not read");
    const setting = read.form.models.find((one) => one.kind === "server") as ServerSetting | undefined;
    if (setting === undefined) throw new Error("No speech server");
    await render(<Field editor={editor} path={setting.path.join(".")} />);
    await press(`Recognition server, Own server · ${SPEECH_SERVER}`);
    await radio("Provider service");
    expect(editor.snapshot().draft!.changes.map((change) => [change.path.join("."), change.value])).toEqual([
      [setting.path.join("."), null],
      [setting.key_path.join("."), null],
    ]);
    await editor.check();
    expect(editor.snapshot().review).toMatchObject({ state: "checked" });
    await editor.save();
    await until(() => editor.snapshot().asked.step === "ended");
    expect(editor.snapshot().asked).toMatchObject({ operation: { state: "succeeded" } });
    expect(await readFile(voice("mu"), "utf8")).toBe(own.replace(`    base_url: ${SPEECH_SERVER}\n`, "    base_url: null\n").replace(`    api_key_env: ${key}\n`, "    api_key_env: null\n"));
    editor.leave();
    screen.unmount();
  });
});
