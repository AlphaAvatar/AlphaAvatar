/**
 * Handing text on from the Web build (review of 3acfe649, item 7): a clipboard offered may still
 * refuse, and a share sheet dismissed by the person is not a failure; each said as it is.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { textOut } from "../../src/platform/share/share";

const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function browser(page: object): void {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: page });
}

afterEach(() => {
  if (original !== undefined) Object.defineProperty(globalThis, "navigator", original);
});

describe("the Web build's copying and sharing", () => {
  it("offers neither where the page has neither", () => {
    browser({});
    expect(textOut()).toEqual({ copy: null, share: null });
  });

  it("copied once the clipboard took it; failed when it refuses (no permission, the page not focused)", async () => {
    const writeText = jest.fn(async (_text: string) => undefined);
    browser({ clipboard: { writeText } });
    expect(await textOut().copy!("link")).toBe("copied");
    writeText.mockImplementation(async () => Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })));
    expect(await textOut().copy!("link")).toBe("failed");
  });

  it("shared; not shared when the sheet closes without sharing (AbortError: dismissed, or no target), never called an error nor the person's choice; failed otherwise", async () => {
    const share = jest.fn(async (_data: object) => undefined);
    browser({ share });
    expect(await textOut().share!("link", "Title")).toBe("shared");
    share.mockImplementation(async () => Promise.reject(Object.assign(new Error("cancelled"), { name: "AbortError" })));
    expect(await textOut().share!("link", "Title")).toBe("not_shared");
    share.mockImplementation(async () => Promise.reject(Object.assign(new Error("not allowed"), { name: "NotAllowedError" })));
    expect(await textOut().share!("link", "Title")).toBe("failed");
  });
});
