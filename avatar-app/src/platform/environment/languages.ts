/**
 * The system's preferred languages (BCP 47 tags, most preferred first), read when asked and again
 * as the platform says they changed: never polled. `current()` gives the same list until then.
 */
export interface SystemLanguages {
  current(): readonly string[];
  /** Called when they change; returns the function that stops it. */
  subscribe(listener: () => void): () => void;
}

/** The Web (and the desktop application's page): the browser's, and its `languagechange`. */
export function systemLanguages(): SystemLanguages {
  const browser = globalThis.navigator as Navigator | undefined;
  const read = (): readonly string[] => {
    const tags = browser?.languages?.length ? browser.languages : browser?.language ? [browser.language] : [];
    return [...tags];
  };
  let kept = read();
  return {
    current: () => kept,
    subscribe(listener) {
      const changed = () => {
        const now = read();
        if (now.join() === kept.join()) return;
        kept = now;
        listener();
      };
      globalThis.addEventListener?.("languagechange", changed);
      return () => globalThis.removeEventListener?.("languagechange", changed);
    },
  };
}
