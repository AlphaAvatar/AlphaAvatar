/**
 * The management client against a real Host: no Avatar configuration, no model, no paid
 * service. Each test continues from the one before, as one device's use of one Host.
 */
import { createServer, type Server, type Socket } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { DeviceKey, DeviceToken, HostClient } from "../../src/clients";
import { fetchTransport } from "../../src/platform/http";
import { HostError } from "../../src/protocol";
import { startHost, type RunningHost } from "./support/host";
import { Recorder } from "./support/fixtures";

const DEVICE_KEY = new DeviceKey("integration-device-key-0123456789abcdef");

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
  let token: DeviceToken;
  let deviceId: string;

  beforeAll(async () => {
    host = await startHost();
    recorder = new Recorder(fetchTransport());
    client = new HostClient({ baseUrl: host.url, transport: recorder.transport });
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("tells who it is to anyone who reaches it", async () => {
    const identity = await client.identity();
    hostId = identity.host_id;
    await recorder.save("identity", host, hostId);

    expect(identity.api).toBe(1);
    expect(identity.tls).toBe(false);
    expect(identity.url).toBe(host.url);
    expect(identity.pairing.active).toBe(false);
  });

  it("refuses its status to a device it has not paired", async () => {
    // A token it never issued: the Host refuses it, not the client.
    const stranger = client.withToken(new DeviceToken("not-a-token-this-host-issued"));
    const error = await failure(stranger.status());
    await recorder.save("error-unauthorized", host, hostId);

    expect(error.kind).toBe("unauthorized");
    expect(error.detail).toMatchObject({ status: 401, code: "unauthorized" });
  });

  it("pairs a device: request, the Host user's approval, the token once", async () => {
    const code = await host.local("POST", "/v1/pairing/codes");
    expect(code.status).toBe(201);
    const { code: pairingCode } = code.json as { code: string };

    const requested = await client.requestPairing({
      code: pairingCode,
      deviceName: "Integration test",
      deviceKey: DEVICE_KEY,
      scopes: ["manage"],
    });
    await recorder.save("pairing-request", host, hostId);
    expect(requested.state).toBe("pending");
    expect(requested.scopes).toEqual(["manage"]);

    const pending = await client.pollPairing(requested.id, DEVICE_KEY);
    await recorder.save("pairing-poll-pending", host, hostId);
    expect(pending).toMatchObject({ state: "pending", token: null });

    const approved = await host.local("POST", `/v1/pairing/requests/${requested.id}/approve`);
    expect(approved.status).toBe(200);

    const given = await client.pollPairing(requested.id, DEVICE_KEY);
    await recorder.save("pairing-poll-approved", host, hostId);
    expect(given.state).toBe("approved");
    expect(given.token).not.toBeNull();
    expect(JSON.stringify(given)).not.toContain(given.token?.reveal());
    token = given.token as DeviceToken;
    deviceId = given.deviceId as string;

    const again = await client.pollPairing(requested.id, DEVICE_KEY);
    expect(again.token).toBeNull();
  });

  it("refuses a wrong code while one is active, as forbidden", async () => {
    await host.local("POST", "/v1/pairing/codes");
    const error = await failure(
      client.requestPairing({
        code: "WRONG-CODE",
        deviceName: "Someone else",
        deviceKey: new DeviceKey("another-device-key-0123456789abcdef"),
        scopes: ["manage"],
      }),
    );
    await recorder.save("error-pairing-refused", host, hostId);

    expect(error.kind).toBe("forbidden");
    expect(error.detail.code).toBe("pairing_refused");
  });

  it("answers the paired device: the Host, its stopped Avatar, no configuration", async () => {
    const paired = client.withToken(token);

    const status = await paired.status();
    await recorder.save("host-status", host, hostId);
    expect(status.host_id).toBe(hostId);
    expect(status.avatar.state).toBe("stopped");

    const avatar = await paired.avatar();
    await recorder.save("avatar-stopped", host, hostId);
    expect(avatar).toMatchObject({ state: "stopped", run: null, restart_required: false });

    const configs = await paired.configs();
    await recorder.save("configs-empty", host, hostId);
    expect(configs).toEqual({ default_bundle: null, settings_problem: null, bundles: [], profiles: [] });
  });

  it("is forbidden a route of a scope it was not given", async () => {
    const error = await failure(client.withToken(token).devices());
    await recorder.save("error-forbidden", host, hostId);

    expect(error.kind).toBe("forbidden");
    expect(error.detail).toMatchObject({ status: 403, code: "forbidden" });
  });

  it("reads a start that failed, with its stage, while the Host stays up", async () => {
    const started = await host.local("POST", "/v1/avatar/start", { target: "missing" });
    expect(started.status).toBe(202);
    const paired = client.withToken(token);
    let avatar = await paired.avatar();
    for (let tries = 0; avatar.state !== "failed" && tries < 100; tries += 1) {
      await new Promise((done) => setTimeout(done, 100));
      avatar = await paired.avatar();
    }
    await recorder.save("avatar-failed", host, hostId);

    expect(avatar.state).toBe("failed");
    expect(avatar.run).toMatchObject({ target: "missing", source: null });
    expect(avatar.run?.failure).toMatchObject({
      stage: "select application configuration",
      code: "configuration",
    });
    expect((await paired.identity()).host_id).toBe(hostId);
  });

  it("lists a bundle and the default it became, as configuration facts", async () => {
    const created = await host.local("POST", "/v1/configs/bundles", { name: "demo", avatar_id: "demo" });
    expect(created.status).toBe(201);

    const configs = await client.withToken(token).configs();
    await recorder.save("configs-default", host, hostId);
    expect(configs.default_bundle).toBe("demo");
    expect(configs.bundles.map((file) => file.name)).toEqual(["demo"]);
  });

  it("no longer answers a device once it is revoked", async () => {
    const revoked = await host.local("DELETE", `/v1/devices/${deviceId}`);
    expect(revoked.status).toBe(200);

    const error = await failure(client.withToken(token).status());
    expect(error.kind).toBe("unauthorized");
  });

  it("is unreachable once stopped: a stopped Host and an unreachable one look alike", async () => {
    await host.stop();
    const error = await failure(client.identity());

    expect(error.kind).toBe("unreachable");
    expect(error.transport).toBe(true);
  });
});

describe("a Host that never answers", () => {
  let silent: Server;
  let url: string;
  const connections = new Set<Socket>();

  beforeAll(async () => {
    // Accepts connections and never answers, as a stalled Host or network would.
    silent = createServer((connection) => {
      connections.add(connection);
      connection.on("close", () => connections.delete(connection));
    });
    await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
    const address = silent.address();
    url = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  });

  afterAll(async () => {
    // A canceled request may leave its connection open; closing waits for none.
    connections.forEach((connection) => connection.destroy());
    await new Promise((done) => silent.close(done));
  });

  it("times out", async () => {
    const client = new HostClient({
      baseUrl: url,
      transport: fetchTransport(),
      timeouts: { identity: 300 },
    });
    const error = await failure(client.identity());

    expect(error.kind).toBe("timeout");
  });

  it("stops waiting when the caller cancels", async () => {
    const client = new HostClient({ baseUrl: url, transport: fetchTransport() });
    const canceled = new AbortController();
    setTimeout(() => canceled.abort(), 100);
    const error = await failure(client.identity({ signal: canceled.signal }));

    expect(error.kind).toBe("aborted");
  });
});
