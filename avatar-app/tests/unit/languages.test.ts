/**
 * The interface language for the system's (Chinese: Simplified Chinese; any other: English), and
 * iOS's preferred languages, read at start and again when the App becomes active: never polled.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import { languageOf, systemLanguage } from "../../src/i18n/languages";

const mockSystem: { tags: string[]; listeners: Set<(state: string) => void>; reads: number } = { tags: ["en-US"], listeners: new Set(), reads: 0 };
jest.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockSystem.listeners.add(listener);
      return { remove: () => mockSystem.listeners.delete(listener) };
    },
  },
}));
jest.mock("expo-localization", () => ({
  getLocales: () => {
    mockSystem.reads += 1;
    return mockSystem.tags.map((languageTag) => ({ languageTag }));
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { systemLanguages } = require("../../src/platform/environment/languages.native") as typeof import("../../src/platform/environment/languages.native");

beforeEach(() => {
  mockSystem.tags = ["en-US"];
  mockSystem.listeners.clear();
  mockSystem.reads = 0;
});

const become = (state: string) => [...mockSystem.listeners].forEach((listener) => listener(state));

describe("the system's language, as this App takes it", () => {
  it.each([
    [["zh-Hans-CN"], "zh-Hans"],
    [["zh-Hant-TW"], "zh-Hans"],
    [["zh"], "zh-Hans"],
    [["ZH-hk"], "zh-Hans"],
    [["en-GB", "zh-Hans-CN"], "en"],
    [["fr-FR", "zh-CN"], "en"], // The first preferred decides
    [["ja-JP"], "en"],
    [["zhx"], "en"],
    [[], "en"],
  ] as const)("%j: %s", (tags, language) => {
    expect(systemLanguage(tags)).toBe(language);
  });

  it("a choice of the App's own stands whatever the system's; System follows it", () => {
    expect(languageOf("en", ["zh-CN"])).toBe("en");
    expect(languageOf("zh-Hans", ["en-US"])).toBe("zh-Hans");
    expect(languageOf("system", ["zh-CN"])).toBe("zh-Hans");
    expect(languageOf("system", ["de-DE"])).toBe("en");
  });
});

describe("iOS's preferred languages", () => {
  it("read once at start, then only when the App becomes active, told only when they changed", () => {
    const languages = systemLanguages();
    expect(languages.current()).toEqual(["en-US"]);
    const told = jest.fn();
    const stop = languages.subscribe(told);
    expect(mockSystem.reads).toBe(1);

    become("inactive");
    become("background");
    expect(mockSystem.reads).toBe(1);
    become("active");
    expect(told).not.toHaveBeenCalled(); // The same languages

    mockSystem.tags = ["zh-Hans-CN", "en-US"];
    become("active");
    expect(told).toHaveBeenCalledTimes(1);
    expect(languages.current()).toEqual(["zh-Hans-CN", "en-US"]);
    expect(languages.current()).toBe(languages.current()); // The same list until they change

    stop();
    expect(mockSystem.listeners.size).toBe(0);
  });
});
