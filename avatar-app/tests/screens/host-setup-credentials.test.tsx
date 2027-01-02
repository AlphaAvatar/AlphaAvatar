/**
 * Setup's credentials page (Batch 3 Setup unit D; Setup · Credentials, K-series): each variable a
 * bundle's parts read, never a value; a key added, replaced or removed on the chosen Host only once
 * confirmed, the safe action first where it is dangerous; a change not known checked by its
 * request, and stopped only once no reading can tell; the shared use said only as far as it is
 * known (a key read from the system or a file is not the saved copy's use). At each of the four
 * sizes, 320 points wide with text at 200%, and in Chinese with no English left.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { useState, type ReactElement } from "react";

import { TextProvider } from "../../src/i18n";
import type { Credentials, OperationView, SetupForm } from "../../src/protocol";
import { CredentialsScreen, type CredentialsProps } from "../../src/screens/settings/hosts/host/setup/credentials/CredentialsScreen";
import type { CredentialEdit, HostCredentialsState } from "../../src/services/hosts/host/setup/credentials/host-credentials";
import { MOBILE, NOW, checkEnded, connected, savedHost } from "../support/screens";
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

const FORM = (JSON.parse(readFileSync(join(__dirname, "../contract/fixtures/setup-form.json"), "utf8")) as { readonly body: SetupForm }).body;
const MISSING = FORM.needs[0]!;
const STORED = { ...FORM.needs[1]!, state: "set" as const, source: "stored" as const, stored: true };
const NEEDS = [MISSING, STORED];
const CREDENTIALS: Credentials = { credentials: [{ name: STORED.name, source: "stored", stored: true }], stored_changed_at: null, problem: null };
const VALUE = "synthetic-credential-0042";
const SIZES = [
  [1920, 1],
  [1440, 1],
  [1024, 1],
  [390, 1],
  [320, 2],
] as const;

function read(change: Partial<HostCredentialsState> = {}): HostCredentialsState {
  return { read: { state: "read", needs: NEEDS, credentials: CREDENTIALS, at: NOW }, asked: { step: "idle" }, stopped: null, kept: true, edit: null, setAside: false, wrote: null, ...change };
}

/** The page over its edit as the Host's credentials keep it: each step the person takes kept, as
 * `HostCredentials.edit` keeps it. */
function Driven({ props }: { readonly props: CredentialsProps }) {
  const [edit, setEdit] = useState<CredentialEdit | null>(props.state.edit);
  return (
    <CredentialsScreen
      {...props}
      state={{ ...props.state, edit }}
      onEdit={(next) => {
        props.onEdit(next);
        setEdit(next);
      }}
    />
  );
}

function page(entry: ReturnType<typeof savedHost>, state: HostCredentialsState, more: Partial<CredentialsProps> = {}) {
  const props: CredentialsProps = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    bundle: "alpha",
    state,
    onRead: jest.fn(),
    onEdit: jest.fn(),
    onWrite: jest.fn(),
    onCheck: jest.fn(),
    onDone: jest.fn(),
    onReconnect: jest.fn(),
    onStop: jest.fn(),
    onKeep: jest.fn(),
    onSignIn: jest.fn(),
    onCheckSettings: jest.fn(),
    onContinueSetup: jest.fn(),
    onBack: jest.fn(),
    onDoneBack: jest.fn(),
    ...more,
  };
  return { props, element: <Driven props={props} /> };
}

function write(state: OperationView["state"], target: Record<string, unknown>): OperationView {
  return { id: "op1", kind: "credentials.write", target, state, phase: state, progress: null, checks: null, cancellable: false, error: null, key: null, requested_by: { kind: "device", device: "d" }, created_at: "", started_at: null, ended_at: null, revision: 1, result: null };
}

const zh = (element: ReactElement) => (
  <TextProvider language="zh-Hans" system="en">
    {element}
  </TextProvider>
);

