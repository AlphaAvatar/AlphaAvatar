/**
 * The management client against a real Host: no Avatar configuration, no model, no paid
 * service. Each test continues from the one before, as one device's use of one Host. Timeouts,
 * cancellation and redirects over real HTTP, which need no Host, are in tests/http. Every
 * credential here is made by the test, synthetic.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { DeviceCredential, HostError, RELEASE_VERSION, readChallenge, readDocument } from "../../src/protocol";
import { HostClient, type OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { webTestCrypto } from "../support/fake-hosts";
import { Recorder } from "./support/fixtures";
import { startHost, type RunningHost } from "./support/host";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const requestId = () => randomBytes(16).toString("base64url");
const credential = () => new DeviceCredential(randomBytes(32).toString("base64url"));

async function failure(call: Promise<unknown>): Promise<HostError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

describe("a real Host with no configuration", () => {
  let host: RunningHost;
  let recorder: Recorder;
  let client: HostClient;
  let hostId: string;
  let identityKey: string;
  let held: DeviceCredential;
  let deviceId: string;
  const save = (name: string) => recorder.save(name, host, hostId, identityKey);

  /** A pairing code, as its user makes one through the local socket. */
  async function code(): Promise<string> {
    const made = await host.local("POST", "/api/pairing/codes");
    expect(made.status).toBe(201);
    return (made.json as { code: string }).code;
  }

  beforeAll(async () => {
    host = await startHost();
    recorder = new Recorder(fetchTransport());
    client = new HostClient({ baseUrl: host.url, transport: recorder.transport });
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("tells who it is to anyone who reaches it: a document its identity key signed", async () => {
    const { signed } = await client.identity();
    identityKey = (JSON.parse(signed.document) as { identity_key: string }).identity_key;
    const document = await readDocument(signed, { identityKey, sequence: 0, now: Date.now() }, webTestCrypto);
    hostId = document.host_id;
    await save("identity");

    // Its network entry only: the local entry is no route another client may use.
    expect(document).toMatchObject({ v: 1, version: RELEASE_VERSION, tls_spki: [], routes: [host.url] });
    expect(document.sequence).toBeGreaterThanOrEqual(1);
    // Signed by its key only: the same text under another key, or changed, is refused.
    await expect(readDocument({ ...signed, document: signed.document.replace(RELEASE_VERSION, "9.9.9") }, { identityKey, sequence: 0, now: Date.now() }, webTestCrypto)).rejects.toMatchObject({ problem: "signature" });
  });

  it("signs a fresh nonce bound to the origin it is reached at, and to no other", async () => {
    const nonce = randomBytes(32).toString("base64url");
    const { signed } = await client.challenge(nonce, new URL(host.url).origin, null);
    await save("challenge");
    const challenge = await readChallenge(signed, { identityKey, hostId, nonce, binding: { origin: new URL(host.url).origin } }, webTestCrypto);
    expect(challenge).toMatchObject({ purpose: "alphaavatar.challenge", nonce, tls_spki: null });

    const elsewhere = await client.challenge(nonce, "https://relay.example", null);
    await expect(readChallenge(elsewhere.signed, { identityKey, hostId, nonce, binding: { origin: "https://relay.example" } }, webTestCrypto)).rejects.toMatchObject({ problem: "binding" });

    // A key it does not serve, claimed: not signed (on loopback it serves none).
    const claimed = await client.challenge(nonce, new URL(host.url).origin, "k".repeat(43));
    expect((JSON.parse(claimed.signed.challenge) as { tls_spki: string | null }).tls_spki).toBeNull();
  });

  it("refuses its status to a device it has not paired", async () => {
    const error = await failure(client.withCredential(credential()).status());
    await save("error-unauthorized");

    expect(error.kind).toBe("unauthorized");
    expect(error.detail).toMatchObject({ status: 401, code: "unauthorized" });
  });

  it("pairs a device by its own request: the same request again finds it, other content under its ID is refused", async () => {
    held = credential();
    const id = requestId();
    const body = { code: await code(), deviceName: "Integration test", scopes: ["manage" as const], credentialSha256: sha256(held.reveal()) };

    const made = await client.submitPairing(id, body);
    await save("pairing-request");
    expect(made).toMatchObject({ id, state: "pending", scopes: ["manage"] });
    expect(await client.submitPairing(id, body)).toMatchObject({ id, state: "pending" }); // A retry: the same request.
    const conflict = await failure(client.submitPairing(id, { ...body, deviceName: "Someone else" }));
    await save("error-request-conflict");
    expect(conflict.detail).toMatchObject({ status: 409, code: "request_conflict" });
    expect(((await host.local("GET", "/api/pairing")).json as { requests: unknown[] }).requests).toHaveLength(1);

    const mine = client.withCredential(held);
    const pending = await mine.pollPairing(id);
    await save("pairing-poll-pending");
    // The comparison code the Host chose, the same as its request's: no secret.
    expect(pending).toEqual({ id, state: "pending", comparison_code: made.comparison_code, device_id: null });
    expect(made.comparison_code).toMatch(/^[0-9]{6}$/);
    expect((await failure(client.withCredential(credential()).pollPairing(id))).kind).toBe("not_found"); // Not its credential.

    expect((await host.approve(id)).status).toBe(200);
    const approved = await mine.pollPairing(id);
    await save("pairing-poll-approved");
    expect(approved.state).toBe("approved");
    deviceId = approved.device_id!;

    const confirmed = await mine.confirmSelf();
    await save("device-confirmed");
    expect(confirmed).toMatchObject({ id: deviceId, scopes: ["manage"] });
    expect(confirmed.confirmed_at).not.toBeNull();
    expect((await mine.pollPairing(id)).state).toBe("completed");
  });

  it("refuses a wrong code while one is active, as forbidden", async () => {
    await code();
    const error = await failure(client.submitPairing(requestId(), { code: "WRONG-CODE", deviceName: "Someone else", scopes: ["manage"], credentialSha256: sha256("x") }));
    await save("error-pairing-refused");

    expect(error.kind).toBe("forbidden");
    expect(error.detail.code).toBe("pairing_refused");
  });

  it("answers the paired device: the Host, its stopped Avatar, no configuration", async () => {
    const paired = client.withCredential(held);

    const status = await paired.status();
    await save("host-status");
    expect(status.host_id).toBe(hostId);
    expect(status.identity_key).toBe(identityKey);
    expect(status.avatar.state).toBe("stopped");

    const avatar = await paired.avatar();
    await save("avatar-stopped");
    expect(avatar).toMatchObject({ state: "stopped", run: null, restart_required: false });

    const configs = await paired.configs();
    await save("configs-empty");
    expect(configs).toEqual({ default_bundle: null, settings_problem: null, bundles: [], profiles: [] });
  });

  it("is forbidden a route of a scope it was not given", async () => {
    const error = await failure(client.withCredential(held).devices());
    await save("error-forbidden");

    expect(error.kind).toBe("forbidden");
    expect(error.detail).toMatchObject({ status: 403, code: "forbidden" });
  });

  it("reads a start that failed, with its stage, while the Host stays up", async () => {
    const started = await host.local("POST", "/api/avatar/start", { target: "missing" });
    expect(started.status).toBe(202);
    const paired = client.withCredential(held);
    let avatar = await paired.avatar();
    for (let tries = 0; avatar.state !== "failed" && tries < 100; tries += 1) {
      await new Promise((done) => setTimeout(done, 100));
      avatar = await paired.avatar();
    }
    await save("avatar-failed");

    expect(avatar.state).toBe("failed");
    expect(avatar.run).toMatchObject({ target: "missing", source: null });
    expect(avatar.run?.failure).toMatchObject({ stage: "select application configuration", code: "configuration" });
  });

  it("lists a bundle and the default it became, as configuration facts", async () => {
    const created = await host.local("POST", "/api/configs/bundles", { name: "demo", avatar_id: "demo" });
    expect(created.status).toBe(201);

    const configs = await client.withCredential(held).configs();
    await save("configs-default");
    expect(configs.default_bundle).toBe("demo");
    expect(configs.bundles.map((file) => file.name)).toEqual(["demo"]);
  });

  it("reads and saves a profile by its whole path, each segment its own; saved over a revision gone, it is refused (Batch 3, Setup)", async () => {
    const paired = client.withCredential(held);
    // Every profile several segments deep, by its whole path; one holding no credential's value
    // (such a one is read masked, not editable) saved over its revision.
    const names = (await paired.configs()).profiles.map((file) => file.name).filter((name) => name.split("/").length > 2);
    // One at a time, as the App reads them: each read asks the Host's modules what it may hold
    // (a child process loading the bundle reading it), so many at once are many such loads.
    const reads = [];
    for (const name of names) reads.push(await paired.readConfig("profiles", name));
    expect(reads.map((one) => [one.kind, one.name])).toEqual(names.map((name) => ["profiles", name]));
    const read = reads.find((one) => one.editable)!;
    expect(read.name).toMatch(/^demo\/[^/]+\/[^/]+/);

    // Saved as an operation under a request ID, recorded with the revision it writes.
    const text = `${read.text}# Saved through the App's client\n`;
    const write = (body: { text: string; base_revision: string }): OperationAsk => ({ endpoint: "configs.write", params: { kind: "profiles", name: read.name }, body });
    let saved = await paired.startOperation(write({ text, base_revision: read.revision }), requestId(), null);
    while (!["succeeded", "failed", "canceled", "interrupted"].includes(saved.state)) saved = await paired.operation(saved.id, { seconds: 5, after: saved.revision });
    const revision = `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
    expect([saved.state, saved.target.revision, (saved.result as { revision: string }).revision]).toEqual(["succeeded", revision, revision]);
    expect(await paired.readConfig("profiles", read.name)).toMatchObject({ revision, text });

    // Over the revision it was first read at, now gone: refused before it is recorded, nothing written.
    const refused = await failure(paired.startOperation(write({ text: read.text, base_revision: read.revision }), requestId(), null));
    expect([refused.kind, refused.detail.code]).toEqual(["conflict", "revision_conflict"]);
    expect((await paired.readConfig("profiles", read.name)).revision).toBe(revision);
  });

  it("lists the bundles while its settings cannot be read: no default read, and why (review of a6a8c379)", async () => {
    // Settings that are not YAML: the list answers all the same, the default unknown, not "none".
    const settings = join(host.home, "settings", "settings.yaml");
    const written = await readFile(settings, "utf8");
    await writeFile(settings, "default_bundle: [demo\n");
    try {
      const configs = await client.withCredential(held).configs();
      await save("configs-settings-problem");
      expect(configs.default_bundle).toBeNull();
      expect(configs.settings_problem).toMatch(/^Settings are not valid YAML: /);
      expect(configs.bundles.map((file) => file.name)).toEqual(["demo"]);
    } finally {
      await writeFile(settings, written);
    }
    expect((await client.withCredential(held).configs()).default_bundle).toBe("demo");
  });

  it("withdraws a pending request; approved first, the approval stands and the device revokes itself", async () => {
    const first = credential();
    const pendingId = requestId();
    await client.submitPairing(pendingId, { code: await code(), deviceName: "Withdrawn", scopes: ["manage"], credentialSha256: sha256(first.reveal()) });
    const withdrawn = await client.withCredential(first).withdrawPairing(pendingId);
    await save("pairing-withdrawn");
    expect(withdrawn).toEqual({ id: pendingId, state: "withdrawn", comparison_code: withdrawn.comparison_code, device_id: null });
    expect((await host.approve(pendingId)).status).toBe(409); // Withdrawn first.

    const second = credential();
    const approvedId = requestId();
    await client.submitPairing(approvedId, { code: await code(), deviceName: "Leaving", scopes: ["manage"], credentialSha256: sha256(second.reveal()) });
    expect((await host.approve(approvedId)).status).toBe(200);
    const late = await failure(client.withCredential(second).withdrawPairing(approvedId));
    await save("error-already-approved");
    expect(late.detail).toMatchObject({ status: 409, code: "already_approved" });

    const leaving = client.withCredential(second);
    expect((await leaving.revokeSelf()).name).toBe("Leaving");
    expect((await failure(leaving.status())).kind).toBe("unauthorized");
    const devices = (await host.local("GET", "/api/devices")).json as { devices: { id: string }[] };
    expect(devices.devices.map((device) => device.id)).toEqual([deviceId]);
  });

  it("no longer answers a device once it is revoked", async () => {
    const revoked = await host.local("DELETE", `/api/devices/${deviceId}`);
    expect(revoked.status).toBe(200);

    const error = await failure(client.withCredential(held).status());
    expect(error.kind).toBe("unauthorized");
  });

  it("is unreachable once stopped: a stopped Host and an unreachable one look alike", async () => {
    await host.stop();
    const error = await failure(client.identity());

    expect(error.kind).toBe("unreachable");
    expect(error.transport).toBe(true);
  });
});
