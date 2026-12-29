/**
 * A configuration set up from the App against a real Host (Batch 3 Setup unit D, after the
 * review of fb986d87): created only, never made the default even where none is set, while a
 * bundle created as `config init` makes one still becomes the default where none is; its Setup
 * kept on this device and taken up by a page made anew; a check this device asked for another
 * bundle (Repair's) never taken up or enabling it; enabled only by its own check that passed, and
 * checked again only as a new request.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceCredential } from "../../src/protocol";
import { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { RestartNeedReader } from "../../src/services/hosts/host/host-restart";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations, type OperationsPort } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { BundleSetup } from "../../src/services/hosts/host/setup/first/bundle-setup";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { startHost, type RunningHost } from "./support/host";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const hash = async (text: string) => sha256(text);
const requestId = () => randomBytes(16).toString("base64url");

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
    await host?.stop();
  });

  it("is created only, never the default where none is set; one created as `config init` makes it still becomes the default", async () => {
    const setup = setupOf(null);
    setup.open();
    await setup.create("studio", "studio");
    expect(setup.snapshot()).toMatchObject({ creation: { state: "created", name: "studio" }, flow: { bundle: "studio", origin: "new", stage: "settings" } });
    expect((await paired.configs()).default_bundle).toBeNull();

    expect((await host.local("POST", "/api/configs/bundles", { name: "home", avatar_id: "home" })).status).toBe(201);
    expect((await paired.configs()).default_bundle).toBe("home");
    setup.leave();
  });

  it("never takes up a check this device asked for another bundle; enabled by its own that passed; checked again with a new request", async () => {
    // Repair's check of home, asked from this device and ended, still held.
    const repair = operationsOf();
    const journal = (await paired.operations()).journal;
    const asked = await repair.ask(hostId, { endpoint: "configs.check", body: { target: "home", overrides: [] } }, journal, new AbortController().signal);
    expect(asked.kind).toBe("accepted");
    const ended = async () => (await paired.operations("config.check")).operations.every((one) => one.ended_at !== null);
    let done = false;
    while (!done) done = await ended();

    const setup = setupOf("studio");
    setup.open();
    await until(() => setup.snapshot().flow !== null);
    await new Promise((settle) => setTimeout(settle, 200));
    expect(setup.snapshot()).toMatchObject({ asked: { step: "idle" }, check: null, enabling: { state: "none" } });
    expect((await paired.configs()).default_bundle).toBe("home");

    // Its own check, passed on this Host: only then enabled.
    await setup.check();
    await until(() => setup.snapshot().enabling.state === "enabled");
    expect((await paired.configs()).default_bundle).toBe("studio");

    // Checked again: a new request of its own, never the first one's result.
    await setup.check();
    await until(() => setup.snapshot().enabling.state === "enabled" && setup.snapshot().flow?.checked !== null);
    const studio = (await paired.operations("config.check")).operations.filter((one) => (one.target as { target?: string }).target === "studio");
    expect(studio).toHaveLength(2);
    expect(new Set(studio.map((one) => one.key)).size).toBe(2);
    const kept = await new SetupDrafts({ secrets }).flows("entry", "remembered").get("studio");
    expect(studio.map((one) => one.key)).toContain(kept?.checked?.key); // Kept with the request it passed

    // Repair's check of home is still held on this device, never let go by the Setup.
    const held = await new HeldOperations({ records, secrets, lock: runtimeLock("first-it-read"), sha256: hash }).scope("entry", "remembered").list();
    expect(held.some((one) => one.endpoint === "configs.check" && one.purpose === undefined)).toBe(true);
    setup.leave();
  });
});