describe("Setup's credentials", () => {
  it.each(SIZES)("at %i points, text ×%i: each variable, set or not and from where; a missing key added, its value hidden, saved once confirmed", async (width, scale) => {
    mockSize.width = width;
    mockSize.scale = scale;
    const shown = page(savedHost(), read());
    await render(shown.element);
    expect(screen.getAllByRole("header", { name: "Credentials" }).length).toBeGreaterThan(0);
    expect(screen.getByText(new RegExp(`${MISSING.purpose.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.* · A key is required · Add key`))).toBeTruthy();
    expect(screen.getByText(/· Key set · Keep, replace or remove$/)).toBeTruthy();

    await fireEvent.press(screen.getByRole("button", { name: "Add missing key" }));
    expect(screen.getByRole("header", { name: "Add a key" })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText(MISSING.name), VALUE);
    await fireEvent.press(screen.getByRole("button", { name: "Enter key" }));
    expect(screen.getByRole("header", { name: "Save this key?" })).toBeTruthy();
    expect(screen.queryByText(VALUE)).toBeNull(); // Hidden, never shown back
    await fireEvent.press(screen.getByRole("button", { name: "Save key" }));
    expect(shown.props.onWrite).toHaveBeenCalledWith({ [MISSING.name]: VALUE }, []);
  });

  it("review of 33f674ef: keys a sign-in the Host offers fills are offered to fill by signing in instead, named as the Host names the service", async () => {
    const entry = savedHost();
    const signIn = { method: "livekit_cloud", role: "url", name: "LiveKit Cloud" };
    const needs = [{ ...MISSING, name: "LIVEKIT_URL", sign_in: signIn }, { ...MISSING, name: "LIVEKIT_API_KEY", sign_in: { ...signIn, role: "api_key" } }, STORED];
    const shown = page(entry, read({ read: { state: "read", needs, credentials: CREDENTIALS, at: NOW } }));
    await render(shown.element);
    expect(screen.getByText("Or sign in instead")).toBeTruthy();
    expect(screen.getByText("Fills LIVEKIT_URL, LIVEKIT_API_KEY")).toBeTruthy();
    await fireEvent.press(screen.getByText("LiveKit Cloud"));
    expect(shown.props.onSignIn).toHaveBeenCalledWith("livekit_cloud");
  });

  it("a saved key kept, replaced or removed: shared use said first, the safe action first, each confirmed", async () => {
    const shown = page(savedHost(), read());
    await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Manage saved key" }));
    expect(screen.getByRole("header", { name: "Manage saved key" })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("New key"), VALUE);
    await fireEvent.press(screen.getByRole("button", { name: "Enter new key" }));
    expect(screen.getByRole("header", { name: "Replace the shared key?" })).toBeTruthy();
    const labels = screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);
    expect(labels.indexOf("Keep current key")).toBeLessThan(labels.indexOf("Replace key"));
    await fireEvent.press(screen.getByRole("button", { name: "Replace key" }));
    expect(shown.props.onWrite).toHaveBeenCalledWith({ [STORED.name]: VALUE }, []);

    await fireEvent.press(screen.getByRole("button", { name: "Keep current key" }));
    await fireEvent.press(screen.getByRole("button", { name: "Manage saved key" }));
    await fireEvent.press(screen.getByLabelText(/^Remove saved key/));
    expect(screen.getByRole("header", { name: "Remove the saved key?" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Remove key" }));
    expect(shown.props.onWrite).toHaveBeenCalledWith({}, [STORED.name]);
  });

  it("written as the Host says: saved, removed, refused, or only its summary kept", async () => {
    const entry = savedHost();
    const shown = page(entry, read({ asked: { step: "ended", change: "write", operation: write("succeeded", { set: [MISSING.name], remove: [] }), summary: null } }));
    const view = await render(shown.element);
    expect(screen.getByRole("header", { name: "Key saved" })).toBeTruthy();
    expect(screen.getByText(/A saved key alone does not confirm that the service works/)).toBeTruthy();
    await view.rerender(page(entry, read({ asked: { step: "ended", change: "write", operation: write("succeeded", { set: [], remove: [STORED.name] }), summary: null } })).element);
    expect(screen.getByRole("header", { name: "Stored key removed" })).toBeTruthy();
    await view.rerender(page(entry, read({ asked: { step: "refused", change: "write", code: "forbidden", details: null } })).element);
    expect(screen.getByText(/You no longer have permission to save keys/)).toBeTruthy();
    const summary = { id: "op1", kind: "credentials.write" as const, state: "interrupted" as const, error: null, key: null, requested_by: null, created_at: "", ended_at: "" };
    await view.rerender(page(entry, read({ asked: { step: "ended", change: "write", operation: null, summary } })).element);
    expect(screen.getByRole("header", { name: "Key change interrupted" })).toBeTruthy();
  });

  it("not known: checked by its request; once no reading can tell, stopped only as asked, and said unknown after", async () => {
    const entry = savedHost();
    const pending = page(entry, read({ asked: { step: "unknown", change: "write", why: "no_answer", final: false } }));
    const view = await render(pending.element);
    expect(screen.getByRole("header", { name: "Lost connection" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect and check" }));
    expect(pending.props.onCheck).toHaveBeenCalled();

    const final = page(entry, read({ asked: { step: "unknown", change: "write", why: "forgotten", final: true } }));
    await view.rerender(final.element);
    expect(screen.getByRole("header", { name: "The result is unknown" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Stop tracking" }));
    expect(final.props.onStop).toHaveBeenCalled();

    // Stopped: the key as the Host holds it now, which proves nothing of the earlier change.
    const stopped = page(entry, read({ stopped: { names: [STORED.name, MISSING.name], at: NOW } }));
    await view.rerender(stopped.element);
    expect(screen.getByText("Tracking stopped")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Manage saved key" }));
    expect(screen.getByRole("header", { name: "Current key status" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Manage key" }));
    expect(screen.getByRole("header", { name: "Start a new change?" })).toBeTruthy(); // Never repeats the earlier one
    await fireEvent.press(screen.getByRole("button", { name: "Back" }));
    await fireEvent.press(screen.getByRole("button", { name: "Manage saved key" }));
    await fireEvent.press(screen.getByRole("button", { name: "Keep current key" }));
    expect(stopped.props.onKeep).toHaveBeenCalledTimes(1); // The earlier change let go, nothing written
    await fireEvent.press(screen.getByRole("button", { name: "Add missing key" }));
    expect(screen.getByRole("header", { name: "No key saved" })).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Add a key" }));
    expect(screen.getByRole("header", { name: "Add a key" })).toBeTruthy();
    expect(stopped.props.onWrite).not.toHaveBeenCalled();
  });

  it("a confirmation is the Host's credentials' to keep: each step handed to them, and one they set aside never shown again", async () => {
    const entry = savedHost();
    const shown = page(entry, read());
    const view = await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Manage saved key" }));
    await fireEvent.changeText(screen.getByLabelText("New key"), VALUE);
    await fireEvent.press(screen.getByRole("button", { name: "Enter new key" }));
    expect(shown.props.onEdit).toHaveBeenLastCalledWith({ kind: "replace", name: STORED.name, value: VALUE, basis: "stored|set|true" });
    // Set aside (read again changed): the page shows the list and says so, from their state alone.
    const { state: _was, ...handlers } = shown.props;
    await view.rerender(<CredentialsScreen {...handlers} state={read({ edit: null, setAside: true })} />);
    expect(screen.queryByRole("header", { name: "Replace the shared key?" })).toBeNull();
    expect(screen.getByText(/what you were confirming was set aside/)).toBeTruthy();
    expect(shown.props.onWrite).not.toHaveBeenCalled();
  });

  it("says the shared use only as far as it is known: a key read from the system is not the saved copy's use", async () => {
    const fromSystem = { ...STORED, source: "environment" as const };
    const shown = page(savedHost(), read({ read: { state: "read", needs: [MISSING, fromSystem], credentials: CREDENTIALS, at: NOW } }));
    await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Manage saved key" }));
    expect(screen.getByText(/alpha reads this key from the Host’s environment, not the saved copy/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^Remove saved key/));
    expect(screen.getByText(/alpha reads this key from the Host’s environment, not the saved copy/)).toBeTruthy();
    expect(screen.queryByText(/alpha may lose access/)).toBeNull();
  });

  it("in a Setup under way, going on returns to it once nothing required is missing, nothing checked; a check only where the button says so (review of 171becca, P2)", async () => {
    const complete = { ...MISSING, state: "set" as const, source: "stored" as const, stored: true };
    const shown = page(savedHost(), read({ read: { state: "read", needs: [complete, STORED], credentials: CREDENTIALS, at: NOW } }), { inSetup: true });
    const view = await render(shown.element);
    await fireEvent.press(screen.getByRole("button", { name: "Continue setup" }));
    expect(shown.props.onContinueSetup).toHaveBeenCalledTimes(1);
    expect(shown.props.onCheckSettings).not.toHaveBeenCalled();

    // A key saved: in a Setup, on with it (nothing checked); on its own, checked only as asked.
    const wrote = { step: "ended" as const, change: "write" as const, operation: null, summary: { id: "op1", kind: "credentials.write", state: "succeeded" as const, error: null, ended_at: "2027-01-02T00:00:00Z" } } as never;
    const inSetup = page(savedHost(), read({ asked: wrote }), { inSetup: true });
    await view.rerender(inSetup.element);
    expect(screen.queryByRole("button", { name: "Check settings" })).toBeNull();
    const alone = page(savedHost(), read({ asked: wrote }));
    await view.rerender(alone.element);
    await fireEvent.press(screen.getByRole("button", { name: "Check settings" }));
    expect(alone.props.onCheckSettings).toHaveBeenCalledTimes(1);
  });

  it("says why another key waits: one change at a time on a Host, settled first; a change refused as the Host restarts says so", async () => {
    const entry = savedHost();
    const pending = page(entry, read({ asked: { step: "unknown", change: "write", why: "no_answer", final: false } }));
    const view = await render(pending.element);
    expect(screen.getByText(/All key changes on My Mac wait for this request to end\. This applies to all keys on this Host: they are written one at a time/)).toBeTruthy();
    // Refused as the Host stopped or restarted: reviewed here once a new check verified the same Host.
    const refused = read({ asked: { step: "refused", change: "write", code: "host_stopping", details: null } });
    const stopped = page(entry, refused);
    await view.rerender(stopped.element);
    expect(screen.getByText("Change keys: Stopping or restarting")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Reconnect" }));
    expect(screen.getByRole("header", { name: `Reconnecting to ${entry.name}` })).toBeTruthy();
    await view.rerender(page(entry, refused, { connection: checkEnded(entry, 2), onDone: stopped.props.onDone }).element);
    await fireEvent.press(screen.getByRole("button", { name: "Review request" }));
    expect(stopped.props.onDone).toHaveBeenCalled();
    expect(stopped.props.onWrite).not.toHaveBeenCalled();
  });

  it("in Chinese, with no English left", async () => {
    await render(zh(page(savedHost(), read()).element));
    expect(screen.getAllByRole("header", { name: "凭据" }).length).toBeGreaterThan(0);
    expect(englishShown(["alpha", ...NEEDS.flatMap((one) => [one.name, one.purpose])])).toEqual([]);
  });
});
