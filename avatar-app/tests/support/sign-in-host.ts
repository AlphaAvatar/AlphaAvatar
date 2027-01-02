/**
 * The Host as the sign-in page sees it (`credentials.sign_ins`, its operations, its step and
 * choice), moving as a test says, and this device's stores behind the production controller
 * (`CredentialSignIn`): what the controller tests and the page's wiring tests both drive. Nothing
 * here reaches LiveKit; every value is synthetic.
 */
import { createHash } from "node:crypto";

import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type Journal, type OperationRequestAnswer, type OperationView, type SetupForm, type SignInStep, type SignIns } from "../../src/protocol";
import type { HostClient, OperationAsk } from "../../src/services/hosts/host/connection/host-client";
import { HeldOperations } from "../../src/services/hosts/host/operations/held-operations";
import { HostOperations } from "../../src/services/hosts/host/operations/host-operations";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { CredentialSignIn } from "../../src/services/hosts/host/setup/credentials/credential-sign-in";
import { MemoryRecords, MemorySecrets } from "./stores";

export const HOST = "a".repeat(32);
const READING: Journal = { epoch: "e1", sequence: 3, forgotten_through: 0 };
const sha256 = async (text: string) => createHash("sha256").update(text).digest("hex");
export const FILLS = { url: "LIVEKIT_URL", api_key: "LIVEKIT_API_KEY", api_secret: "LIVEKIT_API_SECRET" };
export const METHOD = { method: "livekit_cloud", name: "LiveKit Cloud", fills: FILLS, key_kind: "personal" as const, version: "3.0.2", available: true, reason: null };

/** A credential the bundle reads: one a sign-in fills (`role`), read by its session backend; else a
 * model service's, read by the conversation loop. */
export function need(name: string, role: string | null): SetupForm["needs"][number] {
  const filled = role !== null;
  const sign_in = filled ? { method: "livekit_cloud", role, name: "LiveKit Cloud" } : null;
  return { name, purpose: filled ? "sessions" : "loop", service: filled ? "LiveKit" : "OpenAI", readers: [filled ? "host.rtc.backend" : "loop.plugin"], secret: true, required: true, source: null, state: "unset", stored: false, sign_in };
}

/** The parts reading those credentials, as a form names them. */
const SHOWN = (en: string, zh: string, use: string, useZh: string) => ({ title: { en, zh }, purpose: {}, use: { en: use, zh: useZh } });
export const PARTS: SetupForm["parts"] = [
  { location: "host.rtc.backend", title: "Session transport", shown: SHOWN("Session transport", "会话传输", "calls", "通话"), module: "host.rtc", default: "livekit", optional: false, offered: [], value: "livekit" },
  { location: "loop.plugin", title: "Conversation loop", shown: SHOWN("Conversation loop", "对话循环", "conversation", "对话"), module: "loop", default: "realtime", optional: false, offered: [], value: "realtime" },
];

