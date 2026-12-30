/**
 * A Host's credentials in Setup (Batch 3 Setup unit D): each change the person confirmed written
 * on that Host as an operation, asked once, written down first, its value never in this App's
 * records; once ended, the credentials read again; a write no reading can tell any longer stopped
 * only as the person asks, its result kept as unknown until a new change; what the person was
 * confirming set aside for good once the key is read again changed, a change is stopped, the key
 * kept or a write asked, never shown again.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type Credentials, type Journal, type OperationRequestAnswer, type OperationView, type SetupForm } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { basisOf, HostCredentials, writtenOf } from "../../src/services/hosts/host/setup/credentials/host-credentials";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const FORM = (JSON.parse(readFileSync(join(__dirname, "../contract/fixtures/setup-form.json"), "utf8")) as { readonly body: SetupForm }).body;
const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const NAME = FORM.needs[0]!.name;
const VALUE = "synthetic-credential-0042";
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");

function write(state: OperationView["state"], more: Partial<OperationView> = {}): OperationView {
  return { id: "op1", kind: "credentials.write", target: { set: [NAME], remove: [] }, state, phase: state, progress: null, checks: null, cancellable: false, error: null, key: null, requested_by: { kind: "device", device: "phone" }, created_at: "", started_at: null, ended_at: null, revision: 1, result: null, ...more };
}

class Host {
  form: SetupForm = FORM;
  credentials: Credentials = { credentials: [], stored_changed_at: null, problem: null };
  reads = 0;
  readonly asked: OperationAsk[] = [];
  start: (ask: OperationAsk) => Promise<OperationView> = async () => write("succeeded", { result: { credentials: [] } });
  request: (key: string) => Promise<OperationRequestAnswer> = async (key) => ({ key, found: "none", operation: null, ended: null, journal: READING });

  client(): HostClient {
    return {
      setupForm: async () => this.form,
      credentials: async () => {
        this.reads += 1;
        return this.credentials;
      },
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
function credentialsOf(records: MemoryRecords, secrets: MemorySecrets, host: Host): HostCredentials {
  locks += 1;
  const store = new HeldOperations({ records, secrets, lock: runtimeLock(`keys-${locks}`), sha256 });
  const client = host.client();
  const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) => (signal.aborted ? Promise.reject(signal.reason) : work(client, signal));
  const operations = new HostOperations({ operate }, store.scope("entry-1", "remembered"), { sha256 });
  const stopped = new SetupDrafts({ secrets }).stopped("entry-1", "remembered");
  return new HostCredentials({ port: { operate }, operations, stopped, bundle: "alpha", hostId: () => HOST, ended: () => undefined, now: () => 1000 });
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  expect(test()).toBe(true);
}

describe("a Host's credentials in Setup", () => {
  it("reads what the bundle needs and what the Host stores; a confirmed key written once, never in the App's records, then read again", async () => {
    const records = new MemoryRecords();
    const host = new Host();
    const keys = credentialsOf(records, new MemorySecrets(), host);
    keys.open();
    await until(() => keys.snapshot().read.state === "read");
    const read = keys.snapshot().read;
    expect(read.state === "read" ? read.needs.map((one) => one.name) : []).toContain(NAME);

    await keys.write({ [NAME]: VALUE }, []);
    expect(host.asked).toEqual([{ endpoint: "credentials.write", body: { set: { [NAME]: VALUE }, remove: [] } }]);
    expect(JSON.stringify([...records.values.entries()])).not.toContain(VALUE);
    await until(() => keys.snapshot().asked.step === "ended");
    expect(writtenOf(keys.snapshot().asked)).toEqual({ set: [NAME], remove: [] });
    await until(() => host.reads === 2); // Read again once written
    await keys.done();
    expect(keys.snapshot().asked).toEqual({ step: "idle" });
  });

  it("stops tracking a write no reading can tell only as asked, keeps its result unknown, and lets it go with a new change", async () => {
    const records = new MemoryRecords();
    const secrets = new MemorySecrets();
    const host = new Host();
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    const first = credentialsOf(records, secrets, host);
    first.open();
    await until(() => first.snapshot().read.state === "read");
    await first.write({ [NAME]: VALUE }, []);
    expect(first.snapshot().asked).toMatchObject({ step: "unknown", final: false });
    await first.stop(); // Not final yet: nothing stops
    expect(first.snapshot().stopped).toBeNull();

    // Read back: the Host's record began again since, so no reading can tell.
    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { epoch: "e2", sequence: 1, forgotten_through: 0 } });
    await first.check();
    expect(first.snapshot().asked).toMatchObject({ step: "unknown", final: true });
    const reads = host.reads;
    await first.stop();
    expect(first.snapshot()).toMatchObject({ asked: { step: "idle" }, stopped: { names: [], at: 1000 } });
    expect(host.reads).toBe(reads + 1); // The Host's credentials read again before anything new
    first.leave();

    const again = credentialsOf(records, secrets, host);
    again.open();
    await until(() => again.snapshot().stopped !== null); // Reopened: still unknown
    host.start = async () => write("succeeded");
    await again.write({ [NAME]: "another-synthetic-0043" }, []);
    expect(again.snapshot().stopped).toBeNull();
    expect(host.asked).toHaveLength(2);
  });

  it("keeps the key as it now is after a change stopped unknown: the earlier change let go, nothing written", async () => {
    const records = new MemoryRecords();
    const secrets = new MemorySecrets();
    await new SetupDrafts({ secrets }).stopped("entry-1", "remembered").put("credentials", { names: [NAME], at: 1 });
    const host = new Host();
    const keys = credentialsOf(records, secrets, host);
    keys.open();
    await until(() => keys.snapshot().stopped !== null);
    await keys.keep();
    expect(keys.snapshot().stopped).toBeNull();
    expect(await new SetupDrafts({ secrets }).stopped("entry-1", "remembered").get("credentials")).toBeNull();
    expect(host.asked).toEqual([]);
  });

  it("sets aside for good what was being confirmed: once written, once stopped, once the key read changed and back, once kept, and once a write is let go", async () => {
    const records = new MemoryRecords();
    const secrets = new MemorySecrets();
    const host = new Host();
    const need = FORM.needs[0]!;
    host.form = { ...FORM, needs: [{ ...need, state: "set", stored: true, source: "stored" }, ...FORM.needs.slice(1)] };
    const keys = credentialsOf(records, secrets, host);
    keys.open();
    await until(() => keys.snapshot().read.state === "read");
    const read = keys.snapshot().read;
    const basis = basisOf(read.state === "read" ? read.needs[0] : undefined);

    // A replacement confirmed and sent, its result then unknown and stopped: read again stored and
    // set as before, the confirmation and what was typed never come back.
    host.start = async () => {
      throw new HostError("timeout", "no answer");
    };
    keys.edit({ kind: "replace", name: NAME, value: VALUE, basis });
    await keys.write({ [NAME]: VALUE }, []);
    expect(keys.snapshot()).toMatchObject({ edit: null, wrote: "replace" });
    host.request = async (key) => ({ key, found: "none", operation: null, ended: null, journal: { epoch: "e2", sequence: 1, forgotten_through: 0 } });
    await keys.check();
    keys.edit({ kind: "replace", name: NAME, value: VALUE, basis }); // However it was left: a stop sets it aside
    await keys.stop();
    await until(() => keys.snapshot().read.state === "read");
    expect(keys.snapshot()).toMatchObject({ edit: null, setAside: false, stopped: { names: [] } });

    // A removal being confirmed, the key read again from the system: set aside, said so; read
    // again as before, it does not come back.
    keys.edit({ kind: "delete", name: NAME, basis });
    host.form = { ...FORM, needs: [{ ...need, state: "set", stored: true, source: "environment" }, ...FORM.needs.slice(1)] };
    await keys.read();
    expect(keys.snapshot()).toMatchObject({ edit: null, setAside: true });
    host.form = { ...FORM, needs: [{ ...need, state: "set", stored: true, source: "stored" }, ...FORM.needs.slice(1)] };
    await keys.read();
    expect(keys.snapshot().edit).toBeNull();

    // The key as it now is kept after the stopped change: what was being looked at goes.
    keys.edit({ kind: "current", name: NAME, basis });
    await keys.keep();
    expect(keys.snapshot()).toMatchObject({ edit: null, stopped: null });

    // A write that ended, shown and let go: back to the list, nothing of it kept.
    host.start = async () => write("succeeded", { result: { credentials: [] } });
    keys.edit({ kind: "replace", name: NAME, value: "another-synthetic-0043", basis });
    await keys.write({ [NAME]: "another-synthetic-0043" }, []);
    await until(() => keys.snapshot().asked.step === "ended");
    await keys.done();
    expect(keys.snapshot()).toMatchObject({ asked: { step: "idle" }, edit: null, wrote: null });
  });
});
