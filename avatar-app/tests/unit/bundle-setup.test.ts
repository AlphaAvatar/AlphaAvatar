/**
 * A configuration set up from the App (Batch 3 Setup unit D, with the reviews of fb986d87 and
 * 950460a5): created installing, enabling and starting nothing; where it stands kept on this
 * device and taken up again by a page shown again or the App restarted; enabled only as the person
 * chooses after a check of its own passed, the Host comparing the files that check read (another
 * bundle's, Repair's or an earlier Setup's check never enables it); every end of its check with a
 * way on, a new check a new request; a record this device cannot read never replaced, a save it
 * cannot make stopping what depends on it; an enable whose answer was lost kept unknown and read
 * from the Host's default when shown again; and the start held until the Host is read not to need
 * a restart.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { StorageError } from "../../src/platform/storage/types";
import { HostError, type AvatarView, type CheckItem, type ConfigList, type Journal, type OperationRequestAnswer, type OperationView, type SetupForm } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { RestartNeedReader } from "../../src/services/hosts/host/host-restart";
import { HeldOperations, type HeldOperation } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts, type ScopedFlows, type SetupFlow } from "../../src/services/hosts/host/setup/edit/drafts";
import { BundleSetup, checkRun, freeName, repairAt } from "../../src/services/hosts/host/setup/first/bundle-setup";
import { Repair } from "../../src/services/hosts/host/setup/repair/repair";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

/** A `config check` of `target` that ended: passed or refused, over `files` as it read them. */
function check(valid: boolean, { target = "studio", files = { "bundles/studio": "r1" } as Record<string, string> | null, id = "op1" } = {}): OperationView {
  return {
    id,
    kind: "config.check",
    target: { target, override_keys: [] },
    state: "succeeded",
    phase: "done",
    progress: null, checks: null,
    cancellable: false,
    error: null,
    key: null,
    requested_by: { kind: "device", device: "d" },
    created_at: "",
    started_at: null,
    ended_at: "",
    revision: 1,
    result: { check: valid ? { valid: true } : { valid: false, error: { configuration: true, diagnostic: "voice.stt.plugin is not offered", origins: [] } }, files, files_changed: files === null },
  };
}

/** A Host as the Setup sees it: its bundles at their revisions, its default, its checks. Making a
 * bundle the default compares the revisions sent, as the Host does under its write lock. */
