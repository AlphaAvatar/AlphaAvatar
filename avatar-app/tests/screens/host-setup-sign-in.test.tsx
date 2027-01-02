/**
 * Filling a bundle's credentials by signing in to their service on the chosen Host (review of
 * 33f674ef, Setup · Credentials, the connection pages CEntry … CNew): each state of the sign-in as
 * the design draws it, its words and its actions; what is sent only as the person confirms; and the
 * same pages in Chinese with no English left. The service is named as the Host names it.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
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
const METHOD = { method: "livekit_cloud", name: "LiveKit Cloud", fills: FILLS, key_kind: "personal" as const, version: "3.0.2", available: true, reason: null };
const OFFER = { state: "read" as const, method: METHOD, fills: FILLS, saved: false, pending: [], needs: [], parts: [] };
const PROJECTS = [
  { id: "p1", name: "Family", url: "wss://family.example.org" },
  { id: "p2", name: "Studio", url: "wss://studio.example.org" },
];

function operation(change: Partial<OperationView> = {}): OperationView {
  return { id: "op1", kind: "credentials.sign_in", target: {}, state: "running", phase: "preparing", progress: null, checks: null, cancellable: true, error: null, key: "k", requested_by: { kind: "device", device: "d" }, created_at: "", started_at: null, ended_at: null, revision: 1, result: null, ...change } as OperationView;
}
const accepted = (change: Partial<OperationView> = {}) => ({ step: "accepted" as const, change: "sign_in" as const, operation: operation(change), stale: false });
const ended = (change: Partial<OperationView>) => ({ step: "ended" as const, change: "sign_in" as const, operation: operation({ state: "succeeded", phase: "done", ...change }), summary: null });
const cleanedUp = (change: Partial<OperationView>) => ({ step: "ended" as const, change: "cleanup" as const, operation: operation({ kind: "credentials.sign_in_cleanup", state: "succeeded", phase: "done", cancellable: false, ...change }), summary: null });
/** An end kept without its result (the Host keeps only its summary). */
const summarized = (change: "sign_in" | "cleanup", state: "succeeded" | "failed") => ({ step: "ended" as const, change, operation: null, summary: { id: "op1", kind: "credentials.sign_in", state, error: null, ended_at: "" } as never });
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
    state: { offer: OFFER, asked: { step: "idle" }, step: { state: "none" }, picked: null, choice: { state: "none" }, history: { state: "read", stopped: null }, kept: true, current: { state: "none" }, ...state },
    onRead: jest.fn(async () => undefined),
    onReadHistory: jest.fn(async () => undefined),
    onStart: jest.fn(async () => undefined),
    onOpen: jest.fn(async (_: string) => true),
    onReadStep: jest.fn(async () => undefined),
    onPick: jest.fn(),
    onChoose: jest.fn(async () => undefined),
    onCancel: jest.fn(async () => undefined),
    onCheck: jest.fn(async () => undefined),
    onDone: jest.fn(async () => undefined),
    onCleanUp: jest.fn(async () => undefined),
    onRetryCleanup: jest.fn(async () => undefined),
    onReadAfterForget: jest.fn(async () => undefined),
    onKeepLetGo: jest.fn(async () => undefined),
    onCheckCredentials: jest.fn(async () => undefined),
    onStopTracking: jest.fn(async () => undefined),
    onReadCurrent: jest.fn(async () => undefined),
    onNewAction: jest.fn(async () => undefined),
    onReconnect: jest.fn(),
    onManual: jest.fn(),
    inSetup: true,
    onFinished: jest.fn(async () => undefined),
    onBack: jest.fn(),
    onLeave: jest.fn(),
    ...more,
  };
  return { props, element: <SignInScreen {...props} /> };
}

// The page's title (the shell may name the same page above it too).
const header = (name: string) => expect(screen.getAllByRole("header", { name }).length).toBeGreaterThan(0);
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
/** A field of the page's card: its label and value, said as one row. */
const field = (label: string, value: string) => expect(screen.getByLabelText(`${label}, ${value}`)).toBeTruthy();
const buttons = () => screen.queryAllByRole("button").map((one) => one.props.accessibilityLabel as string);
const STOPPED = { names: Object.values(FILLS), at: NOW };
const history = (stopped: typeof STOPPED | null = STOPPED) => ({ state: "read" as const, stopped });

