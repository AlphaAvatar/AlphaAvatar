/**
 * The sign-in page as its route shows it (review of 154e78a3): the page bound to the production
 * controller (`SignInPage` over `CredentialSignIn`), over a stand-in Host and this device's
 * stores, so that what a press sends is what reaches the Host: a retried sign-out is a cleanup of
 * its own, asked only once the shown end is let go here; an end's leftovers retried apart from how
 * it ended; nothing asked while this device's record of an earlier sign-in is unreadable; one
 * record let go at a time; a browser that does not open said, the link kept.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";

import { SignInPage } from "../../src/screens/settings/hosts/host/setup/credentials/SignInPage";
import { MOBILE, NOW, connected, savedHost } from "../support/screens";
import { FILLS, SignInDevice, SignInHost } from "../support/sign-in-host";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({ id: "host-a" }) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(1440, 1) };
});

beforeEach(() => {
  jest.restoreAllMocks();
});

const handlers = () => ({ onReconnect: jest.fn(), onManual: jest.fn(), onFinished: jest.fn(), onBack: jest.fn() });

async function shown(host: SignInHost, device: SignInDevice) {
  const entry = savedHost();
  const signIn = device.page(host);
  const on = handlers();
  await render(<SignInPage entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={signIn} inSetup {...on} />);
  return { entry, signIn, on };
}

const title = (name: string) => screen.findAllByRole("header", { name });
const press = (name: string) => act(async () => fireEvent.press(screen.getByRole("button", { name })));
const field = (label: string, value: string) => expect(screen.getByLabelText(`${label}, ${value}`)).toBeTruthy();
const buttons = () => screen.queryAllByRole("button").map((one) => one.props.accessibilityLabel as string);
const move = (host: SignInHost, id: string, change: Parameters<SignInHost["move"]>[1]) => act(async () => host.move(id, change));

/** Signed in, asked from the page as a person would: Connect, then Request link. */
async function asked(host: SignInHost) {
  await title("Connect LiveKit Cloud");
  await press("Connect");
  await title("Request a sign-in link");
  await press("Request link");
  await waitFor(() => expect(host.asked).toHaveLength(1));
}

