/** The pairing screens: what each step says and offers, with stand-in actions. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { PairingScreen, type PairingActions, type PairingScreenProps } from "../../src/screens/settings/hosts/add/pairing/PairingScreen";
import type { CredentialStage } from "../../src/services/hosts/host-registry";
import type { PairingStep, PairingTarget } from "../../src/services/hosts/add/pairing/pairing";
import { TextProvider } from "../../src/i18n";
import { avatarView, connected, rowGroupOf, savedHost, BROWSER, DESKTOP, MOBILE } from "../support/screens";
import { current } from "../../src/services/hosts/host/connection/connection-view";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/pair", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const PIN = "aF5vNmwIl8YqJJy7_bu2oyOiQ2LUgXFNbpiAEksh27I";
const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + "A".repeat(86);
const HOST = "abcdefghijklmnopqrstuvwxyz234567";
const INVITATION =
  `alphaavatar://pair?v=2&ik=${KEY}&code=ABCD-EFGH&g=0123456789abcdef` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent("https://192.168.1.20:8091")}&spki=${PIN}`;
const TARGET: PairingTarget = {
  kind: "invitation",
  address: "https://192.168.1.20:8091",
  routes: ["https://192.168.1.20:8091"],
  code: "ABCD-EFGH",
  generation: "0123456789abcdef",
  expected: { identityKey: KEY, spki: PIN, expiresAt: Date.parse("2026-12-01T00:10:00Z") },
  deviceName: "Phone",
  persistence: "remembered",
};
const REQUEST = { entryId: "e", requestId: "r", kind: "invitation" as const, comparisonCode: null, expiresAt: null, scopes: ["manage" as const], deviceName: "Phone" };

function actions(): PairingActions & Record<string, jest.Mock> {
  return {
    begin: jest.fn(async () => undefined),
    request: jest.fn(async () => undefined),
    stopWaiting: jest.fn(),
    resume: jest.fn(async () => undefined),
    withdraw: jest.fn(async () => undefined),
    cancel: jest.fn(),
    connectThroughRelay: jest.fn(async () => undefined),
  } as unknown as PairingActions & Record<string, jest.Mock>;
}

/** The Host just saved ("e"), its Avatar running as read now. */
const SAVED = savedHost({ id: "e" });
const RUNNING = connected(SAVED, { avatar: current(avatarView({ state: "running" }), Date.parse("2026-12-01T00:06:10Z")) });

function props(step: PairingStep, given: PairingActions, more: Partial<PairingScreenProps> = {}): PairingScreenProps {
  return {
    step,
    queued: false,
    actions: given,
    client: MOBILE,
    deviceName: "Phone",
    now: () => Date.parse("2026-12-01T00:06:12Z"),
    connection: RUNNING,
    stageOf: () => null,
    requestOf: () => null,
    onClose: () => undefined,
    onAddHost: () => undefined,
    onOpenHost: () => undefined,
    onDone: () => undefined,
    ...more,
  };
}

async function show(step: PairingStep, given = actions(), more: Partial<PairingScreenProps> = {}) {
  await render(<PairingScreen {...props(step, given, more)} />);
  return given;
}

/** KX, asking before a withdrawal: a page of its own (Figma 5948:25143), shown or not. */
const asking = () => screen.queryByText("Withdraw this request?");
/** The footer's buttons among `labels`, in the tree's order: what is shown, and what keyboard
 * focus follows. */
const buttonOrder = (labels: readonly string[]) => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string).filter((label) => labels.includes(label));


