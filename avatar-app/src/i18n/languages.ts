/** The App's interface languages: Simplified Chinese, and English, which any other falls back to. */
export type Language = "zh-Hans" | "en";

/** What a person chose for this App: the system's language, or one of the App's own. */
export type LanguageChoice = "system" | Language;

/** The choices, in the order they are offered (Figma S02). */
export const LANGUAGE_CHOICES: readonly LanguageChoice[] = ["system", "en", "zh-Hans"];

/** Each language's own name (an autonym): the same whatever the App shows. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = { "zh-Hans": "简体中文", en: "English" };

/** The App's language for the system's preferred languages (BCP 47 tags, most preferred first):
 * the first of them Chinese, Simplified Chinese; any other, for now, English. */
export function systemLanguage(tags: readonly string[]): Language {
  const first = (tags[0] ?? "").toLowerCase();
  return first === "zh" || first.startsWith("zh-") ? "zh-Hans" : "en";
}

/** The language shown for a choice, the system's preferred languages being `tags`. */
export function languageOf(choice: LanguageChoice, tags: readonly string[]): Language {
  return choice === "system" ? systemLanguage(tags) : choice;
}

/** What a module gives in several languages (`{ en: "Memory", zh: "记忆" }`, by BCP 47 tag), in
 * `language`: its own tag, else its primary language's (`zh` for `zh-Hans`), else English; null
 * where the module gives none of them, for the caller to name it otherwise. */
export function localized(texts: Readonly<Record<string, string>>, language: Language): string | null {
  return texts[language] ?? texts[language.split("-")[0]!] ?? texts.en ?? null;
}
