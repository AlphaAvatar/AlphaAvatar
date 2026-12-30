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
import { MOBILE, NOW, checkEnded, checkUnderWay, connected, savedHost } from "../support/screens";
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
    onSaveRefusal: jest.fn(),
    onKeepDefault: jest.fn(),
    onReadDefault: jest.fn(),
    onStopEnable: jest.fn(),
    onContinueEnabled: jest.fn(),
    onSaveEnabled: jest.fn(),
    onRecover: jest.fn(),
    onKeepMoved: jest.fn(),
    onReviewCheck: jest.fn(),
    onReviewEnable: jest.fn(),
    onReviewCreate: jest.fn(),
    canDrop: true,
    onReopen: jest.fn(),
    onReadRestart: jest.fn(),
    onRestart: jest.fn(),
    onStart: jest.fn(),
    onDrop: jest.fn(async () => true),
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
    onReview: jest.fn(),
    onReconnect: jest.fn(),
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
    expect(buttons().indexOf("Check settings")).toBeLessThan(buttons().indexOf("Stop this setup"));
    expect(screen.queryByRole("button", { name: "Choose features" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Check settings" }));
    expect(checking.props.onCheck).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Stop this setup" }));
    expect(checking.props.onDrop).not.toHaveBeenCalled();
    await fireEvent.press(screen.getAllByRole("button", { name: "Stop this setup" })[0]!);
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
    expect(screen.getByText("Current default: home")).toBeTruthy();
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

  it("review of 1bae6f9d: a check refused as the Host stops or restarts waits for a new check of the same Host, then goes back to its steps, never resent", async () => {
    const entry = savedHost();
    const state = { ...flow({ stage: "check" }), asked: { step: "refused" as const, change: "check" as const, code: "host_stopping", details: null } };
    const refused = (connection = connected(entry)) => setup(entry, state, { connection, onReconnect: shown.props.onReconnect, onReviewCheck: shown.props.onReviewCheck, onCheck: shown.props.onCheck });
    const shown = setup(entry, state);
    const page = await render(shown.element);
    expect(screen.getByRole("header", { name: "Request not accepted" })).toBeTruthy();
    expect(screen.getByText(/We won’t resend it automatically/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    expect(shown.props.onReconnect).toHaveBeenCalledTimes(1);
    // The Host was reachable before: that earlier result is not this reconnection's.
    expect(screen.getByRole("header", { name: `Reconnecting to ${entry.name}` })).toBeTruthy();
    expect(screen.queryByText(`${entry.name}: New connection · Same Host confirmed`)).toBeNull();
    await page.rerender(refused().element);
    expect(screen.getByRole("header", { name: `Reconnecting to ${entry.name}` })).toBeTruthy();
    expect(screen.getByText("Host identity: Not confirmed yet")).toBeTruthy();
    // Back from waiting: the refusal again.
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("header", { name: "Request not accepted" })).toBeTruthy();
    // A new check that did not reach the Host: said, reconnected again as asked.
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(refused(checkEnded(entry, 2, { reached: false })).element);
    expect(screen.getByRole("header", { name: "Can’t confirm the connection" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    expect(shown.props.onReconnect).toHaveBeenCalledTimes(3);
    // Reached, but another identity answering: not the same Host.
    const reached = checkEnded(entry, 3);
    const other = { ...reached, identity: reached.identity.freshness === "unknown" ? reached.identity : { ...reached.identity, value: { ...reached.identity.value, state: "changed" as const } } };
    await page.rerender(refused(other).element);
    expect(screen.getByRole("header", { name: "Can’t confirm the connection" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(refused(checkEnded(entry, 4)).element);
    expect(screen.getByRole("header", { name: `Connected to ${entry.name}` })).toBeTruthy();
    expect(screen.getByText(`${entry.name}: New connection · Same Host confirmed`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(shown.props.onReviewCheck).toHaveBeenCalledTimes(1);
    expect(shown.props.onCheck).not.toHaveBeenCalled();
  });

  it("review of 33f674ef: reconnecting counts the check begun after it was asked, once it ended, not one that only showed the identity so far", async () => {
    const entry = savedHost();
    const state = { ...flow({ stage: "check" }), asked: { step: "refused" as const, change: "check" as const, code: "host_stopping", details: null } };
    const shown = setup(entry, state);
    const refused = (connection: ReturnType<typeof connected>) => setup(entry, state, { connection, onReconnect: shown.props.onReconnect, onReviewCheck: shown.props.onReviewCheck });
    const page = await render(shown.element);
    // Asked with nothing under way: the new check has shown the same Host, but not yet read its
    // status: not reconnected yet; once it ended, reconnected.
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(refused(checkUnderWay(entry, 2)).element);
    expect(screen.getByRole("header", { name: `Reconnecting to ${entry.name}` })).toBeTruthy();
    await page.rerender(refused(checkEnded(entry, 2)).element);
    expect(screen.getByRole("header", { name: `Connected to ${entry.name}` })).toBeTruthy();
  });

  it("review of 33f674ef: reconnecting asked while a check begun before had shown the Host waits for the next check to end, never passing it over", async () => {
    const entry = savedHost();
    const state = { ...flow({ stage: "check" }), asked: { step: "refused" as const, change: "check" as const, code: "host_stopping", details: null } };
    const shown = setup(entry, state, { connection: checkUnderWay(entry, 2) });
    const refused = (connection: ReturnType<typeof connected>) => setup(entry, state, { connection, onReconnect: shown.props.onReconnect, onReviewCheck: shown.props.onReviewCheck });
    const page = await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    // The check under way when asked ends: not this reconnection.
    await page.rerender(refused(checkEnded(entry, 2, { checking: true })).element);
    expect(screen.getByRole("header", { name: `Reconnecting to ${entry.name}` })).toBeTruthy();
    // The one begun after it shows the Host, then ends: reconnected only then.
    await page.rerender(refused(checkUnderWay(entry, 3)).element);
    expect(screen.getByRole("header", { name: `Reconnecting to ${entry.name}` })).toBeTruthy();
    await page.rerender(refused(checkEnded(entry, 3)).element);
    expect(screen.getByRole("header", { name: `Connected to ${entry.name}` })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(shown.props.onReviewCheck).toHaveBeenCalledTimes(1);
  });

  it("review of 1bae6f9d: an enable or a creation refused as the Host stops is reviewed where it is confirmed, once the same Host is verified again", async () => {
    const entry = savedHost();
    const enabling = setup(entry, { ...flow({ stage: "check", checked: { key: "k", files: { "bundles/studio": "r1" } } }), enabling: { state: "stopping" } });
    const page = await render(enabling.element);
    expect(screen.getByText("Enable studio: Stopping or restarting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(setup(entry, { ...flow({ stage: "check", checked: { key: "k", files: { "bundles/studio": "r1" } } }), enabling: { state: "stopping" } }, { connection: checkEnded(entry, 2), onReviewEnable: enabling.props.onReviewEnable }).element);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(enabling.props.onReviewEnable).toHaveBeenCalled();
    expect(enabling.props.onEnable).not.toHaveBeenCalled();

    const creating = setup(entry, { creation: { state: "refused", name: "studio", code: "host_stopping", message: "" } });
    await page.rerender(creating.element);
    expect(screen.getByText("Create studio: Stopping or restarting")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await page.rerender(setup(entry, { creation: { state: "refused", name: "studio", code: "host_stopping", message: "" } }, { connection: checkEnded(entry, 2), onReviewCreate: creating.props.onReviewCreate }).element);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(creating.props.onReviewCreate).toHaveBeenCalled();
    expect(creating.props.onCreate).not.toHaveBeenCalled();
  });

  it("review of 1bae6f9d: an enable never confirmed (BEnablePending, BEnableReadFail, AUnavailable) can stop being tracked as confirmed (AEnd, AStopFail), then the Host read first (AStopped, ARead, AReadFail) before any choice (AActive, ACurrent, AConfirm)", async () => {
    const entry = savedHost();
    const checked = { key: "k", files: { "bundles/studio": "r1" } };
    const at = (enabling: BundleSetupState["enabling"], kept: SetupFlow["enabling"] = "unknown") => setup(entry, { ...flow({ stage: "check", checked, enabling: kept }), enabling });

    // Being read: nothing but reading it and leaving.
    const pending = at({ state: "unknown" }, "asked");
    const page = await render(pending.element);
    expect(screen.getByRole("header", { name: "Is studio enabled?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop tracking" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Check status" }));
    expect(pending.props.onReadDefault).toHaveBeenCalled();

    // Another default read: no proof it failed; stopping is confirmed first.
    const unconfirmed = at({ state: "unconfirmed", current: "home" });
    await page.rerender(unconfirmed.element);
    expect(screen.getByText(/A different default or no default doesn’t prove the request failed/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Stop tracking" }));
    expect(screen.getByRole("header", { name: "Stop tracking activation?" })).toBeTruthy();
    expect(screen.getByText(/This won’t cancel or repeat the request/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Keep tracking" }));
    expect(unconfirmed.props.onStopEnable).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Stop tracking" }));
    await fireEvent.press(screen.getAllByRole("button", { name: "Stop tracking" })[0]!);
    expect(unconfirmed.props.onStopEnable).toHaveBeenCalledTimes(1);
    // Not read: the same way out.
    const unavailable = at({ state: "unavailable" });
    await page.rerender(unavailable.element);
    expect(screen.getByRole("header", { name: "Can’t verify activation" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Read again" }));
    expect(unavailable.props.onReadDefault).toHaveBeenCalled();
    // Its stop not kept: tracked still, saved again as asked.
    const unkept = at({ state: "stopUnsaved" });
    await page.rerender(unkept.element);
    expect(screen.getByRole("header", { name: "Tracking hasn’t stopped" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Retry saving" }));
    expect(unkept.props.onStopEnable).toHaveBeenCalled();

    // Stopped: the Host read first, nothing else offered.
    const stopped = (current: string | null | undefined, reading = false, failed = false) => at({ state: "stopped", current, reading, failed }, "stopped");
    const first = stopped(undefined);
    await page.rerender(first.element);
    expect(screen.getByRole("header", { name: "Tracking stopped" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep default unchanged" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Read current default" }));
    expect(first.props.onReadDefault).toHaveBeenCalled();
    await page.rerender(stopped(undefined, true).element);
    expect(screen.getByText(/Nothing will be enabled/)).toBeTruthy();
    await page.rerender(stopped(undefined, false, true).element);
    expect(screen.getByRole("header", { name: "Can’t confirm the current default" })).toBeTruthy();
    // This bundle the default: said, no need to enable it again; on as chosen.
    const active = stopped("studio");
    await page.rerender(active.element);
    expect(screen.getByRole("header", { name: "studio is the current default" })).toBeTruthy();
    expect(screen.getByText(/It doesn’t tell us how the previous request ended/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Continue setup" }));
    expect(active.props.onContinueEnabled).toHaveBeenCalled();
    // Another: keep it, or a new enable reviewed and confirmed.
    const other = stopped("home");
    await page.rerender(other.element);
    expect(screen.getByRole("header", { name: "Choose what to do next" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Keep default unchanged" }));
    expect(other.props.onKeepDefault).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Review activation" }));
    expect(screen.getByRole("header", { name: "Enable studio now?" })).toBeTruthy();
    expect(screen.getByText(/This is a new request. The last outcome stays on record/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Not now" }));
    expect(screen.getByRole("header", { name: "Choose what to do next" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review activation" }));
    expect(other.props.onEnable).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Enable studio" }));
    expect(other.props.onEnable).toHaveBeenCalledTimes(1);
  });

  it("review of 1bae6f9d: enabled, its progress not kept (ASaveFail), saved again or read again only (ARecover, ARecoverFail, AChanged), never enabled again", async () => {
    const entry = savedHost();
    const checked = { key: "k", files: { "bundles/studio": "r1" } };
    const at = (enabling: BundleSetupState["enabling"]) => setup(entry, { ...flow({ stage: "check", checked, enabling: "asked" }), unsaved: true, enabling });
    const unsaved = at({ state: "enabled", kept: false });
    const page = await render(unsaved.element);
    expect(screen.getByRole("header", { name: "Enabled · Progress not saved" })).toBeTruthy();
    expect(screen.getByText(`${entry.name}: studio confirmed as the default`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Retry saving" }));
    expect(unsaved.props.onSaveEnabled).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Check status" }));
    expect(unsaved.props.onRecover).toHaveBeenCalled();
    for (const [enabling, header] of [
      [{ state: "recovering" }, "Checking saved settings"],
      [{ state: "recoverFailed" }, "Can’t recover progress yet"],
      [{ state: "enabled", kept: true }, "Enabled · Progress not saved"],
    ] as const) {
      await page.rerender(at(enabling).element);
      expect(screen.getByRole("header", { name: header })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
    }
    // The default another since: said, never set back; kept as it is, or read again.
    const moved = at({ state: "moved", current: "home" });
    await page.rerender(moved.element);
    expect(screen.getByRole("header", { name: "The default has changed" })).toBeTruthy();
    expect(screen.getByText("Earlier result: studio was enabled")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Keep current default" }));
    expect(moved.props.onKeepMoved).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Read again" }));
    expect(moved.props.onRecover).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Enable studio" })).toBeNull();
  });

  it("review of 1bae6f9d: stopping this setup is confirmed first (BDrop), ends only its guidance on this device, and one that could not be kept is said (BDropFail)", async () => {
    const entry = savedHost();
    const onDrop = jest.fn(async () => false);
    const steps = setup(entry, flow({ stage: "credentials" }), { onDrop });
    const page = await render(steps.element);
    await fireEvent.press(screen.getByRole("button", { name: "Stop this setup" }));
    expect(onDrop).not.toHaveBeenCalled();
    expect(screen.getByRole("header", { name: "Stop this setup?" })).toBeTruthy();
    expect(screen.getByText(`${entry.name}: Saved settings and keys will stay`)).toBeTruthy();
    expect(screen.getByText(/It won’t undo changes or cancel requests/)).toBeTruthy();
    expect(buttons().indexOf("Keep setting up")).toBeLessThan(buttons().indexOf("Stop this setup"));
    await fireEvent.press(screen.getByRole("button", { name: "Keep setting up" }));
    expect(screen.getByRole("header", { name: "Continue setting up studio" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Stop this setup" }));
    await fireEvent.press(screen.getByRole("button", { name: "Stop this setup" }));
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("header", { name: "Setup is still in progress" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Try stopping again" }));
    expect(onDrop).toHaveBeenCalledTimes(2);
    await fireEvent.press(await screen.findByRole("button", { name: "Continue setup" }));
    expect(screen.getByRole("header", { name: "Continue setting up studio" })).toBeTruthy();
    // Not offered while something of its own is held or tracked.
    await page.rerender(setup(entry, flow({ stage: "credentials" }), { canDrop: false }).element);
    expect(screen.queryByRole("button", { name: "Stop this setup" })).toBeNull();
  });

  it("review of 1bae6f9d: a restart refused as the Host was already stopping is reviewed here once a new check verified the same Host, never asked again on its own", async () => {
    const entry = savedHost();
    const state: HostRestartState = { asked: { step: "refused", change: "restart", code: "host_stopping", details: null }, back: null };
    const shown = restart(entry, state);
    const page = await render(shown.element);
    expect(screen.getByText(`Restart ${entry.name}: Stopping or restarting`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    expect(shown.props.onReconnect).toHaveBeenCalled();
    await page.rerender(restart(entry, state, { connection: checkEnded(entry, 2), onReview: shown.props.onReview }).element);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(shown.props.onReview).toHaveBeenCalled();
    expect(shown.props.onRestart).not.toHaveBeenCalled();
  });

  it("review of 33f674ef: an enable refused, that result not kept on this device, offers saving it again only (ARefuseSave)", async () => {
    const entry = savedHost();
    const checked = flow({ stage: "check", checked: { key: "k", files: { "bundles/studio": "r1" } }, enabling: "asked" });
    const page = await render(setup(entry, checked).element);
    for (const refused of [{ state: "failed" as const, code: "forbidden_here", before: "home" }, { state: "changed" as const }, { state: "stopping" as const }]) {
      const shown = setup(entry, { ...checked, unsaved: true, enabling: { state: "refusalUnsaved", refused, keep: { enabling: null } } });
      await page.rerender(shown.element);
      expect(screen.getByRole("header", { name: "Couldn’t save progress" })).toBeTruthy();
      // Field rows in one card under the bundle's name (review of 2e350a83: the original's layout).
      expect(screen.getByRole("header", { name: "studio" })).toBeTruthy();
      expect(screen.getByLabelText(`${entry.name}, Activation was refused`)).toBeTruthy();
      expect(screen.getByLabelText("This device, The refusal wasn’t saved")).toBeTruthy();
      expect(screen.getByLabelText("Next step, Save the result first")).toBeTruthy();
      expect(screen.getByText("studio wasn’t enabled by this request. Save the result on this device to continue. This won’t send another request.")).toBeTruthy();
      for (const offered of ["Enable studio", "Check settings", "Keep default unchanged", "Retry enabling", "Reconnect"]) expect(screen.queryByRole("button", { name: offered })).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: "Retry saving" }));
      expect(shown.props.onSaveRefusal).toHaveBeenCalledTimes(1);
      expect(shown.props.onEnable).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Leave for now" })).toBeTruthy();
    }
  });

  it("review of 33f674ef: tracking stopped and the check let go since offers checking again, not enabling, the earlier result still unknown (ARecheck)", async () => {
    const entry = savedHost();
    const page = await render(setup(entry).element);
    for (const enabling of [{ state: "stopped" as const, current: undefined, reading: false, failed: false }, { state: "stopped" as const, current: "home", reading: false, failed: false }]) {
      const shown = setup(entry, { ...flow({ stage: "check", checked: null, enabling: "stopped" }), enabling });
      await page.rerender(shown.element);
      expect(screen.getByRole("header", { name: "Check studio again" })).toBeTruthy();
      expect(screen.getByRole("header", { name: "studio" })).toBeTruthy();
      expect(screen.getByLabelText("Last activation, Tracking stopped · Outcome unknown")).toBeTruthy();
      expect(screen.getByLabelText("Saved files, Changed since the last check")).toBeTruthy();
      expect(screen.getByLabelText("Default configuration, No new activation requested")).toBeTruthy();
      expect(screen.getByText("Check the saved files again. If they pass, decide whether to enable studio. The earlier outcome stays unknown.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Review activation" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Read current default" })).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: "Check settings" }));
      expect(shown.props.onCheck).toHaveBeenCalledTimes(1);
      await fireEvent.press(screen.getByRole("button", { name: "Keep default unchanged" }));
      expect(shown.props.onKeepDefault).toHaveBeenCalledTimes(1);
    }
  });

  it("in Chinese, the pages of a request refused as the Host stops, with no English left", async () => {
    const entry = savedHost();
    const state = { ...flow({ stage: "check" }), asked: { step: "refused" as const, change: "check" as const, code: "host_stopping", details: null } };
    const page = await render(zh(setup(entry, state).element));
    expect(englishShown([entry.name, "studio"])).toEqual([]);
    await fireEvent.press(screen.getByRole("button", { name: "重新连接" }));
    expect(englishShown([entry.name, "studio"])).toEqual([]);
    await page.rerender(zh(setup(entry, state, { connection: checkEnded(entry, 2, { reached: false }) }).element));
    expect(englishShown([entry.name, "studio"])).toEqual([]);
    await fireEvent.press(screen.getByRole("button", { name: "重新连接" }));
    await page.rerender(zh(setup(entry, state, { connection: checkEnded(entry, 3) }).element));
    expect(screen.getByText(`${entry.name}：新连接已确认是原来的 Host`)).toBeTruthy();
    expect(englishShown([entry.name, "studio"])).toEqual([]);
    // The enable no longer tracked, its confirmation and stopping this setup, in Chinese too.
    const stopped = { ...flow({ stage: "check", checked: { key: "k", files: {} }, enabling: "stopped" as const }), enabling: { state: "stopped" as const, current: "home", reading: false, failed: false } };
    await page.rerender(zh(setup(entry, stopped).element));
    await fireEvent.press(screen.getByRole("button", { name: "查看启用设置" }));
    expect(englishShown([entry.name, "studio", "home"])).toEqual([]);
    for (const enabling of [{ state: "unavailable" as const }, { state: "stopUnsaved" as const }, { state: "recovering" as const }, { state: "recoverFailed" as const }, { state: "moved" as const, current: "home" }, { state: "stopped" as const, current: "studio", reading: false, failed: false }, { state: "stopped" as const, current: undefined, reading: true, failed: false }]) {
      await page.rerender(zh(setup(entry, { ...flow({ stage: "check", checked: { key: "k", files: {} }, enabling: "stopped" }), enabling }).element));
      expect(englishShown([entry.name, "studio", "home"])).toEqual([]);
    }
    await page.rerender(zh(setup(entry, { ...flow({ stage: "check", checked: null, enabling: "stopped" }), enabling: { state: "stopped", current: "home", reading: false, failed: false } }).element));
    expect(screen.getByRole("button", { name: "检查设置" })).toBeTruthy();
    expect(englishShown([entry.name, "studio", "home"])).toEqual([]);
    for (const refused of [{ state: "failed" as const, code: "forbidden_here", before: "home" }, { state: "changed" as const }, { state: "stopping" as const }]) {
      await page.rerender(zh(setup(entry, { ...flow({ stage: "check", checked: { key: "k", files: {} }, enabling: "asked" }), enabling: { state: "refusalUnsaved", refused, keep: { enabling: null } } }).element));
      expect(englishShown([entry.name, "studio", "home", "forbidden_here"])).toEqual([]);
    }
    await page.rerender(zh(setup(entry, { ...flow({ stage: "check", checked: { key: "k", files: {} }, enabling: "unknown" }), enabling: { state: "unconfirmed", current: "home" } }).element));
    await fireEvent.press(screen.getByRole("button", { name: "停止跟踪" }));
    expect(englishShown([entry.name, "studio", "home"])).toEqual([]);
    await page.rerender(zh(setup(entry, flow({ stage: "credentials" }), { onDrop: jest.fn(async () => false) }).element));
    await fireEvent.press(screen.getByRole("button", { name: "停止这次设置" }));
    expect(englishShown([entry.name, "studio"])).toEqual([]);
    await fireEvent.press(screen.getByRole("button", { name: "停止这次设置" }));
    expect(await screen.findByRole("header", { name: "这次设置仍在进行" })).toBeTruthy();
    expect(englishShown([entry.name, "studio"])).toEqual([]);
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
      { ...flow({ stage: "check", enabling: "stopped" }), enabling: { state: "stopped" as const, current: "home", reading: false, failed: true } },
      { ...flow({ stage: "check", enabling: "asked" }), enabling: { state: "enabled" as const, kept: false } },
      { ...flow({ stage: "check" }), enabling: { state: "stopping" as const } },
      { creation: { state: "refused" as const, name: "studio", code: "host_stopping", message: "" } },
    ]) {
      await page.rerender(zh(setup(entry, state).element));
      expect(englishShown([entry.name, "studio", "home", "forbidden", "host_stopping"])).toEqual([]);
    }
    await page.rerender(zh(restart(entry, { asked: { step: "idle" }, back: null }).element));
    expect(englishShown([entry.name])).toEqual([]);
  });
});
