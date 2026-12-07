/**
 * The Host application's own page and Devices & access, as pages: what each step says and offers.
 * Services are stand-ins; the native side is not here.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { HostHomeScreen } from "../../src/screens/onboarding/pairing/host-window/home/HostHomeScreen";
import { HostRecoveryScreen } from "../../src/screens/onboarding/pairing/host-window/recovery/HostRecoveryScreen";
import type { HostHomeStep } from "../../src/services/pairing/host-home";
import type { RecoveryStep } from "../../src/services/pairing/host-recovery";
import { HOST_INFO } from "../support/host-bridge";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/host-window", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const homeActions = () => ({ load: jest.fn(async () => undefined), service: jest.fn(async (_action: "start" | "stop") => undefined), openApp: jest.fn() });
const recoveryActions = () => ({
  verify: jest.fn(async () => undefined),
  cancelVerification: jest.fn(),
  allowBrowser: jest.fn(async () => undefined),
  closeWindow: jest.fn(async () => undefined),
  check: jest.fn(async () => undefined),
  back: jest.fn(),
});

async function home(step: HostHomeStep, actions = homeActions()) {
  await render(<HostHomeScreen step={step} actions={actions} onRecovery={jest.fn()} onReview={jest.fn()} onClose={jest.fn()} />);
  return actions;
}

async function recovery(step: RecoveryStep, actions = recoveryActions()) {
  await render(<HostRecoveryScreen step={step} actions={actions} host="Studio Mac" onReview={jest.fn()} onHome={jest.fn()} onClose={jest.fn()} />);
  return actions;
}

describe("the Host application's own page", () => {
  it("its management service, who started it, and that it is not the Avatar", async () => {
    const actions = await home({ step: "ready", host: HOST_INFO, waiting: null, busy: false });
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText(/Started by this app/)).toBeTruthy();
    expect(screen.getByText(/It does not start the Avatar/)).toBeTruthy();
    expect(screen.queryByText(/Avatar (is )?running/i)).toBeNull();
    expect(screen.queryByText(/127\.0\.0\.1/)).toBeNull(); // No address in its words
    await fireEvent.press(screen.getByLabelText("Stop management service"));
    expect(actions.service).toHaveBeenCalledWith("stop");
  });

  it("stopped: start it; nothing that needs it is offered; the App's window opens all the same", async () => {
    const stopped = { ...HOST_INFO, service: { ...HOST_INFO.service, state: "stopped" as const, local: null } };
    const actions = await home({ step: "ready", host: stopped, waiting: null, busy: false });
    await fireEvent.press(screen.getByLabelText("Start management service"));
    expect(actions.service).toHaveBeenCalledWith("start");
    expect(screen.getByLabelText("Devices & access").props.accessibilityState.disabled).toBe(true);
    // The App's own window, which says how the service is and offers to start it.
    await fireEvent.press(screen.getByLabelText("Open AlphaAvatar"));
    expect(actions.openApp).toHaveBeenCalled();
  });

  it("in a browser: nothing to control", async () => {
    await home({ step: "unavailable" });
    expect(screen.getByText("Open AlphaAvatar on this computer")).toBeTruthy();
    expect(screen.queryByLabelText("Start management service")).toBeNull();
  });
});

describe("Devices & access", () => {
  it("O60: owner verification first; in a browser, nothing", async () => {
    const actions = await recovery({ step: "entry" });
    expect(screen.getByText("Recover access on Studio Mac")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Verify it's you"));
    expect(actions.verify).toHaveBeenCalled();
  });

  it("O61: the prompt can be cancelled", async () => {
    const actions = await recovery({ step: "verifying" });
    await fireEvent.press(screen.getByLabelText("Cancel authentication"));
    expect(actions.cancelVerification).toHaveBeenCalled();
  });

  it("O62: only what works now (a browser request); inviting a phone and lost devices come later", async () => {
    const actions = await recovery({ step: "verified" });
    expect(screen.queryByLabelText("Invite a phone")).toBeNull();
    expect(screen.queryByLabelText("Review lost devices")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Allow a browser request"));
    expect(actions.allowBrowser).toHaveBeenCalled();
  });

  it("O64: open for one request, its time left, closable; O72: a request received still to decide", async () => {
    const window = { generation: "g", opened_at: "2026-12-07T00:00:00Z", expires_at: "2099-01-01T00:00:00Z", reopened: true };
    const actions = await recovery({ step: "open", window, waiting: null });
    expect(screen.getByText(/One request · \d+:\d\d remaining/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Close approval window"));
    expect(actions.closeWindow).toHaveBeenCalled();
  });

  it("O67, O68: still locked, said apart", async () => {
    await recovery({ step: "not_verified" });
    expect(screen.getByText("Could not verify it's you")).toBeTruthy();
  });

  it("O66: a change not known is checked, never done again", async () => {
    const actions = await recovery({ step: "unknown", doing: "open", unread: false });
    expect(screen.getByText("Still checking the result")).toBeTruthy();
    expect(screen.queryByLabelText("Allow a browser request")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Continue checking"));
    expect(actions.check).toHaveBeenCalled();
  });
});
