/**
 * Hosts on this network (KD-63): each found Host a row that opens pairing at its address (none
 * while its address is not resolved), the saved Host it claims said as a hint, an address given up
 * said as such with Look again on the page itself, and the system's refusal, a failure and a
 * browser said with what can be done instead.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { TextProvider } from "../../src/i18n";
import { NearbyScreen } from "../../src/screens/settings/hosts/add/nearby/NearbyScreen";
import type { NearbyState } from "../../src/services/hosts/nearby";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/navigation", () => ({
  ...jest.requireActual<object>("../../src/components/shell/navigation"),
  useNavigate: () => ({ below: () => null, go: jest.fn(), replace: jest.fn(), close: jest.fn(), up: jest.fn(), finish: jest.fn(), flow: () => "onboarding" }),
}));

async function shown(state: NearbyState) {
  const calls = { choose: jest.fn<(address: string) => void>(), retry: jest.fn(), settings: jest.fn(), invitation: jest.fn(), manual: jest.fn() };
  await render(
    <TextProvider language="en" system="en">
      <NearbyScreen
        state={state}
        savedName={(entryId) => (entryId === "entry-1" ? "Studio Mac" : null)}
        onChoose={calls.choose}
        onRetry={calls.retry}
        onSettings={calls.settings}
        onInvitation={calls.invitation}
        onManual={calls.manual}
        onClose={() => undefined}
      />
    </TextProvider>,
  );
  return calls;
}

describe("Hosts on this network", () => {
  it("lists each Host found: one resolved opens pairing at its address, one not yet does nothing", async () => {
    const calls = await shown({
      step: "browsing",
      found: [
        { name: "Studio", hostId: "a".repeat(32), address: "https://192.168.1.20:8092", resolution: "resolved", saved: "entry-1" },
        { name: "Den", hostId: null, address: null, resolution: "resolving", saved: null },
      ],
    });
    expect(screen.getByText("https://192.168.1.20:8092 · Already saved as Studio Mac")).toBeTruthy();
    expect(screen.queryByLabelText("Look again")).toBeNull(); // Nothing given up: nothing to retry
    expect(screen.getByText("Finding its address…")).toBeTruthy();
    expect(screen.getByText(/Being found here proves nothing/)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByText("Studio")));
    expect(calls.choose).toHaveBeenCalledWith("https://192.168.1.20:8092");
    await act(() => fireEvent.press(screen.getByText("Den")));
    expect(calls.choose).toHaveBeenCalledTimes(1);
  });

  it("says an address given up as such, never as still being found, with Look again on this page", async () => {
    const calls = await shown({
      step: "browsing",
      found: [
        { name: "Studio", hostId: "a".repeat(32), address: "https://192.168.1.20:8092", resolution: "resolved", saved: null },
        { name: "Den", hostId: null, address: null, resolution: "failed", saved: null },
      ],
    });
    expect(screen.getByText("Its address could not be found")).toBeTruthy();
    expect(screen.queryByText("Finding its address…")).toBeNull();
    expect(screen.getByText(/A Host's address could not be found/)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByText("Den")));
    expect(calls.choose).not.toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText("Look again")));
    expect(calls.retry).toHaveBeenCalledTimes(1);
  });

  it("says the system's refusal with its Settings", async () => {
    const blocked = await shown({ step: "blocked" });
    expect(screen.getByText(/Local Network access is off/)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByLabelText("Open Settings")));
    expect(blocked.settings).toHaveBeenCalled();
  });

  it("says a failure, with Look again", async () => {
    const failed = await shown({ step: "failed", problem: "NoAuth" });
    expect(screen.getByText("Looking for Hosts stopped (NoAuth).")).toBeTruthy();
    await act(() => fireEvent.press(screen.getByLabelText("Look again")));
    expect(failed.retry).toHaveBeenCalled();
  });

  it("says a browser's limit, with the invitation and an address as the ways left", async () => {
    const calls = await shown({ step: "unsupported" });
    expect(screen.getByText(/A browser cannot look for Hosts/)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByText("Use an invitation")));
    expect(calls.invitation).toHaveBeenCalled();
  });
});
