/**
 * The Host window's recovery as a route, over a stand-in of the window's bridge (the system's
 * verification answered by the stand-in, never asked of the system): once verified, Review
 * devices is the paired devices wherever recovery was opened from; opened from Access on this
 * Mac (`next=remote`), going back there is an action of its own, and that page reads again.
 * Nothing is changed, sent again or verified again by going anywhere.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import HostRecoveryPage from "../../src/app/host-window/recovery";
import HostRemotePage from "../../src/app/host-window/remote";
import type { HostWindowBridge } from "../../src/platform/desktop";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HeldChanges } from "../../src/services/hosts/host/access/held-changes";
import { settle } from "../support/clock";
import { nativeRest } from "../support/host-bridge";
import { MemoryRecords } from "../support/stores";

const mockReplace = jest.fn();
const mockParams: { current: Record<string, string> } = { current: {} };
const mockBridge: { current: HostWindowBridge | null } = { current: null };
const mockServices: { current: unknown } = { current: null };
jest.mock("../../src/platform/desktop", () => ({ ...jest.requireActual<object>("../../src/platform/desktop"), hostWindowBridge: () => mockBridge.current }));
jest.mock("../../src/services/react", () => ({ ...jest.requireActual<object>("../../src/services/react"), useServices: () => mockServices.current }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: mockReplace }), usePathname: () => "/host-window/recovery", useGlobalSearchParams: () => ({}), useLocalSearchParams: () => mockParams.current, useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

let locks = 0;
/** The window's bridge, its system verification answered here; nothing of the system asked. */
function given() {
  const bridge = nativeRest();
  mockBridge.current = bridge as unknown as HostWindowBridge;
  locks += 1;
  mockServices.current = { changes: new HeldChanges({ records: new MemoryRecords(), lock: runtimeLock(`recovery-route-${locks}`) }) };
  return bridge;
}

const press = async (label: string) => {
  await fireEvent.press(screen.getByLabelText(label));
  await act(() => settle());
};

/** Verified at recovery's entry (the stand-in answers for the system). */
async function verified() {
  await render(<HostRecoveryPage />);
  await act(() => settle());
  await press("Verify it's you");
  expect(screen.getByLabelText("Review devices")).toBeTruthy();
}

beforeEach(() => {
  mockReplace.mockClear();
});

describe("recovery in the Host window, as a route (review of 83439042)", () => {
  it("opened from Access on this Mac: Back to Access on this Mac returns there, which reads again; Review devices is the devices, never that page; nothing changed or verified again", async () => {
    const bridge = given();
    mockParams.current = { next: "remote" };
    await verified();
    const verifying = bridge.verify.mock.calls.length;

    await press("Review devices");
    expect(mockReplace).toHaveBeenLastCalledWith("/host-window/access?view=devices");
    expect(screen.getByLabelText("Back to Access on this Mac")).toBeTruthy();
    await press("Back to Access on this Mac");
    expect(mockReplace).toHaveBeenLastCalledWith("/host-window/remote");

    // Arrived there (the route it names): it reads the setting again; nothing sent, nothing
    // verified again.
    const reads = bridge.remote.mock.calls.length;
    await render(<HostRemotePage />);
    await act(() => settle());
    expect(bridge.remote.mock.calls.length).toBeGreaterThan(reads);
    expect(bridge.remote.mock.calls.every((call) => call[1] === null)).toBe(true); // Readings, not a change read back
    expect(bridge.changeRemote).not.toHaveBeenCalled();
    expect(bridge.verify.mock.calls.length).toBe(verifying);
    expect(bridge.openLocal).not.toHaveBeenCalled();
    expect(bridge.closeLocal).not.toHaveBeenCalled();
  });

  it("opened on its own: no way back to Access on this Mac; Review devices is the devices; nothing opened or closed", async () => {
    const bridge = given();
    mockParams.current = {};
    await verified();
    expect(screen.queryByLabelText("Back to Access on this Mac")).toBeNull();
    await press("Review devices");
    expect(mockReplace).toHaveBeenLastCalledWith("/host-window/access?view=devices");
    expect(bridge.openLocal).not.toHaveBeenCalled();
    expect(bridge.closeLocal).not.toHaveBeenCalled();
  });
});
