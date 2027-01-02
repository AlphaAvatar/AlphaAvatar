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

const handlers = () => ({ onReconnect: jest.fn(), onManual: jest.fn(), onFinished: jest.fn(), onBack: jest.fn(), onLeave: jest.fn() });

async function shown(host: SignInHost, device: SignInDevice) {
  const entry = savedHost();
  const signIn = device.page(host);
  const on = handlers();
  const element = (one: typeof signIn, key: string) => <SignInPage key={key} entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={one} {...on} />;
  const view = await render(element(signIn, "first"));
  /** The page left and opened again (the App restarted): a new page over a new controller. */
  const reopened = async () => {
    const again = device.page(host);
    await view.rerender(element(again, "again"));
    return again;
  };
  return { entry, signIn, on, reopened };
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
    await title("Finish on this device"); // Its result kept, only this device's record to write
    expect(host.asked).toHaveLength(1);

    // Written again alone, then the cleanup it was let go for (review of 171becca, P2).
    host.needs = host.needs.map((one) => (Object.values(FILLS).includes(one.name) ? { ...one, state: "set", stored: true } : one));
    await press("Retry local update");
    await waitFor(() => expect(host.asked).toHaveLength(2));
    expect(host.asked.at(-1)).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } });
    expect((await device.held.scope("entry-1", "remembered").list()).map((one) => one.endpoint)).toEqual(["credentials.sign_in_cleanup"]);
    await title("Checking earlier sign-ins");

    await move(host, "op2", { state: "succeeded", phase: "done", result: { cleanups: [{ operation: "0123456789abcdef", readable: true, project: "demo", key: "kept", session: "confirmed", home: "removed" }] } });
    await title("Sign-in checked");
    field("demo", "…cdef · Saved key kept · Signed out");
    await press("Back to credentials");
    await waitFor(() => expect(on.onFinished).toHaveBeenCalledTimes(1));
    expect(host.asked.map((one) => one.endpoint)).toEqual(["credentials.sign_in", "credentials.sign_in_cleanup"]);
  });

  it("review of 171becca (P2, return): back where it was asked from only once its end is let go here; not let go, only this device's record is written again (nothing read from the Host or asked of it), its result kept, then back", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const { on } = await shown(host, device);
    await asked(host);
    await move(host, "op1", { state: "succeeded", phase: "done", result: { project: { name: "demo", url: "wss://demo" }, set: Object.values(FILLS).sort(), cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } });
    await title("Credentials saved");
    device.records.faults.fail("set");
    await press("Back to credentials");
    await title("Finish on this device");
    field("Original request", "Original result retained");
    expect(on.onFinished).not.toHaveBeenCalled();
    const read = jest.spyOn(host, "move"); // Nothing the Host holds changes from here
    await press("Retry local update");
    await waitFor(() => expect(on.onFinished).toHaveBeenCalledWith({ from: "setup", bundle: "studio" }));
    expect(on.onFinished).toHaveBeenCalledTimes(1);
    expect(host.tries).toBe(1); // One sign-in asked, nothing else
    expect(read).not.toHaveBeenCalled();
    expect(await device.held.scope("entry-1", "remembered").list()).toEqual([]);
  });

  it("review of 171becca (P2, tracking): taken up after tracking was interrupted, the page left or the App restarted, by the original operation and request alone, where it was asked from kept with it; one the Host never received is never sent again", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const entry = savedHost();
    const on = handlers();
    const element = (one: ReturnType<SignInDevice["page"]>, key: string) => <SignInPage key={key} entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={one} {...on} />;
    const view = await render(element(device.page(host), "setup"));
    await asked(host);

    // Its reading fails: no longer shown as under way; read back by the person, nothing asked.
    host.stopping = true;
    await move(host, "op1", { phase: "signing_in" });
    await title("Tracking interrupted");
    host.stopping = false;
    await press("Check original request");
    await waitFor(() => expect(screen.queryAllByRole("header", { name: "Tracking interrupted" })).toHaveLength(0));
    expect(host.tries).toBe(1);

    // Opened again from the credentials page (the App restarted): the original request read back.
    await view.rerender(element(device.page(host, "livekit_cloud", undefined, "credentials"), "management"));
    await move(host, "op1", { state: "succeeded", phase: "done", result: { project: { name: "demo", url: "wss://demo" }, set: Object.values(FILLS).sort(), cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } });
    await title("Credentials saved");
    await press("Back to credentials");
    await waitFor(() => expect(on.onFinished).toHaveBeenCalledWith({ from: "setup", bundle: "studio" })); // As it was asked
    expect(host.tries).toBe(1);

    // Sent and lost before it arrived: read back, proved never accepted, said so, never sent again.
    host.drop = true;
    await title("Connect LiveKit Cloud");
    await press("Connect");
    await press("Request link");
    await title("Check the original request");
    host.drop = false;
    await press("Check again");
    await title("Sign-in didn’t start");
    expect(host.tries).toBe(2); // The one try, and no copy of it
    await press("Connect again");
    await title("Connect LiveKit Cloud");
    expect(host.tries).toBe(2);
    expect(await device.held.scope("entry-1", "remembered").list()).toEqual([]);
  });

  const SAVED = { state: "succeeded", phase: "done", result: { project: { name: "demo", url: "wss://demo" }, set: Object.values(FILLS).sort(), cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } } as const;
  const heldNow = (device: SignInDevice) => device.held.scope("entry-1", "remembered").list();
  type Shown = { readonly press: typeof press; readonly unmount: () => Promise<void>; readonly showOther: () => Promise<void> };
  const ways: [string, (shown: Shown) => Promise<void>][] = [
    ["left for now", (shown) => shown.press("Leave for now")],
    ["closed", (shown) => shown.unmount()],
    ["showing another Host's sign-in in its place", (shown) => shown.showOther()],
  ];
  it.each(ways)("review of ad7a96fc (P2, left): its end being let go here, the page %s: letting it go goes on to its end, and the page moves nowhere", async (_, leave) => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const entry = savedHost();
    const on = handlers();
    const element = (one: ReturnType<SignInDevice["page"]>) => <SignInPage key="page" entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={one} {...on} />;
    const view = await render(element(device.page(host)));
    await asked(host);
    await move(host, "op1", SAVED);
    await title("Credentials saved");
    const release = device.records.faults.hold("set", 1); // How it ended written; its request let go once released
    await press("Back to credentials");
    await title("Updating this device");
    await leave({ press, unmount: async () => view.unmount(), showOther: async () => view.rerender(element(new SignInDevice().page(new SignInHost()))) });
    await act(async () => release());
    await waitFor(async () => expect(await heldNow(device)).toEqual([]));
    await act(async () => new Promise((done) => setTimeout(done, 10)));
    expect(on.onFinished).not.toHaveBeenCalled();
    expect(on.onBack).not.toHaveBeenCalled();
    expect(host.tries).toBe(1);
  });

  it("review of ad7a96fc (P2, left): closed while how it ended is still being written, before its request is let go: both still done here, the page moving nowhere", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const entry = savedHost();
    const on = handlers();
    const view = await render(<SignInPage entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={device.page(host)} {...on} />);
    await asked(host);
    await move(host, "op1", SAVED);
    await title("Credentials saved");
    const release = device.records.faults.hold("set"); // Writing how it ended waits
    await press("Back to credentials");
    await view.unmount();
    await act(async () => release());
    await waitFor(async () => expect(await heldNow(device)).toEqual([]));
    expect(on.onFinished).not.toHaveBeenCalled();
    expect(host.tries).toBe(1);
  });

  it("review of ad7a96fc (P2, restart): saved, letting it go here failed, the App restarted and opened from the credentials page with the Host not reached: its success taken up from this device's record, only that record written again, then back where it was asked from; nothing of the request asked of or read from the Host", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    const entry = savedHost();
    const on = handlers();
    const element = (one: ReturnType<SignInDevice["page"]>, key: string) => <SignInPage key={key} entry={entry} connection={connected(entry)} now={NOW} client={MOBILE} problem={null} onRetry={jest.fn()} onDevicesAndAccess={jest.fn()} signIn={one} {...on} />;
    const view = await render(element(device.page(host), "first"));
    await asked(host);
    await move(host, "op1", SAVED);
    await title("Credentials saved");
    device.records.faults.fail("set", 1, { skip: 1 }); // How it ended written; letting its request go fails
    await press("Back to credentials");
    await title("Finish on this device");
    expect(on.onFinished).not.toHaveBeenCalled();
    const [kept] = await heldNow(device);
    expect(kept!.concluded).toEqual({ end: { step: "ended", summary: expect.objectContaining({ id: "op1", state: "succeeded" }) }, then: "return" });
    expect(JSON.stringify([...device.records.values])).toContain("op1");
    expect(JSON.stringify([...device.records.values])).not.toContain("wss://demo"); // Nothing of its result kept: the server is a credential

    host.offline = true;
    await view.rerender(element(device.page(host, "livekit_cloud", undefined, "credentials"), "restarted"));
    await title("Finish on this device");
    field("Original request", "Original result retained");
    device.records.faults.fail("set"); // Written again, failing once more: still only that
    await press("Retry local update");
    await title("Finish on this device");
    await press("Retry local update");
    await waitFor(() => expect(on.onFinished).toHaveBeenCalledWith({ from: "setup", bundle: "studio" })); // As it was asked
    expect(on.onFinished).toHaveBeenCalledTimes(1);
    expect(await heldNow(device)).toEqual([]);
    expect(host.tries).toBe(1);
    expect(host.unreached.filter((one) => one !== "signIns" && one !== "setupForm")).toEqual([]); // What it offers read; nothing of the request
  });

  it("A2, A3: a cancel's leftovers are said and retried apart from it; a cleanup that fails, or ends without its result, is never said finished", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    await shown(host, device);
    await asked(host);
    await move(host, "op1", { state: "canceled", phase: "done", error: { code: "canceled", message: "Canceled" }, result: { project: { name: "demo" }, cleanup: { key: "unknown", session: "held", home: "kept" } } });
    await title("Canceled, checks still needed");
    field("Temporary sign-in", "Kept for this check");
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

  it("review of 2e350a83: A let go while another device left B: A's unknown kept before anything else; B checked again and settled; left and opened again, A's unknown still asks for the current details and a confirmed new action", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    host.offered = { ...host.offered, pending: [{ operation: "aaaaaaaaaaaaaaaa", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] };
    const first = await shown(host, device);
    await title("Temporary sign-in kept");
    await press("Review stopping");
    await title("Stop follow-up for one sign-in?");
    await press("Stop follow-up");
    await waitFor(() => expect(host.asked).toHaveLength(1));
    expect(host.asked[0]).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: ["aaaaaaaaaaaaaaaa"] } });
    host.offered = { ...host.offered, pending: [{ operation: "bbbbbbbbbbbbbbbb", readable: true, method: "livekit_cloud", project: "Team", left: { key: "kept", session: "unknown" } }] };
    await move(host, "op1", { state: "succeeded", phase: "done", result: { cleanups: [
      { operation: "aaaaaaaaaaaaaaaa", readable: true, project: "Family", key: "forgotten", session: "forgotten", home: "removed" },
      { operation: "bbbbbbbbbbbbbbbb", readable: true, project: "Team", key: "kept", session: "unknown", home: "kept" },
    ] } });
    await title("One sign-in needs attention");
    field("Family · …aaaa", "Follow-up stopped · Outcome unknown");
    field("Team · …bbbb", "Key saved · Sign-out unconfirmed");
    await waitFor(() => expect(first.signIn.snapshot().history).toMatchObject({ state: "read", stopped: { names: Object.values(FILLS), records: [{ operation: "aaaaaaaaaaaaaaaa", project: "Family" }] } }));

    await press("Check Team");
    await waitFor(() => expect(host.asked).toHaveLength(2));
    expect(host.asked[1]).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } });
    host.offered = { ...host.offered, pending: [] };
    await move(host, "op2", { state: "succeeded", phase: "done", result: { cleanups: [{ operation: "bbbbbbbbbbbbbbbb", readable: true, project: "Team", key: "kept", session: "confirmed", home: "removed" }] } });
    // B settled, A still unknown here (CMixedDone): not "checked", the Host read first.
    await title("Earlier results remain unknown");
    field("Family · …aaaa", "Follow-up stopped · Outcome unknown");
    expect(buttons()).not.toContain("Back to setup");

    // Left and opened again: the same end taken up, A still unknown; one press reads the Host.
    const again = await first.reopened();
    await title("Earlier results remain unknown");
    field("Family · …aaaa", "Follow-up stopped · Outcome unknown");
    expect(buttons()).not.toContain("Connect");
    await act(async () => again.start());
    expect(host.asked).toHaveLength(2);
    await press("Read current details");
    await title("No saved credentials");
    expect(again.snapshot().current).toEqual({ state: "read", complete: false });
    await press("Review new action");
    await press("New connection");
    await title("Request a sign-in link");
    await press("Request link");
    await waitFor(() => expect(host.asked).toHaveLength(3));
  });

  it("review of 2e350a83: what was let go not kept on this device: the result stays, nothing more is asked, until saved again", async () => {
    const host = new SignInHost();
    const device = new SignInDevice();
    host.offered = { ...host.offered, pending: [{ operation: "aaaaaaaaaaaaaaaa", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] };
    await shown(host, device);
    await title("Temporary sign-in kept");
    await press("Review stopping");
    await press("Stop follow-up");
    await waitFor(() => expect(host.asked).toHaveLength(1));
    device.secrets.faults.fail("set", 1);
    await move(host, "op1", { state: "succeeded", phase: "done", result: { cleanups: [
      { operation: "aaaaaaaaaaaaaaaa", readable: true, project: "Family", key: "forgotten", session: "forgotten", home: "removed" },
      { operation: "bbbbbbbbbbbbbbbb", readable: true, project: "Team", key: "kept", session: "unknown", home: "kept" },
    ] } });
    await title("Progress wasn’t saved");
    field("This device", "Couldn’t keep what was let go as unknown");
    expect(buttons()).not.toContain("Retry checks");
    expect(buttons()).not.toContain("Earlier sign-ins");
    await press("Retry saving");
    await title("One sign-in needs attention");
    expect(host.asked).toHaveLength(1);
  });
});
