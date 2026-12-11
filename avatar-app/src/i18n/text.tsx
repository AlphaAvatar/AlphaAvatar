/**
 * The interface text the App shows, in the language its root gives (`TextProvider`): the one the
 * person chose, or the system's. Pages and components ask for it (`useText`), and never decide
 * between languages themselves. Without a provider (a page rendered on its own), English.
 */
import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { Language } from "./languages";
import { en, type Messages } from "./messages/en";
import { zhHans } from "./messages/zh-Hans";

const MESSAGES: Readonly<Record<Language, Messages>> = { en, "zh-Hans": zhHans };

interface Shown {
  /** The language shown. */
  readonly language: Language;
  /** The system's, as this App takes it (for what following the system would show). */
  readonly system: Language;
  readonly messages: Messages;
}

const TextContext = createContext<Shown>({ language: "en", system: "en", messages: en });

export function TextProvider({ language, system, children }: { readonly language: Language; readonly system: Language; readonly children: ReactNode }) {
  const shown = useMemo(() => ({ language, system, messages: MESSAGES[language] }), [language, system]);
  return <TextContext.Provider value={shown}>{children}</TextContext.Provider>;
}

/** The text of the language shown. */
export function useText(): Messages {
  return useContext(TextContext).messages;
}

/** The language shown, and the system's. */
export function useLanguage(): { readonly language: Language; readonly system: Language } {
  const { language, system } = useContext(TextContext);
  return { language, system };
}