describe("the sign-in page over its controller", () => {
  it("A1: Retry sign-out lets the shown end go first, then asks a cleanup of its own, never a sign-in or a key; not let go here, nothing is asked", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const { on } = await shown(host, device);
    await asked(host);
    await move(host, "op1", { state: "succeeded", phase: "done", result: { project: { name: "demo", url: "wss://demo" }, set: Object.values(FILLS).sort(), cleanup: { key: "kept", session: "unknown", home: "kept" } } });
    await title("Credentials saved");
    field("Temporary sign-in", "Sign-out not confirmed");

    device.records.faults.fail("set"); // The end cannot be let go on this device
    await press("Retry sign-out");
    await title("Progress wasn’t saved");
    expect(host.asked).toHaveLength(1);

    await press("Retry saving"); // Read back: the same end, shown again
    await title("Credentials saved");
    host.needs = host.needs.map((one) => (Object.values(FILLS).includes(one.name) ? { ...one, state: "set", stored: true } : one));
    await press("Retry sign-out");
    await waitFor(() => expect(host.asked).toHaveLength(2));
    expect(host.asked.at(-1)).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } });
    expect((await device.held.scope("entry-1", "remembered").list()).map((one) => one.endpoint)).toEqual(["credentials.sign_in_cleanup"]);
    await title("Checking earlier sign-ins");

    await move(host, "op2", { state: "succeeded", phase: "done", result: { cleanups: [{ operation: "0123456789abcdef", readable: true, project: "demo", key: "kept", session: "confirmed", home: "removed" }] } });
    await title("Sign-in checked");
    field("demo", "…cdef · Saved key kept · Signed out");
    await press("Back to setup");
    await waitFor(() => expect(on.onFinished).toHaveBeenCalledTimes(1));
    expect(host.asked.map((one) => one.endpoint)).toEqual(["credentials.sign_in", "credentials.sign_in_cleanup"]);
  });

  it("goes on with the setup only once its end is let go here; not let go, the page says so and stays", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const { on } = await shown(host, device);
    await asked(host);
    await move(host, "op1", { state: "succeeded", phase: "done", result: { project: { name: "demo", url: "wss://demo" }, set: Object.values(FILLS).sort(), cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } });
    await title("Credentials saved");
    device.records.faults.fail("set");
    await press("Continue setup");
    await title("Progress wasn’t saved");
    expect(on.onFinished).not.toHaveBeenCalled();
    await press("Retry saving");
    await title("Credentials saved");
    await press("Continue setup");
    await waitFor(() => expect(on.onFinished).toHaveBeenCalledTimes(1));
  });

  it("A2, A3: a cancel's leftovers are said and retried apart from it; a cleanup that fails, or ends without its result, is never said finished", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    await shown(host, device);
    await asked(host);
    await move(host, "op1", { state: "canceled", phase: "done", error: { code: "canceled", message: "Canceled" }, result: { project: { name: "demo" }, cleanup: { key: "unknown", session: "held", home: "kept" } } });
    await title("Canceled, checks still needed");
    field("Temporary sign-in", "May still be active");
    expect(buttons()).not.toContain("Back to setup");

    await press("Check results");
    await waitFor(() => expect(host.asked.at(-1)).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } }));
    await move(host, "op2", { state: "failed", phase: "done", error: { code: "interrupted", message: "" }, result: null });
    await title("Cleanup not confirmed");
    field("Cleanup", "Ended as the Host restarted");

    await press("Check request");
    await waitFor(() => expect(host.asked).toHaveLength(3));
    await move(host, "op3", { state: "succeeded", phase: "done", result: null });
    await title("Cleanup not confirmed");
    field("Cleanup", "Ended · its result isn’t kept");
    expect(screen.queryByRole("header", { name: "Sign-in checked" })).toBeNull();
  });

  it("CKey: a key whose saving is not confirmed is checked by a cleanup; no second key or sign-in is offered", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    await shown(host, device);
    await asked(host);
    await move(host, "op1", { state: "failed", phase: "done", error: { code: "credentials_unknown", message: "" }, result: { project: { name: "demo" }, cleanup: { key: "unknown", session: "held", home: "kept" } } });
    await title("Key created, save unconfirmed");
    expect(buttons()).not.toContain("Connect again");
    await press("Check save");
    await waitFor(() => expect(host.asked.at(-1)).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } }));
    expect(host.asked.filter((one) => one.endpoint === "credentials.sign_in")).toHaveLength(1);
  });

  it("A4: nothing is asked while this device's record of an earlier sign-in cannot be read, by the page or past it; read again, connecting is offered", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    await device.corruptHistory();
    const { signIn } = await shown(host, device);
    await title("Can’t read earlier sign-ins");
    expect(buttons()).not.toContain("Connect");
    await act(async () => signIn.start()); // Past the page: refused all the same
    expect(host.asked).toEqual([]);

    await device.clearHistory();
    await press("Read again");
    await title("Connect LiveKit Cloud");
    await asked(host);
  });

  it("A4: an earlier sign-in stopped unknown: the Host's credentials read, then a new action confirmed, before anything is asked", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    await device.drafts.stopped("entry-1", "remembered").put("sign_in", { names: Object.values(FILLS), at: NOW });
    const { signIn } = await shown(host, device);
    await title("Tracking stopped");
    await act(async () => signIn.start());
    expect(host.asked).toEqual([]);
    await press("Read current details");
    await title("No saved credentials");
    await press("Review new action");
    await press("New connection");
    await title("Request a sign-in link");
    await press("Request link");
    await waitFor(() => expect(host.asked).toHaveLength(1));
  });

  it("A5: what several earlier sign-ins left is listed whole; stopping their follow-up sends exactly the records shown and confirmed", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    host.offered = {
      ...host.offered,
      pending: [
        { operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "Family", left: { key: "kept", session: "unknown" } },
        { operation: "fedcba9876543210", readable: true, method: "livekit_cloud", project: "Studio", left: { key: "unknown", session: "held" } },
      ],
    };
    const { signIn } = await shown(host, device);
    await title("Earlier sign-ins");
    field("Family", "…cdef · Key saved · Sign-out unknown");
    field("Studio", "…3210 · Save and sign-out unknown");
    await act(async () => signIn.cleanUp(["0123456789abcdef", "0000000000000000"])); // One not shown: refused
    expect(host.asked).toEqual([]);
    await press("Review stopping");
    await title("Stop follow-up for both sign-ins?");
    field("Family", "…cdef · Key saved · Sign-out unknown");
    field("Studio", "…3210 · Save and sign-out unknown");
    await press("Stop follow-up for both");
    await waitFor(() => expect(host.asked).toHaveLength(1));
    expect(host.asked[0]).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: ["0123456789abcdef", "fedcba9876543210"] } });

    // Follow-up stopped (CForgotten): kept unknown here, then the Host's credentials read before
    // a new action, never a sign-in offered straight away.
    await move(host, "op1", { state: "succeeded", phase: "done", result: { cleanups: [{ operation: "0123456789abcdef", readable: true, project: "Family", key: "kept", session: "forgotten", home: "removed" }, { operation: "fedcba9876543210", readable: true, project: "Studio", key: "forgotten", session: "forgotten", home: "removed" }] } });
    await title("Follow-up stopped");
    field("Temporary sign-ins", "Both sign-outs unconfirmed");
    host.offered = { ...host.offered, pending: [] };
    await press("Read current details");
    await title("No saved credentials");
    field("Earlier operation", "Unconfirmed results stay unknown");
    expect(buttons()).not.toContain("Connect");
    expect(signIn.snapshot().history).toMatchObject({ state: "read", stopped: { names: Object.values(FILLS) } });
    expect(host.asked).toHaveLength(1);
  });

  it("opens the approval link in this device's browser at a press of its own; one that does not open is said, and tried again", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const open = jest.spyOn(Linking, "openURL").mockRejectedValueOnce(new Error("no browser")).mockResolvedValue(undefined);
    await shown(host, device);
    await asked(host);
    const link = "https://cloud.livekit.io/cli/claim?t=x";
    host.steps.set("op1", { operation: "op1", phase: "signing_in", link, account: null, projects: null, existing: null, chosen: null });
    await move(host, "op1", { phase: "signing_in" });
    await title("Open LiveKit Cloud");
    expect(open).not.toHaveBeenCalled(); // Never opened by itself
    await press("Open browser");
    await title("Browser didn’t open");
    await press("Open again");
    await title("Confirm in your browser");
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith(link);
  });
});