describe("the pairing screens", () => {
  it("check an invitation the App was opened with at once: the identity key and certificate key it names", async () => {
    const given = await show({ step: "idle" }, actions(), { invitation: INVITATION });
    expect(given.begin).toHaveBeenCalledWith({
      kind: "invitation",
      address: "https://192.168.1.20:8091",
      routes: ["https://192.168.1.20:8091"],
      code: "ABCD-EFGH",
      generation: "0123456789abcdef",
      expected: { expiresAt: Date.parse("2026-12-01T00:10:00Z"), identityKey: KEY, spki: PIN },
      deviceName: "Phone",
      persistence: "remembered",
    });
  });

  it("pass each new invitation the same screen is given to the service once, whatever the step", async () => {
    const given = actions();
    const NEXT = INVITATION.replace("ABCD-EFGH", "WXYZ-2345");
    const screenWith = (step: PairingStep, invitation: string) => <PairingScreen {...props(step, given, { invitation, now: () => 0 })} />;
    const shown = await render(screenWith({ step: "idle" }, INVITATION));
    expect(given.begin).toHaveBeenCalledTimes(1);

    // A new code while waiting on the first: the service, not the screen, decides it waits.
    const waiting: PairingStep = {
      step: "waiting",
      interrupted: false,
      compatibility: null,
      request: REQUEST,
    };
    await shown.rerender(screenWith(waiting, NEXT));
    expect(given.begin).toHaveBeenCalledTimes(2);
    expect(given.begin).toHaveBeenLastCalledWith(expect.objectContaining({ code: "WXYZ-2345" }));

    // The same link again is not passed on twice.
    await shown.rerender(screenWith({ step: "idle" }, NEXT));
    expect(given.begin).toHaveBeenCalledTimes(2);
  });

  it("say when a new invitation waits for the pairing under way", async () => {
    await show({ step: "stopped", request: REQUEST }, actions(), { queued: true });
    expect(screen.getByText(/new invitation is waiting/)).toBeTruthy();
  });

  it("check a new invitation at once from a step that holds nothing, such as an expired one", async () => {
    const given = actions();
    await show({ step: "invitation_expired", target: TARGET }, given, { invitation: INVITATION });
    expect(given.begin).toHaveBeenCalledTimes(1);
  });

  it("say so for a link that is no invitation, and send nothing (C20): an invitation or an address and code instead", async () => {
    const given = await show({ step: "idle" }, actions(), { invitation: "alphaavatar://pair?v=1&url=nope" });
    expect(screen.getByText("This invitation is of a version this App can't read")).toBeTruthy();
    expect(screen.getByText("Nothing was sent")).toBeTruthy();
    expect(given.begin).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Enter details"));
    expect(screen.getByLabelText("Device address")).toBeTruthy();

    await show({ step: "idle" }, actions(), { invitation: "https://example.com/menu" });
    expect(screen.getByText("This is not a connection invitation")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Open an invitation"));
    expect(screen.getByLabelText("Invitation link")).toBeTruthy();
  });

  it("confirm the target by its identity, signed by the key the invitation names", async () => {
    const given = await show({
      step: "confirm",
      target: TARGET,
      host: { hostId: HOST, fingerprint: "79CC-80D5-EC05-CD23", version: "0.7.0" },
      transport: { state: "pinned", key: PIN, listed: true },
      scopes: ["manage"],
      compare: false,
    });

    // Figma KV: the device by its address, its identity checked, what is asked; the identity a row away.
    expect(screen.getByText("Connect to 192.168.1.20:8091?")).toBeTruthy();
    expect(screen.getByText("Identity checked · Not paired")).toBeTruthy();
    expect(screen.getByText("Manage this Host")).toBeTruthy();
    expect(screen.getByText("Access starts after approval and saving.")).toBeTruthy();
    // One Rows / Information card: the two facts, then Identity details, a hairline between each.
    expect(rowGroupOf(screen.getByLabelText("Identity details, View the full ID and fingerprint."))).toEqual({
      rows: ["Device, 192.168.1.20:8091\nIdentity checked · Not paired", "Requested access, Manage this Host\nAccess starts after approval and saving.", "Identity details, View the full ID and fingerprint."],
      hairlines: 2,
    });
    // KI: the Host ID, the fingerprint, the transport and the version, which close back to the review.
    expect(screen.queryByText("79CC-80D5-EC05-CD23")).toBeNull();
    expect(screen.queryByText(/A certificate key the Host's identity signs for/)).toBeNull();
    expect(screen.queryByText("0.7.0")).toBeNull();
    // KI (Figma 5948:25140): a page of its own over KV, nothing of KV's to press meanwhile.
    await fireEvent.press(screen.getByLabelText("Identity details, View the full ID and fingerprint."));
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(screen.queryByLabelText("Request access")).toBeNull();
    const details = screen;
    expect(details.getByText("Device identity")).toBeTruthy();
    expect(details.getByText("Compare these details on the other device. If they differ, go back without sending a request.")).toBeTruthy();
    expect(details.getByText("79CC-80D5-EC05-CD23")).toBeTruthy();
    expect(details.getByText("From this invitation")).toBeTruthy();
    // KI: Host ID and Fingerprint first, as rows of one card; the address-like values selectable.
    expect(rowGroupOf(details.getByLabelText(/^Host ID, /)).rows.slice(0, 2)).toEqual(["Host ID, abcdefghijklmnopqrstuvwxyz234567\nFrom this invitation", "Fingerprint, 79CC-80D5-EC05-CD23\nVerified device response"]);
    expect(details.getByText(/A certificate key the Host's identity signs for, held to for everything sent/)).toBeTruthy();
    expect(details.getByText("0.7.0")).toBeTruthy();
    expect(details.getByText(HOST)).toBeTruthy();
    await fireEvent.press(details.getByLabelText("Back to review"));
    expect(screen.queryByText("Device identity")).toBeNull(); // Back to KV
    expect(given.request).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Request access"));
    expect(given.request).toHaveBeenCalled();
  });

  it("D03: Choose another Host abandons the check (nothing kept is ended) and returns to Add a Host", async () => {
    const onAddHost = jest.fn();
    const given = await show(
      { step: "confirm", target: TARGET, host: { hostId: HOST, fingerprint: "79CC-80D5-EC05-CD23", version: "0.7.0" }, transport: { state: "pinned", key: PIN, listed: true }, scopes: ["manage"], compare: false },
      actions(),
      { onAddHost },
    );
    await fireEvent.press(screen.getByLabelText("Cancel"));
    expect(given.cancel).toHaveBeenCalledTimes(1);
    expect(onAddHost).toHaveBeenCalledTimes(1);
    expect(given.withdraw).not.toHaveBeenCalled();
  });

  it("ask the user to compare the fingerprint for an address entered by hand", async () => {
    await show({
      step: "confirm",
      target: { ...TARGET, expected: null },
      host: { hostId: HOST, fingerprint: "79CC-80D5-EC05-CD23", version: "0.7.0" },
      transport: { state: "pinned", key: PIN, listed: true },
      scopes: ["manage"],
      compare: true,
    });
    expect(screen.getByText(/compare its fingerprint with the one the Host's owner sees/)).toBeTruthy();
  });

  it("offer no way past a certificate the Host's identity does not sign for, or an identity not shown", async () => {
    await show({ step: "untrusted", shown: "x".repeat(43), target: TARGET });
    expect(screen.getByText("Not a certificate the Host signs for")).toBeTruthy();
    expect(screen.queryByText(/trust this key/i)).toBeNull();

    await show({ step: "unverified", problem: "expired", target: TARGET, entryId: null });
    expect(screen.getByText(/its document has expired \(or this device's clock is wrong\)/)).toBeTruthy();
    expect(screen.queryByText("Request access")).toBeNull();
    // Review of d3f0f285, P3: a task: Try again first, the other way in after it (as rendered, which is
    // the keyboard's order too).
    expect(buttonOrder(["Try again", "Open invitation"])).toEqual(["Try again", "Open invitation"]);
  });

  it("call a server error what it is: reachable, answering with an error, never \"Cannot reach\"", async () => {
    const given = await show({ step: "unreachable", reason: "server", target: TARGET });
    expect(screen.getByText("192.168.1.20:8091 answered with an error")).toBeTruthy();
    expect(screen.queryByText(/Cannot reach/)).toBeNull();
    expect(screen.queryByText(/not reachable/)).toBeNull();
    // Review of d3f0f285, P3: a task: Try again first, the other way in after it.
    expect(buttonOrder(["Try again", "Open invitation"])).toEqual(["Try again", "Open invitation"]);
    await fireEvent.press(screen.getByText("Try again"));
    expect(given.begin).toHaveBeenCalledWith(TARGET);
  });

  it("tell an unreachable address in a browser by every cause the browser hides", async () => {
    await show({ step: "unreachable", reason: "network", target: TARGET }, actions(), { client: BROWSER });
    expect(screen.getByText(/certificate it does not trust/)).toBeTruthy();
    expect(screen.getByText(/not a network path/)).toBeTruthy();
  });

  it("C23: wait with the comparison code the Host chose and the time left; pausing stops here only and withdraws nothing; withdrawing asks first (O25)", async () => {
    const given = await show({
      step: "waiting",
      interrupted: false,
      compatibility: null,
      request: {
        entryId: "e",
        requestId: "r",
        kind: "invitation",
        comparisonCode: "714206",
        expiresAt: Date.parse("2026-12-01T00:10:00Z"),
        scopes: ["manage"],
        deviceName: "Phone",
      },
    }, actions(), { hostName: () => "Studio" });
    // C23: the comparison code large, this request and when it ends; its ID only in Details.
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    expect(screen.getByText("714 206")).toBeTruthy();
    expect(screen.getByText("Expires in 03:48")).toBeTruthy();
    expect(screen.getByText("Request sent · Not yet paired")).toBeTruthy(); // Figma KW, under the Host's name
    expect(screen.getByText("Closing this page keeps the request.")).toBeTruthy();
    expect(screen.queryByText(/Saved request|^r$/)).toBeNull();
    await fireEvent.press(screen.getByLabelText("Details"));
    expect(screen.getByText("r")).toBeTruthy();

    // Figma KW: Pause waiting, then Withdraw request…; neither the main action.
    const order = screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);
    expect(order.filter((label) => ["Pause waiting", "Withdraw request…"].includes(label))).toEqual(["Pause waiting", "Withdraw request…"]);

    // Pausing stops checking here only: nothing asked, nothing withdrawn.
    await fireEvent.press(screen.getByLabelText("Pause waiting"));
    expect(given.stopWaiting).toHaveBeenCalledTimes(1);
    expect(given.withdraw).not.toHaveBeenCalled();
    expect(asking()).toBeNull();

    // Withdrawing asks first (O25; Figma KX a page of its own), and only its confirmation
    // withdraws that very request.
    await fireEvent.press(screen.getByLabelText("Withdraw request…"));
    const dialog = screen;
    expect(asking()).toBeTruthy();
    expect(screen.queryByLabelText("Pause waiting")).toBeNull(); // In KW's place
    expect(dialog.getByText("This request is for Studio. If already approved, withdrawing will revoke this device’s access.")).toBeTruthy(); // Figma KX: its Host named
    expect(buttonOrder(["Cancel", "Withdraw request"])).toEqual(["Cancel", "Withdraw request"]); // Withdrawing: Cancel first
    expect(given.withdraw).not.toHaveBeenCalled();
    await fireEvent.press(dialog.getByLabelText("Withdraw request"));
    expect(given.withdraw).toHaveBeenCalledWith("e", REQUEST.requestId);
    expect(given.stopWaiting).toHaveBeenCalledTimes(1);
  });

  it("review of 3acfe649, item 2: a withdrawal asked about one request never withdraws the next one made for the same Host on the page", async () => {
    const given = actions();
    const shown = await render(<PairingScreen {...props({ step: "waiting", interrupted: false, compatibility: null, request: REQUEST }, given)} />);
    await fireEvent.press(screen.getByLabelText("Withdraw request…"));
    expect(asking()).toBeTruthy();

    // R1 ends while asked (its time up): the question goes with it.
    await shown.rerender(<PairingScreen {...props({ step: "expired", entryId: "e" }, given)} />);
    expect(asking()).toBeNull();

    // R2 for the same Host, made on the same page: no question comes back for it.
    const next = { ...REQUEST, requestId: "r2" };
    await shown.rerender(<PairingScreen {...props({ step: "waiting", interrupted: false, compatibility: null, request: next }, given)} />);
    expect(asking()).toBeNull();
    expect(given.withdraw).not.toHaveBeenCalled();

    // Asked about R2 itself, its confirmation withdraws R2, named as such.
    await fireEvent.press(screen.getByLabelText("Withdraw request…"));
    await fireEvent.press(screen.getByLabelText("Withdraw request"));
    expect(given.withdraw).toHaveBeenCalledWith("e", "r2");
  });

  it("review of 3acfe649, item 2: the pairing kept for the Host becoming another request ends a withdrawal asked about", async () => {
    const given = actions();
    const shown = await render(<PairingScreen {...props({ step: "not_requested", reason: "unknown", target: TARGET, entryId: "e" }, given, { requestOf: () => "r1" })} />);
    await fireEvent.press(screen.getByLabelText("Withdraw request…"));
    expect(asking()).toBeTruthy();
    await shown.rerender(<PairingScreen {...props({ step: "not_requested", reason: "unknown", target: TARGET, entryId: "e" }, given, { requestOf: () => "r2" })} />);
    expect(asking()).toBeNull(); // The pairing kept is another request now
    expect(given.withdraw).not.toHaveBeenCalled();
  });

  it.each([
    ["KW", { step: "waiting", interrupted: false, compatibility: null, request: REQUEST } as PairingStep, "Pause waiting"],
    ["KQ", { step: "stopped", request: REQUEST } as PairingStep, "Resume waiting"],
  ])("KX (Figma 5948:25143, a page of its own): its Cancel returns to %s, the page it was asked from, withdrawing and pausing nothing", async (_from, step, back) => {
    const given = await show(step);
    await fireEvent.press(screen.getByLabelText("Withdraw request…"));
    expect(asking()).toBeTruthy();
    expect(screen.queryByLabelText(back)).toBeNull();
    // The cancel comes first, the safe choice (Figma KX), then the withdrawal.
    const buttons = screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);
    expect(buttons.filter((label) => label === "Cancel" || label === "Withdraw request")).toEqual(["Cancel", "Withdraw request"]);
    await fireEvent.press(screen.getByLabelText("Cancel"));
    expect(asking()).toBeNull();
    expect(screen.getByLabelText(back)).toBeTruthy(); // Back where it was asked from
    expect(given.stopWaiting).not.toHaveBeenCalled();
    expect(given.resume).not.toHaveBeenCalled();
    expect(given.withdraw).not.toHaveBeenCalled();
  });

  it("say a request whose answer never came is of unknown result (O21), and keep checking that same request, or withdraw it (asked first)", async () => {
    const given = await show({ step: "not_requested", reason: "unknown", target: TARGET, entryId: "e" }, actions(), { requestOf: () => "r1" });
    expect(screen.getByText("Request result unknown")).toBeTruthy();
    expect(screen.getByText(/sends the same request again, never a second one/)).toBeTruthy();
    expect(screen.queryByText(/failed|cancelled|not sent/i)).toBeNull();
    await fireEvent.press(screen.getByLabelText("Continue checking"));
    expect(given.resume).toHaveBeenCalledWith("e");
    expect(given.begin).not.toHaveBeenCalled(); // Never a new request
    await fireEvent.press(screen.getByLabelText("Withdraw request…"));
    expect(given.withdraw).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Withdraw request"));
    expect(given.withdraw).toHaveBeenCalledTimes(1);
    expect(given.withdraw).toHaveBeenCalledWith("e", "r1");
  });

  it("review of effebfc3, item 1: with no request held for the Host (its credential gone), no withdrawal is offered, asked or bound to whatever comes next", async () => {
    const given = actions();
    const steps: PairingStep[] = [
      { step: "not_requested", reason: "unknown", target: TARGET, entryId: "e" },
      { step: "interrupted", entryId: "e", storage: null, outcome: null },
    ];
    for (const shown of steps) {
      await render(<PairingScreen {...props(shown, given, { requestOf: () => null })} />);
      expect(screen.queryByLabelText("Withdraw request…")).toBeNull();
      expect(screen.queryByTestId("dialog")).toBeNull();
    }
    // Then R2, made for the same Host (here or in another tab): nothing asked earlier carries over.
    const shown = await render(<PairingScreen {...props({ step: "interrupted", entryId: "e", storage: null, outcome: null }, given, { requestOf: () => null })} />);
    await shown.rerender(<PairingScreen {...props({ step: "waiting", interrupted: false, compatibility: null, request: { ...REQUEST, requestId: "r2" } }, given)} />);
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(given.withdraw).not.toHaveBeenCalled();
  });

  it("say pairing could not be prepared when nothing was sent (O41): what storage said and left, no request on the Host; tried again from a check", async () => {
    const given = await show({ step: "not_requested", reason: "storage", target: TARGET, entryId: null, storage: "write_failed", outcome: "unchanged", persistence: "remembered" });
    expect(screen.getByText("Couldn't prepare pairing")).toBeTruthy();
    expect(screen.getByText(/Nothing was sent/)).toBeTruthy();
    expect(screen.getByText("Not created")).toBeTruthy();
    expect(screen.getByText("Secure storage could not be written")).toBeTruthy();
    expect(screen.getByText("Nothing it was asked to change was changed.")).toBeTruthy();
    expect(screen.queryByText(/read back|verified/i)).toBeNull(); // No read-back that does not exist
    await fireEvent.press(screen.getByLabelText("Try again"));
    expect(given.begin).toHaveBeenCalledWith(TARGET);
  });

  it("O41 → O29 in a browser: another save mode chosen, then the same Host checked again with it; nothing requested until then", async () => {
    const given = await show({ step: "not_requested", reason: "storage", target: { ...TARGET, persistence: "remembered" }, entryId: null, storage: "unavailable", outcome: null, persistence: "remembered" }, actions(), { client: BROWSER });
    await fireEvent.press(screen.getByLabelText("Choose save mode"));
    expect(screen.getByText("Choose a working save mode")).toBeTruthy();
    expect(screen.getByText("Remember storage could not be prepared. No request has been submitted.")).toBeTruthy();
    expect(given.begin).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("This tab"));
    await fireEvent.press(screen.getByLabelText("Continue"));
    expect(given.begin).toHaveBeenCalledWith({ ...TARGET, persistence: "session" });
    expect(given.request).not.toHaveBeenCalled();
  });

  it("show the request being saved, then the saved request being sent, and a confirmation under way, as their own steps", async () => {
    await show({ step: "requesting", target: TARGET, phase: "saving" });
    expect(screen.getByText("Saving the request on this device")).toBeTruthy();
    await show({ step: "requesting", target: TARGET, phase: "sending" });
    expect(screen.getByText("Sending saved request")).toBeTruthy();
    await show({ step: "confirming", entryId: "e" });
    expect(screen.getByText("Finishing your connection")).toBeTruthy();
    expect(screen.getByLabelText("Saving access…").props.accessibilityState).toMatchObject({ busy: true, disabled: true }); // Figma KF: no tap of its own (O15, O22), no Cancel
  });

  it("say a withdrawal without an answer is of unknown result (O26), keeping what it needs; checking its status goes on with the same withdrawal; no Close of its own", async () => {
    const given = await show({ step: "leaving", entryId: "e", interrupted: true });
    expect(screen.getByText("Withdrawal result unknown")).toBeTruthy();
    expect(screen.queryByText(/Request withdrawn/)).toBeNull();
    expect(screen.queryByLabelText("Close")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Check status"));
    expect(given.withdraw).toHaveBeenCalledWith("e");
    expect(given.begin).not.toHaveBeenCalled();
  });

  it.each([
    ["approved", "Confirmation result unknown"],
    ["sent", "Request result unknown"],
    ["leaving", "Withdrawal result unknown"],
  ] as const)("say an interruption at the %s stage is of unknown result, and resume it", async (stage: CredentialStage, title: string) => {
    const given = await show({ step: "interrupted", entryId: "e", storage: null, outcome: null }, actions(), { stageOf: () => stage, requestOf: () => "r1" }); // Held: its request known
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(/Not a failure: the result is unknown/)).toBeTruthy();
    // O23, O21, O26: continue checking the same one; withdrawing stays, asked first.
    await fireEvent.press(screen.getByLabelText("Continue checking"));
    expect(given.resume).toHaveBeenCalledWith("e");
    expect(given.begin).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Withdraw request…")).toBeTruthy();
  });

  it("show a storage failure and what it left apart from the Host's answer", async () => {
    await show({ step: "interrupted", entryId: "e", storage: "write_failed", outcome: "partial" }, actions(), { stageOf: () => "approved" });
    expect(screen.getByText("Couldn't save on this device")).toBeTruthy();
    expect(screen.getByText("Secure storage could not be written")).toBeTruthy();
    expect(screen.getByText("Part of it was saved.")).toBeTruthy();
  });

  it("leave the page without ending the pairing under way", async () => {
    const onClose = jest.fn();
    const given = await show({ step: "waiting", interrupted: false, compatibility: null, request: REQUEST }, actions(), { onClose });
    await fireEvent.press(screen.getByLabelText("Close Onboarding"));
    expect(onClose).toHaveBeenCalled();
    expect(given.cancel).not.toHaveBeenCalled();
    expect(given.stopWaiting).not.toHaveBeenCalled();
  });

  it("say this Host is already paired here, and offer to go on with it", async () => {
    const given = await show({ step: "already_paired", entryId: "e", target: TARGET });
    await fireEvent.press(screen.getByText("Go on with it"));
    expect(given.resume).toHaveBeenCalledWith("e");
  });

  it("show the access granted and the Avatar as read, once saved", async () => {
    const onOpenHost = jest.fn();
    const given = await show({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "remembered" }, actions(), { onOpenHost });
    expect(screen.getByText("Manage this Host")).toBeTruthy();
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    // Figma KD: the Host paired, Done the main action; Open Host kept beside it.
    expect(screen.getByText(/ is paired$/)).toBeTruthy();
    expect(screen.getByText("Approved and saved")).toBeTruthy();
    expect(screen.getByLabelText("Done")).toBeTruthy();
    // Review of 88eb5076, P3: no time without one kept ("Just now" stood however long the page did);
    // where it is kept said once, by the connection.
    expect(screen.getByLabelText("Pairing, Approved and saved")).toBeTruthy();
    expect(screen.queryByText(/Just now|刚刚/)).toBeNull();
    expect(screen.getAllByText("Saved on this device")).toHaveLength(1);
    await fireEvent.press(screen.getByLabelText("Open Host"));
    expect(given.cancel).toHaveBeenCalled();
    expect(onOpenHost).toHaveBeenCalledWith("e");
  });

  it("say a browser keeps the credential for the session of the tab that paired, unless asked to remember it", async () => {
    await show({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "session" }, actions(), { client: BROWSER });
    expect(screen.getByText("Kept for this tab's session")).toBeTruthy();
    expect(screen.getByText("A reload keeps it; a new tab usually starts without it.")).toBeTruthy();
    // No promise a browser does not keep: a page this tab opens may be given a copy of its session.
    expect(screen.queryByText(/browser session|only this tab|this tab only|another tab does not|other tabs never/)).toBeNull();
    await show({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "remembered" }, actions(), { client: BROWSER });
    expect(screen.getByText("Remembered in this browser")).toBeTruthy();
  });

  it("in the desktop application, promise what it does: saved in the Keychain, no browser or tab, no remembering to choose", async () => {
    const given = await show({ step: "idle" }, actions(), { client: DESKTOP, deviceName: DESKTOP.deviceName, invitation: INVITATION });
    // Opened with an invitation: begun to be saved (the Keychain keeps no tab's session).
    expect(given.begin).toHaveBeenCalledWith(expect.objectContaining({ persistence: "remembered", deviceName: "AlphaAvatar on Test Mac" }));
    await show({ step: "idle" }, actions(), { client: DESKTOP, deviceName: DESKTOP.deviceName });
    expect(screen.queryByText("Remember this browser")).toBeNull();
    expect(screen.queryByText(/tab's session|this browser/)).toBeNull();

    await show({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "remembered" }, actions(), { client: DESKTOP });
    expect(screen.getByText("Saved on this Mac")).toBeTruthy();
    expect(screen.getByText("The credential this device made is in the Keychain; the Host keeps only its hash.")).toBeTruthy();
    expect(screen.queryByText(/browser|tab/)).toBeNull();
  });

  it("in a browser, ask where to keep the access before anything is checked (C21B): this tab by default, or remembered; a pasted invitation too", async () => {
    let given = await show({ step: "idle" }, actions(), { client: BROWSER, deviceName: BROWSER.deviceName, invitation: INVITATION });
    expect(screen.getByText("Save access in this browser")).toBeTruthy();
    expect(screen.getByLabelText("This tab").props.accessibilityState).toEqual({ checked: true });
    expect(given.begin).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Remember"));
    await fireEvent.press(screen.getByLabelText("Continue"));
    expect(given.begin).toHaveBeenCalledTimes(1);
    expect(given.begin).toHaveBeenCalledWith(expect.objectContaining({ persistence: "remembered", code: "ABCD-EFGH", deviceName: BROWSER.deviceName }));

    given = await show({ step: "idle" }, actions(), { client: BROWSER, deviceName: BROWSER.deviceName });
    expect(screen.queryByText("Remember this browser")).toBeNull(); // No switch on the entry any more
    await act(() => fireEvent.changeText(screen.getByLabelText("Invitation link"), INVITATION));
    await fireEvent.press(screen.getByLabelText("Review device"));
    expect(given.begin).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Continue"));
    expect(given.begin).toHaveBeenCalledWith(expect.objectContaining({ persistence: "session", code: "ABCD-EFGH" }));
  });

  it("a link in a browser is taken once its save mode is chosen: left before, nothing was begun or noted", async () => {
    const noted = new Set<string>();
    const given = await show({ step: "idle" }, actions(), { client: BROWSER, invitation: INVITATION, taken: (link) => noted.has(link), onTaken: (link) => noted.add(link) });
    expect(noted.size).toBe(0);
    await fireEvent.press(screen.getByLabelText("Continue"));
    expect([...noted]).toEqual([INVITATION]);
    expect(given.begin).toHaveBeenCalledTimes(1);
    await show({ step: "checking", target: TARGET }, given, { client: BROWSER, invitation: INVITATION, taken: (link) => noted.has(link), onTaken: (link) => noted.add(link) });
    expect(screen.queryByText("Save access in this browser")).toBeNull(); // Taken here already
    expect(given.begin).toHaveBeenCalledTimes(1);
  });

  it("the invitation entry (Figma KL): the field, Review device only once something is pasted, Enter details instead as a row; no scan, address or device name there; the first use keeps its Previous step", async () => {
    const onAddHost = jest.fn();
    await show({ step: "idle" }, actions(), { onAddHost });
    expect(screen.getByText("Open an invitation")).toBeTruthy();
    expect(screen.getByLabelText("Review device").props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByLabelText("This device name")).toBeNull();
    expect(screen.queryByLabelText(/Scan|Enter address/)).toBeNull();
    await act(() => fireEvent.changeText(screen.getByLabelText("Invitation link"), INVITATION));
    expect(screen.getByLabelText("Review device").props.accessibilityState.disabled).toBe(false);
    expect(StyleSheet.flatten(screen.getByLabelText("Review device").parent!.props.style)).toMatchObject({ width: "100%", maxWidth: 360 });
    await fireEvent.press(screen.getByLabelText("Previous step"));
    expect(onAddHost).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText("Enter details instead, Use an address and code."));
    expect(screen.getByText("Enter connection details")).toBeTruthy();
  });

  it("the address and code (Figma KM): Review device only, with the device name the request carries kept; no other button", async () => {
    const given = await show({ step: "idle" }, actions(), { manual: { address: "https://studio.local:8091" } });
    expect(screen.getByText("Enter connection details")).toBeTruthy();
    expect(screen.getByText("Enter the address and pairing code shown on the other device.")).toBeTruthy();
    expect(screen.queryByText("Advanced deployments")).toBeNull();
    await act(() => fireEvent.changeText(screen.getByLabelText("Pairing code"), "ABCD-EFGH"));
    await act(() => fireEvent.changeText(screen.getByLabelText("This device name"), "Kitchen iPad"));
    const footer = screen.getAllByRole("button").map((button) => button.props.accessibilityLabel).filter((label) => !["Close Onboarding", "Interaction", "Workbench", "Settings"].includes(label));
    expect(footer).toEqual(["Review device"]);
    await fireEvent.press(screen.getByLabelText("Review device"));
    expect(given.begin).toHaveBeenCalledWith(expect.objectContaining({ address: "https://studio.local:8091", code: "ABCD-EFGH", deviceName: "Kitchen iPad", expected: null, persistence: "remembered" }));
  });

  it("a device found nearby (Figma K3): its address filled in, what finding it means, scanning or an invitation instead, Nearby before it; a saved Host paired again keeps KM", async () => {
    const onScan = jest.fn();
    const onNearby = jest.fn();
    const given = await show({ step: "idle" }, actions(), { manual: { address: "https://192.168.1.24:8443", nearby: true }, scans: true, onScan, onNearby });
    expect(screen.getByText("Pair with this Host")).toBeTruthy();
    expect(screen.getByText("Enter the code from the other device. Check the address before requesting access.")).toBeTruthy();
    expect(screen.getByLabelText("Device address").props.value).toBe("https://192.168.1.24:8443");
    // Found, nothing checked: never "Not paired" (being found proves neither pairing nor identity).
    expect(screen.getByLabelText("192.168.1.24, Nearby · Not checked yet\nFinding this address grants no access.")).toBeTruthy();
    expect(screen.queryByText(/Not paired|Paired|Verified/)).toBeNull();

    // Scanning instead, and Nearby as the page before (in the first use, its step back; Settings'
    // path names it there): nothing begun for either.
    await fireEvent.press(screen.getByLabelText("Scan the code, Scan a QR code with this phone."));
    expect(onScan).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText("Previous step"));
    expect(onNearby).toHaveBeenCalledTimes(1);
    expect(given.begin).not.toHaveBeenCalled();

    // Review device checks that address with the code entered, as on KM.
    await act(() => fireEvent.changeText(screen.getByLabelText("Pairing code"), "K7MP-4QNT"));
    await fireEvent.press(screen.getByLabelText("Review device"));
    expect(given.begin).toHaveBeenCalledWith(expect.objectContaining({ address: "https://192.168.1.24:8443", code: "K7MP-4QNT", expected: null }));

    // An invitation instead: its page, the found address dropped.
    await fireEvent.press(screen.getByLabelText("Open the link, Paste the private invitation."));
    expect(screen.getByLabelText("Invitation link")).toBeTruthy();

    // Where this App cannot scan (a Mac), the row says so and opens the camera page, which says why.
    await show({ step: "idle" }, actions(), { manual: { address: "https://192.168.1.24:8443", nearby: true }, scans: false, onScan, onNearby });
    await fireEvent.press(screen.getByLabelText("Can’t scan a code?, Use a private link or enter an invitation code."));
    expect(onScan).toHaveBeenCalledTimes(2);

    // A saved Host paired again (its address, not found nearby): KM, no Nearby.
    await show({ step: "idle" }, actions(), { manual: { address: "https://192.168.1.24:8443" }, scans: true, onScan, onNearby });
    expect(screen.getByText("Enter connection details")).toBeTruthy();
    expect(screen.queryByLabelText("Previous step")).toBeNull();
    expect(screen.queryByText("Nearby · Not checked yet")).toBeNull();
  });

  it("review of 88eb5076, P2: a found device announcing a saved Host's ID (K3) says which it may be, as a hint, never paired or not, never checked; its details and ways in stay", async () => {
    const hostName = (entryId: string) => (entryId === "entry-1" ? "Home server" : null);
    const given = await show({ step: "idle" }, actions(), { manual: { address: "https://192.168.1.38:8443", nearby: true, saved: "entry-1" }, scans: true, onScan: jest.fn(), onNearby: jest.fn(), hostName });
    expect(screen.getByLabelText("192.168.1.38, Nearby · Not checked yet\nMay be “Home server”, saved on this device. Verify before connecting.\nFinding this address grants no access.")).toBeTruthy();
    expect(screen.queryByText(/Not paired|^Saved$|Connected|Verified/)).toBeNull();
    // Nothing is connected or checked by itself (no H2 here): the address, code and name to check it with.
    expect(screen.getByLabelText("Device address").props.value).toBe("https://192.168.1.38:8443");
    expect(screen.getByLabelText("Pairing code")).toBeTruthy();
    expect(screen.getByLabelText("This device name")).toBeTruthy();
    expect(screen.getByLabelText("Open the link, Paste the private invitation.")).toBeTruthy();
    expect(given.begin).not.toHaveBeenCalled();

    // The saved Host it named since forgotten here: no hint, the same neutral facts.
    await show({ step: "idle" }, actions(), { manual: { address: "https://192.168.1.38:8443", nearby: true, saved: "entry-gone" }, scans: true, onScan: jest.fn(), onNearby: jest.fn(), hostName });
    expect(screen.getByLabelText("192.168.1.38, Nearby · Not checked yet\nFinding this address grants no access.")).toBeTruthy();
    expect(screen.queryByText(/May be/)).toBeNull();
  });

  it("no CLI command on any pairing page: what to run on the computer is the downloads', never this App's", async () => {
    const steps: PairingStep[] = [
      { step: "idle" },
      { step: "checking", target: TARGET },
      { step: "invitation_expired", target: TARGET },
      { step: "unreachable", reason: "server", target: TARGET },
      { step: "unreachable", reason: "network", target: TARGET },
      { step: "confirm", target: { ...TARGET, expected: null }, host: { hostId: HOST, fingerprint: "79CC", version: "0.7.0" }, transport: { state: "pinned", key: PIN, listed: true }, scopes: ["manage"], compare: true },
      { step: "not_requested", reason: "no_code", target: TARGET, entryId: null },
      { step: "expired", entryId: "e" },
      { step: "invalidated", entryId: "e" },
      { step: "local_unavailable", reason: "closed", target: TARGET },
    ];
    for (const step of steps) {
      const shown = await render(<PairingScreen {...props(step, actions())} />);
      expect(screen.queryByText(/alphaavatar (host|setup|doctor)|curl /)).toBeNull();
      await shown.unmount();
    }
  });

  it("KE and P10: an invitation expired (a new one, scanned or opened) or a request no longer available (an address and code, or an invitation), never a request again by itself", async () => {
    const onScan = jest.fn();
    const given = await show({ step: "invitation_expired", target: TARGET }, actions(), { onScan });
    expect(screen.getByText("Invitation expired")).toBeTruthy();
    expect(screen.getByText("Ask for a new invitation. The old code and link no longer work.")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Scan a new code, Scan a QR code with this phone."));
    expect(given.cancel).toHaveBeenCalledTimes(1); // Nothing under way is kept for it
    expect(onScan).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText("Open a new link, Paste the new invitation."));
    expect(given.cancel).toHaveBeenCalledTimes(2); // The entry again, once the service shows nothing under way
    expect(given.begin).not.toHaveBeenCalled();

    const again = await show({ step: "expired", entryId: "e" });
    expect(screen.getByText("Request no longer available")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Enter address & code"));
    expect(again.cancel).toHaveBeenCalledTimes(1);
    expect(again.begin).not.toHaveBeenCalled();
  });

  it("O27, review of 88eb5076 P2: waiting paused on this device, whatever the Host did since: never \"not replied\", its Host and request kept, resumed as that same request; withdrawing names its Host", async () => {
    // Paused with the Host having approved (or declined) since: this device has not checked, so
    // the page says only what it knows (Figma KQ), never the last wait's facts as current.
    const given = await show({ step: "stopped", request: { ...REQUEST, comparisonCode: "714206", expiresAt: Date.parse("2026-12-01T00:10:00Z") } }, actions(), { hostName: () => "Studio" });
    expect(screen.getByText("Waiting paused")).toBeTruthy();
    expect(screen.getByText("This device stopped waiting for Studio. Your request is still saved here.")).toBeTruthy();
    // Pausing stops the checks to come; one already under way may still finish (review of c553bc68):
    // said so, never "nothing more is sent".
    expect(screen.getByLabelText("Studio, Paused on this device · Latest result not checked\nAutomatic checks are paused. A check already under way may still update the result and finish pairing.\nResume waiting checks this same request.")).toBeTruthy();
    expect(screen.queryByText(/hasn’t replied|Not yet paired|Request sent|Expires in|714 206|approved|declined/i)).toBeNull();
    await fireEvent.press(screen.getByLabelText("Details"));
    expect(screen.getByText(REQUEST.requestId)).toBeTruthy(); // The request it is, as a detail
    expect(buttonOrder(["Resume waiting", "Hide details", "Withdraw request…"])).toEqual(["Resume waiting", "Hide details", "Withdraw request…"]); // KQ: its main action first

    // Resumed: that same request checked, nothing asked again.
    await fireEvent.press(screen.getByLabelText("Resume waiting"));
    expect(given.resume).toHaveBeenCalledWith();
    expect(given.request).not.toHaveBeenCalled();
    expect(given.begin).not.toHaveBeenCalled();

    // Withdrawing asks first, naming the Host; its confirmation withdraws that very request.
    await fireEvent.press(screen.getByLabelText("Withdraw request…"));
    expect(screen.getByText("This request is for Studio. If already approved, withdrawing will revoke this device’s access.")).toBeTruthy();
    expect(given.withdraw).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText("Withdraw request"));
    expect(given.withdraw).toHaveBeenCalledTimes(1);
    expect(given.withdraw).toHaveBeenCalledWith("e", REQUEST.requestId);
  });

  it("show no Avatar state on the result while the connection read is another Host's", async () => {
    const other = connected(savedHost({ id: "another" }), { avatar: current(avatarView({ state: "running" }), 0) });
    await show({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "remembered" }, actions(), { connection: other });
    expect(screen.getByText("Not read yet")).toBeTruthy();
    expect(screen.queryByText("Running")).toBeNull();
  });

  it("an address this page may not connect to: said so, not a network failure; nothing was sent", async () => {
    await show({ step: "unreachable", reason: "blocked", target: { ...TARGET, address: "http://127.0.0.2:8091", routes: ["http://127.0.0.2:8091"] } });
    expect(screen.getByText("This page cannot connect to 127.0.0.2:8091")).toBeTruthy();
    expect(screen.getByText(/http:\/\/127\.0\.0\.1 or http:\/\/localhost only\. Nothing was sent\./)).toBeTruthy();
    expect(screen.queryByText(/Cannot reach/)).toBeNull();
  });

  it("O24: confirmed with the Host, only saving left: tries saving again, never asks for approval or withdraws", async () => {
    const given = await show({ step: "interrupted", entryId: "e", storage: "write_failed", outcome: "unchanged" }, actions(), { stageOf: () => "confirmed" });
    expect(screen.getByText("Access not saved")).toBeTruthy();
    expect(screen.getByText("Confirmed")).toBeTruthy();
    expect(screen.queryByText(/Confirmation result unknown/)).toBeNull();
    expect(screen.queryByLabelText("Withdraw request…")).toBeNull();
    expect(screen.queryByLabelText("Close")).toBeNull(); // Leaving is the path's, or Close Onboarding
    // Storage said nothing changed: what was saved before is retained.
    expect(screen.getByText("Saved access")).toBeTruthy();
    expect(screen.getByText("Retained")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Retry saving"));
    expect(given.resume).toHaveBeenCalledWith("e");
    expect(given.begin).not.toHaveBeenCalled();

    // What it left not known, or part of it saved: nothing is said to be retained.
    for (const outcome of ["unknown", "partial", null] as const) {
      await show({ step: "interrupted", entryId: "e", storage: "write_failed", outcome }, actions(), { stageOf: () => "confirmed" });
      expect(screen.queryByText("Retained")).toBeNull();
    }
  });

  it("in Chinese, every pairing page's words are Chinese, Host and AlphaAvatar kept", async () => {
    const zh = (step: PairingStep, more: Partial<PairingScreenProps> = {}) =>
      render(
        <TextProvider language="zh-Hans" system="zh-Hans">
          <PairingScreen {...props(step, actions(), more)} />
        </TextProvider>,
      );
    await zh({ step: "waiting", interrupted: false, compatibility: null, request: { ...REQUEST, comparisonCode: "714206" } }, { hostName: () => "Studio" });
    expect(screen.getByText("等待确认")).toBeTruthy();
    expect(screen.getByLabelText("比对码, 714 206")).toBeTruthy();
    // One word for the request on the page: 请求, as its buttons say (撤回请求…).
    expect(screen.getByText("请求已发送 · 等待批准")).toBeTruthy();
    expect(screen.getByText("离开此页不会撤回请求。")).toBeTruthy();
    expect(screen.getByLabelText("暂停等待")).toBeTruthy();
    expect(screen.getByLabelText("撤回请求…")).toBeTruthy();
    expect(screen.queryByText(/Waiting for approval|Pause waiting/)).toBeNull();
    await zh({ step: "stopped", request: REQUEST }, { hostName: () => "Studio" });
    expect(screen.getByText("已暂停等待")).toBeTruthy();
    expect(screen.getByLabelText("Studio, 已在此设备暂停 · 最新结果尚未核对\n已暂停自动检查；正在进行的检查仍可能更新结果并完成配对。\n继续等待会查询同一个请求。")).toBeTruthy();
    await zh({ step: "idle" });
    expect(screen.getByText("打开邀请")).toBeTruthy();
    expect(screen.getByLabelText("核对设备")).toBeTruthy();
    await zh({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "remembered" });
    expect(screen.getByText(/ 已配对$/)).toBeTruthy();
    expect(screen.getByLabelText("打开 Host")).toBeTruthy();
  });

  describe("on the Host's own computer", () => {
    const HERE: PairingTarget = { kind: "local", address: "http://127.0.0.1:8091", routes: ["http://127.0.0.1:8091"], code: "", generation: null, expected: null, deviceName: "AlphaAvatar in a browser", persistence: "session" };
    const LOCAL = { ...REQUEST, kind: "local" as const, comparisonCode: "714206" };

    it("asks to authorize this browser for the Host and its devices, nothing to compare by hand", async () => {
      const given = await show({ step: "confirm", target: HERE, host: { hostId: HOST, fingerprint: "79CC-80D5-EC05-CD23", version: "0.7.0" }, transport: { state: "plain_loopback", key: null, listed: null }, scopes: ["manage", "pair"], compare: false });
      // O12: one way on, Open approval; no Cancel of its own.
      expect(screen.getByText("Allow this browser on this computer")).toBeTruthy();
      expect(screen.getByText("Manage this Host and its devices")).toBeTruthy();
      expect(screen.queryByText(/compare its fingerprint/)).toBeNull();
      expect(screen.queryByLabelText("Cancel")).toBeNull();
      await fireEvent.press(screen.getByLabelText("Open approval"));
      expect(given.request).toHaveBeenCalled();
    });

    it("waits for the Host window with the request code the Host chose; checking reads the same request", async () => {
      const given = await show({ step: "waiting", interrupted: false, compatibility: null, request: LOCAL });
      expect(screen.getByText("Approve in AlphaAvatar")).toBeTruthy();
      expect(screen.getByLabelText("Comparison code, 714 206")).toBeTruthy();
      expect(screen.getByText("714 206")).toBeTruthy();
      expect(screen.queryByText("r")).toBeNull(); // The request ID only as a detail
      await fireEvent.press(screen.getByLabelText("Details"));
      expect(screen.getByText("r")).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Continue checking"));
      expect(given.resume).toHaveBeenCalledWith("e");
      expect(given.begin).not.toHaveBeenCalled();
    });

    it("O34: the Host window was closed: still waiting, nothing decided by it; keep checking the same request", async () => {
      const given = await show({ step: "waiting", interrupted: false, compatibility: null, request: LOCAL, hostWindow: "closed" });
      expect(screen.getByText("The approval window was closed")).toBeTruthy();
      expect(screen.getByText("Result not yet confirmed")).toBeTruthy();
      expect(screen.queryByLabelText("Reopen approval")).toBeNull(); // The App cannot open that window
      await fireEvent.press(screen.getByLabelText("Continue checking"));
      expect(given.resume).toHaveBeenCalledWith("e");
    });

    it("O38: cancelling withdraws it (or, approved first, removes this device's access); closing is a different action", async () => {
      const given = await show({ step: "waiting", interrupted: false, compatibility: null, request: LOCAL });
      await fireEvent.press(screen.getByLabelText("Cancel request"));
      expect(screen.getByText("Cancel connecting?")).toBeTruthy();
      expect(screen.getByText(/After approval, this device's access is removed/)).toBeTruthy();
      expect(screen.getByText("Closing is a different action")).toBeTruthy();
      expect(screen.queryByLabelText("Stop waiting")).toBeNull();
      expect(screen.getByLabelText("Keep connecting")).toBeTruthy();
      expect(given.withdraw).not.toHaveBeenCalled();
      // A page of its own: Keep connecting returns to the wait, nothing withdrawn.
      await fireEvent.press(screen.getByLabelText("Keep connecting"));
      expect(screen.queryByText("Cancel connecting?")).toBeNull();
      expect(screen.getByLabelText("Cancel request")).toBeTruthy();
      expect(given.withdraw).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByLabelText("Cancel request"));
      await fireEvent.press(screen.getByLabelText("Cancel connection"));
      expect(given.withdraw).toHaveBeenCalledTimes(1);
    });

    it("O33, O39: declined or canceled, no access granted; reviewing access makes no request until approval is opened again", async () => {
      const onClose = jest.fn();
      // The local entry's page: a browser.
      const given = await show({ step: "rejected", entryId: "e", of: { kind: "local", requestId: "Zm9yLXRoZS10ZXN0LTAwMQ", address: "http://127.0.0.1:8091", deviceName: "AlphaAvatar in a browser" } }, actions(), { onClose, client: BROWSER });
      expect(screen.getByText("Access request declined")).toBeTruthy();
      expect(screen.getByText("No access was granted")).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Review access"));
      // This Host's review again (O12): checked, nothing asked; the flow is not left.
      expect(given.begin).toHaveBeenCalledWith(HERE);
      expect(given.request).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    const ASKED = { kind: "local" as const, requestId: "Zm9yLXRoZS10ZXN0LTAwMQ", address: "http://127.0.0.1:8091", deviceName: "AlphaAvatar in a browser" };

    it("O39: withdrawn as the Host confirmed it; its request ID only in Details", async () => {
      await show({ step: "withdrawn", entryId: "e", of: ASKED });
      expect(screen.getByText("Request withdrawn")).toBeTruthy();
      expect(screen.getByText("Withdrawn before approval")).toBeTruthy();
      expect(screen.getByText("The Host confirmed that your waiting request was withdrawn.")).toBeTruthy();
      expect(screen.queryByText(/Zm9yLXRo/)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Details"));
      expect(screen.getByText(ASKED.requestId)).toBeTruthy();
    });

    it("O39: access removed after approval: other devices keep theirs; Review access reviews this Host again, asking nothing", async () => {
      const onClose = jest.fn();
      const given = await show({ step: "left", entryId: "e", ended: "revoked", approved: true, of: ASKED }, actions(), { onClose, client: BROWSER }); // The local entry's page: a browser
      expect(screen.getByText("This device's access removed")).toBeTruthy();
      expect(screen.getByText("Removed after approval")).toBeTruthy();
      expect(screen.getByText("Host response")).toBeTruthy(); // Review of 9ce9d6b1, P3: no fixed "Just checked"
      expect(screen.queryByText(/Just checked/)).toBeNull();
      expect(screen.getByText(/Other devices keep their access/)).toBeTruthy();
      expect(screen.queryByLabelText("Pair again")).toBeNull();
      expect(screen.queryByText(/Zm9yLXRo/)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Review access"));
      expect(given.begin).toHaveBeenCalledWith(HERE);
      expect(given.request).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    it.each([
      [{ ended: "not_accepted", approved: null }, "The Host no longer accepts this device's credential. What happened to the request before can't be confirmed."],
      [{ ended: "not_accepted", approved: true }, "It was approved earlier. The Host no longer accepts this device's credential; whether and when it was revoked can't be confirmed."],
    ] as const)("review of 0b011ffa, P3: left as the Host's answers show it (%o): never said approved then revoked without evidence; Review access asks nothing", async (evidence, lead) => {
      const given = await show({ step: "left", entryId: "e", ...evidence, of: ASKED }, actions(), { client: BROWSER });
      expect(screen.getByText("This device's access has ended")).toBeTruthy();
      expect(screen.getByText(lead)).toBeTruthy();
      expect(screen.getByText("Credential no longer accepted")).toBeTruthy();
      // Review of 9ce9d6b1, P3: its source only, no time it does not have.
      expect(screen.getByText("Host response")).toBeTruthy();
      expect(screen.queryByText(/Just checked/)).toBeNull();
      expect(screen.queryByText("Removed after approval")).toBeNull();
      expect(screen.queryByText(/approved access has been removed/)).toBeNull();
      expect(given.begin).not.toHaveBeenCalled(); // Nothing paired again by showing it
      expect(given.request).not.toHaveBeenCalled();
    });

    it("O40: a cancellation not confirmed goes on with the same withdrawal (written again, idempotent); no new request, no ID in its words", async () => {
      const given = await show({ step: "leaving", entryId: "e", interrupted: true, of: ASKED });
      expect(screen.getByText("Cancellation not confirmed")).toBeTruthy();
      expect(screen.getByText("Your progress is kept")).toBeTruthy();
      expect(screen.queryByText(/Zm9yLXRo|same withdrawal|by this request/)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Continue checking"));
      expect(given.withdraw).toHaveBeenCalledWith("e");
      expect(given.begin).not.toHaveBeenCalled();
    });

    it("says the Host takes no first device now (O13): connect with an invitation from a device managing it; nothing was sent", async () => {
      const given = await show({ step: "local_unavailable", reason: "closed", target: HERE });
      expect(screen.getByText("Connect with an invitation")).toBeTruthy();
      expect(screen.getByText(/Nothing was sent/)).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Open invitation"));
      expect(given.cancel).toHaveBeenCalledTimes(1);
      expect(given.begin).not.toHaveBeenCalled();
    });

    it("says another first-device request waits, and checks again by asking anew", async () => {
      const given = await show({ step: "local_unavailable", reason: "waiting", target: HERE });
      expect(screen.getByText("Another request waits on this computer")).toBeTruthy();
      await fireEvent.press(screen.getByLabelText("Check again"));
      expect(given.begin).toHaveBeenCalledWith(HERE);
    });

    it("says a request whose credential the Host refused ended, as the first authorization closed", async () => {
      await show({ step: "not_requested", reason: "closed", target: HERE, entryId: null });
      expect(screen.getAllByText("This Host already has an owner")).toHaveLength(1);
      expect(screen.getByText(/did not approve this browser/)).toBeTruthy();
    });

    it("says a request whose credential the Host refused ended, as another one waits", async () => {
      await show({ step: "not_requested", reason: "busy", target: HERE, entryId: null });
      expect(screen.getByText("Another request waits on this computer")).toBeTruthy();
    });
  });
});

describe("a Host not reached on this device's local network (Figma C18)", () => {
  const press = (label: string) => act(() => fireEvent.press(screen.getByLabelText(label)));

  /** Settings as the route gives it: opened, and come back from (`back`). */
  function settings() {
    const listeners = new Set<() => void>();
    return {
      open: jest.fn(async () => undefined),
      returned: (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener)),
      back: () => act(() => listeners.forEach((listener) => listener())),
      listening: () => listeners.size,
    };
  }

  it("the platform saying it may not reach it now: C18, never claiming the person decided; Allow in its alert goes on by itself; Settings, and trying again; coming back from Settings checks again, by itself, once", async () => {
    const given = actions();
    const system = settings();
    await show({ step: "unreachable", reason: "network", target: TARGET, localNetwork: "blocked" }, given, { client: MOBILE, settings: system });
    expect(screen.getByText("Allow local network access")).toBeTruthy();
    expect(screen.getByText("Not allowed now")).toBeTruthy();
    expect(screen.getByText(/If iPhone is asking, choose Allow: checking goes on by itself/)).toBeTruthy();
    expect(screen.getByText(/Settings → AlphaAvatar → Local Network/)).toBeTruthy();
    await press("Open Settings");
    expect(system.open).toHaveBeenCalledTimes(1);
    await system.back();
    expect(given.begin).toHaveBeenCalledTimes(1);
    expect(given.begin).toHaveBeenCalledWith(TARGET);
    await press("Continue checking");
    expect(given.begin).toHaveBeenCalledTimes(2);
    // Another invitation instead: a row of its own.
    await press("Open invitation, Use a different invitation");
    expect(given.cancel).toHaveBeenCalledTimes(1);
  });

  it("the platform unable to say: not reached, the setting one possible cause among others, never said not allowed", async () => {
    const system = settings();
    await show({ step: "unreachable", reason: "timeout", target: TARGET, localNetwork: "unknown" }, actions(), { client: MOBILE, settings: system });
    expect(screen.getByText("Local network access isn't confirmed")).toBeTruthy();
    expect(screen.getByText(/^Cannot reach/)).toBeTruthy();
    expect(screen.getByText(/iOS could not say which/)).toBeTruthy();
    expect(screen.getByText(/This does not mean access was denied/)).toBeTruthy();
    expect(screen.queryByText(/^Not allowed/)).toBeNull();
    expect(screen.getByLabelText("Open Settings")).toBeTruthy();
  });

  it("nothing said of the setting (a Host elsewhere, a browser): no Settings, nothing checked on coming back", async () => {
    const system = settings();
    await show({ step: "unreachable", reason: "network", target: TARGET }, actions(), { client: MOBILE, settings: system });
    expect(screen.queryByLabelText("Open Settings")).toBeNull();
    expect(system.listening()).toBe(0);
  });
});

describe("a Host offering its relay (KD-63)", () => {
  const RELAY = `https://relay.example.org/v1/hosts/${HOST}`;
  const OFFERING: PairingTarget = { ...TARGET, routes: [TARGET.address, RELAY] };

  it("is offered beside the failure, asked first (what the relay sees), and only then checked through it", async () => {
    const given = await show({ step: "unreachable", reason: "network", target: OFFERING, relay: "offered" });
    expect(screen.getByText("This Host offers a relay")).toBeTruthy();
    await act(() => fireEvent.press(screen.getByLabelText("Connect through the encrypted relay…")));
    expect(screen.getByText("Connect through the encrypted relay?")).toBeTruthy();
    expect(screen.getByText("Sees who connects, not what")).toBeTruthy();
    expect(given.connectThroughRelay).not.toHaveBeenCalled();
    expect(given.begin).not.toHaveBeenCalled();

    await act(() => fireEvent.press(screen.getByLabelText("Not now")));
    expect(given.connectThroughRelay).not.toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText("Connect through the encrypted relay…")));
    await act(() => fireEvent.press(screen.getByLabelText("Connect through the relay")));
    expect(given.connectThroughRelay).toHaveBeenCalledTimes(1);
  });

  it("is said unavailable where this platform has none, never offered", async () => {
    await show({ step: "unreachable", reason: "network", target: OFFERING, relay: "unsupported" }, actions(), { client: BROWSER });
    expect(screen.getByText("Not available here")).toBeTruthy();
    expect(screen.getByText("A browser cannot connect through a relay. Use AlphaAvatar on iPhone or Mac.")).toBeTruthy();
    expect(screen.queryByLabelText("Connect through the encrypted relay…")).toBeNull();
  });

  it("says nothing of it for a Host listing none", async () => {
    await show({ step: "unreachable", reason: "network", target: TARGET });
    expect(screen.queryByText("This Host offers a relay")).toBeNull();
    expect(screen.queryByLabelText("Connect through the encrypted relay…")).toBeNull();
  });
});

describe("an invitation through the relay only (KD-63 review)", () => {
  const RELAY = `https://relay.example.org/v1/hosts/${HOST}`;
  const ONLY: PairingTarget = { ...TARGET, address: RELAY, routes: [RELAY] };

  it("says the Host is reached through its relay, nothing sent, and offers it asked first; never says offline", async () => {
    const given = await show({ step: "unreachable", reason: "relay_only", target: ONLY, relay: "offered" });
    expect(screen.getAllByText(`relay.example.org/v1/hosts/${HOST} is reached through its relay`).length).toBeGreaterThan(0);
    expect(screen.getByText(/lists no direct address, only the Host's encrypted relay/)).toBeTruthy();
    expect(screen.queryByText(/no network connection/)).toBeNull();
    await act(() => fireEvent.press(screen.getByLabelText("Connect through the encrypted relay…")));
    expect(given.connectThroughRelay).not.toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByLabelText("Connect through the relay")));
    expect(given.connectThroughRelay).toHaveBeenCalledTimes(1);
  });

  it("says it unavailable where this platform has no relay, with no offer", async () => {
    await show({ step: "unreachable", reason: "relay_only", target: ONLY, relay: "unsupported" }, actions(), { client: BROWSER });
    expect(screen.getByText("Not available here")).toBeTruthy();
    expect(screen.queryByLabelText("Connect through the encrypted relay…")).toBeNull();
  });
});

describe("a request kept from going by the relay's withdrawal (KD-63 review)", () => {
  it("says it was not sent, never unknown, with the ways on: the Host's page to allow it again, or its direct addresses", async () => {
    const onOpenHost = jest.fn();
    const given = await show({ step: "not_requested", reason: "relay_off", target: TARGET, entryId: "e" }, actions(), { onOpenHost });
    expect(screen.getAllByText("Not sent: relay use was turned off on this device").length).toBeGreaterThan(0);
    expect(screen.getByText(/sending it later sends this same request/)).toBeTruthy();
    expect(screen.queryByText("Request result unknown")).toBeNull();
    await act(() => fireEvent.press(screen.getByLabelText("Open this Host")));
    expect(onOpenHost).toHaveBeenCalledWith("e");
    await act(() => fireEvent.press(screen.getByLabelText("Try direct addresses")));
    expect(given.resume).toHaveBeenCalledWith("e");
    expect(given.begin).not.toHaveBeenCalled();
  });
});

describe("leaving told as the Host's answers show it (review of 0b011ffa, P3)", () => {
  it.each([
    [{ ended: "revoked", approved: true }, "This device left the Host", "It was approved first; it has revoked itself on the Host."],
    [{ ended: "not_accepted", approved: true }, "This device's access has ended", "It was approved earlier. The Host no longer accepts this device's credential; whether and when it was revoked can't be confirmed."],
    [{ ended: "not_accepted", approved: null }, "This device's access has ended", "The Host no longer accepts this device's credential. What happened to the request before can't be confirmed."],
  ] as const)("%o: its title and lead, approval and revocation said only with evidence; the ways in offered, nothing asked by showing it", async (evidence, title, lead) => {
    const given = await show({ step: "left", entryId: "e", ...evidence });
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(lead)).toBeTruthy();
    if (evidence.ended === "not_accepted") expect(screen.queryByText(/revoked itself/)).toBeNull();
    expect(given.begin).not.toHaveBeenCalled();
    expect(given.request).not.toHaveBeenCalled();
  });
});
