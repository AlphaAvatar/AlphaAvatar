/**
 * Filling a bundle's credentials by signing in to their service on the chosen Host (review of
 * 33f674ef, Setup · Credentials, the connection pages CEntry … CNew): each state of the sign-in as
 * the design draws it, its words and its actions; what is sent only as the person confirms; and the
 * same pages in Chinese with no English left. The service is named as the Host names it.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { Share } from "react-native";

import { TextProvider } from "../../src/i18n";
import type { OperationView } from "../../src/protocol";
import { SignInScreen, type SignInProps } from "../../src/screens/settings/hosts/host/setup/credentials/SignInScreen";
import type { CredentialSignInState } from "../../src/services/hosts/host/setup/credentials/credential-sign-in";
import { MOBILE, NOW, checkEnded, connected, savedHost } from "../support/screens";
import { englishShown } from "../support/no-english";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(1440, 1) };
});

beforeEach(() => {
  jest.clearAllMocks();
});

const zh = (element: ReactElement) => (
  <TextProvider language="zh-Hans" system="en">
    {element}
  </TextProvider>
);
const FILLS = { url: "LIVEKIT_URL", api_key: "LIVEKIT_API_KEY", api_secret: "LIVEKIT_API_SECRET" };
const METHOD = { method: "livekit_cloud", name: "LiveKit Cloud", fills: FILLS, version: "3.0.2", available: true, reason: null };
const OFFER = { state: "read" as const, method: METHOD, fills: FILLS, saved: false, pending: [] };
const PROJECTS = [
  { id: "p1", name: "Family", url: "wss://family.example.org" },
  { id: "p2", name: "Studio", url: "wss://studio.example.org" },
];

function operation(change: Partial<OperationView> = {}): OperationView {
  return { id: "op1", kind: "credentials.sign_in", target: {}, state: "running", phase: "preparing", progress: null, cancellable: true, error: null, key: "k", requested_by: { kind: "device", device: "d" }, created_at: "", started_at: null, ended_at: null, revision: 1, result: null, ...change } as OperationView;
}
const accepted = (change: Partial<OperationView> = {}) => ({ step: "accepted" as const, change: "sign_in" as const, operation: operation(change), stale: false });
const ended = (change: Partial<OperationView>) => ({ step: "ended" as const, change: "sign_in" as const, operation: operation({ state: "succeeded", phase: "done", ...change }), summary: null });
const step = (change: Record<string, unknown> = {}) => ({ state: "read" as const, step: { operation: "op1", phase: "choosing", link: null, account: null, projects: null, existing: null, chosen: null, ...change } });

function signIn(entry: ReturnType<typeof savedHost>, state: Partial<CredentialSignInState> = {}, more: Partial<SignInProps> = {}) {
  const props: SignInProps = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    onDevicesAndAccess: jest.fn(),
    bundle: "studio",
    method: "livekit_cloud",
    state: { offer: OFFER, asked: { step: "idle" }, step: { state: "none" }, picked: null, choice: { state: "none" }, stopped: null, kept: true, current: { state: "none" }, ...state },
    onRead: jest.fn(),
    onStart: jest.fn(),
    onOpen: jest.fn(),
    onReadStep: jest.fn(),
    onPick: jest.fn(),
    onChoose: jest.fn(),
    onCancel: jest.fn(),
    onCheck: jest.fn(),
    onDone: jest.fn(),
    onCleanUp: jest.fn(),
    onStopTracking: jest.fn(),
    onReadCurrent: jest.fn(),
    onNewAction: jest.fn(),
    onReconnect: jest.fn(),
    onManual: jest.fn(),
    inSetup: true,
    onFinished: jest.fn(),
    onBack: jest.fn(),
    ...more,
  };
  return { props, element: <SignInScreen {...props} /> };
}

// The page's title (the shell may name the same page above it too).
const header = (name: string) => expect(screen.getAllByRole("header", { name }).length).toBeGreaterThan(0);
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));

describe("credentials filled by signing in on the Host", () => {
  it("offers connecting (CNoKey, CEntry), explains it before anything is asked (CStart), or offers typing only where the Host cannot (CUnsupported)", async () => {
    const entry = savedHost();
    const shown = signIn(entry);
    const page = await render(shown.element);
    header("Connect LiveKit Cloud");
    expect(screen.getByText("Project credentials: No saved credentials")).toBeTruthy();
    await press("Enter details");
    expect(shown.props.onManual).toHaveBeenCalledTimes(1);
    await press("Connect");
    expect(screen.getByText("Browser: Confirm on this or another device")).toBeTruthy();
    expect(shown.props.onStart).not.toHaveBeenCalled(); // Explained first: nothing asked yet
    await press("Open browser");
    expect(shown.props.onStart).toHaveBeenCalledTimes(1);

    const saved = signIn(entry, { offer: { ...OFFER, saved: true } });
    await page.rerender(saved.element);
    await press("Back");
    expect(screen.getByText("Saved details: Use saved credentials")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use saved credentials" })).toBeTruthy();

    const unsupported = signIn(entry, { offer: { ...OFFER, method: { ...METHOD, available: false, reason: "LiveKit CLI 3.0.2 has no release build for this computer" } } });
    await page.rerender(unsupported.element);
    header("Connect manually");
    expect(screen.getByText("LiveKit CLI 3.0.2 has no release build for this computer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("opens the approval on this device (CLink, CWait), or shares it with another the person controls (COther), and cancels only as confirmed (CCancel, CStopping)", async () => {
    const entry = savedHost();
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    const link = "https://cloud.livekit.io/cli/claim?t=x";
    const shown = signIn(entry, { asked: accepted({ phase: "signing_in" }), step: step({ phase: "signing_in", link }) });
    const page = await render(shown.element);
    header("Open LiveKit Cloud");
    await press("Open LiveKit Cloud");
    expect(shown.props.onOpen).toHaveBeenCalledWith(link);
    header("Confirm in your browser");
    await fireEvent.press(screen.getByText("Another device · Share this link with yourself"));
    header("Confirm on another device");
    await press("Share link");
    expect(share).toHaveBeenCalledWith({ message: link });
    await press("Return to setup");
    await press("Cancel connection");
    header("Cancel this connection?");
    expect(screen.getByText("Saved credentials: No keys will be deleted")).toBeTruthy();
    await press("Go back");
    expect(shown.props.onCancel).not.toHaveBeenCalled();
    await press("Cancel connection");
    await press("Cancel connection");
    expect(shown.props.onCancel).toHaveBeenCalledTimes(1);
    await page.rerender(signIn(entry, { asked: accepted({ phase: "signing_in", state: "cancel_requested" }) }).element);
    header("Canceling connection");
  });

  it("lists the projects with their servers (CLoading, CProjects), then confirms one (CReview), replacing saved credentials apart (CReplace) or keeping them (CKeep)", async () => {
    const entry = savedHost();
    const page = await render(signIn(entry, { asked: accepted({ phase: "choosing" }) }).element);
    header("Reading projects");
    const listed = signIn(entry, { asked: accepted({ phase: "choosing" }), step: step({ projects: PROJECTS, account: { name: "Ada", email: "ada@example.org" }, existing: [{ name: "LIVEKIT_URL", source: null, stored: false }] }) });
    await page.rerender(listed.element);
    header("Choose a project");
    expect(screen.getByText("Signed in as ada@example.org")).toBeTruthy();
    expect(screen.getByText("wss://family.example.org")).toBeTruthy();
    await fireEvent.press(screen.getByText("Family"));
    expect(listed.props.onPick).toHaveBeenCalledWith("p1");

    const review = signIn(entry, { asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, existing: [{ name: "LIVEKIT_URL", source: null, stored: false }] }) });
    await page.rerender(review.element);
    header("Save project credentials?");
    expect(screen.getByText("Server: wss://family.example.org")).toBeTruthy();
    await press(`Save on ${entry.name}`);
    expect(review.props.onChoose).toHaveBeenCalledTimes(1);

    const replacing = signIn(entry, { asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, existing: [{ name: "LIVEKIT_URL", source: "stored", stored: true }] }) });
    await page.rerender(replacing.element);
    await press(`Save on ${entry.name}`);
    header("Replace saved credentials?");
    expect(replacing.props.onChoose).not.toHaveBeenCalled();
    await press("Keep existing");
    header("Keep saved credentials?");
    await press("Go back");
    await press("Replace and save");
    expect(replacing.props.onChoose).toHaveBeenCalledTimes(1);
    await press("Keep existing");
    await press("Keep existing");
    expect(replacing.props.onCancel).toHaveBeenCalledTimes(1); // Kept: no key made, its sign-in ended
  });

  it("says each end as the Host does: saved (CReady, CSession), ended before a key (CBrowserCancel, CExpired, CNone, CDenied, CFail), a key made and not kept (CCleanDone, CCleanFail), canceled, or the Host restarted", async () => {
    const entry = savedHost();
    const project = { name: "Family", url: "wss://family.example.org" };
    const cases: [Partial<OperationView>, string, string][] = [
      [{ result: { project, set: [], cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } }, "Credentials saved", "Temporary sign-in: Ended"],
      [{ result: { project, set: [], cleanup: { key: "kept", session: "unknown", home: "kept" } } }, "Credentials saved", "Temporary sign-in: Sign-out not confirmed"],
      [{ state: "failed", error: { code: "sign_in_denied", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "not_needed", home: "confirmed" } } }, "Approval canceled", "LiveKit Cloud: Canceled in the browser"],
      [{ state: "failed", error: { code: "sign_in_expired", message: "" }, result: null }, "The link has expired", "LiveKit Cloud: Approval can no longer be completed"],
      [{ state: "failed", error: { code: "no_projects", message: "" }, result: null }, "No projects available", "LiveKit Cloud: Connected"],
      [{ state: "failed", error: { code: "permission_denied", message: "" }, result: { project, cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } }, "Access needed", "LiveKit Cloud: Project access was denied"],
      [{ state: "failed", error: { code: "cli_unavailable", message: "Cannot download LiveKit CLI 3.0.2: ClientConnectorError" }, result: null }, "Couldn’t connect", "Cannot download LiveKit CLI 3.0.2: ClientConnectorError"],
      [{ state: "failed", error: { code: "credentials_unsaved", message: "" }, result: { project, cleanup: { key: "confirmed", session: "confirmed", home: "confirmed" } } }, "Unused key removed", "LiveKit Cloud: Removal confirmed"],
      [{ state: "failed", error: { code: "key_unknown", message: "" }, result: { project, cleanup: { key: "unknown", session: "confirmed", home: "kept" } } }, "Key may still be active", "Unused key: Removal not confirmed"],
      [{ state: "canceled", error: { code: "canceled", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } }, "Connection canceled", `${entry.name}: Cancellation confirmed`],
      [{ state: "canceled", error: { code: "canceled", message: "" }, result: { project: { name: "Family" }, cleanup: { key: "kept", session: "unknown", home: "kept" } } }, "Credentials saved", "Temporary sign-in: Sign-out not confirmed"],
      [{ state: "interrupted", error: { code: "interrupted", message: "" }, result: null }, "Check this connection", "Previous request: Ended as the Host restarted"],
    ];
    const page = await render(signIn(entry).element);
    for (const [change, title, line] of cases) {
      const shown = signIn(entry, { asked: ended(change) });
      await page.rerender(shown.element);
      header(title);
      expect(screen.getByText(line)).toBeTruthy();
    }
    const session = signIn(entry, { asked: ended({ result: { project, set: [], cleanup: { key: "kept", session: "unknown", home: "kept" } } }) });
    await page.rerender(session.element);
    await press("Retry sign-out");
    expect(session.props.onCleanUp).toHaveBeenCalledWith([]);
    await press("Continue setup");
    expect(session.props.onFinished).toHaveBeenCalledTimes(1);
  });

  it("reads back a request not known (CQuery), tracks it until stopped as confirmed (CUnknown, CEnd, CStopFail), then reads the Host before a new action (CStopped, CCurrent, CReadOnly, CNew)", async () => {
    const entry = savedHost();
    const why = { kind: "unreachable" } as never;
    const pending = signIn(entry, { asked: { step: "unknown", change: "sign_in", why, final: false } });
    const page = await render(pending.element);
    header("Check this connection");
    await press("Check status");
    expect(pending.props.onCheck).toHaveBeenCalledTimes(1);
    const final = signIn(entry, { asked: { step: "unknown", change: "sign_in", why, final: true } });
    await page.rerender(final.element);
    header("Result still unknown");
    await press("Stop tracking");
    header("Stop tracking?");
    await press("Stop tracking");
    expect(final.props.onStopTracking).toHaveBeenCalledTimes(1);
    await page.rerender(signIn(entry, { asked: { step: "unknown", change: "sign_in", why, final: true }, kept: false }).element);
    header("Tracking is still on");

    const stopped = { names: Object.values(FILLS), at: NOW };
    const read = signIn(entry, { stopped });
    await page.rerender(read.element);
    header("Tracking stopped");
    await press("Read current details");
    expect(read.props.onReadCurrent).toHaveBeenCalledTimes(1);
    const unverified = signIn(entry, { stopped, current: { state: "failed" } });
    await page.rerender(unverified.element);
    header(`Can’t verify ${entry.name}`);
    await press("Reconnect");
    expect(unverified.props.onReconnect).toHaveBeenCalledTimes(1);
    header("Tracking stopped"); // Then read again only as asked
    expect(unverified.props.onReadCurrent).not.toHaveBeenCalled();
    await page.rerender(signIn(entry, { stopped, current: { state: "read", complete: true } }).element);
    header("Current credentials");
    const none = signIn(entry, { stopped, current: { state: "read", complete: false } });
    await page.rerender(none.element);
    header("No saved credentials");
    await press("Review new action");
    header("Start a new action?");
    await press("New connection");
    expect(none.props.onNewAction).toHaveBeenCalledTimes(1);
  });

  it("finishes what an earlier sign-in left (CSignOut, CCleanFail) or lets it go only as confirmed; a request the Host refused as it stopped is reviewed once the same Host answers; one this device could not keep is saved again (CStore)", async () => {
    const entry = savedHost();
    const left = signIn(entry, { offer: { ...OFFER, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "kept", session: "unknown" } }] } });
    const page = await render(left.element);
    header("Sign-out incomplete");
    await press("Retry sign-out");
    expect(left.props.onCleanUp).toHaveBeenCalledWith([]);
    await press("Let it go");
    header("Let this go?");
    await press("Let it go");
    expect(left.props.onCleanUp).toHaveBeenCalledWith(["0123456789abcdef"]);
    await page.rerender(signIn(entry, { offer: { ...OFFER, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "confirmed" } }] } }).element);
    header("Key may still be active");

    const refused = { step: "refused" as const, change: "sign_in" as const, code: "host_stopping", details: null };
    const stopping = signIn(entry, { asked: refused });
    await page.rerender(stopping.element);
    expect(screen.getByText("Connect LiveKit Cloud: Stopping or restarting")).toBeTruthy();
    await press("Reconnect");
    await page.rerender(signIn(entry, { asked: refused }, { connection: checkEnded(entry, 2), onReconnect: stopping.props.onReconnect, onDone: stopping.props.onDone }).element);
    await press("Review request");
    expect(stopping.props.onDone).toHaveBeenCalledTimes(1);
    expect(stopping.props.onStart).not.toHaveBeenCalled();

    const unkept = signIn(entry, { asked: { step: "storage", change: "sign_in" } });
    await page.rerender(unkept.element);
    header("Progress wasn’t saved");
    await press("Retry saving");
    expect(unkept.props.onCheck).toHaveBeenCalledTimes(1);
  });

  it("in Chinese, with no English left", async () => {
    const entry = savedHost();
    const project = { name: "Family", url: "wss://family.example.org" };
    const why = { kind: "unreachable" } as never;
    const stopped = { names: Object.values(FILLS), at: NOW };
    const states: Partial<CredentialSignInState>[] = [
      {},
      { offer: { ...OFFER, saved: true } },
      { offer: { ...OFFER, method: { ...METHOD, available: false, reason: null } } },
      { asked: accepted({ phase: "signing_in" }), step: step({ phase: "signing_in", link: "https://cloud.livekit.io/cli/claim?t=x" }) },
      { asked: accepted({ phase: "choosing" }) },
      { asked: accepted({ phase: "choosing" }), step: step({ projects: PROJECTS, existing: [] }) },
      { asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, existing: [] }) },
      { asked: accepted({ phase: "writing" }), step: step({ projects: PROJECTS, chosen: "p1" }) },
      { asked: accepted({ phase: "signing_in", state: "cancel_requested" }) },
      { asked: ended({ result: { project, set: [], cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } }) },
      { asked: ended({ result: { project, set: [], cleanup: { key: "kept", session: "unknown", home: "kept" } } }) },
      ...["sign_in_denied", "sign_in_expired", "no_projects", "permission_denied", "interrupted"].map((code) => ({ asked: ended({ state: "failed", error: { code, message: "" }, result: null }) })),
      { asked: ended({ state: "failed", error: { code: "credentials_unsaved", message: "" }, result: { project, cleanup: { key: "confirmed", session: "confirmed", home: "confirmed" } } }) },
      { asked: ended({ state: "failed", error: { code: "key_unknown", message: "" }, result: { project, cleanup: { key: "unknown", session: "confirmed", home: "kept" } } }) },
      { asked: ended({ state: "canceled", error: { code: "canceled", message: "" }, result: null }) },
      { asked: { step: "unknown", change: "sign_in", why, final: false } },
      { asked: { step: "unknown", change: "sign_in", why, final: true } },
      { asked: { step: "unknown", change: "sign_in", why, final: true }, kept: false },
      { stopped },
      { stopped, current: { state: "read", complete: true } },
      { stopped, current: { state: "read", complete: false } },
      { stopped, current: { state: "failed" } },
      { offer: { ...OFFER, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "kept", session: "unknown" } }] } },
      { asked: { step: "storage", change: "sign_in" } },
    ];
    const page = await render(zh(signIn(entry).element));
    for (const state of states) {
      await page.rerender(zh(signIn(entry, state).element));
      expect(englishShown([entry.name, "studio", "LiveKit Cloud", "Family", "Studio", "wss://family.example.org", "wss://studio.example.org", "Host"])).toEqual([]);
    }
  });
});
