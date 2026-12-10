/** Whether the App is in use (`appActivity`: all but the background) and in front and active
 * (`appFocus`: AppState `active` only, as the camera needs it), over a stand-in AppState. */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockState: { current: string | null; listeners: Set<(state: string) => void> } = { current: "active", listeners: new Set() };
jest.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return mockState.current;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockState.listeners.add(listener);
      return { remove: () => mockState.listeners.delete(listener) };
    },
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { appActivity, appFocus } = require("../../src/platform/environment/activity.native") as typeof import("../../src/platform/environment/activity.native");

beforeEach(() => {
  mockState.current = "active";
  mockState.listeners.clear();
});

const become = (state: string) => {
  mockState.current = state;
  for (const listener of [...mockState.listeners]) listener(state);
};

describe("the App in use, and in front for the camera (review of 151bfd27)", () => {
  it.each([
    ["active", true, true],
    ["inactive", true, false], // Control Center, a call coming in, the app switcher
    ["background", false, false],
    [null, true, false], // Not known yet
    ["unknown", true, false],
  ])("AppState %s: in use %s; in front for the camera %s", (state, inUse, inFront) => {
    mockState.current = state;
    expect(appActivity().active()).toBe(inUse);
    expect(appFocus().active()).toBe(inFront);
  });

  it("each change told as the camera may use it; stopped, none more", () => {
    const seen: boolean[] = [];
    const stop = appFocus().subscribe((active) => seen.push(active));
    become("inactive");
    become("active");
    become("background");
    stop();
    become("active");
    expect(seen).toEqual([false, true, false]);
  });
});
