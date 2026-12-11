import type { KeyValueStore } from "../../platform/storage";

/** The App's interface language as chosen: the system's, or one of the App's own. */
export type LanguageChoice = "system" | "zh-Hans" | "en";

/** Where saving the language shown stands: saved; saving; checking (reading back what was
 * saved); failed (read back: still the earlier one); unknown (it could not be told). */
export type SaveState = "saved" | "saving" | "checking" | "failed" | "unknown";

export interface PreferencesSnapshot {
  /** Whether what was saved has been read (the App shows nothing before). */
  readonly loaded: boolean;
  /** The language chosen, applied at once. */
  readonly language: LanguageChoice;
  /** The one last known saved on this device. */
  readonly saved: LanguageChoice;
  readonly save: SaveState;
}

export type BorrowedPreferences = Pick<AppPreferences, "snapshot" | "subscribe" | "choose" | "retry" | "check">;

const KEY = "alphaavatar.preferences";
const CHOICES: ReadonlySet<string> = new Set<LanguageChoice>(["system", "zh-Hans", "en"]);

/** What a saved record holds; nothing saved (or a record this App cannot read): the system's. */
function choiceOf(text: string | null): LanguageChoice {
  if (text === null) return "system";
  try {
    const language = (JSON.parse(text) as { language?: unknown }).language;
    return typeof language === "string" && CHOICES.has(language) ? (language as LanguageChoice) : "system";
  } catch {
    return "system";
  }
}

/**
 * This App's own preferences on this device (Figma S01–S07): its interface language, for now.
 * Never a Host's, an Avatar's or another device's. A choice applies at once (`language`) and is
 * saved apart (`save`, `saved`): saves are written in order, so the last choice is the one that
 * stands, and only the last one's outcome is shown. A save that fails is read back, so that
 * "not saved" is said only when the earlier choice is still there; when even that cannot be
 * read, the outcome is unknown, and checking (`check`) reads it again: nothing is chosen again.
 */
export class AppPreferences {
  readonly #records: KeyValueStore;
  readonly #listeners = new Set<() => void>();

  #snapshot: PreferencesSnapshot = { loaded: false, language: "system", saved: "system", save: "saved" };
  #loading: Promise<void> | null = null;
  // The writes, one after another; and the latest save or check asked for.
  #writes: Promise<unknown> = Promise.resolve();
  #attempt = 0;

  constructor({ records }: { readonly records: KeyValueStore }) {
    this.#records = records;
  }

  snapshot = (): PreferencesSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(next: Partial<PreferencesSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...next };
    this.#listeners.forEach((listener) => listener());
  }

  async #read(): Promise<LanguageChoice> {
    return choiceOf(await this.#records.get(KEY));
  }

  /** Read back, once the writes asked for are done, what is saved: the language shown, saved;
   * another, not saved; nothing read, unknown. */
  async #check(attempt: number): Promise<void> {
    this.#set({ save: "checking" });
    try {
      const saved = await this.#writes.then(() => this.#read());
      if (attempt === this.#attempt) this.#set({ saved, save: saved === this.#snapshot.language ? "saved" : "failed" });
    } catch {
      if (attempt === this.#attempt) this.#set({ save: "unknown" });
    }
  }

  #save(): void {
    const attempt = ++this.#attempt;
    const { language } = this.#snapshot;
    this.#set({ save: "saving" });
    const write = () => this.#records.set(KEY, JSON.stringify({ language }));
    const written = this.#writes.then(write, write);
    this.#writes = written.catch(() => undefined);
    written.then(
      () => {
        if (attempt === this.#attempt) this.#set({ saved: language, save: "saved" });
      },
      () => {
        if (attempt === this.#attempt) void this.#check(attempt);
      },
    );
  }

  /** Read what is saved (loading again waits for the same read). Unreadable, the App follows the
   * system, and whether anything is saved is unknown. */
  load(): Promise<void> {
    this.#loading ??= this.#read().then(
      (saved) => this.#set({ loaded: true, language: saved, saved, save: "saved" }),
      () => this.#set({ loaded: true, save: "unknown" }),
    );
    return this.#loading;
  }

  /** Show `language` now, and save it. */
  choose = (language: LanguageChoice): void => {
    if (language === this.#snapshot.language && this.#snapshot.save === "saved") return;
    this.#set({ language });
    this.#save();
  };

  /** Save again the language shown (a save that failed). */
  retry = (): void => {
    this.#save();
  };

  /** Read back whether the language shown was saved (an outcome unknown). */
  check = (): void => {
    void this.#check(++this.#attempt);
  };
}
