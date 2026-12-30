/**
 * A first Setup's credentials step and the sign-in that fills them (supplement to the review of
 * 2e350a83; design L0 `6552:90008` and LCreds `6553:103858`): the step bound to the production
 * sign-in controller as its route binds it (the method the bundle's credentials name, read at
 * that step), over a stand-in Host and this device's stores. Nothing set up: connect, or type the
 * details; credentials saved: use them, or change the project (its replacing confirmed apart on
 * the sign-in page); being read, a result unknown, a request held, a record unread or something an
 * earlier sign-in left: looked at first, never taken for "not set up"; saved credentials are never
 * said "signed in".
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { useEffect, type ReactElement } from "react";

import { TextProvider } from "../../src/i18n";
import { BundleSetupScreen, type BundleSetupProps } from "../../src/screens/settings/hosts/host/setup/first/BundleSetupScreen";
import { SignInPage } from "../../src/screens/settings/hosts/host/setup/credentials/SignInPage";
import type { SetupFlow } from "../../src/services/hosts/host/setup/edit/drafts";
import { signInEntry, type CredentialSignIn, type CredentialSignInState } from "../../src/services/hosts/host/setup/credentials/credential-sign-in";
import { useSnapshot } from "../../src/services/react";
import { MOBILE, NOW, connected, savedHost } from "../support/screens";
import { englishShown } from "../support/no-english";
import { FILLS, METHOD, SignInDevice, SignInHost, until } from "../support/sign-in-host";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(1440, 1) };
});

const FLOW: SetupFlow = { id: "flow-1xxxxxxxxxxxxxxxx", bundle: "studio", origin: "new", stage: "credentials", checked: null, stopped: null, enabling: null, at: NOW };
const entry = savedHost();

function handlers() {
  return { onCredentials: jest.fn(), onAdvance: jest.fn(), onConnect: jest.fn(), onChangeProject: jest.fn(), onReviewSignIn: jest.fn(), onBack: jest.fn() };
}

/** The credentials step as its route shows it: the sign-in read at that step, its state given. */
function Step({ signIn, on }: { readonly signIn: CredentialSignIn; readonly on: ReturnType<typeof handlers> }) {
  const state = useSnapshot(signIn);
  useEffect(() => {
    signIn.open();
    return () => signIn.leave();
  }, [signIn]);
  const props = {
    entry,
    connection: connected(entry),
    now: NOW,
    client: MOBILE,
    problem: null,
    onRetry: jest.fn(),
    state: { creation: { state: "created", name: "studio" }, flow: FLOW, record: "read", unsaved: false, reread: "none", asked: { step: "idle" }, check: null, enabling: { state: "none" }, restart: { state: "reading" } },
    onCreate: jest.fn(),
    onRecheck: jest.fn(),
    onEdit: jest.fn(),
    onFeatures: jest.fn(),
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
    canDrop: false,
    onReopen: jest.fn(),
    onReadRestart: jest.fn(),
    onRestart: jest.fn(),
    onStart: jest.fn(),
    onDrop: jest.fn(async () => true),
    ...on,
    signIn: state,
  } as unknown as BundleSetupProps;
  return <BundleSetupScreen {...props} />;
}

const saved = (host: SignInHost) => (host.needs = host.needs.map((one) => (Object.values(FILLS).includes(one.name) ? { ...one, state: "set", stored: true } : one)));
const field = (label: string, value: string) => expect(screen.getByLabelText(`${label}, ${value}`)).toBeTruthy();
const buttons = () => screen.queryAllByRole("button").map((one) => one.props.accessibilityLabel as string);
const press = (name: string) => act(async () => fireEvent.press(screen.getByRole("button", { name })));

async function step(host: SignInHost, device: SignInDevice, wrap: (element: ReactElement) => ReactElement = (element) => element) {
  const signIn = device.page(host, null);
  const on = handlers();
  await render(wrap(<Step signIn={signIn} on={on} />));
  await waitFor(() => expect(signIn.snapshot().offer.state).not.toBe("reading"));
  return { signIn, on };
}

