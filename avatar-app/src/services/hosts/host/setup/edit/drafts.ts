/**
 * Setup's drafts on this device, one per saved Host and bundle, kept apart from any page: a page
 * left, the App restarted or a tab closed keeps one until it is sent and saved, or discarded by
 * the person. A draft may hold what a person typed where a credential's name goes, so it is kept
 * as a secret (`SecretStore`), as the Host's own credential is, never in plain text; one read back
 * in no known form is said so (`StorageError`, `corrupt`), never taken for none.
 */
import { z } from "zod";

import { StorageError, secretName, type SecretPersistence, type SecretStore } from "../../../../../platform/storage/types";
import type { Draft } from "./draft";

const PREFIX = "alphaavatar.draft."; // + the scope + "." + the bundle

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

export class SetupDrafts {
  readonly #secrets: SecretStore;

  constructor({ secrets }: { readonly secrets: SecretStore }) {
    this.#secrets = secrets;
  }

  /** The drafts of `scope`, kept as `persistence` (the Host's own credential's), or as the
   * platform keeps secrets when it keeps none so. */
  scope(scope: string, persistence: SecretPersistence): ScopedDrafts {
    const kept = this.#secrets.persistences.includes(persistence) ? persistence : this.#secrets.persistences[0]!;
    const prefix = `${PREFIX}${scope}.`;
    const name = (bundle: string) => secretName(`${prefix}${bundle}`);
    return {
      get: async (bundle) => {
        const text = await this.#secrets.get(name(bundle));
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
      put: (draft) => this.#secrets.set(name(draft.bundle), JSON.stringify({ version: 1, draft }), kept),
      remove: (bundle) => this.#secrets.delete(name(bundle)),
      bundles: async () => (await this.#secrets.names()).filter((one) => one.startsWith(prefix)).map((one) => one.slice(prefix.length)),
    };
  }
}
