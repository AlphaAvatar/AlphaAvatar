/**
 * A Host's Avatar page and its reviews (Batch 3): what a start would use, reviewed before anything
 * is sent; what was asked as the Host answers it (under way, not known with only a check of the
 * same request offered, failed, ended); start and stop only for a device holding manage access.
 */
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { TextProvider } from "../../src/i18n";
import type { OperationView } from "../../src/protocol";
import { AvatarReviewScreen, AvatarScreen, type AvatarReviewProps, type AvatarScreenProps } from "../../src/screens/settings/hosts/host/avatar/AvatarScreen";
import type { AvatarControlState } from "../../src/services/hosts/host/avatar/avatar-control";
import { current, type ConnectionState } from "../../src/services/hosts/host/connection/connection-view";
import type { HostEntry } from "../../src/services/hosts/host-registry";
import { MOBILE, NOW, avatarView, checkEnded, configList, connected, lost, recordedConfigs, runOf, savedHost } from "../support/screens";
import { englishShown } from "../support/no-english";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

beforeEach(() => {
  mockRouter.replace.mockClear();
});

const REVISION = `sha256:a71c${"0".repeat(56)}9e2f`;
const withDefault = { configs: current(configList({ bundles: [{ name: "home", revision: REVISION }], default_bundle: "home" }), NOW - 5_000) };
const IDLE: AvatarControlState = { step: "idle" };

function page(entry: HostEntry, connection: ConnectionState, control: AvatarControlState = IDLE, more: Partial<AvatarScreenProps> = {}) {
  const props: AvatarScreenProps = {
    entry,
    connection,
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    control,
    onCheck: jest.fn(),
    onDone: jest.fn(),
    onReviewStart: jest.fn(),
    onReviewStop: jest.fn(),
    onSetup: jest.fn(),
    onReconnect: jest.fn(),
    ...more,
  };
  return { props, element: <AvatarScreen {...props} /> };
}

function review(entry: HostEntry, connection: ConnectionState, change: "start" | "stop", control: AvatarControlState = IDLE, more: Partial<AvatarReviewProps> = {}) {
  const props: AvatarReviewProps = { entry, connection, now: NOW, client: MOBILE, problem: null, onRetry: jest.fn(), change, control, onConfirm: jest.fn(), onKeep: jest.fn(), onDone: jest.fn(), onReview: jest.fn(), onReconnect: jest.fn(), ...more };
  return { props, element: <AvatarReviewScreen {...props} /> };
}

const op = (state: OperationView["state"], more: Partial<OperationView> = {}): OperationView => ({
  id: "op1",
  kind: "avatar.start",
  target: { run: "r1", target: "home" },
  state,
  phase: state,
  progress: null, checks: null,
  cancellable: false,
  error: null,
  key: "k",
  requested_by: { kind: "device", device: "d" },
  created_at: "2026-12-01T10:41:00Z",
  started_at: null,
  ended_at: null,
  revision: 1,
  result: null,
  ...more,
});

