/**
 * A first Setup's fifth step, its credentials (Setup · 05 Credentials and its states 05H), bound to
 * the production sign-in controller as its route binds it (the method the bundle's credentials
 * name, read at that step), over a stand-in Host and this device's stores. The sign-in's service
 * first, its actions in its group: nothing set up, connect or enter manually; saved, use them,
 * manage them, or change the project (its replacing confirmed apart on the sign-in page), never
 * said signed in; then the model services, each by its service and the parts reading it. Being
 * read, a reading failed, a record unread, a request held, a result unknown or something an
 * earlier sign-in left, a Host not reached or not verified: looked at first, never taken for "not
 * set up"; a required model service missing comes before using what is saved.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { useEffect, type ReactElement } from "react";

import { TextProvider } from "../../src/i18n";
import { CredentialsStep, type CredentialsStepProps } from "../../src/screens/settings/hosts/host/setup/first/CredentialsStep";
import { SignInPage } from "../../src/screens/settings/hosts/host/setup/credentials/SignInPage";
import { signInEntry, type CredentialSignIn, type CredentialSignInState } from "../../src/services/hosts/host/setup/credentials/credential-sign-in";
import type { ConnectionState } from "../../src/services/hosts/host/connection/connection-view";
import { useSnapshot } from "../../src/services/react";
import { MOBILE, NOW, connected, savedHost } from "../support/screens";
import { englishShown } from "../support/no-english";
import { FILLS, METHOD, SignInDevice, SignInHost, until } from "../support/sign-in-host";

const mockSize = { width: 1440 };
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(mockSize.width, 1) };
});

const entry = savedHost();

function handlers() {
  return { onConnect: jest.fn(), onChangeProject: jest.fn(), onReviewSignIn: jest.fn(), onReadAgain: jest.fn(), onCredentials: jest.fn(), onCheck: jest.fn(), onBackToModels: jest.fn(), onReconnect: jest.fn(), onCheckHost: jest.fn(), onLeave: jest.fn() };
}

/** The credentials step as its route shows it: the sign-in read at that step, its state given. */
function Step({ signIn, on, connection }: { readonly signIn: CredentialSignIn; readonly on: ReturnType<typeof handlers>; readonly connection: ConnectionState }) {
  const state = useSnapshot(signIn);
  useEffect(() => {
    signIn.open();
    return () => signIn.leave();
  }, [signIn]);
  const props: CredentialsStepProps = { entry, connection, now: NOW, client: MOBILE, problem: null, onRetry: jest.fn(), bundle: "studio", signIn: state, ...on };
  return <CredentialsStep {...props} />;
}

/** The sign-in's credentials saved; the model service's too, unless `model` is false. */
const saved = (host: SignInHost, model = true) => (host.needs = host.needs.map((one) => (Object.values(FILLS).includes(one.name) || model ? { ...one, state: "set", stored: true } : one)));
const row = (label: string, value: string) => expect(screen.getByLabelText(`${label}, ${value}`)).toBeTruthy();
const buttons = () => screen.queryAllByRole("button").map((one) => one.props.accessibilityLabel as string);
const press = (name: string) => act(async () => fireEvent.press(screen.getByRole("button", { name })));

async function step(host: SignInHost, device: SignInDevice, { wrap = (element) => element, connection = connected(entry) }: { readonly wrap?: (element: ReactElement) => ReactElement; readonly connection?: ConnectionState } = {}) {
  const signIn = device.page(host, null);
  const on = handlers();
  await render(wrap(<Step signIn={signIn} on={on} connection={connection} />));
  await waitFor(() => expect(signIn.snapshot().offer.state).not.toBe("reading"));
  return { signIn, on };
}

