/**
 * Setup's drafts on this device, one per saved Host and bundle, and the text of a file edited and
 * not yet saved, one per saved Host and file, kept apart from any page: a page
 * left, the App restarted or a tab closed keeps one until it is sent and saved, or discarded by
 * the person. A draft may hold what a person typed where a credential's name goes, so it is kept
 * as a secret (`SecretStore`), as the Host's own credential is, never in plain text; one read back
 * in no known form is said so (`StorageError`, `corrupt`), never taken for none.
 *
 * One draft's writes, removals and readings run one at a time, in the order asked, whichever
 * page asks them: a later change is never overwritten by an earlier write finishing late, a
 * draft discarded or saved is never written back by a write asked before, and a page opened
 * again reads what the last of them left.
 */
import { z } from "zod";

import { checkReasonSchema, checkStateSchema, type CheckItem } from "../../../../../protocol";

import { StorageError, secretName, type SecretPersistence, type SecretStore } from "../../../../../platform/storage/types";
import type { TextEdit } from "../file/original-file";
import type { Draft } from "./draft";

const PREFIX = "alphaavatar.draft."; // + the scope + "." + the bundle
const EDIT = "alphaavatar.edit."; // + the scope + "." + the file's kind and name
const STOPPED = "alphaavatar.stopped."; // + the scope + "." + what was written: a change whose result stayed unknown
const FLOW = "alphaavatar.flow."; // + the scope + "." + the bundle: a Setup under way

const change = z.strictObject({ path: z.array(z.string()), value: z.unknown(), remove: z.boolean(), base: z.unknown() });
const profile = z.strictObject({ section: z.string(), name: z.string().nullable(), revision: z.string().nullable(), base: z.string() });
const draftSchema = z.strictObject({
  bundle: z.string(),
  revisions: z.record(z.string(), z.string()),
  changes: z.array(change),
  profiles: z.array(profile),
  conflicts: z.array(z.strictObject({ path: z.array(z.string()), mine: change, theirs: z.unknown() })),
  profileConflicts: z.array(z.strictObject({ section: z.string(), mine: profile, theirs: z.string() })),
  at: z.number(),
});
const storedSchema = z.strictObject({ version: z.literal(1), draft: draftSchema });
const fileText = z.strictObject({ revision: z.string(), text: z.string() });
const editSchema = z.strictObject({ version: z.literal(1), file: z.string(), edit: z.strictObject({ text: z.string(), base: fileText }) });
const stoppedSchema = z.strictObject({
  version: z.literal(1),
  names: z.array(z.string()),
  at: z.number(),
  records: z.array(z.strictObject({ operation: z.string(), project: z.string().nullable() })).optional(),
});
const flowSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  bundle: z.string(),
  origin: z.enum(["new", "existing"]),
  stage: z.enum(["parts", "install", "capabilities", "models", "credentials", "check", "restart", "start"]),
  checked: z
    .strictObject({
      key: z.string(),
      files: z.record(z.string(), z.string()),
      reached: z.strictObject({ passed: z.number().int(), total: z.number().int() }).nullable().default(null),
      results: z.array(z.strictObject({ scope: z.enum(["configuration", "models"]), state: checkStateSchema, reason: checkReasonSchema.nullable(), detail: z.string().nullable() })).nullable().default(null),
    })
    .nullable(),
  stopped: z.strictObject({ at: z.number() }).nullable(),
  enabling: z.enum(["asked", "unknown", "stopped"]).nullable().default(null),
  startStopped: z.strictObject({ at: z.number() }).nullable().default(null),
  started: z.strictObject({ at: z.number() }).nullable().default(null),
  lastCheck: z.strictObject({ files: z.record(z.string(), z.string()), environment: z.string().nullable(), checks: z.array(z.string()) }).nullable().default(null),
  at: z.number(),
});
const flowStored = z.strictObject({ version: z.literal(1), flow: flowSchema });