export function view(id: string, change: Partial<OperationView> = {}): OperationView {
  return {
    id,
    kind: "credentials.sign_in",
    target: { method: "livekit_cloud", set: Object.values(FILLS).sort() },
    state: "running",
    phase: "preparing",
    progress: null, checks: null,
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

/** The Host: what it offers, its operations moving as a test says, its step and choice. */
export class SignInHost {
  offered: SignIns = { methods: [METHOD], pending: [] };
  needs: SetupForm["needs"] = [need("LIVEKIT_URL", "url"), need("LIVEKIT_API_KEY", "api_key"), need("LIVEKIT_API_SECRET", "api_secret"), need("OPENAI_API_KEY", null)];
  readonly asked: OperationAsk[] = [];
  readonly chosen: string[] = [];
  readonly views = new Map<string, OperationView>();
  readonly steps = new Map<string, SignInStep>();
  /** Stopping or restarting: the connection refuses every call before sending it. */
  stopping = false;
  /** Not reached: every call fails unanswered, each one noted by what it asked (`unreached`). */
  offline = false;
  readonly unreached: string[] = [];
  lose = false;
  /** Sent and lost before it arrived: no trace of it on the Host (each try counted in `tries`). */
  drop = false;
  tries = 0;
  /** The operation each request ID arrived as. */
  readonly keys = new Map<string, string>();
  /** The Host's record moved past the request: no reading can tell whether it ran. */
  forgotten = false;
  credentials: { name: string; source: string | null; stored: boolean }[] = [];
  /** While set, what the Host offers is answered only once it is released (a slow reading). */
  holdOffer: Promise<void> | null = null;
  #waiters: (() => void)[] = [];

  move(id: string, change: Partial<OperationView>): void {
    const before = this.views.get(id)!;
    this.views.set(id, { ...before, ...change, revision: before.revision + 1 });
    for (const waiter of this.#waiters.splice(0)) waiter();
  }

  /** The newest operation asked, as the Host holds it now. */
  last(): OperationView {
    return [...this.views.values()].at(-1)!;
  }

  client(): HostClient {
    return {
      signIns: async () => {
        await this.holdOffer;
        return this.offered;
      },
      setupForm: async () => ({ needs: this.needs, parts: PARTS }) as unknown as SetupForm,
      operations: async () => ({ operations: [], journal: READING }),
      startOperation: async (ask: OperationAsk, key: string) => {
        this.tries += 1;
        if (this.drop) throw new TypeError("network"); // Lost on its way: never arrived
        this.asked.push(ask);
        const id = `op${this.asked.length}`;
        this.keys.set(key, id);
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
        const id = this.keys.get(key);
        const found = id === undefined ? undefined : this.views.get(id);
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
/** Where this device keeps a change whose result stayed unknown (`SetupDrafts.stopped`). */
const STOPPED = "alphaavatar.stopped.";

/** This device: what it keeps of requests asked (`held`) and of sign-ins stopped unknown. */
export class SignInDevice {
  readonly records = new MemoryRecords();
  readonly secrets = new MemorySecrets();
  readonly held = new HeldOperations({ records: this.records, secrets: this.secrets, lock: runtimeLock(`sign-in-${(locks += 1)}`), sha256 });
  readonly drafts = new SetupDrafts({ secrets: this.secrets });

  /** The production controller of the sign-in page, over `host` (`method` null: the one the
   * bundle's credentials name, as a Setup's credentials step holds it). */
  /** The sign-in on `host`; `reading`, where given, is awaited after each reading of this
   * device's record of sign-ins stopped unknown, before it answers (a slow reading). */
  page(host: SignInHost, method: string | null = "livekit_cloud", reading?: () => Promise<void>, from: "setup" | "credentials" = "setup"): CredentialSignIn {
    const client = host.client();
    const unreached = new Proxy(client, {
      get: (_, name) => () => {
        host.unreached.push(String(name));
        return Promise.reject(new TypeError("network"));
      },
    });
    const operate = <T>(work: (client: HostClient, signal: AbortSignal) => Promise<T>, signal: AbortSignal) =>
      signal.aborted
        ? Promise.reject(signal.reason)
        : host.stopping
          ? Promise.reject(new HostError("host_stopping", "stopping", { status: 503, code: "host_stopping" }))
          : work(host.offline ? unreached : client, signal);
    const operations = new HostOperations({ operate }, this.held.scope("entry-1", "remembered"), { sha256 });
    const kept = this.drafts.stopped("entry-1", "remembered");
    const stopped = reading === undefined ? kept : { get: async (what: string) => kept.get(what).then(async (found) => (await reading(), found)), put: (what: string, change: Parameters<typeof kept.put>[1]) => kept.put(what, change) };
    return new CredentialSignIn({ port: { operate }, operations, stopped, bundle: "studio", from, method, hostId: () => HOST, ended: () => undefined });
  }

  /** The record this device keeps of a sign-in stopped unknown, made unreadable (corrupt). */
  async corruptHistory(): Promise<void> {
    await this.drafts.stopped("entry-1", "remembered").put("sign_in", { names: Object.values(FILLS), at: 1 });
    const name = [...this.secrets.values.keys()].find((key) => key.startsWith(STOPPED))!;
    this.secrets.values.set(name, { ...this.secrets.values.get(name)!, value: "{not json" });
  }

  /** That record removed, as a person clearing it by hand would. */
  async clearHistory(): Promise<void> {
    for (const key of [...this.secrets.values.keys()]) if (key.startsWith(STOPPED)) this.secrets.values.delete(key);
  }
}

export async function until(test: () => boolean): Promise<void> {
  for (let tries = 0; !test() && tries < 400; tries += 1) await new Promise((done) => setTimeout(done, 0));
  if (!test()) throw new Error("not reached: " + test.toString());
}
