/**
 * A bundle's credentials filled by signing in to their service on the chosen Host (review of
 * 33f674ef, the LiveKit CLI sign-in): what the Host offers read with the variables the bundle's
 * parts declare for it; the sign-in asked once, written down first, taken up again by a page shown
 * again or the App restarted; its step read as its operation moves on (the link, then the
 * projects); the project chosen only as confirmed, once; and what earlier sign-ins left cleaned up
 * or let go as asked. Nothing here reaches LiveKit: the Host is a stand-in.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "@jest/globals";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type Journal, type OperationRequestAnswer, type OperationView, type SetupForm, type SignInStep, type SignIns } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { CredentialSignIn, fillsOf, signInEnded } from "../../src/services/hosts/host/setup/credentials/credential-sign-in";
import { MemoryRecords, MemorySecrets } from "../support/stores";

const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");
const FILLS = { url: "LIVEKIT_URL", api_key: "LIVEKIT_API_KEY", api_secret: "LIVEKIT_API_SECRET" };
const METHOD = { method: "livekit_cloud", name: "LiveKit Cloud", fills: FILLS, version: "3.0.2", available: true, reason: null };

function need(name: string, role: string | null): SetupForm["needs"][number] {
  return { name, purpose: "sessions", secret: true, required: true, source: null, state: "unset", stored: false, sign_in: role === null ? null : { method: "livekit_cloud", role, name: "LiveKit Cloud" } };
}

function view(id: string, change: Partial<OperationView> = {}): OperationView {
  return {
    id,
    kind: "credentials.sign_in",
    target: { method: "livekit_cloud", set: Object.values(FILLS).sort() },
    state: "running",
    phase: "preparing",
    progress: null,
    cancellable: true,
    error: null,
    key: null,
    requested_by: { kind: "device", device: "d" },
    created_at: "",
    started_at: null,
    ended_at: null,
    revision: 1,
    result: null,
    ...change,
  } as OperationView;
}

/** The Host as the sign-in page sees it: what it offers, its operations moving as a test says,
 * and its step and choice. */
class Host {
  offered: SignIns = { methods: [METHOD], pending: [] };
  needs: SetupForm["needs"] = [need("LIVEKIT_URL", "url"), need("LIVEKIT_API_KEY", "api_key"), need("LIVEKIT_API_SECRET", "api_secret"), need("OPENAI_API_KEY", null)];
  readonly asked: OperationAsk[] = [];
  readonly chosen: string[] = [];
  readonly views = new Map<string, OperationView>();
  readonly steps = new Map<string, SignInStep>();
  /** Stopping or restarting: the connection refuses every call before sending it. */
  stopping = false;
  lose = false;
  /** The Host's record moved past the request: no reading can tell whether it ran. */
  forgotten = false;
  credentials: { name: string; source: string | null; stored: boolean }[] = [];
  #waiters: (() => void)[] = [];

  move(id: string, change: Partial<OperationView>): void {
    const before = this.views.get(id)!;
    this.views.set(id, { ...before, ...change, revision: before.revision + 1 });
    for (const waiter of this.#waiters.splice(0)) waiter();
  }

  client(): HostClient {
    return {
      signIns: async () => this.offered,
      setupForm: async () => ({ needs: this.needs }) as unknown as SetupForm,
      operations: async () => ({ operations: [], journal: READING }),
      startOperation: async (ask: OperationAsk) => {
        this.asked.push(ask);
        const id = `op${this.asked.length}`;
        this.views.set(id, view(id, ask.endpoint === "credentials.sign_in_cleanup" ? { kind: "credentials.sign_in_cleanup", phase: "cleaning", cancellable: false } : {}));
        if (this.lose) throw new TypeError("network"); // Accepted, its answer lost
        return this.views.get(id)!;
      },
      operation: async (id: string, wait: { readonly after: number } | null) => {
        for (;;) {
          const seen = this.views.get(id);
          if (seen === undefined) throw new HostError("not_found", "no", { status: 404, code: "not_found" });
          if (wait === null || seen.revision > wait.after || seen.state !== "running") return seen;
          await new Promise<void>((resolve) => this.#waiters.push(resolve));
        }
      },
      credentials: async () => ({ credentials: this.credentials, stored_changed_at: null, problem: null }),
      operationRequest: async (key: string): Promise<OperationRequestAnswer> => {
        if (this.forgotten) return { key, found: "none", operation: null, ended: null, journal: { epoch: "e2", sequence: 9, forgotten_through: 9 } };
        const found = [...this.views.values()].at(-1);
        return { key, found: found === undefined ? "none" : "operation", operation: found ?? null, ended: null, journal: READING };
      },
      signInStep: async (id: string) => this.steps.get(id) ?? { operation: id, phase: this.views.get(id)!.phase, link: null, account: null, projects: null, existing: null, chosen: null },
      chooseProject: async (id: string, project: string) => {
        this.chosen.push(project);
        const step = { ...this.steps.get(id)!, chosen: project };
        this.steps.set(id, step);
        return step;
      },
      cancelOperation: async (id: string) => {
        this.move(id, { state: "cancel_requested" as OperationView["state"] });
        return this.views.get(id)!;
      },
    } as unknown as HostClient;
  }
}

let locks = 0;

class Device {
  readonly records = new MemoryRecords();
  readonly secrets = new MemorySecrets();
  readonly held = new HeldOperations({ records: this.records, secrets: this.secrets, lock: runtimeLock(`sign-in-${(locks += 1)}`), sha256 });

  page(host: Host): CredentialSignIn {
    const client = host.client();
    const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) =>
      signal.aborted ? Promise.reject(signal.reason) : host.stopping ? Promise.reject(new HostError("host_stopping", "stopping", { status: 503, code: "host_stopping" })) : work(client, signal);
    const operations = new HostOperations({ operate }, this.held.scope("entry-1", "remembered"), { sha256 });
    const stopped = new SetupDrafts({ secrets: this.secrets }).stopped("entry-1", "remembered");
    return new CredentialSignIn({ port: { operate }, operations, stopped, bundle: "studio", method: "livekit_cloud", hostId: () => HOST, ended: () => undefined });
  }
}

async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  if (!test()) throw new Error("not reached: " + test.toString());
}

