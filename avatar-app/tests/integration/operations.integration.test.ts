/**
 * Long operations against a real Host (Batch 3, first stage), as this App asks for them: a request
 * ID answers one operation however often it arrives, and another request under it is refused; an
 * answer lost is read back, also after the Host restarted, and nothing is asked again; "never
 * accepted" is said only when the Host's record proves it, and only then is the same request sent
 * again; a Host killed under an operation says it was interrupted once it runs again; a device
 * without `manage`, or revoked, is refused the reading and the request stays held.
 */
import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { fetchTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { DeviceCredential, HostError, type Scope } from "../../src/protocol";
import { HostClient, type OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations, ended, type OperationsPort } from "../../src/services/hosts/host/operations/host-operations";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { Recorder } from "./support/fixtures";
import { startHost, type RunningHost } from "./support/host";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const hash = async (text: string) => sha256(text);
const requestId = () => randomBytes(16).toString("base64url");
const never = new AbortController().signal;
const CHECK: OperationAsk = { endpoint: "configs.check", body: { target: "missing", overrides: [] } };

async function failure(call: Promise<unknown>): Promise<HostError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HostError) return error;
    throw error;
  }
  throw new Error("The call succeeded");
}

describe("a real Host's long operations, by this App's request IDs", () => {
  let host: RunningHost;
  let recorder: Recorder;
  let client: HostClient;
  let paired: HostClient;
  let hostId: string;
  let identityKey: string;
  let records: MemoryRecords;
  let secrets: MemorySecrets;
  let locks = 0;

  /** A device paired with `scopes`, as its user approves it. */
  async function pair(scopes: Scope[]): Promise<{ client: HostClient; deviceId: string }> {
    const made = await host.local("POST", "/api/pairing/codes");
    const code = (made.json as { code: string }).code;
    const credential = new DeviceCredential(randomBytes(32).toString("base64url"));
    const id = requestId();
    await client.submitPairing(id, { code, deviceName: "Operations test", scopes, credentialSha256: sha256(credential.reveal()) });
    const approved = await host.approve(id);
    expect(approved.status).toBe(200);
    const deviceId = (approved.json as { device: { id: string } }).device.id;
    return { client: client.withCredential(credential), deviceId };
  }

  /** This App's operations on the paired device's Host, over `port` (the Host itself unless
   * given), kept in the same device records across "restarts" of the App. */
  function operations(port: OperationsPort = { operate: (work, signal) => work(paired, signal) }): HostOperations {
    locks += 1;
    const store = new HeldOperations({ records, secrets, lock: runtimeLock(`operations-it-${locks}`), sha256: hash });
    return new HostOperations(port, store.scope("entry", "remembered"), { sha256: hash });
  }

  beforeAll(async () => {
    host = await startHost();
    recorder = new Recorder(fetchTransport());
    client = new HostClient({ baseUrl: host.url, transport: recorder.transport });
    paired = (await pair(["manage"])).client;
    hostId = (await paired.status()).host_id;
    const { signed } = await client.identity();
    identityKey = (JSON.parse(signed.document) as { identity_key: string }).identity_key;
    records = new MemoryRecords();
    secrets = new MemorySecrets();
  });

  afterAll(async () => {
    await host?.stop();
  });

  it("answers one request ID with one operation, and refuses another request under it", async () => {
    const asking = operations();
    const { journal } = await paired.operations();
    const asked = await asking.ask(hostId, CHECK, journal, never);
    if (asked.kind !== "accepted") throw new Error(`not accepted: ${asked.kind}`);
    expect(asked.operation).toMatchObject({ kind: "config.check", key: asked.held.key, requested_by: { kind: "device" } });

    const again = await paired.startOperation(CHECK, asked.held.key, journal);
    expect(again.id).toBe(asked.operation.id);
    const conflict = await failure(paired.startOperation({ ...CHECK, body: { target: "other" } }, asked.held.key, journal));
    expect(conflict.detail).toMatchObject({ status: 409, code: "request_conflict", details: { operation: asked.operation.id } });

    const end = await asking.follow(asked.operation, () => undefined, never);
    expect(ended(end)).toBe(true);
    const answer = await paired.operationRequest(asked.held.key);
    await recorder.save("operation-request", host, hostId, identityKey);
    expect(answer).toMatchObject({ found: "operation", operation: { id: asked.operation.id }, journal: { epoch: journal.epoch } });
    await asking.settle(asked.held);
  });

  it("reads back an answer that was lost, after the Host restarted, and asks nothing again", async () => {
    // The request reaches the Host; its answer never comes back.
    const losing: OperationsPort = {
      operate: async (work, signal) => {
        await work(paired, signal);
        throw new HostError("timeout", "The answer was lost");
      },
    };
    const { journal } = await paired.operations();
    const asked = await operations(losing).ask(hostId, CHECK, journal, never);
    expect(asked.kind).toBe("unknown");

    await host.halt();
    await host.resume();
    const after = operations(); // The App restarted too: what it held is in its records
    const [held] = await after.held();
    const found = await after.recover(held!, never);
    if (found.kind !== "operation") throw new Error(`not found: ${found.kind}`);
    expect(found.operation.key).toBe(held!.key);
    expect(ended(found.operation)).toBe(true); // Ended before the Host stopped, and kept
    const listed = await paired.operations("config.check");
    expect(listed.operations.filter((one) => one.key === held!.key)).toHaveLength(1);
    await after.settle(held!);
  });

  it("says never accepted only when the Host's record proves it, and only then asks again", async () => {
    // Lost on the way: sent, as far as this App can tell, and it never reached the Host.
    const dropping: OperationsPort = {
      operate: async (work, signal) => {
        const lost = {
          startOperation: async () => {
            throw new HostError("timeout", "Nothing came back");
          },
        } as unknown as HostClient;
        return work(lost, signal);
      },
    };
    const { journal } = await paired.operations();
    const asking = operations(dropping);
    const asked = await asking.ask(hostId, CHECK, journal, never);
    expect(asked.kind).toBe("unknown");

    const reading = operations();
    const [held] = await reading.held();
    expect(await reading.recover(held!, never)).toEqual({ kind: "never_accepted" });
    const again = await reading.resend(held!, never);
    if (again.kind !== "accepted") throw new Error(`not accepted: ${again.kind}`);
    expect(again.operation.key).toBe(held!.key);
    await reading.follow(again.operation, () => undefined, never);
    await reading.settle(held!);

    // A copy whose reading the record does not prove (another record's) is refused; nothing runs.
    const elsewhere = { epoch: "0".repeat(16), sequence: 0, forgotten_through: 0 };
    const expired = await failure(paired.startOperation(CHECK, requestId(), elsewhere));
    expect(expired.detail).toMatchObject({ status: 409, code: "request_expired" });

    // Without a reading from before, no trace is not known.
    expect(await operations().recover({ ...held!, key: requestId(), reading: null }, never)).toEqual({ kind: "not_known", why: "no_reading" });
  });

  it("says an operation the Host was killed under was interrupted, never that it did not run", async () => {
    const created = await host.local("POST", "/api/configs/bundles", { name: "demo", avatar_id: "demo" });
    expect(created.status).toBe(201);
    const { journal } = await paired.operations();
    const doctor: OperationAsk = { endpoint: "doctor.run", body: { target: "demo", metrics: false } };
    const asking = operations();
    const asked = await asking.ask(hostId, doctor, journal, never);
    if (asked.kind !== "accepted") throw new Error(`not accepted: ${asked.kind}`);
    expect(ended(asked.operation)).toBe(false);

    await host.kill();
    await host.resume();
    const found = await operations().recover(asked.held, never);
    if (found.kind !== "operation") throw new Error(`not found: ${found.kind}`);
    expect(found.operation).toMatchObject({ id: asked.operation.id, state: "interrupted", error: { code: "interrupted" } });
    await asking.settle(asked.held);
  });

  it("refuses the reading to a device without manage, and to one revoked; the request stays held", async () => {
    const { journal } = await paired.operations();
    const losing: OperationsPort = {
      operate: async (work, signal) => {
        await work(paired, signal);
        throw new HostError("timeout", "The answer was lost");
      },
    };
    await operations(losing).ask(hostId, CHECK, journal, never);
    const [held] = await operations().held();

    const pairOnly = await pair(["pair"]);
    const forbidden = await failure(operations({ operate: (work, signal) => work(pairOnly.client, signal) }).recover(held!, never));
    expect(forbidden.detail).toMatchObject({ status: 403, code: "forbidden" });

    const manager = await pair(["manage"]);
    const revoked = await host.local("DELETE", `/api/devices/${manager.deviceId}`);
    expect(revoked.status).toBe(200);
    const unauthorized = await failure(operations({ operate: (work, signal) => work(manager.client, signal) }).recover(held!, never));
    expect(unauthorized.detail).toMatchObject({ status: 401, code: "unauthorized" });
    expect(await operations().held()).toHaveLength(1);

    // Another manager reads it: any device with manage sees the Host's operations.
    const reader = await pair(["manage"]);
    const found = await operations({ operate: (work, signal) => work(reader.client, signal) }).recover(held!, never);
    expect(found.kind).toBe("operation");
  });
});