describe("a first Setup's credentials step and its sign-in", () => {
  it("nothing set up: connecting LiveKit Cloud first, typing the details beside it; the method the bundle's credentials name", async () => {
    const host = new SignInHost();
    const { signIn, on } = await step(host, new SignInDevice());
    expect(signIn.method).toBe("livekit_cloud"); // Read from the bundle's needs
    await waitFor(() => field("LiveKit Cloud", "Not set up · Choose a project after connecting"));
    field("Where keys are saved", `${entry.name} · Existing keys stay hidden`);
    expect(buttons()).toEqual(expect.arrayContaining(["Connect LiveKit Cloud", "Enter details"]));
    expect(buttons()).not.toContain("Use existing credentials");
    await press("Connect LiveKit Cloud");
    expect(on.onConnect).toHaveBeenCalledTimes(1);
    await press("Enter details");
    expect(on.onCredentials).toHaveBeenCalledTimes(1);
    expect(host.asked).toEqual([]); // Connecting is asked on the sign-in page, explained first
  });

  it("credentials saved: used as they are, or another project chosen (its replacing confirmed apart), never said signed in", async () => {
    const host = new SignInHost();
    saved(host);
    const { on } = await step(host, new SignInDevice());
    await waitFor(() => screen.getByLabelText(`Change project, Saved on ${entry.name} · Values hidden`));
    expect(buttons()).not.toContain("Connect LiveKit Cloud");
    expect(screen.queryByText(/signed in/i)).toBeNull();
    await press("Use existing credentials");
    expect(on.onAdvance).toHaveBeenCalledWith("check");
    await press("Manage credentials");
    expect(on.onCredentials).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText(`Change project, Saved on ${entry.name} · Values hidden`));
    expect(on.onChangeProject).toHaveBeenCalledTimes(1);
    expect(host.asked).toEqual([]);
  });

  const looked: [string, (host: SignInHost, device: SignInDevice) => Promise<void>][] = [
    ["a record unread", async (_, device) => device.corruptHistory()],
    ["a result kept unknown", async (_, device) => device.drafts.stopped("entry-1", "remembered").put("sign_in", { names: Object.values(FILLS), at: NOW })],
    ["an earlier sign-in's leftovers", async (host) => void (host.offered = { ...host.offered, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] })],
    [
      "a request held",
      async (host, device) => {
        const other = device.page(host);
        other.open();
        await until(() => other.snapshot().offer.state === "read" && other.snapshot().history.state === "read");
        void other.start();
        await until(() => other.snapshot().asked.step === "accepted");
        other.leave();
      },
    ],
    ["a reading failed", async (host) => void (host.stopping = true)],
  ];
  it.each(looked)("looked at first, never taken for not set up, its credentials saved or not: %s", async (what, make) => {
    const host = new SignInHost();
    const device = new SignInDevice();
    saved(host);
    await make(host, device);
    const { signIn, on } = await step(host, device);
    await waitFor(() => expect(signInEntry(signIn.snapshot())).toBe("attention"), { timeout: 3000 });
    const service = what === "a reading failed" ? "Calls" : "LiveKit Cloud";
    field(service, "An earlier sign-in needs a check first");
    for (const offered of ["Connect LiveKit Cloud", "Enter details", "Use existing credentials", "Manage credentials"]) expect(buttons()).not.toContain(offered);
    expect(screen.queryByLabelText(/^Change project/)).toBeNull();
    await press(`Check ${service}`);
    expect(on.onReviewSignIn).toHaveBeenCalledTimes(1);
    await act(async () => signIn.start()); // Past the step: nothing asked either
    expect(host.asked.filter((one) => one.endpoint === "credentials.sign_in")).toHaveLength(what === "a request held" ? 1 : 0);
  });

  it("classifies only an idle sign-in with nothing earlier to look at as connectable, being read as checking", () => {
    const base: CredentialSignInState = {
      offer: { state: "read", method: METHOD, fills: FILLS, saved: false, pending: [] },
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
    expect(signInEntry({ ...base, offer: { ...base.offer, method: { ...METHOD, available: false, reason: "no build" } } as CredentialSignInState["offer"] })).toBe("manual");
    expect(signInEntry({ ...base, offer: { ...base.offer, method: null, fills: null } as CredentialSignInState["offer"] })).toBe("absent");
  });

  const page = (signIn: CredentialSignIn) => <SignInPage entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={signIn} inSetup opening="start" onReconnect={jest.fn()} onManual={jest.fn()} onFinished={jest.fn()} onBack={jest.fn()} />;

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
    const { signIn } = await step(host, new SignInDevice(), zh);
    await waitFor(() => expect(signInEntry(signIn.snapshot())).not.toBe("checking"));
    expect(englishShown([entry.name, "studio", "LiveKit Cloud", "Host"])).toEqual([]);
  });
});