describe("a Host's Avatar page", () => {
  it("stopped: what a start would use, the saved default with its revision, and a review of the start", async () => {
    const entry = savedHost();
    const shown = page(entry, connected(entry, withDefault));
    await render(shown.element);
    expect(screen.getByText("home · Revision a71c…9e2f")).toBeTruthy();
    expect(screen.getByText("Starting Avatar does not change the App's execution source or start Host management.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review start" }));
    expect(shown.props.onReviewStart).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Review stop" })).toBeNull();
  });

  it("offers no start without a saved default, or before the configuration is read", async () => {
    const entry = savedHost();
    await render(page(entry, connected(entry)).element);
    expect(screen.getByText("No saved default")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review start" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("review of 5cdf947, item 5: the Host's settings unreadable are said so, with its problem, never as no default (its real answer)", async () => {
    const entry = savedHost();
    const configs = recordedConfigs("configs-settings-problem");
    expect(configs.settings_problem).not.toBeNull();
    const shown = await render(page(entry, connected(entry, { configs: current(configs, NOW - 5_000) })).element);
    expect(screen.getByText("Saved settings unreadable")).toBeTruthy();
    expect(screen.getByText(configs.settings_problem!)).toBeTruthy();
    expect(screen.queryByText("No saved default")).toBeNull();
    expect(screen.queryByText(/Choose one in Setup/)).toBeNull();
    expect(screen.getByRole("button", { name: "Review start" }).props.accessibilityState).toMatchObject({ disabled: true });

    // Reviewing it says the same; nothing can be confirmed.
    await shown.unmount();
    await render(review(entry, connected(entry, { configs: current(configs, NOW - 5_000) }), "start").element);
    expect(screen.getByText("Saved settings unreadable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start Avatar" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("a saved default naming no saved bundle is said so, never as none set", async () => {
    const entry = savedHost();
    await render(page(entry, connected(entry, { configs: current(configList({ bundles: [], default_bundle: "home" }), NOW - 5_000) })).element);
    expect(screen.getByText("Saved default home not found")).toBeTruthy();
    expect(screen.queryByText("No saved default")).toBeNull();
  });

  it("review of 5cdf947, item 3: what this device keeps unreadable is said so; only Check again, nothing new to start", async () => {
    const entry = savedHost();
    const shown = page(entry, connected(entry, withDefault), { step: "storage", change: null });
    await render(shown.element);
    expect(screen.getByText("This device could not read its requests")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Review / })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Check again" }));
    expect(shown.props.onCheck).toHaveBeenCalledTimes(1);
  });

  it("review of 5cdf947, item 1: a start that failed as the bundle changed after it was reviewed says so, and a new review is offered", async () => {
    const entry = savedHost();
    const changed = op("failed", { error: { code: "configuration_changed", message: "Changed since it was reviewed: bundles/home" } });
    await render(page(entry, connected(entry, withDefault), { step: "ended", change: "start", operation: changed, summary: null }).element);
    expect(screen.getByText("The bundle was saved again after you reviewed it, so the Host started nothing. Review the start again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review another start" })).toBeTruthy();
  });

  it("running: its configuration and run, a quiet review of the stop, and saved changes not active said so", async () => {
    const entry = savedHost();
    const run = runOf({ id: "r1", state: "running", source: { bundle: "home", default: true, file: null }, target: "home" });
    const state = connected(entry, { ...withDefault, avatar: current(avatarView({ state: "running", run, restart_required: true, changed_files: ["bundles/home"] }), NOW - 5_000) });
    const shown = page(entry, state);
    await render(shown.element);
    expect(screen.getByText("home · Saved default")).toBeTruthy();
    expect(screen.getByText("Saved changes aren't active")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review stop" }));
    expect(shown.props.onReviewStop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Review start" })).toBeNull();
  });

  it("offers neither start nor stop to a device without manage access, nor here for this computer's Host", async () => {
    for (const entry of [savedHost({ credential: { scopes: ["pair"] } }), savedHost({ local: true })]) {
      const shown = await render(page(entry, connected(entry, withDefault)).element);
      expect(screen.getByText("Start and stop are unavailable here")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Review / })).toBeNull();
      await shown.unmount();
    }
  });

  it("with the management connection lost: current status unknown, the last one said as last known, nothing offered", async () => {
    const entry = savedHost();
    await render(page(entry, lost(connected(entry, withDefault))).element);
    expect(screen.getByText("Management connection unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Review / })).toBeNull();
  });

  it("a start accepted: under way, followed by itself (nothing to check by hand, the heading's mark processing), leaving cancels nothing; its following interrupted, a check of the same request offered (review of ad7a96fc)", async () => {
    const entry = savedHost();
    const shown = page(entry, connected(entry, withDefault), { step: "accepted", change: "start", operation: op("running"), stale: false });
    const view = await render(shown.element);
    expect(screen.getByText("Starting Avatar")).toBeTruthy();
    expect(screen.getByText("Following the original request. Leaving this page will not cancel it.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check start result" })).toBeNull();
    expect(screen.getByTestId("activity:run", { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Review / })).toBeNull();
    const stale = page(entry, connected(entry, withDefault), { step: "accepted", change: "start", operation: op("running"), stale: true });
    await view.rerender(stale.element);
    expect(screen.getByTestId("activity:interrupted", { includeHiddenElements: true })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Check start result" }));
    expect(stale.props.onCheck).toHaveBeenCalledTimes(1);
  });

  it("a start not known: never taken for one that did not run; only a check of the same request, no other start", async () => {
    const entry = savedHost();
    for (const why of ["no_answer", "forgotten", "unreadable"] as const) {
      const shown = page(entry, connected(entry, withDefault), { step: "unknown", change: "start", why, final: why === "forgotten" });
      const rendered = await render(shown.element);
      expect(screen.getByText("Start result unknown")).toBeTruthy();
      expect(screen.getByText("Do not start again")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Review / })).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: "Check start result" }));
      expect(shown.props.onCheck).toHaveBeenCalledTimes(1);
      // Only when no reading can tell can it be let go (its outcome still unknown).
      expect(screen.queryByRole("button", { name: "Done" }) !== null).toBe(why === "forgotten");
      await rendered.unmount();
    }
  });

  it("a start that failed: as the Host reported it, and only then another start reviewed", async () => {
    const entry = savedHost();
    const failed = op("failed", { error: { code: "avatar_configuration", message: "Cannot load application configuration" } });
    const shown = page(entry, connected(entry, withDefault), { step: "ended", change: "start", operation: failed, summary: null });
    await render(shown.element);
    expect(screen.getAllByText("Avatar did not start").length).toBeGreaterThan(0);
    expect(screen.getByText("Cannot load application configuration")).toBeTruthy();
    expect(screen.getByText("Only a confirmed failure can lead to a new start request.")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review another start" }));
    expect(shown.props.onReviewStart).toHaveBeenCalledTimes(1);
  });
});

