/**
 * The Host application's own page and Devices & access, as pages: what each step says and offers.
 * Services are stand-ins; the native side is not here.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { HostHomeScreen } from "../../src/screens/settings/hosts/host/access/window/home/HostHomeScreen";
import { HostRecoveryScreen } from "../../src/screens/settings/hosts/host/access/window/recovery/HostRecoveryScreen";
import type { HostHomeStep } from "../../src/services/pairing/host-home";
import type { RecoveryStep } from "../../src/services/pairing/host-recovery";
import { TextProvider } from "../../src/i18n";
import { colors } from "../../src/theme";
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

const APPROVED = { id: "Zm9yLXRoZS10ZXN0LTAwMQ", kind: "local" as const, generation: "g", device_name: "Family browser", fingerprint: "AAAA-BBBB-CCCC-DDDD", comparison_code: "714206", credential_sha256: "a".repeat(64), scopes: ["manage" as const, "pair" as const], state: "approved" as const, created_at: "2026-12-07T00:01:00Z", expires_at: "2026-12-07T00:10:00Z", decided_at: "2026-12-07T00:02:00Z", device_id: "d2" };

const onDevices = jest.fn();
const onHome = jest.fn();

async function recovery(step: RecoveryStep, actions = recoveryActions()) {
  onDevices.mockClear();
  onHome.mockClear();
  await render(<HostRecoveryScreen step={step} actions={actions} host="Studio Mac" onReview={jest.fn()} onHome={onHome} onDevices={onDevices} onClose={jest.fn()} />);
  return actions;
}

/** A button's fill: the primary one is the page's main action. */
const fill = (label: string) => (StyleSheet.flatten(screen.getByLabelText(label).props.style) as { backgroundColor?: string }).backgroundColor;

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
    expect(screen.getByText("Recover access for other devices")).toBeTruthy();
    expect(screen.getByText("Use this computer if you lost access on your other devices. Your desktop App is already connected.")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Verify it's you"));
    expect(actions.verify).toHaveBeenCalled();
  });

  it("one back at the top (O60–O73): from the entry to the Host app, from any other step to recovery's entry; no footer Back, Done or Back to devices", async () => {
    let actions = await recovery({ step: "entry" });
    await fireEvent.press(screen.getByLabelText("Back to AlphaAvatar Host"));
    expect(onHome).toHaveBeenCalledTimes(1);
    for (const step of [{ step: "verified" }, { step: "canceled" }, { step: "not_verified" }, { step: "expired", operation: "b3Blbi1vcGVyYXRpb24tMQ" }, { step: "refused", code: "other_host" }] as RecoveryStep[]) {
      actions = await recovery(step);
      for (const label of ["Back", "Done", "Back to devices"]) expect(screen.queryByLabelText(label)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Back to recovery"));
      expect(actions.back).toHaveBeenCalledTimes(1);
      expect(onHome).not.toHaveBeenCalled();
    }
  });

  it("review of 3acfe649, item 1: no back at all while an operation or its result is pending: it is never dropped for a new one; Close stays, deciding nothing", async () => {
    const window = { generation: "g", opened_at: "2026-12-07T00:00:00Z", expires_at: "2099-01-01T00:00:00Z", reopened: true, ended: null };
    const operation = "b3Blbi1vcGVyYXRpb24tMQ";
    const pending: RecoveryStep[] = [
      { step: "verifying" },
      { step: "opening" },
      { step: "closing" },
      { step: "open", window, waiting: null, operation, kept: false },
      { step: "unknown", doing: "open", unread: false, pending: false, operation },
      { step: "another_host", operation },
    ];
    for (const step of pending) {
      const actions = await recovery(step);
      for (const label of ["Back to recovery", "Back to AlphaAvatar Host", "Back", "Back to devices"]) expect(screen.queryByLabelText(label)).toBeNull();
      expect(screen.getByLabelText("Close")).toBeTruthy();
      expect(actions.back).not.toHaveBeenCalled();
      expect(onHome).not.toHaveBeenCalled();
    }
    // What a result not known offers is checking that very operation.
    const actions = await recovery({ step: "unknown", doing: "open", unread: false, pending: false, operation });
    await fireEvent.press(screen.getByLabelText("Continue checking"));
    expect(actions.check).toHaveBeenCalledTimes(1);
    expect(actions.verify).not.toHaveBeenCalled();
    expect(actions.allowBrowser).not.toHaveBeenCalled();
  });

  it("in Chinese: recovery in the App's terms", async () => {
    await render(
      <TextProvider language="zh-Hans" system="zh-Hans">
        <HostRecoveryScreen step={{ step: "verified" }} actions={recoveryActions()} host="Studio Mac" onReview={jest.fn()} onHome={jest.fn()} onDevices={jest.fn()} onClose={jest.fn()} />
      </TextProvider>,
    );
    expect(screen.getByText("恢复访问权限")).toBeTruthy();
    for (const label of ["查看设备", "浏览器访问（高级）", "邀请设备", "返回恢复", "关闭"]) expect(screen.getByLabelText(label)).toBeTruthy();
  });

  it("O61: the prompt can be cancelled", async () => {
    const actions = await recovery({ step: "verifying" });
    await fireEvent.press(screen.getByLabelText("Cancel authentication"));
    expect(actions.cancelVerification).toHaveBeenCalled();
  });

  it("O62: inviting a device and reviewing devices open Devices & access; a browser request stays here", async () => {
    const actions = await recovery({ step: "verified" });
    await fireEvent.press(screen.getByLabelText("Invite a device"));
    expect(onDevices).toHaveBeenLastCalledWith(true);
    await fireEvent.press(screen.getByLabelText("Review devices"));
    expect(onDevices).toHaveBeenLastCalledWith(false);
    await fireEvent.press(screen.getByLabelText("Browser access (advanced)"));
    expect(actions.allowBrowser).toHaveBeenCalled();
  });

  it("O64: open for one request, its time left, closable; O72: a request received still to decide", async () => {
    const window = { generation: "g", opened_at: "2026-12-07T00:00:00Z", expires_at: "2099-01-01T00:00:00Z", reopened: true, ended: null };
    const actions = await recovery({ step: "open", window, waiting: null, operation: "b3Blbi1vcGVyYXRpb24tMQ", kept: false });
    expect(screen.getByText(/One request · \d+:\d\d remaining/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Close request window"));
    expect(actions.closeWindow).toHaveBeenCalled();
  });

  it("O67, O68: still locked, said apart", async () => {
    await recovery({ step: "not_verified" });
    expect(screen.getByText("Could not verify it's you")).toBeTruthy();
  });

  it("O66: a change not known is checked, never done again; one the Host still makes is said so", async () => {
    const actions = await recovery({ step: "unknown", doing: "open", unread: false, pending: false, operation: "b3Blbi1vcGVyYXRpb24tMQ" });
    expect(screen.getByText("Still checking the result")).toBeTruthy();
    expect(screen.queryByLabelText("Browser access (advanced)")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Continue checking"));
    expect(actions.check).toHaveBeenCalled();
    await recovery({ step: "unknown", doing: "open", unread: false, pending: true, operation: "b3Blbi1vcGVyYXRpb24tMQ" });
    expect(screen.getByText(/has your change and is still making it/)).toBeTruthy();
  });

  it("a request taken by the window: approved said so, never that the window expired with nobody authorized", async () => {
    const taken = { generation: "g", opened_at: "2026-12-07T00:00:00Z", expires_at: "2026-12-07T00:10:00Z", reopened: true, ended: "taken" as const };
    await recovery({ step: "decided", request: APPROVED, window: taken, operation: "b3Blbi1vcGVyYXRpb24tMQ", access: "current" });
    expect(screen.getByText("A request was approved")).toBeTruthy();
    expect(screen.getByText("“Family browser” has access")).toBeTruthy();
    expect(screen.getByText("It took this request and closed")).toBeTruthy();
    expect(screen.queryByText(/No client was authorized/)).toBeNull();
    expect(screen.queryByText("The waiting time ended")).toBeNull();
  });

  it("an approval whose access was removed since, or could not be read: never \"has access\"", async () => {
    await recovery({ step: "decided", request: APPROVED, window: null, operation: "b3Blbi1vcGVyYXRpb24tMQ", access: "gone" });
    expect(screen.getByText("A request was approved earlier")).toBeTruthy();
    expect(screen.getByText("Its access was removed since")).toBeTruthy();
    expect(screen.queryByText(/” has access/)).toBeNull();
    const actions = await recovery({ step: "decided", request: { ...APPROVED, state: "completed" }, window: null, operation: "b3Blbi1vcGVyYXRpb24tMQ", access: "unchecked" });
    expect(screen.getByText("Current access isn't confirmed")).toBeTruthy(); // O37, unreadable
    expect(screen.getByText("Not confirmed")).toBeTruthy();
    expect(screen.queryByText(/” has access/)).toBeNull();
    expect(fill("Check current access")).toBe(colors.primary);
    await fireEvent.press(screen.getByLabelText("Check current access"));
    expect(actions.check).toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Review devices"));
    expect(onDevices).toHaveBeenLastCalledWith(false);
  });

  it("another Host's answer: not used, nothing concluded from it; its device read says nothing of this approval", async () => {
    let actions = await recovery({ step: "another_host", operation: "b3Blbi1vcGVyYXRpb24tMQ" });
    expect(screen.getByText("Another Host answered")).toBeTruthy();
    for (const said of ["Its access was removed since", "Browser request window closed", "The waiting time ended"]) expect(screen.queryByText(said)).toBeNull();
    await fireEvent.press(screen.getByLabelText("Check again"));
    expect(actions.check).toHaveBeenCalled();
    actions = await recovery({ step: "decided", request: APPROVED, window: null, operation: "b3Blbi1vcGVyYXRpb24tMQ", access: "other_host" });
    expect(screen.getByText("Not confirmed")).toBeTruthy();
    expect(screen.getByText(/its devices say nothing of this approval's access/)).toBeTruthy();
    for (const said of ["Its access was removed since", /” has access/]) expect(screen.queryByText(said)).toBeNull();
    await fireEvent.press(screen.getByLabelText("Check current access"));
    expect(actions.check).toHaveBeenCalled();
  });

  it("a change a different Host refused, or no Host to send it to: nothing opened or closed, said so", async () => {
    await recovery({ step: "refused", code: "other_host" });
    expect(screen.getByText("A different Host answered")).toBeTruthy();
    expect(screen.getByText("A different Host is answering on this computer right now. Nothing was opened or closed.")).toBeTruthy();
    await recovery({ step: "refused", code: "host_unavailable" });
    expect(screen.getByText("This computer's Host couldn't be read")).toBeTruthy();
  });

  it("the first authorization's window: shown open with no time limit and nothing to close; a close the Host kept is said so", async () => {
    const first = { generation: "g1", opened_at: "2026-12-07T00:00:00Z", expires_at: null, reopened: false, ended: null };
    await recovery({ step: "open", window: first, waiting: null, operation: "b3Blbi1vcGVyYXRpb24tMQ", kept: true });
    expect(screen.getByText("Initial access is open")).toBeTruthy(); // O64, initial
    expect(screen.getByText("Initial authorization")).toBeTruthy();
    expect(screen.getByText("This initial window can't be closed here. Leaving this page keeps it open.")).toBeTruthy();
    expect(screen.getByText(/kept this window open: its first authorization is still open/)).toBeTruthy();
    expect(screen.queryByLabelText("Close request window")).toBeNull();
    for (const closed of ["Browser request window closed", "No new request can enter this window"]) expect(screen.queryByText(closed)).toBeNull();
  });

  it("an operation the Host keeps no record of: neither closed nor expired is said, nor that nobody was approved", async () => {
    await recovery({ step: "untold", doing: "open" });
    expect(screen.getByText("Earlier result can't be recovered")).toBeTruthy(); // O73: Review devices only
    expect(screen.getAllByRole("button").map((button) => button.props.accessibilityLabel)).not.toContain("Verify again");
    await fireEvent.press(screen.getByLabelText("Review devices"));
    expect(onDevices).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText(/No client was authorized/)).toBeNull();
    expect(screen.queryByText("Browser request window closed")).toBeNull();
  });

  it("O65: its time ended says only that no more requests enter; what entered it is checked, never assumed", async () => {
    const actions = await recovery({ step: "expired", operation: "b3Blbi1vcGVyYXRpb24tMQ" });
    expect(screen.getByText("The waiting time ended")).toBeTruthy();
    expect(screen.getByText("No more requests can enter this window")).toBeTruthy();
    expect(screen.queryByText(/No client was authorized/)).toBeNull();
    await fireEvent.press(screen.getByLabelText("Check request result"));
    expect(actions.check).toHaveBeenCalled();
  });
});