describe("a first Setup's credentials step", () => {
  it("nothing set up: its service's group first, connect or enter manually in it; then the model services, each by what reads it", async () => {
    const host = new SignInHost();
    const { signIn, on } = await step(host, new SignInDevice());
    expect(signIn.method).toBe("livekit_cloud"); // Read from the bundle's needs
    await waitFor(() => expect(screen.getByRole("header", { name: "LiveKit Cloud · Not set up" })).toBeTruthy());
    expect(screen.getByRole("header", { name: "05  Credentials" })).toBeTruthy();
    expect(screen.getByText("Step 5 of 5 · studio")).toBeTruthy();
    row(`Save on ${entry.name}`, "Required for calls. Connect or enter the details below.");
    // The model services after it: the service as its module names it, what reads it as its part does.
    row("OpenAI", "Missing · Required for conversation");
    const order = buttons();
    expect(order.indexOf("Connect LiveKit Cloud")).toBeLessThan(order.indexOf("Enter manually"));
    expect(order.indexOf("Enter manually")).toBeLessThan(order.indexOf("Back to models"));
    expect(order).not.toContain("Use existing credentials and check");
    await press("Connect LiveKit Cloud");
    expect(on.onConnect).toHaveBeenCalledTimes(1);
    await press("Enter manually");
    expect(on.onCredentials).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.press(screen.getByLabelText("Manage credentials, View or change credentials for studio")));
    expect(on.onCredentials).toHaveBeenCalledTimes(2);
    await press("Back to models");
    expect(on.onBackToModels).toHaveBeenCalledTimes(1);
    expect(host.asked).toEqual([]); // Connecting is asked on the sign-in page, explained first
  });

  it("credentials saved: each value configured, never shown; used as they are, managed, or another project chosen; never said signed in", async () => {
    const host = new SignInHost();
    saved(host);
    const { on } = await step(host, new SignInDevice());
    await waitFor(() => expect(screen.getByRole("header", { name: "LiveKit Cloud · Configured" })).toBeTruthy());
    row("Server address", "Configured");
    row("API key", "Configured");
    row("API secret", "Configured");
    row("OpenAI", "Configured · conversation");
    expect(buttons()).not.toContain("Connect LiveKit Cloud");
    expect(screen.queryByText(/signed in/i)).toBeNull();
    await press("Use existing credentials and check");
    expect(on.onCheck).toHaveBeenCalledTimes(1);
    await press("Manage credentials");
    expect(on.onCredentials).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.press(screen.getByLabelText(`Change project, Saved on ${entry.name}. You may be signed out.`)));
    expect(on.onChangeProject).toHaveBeenCalledTimes(1);
    expect(host.asked).toEqual([]);
  });

  it("a required model service missing comes before using what is saved (KeyRequired)", async () => {
    const host = new SignInHost();
    saved(host, false);
    const { on } = await step(host, new SignInDevice());
    await waitFor(() => expect(screen.getByText("Add the required OpenAI key to continue.")).toBeTruthy());
    row(`Saved on ${entry.name}`, "No changes needed for calls.");
    expect(buttons()).not.toContain("Use existing credentials and check");
    await press("Add OpenAI key");
    expect(on.onCredentials).toHaveBeenCalledTimes(1);
    expect(on.onCheck).not.toHaveBeenCalled();
  });

  it("no sign-in fills the bundle's credentials: the model services alone, and on to the check (KeyNoCloud); not offered on this Host: entered manually (KeyManual)", async () => {
    const host = new SignInHost();
    host.offered = { ...host.offered, methods: [] };
    host.needs = host.needs.filter((one) => one.sign_in === null).map((one) => ({ ...one, state: "set" }));
    const { on } = await step(host, new SignInDevice());
    await waitFor(() => expect(screen.getByRole("header", { name: "Model services" })).toBeTruthy());
    expect(screen.queryByRole("header", { name: /LiveKit Cloud/ })).toBeNull();
    // Its last action checks the configuration, and says so.
    await press("Continue and check");
    expect(on.onCheck).toHaveBeenCalledTimes(1);

    const manual = new SignInHost();
    manual.offered = { ...manual.offered, methods: [{ ...METHOD, available: false, reason: "no build" }] };
    await step(manual, new SignInDevice());
    await waitFor(() => row(`Save on ${entry.name}`, "This Host can’t open a browser sign-in. Enter the project details manually."));
    expect(buttons()).toContain("Enter manually");
    expect(buttons()).not.toContain("Connect LiveKit Cloud");
  });

  const looked: [string, string, string, (host: SignInHost, device: SignInDevice) => Promise<void>][] = [
    ["a reading failed", "Couldn’t read your credentials", "Try again", async (host) => void (host.stopping = true)],
    ["a record unread", "Couldn’t read earlier requests", "Read record", async (_, device) => device.corruptHistory()],
    ["a result kept unknown", "Earlier connection", "Check sign-in", async (_, device) => device.drafts.stopped("entry-1", "remembered").put("sign_in", { names: Object.values(FILLS), at: NOW })],
    ["an earlier sign-in's leftovers", "Earlier connection", "Check sign-in", async (host) => void (host.offered = { ...host.offered, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] })],
    [
      "a request held",
      "A credential change is still in progress",
      "View change",
      async (host, device) => {
        const other = device.page(host);
        other.open();
        await until(() => other.snapshot().offer.state === "read" && other.snapshot().history.state === "read");
        void other.start();
        await until(() => other.snapshot().asked.step === "accepted");
        other.leave();
      },
    ],
  ];
  it.each(looked)("looked at first, never taken for not set up, its credentials saved or not: %s", async (what, title, action, make) => {
    const host = new SignInHost();
    const device = new SignInDevice();
    saved(host);
    await make(host, device);
    const { signIn, on } = await step(host, device);
    await waitFor(() => expect(screen.getByText(title)).toBeTruthy(), { timeout: 3000 });
    for (const offered of ["Connect LiveKit Cloud", "Enter manually", "Use existing credentials and check", "Manage credentials", "Continue and check"]) expect(buttons()).not.toContain(offered);
    expect(screen.queryByLabelText(/^Change project/)).toBeNull();
    await press(action);
    const called = action === "Try again" || action === "Read record" ? on.onReadAgain : on.onReviewSignIn;
    expect(called).toHaveBeenCalledTimes(1);
    await act(async () => signIn.start()); // Past the step: nothing asked either
    expect(host.asked.filter((one) => one.endpoint === "credentials.sign_in")).toHaveLength(what === "a request held" ? 1 : 0);
  });

  it("a Host not reached, or not verified, comes first: nothing read from it is offered (KeyOffline, KeyIdentity)", async () => {
    const host = new SignInHost();
    saved(host);
    const base = connected(entry);
    const offline: ConnectionState = { ...base, link: { ...base.link, state: "unreachable", reason: "timeout" } };
    const { on } = await step(host, new SignInDevice(), { connection: offline });
    expect(screen.getByText(`${entry.name} is unreachable`)).toBeTruthy();
    expect(buttons()).not.toContain("Use existing credentials and check");
    await press("Reconnect");
    expect(on.onReconnect).toHaveBeenCalledTimes(1);

    const changed: ConnectionState = { ...base, identity: { ...base.identity, freshness: "current", value: { ...(base.identity as { value: object }).value, state: "changed" } } as ConnectionState["identity"] };
    const other = await step(new SignInHost(), new SignInDevice(), { connection: changed });
    expect(screen.getByText(`Is this ${entry.name}?`)).toBeTruthy();
    await press("Check Host");
    expect(other.on.onCheckHost).toHaveBeenCalledTimes(1);
  });

  it("on a phone, its group's actions one under another, each the width; wider, side by side", async () => {
    mockSize.width = 390;
    await step(new SignInHost(), new SignInDevice());
    await waitFor(() => expect(screen.getByRole("button", { name: "Connect LiveKit Cloud" })).toBeTruthy());
    expect(screen.getByTestId("group-actions").props.style).toEqual(expect.objectContaining({ flexDirection: "column", alignItems: "stretch" }));
    mockSize.width = 1440;
    await step(new SignInHost(), new SignInDevice());
    await waitFor(() => expect(screen.getByRole("button", { name: "Connect LiveKit Cloud" })).toBeTruthy());
    expect(screen.getByTestId("group-actions").props.style).toEqual(expect.objectContaining({ flexDirection: "row", flexWrap: "wrap" }));
  });

  it("classifies only an idle sign-in with nothing earlier to look at as connectable, being read as checking", () => {
    const base: CredentialSignInState = {
      offer: { state: "read", method: METHOD, fills: FILLS, saved: false, pending: [], needs: [], parts: [] },
      asked: { step: "idle" },
      step: { state: "none" },
      picked: null,
      choice: { state: "none" },
      history: { state: "read", stopped: null },
      kept: true,
      current: { state: "none" },
    };
    expect(signInEntry(base)).toBe("none");
    expect(signInEntry({ ...base, offer: { ...base.offer, saved: true } as CredentialSignInState["offer"] })).toBe("saved");
    expect(signInEntry({ ...base, offer: { state: "reading" } })).toBe("checking");
    expect(signInEntry({ ...base, history: { state: "reading" } })).toBe("checking");
    expect(signInEntry({ ...base, asked: { step: "reading", change: "sign_in" } })).toBe("checking");
    expect(signInEntry({ ...base, kept: false })).toBe("attention");
    expect(signInEntry({ ...base, offer: { state: "failed", code: "unreachable", message: "" } })).toBe("unread");
    expect(signInEntry({ ...base, history: { state: "failed" } })).toBe("unread");
    expect(signInEntry({ ...base, offer: { ...base.offer, method: { ...METHOD, available: false, reason: "no build" } } as CredentialSignInState["offer"] })).toBe("manual");
    expect(signInEntry({ ...base, offer: { ...base.offer, method: null, fills: null } as CredentialSignInState["offer"] })).toBe("absent");
  });

  const page = (signIn: CredentialSignIn) => <SignInPage entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={signIn} opening="start" onReconnect={jest.fn()} onManual={jest.fn()} onFinished={jest.fn()} onBack={jest.fn()} onLeave={jest.fn()} />;

  it("opened from the step to connect: what connecting does said first (CStart)", async () => {
    const host = new SignInHost();
    await render(page(new SignInDevice().page(host)));
    expect((await screen.findAllByRole("header", { name: "Request a sign-in link" })).length).toBeGreaterThan(0);
    expect(host.asked).toEqual([]);
  });

  it("opened from the step to connect, something earlier to look at still comes first (CLeft)", async () => {
    const host = new SignInHost();
    host.offered = { ...host.offered, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "kept", session: "unknown" } }] };
    await render(page(new SignInDevice().page(host)));
    expect((await screen.findAllByRole("header", { name: "Earlier sign-ins" })).length).toBeGreaterThan(0);
  });

  const zhStates: [string, (host: SignInHost) => void][] = [
    ["nothing set up", () => undefined],
    ["saved", saved],
    ["leftovers", (host) => void (host.offered = { ...host.offered, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "kept", session: "unknown" } }] })],
  ];
  it.each(zhStates)("in Chinese, with no English left: %s", async (_, make) => {
    const zh = (element: ReactElement) => (
      <TextProvider language="zh-Hans" system="en">
        {element}
      </TextProvider>
    );
    const host = new SignInHost();
    make(host);
    const { signIn } = await step(host, new SignInDevice(), { wrap: zh });
    await waitFor(() => expect(signInEntry(signIn.snapshot())).not.toBe("checking"));
    expect(englishShown([entry.name, "studio", "LiveKit Cloud", "OpenAI", "Host", "API Key", "API Secret"])).toEqual([]);
  });
});
