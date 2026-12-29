/**
 * A configuration set up from the App (Batch 3 Setup unit D): created installing, enabling and
 * starting nothing; where it stands kept on this device and taken up again by a page shown again
 * or the App restarted; enabled only by a check of its own that passed over the files as saved
 * now (another bundle's, Repair's or an earlier Setup's check never enables it); every end of its
 * check with a way on, a new check a new request; a default not changed retried alone, one not
 * known read from the Host's default; and the start held until the Host is read not to need a
 * restart.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type ConfigList, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { RestartNeedReader } from "../../src/services/hosts/host/host-restart";
import { HeldOperations, type HeldOperation } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts, type ScopedFlows } from "../../src/services/hosts/host/setup/edit/drafts";
import { BundleSetup, changedSince, freeName } from "../../src/services/hosts/host/setup/first/bundle-setup";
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
    progress: null,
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

class Host {
  bundles = new Map<string, string>(); // name → revision
  defaultBundle: string | null = null;
  restartRequired: boolean | null = false; // null: setup.parts fails
  create: (name: string) => Promise<unknown> = async (name) => {
    if (this.bundles.has(name)) throw new HostError("conflict", "exists", { status: 409, code: "exists" });
    this.bundles.set(name, "r1");
    return { bundle: name, profiles: [], default_bundle: this.defaultBundle };
  };
  setDefault: (name: string) => Promise<unknown> = async (name) => {
    this.defaultBundle = name;
    return { default_bundle: name };
  };
  readonly asked: OperationAsk[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async () => check(true);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });
  operation: (id: string) => Promise<OperationView> = async () => {
    throw new HostError("unreachable", "no route");
  };

  client(): HostClient {
    return {
      createBundle: (name: string) => this.create(name),
      setDefault: (name: string) => this.setDefault(name),
      configs: async (): Promise<ConfigList> => ({ bundles: [...this.bundles].map(([name, revision]) => ({ name, revision })), profiles: [], default_bundle: this.defaultBundle, settings_problem: null }) as unknown as ConfigList,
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

let locks = 0;

/** One device: what it keeps (held requests, Setups) shared by every page made on it. */
class Device {
  readonly records = new MemoryRecords();
  readonly secrets = new MemorySecrets();
  readonly lock = runtimeLock(`first-${(locks += 1)}`);
  readonly held = new HeldOperations({ records: this.records, secrets: this.secrets, lock: this.lock, sha256 });
  readonly flows: ScopedFlows = new SetupDrafts({ secrets: this.secrets }).flows("entry-1", "remembered");
  ids = 0;

