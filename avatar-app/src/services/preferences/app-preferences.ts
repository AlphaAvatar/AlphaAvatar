import type { KeyValueStore } from "../../platform/storage";

/** The App's interface language as chosen: the system's, or one of the App's own. */
export type LanguageChoice = "system" | "zh-Hans" | "en";

/** Where saving the preferences shown stands: saved; saving; checking (reading back what was
 * saved); failed (read back: still the earlier ones); unknown (it could not be told). */
export type SaveState = "saved" | "saving" | "checking" | "failed" | "unknown";

/** The App's own choices on this device: its interface language, and whether it reduces motion
 * and transparency of its own (as well as when the system asks). */
export interface Choices {
  readonly language: LanguageChoice;
  readonly reduceMotion: boolean;
  readonly reduceTransparency: boolean;
}

export interface PreferencesSnapshot extends Choices {
  /** Whether what was saved has been read (the App shows nothing before). */
  readonly loaded: boolean;
  /** The choices last known saved on this device (null: none known, the store could not be
   * read); the ones above are applied at once. */
  readonly saved: Choices | null;
  /** Where saving the record of all three stands: the last write's, whichever choice it was for. */
  readonly save: SaveState;
  /** Where saving each choice stands (`saveOf`): what a page says of that choice. */
  readonly saves: Readonly<Record<keyof Choices, SaveState>>;
}

/**
 * Where saving one choice stands. The three are written together, so a write that failed or is
 * not known says nothing of a choice it did not change: one that is the choice last known saved is
 * saved, whatever became of the record; one that differs stands where the record does (saving,
 * checking, not saved, not known). Nothing known saved (the store could not be read): as the
 * record.
 */
function saveOf(snapshot: Omit<PreferencesSnapshot, "saves">, what: keyof Choices): SaveState {
  return snapshot.saved !== null && snapshot[what] === snapshot.saved[what] ? "saved" : snapshot.save;
}

function savesOf(snapshot: Omit<PreferencesSnapshot, "saves">): PreferencesSnapshot["saves"] {
  return { language: saveOf(snapshot, "language"), reduceMotion: saveOf(snapshot, "reduceMotion"), reduceTransparency: saveOf(snapshot, "reduceTransparency") };
}

export type BorrowedPreferences = Pick<AppPreferences, "snapshot" | "subscribe" | "choose" | "reduce" | "retry" | "check">;

const KEY = "alphaavatar.preferences";
const LANGUAGES: ReadonlySet<string> = new Set<LanguageChoice>(["system", "zh-Hans", "en"]);
const NONE: Choices = { language: "system", reduceMotion: false, reduceTransparency: false };

/** What a saved record holds; nothing saved (or a record this App cannot read): the system's
 * language and no reduction of its own. A choice it cannot read is the same, the others kept. */
function choicesOf(text: string | null): Choices {
  if (text === null) return NONE;
  try {
    const { language, reduceMotion, reduceTransparency } = JSON.parse(text) as Record<string, unknown>;
    return {
      language: typeof language === "string" && LANGUAGES.has(language) ? (language as LanguageChoice) : "system",
      reduceMotion: reduceMotion === true,
      reduceTransparency: reduceTransparency === true,
    };
  } catch {
    return NONE;
  }
}

const sameChoices = (a: Choices, b: Choices) => a.language === b.language && a.reduceMotion === b.reduceMotion && a.reduceTransparency === b.reduceTransparency;
const choicesIn = ({ language, reduceMotion, reduceTransparency }: Choices): Choices => ({ language, reduceMotion, reduceTransparency });

/**
 * This App's own preferences on this device (Figma S01–S07): its interface language, and its own
 * Reduce motion and Reduce transparency. Never a Host's, an Avatar's or another device's. A
 * choice applies at once and is saved apart (`save`, `saved`), the choices together in one record:
 * saves are written in order, so the last choice is the one that stands, and only the last one's
 * outcome is shown, for the choices it changed (`saveOf`): a failed save of Reduce motion is never
 * the language's. A save that fails is read back, so that "not saved" is said only when the
 * earlier choices are still there; when even that cannot be read, the outcome is unknown, and
 * checking (`check`) reads it again: nothing is chosen again.
 */
export class AppPreferences {
  readonly #records: KeyValueStore;
  readonly #listeners = new Set<() => void>();

  #snapshot: PreferencesSnapshot = { loaded: false, ...NONE, saved: NONE, save: "saved", saves: { language: "saved", reduceMotion: "saved", reduceTransparency: "saved" } };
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

  #set(next: Partial<Omit<PreferencesSnapshot, "saves">>): void {
    const merged = { ...this.#snapshot, ...next };
    this.#snapshot = { ...merged, saves: savesOf(merged) };
    this.#listeners.forEach((listener) => listener());
  }

  async #read(): Promise<Choices> {
    return choicesOf(await this.#records.get(KEY));
  }

  /** Read back, once the writes asked for are done, what is saved: the choices shown, saved;
   * others, not saved; nothing read, unknown. */
  async #check(attempt: number): Promise<void> {
    this.#set({ save: "checking" });
    try {
      const saved = await this.#writes.then(() => this.#read());
      if (attempt === this.#attempt) this.#set({ saved, save: sameChoices(saved, this.#snapshot) ? "saved" : "failed" });
    } catch {
      if (attempt === this.#attempt) this.#set({ save: "unknown" });
    }
  }

  #save(): void {
    const attempt = ++this.#attempt;
    const chosen = choicesIn(this.#snapshot);
    this.#set({ save: "saving" });
    const write = () => this.#records.set(KEY, JSON.stringify(chosen));
    const written = this.#writes.then(write, write);
    this.#writes = written.catch(() => undefined);
    written.then(
      () => {
        if (attempt === this.#attempt) this.#set({ saved: chosen, save: "saved" });
      },
      () => {
        if (attempt === this.#attempt) void this.#check(attempt);
      },
    );
  }

  /** Read what is saved (loading again waits for the same read). Unreadable, the App follows the
   * system, and whether anything is saved is unknown: nothing is known saved. */
  load(): Promise<void> {
    this.#loading ??= this.#read().then(
      (saved) => this.#set({ loaded: true, ...saved, saved, save: "saved" }),
      () => this.#set({ loaded: true, saved: null, save: "unknown" }),
    );
    return this.#loading;
  }

  /** Show `language` now, and save it. */
  choose = (language: LanguageChoice): void => {
    if (language === this.#snapshot.language && this.#snapshot.saves.language === "saved") return;
    this.#set({ language });
    this.#save();
  };

  /** Reduce motion or transparency of the App's own, or not, now, and save it. */
  reduce = (what: "motion" | "transparency", on: boolean): void => {
    const key = what === "motion" ? "reduceMotion" : "reduceTransparency";
    if (this.#snapshot[key] === on && this.#snapshot.saves[key] === "saved") return;
    this.#set({ [key]: on });
    this.#save();
  };

  /** Save again the choices shown (a save that failed). */
  retry = (): void => {
    this.#save();
  };

  /** Read back whether the choices shown were saved (an outcome unknown). */
  check = (): void => {
    void this.#check(++this.#attempt);
  };
}