/** The drafts of one scope (a saved Host's entry), as a page uses them. */
export interface ScopedDrafts {
  /** The draft of `bundle` (null: none). */
  get(bundle: string): Promise<Draft | null>;
  /** Kept, in place of the one before. */
  put(draft: Draft): Promise<void>;
  /** Discarded (or sent and saved). */
  remove(bundle: string): Promise<void>;
  /** The bundles a draft is kept for. */
  bundles(): Promise<readonly string[]>;
}

/** `file` as a secret's name can hold it: each other character `_` and its code (`/`: `_2f`). */
function encoded(file: string): string {
  return file.replace(/[^A-Za-z0-9.-]/g, (character) => `_${character.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

/** The texts edited and not saved of one scope (a saved Host's entry), by file (its kind and
 * name, `profiles/alpha/...`), as a page uses them. */
export interface ScopedEdits {
  get(file: string): Promise<TextEdit | null>;
  /** Kept, in place of the one before; null: none kept. */
  put(file: string, edit: TextEdit | null): Promise<void>;
}

/** A change of one scope's whose result stayed unknown when its tracking was stopped: the names
 * it wrote, when it was stopped. Kept until the person makes a new change of it, so the page can
 * still say its result is unknown. */
export interface StoppedChange {
  readonly names: readonly string[];
  readonly at: number;
  /** The records an earlier operation let go (follow-up stopped), their results unknown: what is
   * named where that unknown is shown again. */
  readonly records?: readonly { readonly operation: string; readonly project: string | null }[];
}

/** What one scope keeps of the changes it stopped tracking, by what they wrote (`credentials`). */
export interface ScopedStopped {
  get(what: string): Promise<StoppedChange | null>;
  put(what: string, stopped: StoppedChange | null): Promise<void>;
}

/** Where a Setup under way stands: one of its five steps (its `parts`, their `install`, its
 * `capabilities` and the local inference they need, its `models`, its `credentials`), then the
 * `check` that enables it, the Host's `restart` its installation needs, and the Avatar's
 * `start`. */
export type FlowStage = "parts" | "install" | "capabilities" | "models" | "credentials" | "check" | "restart" | "start";

/** The five steps of a Setup, in order: what a step's page counts ("Step 2 of 5"). */
export const SETUP_STEPS: readonly FlowStage[] = ["parts", "install", "capabilities", "models", "credentials"];

/** Every stage of a Setup, in order. */
export const FLOW_STAGES: readonly FlowStage[] = [...SETUP_STEPS, "check", "restart", "start"];

/** A Setup under way on this device, one per saved Host and bundle, kept until it is finished
 * or the person drops it: a page left, the App restarted or the Host restarted, it goes on where
 * it stood. Its check is the one asked under its `id` (`HeldOperation.purpose`), and only a check
 * of its own that passed (`checked`: that request, and each file's revision as the check read
 * it) can enable it; `stopped`, a check of its own stopped tracking with its result unknown;
 * `enabling`, a request to make it the default written down before it is sent (`asked`), one
 * whose answer was lost (`unknown`), kept until the Host's default is read as this bundle or the
 * person stops tracking it, and then one whose result stays unknown, no longer tracked (`stopped`,
 * kept until the Host's default is read as this bundle, or the Setup ends). */
export interface SetupFlow {
  readonly id: string;
  readonly bundle: string;
  /** Created by this Setup, or an existing bundle set up further (features added). */
  readonly origin: "new" | "existing";
  readonly stage: FlowStage;
  /** Its own check that passed: its request, each file as it read them, how many of the services
   * its parts reach answered (null: none declared, or not asked), and how its configuration and
   * models checks ended (null: not kept, by a record made before they were). */
  readonly checked: { readonly key: string; readonly files: Readonly<Record<string, string>>; readonly reached: Reached | null; readonly results: readonly CheckResult[] | null } | null;
  readonly stopped: { readonly at: number } | null;
  readonly enabling: "asked" | "unknown" | "stopped" | null;
  /** The Avatar's start this Setup asked, its tracking stopped as the person confirmed with its
   * result unknown: kept, and said, until a new start is asked over a Host read not running it. */
  readonly startStopped: { readonly at: number } | null;
  /** The Avatar's start this Setup asked succeeded, as the Host said it: kept before its request
   * is let go, the only evidence of it then, so the Setup is finished whatever happens after (the
   * Avatar stopped later included) and never offers a start again; only this record is left to
   * let go, done again as asked. */
  readonly started: { readonly at: number } | null;
  /** What its last check that ended read, for the next to keep the parts' checks it passed
   * where nothing they read changed: each file's revision, the environment installed, and those
   * checks (null: none ended, or what it read not known). */
  readonly lastCheck: { readonly files: Readonly<Record<string, string>>; readonly environment: string | null; readonly checks: readonly string[] } | null;
  readonly at: number;
}

/** How one check of a Setup's own check that passed ended, kept with it: its configuration's or
 * its models and packages', as the Host reported it. */
export type CheckResult = Pick<CheckItem, "state" | "reason" | "detail"> & { readonly scope: "configuration" | "models" };

/** How many of the services a check reached answered, of how many its parts reach. */
export interface Reached {
  readonly passed: number;
  readonly total: number;
}

/** The Setups under way of one scope (a saved Host's entry), by bundle. */
export interface ScopedFlows {
  get(bundle: string): Promise<SetupFlow | null>;
  /** Kept, in place of the one before; null: finished or dropped. */
  put(bundle: string, flow: SetupFlow | null): Promise<void>;
  /** Every one kept, newest first; one in no known form is left out (it is read alone). */
  list(): Promise<readonly SetupFlow[]>;
}

export class SetupDrafts {
  readonly #secrets: SecretStore;
  /** What was last asked of each draft, by its secret's name: the next waits for it. */
  readonly #pending = new Map<string, Promise<void>>();

  constructor({ secrets }: { readonly secrets: SecretStore }) {
    this.#secrets = secrets;
  }

  /** `work` on the draft `name`, once everything asked of it before has settled. */
  #serial<T>(name: string, work: () => Promise<T>): Promise<T> {
    const before = this.#pending.get(name) ?? Promise.resolve();
    const run = before.then(work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.#pending.set(name, settled);
    void settled.then(() => {
      if (this.#pending.get(name) === settled) this.#pending.delete(name);
    });
    return run;
  }

  /** The drafts of `scope`, kept as `persistence` (the Host's own credential's), or as the
   * platform keeps secrets when it keeps none so. */
  scope(scope: string, persistence: SecretPersistence): ScopedDrafts {
    const kept = this.#secrets.persistences.includes(persistence) ? persistence : this.#secrets.persistences[0]!;
    const prefix = `${PREFIX}${scope}.`;
    const name = (bundle: string) => secretName(`${prefix}${bundle}`);
    return {
      get: async (bundle) => {
        const text = await this.#serial(name(bundle), () => this.#secrets.get(name(bundle)));
        if (text === null) return null;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new StorageError("corrupt", "A Setup draft kept on this device cannot be read");
        }
        const checked = storedSchema.safeParse(parsed);
        if (!checked.success || checked.data.draft.bundle !== bundle) throw new StorageError("corrupt", "A Setup draft kept on this device is not in a known form");
        return checked.data.draft as Draft;
      },
      put: (draft) => this.#serial(name(draft.bundle), () => this.#secrets.set(name(draft.bundle), JSON.stringify({ version: 1, draft }), kept)),
      remove: (bundle) => this.#serial(name(bundle), () => this.#secrets.delete(name(bundle))),
      bundles: async () => {
        await Promise.all([...this.#pending.values()]);
        return (await this.#secrets.names()).filter((one) => one.startsWith(prefix)).map((one) => one.slice(prefix.length));
      },
    };
  }

  /** The changes of `scope` stopped tracking with their result unknown, kept as its drafts are. */
  stopped(scope: string, persistence: SecretPersistence): ScopedStopped {
    const kept = this.#secrets.persistences.includes(persistence) ? persistence : this.#secrets.persistences[0]!;
    const name = (what: string) => secretName(`${STOPPED}${scope}.${encoded(what)}`);
    return {
      get: async (what) => {
        const text = await this.#serial(name(what), () => this.#secrets.get(name(what)));
        if (text === null) return null;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new StorageError("corrupt", "A change kept on this device cannot be read");
        }
        const checked = stoppedSchema.safeParse(parsed);
        if (!checked.success) throw new StorageError("corrupt", "A change kept on this device is not in a known form");
        return { names: checked.data.names, at: checked.data.at, ...(checked.data.records === undefined ? {} : { records: checked.data.records }) };
      },
      put: (what, stopped) => this.#serial(name(what), () => (stopped === null ? this.#secrets.delete(name(what)) : this.#secrets.set(name(what), JSON.stringify({ version: 1, ...stopped }), kept))),
    };
  }

  /** The Setups under way of `scope`, kept as its drafts are. */
  flows(scope: string, persistence: SecretPersistence): ScopedFlows {
    const kept = this.#secrets.persistences.includes(persistence) ? persistence : this.#secrets.persistences[0]!;
    const prefix = `${FLOW}${scope}.`;
    const name = (bundle: string) => secretName(`${prefix}${encoded(bundle)}`);
    const parse = (text: string, bundle: string | null): SetupFlow => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new StorageError("corrupt", "A Setup kept on this device cannot be read");
      }
      const checked = flowStored.safeParse(parsed);
      if (!checked.success || (bundle !== null && checked.data.flow.bundle !== bundle)) throw new StorageError("corrupt", "A Setup kept on this device is not in a known form");
      return checked.data.flow;
    };
    const get = async (bundle: string) => {
      const text = await this.#serial(name(bundle), () => this.#secrets.get(name(bundle)));
      return text === null ? null : parse(text, bundle);
    };
    const put = (bundle: string, flow: SetupFlow | null) => this.#serial(name(bundle), () => (flow === null ? this.#secrets.delete(name(bundle)) : this.#secrets.set(name(bundle), JSON.stringify({ version: 1, flow }), kept)));
    return {
      get,
      put,
      list: async () => {
        await Promise.all([...this.#pending.values()]);
        const names = (await this.#secrets.names()).filter((one) => one.startsWith(prefix));
        const found: SetupFlow[] = [];
        for (const one of names) {
          const text = await this.#secrets.get(one).catch(() => null);
          if (text === null) continue;
          try {
            found.push(parse(text, null));
          } catch {
            continue;
          }
        }
        return found.sort((a, b) => b.at - a.at);
      },
    };
  }

  /** The texts edited and not saved of `scope`, kept as its drafts are. */
  edits(scope: string, persistence: SecretPersistence): ScopedEdits {
    const kept = this.#secrets.persistences.includes(persistence) ? persistence : this.#secrets.persistences[0]!;
    const name = (file: string) => secretName(`${EDIT}${scope}.${encoded(file)}`);
    return {
      get: async (file) => {
        const text = await this.#serial(name(file), () => this.#secrets.get(name(file)));
        if (text === null) return null;
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new StorageError("corrupt", "A text edited and kept on this device cannot be read");
        }
        const checked = editSchema.safeParse(parsed);
        if (!checked.success || checked.data.file !== file) throw new StorageError("corrupt", "A text edited and kept on this device is not in a known form");
        return checked.data.edit;
      },
      put: (file, edit) => this.#serial(name(file), () => (edit === null ? this.#secrets.delete(name(file)) : this.#secrets.set(name(file), JSON.stringify({ version: 1, file, edit }), kept))),
    };
  }
}
