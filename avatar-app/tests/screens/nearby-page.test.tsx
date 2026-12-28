/**
 * Devices on this network (KD-63; Figma K1, K2, K5, KSet, K6, KB): looking, the search going on;
 * found, each by its saved name, otherwise its address (the announced name only while that is
 * found), one resolved opening pairing at its address, none while it is not; an address given up
 * said as such with Search again on the page itself; Local Network access off, how to allow it as
 * a view of the page's own (Check again, and Open Settings where this App can); a search that
 * could not run, tried again, what the system said kept; a browser, with the invitation, the
 * details and the saved Hosts as the ways left.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { TextProvider } from "../../src/i18n";
import { NearbyScreen } from "../../src/screens/settings/hosts/add/nearby/NearbyScreen";
import type { NearbyState } from "../../src/services/hosts/add/nearby/nearby";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/navigation", () => ({
  ...jest.requireActual<object>("../../src/components/shell/navigation"),
  useNavigate: () => ({ below: () => null, go: jest.fn(), replace: jest.fn(), close: jest.fn(), up: jest.fn(), finish: jest.fn(), flow: () => "onboarding" }),
}));

async function shown(state: NearbyState, { saved = true }: { readonly saved?: boolean } = {}) {
  const calls = { choose: jest.fn<(address: string, saved: string | null) => void>(), retry: jest.fn(), settings: jest.fn(), invitation: jest.fn(), manual: jest.fn(), saved: jest.fn() };
  await render(
    <TextProvider language="en" system="en">
      <NearbyScreen
        state={state}
        savedName={(entryId) => (entryId === "entry-1" ? "Studio Mac" : null)}
        onChoose={calls.choose}
        onRetry={calls.retry}
        onSettings={calls.settings}
        system="phone"
        onInvitation={calls.invitation}
        onManual={calls.manual}
        onSaved={saved ? calls.saved : null}
        onClose={() => undefined}
      />
    </TextProvider>,
  );
  return calls;
}

describe("Devices on this network (Figma K1, K2, K5, KSet, K6, KB)", () => {
  it("K1: looking, nothing found yet: the search goes on, with the invitation and the details as the ways left", async () => {
    const calls = await shown({ step: "browsing", found: [] });
    expect(screen.getByText("Looking nearby")).toBeTruthy();
    expect(screen.getByText("Use the same network. On the other device, open Access and allow nearby devices.")).toBeTruthy();
    expect(screen.getByLabelText("Searching…").props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await act(() => fireEvent.press(screen.getByLabelText(/^Open an invitation/)));
    expect(calls.invitation).toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText(/^Enter details/)));
    expect(calls.manual).toHaveBeenCalled();
  });

  it("K2: each found by its saved name, otherwise its address, the announced name only while that is found; one resolved opens pairing at its address, one not yet does nothing", async () => {
    const calls = await shown({
      step: "browsing",
      found: [
        { name: "Studio", hostId: "a".repeat(32), address: "https://192.168.1.20:8092", resolution: "resolved", saved: "entry-1" },
        { name: "Den", hostId: null, address: "https://192.168.1.24:8092", resolution: "resolved", saved: null },
        { name: "Attic", hostId: null, address: null, resolution: "resolving", saved: null },
      ],
    });
    expect(screen.getByText("Nearby devices")).toBeTruthy();
    // A saved Host's ID announced is a hint, checked again before connecting (Figma K2); being found
    // proves neither pairing nor identity, so nothing says "Not paired" either.
    expect(screen.getByLabelText("Studio Mac, https://192.168.1.20:8092 · Saved · Verify before connecting")).toBeTruthy();
    expect(screen.getByLabelText("https://192.168.1.24:8092, Nearby · Not checked yet")).toBeTruthy();
    expect(screen.queryByText(/Not paired/)).toBeNull();
    expect(screen.getByText("Finding its address…")).toBeTruthy();
    expect(screen.queryByText("Den")).toBeNull(); // Never the announced name once its address is known
    await act(() => fireEvent.press(screen.getByLabelText(/^Studio Mac, /)));
    expect(calls.choose).toHaveBeenLastCalledWith("https://192.168.1.20:8092", "entry-1"); // Its address, and the saved Host it may be
    await act(() => fireEvent.press(screen.getByLabelText(/^https:\/\/192\.168\.1\.24:8092, /)));
    expect(calls.choose).toHaveBeenLastCalledWith("https://192.168.1.24:8092", null);
    await act(() => fireEvent.press(screen.getByText("Attic")));
    expect(calls.choose).toHaveBeenCalledTimes(2);
    await act(() => fireEvent.press(screen.getByLabelText("Search again")));
    expect(calls.retry).toHaveBeenCalledTimes(1);
  });

  it("says an address given up as such, never as still being found, with Search again on this page", async () => {
    const calls = await shown({
      step: "browsing",
      found: [
        { name: "Studio", hostId: "a".repeat(32), address: "https://192.168.1.20:8092", resolution: "resolved", saved: null },
        { name: "Den", hostId: null, address: null, resolution: "failed", saved: null },
      ],
    });
    expect(screen.getByText("Its address could not be found")).toBeTruthy();
    expect(screen.queryByText("Finding its address…")).toBeNull();
    await act(() => fireEvent.press(screen.getByText("Den")));
    expect(calls.choose).not.toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText("Search again")));
    expect(calls.retry).toHaveBeenCalledTimes(1);
  });

  it("K5 and KSet: Local Network access off says how to allow it, a view of the page's own; Check again looks again; Open Settings where this App can", async () => {
    const calls = await shown({ step: "blocked" });
    expect(screen.getByText("Local network access is off")).toBeTruthy();
    await act(() => fireEvent.press(screen.getByLabelText("How to allow access")));
    expect(screen.getByText("Allow local network access")).toBeTruthy();
    expect(screen.getByText("Open Settings on your iPhone, choose AlphaAvatar and enable Local Network. Return here to search again.")).toBeTruthy();
    expect(screen.getByLabelText(/^Local Network, Required for discovery/)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByLabelText("Open Settings")));
    expect(calls.settings).toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText("Check again")));
    expect(calls.retry).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Local network access is off")).toBeTruthy(); // Back on the page it was opened from
  });

  it("K6: a search that could not run, tried again; what the system said kept; the saved Hosts, the invitation and the details as the ways left", async () => {
    const calls = await shown({ step: "failed", problem: "NoAuth" });
    expect(screen.getByText("Search unavailable")).toBeTruthy();
    expect(screen.getByText("We couldn’t check this network. Your saved devices can still use working addresses. (NoAuth)")).toBeTruthy();
    await act(() => fireEvent.press(screen.getByLabelText("Try again")));
    expect(calls.retry).toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText(/^Saved Hosts/)));
    expect(calls.saved).toHaveBeenCalled();
  });

  it("KB: a browser cannot look: the invitation first, then the details and the saved Hosts (none with none saved)", async () => {
    const calls = await shown({ step: "unsupported" });
    expect(screen.getByText("Use an invitation")).toBeTruthy();
    await act(() => fireEvent.press(screen.getByLabelText("Open an invitation")));
    expect(calls.invitation).toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText(/^Enter details/)));
    expect(calls.manual).toHaveBeenCalled();
    expect(screen.getByLabelText(/^Saved Hosts/)).toBeTruthy();
    await shown({ step: "unsupported" }, { saved: false });
    expect(screen.queryByLabelText(/^Saved Hosts/)).toBeNull();
  });
});
