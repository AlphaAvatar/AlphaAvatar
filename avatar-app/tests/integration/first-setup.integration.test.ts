/**
 * A configuration set up from the App against a real Host (Batch 3 Setup unit D, after the
 * review of fb986d87): created only, never made the default even where none is set, while a
 * bundle created as `config init` makes one still becomes the default where none is; its Setup
 * kept on this device and taken up by a page made anew; a check this device asked for another
 * bundle (Repair's) never taken up or enabling it; enabled only as chosen after its own check
 * passed, the Host refusing it over a file another client saved after that check (review of
 * 950460a5, C-R01); checked again only as a new request.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceCredential } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { RestartNeedReader } from "../../src/services/hosts/host/host-restart";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations, type OperationsPort } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { BundleSetup, checkRun, repairAt } from "../../src/services/hosts/host/setup/first/bundle-setup";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const hash = async (text: string) => sha256(text);
const requestId = () => randomBytes(16).toString("base64url");

/** The servers a test made on this machine, closed once the tests end, however they end. */
const servers: Server[] = [];

/** A server on this machine that takes each connection and closes it, standing for every service
 * a test's Host reaches, so that none outside it is. */
async function listener(): Promise<{ readonly server: Server; readonly port: number }> {
  const server = createServer((socket) => socket.end());
  servers.push(server);
  await new Promise<void>((listen) => server.listen(0, "127.0.0.1", listen));
  return { server, port: (server.address() as { port: number }).port };
}

/** A port on this machine nothing listens on. */
async function closedPort(): Promise<number> {
  const { server, port } = await listener();
  await new Promise<void>((close) => server.close(() => close()));
  return port;
}