async function opened(device: Device, host: Host): Promise<CredentialSignIn> {
  const page = device.page(host);
  page.open();
  await until(() => page.snapshot().offer.state !== "reading");
  return page;
}

describe("credentials filled by signing in on the Host", () => {
  it("reads what the Host offers with the variables the bundle declares for it, a method missing a role offering nothing to sign in with", async () => {
    expect(fillsOf([need("LIVEKIT_URL", "url"), need("LIVEKIT_API_KEY", "api_key")], METHOD)).toBeNull();
    const host = new Host();
    const page = await opened(new Device(), host);
    expect(page.snapshot().offer).toEqual({ state: "read", method: METHOD, fills: FILLS, saved: false, pending: [] });

    host.offered = { methods: [{ ...METHOD, available: false, reason: "no build here" }], pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "demo", left: { key: "unknown", session: "confirmed" } }] };
    await page.read();
    expect(page.snapshot().offer).toMatchObject({ state: "read", method: { available: false, reason: "no build here" }, pending: [{ project: "demo" }] });
    await page.start(); // Not offered: nothing asked
    expect(host.asked).toEqual([]);
  });

  it("asks once, reads its step as it moves on, and sends the project only as confirmed, once", async () => {
    const host = new Host();
    const device = new Device();
    const page = await opened(device, host);
    void page.start(); // Followed to its end: not awaited
    await until(() => host.asked.length === 1);
    expect(host.asked).toEqual([{ endpoint: "credentials.sign_in", body: { method: "livekit_cloud" } }]);
    expect(await device.held.scope("entry-1", "remembered").list()).toHaveLength(1); // Written down first
    await until(() => page.snapshot().asked.step === "accepted");
    expect(page.snapshot().step).toEqual({ state: "none" }); // Preparing: nothing to read yet

    host.steps.set("op1", { operation: "op1", phase: "signing_in", link: "https://cloud.livekit.io/cli/claim?t=x", account: null, projects: null, existing: null, chosen: null });
    host.move("op1", { phase: "signing_in" });
    await until(() => page.snapshot().step.state === "read");
    expect(page.snapshot().step).toMatchObject({ step: { link: "https://cloud.livekit.io/cli/claim?t=x" } });

    const projects = [{ id: "p1", name: "alpha_avatar_demo", url: "wss://alpha-demo.livekit.cloud" }];
    host.steps.set("op1", { operation: "op1", phase: "choosing", link: null, account: { name: "Ada", email: "ada@example.org" }, projects, existing: [{ name: "LIVEKIT_URL", source: "stored", stored: true }], chosen: null });
    host.move("op1", { phase: "choosing" });
    await until(() => page.snapshot().step.state === "read" && (page.snapshot().step as { step: SignInStep }).step.projects !== null);
    await page.choose(); // Nothing picked: nothing sent
    expect(host.chosen).toEqual([]);
    page.pick("p1");
    await page.choose();
    expect(host.chosen).toEqual(["p1"]);
    expect(page.snapshot().step).toMatchObject({ step: { chosen: "p1" } });

    host.move("op1", { state: "succeeded", phase: "done", result: { project: { name: "alpha_avatar_demo", url: "wss://alpha-demo.livekit.cloud" }, set: Object.values(FILLS).sort(), cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } });
    await until(() => page.snapshot().asked.step === "ended");
    expect(signInEnded(page.snapshot().asked)).toMatchObject({ state: "succeeded", code: null, result: { cleanup: { key: "kept" } } });
    await page.done();
    expect(page.snapshot().asked).toEqual({ step: "idle" });
    expect(await device.held.scope("entry-1", "remembered").list()).toHaveLength(0);
    expect(host.asked).toHaveLength(1);
  });

  it("takes a sign-in up again after the page was left or the App restarted, and reads back one whose answer was lost, never sending it again", async () => {
    const host = new Host();
    const device = new Device();
    host.lose = true;
    const page = await opened(device, host);
    void page.start();
    await until(() => page.snapshot().asked.step !== "sending" && page.snapshot().asked.step !== "idle");
    expect(["unknown", "accepted"]).toContain(page.snapshot().asked.step);
    void page.checkAsked();
    await until(() => page.snapshot().asked.step === "accepted");
    page.leave();

    // Shown again (the App restarted): the same request taken up, not a second one.
    host.lose = false;
    const again = await opened(device, host);
    await until(() => again.snapshot().asked.step === "accepted");
    expect(host.asked).toHaveLength(1);
    host.move("op1", { state: "failed", phase: "done", error: { code: "sign_in_denied", message: "declined" }, result: { cleanup: { key: "not_needed", session: "not_needed", home: "confirmed" } } });
    await until(() => again.snapshot().asked.step === "ended");
    expect(signInEnded(again.snapshot().asked)).toMatchObject({ state: "failed", code: "sign_in_denied" });
  });

  it("stops tracking a sign-in no reading can tell only as asked, keeping it unknown, then reads the Host's credentials before a new action", async () => {
    const host = new Host();
    const device = new Device();
    host.lose = true;
    host.forgotten = true;
    const page = await opened(device, host);
    void page.start();
    await until(() => page.snapshot().asked.step === "unknown");
    void page.checkAsked();
    await until(() => (page.snapshot().asked as { final?: boolean }).final === true);

    // Stopped as confirmed: its unknown result kept first, then let go; nothing sent.
    await page.stopTracking();
    expect(page.snapshot()).toMatchObject({ asked: { step: "idle" }, stopped: { names: Object.values(FILLS) }, kept: true });
    expect(host.asked).toHaveLength(1);

    // Shown again (the App restarted): still stopped, the Host read only as asked.
    const again = await opened(device, host);
    await until(() => again.snapshot().stopped !== null);
    host.credentials = [{ name: "LIVEKIT_URL", source: "stored", stored: true }];
    await again.readCurrent();
    expect(again.snapshot().current).toEqual({ state: "read", complete: false });
    host.credentials = Object.values(FILLS).map((name) => ({ name, source: "stored", stored: true }));
    await again.readCurrent();
    expect(again.snapshot().current).toEqual({ state: "read", complete: true });

    // A new action confirmed: the record let go here, then connecting is offered again.
    expect(await again.newAction()).toBe(true);
    expect(again.snapshot()).toMatchObject({ stopped: null, current: { state: "none" } });
    const third = await opened(device, host);
    await until(() => third.snapshot().offer.state === "read");
    expect(third.snapshot().stopped).toBeNull();
  });

  it("is refused before anything ran as the Host stops, cancels as asked, and cleans up or lets go what earlier sign-ins left", async () => {
    const host = new Host();
    const device = new Device();
    const page = await opened(device, host);
    host.stopping = true; // Read first; the sign-in then refused as the Host stops
    void page.start();
    await until(() => page.snapshot().asked.step !== "idle" && page.snapshot().asked.step !== "sending");
    expect(page.snapshot().asked).toMatchObject({ step: "refused", code: "host_stopping" });
    expect(page.snapshot().asked).toMatchObject({ code: "host_stopping" });
    await page.done();
    host.stopping = false;
    await page.read(); // Let go: what the Host offers read again first
    void page.start();
    await until(() => page.snapshot().asked.step === "accepted");
    expect(await page.cancel()).toBe(true);
    const asked = page.snapshot().asked as { readonly operation: OperationView };
    host.move(asked.operation.id, { state: "canceled", phase: "done", error: { code: "canceled", message: "Canceled" }, result: { cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } });
    await until(() => page.snapshot().asked.step === "ended");
    expect(signInEnded(page.snapshot().asked)?.state).toBe("canceled");
    await page.done();
    await until(() => page.snapshot().offer.state === "read");

    void page.cleanUp(["0123456789abcdef"]);
    await until(() => host.asked.length === 2); // The refused one never reached the Host
    expect(host.asked.at(-1)).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: ["0123456789abcdef"] } });
  });
});
