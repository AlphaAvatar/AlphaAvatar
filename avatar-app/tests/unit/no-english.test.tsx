/**
 * The check every Chinese page test runs (tests/support/no-english.ts): English the Chinese says
 * otherwise is found, a message's own words whether written whole or by a function around what
 * it is given; a page in Chinese, names alike in both and a person's own are not.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react-native";
import type { ReactElement } from "react";

import { Toggle } from "../../src/components/controls/inputs";
import { LANGUAGE_NAMES, TextProvider, type Language } from "../../src/i18n";
import { en } from "../../src/i18n/messages/en";
import { zhHans } from "../../src/i18n/messages/zh-Hans";
import { LanguageScreen } from "../../src/screens/settings/preferences/LanguageScreen";
import { PreferencesScreen } from "../../src/screens/settings/preferences/PreferencesScreen";
import type { PreferencesSnapshot } from "../../src/services/preferences/app-preferences";
import { englishShown } from "../support/no-english";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const actions = { choose: jest.fn(), reduce: jest.fn(), retry: jest.fn(), check: jest.fn() };
const NONE = { language: "system", reduceMotion: false, reduceTransparency: false } as const;

/** English shown, its choice of System saved before, its own save as `save` says. */
function snapshot(save: PreferencesSnapshot["save"]): PreferencesSnapshot {
  const saved = { ...NONE };
  return { loaded: true, ...NONE, language: "en", save, saved, saves: { language: save, reduceMotion: "saved", reduceTransparency: "saved" } };
}

const shownIn = (language: Language, page: ReactElement) => (
  <TextProvider language={language} system={language}>
    {page}
  </TextProvider>
);

describe("English left on a page", () => {
  it("is found whole, as a message writes it (the Preferences title)", async () => {
    await render(shownIn("en", <PreferencesScreen preferences={snapshot("saved")} actions={actions} onLanguage={jest.fn()} />));
    expect(englishShown()).toContain(en.preferences.title);
  });

  it("is found where a function writes it: the language not saved", async () => {
    await render(shownIn("en", <PreferencesScreen preferences={snapshot("failed")} actions={actions} onLanguage={jest.fn()} />));
    const shown = englishShown();
    expect(shown.some((text) => text.includes(en.preferences.languageDetail.failed()))).toBe(true);
    expect(shown.some((text) => text.includes(en.preferences.note.failed([en.preferences.language])))).toBe(true);

    // Its English only around what it is given: no message written whole is in it.
    await render(shownIn("en", <LanguageScreen preferences={snapshot("failed")} actions={actions} onDone={jest.fn()} />));
    const line = en.language.failed.lines(LANGUAGE_NAMES.en, en.language.system).join(" "); // One line
    expect(englishShown().some((text) => text.includes(line))).toBe(true);
  });

  it("is found where a function writes it around what it is given: Preferences' save not confirmed", async () => {
    await render(shownIn("en", <PreferencesScreen preferences={snapshot("unknown")} actions={actions} onLanguage={jest.fn()} />));
    const shown = englishShown();
    expect(shown.some((text) => text.includes(en.preferences.note.unknown([en.preferences.language])))).toBe(true);
    expect(shown.some((text) => text.includes(en.preferences.languageDetail.unknown(LANGUAGE_NAMES.en)))).toBe(true);
  });

  it("is none on the same pages in Chinese, nor for names alike in both or a person's own", async () => {
    for (const save of ["failed", "unknown"] as const) {
      await render(shownIn("zh-Hans", <PreferencesScreen preferences={snapshot(save)} actions={actions} onLanguage={jest.fn()} />));
      expect(englishShown()).toEqual([]);
      await render(shownIn("zh-Hans", <LanguageScreen preferences={snapshot(save)} actions={actions} onDone={jest.fn()} />));
      expect(englishShown()).toEqual([]);
    }
    const named = `Studio Mac 上的 AlphaAvatar Host，${zhHans.host.facts.identity.hostId("studio-mac")}`;
    await render(shownIn("zh-Hans", <Toggle label={named} value onChange={jest.fn()} />));
    expect(englishShown()).toEqual([]);
  });
});