async function until(test: () => boolean, ms = 120_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error("Not reached in time");
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe("a configuration set up from the App on a real Host", () => {
  let host: RunningHost;
  let paired: HostClient;
  let hostId: string;
  const records = new MemoryRecords();
  const secrets = new MemorySecrets();
  let locks = 0;
  const port: OperationsPort = { operate: (work, signal) => work(paired, signal) };

  /** One device's store of what it asked, shared by every page made on it. */
  function operationsOf(): HostOperations {
    locks += 1;
    const store = new HeldOperations({ records, secrets, lock: runtimeLock(`first-it-${locks}`), sha256: hash });
    return new HostOperations(port, store.scope("entry", "remembered"), { sha256: hash });
  }

  /** The Setup page of `bundle` (null: a new one), made anew as a page shown again is. */
  function setupOf(bundle: string | null): BundleSetup {
    const restart = new RestartNeedReader(() => ({ operate: (work, options) => work(paired, options?.signal ?? new AbortController().signal) }));
    const flows = new SetupDrafts({ secrets }).flows("entry", "remembered");
    return new BundleSetup({ port, operations: operationsOf(), flows, restart, bundle, hostId: () => hostId, ended: () => undefined });
  }

  beforeAll(async () => {
    host = await startHost();
    const client = new HostClient({ baseUrl: host.url, transport: fetchTransport() });
    const made = await host.local("POST", "/api/pairing/codes");
    const code = (made.json as { code: string }).code;
    const credential = new DeviceCredential(randomBytes(32).toString("base64url"));
    const id = requestId();
    await client.submitPairing(id, { code, deviceName: "First setup test", scopes: ["manage"], credentialSha256: sha256(credential.reveal()) });
    expect((await host.approve(id)).status).toBe(200);
    paired = client.withCredential(credential);
    hostId = (await paired.status()).host_id;
  });

  afterAll(async () => {
    for (const server of servers) server.close();
    await host?.stop();
  });

  it("is created only, never the default where none is set; one created as `config init` makes it still becomes the default", async () => {
    const setup = setupOf(null);
    setup.open();
    await setup.create("studio", "studio");
    expect(setup.snapshot()).toMatchObject({ creation: { state: "created", name: "studio" }, flow: { bundle: "studio", origin: "new", stage: "parts" } });
    expect((await paired.configs()).default_bundle).toBeNull();

    expect((await host.local("POST", "/api/configs/bundles", { name: "home", avatar_id: "home" })).status).toBe(201);
    expect((await paired.configs()).default_bundle).toBe("home");
    setup.leave();
  });

  it("never takes up a check this device asked for another bundle; enabled as chosen by its own that passed, refused over a save since; checked again with a new request", async () => {
    // Repair's check of home, asked from this device and ended, still held.
    const repair = operationsOf();
    const journal = (await paired.operations()).journal;
    const asked = await repair.ask(hostId, { endpoint: "configs.check", body: { target: "home", overrides: [] } }, journal, new AbortController().signal);
    expect(asked.kind).toBe("accepted");
    const ended = async () => (await paired.operations("config.check")).operations.every((one) => one.ended_at !== null);
    let done = false;
    while (!done) done = await ended();

    // a7c08e6e review: every service it reaches on this machine alone, as a server of one's own
    // its settings name (its web search, which none can stand in for, off): nothing outside it is
    // reached, and a service not reached needs attention as a part does.
    const listening = await listener();
    const closed = await closedPort();
    const profiles = join(host.home, "configs", "profiles", "studio", "plugins");
    for (const file of ["foundation/loop", "foundation/voice", "perception/memory", "perception/persona", "tools/tools"]) {
      const path = join(profiles, file, "main.yaml");
      await writeFile(path, (await readFile(path, "utf8")).replaceAll("base_url: null", `base_url: http://127.0.0.1:${listening.port}/v1`));
    }
    const tools = join(profiles, "tools/tools/main.yaml");
    const searching = /(deepresearch:\n(?:  #[^\n]*\n)*  plugin:) default/;
    expect(await readFile(tools, "utf8")).toMatch(searching);
    await writeFile(tools, (await readFile(tools, "utf8")).replace(searching, "$1 null"));

    const setup = setupOf("studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
    await new Promise((settle) => setTimeout(settle, 200));
    expect(setup.snapshot()).toMatchObject({ asked: { step: "idle" }, check: null, enabling: { state: "none" } });
    expect((await paired.configs()).default_bundle).toBe("home");

    // Its own check, item by item: every one reported with its stable ID, the credentials its
    // parts need holding no value yet the one that needs attention, repaired at its step.
    await setup.check();
    await until(() => setup.snapshot().check !== null);
    expect(setup.snapshot().check?.state).toBe("refused");
    const first = checkRun(setup.snapshot().asked);
    expect(first.ended).toBe(true);
    expect(first.total).toBe(first.items.length);
    expect(first.items.map((item) => item.id)).toEqual(expect.arrayContaining(["configuration", "storage", "part:host.rtc.backend", "part:loop.plugin", "models", "credentials"]));
    expect(new Set(first.items.map((item) => item.sequence)).size).toBe(first.items.length);
    const credentials = first.items.find((item) => item.id === "credentials")!;
    expect(credentials).toMatchObject({ state: "failed", remedy: "credentials", reason: "missing_credentials", kind: "validation" });
    // Its checks passed but for the credentials: its services reached, each apart.
    expect(first.items.filter((item) => item.id !== "credentials").every((item) => item.state === "passed")).toBe(true);
    const reached = first.items.filter((item) => item.kind === "reachability");
    expect(reached.length).toBeGreaterThan(0);
    expect(reached.every((item) => item.scope === "service")).toBe(true);
    expect((await paired.configs()).default_bundle).toBe("home");

    // Stored as a person stores them at the credentials step: placeholders; the session server's
    // address, a credential itself, where nothing answers.
    const form = await paired.setupForm("studio");
    const store = async (url: string) => {
      const values = Object.fromEntries(form.needs.filter((need) => need.required && need.state !== "set").map((need) => [need.name, need.secret ? "placeholder-not-a-key" : url]));
      expect(Object.keys(values)).toEqual(expect.arrayContaining(credentials.locations));
      const write = operationsOf();
      const stored = await write.ask(hostId, { endpoint: "credentials.write", body: { set: values, remove: [] } }, (await paired.operations()).journal, new AbortController().signal);
      expect(stored.kind).toBe("accepted");
      let written = false;
      while (!written) written = (await paired.operations("credentials.write")).operations.every((one) => one.ended_at !== null);
    };
    await store(`ws://127.0.0.1:${closed}`);
    // c2c5115c review: an MCP server of its tools where nothing answers, too.
    const toolsText = await readFile(tools, "utf8");
    expect(toolsText).toContain("  servers: {}\n");
    await writeFile(tools, toolsText.replace("  servers: {}\n", `  servers:\n    docs:\n      url: http://127.0.0.1:${closed}/mcp\n`));

    // Checked again: its session server not reached, so it needs attention, repaired at the
    // credentials; never kept as passed, never offered to enable.
    await setup.check();
    await until(() => setup.snapshot().check?.state === "refused" && setup.snapshot().asked.step === "ended");
    const items = checkRun(setup.snapshot().asked).items;
    const unreached = items.find((item) => item.id === "service:host.rtc.backend")!;
    expect(unreached).toMatchObject({ state: "failed", reason: "unreachable", remedy: "credentials", kind: "reachability" });
    expect(setup.snapshot().flow?.checked).toBeNull();
    // The MCP server's, by the setting its URL is written at, repaired there: in its file's text
    // at the line writing it, as the Host's form says, never at the part's sources.
    const server = items.find((item) => item.id === "service:tools.mcp.servers.docs.url")!;
    expect(server).toMatchObject({ state: "failed", reason: "unreachable", remedy: "settings", locations: ["tools.mcp.servers.docs.url"] });
    const asForm = await paired.setupForm("studio");
    const line = asForm.written.find((key) => key.path.join(".") === "tools.mcp.servers.docs.url")!.line;
    expect(repairAt(server, asForm)).toEqual({ kind: "file", file: "profiles/studio/plugins/tools/tools/main", line });
    expect((await readFile(tools, "utf8")).split("\n")[line - 1]).toContain(`url: http://127.0.0.1:${closed}/mcp`);
    await writeFile(tools, toolsText);

    // Its address one that answers: checked again, passed on this Host: kept, enabling it the
    // person's choice (MChecked).
    await store(`ws://127.0.0.1:${listening.port}`);
    const isKept = () => (setup.snapshot().flow?.checked ?? null) !== null && setup.snapshot().asked.step === "idle";
    await setup.check();
    await until(isKept);
    expect(setup.snapshot().rechecking).toBe(true);
    await new Promise((settle) => setTimeout(settle, 200));
    expect(setup.snapshot().enabling.state).toBe("none");
    expect((await paired.configs()).default_bundle).toBe("home");

    // Review of 950460a5, C-R01: another client saves the bundle after the check passed; enabling
    // what was checked is refused by the Host, the default as it was, checked again first.
    const path = "/api/configs/bundles/studio";
    const read = (await host.local("GET", path)).json as { text: string; revision: string };
    const saved = await host.local("PUT", path, { text: `${read.text}\n# Saved after the check\n`, base_revision: read.revision });
    expect(saved.status).toBe(202);
    let saved_ = false;
    while (!saved_) saved_ = (await paired.configs()).bundles.find((one) => one.name === "studio")?.revision !== read.revision;
    await setup.enable();
    expect(setup.snapshot()).toMatchObject({ enabling: { state: "changed" }, flow: { checked: null, enabling: null } });
    expect((await paired.configs()).default_bundle).toBe("home");

    // Checked again, a new request of its own, over what is saved now: then enabled as chosen.
    await setup.check();
    await until(isKept);
    await setup.enable();
    // Enabled and its next step kept: on to the step itself (review of 33f674ef), never left saving.
    expect(setup.snapshot().enabling.state).toBe("none");
    expect(["restart", "start"]).toContain(setup.snapshot().flow?.stage);
    expect((await paired.configs()).default_bundle).toBe("studio");
    const studio = (await paired.operations("config.check")).operations.filter((one) => (one.target as { target?: string }).target === "studio");
    expect(studio).toHaveLength(4);
    expect(new Set(studio.map((one) => one.key)).size).toBe(4);

    // Repair's check of home is still held on this device, never let go by the Setup.
    const held = await new HeldOperations({ records, secrets, lock: runtimeLock("first-it-read"), sha256: hash }).scope("entry", "remembered").list();
    expect(held.some((one) => one.endpoint === "configs.check" && one.purpose === undefined)).toBe(true);
    setup.leave();
  });
});