describe("reviewing a start or a stop", () => {
  it("a start: its input, target and permission, then Keep stopped or Start Avatar", async () => {
    const entry = savedHost();
    const shown = review(entry, connected(entry, withDefault), "start");
    await render(shown.element);
    expect(screen.getByText("Start Avatar on My Mac?")).toBeTruthy();
    expect(screen.getByText("Avatar start is allowed")).toBeTruthy();
    const buttons = screen.getAllByRole("button").map((button) => button.props.accessibilityLabel);
    expect(buttons.indexOf("Keep stopped")).toBeLessThan(buttons.indexOf("Start Avatar"));
    await fireEvent.press(screen.getByRole("button", { name: "Start Avatar" }));
    expect(shown.props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while a start or stop asked from here is still held: it takes the page", async () => {
    const entry = savedHost();
    await render(review(entry, connected(entry, withDefault), "start", { step: "unknown", change: "start", why: "no_answer", final: false }).element);
    expect(screen.queryByRole("button", { name: "Start Avatar" })).toBeNull();
    expect(screen.getByText("Do not start again")).toBeTruthy();
  });

  it("review of 0924e25a, item 3 (worded as of 15f6629f): once sent, Back to Avatar: leaving stops only the waiting, the request may still run, and returning checks its outcome", async () => {
    const entry = savedHost();
    for (const change of ["start", "stop"] as const) {
      const run = runOf({ id: "r1", state: "running", source: { bundle: "home", default: true, file: null }, target: "home" });
      const state = change === "start" ? connected(entry, withDefault) : connected(entry, { ...withDefault, avatar: current(avatarView({ state: "running", run }), NOW - 5_000) });
      const shown = review(entry, state, change, { step: "sending", change });
      const rendered = await render(shown.element);
      expect(screen.getByText(change === "start" ? "Sending start request" : "Sending stop request")).toBeTruthy();
      expect(screen.getByText("Leaving stops the wait. The request may still run. Return to check the outcome of this request.")).toBeTruthy();
      expect(screen.getByText("Sending…")).toBeTruthy();
      for (const before of ["Keep stopped", "Keep running", "Start Avatar on My Mac?"]) expect(screen.queryByRole("button", { name: before })).toBeNull();
      await fireEvent.press(screen.getByRole("button", { name: "Back to Avatar" }));
      expect(shown.props.onKeep).toHaveBeenCalledTimes(1);
      expect(shown.props.onConfirm).not.toHaveBeenCalled();
      await rendered.unmount();
    }

    // Before anything is sent, the review keeps its own way out.
    await render(review(entry, connected(entry, withDefault), "start").element);
    expect(screen.getByRole("button", { name: "Keep stopped" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to Avatar" })).toBeNull();
  });

  it("review of 0924e25a, item 3: the sent state in Chinese shows no English the Chinese says otherwise", async () => {
    const entry = savedHost();
    await render(
      <TextProvider language="zh-Hans" system="zh-Hans">
        {review(entry, connected(entry, withDefault), "start", { step: "sending", change: "start" }).element}
      </TextProvider>,
    );
    expect(englishShown()).toEqual([]);
  });

  it("review of fb986d87, item 6: no start while whether the Host must restart first is being read or could not be read", async () => {
    const entry = savedHost();
    const reading = review(entry, connected(entry, withDefault), "start");
    const view = await render(<AvatarReviewScreen {...reading.props} held={{ state: "reading" }} />);
    expect(screen.getByText("Checking whether the Host must restart first. Start waits for this.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start Avatar" }).props.accessibilityState?.disabled).toBe(true);

    const onRead = jest.fn();
    await view.rerender(<AvatarReviewScreen {...reading.props} held={{ state: "failed", onRead }} />);
    expect(screen.getByText(/Couldn’t read whether the Host must restart first/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Start Avatar" }));
    expect(reading.props.onConfirm).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Read again" }));
    expect(onRead).toHaveBeenCalled();

    await view.rerender(<AvatarReviewScreen {...reading.props} held={null} />);
    await fireEvent.press(screen.getByRole("button", { name: "Start Avatar" }));
    expect(reading.props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("a refusal said where it was asked: nothing ran, then Done", async () => {
    const entry = savedHost();
    const shown = review(entry, connected(entry, withDefault), "start", { step: "refused", change: "start", code: "avatar_running", details: null });
    await render(shown.element);
    expect(screen.getByText("This Host refused the request (avatar_running). Nothing ran.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start Avatar" })).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Done" }));
    expect(shown.props.onDone).toHaveBeenCalledTimes(1);
  });

  it("a stop: the run as shown, and Stop Avatar as the final confirmation", async () => {
    const entry = savedHost();
    const run = runOf({ id: "r1", state: "running", source: { bundle: "home", default: false, file: null }, target: "home" });
    const shown = review(entry, connected(entry, { avatar: current(avatarView({ state: "running", run }), NOW - 5_000) }), "stop");
    await render(shown.element);
    expect(screen.getByText("Run r1")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Stop Avatar" }));
    expect(shown.props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("review of 1bae6f9d: a start or stop refused as the Host stops is reviewed again on its page once a new check verified the same Host, never resent", async () => {
    const entry = savedHost();
    const refused: AvatarControlState = { step: "refused", change: "start", code: "host_stopping", details: null };
    const shown = review(entry, connected(entry, withDefault), "start", refused);
    const view = await render(shown.element);
    expect(screen.getByText("Start Avatar: Stopping or restarting")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    expect(shown.props.onReconnect).toHaveBeenCalled();
    expect(screen.getByText(`Reconnecting to ${entry.name}`)).toBeTruthy();
    await view.rerender(review(entry, { ...checkEnded(entry, 2), configs: withDefault.configs }, "start", refused, { onReview: shown.props.onReview }).element);
    expect(screen.getByText(`Connected to ${entry.name}`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(shown.props.onReview).toHaveBeenCalled();
    expect(shown.props.onConfirm).not.toHaveBeenCalled();

    // Found on the Avatar page: reviewed on its own page, the stop's for a stop.
    const stop: AvatarControlState = { step: "refused", change: "stop", code: "host_stopping", details: null };
    const avatar = page(entry, connected(entry, withDefault), stop);
    await view.rerender(avatar.element);
    expect(screen.getByText("Stop Avatar: Stopping or restarting")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    await view.rerender(page(entry, { ...checkEnded(entry, 2), configs: withDefault.configs }, stop, { onDone: avatar.props.onDone, onReviewStop: avatar.props.onReviewStop }).element);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(avatar.props.onDone).toHaveBeenCalled();
    expect(avatar.props.onReviewStop).toHaveBeenCalled();
    expect(avatar.props.onReviewStart).not.toHaveBeenCalled();
  });

});
