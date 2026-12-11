import { getLocales } from "expo-localization";
import { AppState } from "react-native";

import type { SystemLanguages } from "./languages";

export type { SystemLanguages } from "./languages";

/**
 * iOS: the person's preferred languages (`Locale.preferredLanguages`, through expo-localization),
 * read at start and again each time the App becomes active: iOS starts the App anew when its
 * language or the system's changes, and a change made while it was away is read on its return.
 */
export function systemLanguages(): SystemLanguages {
  const read = (): readonly string[] => getLocales().map((locale) => locale.languageTag);
  let kept = read();
  return {
    current: () => kept,
    subscribe(listener) {
      const subscription = AppState.addEventListener("change", (state) => {
        if (state !== "active") return;
        const now = read();
        if (now.join() === kept.join()) return;
        kept = now;
        listener();
      });
      return () => subscription.remove();
    },
  };
}
