/**
 * The Web build's system languages: the browser's preferred ones, read again on its
 * `languagechange`, and the same list until they change.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

import { systemLanguages } from "../../src/platform/environment/languages";

const listeners = new Set<() => void>();
const browser: { languages: string[]; language: string } = { languages: ["en-US"], language: "en-US" };
const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");

beforeEach(() => {
  browser.languages = ["en-US"];
  browser.language = "en-US";
  listeners.clear();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: browser });
  Object.assign(globalThis, {
    addEventListener: (type: string, listener: () => void) => type === "languagechange" && listeners.add(listener),
    removeEventListener: (type: string, listener: () => void) => type === "languagechange" && listeners.delete(listener),
  });
});

afterEach(() => {
  if (original !== undefined) Object.defineProperty(globalThis, "navigator", original);
  Object.assign(globalThis, { addEventListener: undefined, removeEventListener: undefined });
});

describe("the browser's languages", () => {
  it("its preferred list; only its own language when it gives no list", () => {
    browser.languages = ["zh-CN", "en"];
    expect(systemLanguages().current()).toEqual(["zh-CN", "en"]);
    browser.languages = [];
    browser.language = "fr-FR";
    expect(systemLanguages().current()).toEqual(["fr-FR"]);
  });

  it("read again on languagechange, told only when they changed; stopped, no longer listened to", () => {
    const languages = systemLanguages();
    const told = jest.fn();
    const stop = languages.subscribe(told);
    const before = languages.current();

    listeners.forEach((listener) => listener());
    expect(told).not.toHaveBeenCalled();
    expect(languages.current()).toBe(before);

    browser.languages = ["zh-CN"];
    listeners.forEach((listener) => listener());
    expect(told).toHaveBeenCalledTimes(1);
    expect(languages.current()).toEqual(["zh-CN"]);

    stop();
    expect(listeners.size).toBe(0);
  });
});
