/**
 * What this device found when it tried a Host's routes from outside (remote access, log §110):
 * each attempt's route, the network it was made on, this device, whether it reached the Host
 * (its identity proved over that very connection) and when; kept on this device, a few per Host,
 * apart from any page. Never the Host's word: a route the Host publishes, a mapping it holds or
 * an outside address it read is a candidate only.
 *
 * Only an attempt made over cellular counts as one from outside: on Wi-Fi or a wired network the
 * device may share the Host's network (a gateway can loop an outside address back to it), so
 * reaching a route there says nothing of the Internet. Verified holds for a day, and for the
 * routes the Host still publishes: after either, it is history (`stale`), never current.
 */
import { z } from "zod";

import type { StorageLock } from "../../../../../platform/storage/lock";
import { StorageError, type KeyValueStore } from "../../../../../platform/storage/types";
import type { NetworkKind } from "../../../../../platform/network";

const KEY = "alphaavatar.reach";
/** Attempts kept per Host: the latest checks'. */
const KEPT = 24;
/** How long an outside verification is current. */
export const FRESH_MS = 24 * 60 * 60 * 1000;

export interface Evidence {
  /** The check it was part of: one press of Check connection, every route at once. */
  readonly check: string;
  readonly route: string;
  readonly network: NetworkKind;
  /** This device, as it names itself to Hosts. */
  readonly device: string;
  readonly result: "reached" | "failed";
  readonly at: number;
  /** A failure's kind (`timeout`, `network`, `untrusted`, `identity`, ...). */
  readonly problem: string | null;
}

const evidenceSchema = z.strictObject({
  check: z.string(),
  route: z.string(),
  network: z.enum(["wifi", "wired", "cellular", "none", "unknown"]),
  device: z.string(),
  result: z.enum(["reached", "failed"]),
  at: z.number(),
  problem: z.string().nullable(),
});
const storedSchema = z.strictObject({ version: z.literal(1), hosts: z.record(z.string(), z.array(evidenceSchema)) });
type Stored = z.infer<typeof storedSchema>;

/** Whether the Host is verified reachable from outside, as this device's evidence says now:
 * `verified` (the latest outside check reached it, within a day, over a route it still
 * publishes), `stale` (that verification is old, or its route withdrawn: history only),
 * `failed` (the latest outside check reached no route), or `unknown` (no outside check: none at
 * all, or only checks over a network that may be the Host's own). */
export type Outside =
  | { readonly state: "verified"; readonly evidence: Evidence }
  | { readonly state: "stale"; readonly evidence: Evidence; readonly why: "old" | "withdrawn" }
  | { readonly state: "failed"; readonly evidence: Evidence }
  | { readonly state: "unknown"; readonly why: "never" | "not_outside"; readonly last: Evidence | null };

/** The latest outside check (over cellular) that reached the Host, and the latest whose routes
 * all failed: two facts, each with its own time, neither standing for the other. A failure
 * after a success does not undo that success's history, and a success is never inferred from
 * a failure's record. */
export interface OutsideHistory {
  readonly reached: Evidence | null;
  readonly failed: Evidence | null;
}

export function outsideHistory(evidence: readonly Evidence[]): OutsideHistory {
  const cellular = evidence.filter((one) => one.network === "cellular");
  const reached = cellular.filter((one) => one.result === "reached").sort((a, b) => b.at - a.at)[0] ?? null;
  const checks = new Map<string, Evidence[]>();
  for (const one of cellular) checks.set(one.check, [...(checks.get(one.check) ?? []), one]);
  const failedChecks = [...checks.values()].filter((tried) => tried.every((one) => one.result === "failed"));
  const failed = failedChecks.map((tried) => [...tried].sort((a, b) => b.at - a.at)[0]!).sort((a, b) => b.at - a.at)[0] ?? null;
  return { reached, failed };
}

/** What `evidence` says of the Host from outside at `now`, its routes published now `routes`. */
export function outside(evidence: readonly Evidence[], routes: readonly string[], now: number): Outside {
  const cellular = evidence.filter((one) => one.network === "cellular");
  const newest = [...evidence].sort((a, b) => b.at - a.at)[0] ?? null;
  if (cellular.length === 0) return { state: "unknown", why: newest === null ? "never" : "not_outside", last: newest };

  // The latest outside check, as a whole: reached when any of its routes was.
  const latest = [...cellular].sort((a, b) => b.at - a.at)[0]!;
  const ofCheck = cellular.filter((one) => one.check === latest.check);
  const reached = ofCheck.filter((one) => one.result === "reached").sort((a, b) => b.at - a.at)[0];
  if (reached === undefined) return { state: "failed", evidence: latest };
  if (!routes.includes(reached.route)) return { state: "stale", evidence: reached, why: "withdrawn" };
  if (now - reached.at >= FRESH_MS) return { state: "stale", evidence: reached, why: "old" };
  return { state: "verified", evidence: reached };
}

/** The evidence of every Host, kept on this device. */
export class ReachEvidence {
  readonly #records: KeyValueStore;
  readonly #lock: StorageLock;

  constructor({ records, lock }: { readonly records: KeyValueStore; readonly lock: StorageLock }) {
    this.#records = records;
    this.#lock = lock;
  }

  async #read(): Promise<Stored> {
    const text = await this.#records.get(KEY);
    if (text === null) return { version: 1, hosts: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new StorageError("corrupt", "The connection checks kept for Hosts cannot be read");
    }
    const checked = storedSchema.safeParse(parsed);
    if (!checked.success) throw new StorageError("corrupt", "The connection checks kept for Hosts are not in a known form");
    return checked.data;
  }

  /** What was found of Host `hostId`, oldest first. */
  async of(hostId: string): Promise<readonly Evidence[]> {
    return (await this.#read()).hosts[hostId] ?? [];
  }

  /** Keep `found` of Host `hostId`, with the latest before it: what it keeps after. */
  record(hostId: string, found: readonly Evidence[]): Promise<readonly Evidence[]> {
    return this.#lock(async () => {
      const stored = await this.#read();
      const kept = [...(stored.hosts[hostId] ?? []), ...found].sort((a, b) => a.at - b.at).slice(-KEPT);
      await this.#records.set(KEY, JSON.stringify({ version: 1, hosts: { ...stored.hosts, [hostId]: kept } }));
      return kept;
    });
  }

  /** Forget what was found of `hostId` (it was forgotten here). */
  forget(hostId: string): Promise<void> {
    return this.#lock(async () => {
      const stored = await this.#read();
      if (!(hostId in stored.hosts)) return;
      const hosts = { ...stored.hosts };
      delete hosts[hostId];
      await this.#records.set(KEY, JSON.stringify({ version: 1, hosts }));
    });
  }
}