  /** The Setup page of `bundle` (null: a new one), as shown now. */
  setupOf(host: Host, bundle: string | null = null): BundleSetup {
    const client = host.client();
    const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => (signal.aborted ? Promise.reject(signal.reason) : work(client, signal));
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
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  expect(test()).toBe(true);
}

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
    expect(setup.snapshot()).toMatchObject({ creation: { state: "created", name: "studio2" }, flow: { bundle: "studio2", origin: "new", stage: "settings" } });
    expect(await device.flows.get("studio2")).toMatchObject({ stage: "settings", checked: null, stopped: null });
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
    const setup = device.setupOf(host, "studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
    await new Promise((done) => setTimeout(done, 10));
    expect(setup.snapshot()).toMatchObject({ asked: { step: "idle" }, check: null, enabling: { state: "none" } });
    expect(host.defaultBundle).toBe("home");
    expect(await device.held.scope("entry-1", "remembered").list()).toHaveLength(2); // Theirs, left held
  });

  it("is kept per Host and bundle: moved on only forward by another page of it, listed newest first, one unreadable said so alone", async () => {
    const secrets = new MemorySecrets();
    const flows = new SetupDrafts({ secrets }).flows("entry-1", "remembered");
    const flow = { id: "flow-1xxxxxxxxxxxxxxxx", bundle: "studio", origin: "new" as const, stage: "credentials" as const, checked: null, stopped: null, at: 1 };
    await flows.put("studio", flow);
    await flows.put("home/x", { ...flow, id: "flow-2xxxxxxxxxxxxxxxx", bundle: "home/x", at: 2 });
    await flows.advance("studio", "settings", 3); // Never back
    expect((await flows.get("studio"))?.stage).toBe("credentials");
    await flows.advance("studio", "check", 4);
    expect(await flows.get("studio")).toMatchObject({ stage: "check", at: 4 });
    await flows.advance("absent", "check", 5); // Outside a Setup: nothing begun
    expect(await flows.get("absent")).toBeNull();
    expect((await flows.list()).map((one) => one.bundle)).toEqual(["studio", "home/x"]);

    const name = (await secrets.names()).find((one) => one.includes("home"))!;
    await secrets.set(name, "{not json", "remembered");
    expect((await flows.list()).map((one) => one.bundle)).toEqual(["studio"]);
    await expect(flows.get("home/x")).rejects.toMatchObject({ failure: "corrupt" });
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
    await new Promise((done) => setTimeout(done, 20));
    expect(repair.snapshot().asked).toEqual({ step: "idle" });
    expect(await device.held.scope("entry-1", "remembered").list()).toHaveLength(1); // Still the Setup's
    repair.leave();
  });

  it("is enabled by its own check only over the files as that check read them; one saved since is checked again", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    expect(changedSince({ "bundles/studio": "r1" }, { bundles: [{ name: "studio", revision: "r2" }], profiles: [], default_bundle: null, settings_problem: null } as unknown as ConfigList)).toEqual(["bundles/studio"]);

    let saveMeanwhile = true;
    host.start = async () => {
      if (saveMeanwhile) host.bundles.set("studio", "r2"); // Saved again before enabling
      return check(true, { files: { "bundles/studio": "r1" } });
    };
    const setup = device.setupOf(host, "studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
    await setup.check();
    await until(() => setup.snapshot().enabling.state === "changed");
    expect(host.defaultBundle).toBe("home");
    expect((await device.flows.get("studio"))?.checked).toBeNull();

    saveMeanwhile = false;
    host.start = async () => check(true, { files: { "bundles/studio": "r2" } });
    await setup.check();
    await until(() => setup.snapshot().enabling.state === "enabled");
    expect(host.defaultBundle).toBe("studio");
    expect(host.asked.map((one) => one.endpoint)).toEqual(["configs.check", "configs.check"]);
  });

  it("checks again with a new request after a check that failed, ended with its summary alone, or was refused", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.start = async () => check(false);
    const setup = device.setupOf(host, "studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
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
    await setup.check();
    await until(() => setup.snapshot().enabling.state === "enabled");
    expect(host.asked).toHaveLength(3);
    expect(new Set(host.asked.map((one) => JSON.stringify(one.body)))).toEqual(new Set([JSON.stringify({ target: "studio", overrides: [] })]));
  });

  it("stops tracking a check no reading can tell only as asked, keeps it unknown, and checks anew only as confirmed", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.start = async () => {
      throw new TypeError("network"); // Sent, no answer
    };
    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { epoch: "e2", sequence: 9, forgotten_through: 9 } }); // Another record: no reading can tell
    const setup = device.setupOf(host, "studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
    await setup.check();
    await until(() => setup.snapshot().asked.step === "unknown");
    await setup.checkAsked();
    await until(() => setup.snapshot().asked.step === "unknown" && (setup.snapshot().asked as { final: boolean }).final);

    await setup.stopCheck();
    expect(setup.snapshot()).toMatchObject({ asked: { step: "idle" }, flow: { stopped: { at: expect.any(Number) } } });
    await setup.check(); // Not a new check while one stays unknown
    expect(host.asked).toHaveLength(1);

    // The App restarted: still unknown, kept.
    const again = device.setupOf(host, "studio");
    again.open();
    await until(() => again.snapshot().flow !== null);
    expect(again.snapshot().flow?.stopped).not.toBeNull();

    host.start = async () => check(true);
    await again.newCheck();
    await until(() => again.snapshot().enabling.state === "enabled");
    expect(host.asked).toHaveLength(2);
    expect((await device.flows.get("studio"))?.stopped).toBeNull();
  });

  it("goes on where it stood after the App restarts: its own check taken up and enabled, then the Host's restart before the start", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["home", "r1"], ["studio", "r1"]]);
    host.defaultBundle = "home";
    host.start = async () => {
      throw new TypeError("network"); // Accepted, its answer lost as the App closed
    };
    const first = device.setupOf(host, "studio");
    first.open();
    await until(() => first.snapshot().flow !== null);
    await first.advance("check");
    await first.check();
    await until(() => first.snapshot().asked.step === "unknown");
    first.leave();

    // Shown again in a new App: its own request read back by its ID, ended passed, then enabled.
    host.request = async (key) => ({ key, found: "operation", operation: check(true), ended: null, journal: READING });
    host.restartRequired = true;
    const second = device.setupOf(host, "studio");
    second.open();
    await until(() => second.snapshot().flow?.stage === "restart" && second.snapshot().restart.state === "read");
    expect(host.defaultBundle).toBe("studio");
    expect(host.asked).toHaveLength(1); // Read back, never asked again
    expect(second.snapshot().restart).toEqual({ state: "read", needed: true });

    // The Host restarted: shown again, read not to need one, on to the start.
    host.restartRequired = false;
    const third = device.setupOf(host, "studio");
    third.open();
    await until(() => third.snapshot().flow?.stage === "start");
    await third.finish();
    expect(await device.flows.get("studio")).toBeNull();
  });

  it("is held before the start while whether the Host must restart cannot be read", async () => {
    const device = new Device();
    const host = new Host();
    host.bundles = new Map([["studio", "r1"]]);
    host.restartRequired = null;
    const setup = device.setupOf(host, "studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
    await setup.check();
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
    const setup = device.setupOf(host, "studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
    await setup.check();
    await until(() => setup.snapshot().enabling.state === "failed");
    expect(setup.snapshot().enabling).toEqual({ state: "failed", code: "forbidden", before: null });

    host.setDefault = async () => {
      host.defaultBundle = "studio";
      throw new TypeError("network"); // Changed, its answer lost
    };
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "enabled" });
    expect(host.asked).toHaveLength(1); // Nothing checked again for it
  });
});
