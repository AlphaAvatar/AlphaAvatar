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

const FLOW: SetupFlow = { id: "flow-1xxxxxxxxxxxxxxxx", bundle: "studio", origin: "new", stage: "settings", checked: null, stopped: null, at: NOW };
const flow = (change: Partial<SetupFlow> = {}): Partial<BundleSetupState> => ({ creation: { state: "created", name: "studio" }, flow: { ...FLOW, ...change } });

function setup(entry: ReturnType<typeof savedHost>, state: Partial<BundleSetupState> = {}, more: Partial<BundleSetupProps> = {}) {
  const props: BundleSetupProps = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    state: { creation: { state: "none" }, flow: null, kept: true, asked: { step: "idle" }, check: null, enabling: { state: "none" }, restart: { state: "reading" }, ...state },
    onCreate: jest.fn(),
    onRecheck: jest.fn(),
    onEdit: jest.fn(),
    onFeatures: jest.fn(),
    onCredentials: jest.fn(),
    onAdvance: jest.fn(),
    onCheck: jest.fn(),
    onCheckAsked: jest.fn(),
    onStopCheck: jest.fn(),
    onNewCheck: jest.fn(),
    onEnable: jest.fn(),
    onReadDefault: jest.fn(),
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
  it.each(SIZES)("at %i points, text ×%i: named and created, installing nothing; a name taken offers a free one", async (width, scale) => {
    mockSize.width = width;
    mockSize.scale = scale;
    const entry = savedHost();
    const shown = setup(entry);
    const page = await render(shown.element);
    expect(screen.getByText("Creating these settings won’t install anything or start Avatar.")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Configuration name"), "studio");
    await fireEvent.press(screen.getByRole("button", { name: "Create and continue" }));
    expect(shown.props.onCreate).toHaveBeenCalledWith("studio", "studio");

    const { state: _was, ...handlers } = shown.props;
    await page.rerender(<BundleSetupScreen {...handlers} state={{ ...shown.props.state, creation: { state: "taken", name: "studio", free: "studio2" } }} />);
    expect(screen.getByText("studio already exists · Try studio2")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Create studio2" }));
    expect(shown.props.onCreate).toHaveBeenLastCalledWith("studio2", "studio2");
  });

  it("created: its steps in order, where it stands, each on its own page; checked and enabled only after its credentials", async () => {
    const entry = savedHost();
    const created = setup(entry, flow());
    const page = await render(created.element);
    expect(screen.getByRole("header", { name: "Settings created" })).toBeTruthy();
    expect(screen.getAllByText("Features and models").length).toBeGreaterThan(0);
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
    expect(buttons().indexOf("Check and enable")).toBeLessThan(buttons().indexOf("Choose features"));
    await fireEvent.press(screen.getByRole("button", { name: "Check and enable" }));
    expect(checking.props.onCheck).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Stop this setup" }));
    expect(checking.props.onDrop).toHaveBeenCalled();
  });

  it("every end of its own check has a way on: failed, its summary alone, refused, not known, stopped, and saved since", async () => {
    const entry = savedHost();
    const failed = setup(entry, { ...flow({ stage: "check" }), asked: { step: "ended", change: "check", operation: null, summary: null }, check: { state: "refused", problems: [], detail: "voice.stt.plugin is not offered" } });
    const page = await render(failed.element);
    expect(screen.getByRole("header", { name: "Configuration not enabled" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(failed.props.onCheck).toHaveBeenCalled();

    const summary = setup(entry, { ...flow({ stage: "check" }), check: { state: "summary", ended: "succeeded" } });
    await page.rerender(summary.element);
    expect(screen.getByRole("header", { name: "Check result not kept" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(summary.props.onCheck).toHaveBeenCalled();

    const refused = setup(entry, { ...flow({ stage: "check" }), asked: { step: "refused", change: "check", code: "operation_in_progress", details: null } });
    await page.rerender(refused.element);
    expect(screen.getByRole("header", { name: "Check not started" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(refused.props.onCheck).toHaveBeenCalled();

    const lost = setup(entry, { ...flow({ stage: "check" }), asked: { step: "unknown", change: "check", why: "no_answer", final: false } });
    await page.rerender(lost.element);
    await fireEvent.press(screen.getByRole("button", { name: "Check status" }));
    expect(lost.props.onCheckAsked).toHaveBeenCalled();
    expect(lost.props.onCheck).not.toHaveBeenCalled(); // Read back, never asked anew

    const gone = setup(entry, { ...flow({ stage: "check" }), asked: { step: "unknown", change: "check", why: "forgotten", final: true } });
    await page.rerender(gone.element);
    await fireEvent.press(screen.getByRole("button", { name: "Stop tracking" }));
    expect(gone.props.onStopCheck).toHaveBeenCalled();

    const stopped = setup(entry, flow({ stage: "check", stopped: { at: NOW } }));
    await page.rerender(stopped.element);
    expect(screen.getByRole("header", { name: "Tracking stopped" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check and enable" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Start a new check" }));
    expect(stopped.props.onNewCheck).toHaveBeenCalled();

    const changed = setup(entry, { ...flow({ stage: "check" }), check: { state: "passed" }, enabling: { state: "changed" } });
    await page.rerender(changed.element);
    expect(screen.getByRole("header", { name: "Changed since the check" })).toBeTruthy();
    expect(changed.props.onEnable).not.toHaveBeenCalled();
  });

  it("enabled only as its own check passed; a default not set retried alone, said so where none was set; a restart first, the start held until read", async () => {
    const entry = savedHost();
    const passed = setup(entry, flow({ stage: "check", checked: { key: "a".repeat(22), files: { "bundles/studio": "r1" } } }));
    const page = await render(passed.element);
    expect(screen.getByRole("header", { name: "studio passed the check" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Enable studio" }));
    expect(passed.props.onEnable).toHaveBeenCalled();

    await page.rerender(setup(entry, { ...flow({ stage: "check" }), check: { state: "passed" }, enabling: { state: "failed", code: "forbidden", before: "home" } }).element);
    expect(screen.getByRole("header", { name: "studio isn’t enabled yet" })).toBeTruthy();
    expect(screen.getByText(/Your original default is still in use/)).toBeTruthy();
    await page.rerender(setup(entry, { ...flow({ stage: "check" }), check: { state: "passed" }, enabling: { state: "failed", code: "forbidden", before: null } }).element);
    expect(screen.getByText(/No default configuration is set yet/)).toBeTruthy();
    expect(screen.queryByText(/original default/)).toBeNull();

    const unread = setup(entry, { ...flow({ stage: "restart" }), restart: { state: "failed", message: "no route" } });
    await page.rerender(unread.element);
    expect(screen.getByText(/Avatar won’t start until it’s read/)).toBeTruthy();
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
    await fireEvent.press(screen.getByRole("button", { name: "Review start" }));
    expect(ready.props.onStart).toHaveBeenCalled();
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
    for (const state of [flow(), flow({ stage: "check", stopped: { at: NOW } }), { ...flow({ stage: "restart" }), restart: { state: "failed" as const, message: "" } }, { ...flow({ stage: "check" }), check: { state: "summary" as const, ended: "" } }]) {
      await page.rerender(zh(setup(entry, state).element));
      expect(englishShown([entry.name, "studio"])).toEqual([]);
    }
    await page.rerender(zh(restart(entry, { asked: { step: "idle" }, back: null }).element));
    expect(englishShown([entry.name])).toEqual([]);
  });
});
