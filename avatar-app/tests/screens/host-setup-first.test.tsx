/**
 * Setting up a configuration and restarting a Host from the App (Batch 3 Setup unit D; Setup ·
 * first use B0, BName, BCheck, BDefault, REnabled, and Restart RConfirm, RConnect, RFail, RStale,
 * ROk): created installing nothing, a name taken offered another; enabled only once checked; a
 * restart confirmed with what it stops, the safe action first, then followed until the Host runs
 * what was installed. At the four sizes and 320 points at 200%, and in Chinese with no English.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";

import { TextProvider } from "../../src/i18n";
import { BundleSetupScreen, type BundleSetupProps } from "../../src/screens/settings/hosts/host/setup/first/BundleSetupScreen";
import { RestartScreen, type RestartProps } from "../../src/screens/settings/hosts/host/RestartScreen";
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

function setup(entry: ReturnType<typeof savedHost>, state: Partial<BundleSetupState> = {}, more: Partial<BundleSetupProps> = {}) {
  const props: BundleSetupProps = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    state: { creation: { state: "none" }, asked: { step: "idle" }, check: null, enabling: { state: "none" }, ...state },
    restartNeeded: false,
    onCreate: jest.fn(),
    onRecheck: jest.fn(),
    onEdit: jest.fn(),
    onCredentials: jest.fn(),
    onCheck: jest.fn(),
    onCheckAsked: jest.fn(),
    onEnable: jest.fn(),
    onRestart: jest.fn(),
    onAvatar: jest.fn(),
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

  it("created: its other steps on their own pages, then checked and enabled; a default not changed retried alone; a restart first", async () => {
    const entry = savedHost();
    const created = setup(entry, { creation: { state: "created", name: "studio" } });
    const page = await render(created.element);
    expect(buttons().indexOf("Check and enable")).toBeLessThan(buttons().indexOf("Choose features"));
    await fireEvent.press(screen.getByRole("button", { name: "Credentials" }));
    expect(created.props.onCredentials).toHaveBeenCalledWith("studio");

    await page.rerender(setup(entry, { creation: { state: "created", name: "studio" }, check: { state: "passed" }, enabling: { state: "failed", code: "forbidden" } }).element);
    expect(screen.getByRole("header", { name: "studio isn’t enabled yet" })).toBeTruthy();
    expect(screen.getByText(/Retry only this step; nothing is saved again/)).toBeTruthy();

    const enabled = setup(entry, { creation: { state: "created", name: "studio" }, check: { state: "passed" }, enabling: { state: "enabled" } }, { restartNeeded: true });
    await page.rerender(enabled.element);
    expect(screen.getByText(/Restart the Host to use the installed features before starting Avatar/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review restart" }));
    expect(enabled.props.onRestart).toHaveBeenCalled();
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
    await page.rerender(restart(entry, { asked: { step: "refused", change: "restart", code: "restart_unavailable", details: null }, back: null }).element);
    expect(screen.getByRole("header", { name: "Restart unavailable" })).toBeTruthy();
  });

  it("in Chinese, with no English left", async () => {
    const entry = savedHost();
    const page = await render(zh(setup(entry).element));
    expect(englishShown([])).toEqual([]);
    await page.rerender(zh(restart(entry, { asked: { step: "idle" }, back: null }).element));
    expect(englishShown([entry.name])).toEqual([]);
  });
});
