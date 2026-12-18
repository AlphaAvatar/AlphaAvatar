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
  /** The record last confirmed in the store, by reading it or by a write that succeeded (null:
   * none, the store could not be read); the choices above are applied at once. */
  readonly saved: Choices | null;
  /** Where saving the record of all three stands: the last write's, whichever choice it was for. */
  readonly save: SaveState;
  /** Where saving each choice stands: what a page says of that choice. */
  readonly saves: Readonly<Record<keyof Choices, SaveState>>;
}

/** A write of the record, numbered in the order the writes run. */
interface Write {
  readonly seq: number;
  readonly chosen: Choices;
}

const CHOICES: readonly (keyof Choices)[] = ["language", "reduceMotion", "reduceTransparency"];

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
 * outcome is shown, for each choice as far as the store is known to hold it (`saves`): a failed
 * save of Reduce motion is never the language's, and a language back to its saved value is not
 * saved while a write since (under way, failed or not known) may have changed it. A save that
 * fails is read back, so that "not saved" is said only when the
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
  // What the store is known to hold: `saved`, confirmed as of write `#confirmed` (every write
  // numbered up to it is in it); and the writes after it not known to be done or undone (under
  // way, or failed without saying they were not written), any of which may have changed a choice.
  #issued = 0;
  #confirmed = 0;
  #open: readonly Write[] = [];

  constructor({ records }: { readonly records: KeyValueStore }) {
    this.#records = records;
  }

  snapshot = (): PreferencesSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * Where saving one choice stands. It is saved only when the store is known to hold it: it is the
   * record last confirmed, and no write open since may have changed it (a write under way, or one
   * that failed or is not known, may have written it, whatever choice was shown later). A choice
   * no open write touches keeps its own outcome, whatever became of the record's. Otherwise it
   * stands where the record's save does (saving, checking, not saved, not known).
   */
  #saveOf(shown: Omit<PreferencesSnapshot, "saves">, what: keyof Choices): SaveState {
    const { saved } = shown;
    const known = saved !== null && this.#open.every((write) => write.chosen[what] === saved[what]);
    if (known && shown[what] === saved[what]) return "saved";
    return shown.save === "saved" ? "unknown" : shown.save;
  }

  #set(next: Partial<Omit<PreferencesSnapshot, "saves">>): void {
    const merged = { ...this.#snapshot, ...next };
    const saves = Object.fromEntries(CHOICES.map((what) => [what, this.#saveOf(merged, what)])) as PreferencesSnapshot["saves"];
    this.#snapshot = { ...merged, saves };
    this.#listeners.forEach((listener) => listener());
  }

  /** The store holds `record` as of write `seq`: the writes up to it are settled by it. Never
   * older than what is already confirmed (a read that took longer than a later write). */
  #confirm(record: Choices, seq: number): boolean {
    if (seq < this.#confirmed) return false;
    this.#confirmed = seq;
    this.#open = this.#open.filter((write) => write.seq > seq);
    this.#snapshot = { ...this.#snapshot, saved: record };
    return true;
  }

  async #read(): Promise<Choices> {
    return choicesOf(await this.#records.get(KEY));
  }

  /** Read back, once the writes asked for are done, what is saved: it settles every write up to
   * then; the choices shown, saved; others, not saved; nothing read, unknown (the writes stay
   * open). */
  async #check(attempt: number): Promise<void> {
    const seq = this.#issued;
    this.#set({ save: "checking" });
    try {
      const saved = await this.#writes.then(() => this.#read());
      this.#confirm(saved, seq);
      const record = this.#snapshot.saved;
      this.#set(attempt === this.#attempt ? { save: record !== null && sameChoices(record, this.#snapshot) ? "saved" : "failed" } : {});
    } catch {
      if (attempt === this.#attempt) this.#set({ save: "unknown" });
    }
  }

  #save(): void {
    const attempt = ++this.#attempt;
    const write: Write = { seq: ++this.#issued, chosen: choicesIn(this.#snapshot) };
    this.#open = [...this.#open, write];
    this.#set({ save: "saving" });
    const run = () => this.#records.set(KEY, JSON.stringify(write.chosen));
    const written = this.#writes.then(run, run);
    this.#writes = written.catch(() => undefined);
    written.then(
      () => {
        // Written: the store holds this record, whichever save is the latest (a later one runs after).
        this.#confirm(write.chosen, write.seq);
        this.#set(attempt === this.#attempt ? { save: "saved" } : {});
      },
      () => {
        // Not known to be written: it may have been, so it stays open until read back or written over.
        if (attempt === this.#attempt) void this.#check(attempt);
        else this.#set({});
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
