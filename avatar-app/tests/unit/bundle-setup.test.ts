/**
 * A configuration set up from the App (Batch 3 Setup unit D): created installing and starting
 * nothing, a name taken said with a free one, a lost answer read from the configurations; checked
 * as saved (an operation, asked once) and made the default only once the check passed, a default
 * not changed retried alone, one not known read from the Host's default.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type ConfigList, type Journal, type OperationRequestAnswer, type OperationView } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { BundleSetup, freeName } from "../../src/services/hosts/host/setup/first/bundle-setup";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

function check(valid: boolean): OperationView {
  return { id: "op1", kind: "config.check", target: { target: "studio" }, state: "succeeded", phase: "done", progress: null, cancellable: false, error: null, key: null, requested_by: { kind: "device", device: "d" }, created_at: "", started_at: null, ended_at: "", revision: 1, result: { check: valid ? { valid: true } : { valid: false, error: { configuration: true, diagnostic: "voice.stt.plugin is not offered", origins: [] } } } };
}

class Host {
  bundles: string[] = [];
  defaultBundle: string | null = null;
  create: (name: string) => Promise<unknown> = async (name) => {
    if (this.bundles.includes(name)) throw new HostError("conflict", "exists", { status: 409, code: "exists" });
    this.bundles.push(name);
    return { bundle: name, profiles: [], default_bundle: this.defaultBundle ?? name };
  };
  setDefault: (name: string) => Promise<unknown> = async (name) => {
    this.defaultBundle = name;
    return { default_bundle: name };
  };
  readonly asked: OperationAsk[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async () => check(true);
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });

  client(): HostClient {
    return {
      createBundle: (name: string) => this.create(name),
      setDefault: (name: string) => this.setDefault(name),
      configs: async (): Promise<ConfigList> => ({ bundles: this.bundles.map((name) => ({ name, revision: "r" })), profiles: [], default_bundle: this.defaultBundle }) as unknown as ConfigList,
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
function setupOf(host: Host, bundle: string | null = null): BundleSetup {
  locks += 1;
  const store = new HeldOperations({ records: new MemoryRecords(), secrets: new MemorySecrets(), lock: runtimeLock(`first-${locks}`), sha256 });
  const client = host.client();
  const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => (signal.aborted ? Promise.reject(signal.reason) : work(client, signal));
  const operations = new HostOperations({ operate }, store.scope("entry-1", "remembered"), { sha256 });
  return new BundleSetup({ port: { operate }, operations, bundle, hostId: () => HOST, ended: () => undefined });
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  expect(test()).toBe(true);
}

describe("a configuration set up from the App", () => {
  it("is created, or its name said taken with one free; a creation whose answer was lost is read from the configurations", async () => {
    expect(freeName("studio", ["studio", "studio2"])).toBe("studio3");
    const host = new Host();
    host.bundles = ["studio"];
    const setup = setupOf(host);
    setup.open();
    await setup.create("studio", "studio");
    expect(setup.snapshot().creation).toEqual({ state: "taken", name: "studio", free: "studio2" });

    host.create = async (name) => {
      host.bundles.push(name);
      throw new TypeError("network"); // Made, its answer lost
    };
    await setup.create("studio2", "studio2");
    expect(setup.snapshot().creation).toEqual({ state: "unknown", name: "studio2" });
    await setup.recheck();
    expect(setup.snapshot().creation).toEqual({ state: "created", name: "studio2" });
  });

  it("is checked as saved and made the default only once the check passed; a default not changed is retried alone", async () => {
    const host = new Host();
    host.bundles = ["home", "studio"];
    host.defaultBundle = "home";
    host.start = async () => check(false);
    const setup = setupOf(host, "studio");
    setup.open();
    await setup.check();
    await until(() => setup.snapshot().check !== null);
    expect(setup.snapshot()).toMatchObject({ check: { state: "refused" }, enabling: { state: "none" } });
    expect(host.defaultBundle).toBe("home");
    await setup.done();

    host.start = async () => check(true);
    host.setDefault = async () => {
      throw new HostError("forbidden", "no", { status: 403, code: "forbidden" });
    };
    await setup.check();
    await until(() => setup.snapshot().enabling.state === "failed");
    expect(host.asked.map((one) => one.endpoint)).toEqual(["configs.check", "configs.check"]);

    host.setDefault = async () => {
      host.defaultBundle = "studio";
      throw new TypeError("network"); // Changed, its answer lost
    };
    await setup.enable();
    expect(setup.snapshot().enabling).toEqual({ state: "enabled" });
    expect(host.asked).toHaveLength(2); // Nothing checked again for it
  });
});
