/** The Host transport each platform gets; the App project resolves platform files as iOS does. */
import { describe, expect, it } from "@jest/globals";

import { platformTransport } from "../../src/platform/http/platform-transport";

describe("on iOS", () => {
  it("a build without the App's native module (Expo Go, this test) has no Host transport, and does not fail", () => {
    expect(platformTransport()).toBeNull();
  });
});
