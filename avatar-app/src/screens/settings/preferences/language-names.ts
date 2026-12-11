import { LANGUAGE_NAMES, type LanguageChoice, type Messages } from "../../../i18n";

/** A choice as the text shown names it: the system's in that text; a language by its own name. */
export function choiceName(choice: LanguageChoice, t: Messages): string {
  return choice === "system" ? t.language.system : LANGUAGE_NAMES[choice];
}
