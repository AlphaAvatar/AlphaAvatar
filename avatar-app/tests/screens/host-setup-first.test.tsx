/**
 * Setting up a configuration and restarting a Host from the App (Batch 3 Setup unit D; Setup ·
 * first use B0, BName, BCheck, BUnknown, BDefault, MStep, MChecked, REnabled, and Restart
 * RConfirm, RConnect, RFail, RStale, ROk): created installing nothing, a name taken offered
 * another; its steps in order, where it stands; enabled only once its own check passed; every
 * end of that check with a way on; the start held until the Host is read not to need a restart; a
 * restart confirmed with what it stops, the safe action first, followed until the Host runs what
 * was installed, then back to the Setup it came from. At the four sizes and 320 points at 200%,
 * and in Chinese with no English.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";

import { TextProvider } from "../../src/i18n";
import { BundleSetupScreen, type BundleSetupProps } from "../../src/screens/settings/hosts/host/setup/first/BundleSetupScreen";
import { RestartScreen, type RestartProps } from "../../src/screens/settings/hosts/host/RestartScreen";
import type { SetupFlow } from "../../src/services/hosts/host/setup/edit/drafts";
import type { BundleSetupState } from "../../src/services/hosts/host/setup/first/bundle-setup";
import type { HostRestartState } from "../../src/services/hosts/host/host-restart";
import { MOBILE, NOW, connected, savedHost } from "../support/screens";
import { englishShown } from "../support/no-english";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
const mockSize = { width: 1440, scale: 1 };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(mockSize.width, mockSize.scale) };
});

beforeEach(() => {
  mockSize.width = 1440;
  mockSize.scale = 1;
});

const SIZES = [
  [1920, 1],
  [1440, 1],
  [1024, 1],
  [390, 1],
  [320, 2],
] as const;
const buttons = () => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);
const zh = (element: ReactElement) => (
  <TextProvider language="zh-Hans" system="en">
    {element}
  </TextProvider>
);

const FLOW: SetupFlow = { id: "flow-1xxxxxxxxxxxxxxxx", bundle: "studio", origin: "new", stage: "settings", checked: null, stopped: null, enabling: null, at: NOW };
const flow = (change: Partial<SetupFlow> = {}): Partial<BundleSetupState> => ({ creation: { state: "created", name: "studio" }, record: "read", flow: { ...FLOW, ...change } });

function setup(entry: ReturnType<typeof savedHost>, state: Partial<BundleSetupState> = {}, more: Partial<BundleSetupProps> = {}) {
  const props: BundleSetupProps = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    state: { creation: { state: "none" }, flow: null, record: "none", unsaved: false, reread: "none", asked: { step: "idle" }, check: null, enabling: { state: "none" }, restart: { state: "reading" }, ...state },
    onCreate: jest.fn(),
    onRecheck: jest.fn(),
    onEdit: jest.fn(),
    onFeatures: jest.fn(),
    onCredentials: jest.fn(),
    onAdvance: jest.fn(),
    onCheck: jest.fn(),
    onCheckAsked: jest.fn(),
    onStopCheck: jest.fn(),
    onReadAgain: jest.fn(),
    onNotNow: jest.fn(),
    onNewCheck: jest.fn(),
    onReconnect: jest.fn(),
    onEnable: jest.fn(),
    onKeepDefault: jest.fn(),
    onReadDefault: jest.fn(),
    onReopen: jest.fn(),
    onReadRestart: jest.fn(),
    onRestart: jest.fn(),
    onStart: jest.fn(),
    onDrop: jest.fn(),
    onBack: jest.fn(),
    ...more,
  };
  return { props, element: <BundleSetupScreen {...props} /> };
}

function restart(entry: ReturnType<typeof savedHost>, state: HostRestartState, more: Partial<RestartProps> = {}) {
  const props: RestartProps = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    state,
    needed: true,
    avatarActive: true,
    onRestart: jest.fn(),
    onCheck: jest.fn(),
    onRecheck: jest.fn(),
    onDone: jest.fn(),
    onStart: jest.fn(),
    onBack: jest.fn(),
    ...more,
  };
  return { props, element: <RestartScreen {...props} /> };
}

describe("a configuration set up from the App", () => {
  it.each(SIZES)("at %i points, text ×%i: named and created only, enabling nothing; a name taken offers a free one", async (width, scale) => {
    mockSize.width = width;
    mockSize.scale = scale;
    const entry = savedHost();
    const shown = setup(entry);
    const page = await render(shown.element);
    expect(screen.getByText("Creating the settings won’t enable them. Only a successful check can make them eligible to be the default.")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Configuration name"), "studio");
    await fireEvent.press(screen.getByRole("button", { name: "Create and continue" }));
    expect(shown.props.onCreate).toHaveBeenCalledWith("studio", "studio");

    const { state: _was, ...handlers } = shown.props;
    await page.rerender(<BundleSetupScreen {...handlers} state={{ ...shown.props.state, creation: { state: "taken", name: "studio", free: "studio2" } }} />);
    expect(screen.getByText("studio already exists · Try studio2")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Create studio2" }));
    expect(shown.props.onCreate).toHaveBeenLastCalledWith("studio2", "studio2");
  });

  it("created: its steps in order (BSteps), where it stands, each on its own page", async () => {
    const entry = savedHost();
    const created = setup(entry, flow());
    const page = await render(created.element);
    expect(screen.getByRole("header", { name: "Settings created" })).toBeTruthy();
    expect(screen.getByText("Current · Choose features and models")).toBeTruthy();
    expect(screen.getByText("Only if needed")).toBeTruthy();
    expect(screen.getByText("Confirm later")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Choose features" }));
    expect(created.props.onFeatures).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(created.props.onAdvance).toHaveBeenCalledWith("credentials");

    const keys = setup(entry, flow({ stage: "credentials" }));
    await page.rerender(keys.element);
    expect(screen.getByRole("header", { name: "Continue setting up studio" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Credentials" }));
    expect(keys.props.onCredentials).toHaveBeenCalled();

    const checking = setup(entry, flow({ stage: "check" }));
    await page.rerender(checking.element);
    expect(screen.getAllByText("Done")).toHaveLength(2);
    expect(screen.getByText("After the check, choose whether to enable studio. Restart the Host only if needed, then confirm startup.")).toBeTruthy();
    expect(buttons().indexOf("Check settings")).toBeLessThan(buttons().indexOf("Choose features"));
    await fireEvent.press(screen.getByRole("button", { name: "Check settings" }));
    expect(checking.props.onCheck).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Stop this setup" }));
    expect(checking.props.onDrop).toHaveBeenCalled();
  });

  it("every end of its own check has a way on (BCheck, BUnknown, BCheckFailed, BSummary, BRefused, BChanged)", async () => {
    const entry = savedHost();
    const running = setup(entry, { ...flow({ stage: "check" }), asked: { step: "sending", change: "check" } });
    const page = await render(running.element);
    expect(screen.getByRole("header", { name: "Checking saved settings" })).toBeTruthy();
    expect(screen.getByText(/Unchanged until you choose Enable/)).toBeTruthy();

    const lost = setup(entry, { ...flow({ stage: "check" }), asked: { step: "unknown", change: "check", why: "no_answer", final: false } });
    await page.rerender(lost.element);
    expect(screen.getByRole("header", { name: "Waiting for the check result" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Check result" }));
    expect(lost.props.onCheckAsked).toHaveBeenCalled();
    expect(lost.props.onCheck).not.toHaveBeenCalled(); // Read back, never asked anew

    const failed = setup(entry, { ...flow({ stage: "check" }), asked: { step: "ended", change: "check", operation: null, summary: null }, check: { state: "refused", problems: [], detail: "voice.stt.plugin is not offered" } });
    await page.rerender(failed.element);
    expect(screen.getByRole("header", { name: "Check didn’t pass" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review settings" }));
    expect(failed.props.onFeatures).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(failed.props.onCheck).toHaveBeenCalled();

    const summary = setup(entry, { ...flow({ stage: "check" }), check: { state: "summary", ended: "succeeded" } });
    await page.rerender(summary.element);
    expect(screen.getByRole("header", { name: "Only a summary remains" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(summary.props.onCheck).toHaveBeenCalled();

    const refused = setup(entry, { ...flow({ stage: "check" }), asked: { step: "refused", change: "check", code: "operation_in_progress", details: null } });
    await page.rerender(refused.element);
    expect(screen.getByRole("header", { name: "Check didn’t start" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(refused.props.onCheck).toHaveBeenCalled();

    const changed = setup(entry, { ...flow({ stage: "check" }), check: { state: "passed" }, enabling: { state: "changed" } });
    await page.rerender(changed.element);
    expect(screen.getByRole("header", { name: "Settings changed after the check" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "View settings" }));
    expect(changed.props.onFeatures).toHaveBeenCalled();
    expect(changed.props.onEnable).not.toHaveBeenCalled();
  });

  it("a check no reading can tell: stopped as asked, its settings read again, then a new check only as confirmed (BEnd, BStoreFail, BStopped, BRead, BReadFail, BNew)", async () => {
    const entry = savedHost();
    const gone = setup(entry, { ...flow({ stage: "check" }), asked: { step: "unknown", change: "check", why: "forgotten", final: true } });
    const page = await render(gone.element);
    expect(screen.getByRole("header", { name: "Check result unknown" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Stop tracking" }));
    expect(gone.props.onStopCheck).toHaveBeenCalled();

    const unsaved = setup(entry, { ...flow({ stage: "check" }), unsaved: true, asked: { step: "unknown", change: "check", why: "forgotten", final: true } });
    await page.rerender(unsaved.element);
    expect(screen.getByRole("header", { name: "Tracking hasn’t stopped" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Stop tracking" }));
    expect(unsaved.props.onStopCheck).toHaveBeenCalled();

    const stopped = setup(entry, flow({ stage: "check", stopped: { at: NOW } }));
    await page.rerender(stopped.element);
    expect(screen.getByRole("header", { name: "Tracking stopped" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start new check" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Read settings" }));
    expect(stopped.props.onReadAgain).toHaveBeenCalled();

    await page.rerender(setup(entry, { ...flow({ stage: "check", stopped: { at: NOW } }), reread: "reading" }).element);
    expect(screen.getByRole("header", { name: "Reading saved settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start new check" })).toBeNull();

    const failed = setup(entry, { ...flow({ stage: "check", stopped: { at: NOW } }), reread: "failed" });
    await page.rerender(failed.element);
    expect(screen.getByRole("header", { name: "Couldn’t confirm the settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start new check" })).toBeNull();

    const read = setup(entry, { ...flow({ stage: "check", stopped: { at: NOW } }), reread: "read" });
    await page.rerender(read.element);
    expect(screen.getByRole("header", { name: "Start a new check?" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Not now" }));
    expect(read.props.onNotNow).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Start new check" }));
    expect(read.props.onNewCheck).toHaveBeenCalled();
  });

  it("enabled as chosen (MChecked); a known failure split by whether a default was set; an enable not known read first (BEnablePending, BEnableReadFail)", async () => {
    const entry = savedHost();
    const passed = setup(entry, flow({ stage: "check", checked: { key: "a".repeat(22), files: { "bundles/studio": "r1" } } }));
    const page = await render(passed.element);
    expect(screen.getByRole("header", { name: "studio passed the check" })).toBeTruthy();
    expect(screen.getByText(/Your choice: Enable studio or leave the default unchanged/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Enable studio" }));
    expect(passed.props.onEnable).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Keep default unchanged" }));
    expect(passed.props.onKeepDefault).toHaveBeenCalled(); // Kept, checked, for later

    const withDefault = setup(entry, { ...flow({ stage: "check" }), check: { state: "passed" }, enabling: { state: "failed", code: "forbidden", before: "home" } });
    await page.rerender(withDefault.element);
    expect(screen.getByRole("header", { name: "studio isn’t enabled yet" })).toBeTruthy();
    expect(screen.getByText(/Your original default is still in use/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep current default" })).toBeTruthy();
    const noDefault = setup(entry, { ...flow({ stage: "check" }), check: { state: "passed" }, enabling: { state: "failed", code: "forbidden", before: null } });
    await page.rerender(noDefault.element);
    expect(screen.getByText(/Couldn’t enable studio. No default is set/)).toBeTruthy();
    expect(screen.queryByText(/original default/)).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Retry enabling" }));
    expect(noDefault.props.onEnable).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Continue setup" }));
    expect(noDefault.props.onKeepDefault).toHaveBeenCalled();

    const pending = setup(entry, { ...flow({ stage: "check", checked: { key: "a".repeat(22), files: {} }, enabling: "unknown" }), enabling: { state: "unknown" } });
    await page.rerender(pending.element);
    expect(screen.getByRole("header", { name: "Is studio enabled?" })).toBeTruthy();
    expect(screen.queryByRole("header", { name: "studio passed the check" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Check status" }));
    expect(pending.props.onReadDefault).toHaveBeenCalled();

    const other = setup(entry, { ...flow({ stage: "check", checked: { key: "a".repeat(22), files: {} }, enabling: "unknown" }), enabling: { state: "unconfirmed", current: "home" } });
    await page.rerender(other.element);
    expect(screen.getByRole("header", { name: "Activation still unknown" })).toBeTruthy();
    expect(screen.getByText(/the default is now home/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep default unchanged" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(other.props.onReadDefault).toHaveBeenCalled();
  });

  it("enabled: the environment read before the start is offered (RReading, RUnread, REnabled, RReady)", async () => {
    const entry = savedHost();
    const reading = setup(entry, { ...flow({ stage: "restart" }), restart: { state: "reading" } });
    const page = await render(reading.element);
    expect(screen.getByRole("header", { name: "Checking before startup" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review start" })).toBeNull();

    const unread = setup(entry, { ...flow({ stage: "restart" }), restart: { state: "failed", message: "no route" } });
    await page.rerender(unread.element);
    expect(screen.getByRole("header", { name: "Can’t confirm the environment" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review start" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Read again" }));
    expect(unread.props.onReadRestart).toHaveBeenCalled();

    const needed = setup(entry, { ...flow({ stage: "restart" }), restart: { state: "read", needed: true } });
    await page.rerender(needed.element);
    expect(screen.getByText(/Restart the Host to use the installed features before starting Avatar/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review restart" }));
    expect(needed.props.onRestart).toHaveBeenCalled();

    const ready = setup(entry, { ...flow({ stage: "start" }), restart: { state: "read", needed: false } });
    await page.rerender(ready.element);
    expect(screen.getByRole("header", { name: "Ready to start" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review start" }));
    expect(ready.props.onStart).toHaveBeenCalled();
  });

  it("review of 950460a5: what this device keeps comes first: a record it cannot read (BStorage), a save it could not make, a passed result not kept", async () => {
    const entry = savedHost();
    const unreadable = setup(entry, { creation: { state: "created", name: "studio" }, record: "failed" });
    const page = await render(unreadable.element);
    expect(screen.getByRole("header", { name: "Can’t read setup progress" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check settings" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Read again" }));
    expect(unreadable.props.onReopen).toHaveBeenCalled();

    const notBegun = setup(entry, { creation: { state: "created", name: "studio" }, record: "none", unsaved: true });
    await page.rerender(notBegun.element);
    expect(screen.getAllByText(/couldn’t keep where this setup stands/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Check settings" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(notBegun.props.onReopen).toHaveBeenCalled();

    const unkept = setup(entry, { ...flow({ stage: "check" }), unsaved: true, check: { state: "passed" }, asked: { step: "ended", change: "check", operation: null, summary: null } });
    await page.rerender(unkept.element);
    expect(screen.getByRole("header", { name: "Couldn’t keep this check’s result" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(unkept.props.onReopen).toHaveBeenCalled();
  });

  it("review of 950460a5: a check refused as the Host stops or restarts (HStopping): reconnected, then reviewed and confirmed again (HReturn), never resent", async () => {
    const entry = savedHost();
    const refused = setup(entry, { ...flow({ stage: "check" }), asked: { step: "refused", change: "check", code: "host_stopping", details: null } });
    await render(refused.element);
    expect(screen.getByRole("header", { name: "Request not accepted" })).toBeTruthy();
    expect(screen.getByText(/We won’t resend it automatically/)).toBeTruthy();
    expect(refused.props.onCheck).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    expect(refused.props.onReconnect).toHaveBeenCalled();
    expect(screen.getByRole("header", { name: `Connected to ${entry.name}` })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(refused.props.onCheck).toHaveBeenCalledTimes(1);
  });

  it("a Host restarted: confirmed with what it stops, the safe action first; then followed until it runs what was installed", async () => {
    const entry = savedHost();
    const asking = restart(entry, { asked: { step: "idle" }, back: null });
    const page = await render(asking.element);
    expect(screen.getByText("The current call and active sessions will end.")).toBeTruthy();
    expect(buttons().indexOf("Not now")).toBeLessThan(buttons().indexOf("Restart Host"));
    await fireEvent.press(screen.getByRole("button", { name: "Restart Host" }));
    expect(asking.props.onRestart).toHaveBeenCalled();

    const ended = "2026-12-28T10:05:00+00:00";
    await page.rerender(restart(entry, { asked: { step: "idle" }, back: { endedAt: ended, state: "waiting", ready: null } }).element);
    expect(screen.getByRole("header", { name: "Reconnecting automatically" })).toBeTruthy();
    await page.rerender(restart(entry, { asked: { step: "idle" }, back: { endedAt: ended, state: "late", ready: null } }).element);
    expect(screen.getByText(/Don’t request another restart while the result is unknown/)).toBeTruthy();
    await page.rerender(restart(entry, { asked: { step: "idle" }, back: { endedAt: ended, state: "back", ready: "stale" } }).element);
    expect(screen.getByRole("header", { name: "Connected · Not ready" })).toBeTruthy();
    const ready = restart(entry, { asked: { step: "idle" }, back: { endedAt: ended, state: "back", ready: "ready" } });
    await page.rerender(ready.element);
    await fireEvent.press(screen.getByRole("button", { name: "Review start" }));
    expect(ready.props.onStart).toHaveBeenCalled();
    // Opened from a Setup under way: back to it, not to a start of its own.
    const fromSetup = restart(entry, { asked: { step: "idle" }, back: { endedAt: ended, state: "back", ready: "ready" } }, { setup: "studio" });
    await page.rerender(fromSetup.element);
    expect(screen.queryByRole("button", { name: "Review start" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Continue setup" }));
    expect(fromSetup.props.onStart).toHaveBeenCalled();
    await page.rerender(restart(entry, { asked: { step: "refused", change: "restart", code: "restart_unavailable", details: null }, back: null }).element);
    expect(screen.getByRole("header", { name: "Restart unavailable" })).toBeTruthy();
  });

  it("in Chinese, with no English left", async () => {
    const entry = savedHost();
    const page = await render(zh(setup(entry).element));
    expect(englishShown([])).toEqual([]);
    for (const state of [
      flow(),
      flow({ stage: "check", stopped: { at: NOW } }),
      { ...flow({ stage: "restart" }), restart: { state: "failed" as const, message: "" } },
      { ...flow({ stage: "check" }), check: { state: "summary" as const, ended: "" } },
      { creation: { state: "created" as const, name: "studio" }, record: "failed" as const },
      { ...flow({ stage: "check" }), unsaved: true, check: { state: "passed" as const }, asked: { step: "ended" as const, change: "check" as const, operation: null, summary: null } },
      { ...flow({ stage: "check" }), enabling: { state: "unconfirmed" as const, current: "home" } },
      { ...flow({ stage: "check", stopped: { at: NOW } }), reread: "read" as const },
      { ...flow({ stage: "check" }), asked: { step: "refused" as const, change: "check" as const, code: "host_stopping", details: null } },
      { ...flow({ stage: "start" }), restart: { state: "read" as const, needed: false } },
      { ...flow({ stage: "check" }), check: { state: "passed" as const }, enabling: { state: "failed" as const, code: "forbidden", before: null } },
    ]) {
      await page.rerender(zh(setup(entry, state).element));
      expect(englishShown([entry.name, "studio", "home", "forbidden", "host_stopping"])).toEqual([]);
    }
    await page.rerender(zh(restart(entry, { asked: { step: "idle" }, back: null }).element));
    expect(englishShown([entry.name])).toEqual([]);
  });
});
