/**
 * The Chinese catalog's words for the App's own things: a Host is a Host, never 主机, in every
 * message, a function's text too, on every page alike.
 */
import { describe, expect, it } from "@jest/globals";

import { zhHans } from "../../src/i18n/messages/zh-Hans";

function texts(value: unknown, at: string, found: [string, string][]): [string, string][] {
  if (typeof value === "string" || typeof value === "function") found.push([at, String(value)]);
  else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) texts(item, `${at}.${key}`, found);
  return found;
}

describe("the Chinese catalog", () => {
  it("names a Host as Host, never 主机", () => {
    expect(texts(zhHans, "zhHans", []).filter(([, text]) => text.includes("主机")).map(([at]) => at)).toEqual([]);
  });
});