class Host {
  bundles = new Map<string, string>(); // name → revision
  defaultBundle: string | null = null;
  restartRequired: boolean | null = false; // null: setup.parts fails
  readonly reviewed: (Readonly<Record<string, string>> | undefined)[] = [];
  create: (name: string) => Promise<unknown> = async (name) => {
    if (this.bundles.has(name)) throw new HostError("conflict", "exists", { status: 409, code: "exists" });
    this.bundles.set(name, "r1");
    return { bundle: name, profiles: [], default_bundle: this.defaultBundle };
  };
  setDefault: (name: string, reviewed?: Readonly<Record<string, string>>) => Promise<unknown> = async (name, reviewed) => {
    if (reviewed !== undefined && Object.entries(reviewed).some(([key, given]) => this.bundles.get(key.replace(/^bundles\//, "")) !== given)) {
      throw new HostError("conflict", "Changed since it was checked", { status: 409, code: "configuration_changed" });
    }
    this.defaultBundle = name;
    return { default_bundle: name };
  };
  readonly asked: OperationAsk[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async () => check(true);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  operation: (id: string) => Promise<OperationView> = async () => {
    throw new HostError("unreachable", "no route");
  };
  configsFail = false;
  /** The Avatar as read before a start (null: the read fails). */
  avatarState: AvatarView["state"] | null = "stopped";
  /** Stopping or restarting: the connection refuses every call before sending it. */
  stopping = false;

  client(): HostClient {
    return {
      createBundle: (name: string) => this.create(name),
      setDefault: (name: string, options: { reviewed?: Readonly<Record<string, string>> } = {}) => {
        this.reviewed.push(options.reviewed);
        return this.setDefault(name, options.reviewed);
      },
      configs: async (): Promise<ConfigList> => {
        if (this.configsFail) throw new TypeError("network");
        return { bundles: [...this.bundles].map(([name, revision]) => ({ name, revision })), profiles: [], default_bundle: this.defaultBundle, settings_problem: null } as unknown as ConfigList;
      },
      avatar: async (): Promise<AvatarView> => {
        if (this.avatarState === null) throw new HostError("unreachable", "no route");
        return { state: this.avatarState, run: null, operation: null, restart_required: false, changed_files: [], status: null };
      },
      setupParts: async () => {
        if (this.restartRequired === null) throw new HostError("unreachable", "no route");
        return { environment: { runs: "envs/a", current: "envs/b", restart_required: this.restartRequired } };
      },
      startOperation: (ask: OperationAsk) => {
        this.asked.push(ask);
        return this.start(ask);
      },
      operationRequest: (key: string) => this.request(key),
      operations: async () => ({ operations: [], journal: READING }),
      operation: (id: string) => this.operation(id),
    } as unknown as HostClient;
  }
}

/** The Setups this device keeps, whose reads and writes can be made to fail (as a store that
 * cannot be read, or written, says so: a `StorageError`). */
class Flows implements ScopedFlows {
  failRead = false;
  failWrite = false;
  /** Only letting a Setup go fails (its record kept as it was). */
  failRemove = false;
  writes = 0;

  constructor(readonly kept: ScopedFlows) {}

  async get(bundle: string): Promise<SetupFlow | null> {
    if (this.failRead) throw new StorageError("read_failed", "A Setup kept on this device cannot be read");
    return this.kept.get(bundle);
  }

  async put(bundle: string, flow: SetupFlow | null): Promise<void> {
    if (this.failWrite || (this.failRemove && flow === null)) throw new StorageError("write_failed", "A Setup cannot be kept on this device");
    this.writes += 1;
    return this.kept.put(bundle, flow);
  }

  list(): Promise<readonly SetupFlow[]> {
    return this.kept.list();
  }
}

let locks = 0;

/** One device: what it keeps (held requests, Setups) shared by every page made on it. */
class Device {
  readonly records = new MemoryRecords();
  readonly secrets = new MemorySecrets();
  readonly lock = runtimeLock(`first-${(locks += 1)}`);
  readonly held = new HeldOperations({ records: this.records, secrets: this.secrets, lock: this.lock, sha256 });
  readonly flows = new Flows(new SetupDrafts({ secrets: this.secrets }).flows("entry-1", "remembered"));
  ids = 0;

  /** The Setup page of `bundle` (null: a new one), as shown now. */
  setupOf(host: Host, bundle: string | null = null): BundleSetup {
    const client = host.client();
    const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) =>
      signal.aborted ? Promise.reject(signal.reason) : host.stopping ? Promise.reject(new HostError("host_stopping", "stopping", { status: 503, code: "host_stopping" })) : work(client, signal);
    const operations = new HostOperations({ operate }, this.held.scope("entry-1", "remembered"), { sha256 });
    const restart = new RestartNeedReader(() => ({ operate: (work, options) => operate(work, options?.signal ?? new AbortController().signal) }));
    const newId = () => `flow-${(this.ids += 1)}`.padEnd(22, "x");
    return new BundleSetup({ port: { operate }, operations, flows: this.flows, restart, bundle, hostId: () => HOST, ended: () => undefined, newId });
  }

  /** A check held on this device under `purpose` (none: Repair's), already ended at the Host. */
  async holdCheck(key: string, purpose?: string): Promise<void> {
    const held: HeldOperation = { hostId: HOST, key, endpoint: "configs.check", bodySha256: "0".repeat(64), reading: READING, operationId: `op-${key}`, copies: 1, askedAt: 1, ...(purpose === undefined ? {} : { purpose }) };
    await this.held.scope("entry-1", "remembered").hold(held, "{}");
  }

  heldNow(): Promise<readonly HeldOperation[]> {
    return this.held.scope("entry-1", "remembered").list();
  }
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  if (!test()) throw new Error("not reached: " + test.toString());
}

const settle = () => new Promise((done) => setTimeout(done, 10));
const final = (setup: BundleSetup) => (setup.snapshot().asked as { final?: boolean }).final === true;
/** Its own check passed and kept with the Setup. */
const kept = (setup: BundleSetup) => (setup.snapshot().flow?.checked ?? null) !== null;

/** A Setup of `bundle`, open and its record read, on `device`. */
async function opened(device: Device, host: Host, bundle = "studio"): Promise<BundleSetup> {
  const setup = device.setupOf(host, bundle);
  setup.open();
  await until(() => setup.snapshot().record === "read" || setup.snapshot().record === "failed" || setup.snapshot().unsaved);
  return setup;
}

/** Its own check asked and passed, kept with the Setup and let go (MChecked shown). */
async function passed(setup: BundleSetup): Promise<void> {
  await setup.check();
  await until(() => kept(setup) && setup.snapshot().asked.step === "idle");
}

describe("where a check that needs attention is repaired", () => {
  // The form a real Host answers, as recorded.
  const FORM = (JSON.parse(readFileSync(join(__dirname, "../contract/fixtures/setup-form.json"), "utf8")) as { readonly body: SetupForm }).body;
  const failed = (more: Partial<CheckItem>): CheckItem => ({ id: "service:x", scope: "service", kind: "reachability", state: "failed", sequence: 1, depends: [], locations: [], part: null, remedy: "settings", reason: "unreachable", detail: null, shown: null, ...more });
  const parts = { kind: "step", stage: "parts" };

  it("6fa4c7b1 review: at the step of this Setup holding it, else at the field typing its setting (a service's address too, an entry of a mapping among them), never a service's file text; else the parts", () => {
    expect(repairAt(failed({ remedy: "credentials", locations: ["host.rtc.backend"] }), FORM)).toEqual({ kind: "step", stage: "credentials" });
    // A server of one's own a model reads, or a task's: the models step, where it is edited.
    expect(repairAt(failed({ locations: ["voice.stt.init_config.base_url"] }), FORM)).toEqual({ kind: "step", stage: "models" });
    expect(repairAt(failed({ locations: ["loop.init_config.model.extra.base_url"] }), FORM)).toEqual({ kind: "step", stage: "models" });
    // A setting no step holds that the editor types: its field there.
    expect(repairAt(failed({ scope: "part", kind: "validation", part: "voice.stt.plugin", locations: ["voice.stt.init_config.language"] }), FORM)).toEqual({ kind: "field", location: "voice.stt.init_config.language", server: false });
    // An MCP server's URL, where its module says it is written: the field its entry's schema
    // types, its credential masked beside it (never its file's text, nor the part's sources).
    const tools = FORM.values["tools"] as Record<string, Record<string, unknown>>;
    const docs = { url: "https://wrong.invalid/mcp", headers: { "X-Session": "[redacted]" }, transport: "streamable_http" };
    const served: SetupForm = { ...FORM, values: { ...FORM.values, tools: { ...tools, mcp: { ...tools["mcp"], servers: { docs } } } }, written: [...FORM.written, { path: ["tools", "mcp", "servers", "docs", "url"], line: 31, expression: false }] };
    expect(repairAt(failed({ locations: ["tools.mcp.servers.docs.url"] }), served)).toEqual({ kind: "field", location: "tools.mcp.servers.docs.url", server: true });
    // A server no field types (its entry not read as written), the form not read, or nothing here
    // repairing it (a provider's own, one whose reaching cannot be told): checked again only.
    const written: SetupForm = { ...FORM, written: served.written };
    expect(repairAt(failed({ locations: ["tools.mcp.servers.docs.url"] }), written)).toBeNull();
    expect(repairAt(failed({ locations: ["tools.mcp.servers.docs.url"] }), null)).toBeNull();
    expect(repairAt(failed({ remedy: null, reason: "unverifiable", locations: ["tools.mcp.servers.docs.url"] }), served)).toBeNull();
    // A setting refused that no field types: its file's text at the line writing it.
    expect(repairAt(failed({ scope: "part", kind: "validation", reason: "refused", part: "tools.mcp.plugin", locations: ["tools.mcp.servers.docs.url"] }), written)).toEqual({ kind: "file", file: "profiles/alpha/plugins/tools/tools/main", line: 31 });
    // The part itself at fault, or where its setting is cannot be told: the parts.
    expect(repairAt(failed({ scope: "part", kind: "validation", part: "tools.mcp.plugin", locations: ["tools.mcp.plugin"] }), written)).toEqual(parts);
    expect(repairAt(failed({ scope: "part", kind: "validation", part: "voice.stt.plugin", locations: ["voice.stt.init_config.language"] }), null)).toEqual(parts);
  });
});

describe("a configuration set up from the App", () => {
  it("is created only, its Setup kept; a name taken is said with one free; a creation whose answer was lost is read from the configurations", async () => {
    expect(freeName("studio", ["studio", "studio2"])).toBe("studio3");
    const device = new Device();
    const host = new Host();
    host.bundles.set("studio", "r1");
    const setup = device.setupOf(host);
    setup.open();
    await setup.create("studio", "studio");
    expect(setup.snapshot().creation).toEqual({ state: "taken", name: "studio", free: "studio2" });

    host.create = async (name) => {
      host.bundles.set(name, "r1");
      throw new TypeError("network"); // Made, its answer lost
    };
    await setup.create("studio2", "studio2");
    expect(setup.snapshot().creation).toEqual({ state: "unknown", name: "studio2" });
    await setup.recheck();
    expect(setup.snapshot()).toMatchObject({ creation: { state: "created", name: "studio2" }, record: "read", flow: { bundle: "studio2", origin: "new", stage: "parts", enabling: null } });
    expect(await device.flows.get("studio2")).toMatchObject({ stage: "parts", checked: null, stopped: null, startStopped: null });
    expect(host.defaultBundle).toBeNull(); // Created only: no default made
  });

  it("is never enabled by a check not its own: another bundle's, Repair's or an earlier Setup's, even passed", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    host.operation = async (id) => check(true, { id, target: id === "op-cmVwYWlyLXJlcXVlc3QtMD" ? "home" : "studio" });
    await device.holdCheck("cmVwYWlyLXJlcXVlc3QtMD", undefined); // Repair's, of home
    await device.holdCheck("b3RoZXItc2V0dXAtcmVxMD", "setup.another-setup-of-studio"); // An earlier Setup's
    const setup = await opened(device, host);
    await settle();
    expect(setup.snapshot()).toMatchObject({ asked: { step: "idle" }, check: null, enabling: { state: "none" } });
    expect(host.defaultBundle).toBe("home");
    expect(await device.heldNow()).toHaveLength(2); // Theirs, left held
  });

  it("leaves its own check to itself: Repair never takes it up", async () => {
    const device = new Device();
    const host = new Host();
    host.operation = async (id) => check(true, { id });
    await device.holdCheck("c2V0dXAtcmVxdWVzdC0wMD", "setup.flow-1xxxxxxxxxxxxxxxx");
    const client = host.client();
    const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => work(client, signal);
    const repair = new Repair({ port: { operate }, operations: new HostOperations({ operate }, device.held.scope("entry-1", "remembered"), { sha256 }), hostId: () => HOST });
    repair.open();
    await settle();
    expect(repair.snapshot().asked).toEqual({ step: "idle" });
    expect(await device.heldNow()).toHaveLength(1); // Still the Setup's
    repair.leave();
  });

  it("offers enabling a passed check as the person chooses (MChecked), as it finishes and as it is taken up again; keeping the default keeps it checked", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);
    await settle();
    expect(setup.snapshot()).toMatchObject({ flow: { stage: "check", checked: { files: { "bundles/studio": "r1" } } }, enabling: { state: "none" } });
    expect(host.reviewed).toEqual([]); // Never enabled on its own
    expect(await setup.keepDefault()).toBe(true);
    expect(host.defaultBundle).toBe("home");

    const again = await opened(device, host);
    await settle();
    expect(again.snapshot()).toMatchObject({ flow: { stage: "check", checked: { key: expect.any(String) } }, enabling: { state: "none" } });
    expect(host.reviewed).toEqual([]);
    await again.enable();
    expect(host.defaultBundle).toBe("studio");
  });

  it("review of 950460a5, C-R01: sends the files its check read when enabling, and a save between the check and enabling refuses it", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);

    host.bundles.set("studio", "r2"); // Saved by another client after the check passed
    await setup.enable();
    expect(host.reviewed).toEqual([{ "bundles/studio": "r1" }]);
    expect(setup.snapshot()).toMatchObject({ enabling: { state: "changed" }, flow: { checked: null, enabling: null } });
    expect(host.defaultBundle).toBe("home");

    host.start = async () => check(true, { files: { "bundles/studio": "r2" } });
    await passed(setup);
    await setup.enable();
    expect(host.reviewed).toEqual([{ "bundles/studio": "r1" }, { "bundles/studio": "r2" }]);
    expect(host.defaultBundle).toBe("studio");
    expect(host.asked).toHaveLength(2);
  });

  it("checks again with a new request after a check that failed, ended with its summary alone, or was refused", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.start = async () => check(false);
    const setup = await opened(device, host);
    await setup.check();
    await until(() => setup.snapshot().check !== null);
    expect(setup.snapshot()).toMatchObject({ check: { state: "refused" }, enabling: { state: "none" } });

    // Failed, shown: checked again, a new request (the one shown let go first).
    host.start = async () => {
      throw new HostError("conflict", "busy", { status: 409, code: "operation_in_progress" });
    };
    await setup.check();
    await until(() => setup.snapshot().asked.step === "refused");
    expect(host.asked).toHaveLength(2);

    // Refused, nothing ran: checked again, a new request.
    host.start = async () => check(true);
    await passed(setup);
    expect(host.asked).toHaveLength(3);
    expect(new Set(host.asked.map((one) => JSON.stringify(one.body)))).toEqual(new Set([JSON.stringify({ target: "studio", overrides: [], credentials: true, reach: true, keep: null })]));
  });

  it("stops tracking a check no reading can tell only as asked, keeps it unknown, and checks anew only as confirmed", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.start = async () => {
      throw new TypeError("network"); // Sent, no answer
    };
    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { epoch: "e2", sequence: 9, forgotten_through: 9 } }); // Another record: no reading can tell
    const setup = await opened(device, host);
    await setup.check();
    await until(() => setup.snapshot().asked.step === "unknown");
    await setup.checkAsked();
    await until(() => final(setup));

    await setup.stopCheck();
    expect(setup.snapshot()).toMatchObject({ asked: { step: "idle" }, flow: { stopped: { at: expect.any(Number) } } });
    await setup.check(); // Not a new check while one stays unknown
    expect(host.asked).toHaveLength(1);

    // The App restarted: still unknown, kept.
    const again = await opened(device, host);
    expect(again.snapshot().flow?.stopped).not.toBeNull();

    // A new check only once its settings are read again from the same Host (BRead → BNew).
    host.start = async () => check(true);
    await again.newCheck();
    expect(host.asked).toHaveLength(1);
    host.configsFail = true;
    await again.readAgain();
    expect(again.snapshot().reread).toBe("failed"); // BReadFail: no new check
    await again.newCheck();
    expect(host.asked).toHaveLength(1);
    host.configsFail = false;
    await again.readAgain();
    expect(again.snapshot().reread).toBe("read");
    again.notNow(); // BNew, Not now: back to the stopped result
    expect(again.snapshot().reread).toBe("none");
    await again.readAgain();
    await again.newCheck();
    await until(() => kept(again));
    expect(host.asked).toHaveLength(2);
    expect((await device.flows.get("studio"))?.stopped).toBeNull();
  });

  it("review of 950460a5, C-R02: a record that cannot be read is said so and read again, never replaced, its own check still its own", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.start = async () => {
      throw new TypeError("network"); // Its check sent, no answer
    };
    const first = await opened(device, host);
    const id = first.snapshot().flow!.id;
    await first.check();
    await until(() => first.snapshot().asked.step === "unknown");
    first.leave();

    // Shown again with the record unreadable: nothing begun over it, nothing taken up or asked.
    device.flows.failRead = true;
    const writes = device.flows.writes;
    host.request = async (key) => ({ key, found: "operation", operation: check(true), ended: null, journal: READING });
    const blocked = device.setupOf(host, "studio");
    blocked.open();
    await until(() => blocked.snapshot().record === "failed");
    await settle();
    expect(blocked.snapshot()).toMatchObject({ flow: null, asked: { step: "idle" } });
    expect(device.flows.writes).toBe(writes); // No new Setup written over it
    await blocked.check();
    expect(host.asked).toHaveLength(1);
    expect(await device.heldNow()).toHaveLength(1);

    // Readable again: the same Setup, its own check taken up and kept as passed.
    device.flows.failRead = false;
    blocked.open();
    await until(() => kept(blocked) && blocked.snapshot().asked.step === "idle");
    expect(blocked.snapshot().flow?.id).toBe(id);
    expect(host.asked).toHaveLength(1); // Read back, never asked again
  });

  it("review of 950460a5, C-R02: a save that fails stops what depends on it: no check under an ID not kept, a passed result held until kept", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    device.flows.failWrite = true;
    const setup = device.setupOf(host, "studio");
    setup.open();
    await until(() => setup.snapshot().unsaved);
    expect(setup.snapshot()).toMatchObject({ flow: null, record: "none" });
    await setup.check();
    expect(host.asked).toEqual([]); // Never asked under an ID not kept

    device.flows.failWrite = false;
    setup.open();
    await until(() => setup.snapshot().flow !== null && !setup.snapshot().unsaved);

    // The stage it checks at not kept: nothing asked.
    device.flows.failWrite = true;
    await setup.check();
    expect(host.asked).toEqual([]);

    // Its check passes; its result cannot be kept: the request stays held, nothing to enable.
    host.start = async () => {
      device.flows.failWrite = true; // Fails once the check is asked
      return check(true);
    };
    device.flows.failWrite = false;
    await setup.check();
    await until(() => setup.snapshot().check?.state === "passed" && setup.snapshot().unsaved);
    expect(setup.snapshot()).toMatchObject({ asked: { step: "ended" }, flow: { checked: null } });
    expect(await device.heldNow()).toHaveLength(1);
    await setup.enable();
    expect(host.reviewed).toEqual([]);

    // Tried again: the same request taken up, its result kept, then let go.
    device.flows.failWrite = false;
    host.operation = async () => check(true); // Its operation, read by its ID
    setup.open();
    await until(() => kept(setup) && setup.snapshot().asked.step === "idle");
    expect(await device.heldNow()).toHaveLength(0);
    expect(host.asked).toHaveLength(1);
  });

  it("review of 950460a5, C-R02: stopping keeps the unknown result first; failing in between, the request stays shown and no new check is asked", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.start = async () => {
      throw new TypeError("network");
    };
    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { epoch: "e2", sequence: 9, forgotten_through: 9 } });
    const setup = await opened(device, host);
    await setup.check();
    await setup.checkAsked();
    await until(() => final(setup));

    // The unknown result cannot be kept: nothing let go.
    device.flows.failWrite = true;
    await setup.stopCheck();
    expect(setup.snapshot()).toMatchObject({ asked: { step: "unknown", final: true }, flow: { stopped: null }, unsaved: true });
    expect(await device.heldNow()).toHaveLength(1);

    // Kept, but letting the request go fails: it stays as it is; no new check.
    device.flows.failWrite = false;
    device.records.faults.fail("set");
    await setup.stopCheck();
    expect((await device.flows.get("studio"))?.stopped).not.toBeNull();
    expect(await device.heldNow()).toHaveLength(1);
    await setup.readAgain(); // Its settings read again: still no new check while it is held
    expect(setup.snapshot().reread).toBe("read");
    await setup.newCheck();
    expect(host.asked).toHaveLength(1);
    expect((await device.flows.get("studio"))?.stopped).not.toBeNull(); // Its unknown result kept while it is held

    // Shown again: the request taken up and shown first; stopped again, then a new check.
    const again = await opened(device, host);
    await until(() => final(again));
    await again.newCheck();
    expect(host.asked).toHaveLength(1);
    expect((await device.flows.get("studio"))?.stopped).not.toBeNull();
    await again.stopCheck();
    expect(await device.heldNow()).toHaveLength(0);
    host.start = async () => check(true);
    await again.readAgain();
    await again.newCheck();
    await until(() => kept(again));
    expect(host.asked).toHaveLength(2);
  });

  it("review of 950460a5, C-R03: an enable whose answer was lost stays not known across pages and App restarts, the Host's default read first", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);

    // Sent, its answer lost, the Host's default not readable meanwhile.
    host.setDefault = async () => {
      host.configsFail = true;
      throw new TypeError("network");
    };
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "unavailable" });
    expect((await device.flows.get("studio"))?.enabling).toBe("unknown");

    // The App restarted: read first, nothing set; another default said so, still not confirmed.
    host.configsFail = false;
    const reopened = await opened(device, host);
    await until(() => reopened.snapshot().enabling.state === "unconfirmed");
    expect(reopened.snapshot().enabling).toEqual({ state: "unconfirmed", current: "home" });
    expect(reopened.snapshot().flow?.enabling).toBe("unknown");
    expect(host.reviewed).toHaveLength(1); // Never sent again on its own

    // The Host's default turns out this bundle: enabled, on to the restart.
    host.defaultBundle = "studio";
    const third = await opened(device, host);
    await until(() => third.snapshot().flow?.stage !== "check");
    expect(third.snapshot().enabling).toEqual({ state: "none" }); // Enabled and kept: moved on
    expect((await device.flows.get("studio"))?.enabling).toBeNull();
  });

  it("review of 950460a5, C-R03: an enable written down before it was sent and never answered (the App closed) is read as not known", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);

    // Its asking cannot be kept: nothing sent.
    device.flows.failWrite = true;
    await setup.enable();
    expect(host.reviewed).toEqual([]);
    expect(setup.snapshot()).toMatchObject({ unsaved: true, enabling: { state: "none" } });
    device.flows.failWrite = false;

    const kept = (await device.flows.get("studio"))!;
    await device.flows.put("studio", { ...kept, enabling: "asked" }); // As the App left it

    const reopened = await opened(device, host);
    await until(() => reopened.snapshot().enabling.state === "unconfirmed");
    expect(reopened.snapshot().enabling).toEqual({ state: "unconfirmed", current: "home" });
    expect(host.reviewed).toEqual([]); // Read, never set again on its own
    expect(await reopened.keepDefault()).toBe(false); // Not let go while not confirmed
    expect((await device.flows.get("studio"))?.enabling).toBe("asked");
    await reopened.readDefault();
    expect(reopened.snapshot().enabling).toEqual({ state: "unconfirmed", current: "home" });
    expect(host.reviewed).toEqual([]);
  });

  it("review of 1bae6f9d: an enable never confirmed (written down, the App closed before it was sent) can stop being tracked, its result kept unknown, then read, kept or enabled anew as confirmed", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const first = await opened(device, host);
    await passed(first);
    const checked = (await device.flows.get("studio"))!;
    await device.flows.put("studio", { ...checked, enabling: "asked" }); // As the App left it

    const setup = await opened(device, host);
    await until(() => setup.snapshot().enabling.state === "unconfirmed");
    expect(setup.canFinish()).toBe(false); // Tracked: neither stopped this way nor kept
    expect(await setup.keepDefault()).toBe(false);

    // The stop cannot be kept: tracked still, said so (AStopFail), nothing sent; saved again.
    device.flows.failWrite = true;
    await setup.stopEnable();
    expect(setup.snapshot()).toMatchObject({ unsaved: true, enabling: { state: "stopUnsaved" } });
    expect((await device.flows.get("studio"))?.enabling).toBe("asked");
    device.flows.failWrite = false;

    // Stopped: its result kept unknown, nothing canceled or sent; the Host read first (AStopped).
    await setup.stopEnable();
    expect(setup.snapshot().enabling).toEqual({ state: "stopped", current: undefined, reading: false, failed: false });
    expect((await device.flows.get("studio"))?.enabling).toBe("stopped");
    expect(host.reviewed).toEqual([]);
    expect(host.defaultBundle).toBe("home");
    expect(await setup.keepDefault()).toBe(true); // The default kept, the Setup with it
    expect(setup.canFinish()).toBe(true);

    // Left and shown again: still stopped, the Host read only as asked; a read that fails said.
    const again = await opened(device, host);
    expect(again.snapshot().enabling).toEqual({ state: "stopped", current: undefined, reading: false, failed: false });
    host.configsFail = true;
    await again.readDefault();
    expect(again.snapshot().enabling).toEqual({ state: "stopped", current: undefined, reading: false, failed: true });
    host.configsFail = false;
    await again.readDefault();
    expect(again.snapshot().enabling).toEqual({ state: "stopped", current: "home", reading: false, failed: false });
    expect((await device.flows.get("studio"))?.enabling).toBe("stopped");

    // This bundle read as the default after all: said (AActive), nothing set; on as chosen.
    host.defaultBundle = "studio";
    await again.readDefault();
    expect(again.snapshot().enabling).toEqual({ state: "stopped", current: "studio", reading: false, failed: false });
    expect(again.snapshot().flow?.stage).toBe("check");
    host.defaultBundle = "home";
    await again.readDefault();

    // Enabled anew, as confirmed: a new request, compared against the check's files.
    await again.enable();
    expect(host.reviewed).toEqual([checked.checked!.files]);
    expect(host.defaultBundle).toBe("studio");
    await until(() => again.snapshot().flow?.stage !== "check");
    expect((await device.flows.get("studio"))?.enabling).toBeNull();
  });

  it("review of 1bae6f9d: after an enable no longer tracked, a new one known not to have run keeps the earlier result unknown; another default read is no failure of it", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);
    const checked = (await device.flows.get("studio"))!;
    await device.flows.put("studio", { ...checked, enabling: "stopped" });
    const stopped = await opened(device, host);

    // Refused as the Host stopped: nothing ran; reviewed back to the enable no longer tracked.
    host.setDefault = async () => {
      throw new HostError("host_stopping", "stopping", { status: 503, code: "host_stopping" });
    };
    await stopped.enable();
    expect(stopped.snapshot().enabling).toEqual({ state: "stopping" });
    expect((await device.flows.get("studio"))?.enabling).toBe("stopped");
    stopped.reviewEnable();
    expect(stopped.snapshot().enabling).toMatchObject({ state: "stopped" });
    expect(host.reviewed).toHaveLength(1); // Never sent again on its own

    // A file saved since: refused, checked again, the earlier result still unknown.
    host.setDefault = async () => {
      throw new HostError("conflict", "Changed since it was checked", { status: 409, code: "configuration_changed" });
    };
    await stopped.enable();
    expect(stopped.snapshot().enabling).toEqual({ state: "changed" });
    expect(await device.flows.get("studio")).toMatchObject({ enabling: "stopped", checked: null });
    // Its new check keeps it so too.
    await stopped.check();
    await until(() => kept(stopped) && stopped.snapshot().asked.step === "idle");
    expect((await device.flows.get("studio"))?.enabling).toBe("stopped");
    expect(host.defaultBundle).toBe("home");
  });

  it("review of 1bae6f9d: enabled, its next step not kept on this device, stays enabled: kept again, or read from the Host again, never sent again", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    const setup = await opened(device, host);
    await passed(setup);
    const set = host.setDefault;
    host.setDefault = async (name, reviewed) => {
      const done = await set(name, reviewed);
      device.flows.failWrite = true; // Made the default; the step after it cannot be kept
      return done;
    };
    await setup.enable();
    expect(setup.snapshot()).toMatchObject({ unsaved: true, enabling: { state: "enabled", kept: false } });
    device.flows.failWrite = true;
    await setup.saveEnabled();
    expect(setup.snapshot().enabling).toEqual({ state: "enabled", kept: false });
    device.flows.failWrite = false;
    expect((await device.flows.get("studio"))?.enabling).toBe("asked");

    // The App restarted meanwhile: the Host read, this bundle the default, kept as enabled.
    const reopened = await opened(device, host);
    await until(() => reopened.snapshot().flow?.stage !== "check");
    expect((await device.flows.get("studio"))).toMatchObject({ stage: "start", enabling: null });
    expect(host.reviewed).toHaveLength(1);

    // On the first page, kept again as asked.
    await setup.saveEnabled();
    expect(host.reviewed).toHaveLength(1);
  });

  it("review of 1bae6f9d: enabled, its next step not kept, is read again only: the default another since is said and kept as it is, never set back or enabled again", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);
    const set = host.setDefault;
    host.setDefault = async (name, reviewed) => {
      const done = await set(name, reviewed);
      device.flows.failWrite = true;
      return done;
    };
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "enabled", kept: false });
    device.flows.failWrite = false;

    // Not read: said, read again as asked.
    host.configsFail = true;
    await setup.recover();
    expect(setup.snapshot().enabling).toEqual({ state: "recoverFailed" });
    host.configsFail = false;

    // Another client chose another default meanwhile: said, never set back.
    host.defaultBundle = "home";
    await setup.recover();
    expect(setup.snapshot().enabling).toEqual({ state: "moved", current: "home" });
    expect(host.reviewed).toHaveLength(1);
    // Kept as it is: the Setup kept at its passed check, to enable later as chosen.
    device.flows.failWrite = true;
    expect(await setup.keepMoved()).toBe(false);
    device.flows.failWrite = false;
    expect(await setup.keepMoved()).toBe(true);
    expect(await device.flows.get("studio")).toMatchObject({ stage: "check", enabling: null });
    expect(kept(setup)).toBe(true);
    expect(host.defaultBundle).toBe("home");

    // Read again with this bundle the default: kept as enabled, on to the restart.
    const second = await opened(device, host);
    await passed(second);
    host.setDefault = async (name, reviewed) => {
      const done = await set(name, reviewed);
      device.flows.failWrite = true;
      return done;
    };
    await second.enable();
    device.flows.failWrite = false;
    await second.recover();
    await until(() => second.snapshot().flow?.stage !== "check");
    expect(host.reviewed).toHaveLength(2);
  });

  it("review of 1bae6f9d: a check, an enable or a creation refused as the Host stops is let go only as it is reviewed, never sent again", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    const setup = await opened(device, host);
    host.stopping = true;
    await setup.check();
    await until(() => setup.snapshot().asked.step === "refused");
    expect(setup.snapshot().asked).toMatchObject({ step: "refused", code: "host_stopping" });
    expect(setup.canFinish()).toBe(false);
    host.stopping = false;
    await setup.reviewCheck();
    expect(setup.snapshot().asked.step).toBe("idle");
    expect(host.asked).toHaveLength(0); // Refused before it was sent, never sent since

    await passed(setup);
    host.stopping = true;
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "stopping" });
    expect((await device.flows.get("studio"))?.enabling).toBeNull();
    setup.reviewEnable();
    expect(setup.snapshot().enabling).toEqual({ state: "none" });
    expect(host.reviewed).toHaveLength(0);

    const created = device.setupOf(host);
    created.open();
    await created.create("lab", "lab");
    expect(created.snapshot().creation).toMatchObject({ state: "refused", code: "host_stopping" });
    created.reviewCreate();
    expect(created.snapshot().creation).toEqual({ state: "none" });
    expect(host.bundles.has("lab")).toBe(false);
  });

  it("review of 1bae6f9d: stopping this setup only ends it on this device, and only with nothing of its own held or tracked", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);
    const checked = (await device.flows.get("studio"))!;
    await device.flows.put("studio", { ...checked, enabling: "unknown" });
    const tracked = await opened(device, host);
    await until(() => tracked.snapshot().enabling.state === "unconfirmed");
    expect(await tracked.finish()).toBe(false);
    expect(await device.flows.get("studio")).not.toBeNull();
    await tracked.stopEnable();
    expect(tracked.snapshot().enabling.state).toBe("stopped");
    expect(await tracked.finish()).toBe(true);
    expect(await device.flows.get("studio")).toBeNull();
    expect(host.bundles.has("studio")).toBe(true); // Its configuration stays, the default too
    expect(host.defaultBundle).toBe("home");
  });

  it("review of 33f674ef: enabled, its next step kept, goes on to the Host's restart or the start: as it is enabled, once saved again, and once read as the default after tracking stopped", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);
    await setup.enable();
    // Enabled and kept: the saving state left, on to the step itself (no restart needed: start).
    await until(() => setup.snapshot().restart.state === "read");
    expect(setup.snapshot().enabling).toEqual({ state: "none" });
    await until(() => setup.snapshot().flow?.stage === "start");
    expect(host.defaultBundle).toBe("studio");

    // Its next step not kept: enabled still; kept again, then on as well, never enabled again.
    const second = new Device();
    host.defaultBundle = "home";
    const retried = await opened(second, host);
    await passed(retried);
    host.setDefault = async (name) => {
      host.defaultBundle = name;
      second.flows.failWrite = true; // The Host made it the default; this device cannot keep it
      return { default_bundle: name };
    };
    await retried.enable();
    expect(retried.snapshot().enabling).toEqual({ state: "enabled", kept: false });
    second.flows.failWrite = false;
    await retried.saveEnabled();
    expect(retried.snapshot().enabling).toEqual({ state: "none" });
    await until(() => retried.snapshot().flow?.stage === "start");
    expect(host.reviewed).toHaveLength(2); // One enable each: none sent again

    // Tracking stopped, this bundle read as the default (AActive): on as chosen, nothing sent.
    const third = new Device();
    host.defaultBundle = "studio";
    const flowOf: SetupFlow = { id: "flow-stopped".padEnd(22, "x"), bundle: "studio", origin: "existing", stage: "check", checked: { key: "k", files: { "bundles/studio": "r1" }, reached: null, results: null }, stopped: null, enabling: "stopped", startStopped: null, started: null, lastCheck: null, at: 1 };
    await third.flows.put("studio", flowOf);
    const resumed = await opened(third, host);
    await resumed.readDefault();
    expect(resumed.snapshot().enabling).toEqual({ state: "stopped", current: "studio", reading: false, failed: false });
    await resumed.continueEnabled();
    expect(resumed.snapshot().enabling).toEqual({ state: "none" });
    await until(() => resumed.snapshot().flow?.stage === "start");
    expect((await third.flows.get("studio"))?.enabling).toBeNull();
    expect(host.reviewed).toHaveLength(2);
  });

  it("review of 33f674ef: tracking stopped, then a new enable refused as a file changed since, is checked again after reopening, its unknown result kept, then enabled anew only as confirmed", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r2"]]); // studio saved since its check (r1)
    host.defaultBundle = "home";
    await device.flows.put("studio", { id: "flow-stopped".padEnd(22, "x"), bundle: "studio", origin: "existing", stage: "check", checked: { key: "k", files: { "bundles/studio": "r1" }, reached: null, results: null }, stopped: null, enabling: "stopped", startStopped: null, started: null, lastCheck: null, at: 1 });
    const first = await opened(device, host);
    await first.readDefault();
    await first.enable();
    expect(first.snapshot().enabling).toEqual({ state: "changed" });
    expect(await device.flows.get("studio")).toMatchObject({ checked: null, enabling: "stopped" });

    // Reopened: still stopped, its check let go; read first, then a new check is what is offered.
    const setup = await opened(device, host);
    expect(setup.snapshot().enabling).toEqual({ state: "stopped", current: undefined, reading: false, failed: false });
    await setup.readDefault();
    expect(setup.snapshot().enabling).toMatchObject({ state: "stopped", current: "home" });
    expect(setup.snapshot().flow?.checked).toBeNull();
    host.start = async () => check(true, { files: { "bundles/studio": "r2" } });
    await passed(setup);
    // Passed: the earlier result still unknown and shown so; the Host read, a new enable confirmed.
    expect(setup.snapshot().enabling).toEqual({ state: "stopped", current: undefined, reading: false, failed: false });
    expect(await device.flows.get("studio")).toMatchObject({ checked: { files: { "bundles/studio": "r2" } }, enabling: "stopped" });
    await setup.readDefault();
    await setup.enable();
    expect(host.defaultBundle).toBe("studio");
    expect(host.reviewed.at(-1)).toEqual({ "bundles/studio": "r2" });
    await until(() => setup.snapshot().flow?.stage === "start");
    expect(setup.snapshot().enabling).toEqual({ state: "none" });
  });

  it("review of 33f674ef: an enable refused, that refusal not kept on this device, is saved again only before checking, enabling or keeping the default is offered", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    const setup = await opened(device, host);
    await passed(setup);
    const refuse = (code: string, status: number) => async () => {
      device.flows.failWrite = true; // Refused, and this device cannot keep that
      throw new HostError("conflict", code, { status, code });
    };
    host.setDefault = refuse("forbidden_here", 403);
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "refusalUnsaved", refused: { state: "failed", code: "forbidden_here", before: "home" }, keep: { enabling: null } });
    expect((await device.flows.get("studio"))?.enabling).toBe("asked"); // As written before it was sent
    expect(await setup.keepDefault()).toBe(false); // Nothing it allows until it is kept
    await setup.enable(); // Not sent again either
    expect(host.reviewed).toHaveLength(1);

    // Saved again: only saved, then the refusal and what it allows; the retry a new request.
    await setup.saveRefusal();
    expect(setup.snapshot().enabling).toEqual({ state: "refusalUnsaved", refused: { state: "failed", code: "forbidden_here", before: "home" }, keep: { enabling: null } });
    device.flows.failWrite = false;
    await setup.saveRefusal();
    expect(setup.snapshot().enabling).toEqual({ state: "failed", code: "forbidden_here", before: "home" });
    expect((await device.flows.get("studio"))?.enabling).toBeNull();
    expect(host.reviewed).toHaveLength(1);
    expect(await setup.keepDefault()).toBe(true);

    // A file saved since, refused and not kept: saved again, its check let go, then checked again.
    host.setDefault = refuse("configuration_changed", 409);
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "refusalUnsaved", refused: { state: "changed" }, keep: { checked: null, enabling: null } });
    device.flows.failWrite = false;
    await setup.saveRefusal();
    expect(setup.snapshot().enabling).toEqual({ state: "changed" });
    expect(await device.flows.get("studio")).toMatchObject({ checked: null, enabling: null });
    expect(host.reviewed).toHaveLength(2);
  });

  it("goes on where it stood after the App restarts: its own check taken up, enabled as chosen, then the Host's restart before the start", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    host.start = async () => {
      throw new TypeError("network"); // Accepted, its answer lost as the App closed
    };
    const first = await opened(device, host);
    await first.advance("check");
    await first.check();
    await until(() => first.snapshot().asked.step === "unknown");
    first.leave();

    // Shown again in a new App: its own request read back by its ID, kept as passed.
    host.request = async (key) => ({ key, found: "operation", operation: check(true), ended: null, journal: READING });
    host.restartRequired = true;
    const second = await opened(device, host);
    await until(() => kept(second) && second.snapshot().asked.step === "idle");
    expect(host.asked).toHaveLength(1); // Read back, never asked again
    expect(host.defaultBundle).toBe("home"); // Enabled only as chosen
    await second.enable();
    await until(() => second.snapshot().flow?.stage === "restart" && second.snapshot().restart.state === "read");
    expect(second.snapshot().restart).toEqual({ state: "read", needed: true });

    // The Host restarted: shown again, read not to need one, on to the start.
    host.restartRequired = false;
    const third = await opened(device, host);
    await until(() => third.snapshot().flow?.stage === "start");
    expect(await third.finish()).toBe(true);
    expect(await device.flows.get("studio")).toBeNull();
  });

  it("moves on past the step its other page finished, only forward, once kept", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    const setup = await opened(device, host);
    expect(setup.snapshot().flow?.stage).toBe("parts");
    expect(await setup.advance("credentials")).toBe(true); // Its steps, each its page's
    setup.open("credentials"); // Its credentials gone through on their own page
    await until(() => setup.snapshot().flow?.stage === "check");
    setup.open(null); // Shown again: where it stands, never back
    await settle();
    expect(setup.snapshot().flow?.stage).toBe("check");

    // Outside a Setup: one begun past that step.
    host.bundles.set("lab", "r1");
    const lab = device.setupOf(host, "lab");
    lab.open("credentials");
    await until(() => lab.snapshot().flow?.stage === "check");
  });

  it("is held before the start while whether the Host must restart cannot be read", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.restartRequired = null;
    const setup = await opened(device, host);
    await passed(setup);
    await setup.enable();
    await until(() => setup.snapshot().restart.state === "failed");
    expect(setup.snapshot().flow?.stage).toBe("restart"); // Not on to the start

    host.restartRequired = false;
    await setup.readRestart();
    await until(() => setup.snapshot().flow?.stage === "start");
  });

  it("retries a default not changed alone, says when none was set, and reads one not known", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.setDefault = async () => {
      throw new HostError("forbidden", "no", { status: 403, code: "forbidden" });
    };
    const setup = await opened(device, host);
    await passed(setup);
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "failed", code: "forbidden", before: null });

    host.setDefault = async () => {
      host.defaultBundle = "studio";
      throw new TypeError("network"); // Changed, its answer lost
    };
    await setup.enable();
    await until(() => setup.snapshot().flow?.stage !== "check");
    expect(setup.snapshot().enabling).toEqual({ state: "none" }); // Read as enabled, kept: moved on
    expect(host.asked).toHaveLength(1); // Nothing checked again for it
  });

  it("is kept per Host and bundle: listed newest first, one unreadable left out of the list and said so alone", async () => {
    const secrets = new MemorySecrets();
    const flows = new SetupDrafts({ secrets }).flows("entry-1", "remembered");
    const flow: SetupFlow = { id: "flow-1xxxxxxxxxxxxxxxx", bundle: "studio", origin: "new", stage: "credentials", checked: null, stopped: null, enabling: null, startStopped: null, started: null, lastCheck: null, at: 1 };
    await flows.put("studio", flow);
    await flows.put("home/x", { ...flow, id: "flow-2xxxxxxxxxxxxxxxx", bundle: "home/x", at: 2 });
    expect((await flows.list()).map((one) => one.bundle)).toEqual(["home/x", "studio"]);

    const name = (await secrets.names()).find((one) => one.includes("home"))!;
    await secrets.set(name, "{not json", "remembered");
    expect((await flows.list()).map((one) => one.bundle)).toEqual(["studio"]);
    await expect(flows.get("home/x")).rejects.toMatchObject({ failure: "corrupt" });
  });

  describe("its check, as the Host reports it item by item", () => {
    const item = (id: string, state: CheckItem["state"], sequence: number): CheckItem => ({ id, scope: id === "configuration" ? "configuration" : "part", depends: [], part: null, shown: null, kind: "validation", state, reason: null, remedy: null, locations: [], detail: null, sequence });

    it("reads each check as the operation reports it while it runs, then as its result keeps them; nothing before", () => {
      expect(checkRun({ step: "idle" })).toEqual({ total: null, items: [], accepted: false, ended: false });
      expect(checkRun({ step: "sending", change: "check" })).toEqual({ total: null, items: [], accepted: false, ended: false });
      const running: OperationView = { ...check(true), state: "running", ended_at: null, checks: { total: null, sequence: 2, items: [item("configuration", "running", 2)] }, result: null };
      expect(checkRun({ step: "accepted", change: "check", operation: running, stale: false })).toEqual({ total: null, items: [item("configuration", "running", 2)], accepted: true, ended: false });
      const kept = [item("configuration", "passed", 3), item("part:loop.plugin", "failed", 5)];
      const ended: OperationView = { ...check(false), result: { check: { valid: false, error: {}, checks: kept } } };
      expect(checkRun({ step: "ended", change: "check", operation: ended, summary: null })).toEqual({ total: 2, items: kept, accepted: true, ended: true });
      // Its summary alone: nothing of its checks known, never taken for none passed.
      expect(checkRun({ step: "ended", change: "check", operation: null, summary: null })).toEqual({ total: null, items: [], accepted: true, ended: true });
    });

    it("asks the credentials it needs and the services its parts reach checked too; the next keeps the parts' checks the last passed over what is unchanged", async () => {
      const device = new Device();
      const host = new Host();
      host.bundles = new Map([["studio", "r1"]]);
      const stood = [item("configuration", "passed", 2), item("part:voice.stt.plugin", "passed", 4), { ...item("part:memory.plugin", "skipped", 5), reason: "unchanged" as const }, item("part:loop.plugin", "failed", 6)];
      host.start = async () => ({ ...check(false), result: { files: { "bundles/studio": "r1" }, environment: "envs/a", check: { valid: false, error: {}, checks: stood } } });
      const setup = await opened(device, host);
      await setup.check();
      await until(() => setup.snapshot().check !== null);
      expect(host.asked.filter((one) => one.endpoint === "configs.check")[0]).toEqual({ endpoint: "configs.check", body: { target: "studio", overrides: [], credentials: true, reach: true, keep: null } });
      // What it read kept on this device: the parts it passed, or kept, and over what.
      expect((await device.flows.get("studio"))?.lastCheck).toEqual({ files: { "bundles/studio": "r1" }, environment: "envs/a", checks: ["part:voice.stt.plugin", "part:memory.plugin"] });
      await setup.check();
      expect(host.asked.filter((one) => one.endpoint === "configs.check")[1]!.body).toMatchObject({ keep: { files: { "bundles/studio": "r1" }, environment: "envs/a", checks: ["part:voice.stt.plugin", "part:memory.plugin"] } });
    });

    it("review: a check that failed on a package missing is one that needs attention, as each check says, not one that said nothing", async () => {
      const device = new Device();
      const host = new Host();
      host.bundles = new Map([["studio", "r1"]]);
      const missing = item("part:memory.plugin", "failed", 4);
      host.start = async () => ({ ...check(false), result: { check: { valid: false, error: { type: "MissingCapabilities", configuration: false, origins: [], diagnostic: "memory.plugin misses packages" }, checks: [item("configuration", "passed", 2), { ...missing, reason: "not_installed", remedy: "install" }] } } });
      const setup = await opened(device, host);
      await setup.check();
      await until(() => setup.snapshot().check !== null);
      expect(setup.snapshot().check).toMatchObject({ state: "refused" });
      // An answer without its checks, or an operation that failed, still said as it is.
      host.start = async () => ({ ...check(false), result: { check: { valid: false, error: { configuration: false, diagnostic: "no" } } } });
      await setup.check();
      await until(() => setup.snapshot().check !== null);
      expect(setup.snapshot().check).toMatchObject({ state: "untold" });
    });

    it("review: a check that needs attention is let go as the person goes to the step that repairs it, then checked anew", async () => {
      const device = new Device();
      const host = new Host();
      host.bundles = new Map([["studio", "r1"]]);
      host.start = async () => check(false);
      const setup = await opened(device, host);
      await setup.check();
      await until(() => setup.snapshot().check?.state === "refused");
      expect(await setup.advance("credentials")).toBe(true);
      expect(setup.snapshot().asked.step).toBe("idle");
      expect(setup.snapshot().flow?.stage).toBe("credentials");
      expect(await device.heldNow()).toEqual([]);
      // Back at the check: a new request, said to run every item again.
      host.start = async () => check(true);
      await setup.check();
      expect(setup.snapshot().rechecking).toBe(true);
      expect(host.asked.filter((one) => one.endpoint === "configs.check")).toHaveLength(2);
    });

    it("a check asked after one ended says every item runs again", async () => {
      const device = new Device();
      const host = new Host();
      host.bundles = new Map([["studio", "r1"]]);
      host.start = async () => check(false);
      const setup = await opened(device, host);
      await setup.check();
      await until(() => setup.snapshot().check !== null);
      expect(setup.snapshot().rechecking).toBe(false);
      await setup.check();
      expect(setup.snapshot().rechecking).toBe(true);
    });
  });

  describe("the Avatar's start, from the Setup", () => {
    /** An Avatar start as the Host answers it. */
    const startOf = (state: OperationView["state"] = "succeeded"): OperationView => ({ ...check(true, { id: "start1" }), kind: "avatar.start", target: { target: "studio" }, state, error: state === "failed" ? { code: "configuration_changed", message: "Saved since it was checked" } : null, result: null });

    /** A Setup at its start: checked, enabled, the Host read not to need a restart, the Avatar read. */
    async function atStart(device: Device, host: Host): Promise<BundleSetup> {
      host.bundles = new Map([["studio", "r1"]]);
      const setup = await opened(device, host);
      await passed(setup);
      await setup.enable();
      await until(() => setup.snapshot().flow?.stage === "start" && setup.snapshot().avatar.state === "read");
      return setup;
    }

    it("review: is offered over an Avatar that ended failed, as over one stopped", async () => {
      const device = new Device();
      const host = new Host();
      host.avatarState = "failed";
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      await setup.start();
      await until(() => setup.snapshot().started !== null);
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);
    });

    it("33403078 review: succeeded, its success not kept on this device, keeps its request, the only evidence, and never offers a start again; finished again as asked", async () => {
      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      device.flows.failWrite = true;
      await setup.start();
      await until(() => setup.snapshot().started === "now" && setup.snapshot().unsaved);
      expect(await device.heldNow()).toHaveLength(1); // Its success held by its request still
      await setup.start();
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);

      // Finished again: its success kept first, then its request and the Setup let go; nothing asked.
      device.flows.failWrite = false;
      await setup.finishStarted();
      expect(await device.flows.get("studio")).toBeNull();
      expect(await device.heldNow()).toEqual([]);
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);
    });

    it("33403078 review: succeeded and kept, its record not let go, stays finished after the Avatar stops and the App restarts: only its record let go, no start offered", async () => {
      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      // The success kept, the request let go; the record's removal fails.
      device.flows.failRemove = true;
      await setup.start();
      await until(() => setup.snapshot().started === "now" && setup.snapshot().unsaved);
      expect((await device.flows.get("studio"))?.started).not.toBeNull();
      expect(await device.heldNow()).toEqual([]);
      // Its record not let go, the Avatar read stopped since: still never a start again.
      host.avatarState = "stopped";
      await setup.readBeforeStart();
      await setup.start();
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);

      // The Avatar stopped since, the App restarted: finished, never a start; its record let go.
      host.avatarState = "stopped";
      device.flows.failRemove = false;
      const again = device.setupOf(host, "studio");
      again.open();
      await until(() => again.snapshot().started === "earlier" && again.snapshot().flow === null);
      await again.start();
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);
    });

    it("33403078 re-review: succeeded, its request not let go on this device, is finished again on the same page as asked: read back, then let go", async () => {
      // How many writes a start takes on this device, its letting go the last.
      const counting = new Device();
      const counted = await atStart(counting, new Host());
      const before = counting.records.writes;
      await counted.start();
      await until(() => counted.snapshot().flow === null);
      const writes = counting.records.writes - before;

      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      device.records.faults.fail("set", 1, { skip: writes - 1 });
      await setup.start();
      await until(() => setup.snapshot().started !== null && setup.snapshot().asked.step === "storage");
      expect(await device.flows.get("studio")).not.toBeNull();
      expect(await device.heldNow()).toHaveLength(1);

      host.operation = async () => startOf();
      await setup.finishStarted();
      await until(() => setup.snapshot().flow === null);
      expect(await device.heldNow()).toEqual([]);
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);
    });

    it("review of ad7a96fc: succeeded and kept, letting its request go not written, shown again (as after a restart) with no Host to read it from: only this device's record is written again, never the Host read or a start again", async () => {
      const counting = new Device();
      const counted = await atStart(counting, new Host());
      const before = counting.records.writes;
      await counted.start();
      await until(() => counted.snapshot().flow === null);
      const writes = counting.records.writes - before;

      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      device.records.faults.fail("set", 1, { skip: writes - 1 }); // Its request let go: the last write
      await setup.start();
      await until(() => setup.snapshot().started !== null && setup.snapshot().asked.step === "storage");
      setup.leave();

      // Shown again on a new page, the Host not reached, and letting it go failing once more: its
      // success as this device wrote it down, nothing read from the Host.
      let read = 0;
      host.operation = async () => {
        read += 1;
        throw new HostError("unreachable", "no route");
      };
      device.records.faults.fail("set");
      const again = device.setupOf(host, "studio");
      again.open();
      await until(() => again.snapshot().started === "earlier" && again.snapshot().asked.step === "storage");
      expect(again.snapshot().asked).toMatchObject({ step: "storage", change: "start", ended: "succeeded", finishing: { step: "ended", summary: { state: "succeeded" } } });
      expect(await device.heldNow()).toHaveLength(1);
      await again.finishStarted();
      await until(() => again.snapshot().flow === null && again.snapshot().asked.step === "idle");
      expect(await device.heldNow()).toEqual([]);
      expect(await device.flows.get("studio")).toBeNull();
      expect(read).toBe(0);
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);
    });

    it("review: succeeded, its request not let go on this device, keeps the Setup until it is; shown again, it is let go and the Setup finished", async () => {
      // How many writes a start takes on this device, its letting go the last.
      const counting = new Device();
      const counted = await atStart(counting, new Host());
      const before = counting.records.writes;
      await counted.start();
      await until(() => counted.snapshot().flow === null);
      const writes = counting.records.writes - before;

      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      device.records.faults.fail("set", 1, { skip: writes - 1 });
      await setup.start();
      await until(() => setup.snapshot().started !== null && setup.snapshot().asked.step === "storage");
      expect(await device.flows.get("studio")).not.toBeNull();
      expect(await device.heldNow()).toHaveLength(1);

      // Shown again: its start read back by its operation, as the Host keeps it.
      host.operation = async () => startOf();
      const again = device.setupOf(host, "studio");
      again.open();
      await until(() => again.snapshot().started !== null && again.snapshot().flow === null);
      expect(await device.heldNow()).toEqual([]);
    });

    it("is asked once as confirmed, bound to each file its check read; succeeded, the Setup is finished and the Avatar shown as it runs", async () => {
      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      await setup.start();
      await until(() => setup.snapshot().started !== null && setup.snapshot().flow === null);
      const asked = host.asked.filter((one) => one.endpoint === "avatar.start");
      expect(asked).toEqual([{ endpoint: "avatar.start", body: { target: "studio", overrides: [], reviewed: { "bundles/studio": "r1" } } }]);
      expect(await device.flows.get("studio")).toBeNull();
      expect(await device.heldNow()).toEqual([]);
    });

    it("is never asked over a Host that must restart, an Avatar running, or the Avatar not read", async () => {
      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.restartRequired = true;
      await setup.readBeforeStart();
      await setup.start();
      host.restartRequired = false;
      host.avatarState = "running";
      await setup.readBeforeStart();
      await setup.start();
      host.avatarState = null;
      await setup.readBeforeStart();
      expect(setup.snapshot().avatar.state).toBe("failed");
      await setup.start();
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toEqual([]);
    });

    it("whose answer was lost is read back, never sent again; no reading can tell: tracking stopped only as confirmed, its unknown result kept first, then the Host read before a new start", async () => {
      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async () => {
        throw new TypeError("network"); // Sent, no answer
      };
      host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { epoch: "e2", sequence: 9, forgotten_through: 9 } });
      await setup.start();
      await until(() => setup.snapshot().asked.step === "unknown");
      await setup.checkAsked();
      await until(() => final(setup));
      await setup.start(); // Held: nothing new asked over it
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);

      // Its stop not kept: tracked still, said so; nothing let go.
      device.flows.failWrite = true;
      await setup.stopStart();
      expect(setup.snapshot().unsaved).toBe(true);
      expect(await device.heldNow()).toHaveLength(1);
      expect(setup.snapshot().asked.step).toBe("unknown");

      // Kept: the unknown result first, then the request let go; the Host read only as asked.
      device.flows.failWrite = false;
      await setup.stopStart();
      expect((await device.flows.get("studio"))?.startStopped).not.toBeNull();
      expect(await device.heldNow()).toEqual([]);
      expect(setup.snapshot().avatar.state).toBe("none");
      await setup.readBeforeStart();
      expect(setup.snapshot().avatar.state).toBe("read");

      // Shown again: the unknown result still kept and said; a new start only as confirmed.
      const again = await opened(device, host);
      expect(again.snapshot().flow?.startStopped).not.toBeNull();
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf() : check(true));
      await until(() => again.snapshot().avatar.state === "read");
      await again.start();
      // Asked anew over the Host read not running it: the earlier start no longer said unknown.
      expect(again.snapshot().flow?.startStopped ?? null).toBeNull();
      await until(() => again.snapshot().started !== null);
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(2);
    });

    it("review: failed as a file was saved after its check goes back to the check, checked anew as asked, never started over it", async () => {
      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? startOf("failed") : check(true));
      await setup.start();
      await until(() => setup.snapshot().asked.step === "ended");
      await setup.startShown();
      await until(() => setup.snapshot().asked.step === "idle" && host.asked.filter((one) => one.endpoint === "configs.check").length === 2);
      expect((await device.flows.get("studio"))?.stage).toBe("check");
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);
    });

    it("refused or failed: shown, let go, and the Host read again before another; never sent again on its own", async () => {
      const device = new Device();
      const host = new Host();
      const setup = await atStart(device, host);
      host.start = async (ask) => (ask.endpoint === "avatar.start" ? { ...startOf("failed"), error: { code: "avatar_failed", message: "The runtime did not become ready" } } : check(true));
      await setup.start();
      await until(() => setup.snapshot().asked.step === "ended");
      expect(setup.snapshot().started !== null).toBe(false);
      expect(await device.flows.get("studio")).not.toBeNull();
      await setup.startShown();
      expect(setup.snapshot().asked.step).toBe("idle");
      expect(setup.snapshot().avatar.state).toBe("read");
      expect(host.asked.filter((one) => one.endpoint === "avatar.start")).toHaveLength(1);
    });
  });
});