describe("credentials filled by signing in on the Host", () => {
  it("offers connecting (CNoKey, CEntry: its saved details' row opens them), explains it before anything is asked (CStart: the Host requests a link, the browser opens later), or offers typing only where the Host cannot (CUnsupported)", async () => {
    const entry = savedHost();
    const shown = signIn(entry);
    const page = await render(shown.element);
    header("Connect LiveKit Cloud");
    expect(screen.getByRole("header", { name: "studio" })).toBeTruthy(); // The card under the bundle's name
    field("Project credentials", "No saved credentials");
    await press("Enter details");
    expect(shown.props.onManual).toHaveBeenCalledTimes(1);
    await press("Connect");
    header("Request a sign-in link");
    field("Browser", "Opens when you choose");
    field("After approval", "Return here to choose a project");
    expect(buttons()).not.toContain("Open browser"); // This step asks for the link; it opens nothing
    expect(shown.props.onStart).not.toHaveBeenCalled(); // Explained first: nothing asked yet
    await press("Request link");
    expect(shown.props.onStart).toHaveBeenCalledTimes(1);

    const saved = signIn(entry, { offer: { ...OFFER, saved: true } });
    await page.rerender(saved.element);
    await press("Back");
    field("Saved details", "Use saved credentials");
    await fireEvent.press(screen.getByLabelText("Saved details, Use saved credentials"));
    expect(saved.props.onBack).toHaveBeenCalledTimes(1);

    const unsupported = signIn(entry, { offer: { ...OFFER, method: { ...METHOD, available: false, reason: "LiveKit CLI 3.0.2 has no release build for this computer" } } });
    await page.rerender(unsupported.element);
    header("Connect manually");
    field("Calls", "Manual setup is available");
    expect(screen.getByText("LiveKit CLI 3.0.2 has no release build for this computer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("gets the link (CPrepare), opens it at a press of its own (CLink, CWait), says a browser that did not open with the same link kept (COpenFail), shares it with another device (COther), and cancels only as confirmed (CCancel, CStopping)", async () => {
    const entry = savedHost();
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction", activityType: undefined });
    const link = "https://cloud.livekit.io/cli/claim?t=x";
    const page = await render(signIn(entry, { asked: accepted({ phase: "signing_in" }), step: step({ phase: "signing_in", link: null }) }).element);
    header("Getting a sign-in link");
    field("LiveKit Cloud", "Waiting for a link");
    const opens = [false, true];
    const shown = signIn(entry, { asked: accepted({ phase: "signing_in" }), step: step({ phase: "signing_in", link }) }, { onOpen: jest.fn(async (_: string) => opens.shift() ?? true) });
    await page.rerender(shown.element);
    header("Open LiveKit Cloud");
    field("Sign-in link", "Ready to open");
    await act(async () => press("Open browser"));
    expect(shown.props.onOpen).toHaveBeenCalledWith(link);
    header("Browser didn’t open");
    field("Sign-in link", "Still available");
    await act(async () => press("Open again"));
    expect(shown.props.onOpen).toHaveBeenCalledTimes(2);
    header("Confirm in your browser");
    field("Browser", "Reopen the same link");
    await fireEvent.press(screen.getByLabelText("Another device, Share this link with yourself"));
    header("Confirm on another device");
    await press("Share link");
    expect(share).toHaveBeenCalledWith({ message: link });
    await press("Return to setup");
    await press("Cancel connection");
    header("Cancel this connection?");
    field("Project key", "A key may already exist");
    field("Temporary sign-in", "Sign-out must be checked");
    await press("Go back");
    expect(shown.props.onCancel).not.toHaveBeenCalled();
    await press("Cancel connection");
    await press("Cancel connection");
    expect(shown.props.onCancel).toHaveBeenCalledTimes(1);
    await page.rerender(signIn(entry, { asked: accepted({ phase: "signing_in", state: "cancel_requested" }) }).element);
    header("Canceling connection");
    field("Project key", "Save and removal not confirmed");
  });

  it("review of e1034311 (a real Host): each button is under way while its own request is, said on it and pressed once, the page's other ways left open; a cancel asked stays on its page until the Host answers", async () => {
    const entry = savedHost();
    const pending = () => {
      let settle: () => void = () => undefined;
      const promise = new Promise<void>((resolve) => (settle = resolve));
      return { promise, settle };
    };
    const state = (name: string) => screen.getByRole("button", { name }).props.accessibilityState as Record<string, unknown>;

    // CInterrupted: the original request read back, Leave for now still open.
    const reading = pending();
    const interrupted = signIn(entry, { asked: { ...accepted({ phase: "saving" }), stale: true } }, { onCheck: jest.fn(() => reading.promise) });
    const page = await render(interrupted.element);
    header("Tracking interrupted");
    await act(async () => press("Check original request"));
    expect(state("Checking…")).toMatchObject({ disabled: true, busy: true });
    await act(async () => press("Checking…"));
    expect(interrupted.props.onCheck).toHaveBeenCalledTimes(1);
    expect(state("Leave for now")).toMatchObject({ disabled: false });
    await act(async () => reading.settle());
    expect(state("Check original request")).toMatchObject({ disabled: false, busy: false });

    // CReview: the project confirmed, saved once.
    const choosing = pending();
    const review = signIn(entry, { asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, existing: [] }) }, { onChoose: jest.fn(() => choosing.promise) });
    await page.rerender(review.element);
    await act(async () => press(`Save on ${entry.name}`));
    expect(state("Saving…")).toMatchObject({ disabled: true, busy: true });
    await act(async () => press("Saving…"));
    expect(review.props.onChoose).toHaveBeenCalledTimes(1);
    await act(async () => choosing.settle());

    // CCancel: asked once, the page kept until the Host answered, then as the sign-in stands.
    const canceling = pending();
    const link = signIn(entry, { asked: accepted({ phase: "signing_in" }), step: step({ phase: "signing_in", link: null }) }, { onCancel: jest.fn(() => canceling.promise) });
    await page.rerender(link.element);
    await act(async () => press("Cancel connection"));
    header("Cancel this connection?");
    await act(async () => press("Cancel connection"));
    header("Cancel this connection?");
    expect(state("Canceling…")).toMatchObject({ disabled: true, busy: true });
    await act(async () => press("Canceling…"));
    expect(link.props.onCancel).toHaveBeenCalledTimes(1);
    await act(async () => canceling.settle());
    header("Getting a sign-in link");
  });

  it("review of 171becca (P2, tracking): tracking interrupted is read back by the original request alone, never a sign-in, save or cancel asked again (CInterrupted, CReading, CReadError, CQuery); one the Host never received says so, asked again only as the person asks (CNotReceived)", async () => {
    const entry = savedHost();
    const interrupted = signIn(entry, { asked: { ...accepted({ phase: "signing_in" }), stale: true }, step: step({ phase: "signing_in", link: "https://cloud.livekit.io/cli/confirm?t=1" }) });
    const page = await render(interrupted.element);
    header("Tracking interrupted");
    field("Status", "Not yet confirmed");
    for (const gone of ["Open browser", "Cancel connection", "Connect again", "Request link"]) expect(buttons()).not.toContain(gone);
    await press("Check original request");
    expect(interrupted.props.onCheck).toHaveBeenCalledTimes(1);
    await press("Leave for now");
    expect(interrupted.props.onLeave).toHaveBeenCalledTimes(1);
    for (const asked of ["onStart", "onCancel", "onChoose", "onRetryCleanup", "onCleanUp", "onFinished"] as const) expect(interrupted.props[asked]).not.toHaveBeenCalled();

    // Read back as the page is shown again: only leaving, nothing to press that asks anything.
    const reading = signIn(entry, { asked: { step: "reading", change: "sign_in" } });
    await page.rerender(reading.element);
    header("Checking original request");
    field("Status", `Waiting for ${entry.name}`);
    field("Your choices", "Kept on this device");
    for (const gone of ["Check original request", "Check status", "Cancel connection"]) expect(buttons()).not.toContain(gone);

    // Not read now: read again alone; a request not answered: checked again alone.
    const unread = signIn(entry, { asked: { step: "unknown", change: "sign_in", why: "unreadable", final: false } });
    await page.rerender(unread.element);
    header("Couldn’t read the result");
    field("Original request", `No reply from ${entry.name}`);
    await press("Retry status check");
    expect(unread.props.onCheck).toHaveBeenCalledTimes(1);
    const unanswered = signIn(entry, { asked: { step: "unknown", change: "sign_in", why: "no_answer", final: false } });
    await page.rerender(unanswered.element);
    header("Check the original request");
    field("Previous request", "Result not verified");

    // Never received: nothing ran, nothing sent again; connecting again only lets it go here.
    const never = signIn(entry, { asked: { step: "refused", change: "sign_in", code: "never_accepted", details: null } });
    await page.rerender(never.element);
    header("Sign-in didn’t start");
    field("Project key", "None created");
    await press("Connect again");
    expect(never.props.onDone).toHaveBeenCalledTimes(1);
    expect(never.props.onStart).not.toHaveBeenCalled();
  });

  it("review of 171becca (P2, return): an end is let go here before the page moves on, by its own button and the page's top back alike (CReady, CCancelled, CCleanDone); while it is, only leaving (CUpdating); not written, that alone written again, the original result kept (CLocal)", async () => {
    const entry = savedHost();
    const project = { name: "Family", url: "wss://family.example.org" };
    const ends = [
      ended({ result: { project, set: [], cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } }),
      ended({ state: "canceled", error: { code: "canceled", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } }),
      ended({ state: "failed", error: { code: "credentials_unsaved", message: "" }, result: { project, cleanup: { key: "confirmed", session: "confirmed", home: "confirmed" } } }),
    ];
    const page = await render(signIn(entry).element);
    for (const asked of ends) {
      const shown = signIn(entry, { asked });
      await page.rerender(shown.element);
      for (const gone of ["Continue setup", "Back to setup"]) expect(buttons()).not.toContain(gone);
      await press("Back to credentials");
      const top = screen.getAllByRole("link").at(-1)!;
      expect(top.props.accessibilityLabel).toBe("Setup");
      await fireEvent.press(top);
      expect(shown.props.onFinished).toHaveBeenCalledTimes(2);
      expect(shown.props.onBack).not.toHaveBeenCalled();
      expect(shown.props.onDone).not.toHaveBeenCalled(); // Let go by finishing, never left shown
    }

    const updating = signIn(entry, { asked: { ...ends[0]!, settling: true } as never });
    await page.rerender(updating.element);
    header("Updating this device");
    field("Original request", "Original result retained");
    field("This device", "Saving setup progress");
    for (const gone of ["Back to credentials", "Retry local update", "Retry sign-out"]) expect(buttons()).not.toContain(gone);
    await press("Leave for now");
    expect(updating.props.onLeave).toHaveBeenCalledTimes(1);

    const local = signIn(entry, { asked: { step: "storage", change: "sign_in", ended: "succeeded", finishing: ends[0]! } as never });
    await page.rerender(local.element);
    header("Finish on this device");
    field("This device", "Couldn’t update progress");
    await press("Retry local update");
    expect(local.props.onFinished).toHaveBeenCalledTimes(1);
    for (const asked of ["onCheck", "onStart", "onRetryCleanup", "onDone"] as const) expect(local.props[asked]).not.toHaveBeenCalled();
  });

  it("lists the projects with their servers (CLoading, CProjects), then confirms one (CReview) saying what its key is for the account, replacing saved credentials apart (CReplace) or keeping them (CKeep)", async () => {
    const entry = savedHost();
    const page = await render(signIn(entry, { asked: accepted({ phase: "choosing" }) }).element);
    header("Reading projects");
    const account = { name: "Ada", email: "ada@example.org" };
    const listed = signIn(entry, { asked: accepted({ phase: "choosing" }), step: step({ projects: PROJECTS, account, existing: [{ name: "LIVEKIT_URL", source: null, stored: false }] }) });
    await page.rerender(listed.element);
    header("Choose a project");
    expect(screen.getByText("Signed in as ada@example.org")).toBeTruthy();
    expect(screen.getByText("wss://family.example.org")).toBeTruthy();
    await fireEvent.press(screen.getByText("Family"));
    expect(listed.props.onPick).toHaveBeenCalledWith("p1");

    const review = signIn(entry, { asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, account, existing: [{ name: "LIVEKIT_URL", source: null, stored: false }] }) });
    await page.rerender(review.element);
    header("Save project credentials?");
    field("Project", "Family");
    field("Server", "wss://family.example.org");
    field("Save on", `${entry.name} · studio`);
    expect(screen.getByText(`${entry.name} will save a personal key and the server address. The key may stop working if your account loses project access. Its value stays hidden.`)).toBeTruthy();
    await press(`Save on ${entry.name}`);
    expect(review.props.onChoose).toHaveBeenCalledTimes(1);

    const service = signIn(entry, { offer: { ...OFFER, method: { ...METHOD, key_kind: "service" } }, asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, existing: [] }) });
    await page.rerender(service.element);
    expect(screen.getByText(`${entry.name} will save a service key and the server address. Its value stays hidden.`)).toBeTruthy();

    const replacing = signIn(entry, { asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, existing: [{ name: "LIVEKIT_URL", source: "stored", stored: true }] }) });
    await page.rerender(replacing.element);
    await press(`Save on ${entry.name}`);
    header("Replace saved credentials?");
    field("Known references", "studio · Calls");
    expect(screen.getByText(/Your new personal key may stop working if you lose project access/)).toBeTruthy();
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

  it("says each end as the Host does, and apart from it what it left: saved (CReady, CSession), a key whose saving is not confirmed (CKey), ended before a key (CBrowserCancel, CExpired, CNone, CDenied, CFail), a key made and not kept (CCleanDone, CCleanFail), canceled (CCancelled, CCancelLeft), or the Host restarted", async () => {
    const entry = savedHost();
    const project = { name: "Family", url: "wss://family.example.org" };
    const cases: [Partial<OperationView>, string, [string, string][]][] = [
      [{ result: { project, set: [], cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } }, "Credentials saved", [["Temporary sign-in", "Ended"]]],
      [{ result: { project, set: [], cleanup: { key: "kept", session: "unknown", home: "kept" } } }, "Credentials saved", [[entry.name, "Saved · Project key kept"], ["Temporary sign-in", "Sign-out not confirmed"]]],
      [{ state: "failed", error: { code: "credentials_unknown", message: "" }, result: { project, cleanup: { key: "unknown", session: "held", home: "kept" } } }, "Key created, save unconfirmed", [[entry.name, "Checking whether the key was saved"], ["Temporary sign-in", "Kept for this check"]]],
      [{ state: "failed", error: { code: "sign_in_denied", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "not_needed", home: "confirmed" } } }, "Approval canceled", [["LiveKit Cloud", "Canceled in the browser"]]],
      [{ state: "failed", error: { code: "sign_in_expired", message: "" }, result: null }, "The link has expired", [["LiveKit Cloud", "Approval can no longer be completed"], ["What it left", "Not kept here · read again"]]],
      [{ state: "failed", error: { code: "no_projects", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } }, "No projects available", [["LiveKit Cloud", "This sign-in has ended"], [entry.name, "No new credentials saved"], ["studio", "Your choices are unchanged"]]],
      [{ state: "failed", error: { code: "permission_denied", message: "" }, result: { project, cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } }, "Project access needed", [["LiveKit Cloud", "This sign-in has ended"], [entry.name, "Credentials unchanged"]]],
      [{ state: "failed", error: { code: "cli_unavailable", message: "Cannot download LiveKit CLI 3.0.2: ClientConnectorError" }, result: { project: null, cleanup: { key: "not_needed", session: "not_needed", home: "confirmed" } } }, "Couldn’t connect", [["Reason", "Cannot download LiveKit CLI 3.0.2: ClientConnectorError"]]],
      [{ state: "failed", error: { code: "credentials_unsaved", message: "" }, result: { project, cleanup: { key: "confirmed", session: "confirmed", home: "confirmed" } } }, "Unused key removed", [[entry.name, "No new credentials saved"], ["Temporary sign-in", "Sign-out confirmed"]]],
      [{ state: "failed", error: { code: "key_unknown", message: "" }, result: { project, cleanup: { key: "unknown", session: "held", home: "kept" } } }, "Cleanup not confirmed", [[entry.name, "Save and key removal unknown"], ["Temporary sign-in", "Kept for this check"]]],
      [{ state: "canceled", error: { code: "canceled", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } }, "Connection canceled", [[entry.name, "No credentials saved"], ["Project key", "Confirmed none created"], ["Temporary sign-in", "Sign-out confirmed"]]],
      [{ state: "canceled", error: { code: "canceled", message: "" }, result: { project: { name: "Family" }, cleanup: { key: "kept", session: "unknown", home: "kept" } } }, "Credentials saved", [["Temporary sign-in", "Sign-out not confirmed"]]],
      [{ state: "canceled", error: { code: "canceled", message: "" }, result: { project: { name: "Family" }, cleanup: { key: "unknown", session: "held", home: "kept" } } }, "Canceled, checks still needed", [["Project", "Family"], [entry.name, "Save and key removal unknown"], ["Temporary sign-in", "Kept for this check"]]],
      [{ state: "interrupted", error: { code: "interrupted", message: "" }, result: null }, "Check the original request", [["Previous request", "Ended as the Host restarted"]]],
    ];
    const page = await render(signIn(entry).element);
    for (const [change, title, fields] of cases) {
      await page.rerender(signIn(entry, { asked: ended(change) }).element);
      header(title);
      for (const [label, value] of fields) field(label, value);
    }

    // CSession: its sign-out retried as a check of its own, after its end; its row opens the
    // earlier sign-ins.
    const session = signIn(entry, { asked: ended({ result: { project, set: [], cleanup: { key: "kept", session: "unknown", home: "kept" } } }) });
    await page.rerender(session.element);
    await press("Retry sign-out");
    expect(session.props.onRetryCleanup).toHaveBeenCalledTimes(1);
    expect(session.props.onCleanUp).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Temporary sign-in, Sign-out not confirmed"));
    expect(session.props.onDone).toHaveBeenCalledTimes(1);
    await press("Back to credentials");
    expect(session.props.onFinished).toHaveBeenCalledTimes(1);

    // CKey: checked again, never a new key or sign-in.
    const key = signIn(entry, { asked: ended({ state: "failed", error: { code: "credentials_unknown", message: "" }, result: { project, cleanup: { key: "unknown", session: "held", home: "kept" } } }) });
    await page.rerender(key.element);
    await press("Check save");
    expect(key.props.onRetryCleanup).toHaveBeenCalledTimes(1);
    expect(buttons()).not.toContain("Connect again");

    // A3: a cancel is not cleaned up: what it left said, checked again, nothing else offered.
    const canceled = signIn(entry, { asked: ended({ state: "canceled", error: { code: "canceled", message: "" }, result: { project, cleanup: { key: "unknown", session: "held", home: "kept" } } }) });
    await page.rerender(canceled.element);
    header("Canceled, checks still needed");
    expect(buttons()).toEqual(expect.arrayContaining(["Check results", "Earlier sign-ins"]));
    expect(buttons()).not.toContain("Back to setup");
    await press("Check results");
    expect(canceled.props.onRetryCleanup).toHaveBeenCalledTimes(1);
    await press("Earlier sign-ins");
    expect(canceled.props.onDone).toHaveBeenCalledTimes(1);

    // Any end whose sign-out is not confirmed says so and is checked again (CNone here).
    const none = signIn(entry, { asked: ended({ state: "failed", error: { code: "no_projects", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "unknown", home: "kept" } } }) });
    await page.rerender(none.element);
    header("No projects available");
    field("Temporary sign-in", "Sign-out not confirmed");
    field("Recovery record", `Kept on ${entry.name} · tried again as it starts`);
    await press("Check results");
    expect(none.props.onRetryCleanup).toHaveBeenCalledTimes(1);
    expect(buttons()).not.toContain("Connect again");

    // Kept without its result: saved, but what it left is read again, never taken for ended.
    await page.rerender(signIn(entry, { asked: summarized("sign_in", "succeeded") }).element);
    header("Credentials saved");
    field("What it left", "Not kept on the Host · read again");
    expect(screen.queryByLabelText("Temporary sign-in, Ended")).toBeNull();
  });

  it("review of 154e78a3 (A2): a check of earlier sign-ins is settled only as its result says, record by record (CResolved, CSignOut, CExited, CCleanFail, CForgotten); one that failed, was interrupted or whose result is missing is never said settled; let go is said not confirmed", async () => {
    const entry = savedHost();
    const item = (change: Record<string, unknown> = {}) => ({ operation: "0123456789abcdef", readable: true, project: "Family", key: "kept", session: "confirmed", home: "removed", ...change });
    const team = (change: Record<string, unknown> = {}) => item({ operation: "fedcba9876543210", project: "Team", ...change });
    const settled = ["Sign-in checked", "Both sign-ins checked"];
    const cases: [ReturnType<typeof cleanedUp> | ReturnType<typeof summarized>, string, [string, string][]][] = [
      [cleanedUp({ result: { cleanups: [item()] } }), "Sign-in checked", [["Family", "…cdef · Saved key kept · Signed out"], [entry.name, "Result confirmed"]]],
      [cleanedUp({ result: { cleanups: [item(), team()] } }), "Both sign-ins checked", [["Team", "…3210 · Saved key kept · Signed out"], [entry.name, "Both results confirmed"]]],
      [cleanedUp({ result: { cleanups: [] } }), "No pending sign-ins", [[entry.name, "Check succeeded"], ["Sign-ins needing attention", "None"], ["studio", "Your choices are unchanged"]]],
      [cleanedUp({ result: { cleanups: [item({ session: "unknown", home: "kept" })] } }), "Sign-out incomplete", [["Temporary sign-in", "May still be active"], ["Project key", "Saved · Project key kept"], [entry.name, "Recovery record kept"]]],
      [cleanedUp({ result: { cleanups: [item({ session: "unreadable", home: "kept" })] } }), "Sign-out incomplete", []],
      [cleanedUp({ result: { cleanups: [item({ key: "unknown", session: "held", home: "kept" })] } }), "Temporary sign-in kept", [["Family · …cdef", "Project key not yet confirmed"], ["Temporary sign-in", "Kept for this check"]]],
      [cleanedUp({ result: { cleanups: [item({ key: "unknown", session: "confirmed", home: "kept" })] } }), "Signed out of LiveKit Cloud", [["Project key", "No removal confirmed"]]],
      [cleanedUp({ result: { cleanups: [item({ session: "unknown", home: "kept" }), team({ key: "unknown", session: "held", home: "kept" })] } }), "Earlier sign-ins", [["Family", "…cdef · Key saved · Sign-out unknown"], ["Team", "…3210 · Save and sign-out unknown"]]],
      [cleanedUp({ result: { cleanups: [{ operation: "c".repeat(16), readable: false, problem: "not readable" }] } }), "Earlier sign-ins", [["Unreadable record", "…cccc · Record can’t be read"]]],
      [cleanedUp({ result: { cleanups: [item({ key: "forgotten", session: "forgotten" })] } }), "Follow-up stopped", [["Family", "…cdef · Key let go · Sign-out let go"], ["Temporary sign-ins", "Sign-out unconfirmed"]]],
      [cleanedUp({ result: { cleanups: [{ operation: "c".repeat(16), readable: false, forgotten: true }] } }), "Follow-up stopped", []],
      // Mixed: one let go, one still left (review of 2e350a83).
      [cleanedUp({ result: { cleanups: [item({ key: "forgotten", session: "forgotten" }), team({ session: "unknown", home: "kept" })] } }), "One sign-in needs attention", [["Family · …cdef", "Follow-up stopped · Outcome unknown"], ["Team · …3210", "Key saved · Sign-out unconfirmed"]]],
      [cleanedUp({ result: null }), "Cleanup not confirmed", [["Cleanup", "Ended · its result isn’t kept"]]],
      [summarized("cleanup", "succeeded"), "Cleanup not confirmed", [["Cleanup", "Ended · its result isn’t kept"]]],
      [cleanedUp({ state: "failed", error: { code: "internal", message: "" }, result: null }), "Cleanup not confirmed", [["Cleanup", "Ended without finishing (internal)"]]],
      [cleanedUp({ state: "failed", error: { code: "interrupted", message: "" }, result: null }), "Cleanup not confirmed", [["Cleanup", "Ended as the Host restarted"]]],
      // A check that failed is never settled by what its result lists.
      [cleanedUp({ state: "failed", error: { code: "internal", message: "" }, result: { cleanups: [item()] } }), "Cleanup not confirmed", [["Cleanup", "Ended without finishing (internal)"]]],
    ];
    const page = await render(signIn(entry).element);
    for (const [asked, title, fields] of cases) {
      await page.rerender(signIn(entry, { asked }).element);
      header(title);
      for (const [label, value] of fields) field(label, value);
      if (!settled.includes(title)) for (const name of settled) expect(screen.queryByRole("header", { name })).toBeNull();
    }

    // Settled: what is saved checked on the credentials page, or onward to the setup.
    const resolved = signIn(entry, { asked: cleanedUp({ result: { cleanups: [item()] } }) });
    await page.rerender(resolved.element);
    await press("Check credentials");
    expect(resolved.props.onCheckCredentials).toHaveBeenCalledTimes(1);
    await press("Back to credentials");
    expect(resolved.props.onFinished).toHaveBeenCalledTimes(1);

    // Not settled: checked again, a request of its own.
    const failed = signIn(entry, { asked: cleanedUp({ state: "failed", error: { code: "interrupted", message: "" }, result: null }) });
    await page.rerender(failed.element);
    await press("Check request");
    expect(failed.props.onRetryCleanup).toHaveBeenCalledTimes(1);

    // Follow-up stopped: kept unknown here, then the Host's credentials read before more.
    const forgotten = signIn(entry, { asked: cleanedUp({ result: { cleanups: [item({ key: "forgotten", session: "forgotten" })] } }) });
    await page.rerender(forgotten.element);
    await press("Read current details");
    expect(forgotten.props.onReadAfterForget).toHaveBeenCalledTimes(1);
    await page.rerender(signIn(entry, { asked: cleanedUp({ result: { cleanups: [item({ key: "forgotten", session: "forgotten" })] } }), kept: false }).element);
    header("Progress wasn’t saved");
    await press("Retry saving");
    expect(forgotten.props.onKeepLetGo).not.toHaveBeenCalled(); // A new page's own handler
    expect(buttons()).not.toContain("Read current details");

    // CMixed: the others checked again (the let-go ones kept unknown first, by the controller).
    const mixed = signIn(entry, { asked: cleanedUp({ result: { cleanups: [item({ key: "forgotten", session: "forgotten" }), team({ session: "unknown", home: "kept" })] } }) });
    await page.rerender(mixed.element);
    await press("Check Team");
    expect(mixed.props.onRetryCleanup).toHaveBeenCalledTimes(1);
    await press("Review stopping");
    expect(mixed.props.onDone).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText(`${entry.name}, Back to setup`));
    expect(mixed.props.onBack).toHaveBeenCalledTimes(1);

    // CMixedDone: the rest settled, an earlier result still unknown here: the Host read first.
    const done = signIn(entry, { asked: cleanedUp({ result: { cleanups: [team({ session: "confirmed" })] } }), history: { state: "read", stopped: { names: Object.values(FILLS), at: NOW, records: [{ operation: "0123456789abcdef", project: "Family" }] } } });
    await page.rerender(done.element);
    header("Earlier results remain unknown");
    field("Team · …3210", "Saved key kept · Signed out");
    field("Family · …cdef", "Follow-up stopped · Outcome unknown");
    field(entry.name, "Read current credentials first");
    expect(buttons()).not.toContain("Back to setup");
    await press("Read current details");
    expect(done.props.onReadAfterForget).toHaveBeenCalledTimes(1);
  });

  it("reads back a request not known (CQuery), tracks it until stopped as confirmed (CUnknown, CEnd, CStopFail), asks nothing while this device's record of earlier sign-ins is read or unreadable (CHistory, CHistoryFail), then reads the Host before a new action (CStopped, CCurrent, CReadOnly, CNew)", async () => {
    const entry = savedHost();
    const why = { kind: "unreachable" } as never;
    const pending = signIn(entry, { asked: { step: "unknown", change: "sign_in", why, final: false } });
    const page = await render(pending.element);
    header("Check the original request");
    await press("Check again");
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

    // A4: being read, or not readable: no connecting offered; read again as asked.
    const reading = signIn(entry, { history: { state: "reading" } });
    await page.rerender(reading.element);
    header("Checking earlier sign-ins");
    field("New connections", "Paused until this check finishes");
    expect(buttons()).not.toContain("Connect");
    const unreadable = signIn(entry, { history: { state: "failed" } });
    await page.rerender(unreadable.element);
    header("Can’t read earlier sign-ins");
    field("New connections", "Paused");
    expect(buttons()).not.toContain("Connect");
    expect(buttons()).not.toContain("Enter details");
    await press("Read again");
    expect(unreadable.props.onReadHistory).toHaveBeenCalledTimes(1);
    expect(unreadable.props.onStart).not.toHaveBeenCalled();

    const read = signIn(entry, { history: history() });
    await page.rerender(read.element);
    header("Tracking stopped");
    expect(buttons()).not.toContain("Connect");
    await press("Read current details");
    expect(read.props.onReadCurrent).toHaveBeenCalledTimes(1);
    const unverified = signIn(entry, { history: history(), current: { state: "failed" } });
    await page.rerender(unverified.element);
    header(`Can’t verify ${entry.name}`);
    await press("Reconnect");
    expect(unverified.props.onReconnect).toHaveBeenCalledTimes(1);
    header("Tracking stopped"); // Then read again only as asked
    expect(unverified.props.onReadCurrent).not.toHaveBeenCalled();
    const complete = signIn(entry, { history: history(), current: { state: "read", complete: true } });
    await page.rerender(complete.element);
    header("Current credentials");
    field("Earlier operation", "Unconfirmed results stay unknown");
    await fireEvent.press(screen.getByLabelText("Saved credentials, Use saved credentials"));
    expect(complete.props.onBack).toHaveBeenCalledTimes(1);
    const none = signIn(entry, { history: history(), current: { state: "read", complete: false } });
    await page.rerender(none.element);
    header("No saved credentials");
    await press("Review new action");
    header("Start a new action?");
    field("Earlier operation", "Some results are still unknown");
    await press("New connection");
    expect(none.props.onNewAction).toHaveBeenCalledTimes(1);
    await page.rerender(signIn(entry, { history: history(), current: { state: "read", complete: false }, kept: false }).element);
    header("The earlier record is still kept");
  });

  it("review of 154e78a3 (A5): what earlier sign-ins left is listed whole (CLeft), checked again, or their follow-up stopped all together, the confirmation showing every record it lets go (CForget); a request refused as the Host stopped is reviewed once it answers; one this device could not keep is saved again (CStore)", async () => {
    const entry = savedHost();
    const family = { operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "kept" as const, session: "unknown" as const } };
    const left = signIn(entry, { offer: { ...OFFER, pending: [family] } });
    const page = await render(left.element);
    header("Earlier sign-ins");
    field("Family", "…cdef · Key saved · Sign-out unknown");
    await fireEvent.press(screen.getByLabelText(`${entry.name}, 1 pending · Back to setup`));
    expect(left.props.onBack).toHaveBeenCalledTimes(1);
    await press("Retry checks");
    expect(left.props.onCleanUp).toHaveBeenCalledWith([]);
    await press("Review stopping");
    header("Stop follow-up for one sign-in?");
    field("Family · …cdef", "Key saved · Sign-out unconfirmed");
    field(entry.name, "One temporary sign-in");
    field("LiveKit Cloud", "Check project keys and account sessions");
    await press("Stop follow-up");
    expect(left.props.onCleanUp).toHaveBeenLastCalledWith(["0123456789abcdef"]);

    const team = { operation: "fedcba9876543210", readable: true, method: "livekit_cloud", project: "Team", left: { key: "unknown" as const, session: "held" as const } };
    const two = signIn(entry, { offer: { ...OFFER, pending: [family, team] } });
    await page.rerender(two.element);
    await press("Review stopping");
    header("Stop follow-up for both sign-ins?");
    field("Family", "…cdef · Key saved · Sign-out unknown");
    field("Team", "…3210 · Save and sign-out unknown");
    field(entry.name, "Two requests and both temporary sign-ins");
    await press("Go back");
    expect(two.props.onCleanUp).not.toHaveBeenCalled();
    await press("Review stopping");
    await press("Stop follow-up for both");
    expect(two.props.onCleanUp).toHaveBeenCalledTimes(1);
    expect(two.props.onCleanUp).toHaveBeenLastCalledWith(["0123456789abcdef", "fedcba9876543210"]); // Every record shown, no other

    const three = signIn(entry, { offer: { ...OFFER, pending: [family, team, { operation: "c".repeat(16), readable: false, method: null }] } });
    await page.rerender(three.element);
    await press("Review stopping");
    header("Stop follow-up for all 3 sign-ins?");
    field("Unreadable record", "…cccc · Record can’t be read");
    await press("Stop follow-up for all");
    expect(three.props.onCleanUp).toHaveBeenLastCalledWith(["0123456789abcdef", "fedcba9876543210", "c".repeat(16)]);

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
    const item = { operation: "0123456789abcdef", readable: true, project: "Family", key: "kept", session: "unknown", home: "kept" };
    const account = { name: "Ada", email: "ada@example.org" };
    const states: Partial<CredentialSignInState>[] = [
      {},
      { offer: { ...OFFER, saved: true } },
      { offer: { ...OFFER, method: { ...METHOD, available: false, reason: null } } },
      { asked: accepted({ phase: "signing_in" }) },
      { asked: accepted({ phase: "signing_in" }), step: step({ phase: "signing_in", link: "https://cloud.livekit.io/cli/claim?t=x" }) },
      { asked: accepted({ phase: "choosing" }) },
      { asked: accepted({ phase: "choosing" }), step: step({ projects: PROJECTS, existing: [] }) },
      { asked: accepted({ phase: "choosing" }), picked: "p1", step: step({ projects: PROJECTS, account, existing: [] }) },
      { asked: accepted({ phase: "writing" }), step: step({ projects: PROJECTS, chosen: "p1" }) },
      { asked: accepted({ phase: "signing_in", state: "cancel_requested" }) },
      { asked: ended({ result: { project, set: [], cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } }) },
      { asked: ended({ result: { project, set: [], cleanup: { key: "kept", session: "unknown", home: "kept" } } }) },
      { asked: ended({ state: "failed", error: { code: "credentials_unknown", message: "" }, result: { project, cleanup: { key: "unknown", session: "held", home: "kept" } } }) },
      ...["sign_in_denied", "sign_in_expired", "no_projects", "permission_denied", "interrupted"].map((code) => ({ asked: ended({ state: "failed", error: { code, message: "" }, result: null }) })),
      { asked: ended({ state: "failed", error: { code: "credentials_unsaved", message: "" }, result: { project, cleanup: { key: "confirmed", session: "confirmed", home: "confirmed" } } }) },
      { asked: ended({ state: "failed", error: { code: "key_unknown", message: "" }, result: { project, cleanup: { key: "unknown", session: "held", home: "kept" } } }) },
      { asked: ended({ state: "canceled", error: { code: "canceled", message: "" }, result: { project, cleanup: { key: "unknown", session: "unreadable", home: "kept" } } }) },
      { asked: ended({ state: "canceled", error: { code: "canceled", message: "" }, result: { project: null, cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } }) },
      { asked: summarized("sign_in", "succeeded") },
      { asked: { step: "accepted", change: "cleanup", operation: operation({ kind: "credentials.sign_in_cleanup", phase: "cleaning" }), stale: false } },
      { asked: cleanedUp({ result: { cleanups: [item] } }) },
      { asked: cleanedUp({ result: { cleanups: [{ ...item, session: "confirmed", home: "removed" }] } }) },
      { asked: cleanedUp({ result: { cleanups: [{ ...item, session: "confirmed", home: "removed" }, { ...item, operation: "fedcba9876543210", session: "confirmed", home: "removed" }] } }) },
      { asked: cleanedUp({ result: { cleanups: [{ ...item, key: "unknown", session: "held" }] } }) },
      { asked: cleanedUp({ result: { cleanups: [{ ...item, key: "unknown", session: "confirmed" }] } }) },
      { asked: cleanedUp({ result: { cleanups: [item, { ...item, operation: "fedcba9876543210" }] } }) },
      { asked: cleanedUp({ result: { cleanups: [{ ...item, key: "forgotten", session: "forgotten", home: "removed" }] } }) },
      { asked: cleanedUp({ result: { cleanups: [{ ...item, key: "forgotten", session: "forgotten", home: "removed" }, { ...item, operation: "fedcba9876543210" }] } }) },
      { asked: cleanedUp({ result: { cleanups: [{ ...item, key: "forgotten", session: "forgotten", home: "removed" }] } }), kept: false },
      { asked: cleanedUp({ result: { cleanups: [] } }) },
      { asked: cleanedUp({ state: "failed", error: { code: "interrupted", message: "" }, result: null }) },
      { asked: summarized("cleanup", "succeeded") },
      { asked: { step: "unknown", change: "sign_in", why, final: false } },
      { asked: { step: "unknown", change: "sign_in", why, final: true } },
      { asked: { step: "unknown", change: "sign_in", why, final: true }, kept: false },
      { history: { state: "reading" } },
      { history: { state: "failed" } },
      { history: history() },
      { history: history(), current: { state: "read", complete: true } },
      { history: history(), current: { state: "read", complete: false } },
      { history: history(), current: { state: "failed" } },
      { history: history(), current: { state: "read", complete: false }, kept: false },
      { offer: { ...OFFER, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "kept", session: "unknown" } }] } },
      { offer: { ...OFFER, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }, { operation: "c".repeat(16), readable: false, method: null }] } },
      { asked: { step: "storage", change: "sign_in" } },
      // CMixedDone, CHeld (review of 2e350a83).
      { asked: cleanedUp({ result: { cleanups: [{ ...item, session: "confirmed", home: "removed" }] } }), history: { state: "read", stopped: { names: Object.values(FILLS), at: NOW, records: [{ operation: "fedcba9876543210", project: "Family" }] } } },
      { offer: { ...OFFER, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] } },
    ];
    const page = await render(zh(signIn(entry).element));
    for (const state of states) {
      await page.rerender(zh(signIn(entry, state).element));
      expect(englishShown([entry.name, "studio", "LiveKit Cloud", "Family", "Studio", "wss://family.example.org", "wss://studio.example.org", "Host", "ada@example.org", "AlphaAvatar Host", "API", "App", "cdef", "cccc"])).toEqual([]);
    }

    // CMixedDone reads the Host's credentials, as its original says.
    await page.rerender(zh(signIn(entry, states.at(-2)).element));
    header("先前结果仍未知");
    expect(buttons().slice(-2)).toEqual(["读取当前凭据", "暂时离开"]);
    await page.rerender(zh(signIn(entry, states.at(-1)).element));
    header("暂时保留登录");
    expect(buttons().slice(-2)).toEqual(["核对原请求", "查看放弃影响"]);
  });
});
