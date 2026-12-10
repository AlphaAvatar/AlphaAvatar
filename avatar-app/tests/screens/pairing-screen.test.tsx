/** The pairing screens: what each step says and offers, with stand-in actions. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import { PairingScreen, type PairingActions, type PairingScreenProps } from "../../src/screens/settings/hosts/add/pairing/PairingScreen";
import type { CredentialStage } from "../../src/services/hosts/host-registry";
import type { PairingStep, PairingTarget } from "../../src/services/pairing/pairing";
import { avatarView, connected, savedHost, BROWSER, DESKTOP, MOBILE } from "../support/screens";
import { current } from "../../src/services/connection/connection-view";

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
    onClose: () => undefined,
    onOpenHost: () => undefined,
    onDone: () => undefined,
    ...more,
  };
}

async function show(step: PairingStep, given = actions(), more: Partial<PairingScreenProps> = {}) {
  await render(<PairingScreen {...props(step, given, more)} />);
  return given;
}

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

  it("say so for a link that is no invitation, and send nothing", async () => {
    const given = await show({ step: "idle" }, actions(), { invitation: "alphaavatar://pair?v=1&url=nope" });
    expect(screen.getByText("This is not a connection invitation")).toBeTruthy();
    expect(screen.getByText("Nothing was sent")).toBeTruthy();
    expect(given.begin).not.toHaveBeenCalled();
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

    expect(screen.getByText("Connect to 192.168.1.20:8091?")).toBeTruthy();
    expect(screen.getByText(/A certificate key the Host's identity signs for, held to for everything sent/)).toBeTruthy();
    expect(screen.getByText("Fingerprint 79CC-80D5-EC05-CD23 · version 0.7.0")).toBeTruthy();
    expect(screen.getByText(/Signed by the identity key the invitation names/)).toBeTruthy();
    expect(screen.getByText("Manage this Host")).toBeTruthy();
    await fireEvent.press(screen.getByText("Request access"));
    expect(given.request).toHaveBeenCalled();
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
    expect(screen.getByText(/Compare the fingerprint with the computer's screen/)).toBeTruthy();
  });

  it("offer no way past a certificate the Host's identity does not sign for, or an identity not shown", async () => {
    await show({ step: "untrusted", shown: "x".repeat(43), target: TARGET });
    expect(screen.getByText("Not a certificate the Host signs for")).toBeTruthy();
    expect(screen.queryByText(/trust this key/i)).toBeNull();

    await show({ step: "unverified", problem: "expired", target: TARGET, entryId: null });
    expect(screen.getByText(/its document has expired \(or this device's clock is wrong\)/)).toBeTruthy();
    expect(screen.queryByText("Request access")).toBeNull();
  });

  it("call a server error what it is: reachable, answering with an error, never \"Cannot reach\"", async () => {
    const given = await show({ step: "unreachable", reason: "server", target: TARGET });
    expect(screen.getByText("192.168.1.20:8091 answered with an error")).toBeTruthy();
    expect(screen.queryByText(/Cannot reach/)).toBeNull();
    expect(screen.queryByText(/not reachable/)).toBeNull();
    await fireEvent.press(screen.getByText("Try again"));
    expect(given.begin).toHaveBeenCalledWith(TARGET);
  });

  it("tell an unreachable address in a browser by every cause the browser hides", async () => {
    await show({ step: "unreachable", reason: "network", target: TARGET }, actions(), { client: BROWSER });
    expect(screen.getByText(/certificate it does not trust/)).toBeTruthy();
    expect(screen.getByText(/not a network path/)).toBeTruthy();
  });

  it("wait with the request code the Host chose and the time left; stopping asks first, and stops here only", async () => {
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
    });
    expect(screen.getByText("714 206")).toBeTruthy();
    expect(screen.getByText("Expires in 03:48")).toBeTruthy();

    // Stopping asks first: stop here only (the request kept on the computer), or withdraw it there.
    await fireEvent.press(screen.getByText("Stop waiting"));
    let dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText(/stays pending on the computer, to resume later. Withdrawing asks the Host to end it/)).toBeTruthy();
    await fireEvent.press(dialog.getByText("Stop waiting"));
    expect(given.stopWaiting).toHaveBeenCalled();
    expect(given.withdraw).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText("Stop waiting"));
    dialog = within(screen.getByTestId("dialog"));
    await fireEvent.press(dialog.getByText("Withdraw request"));
    expect(given.withdraw).toHaveBeenCalled();
  });

  it("close the question about leaving as keeping waiting, by its cancel or Escape (the system's request to close)", async () => {
    const given = await show({ step: "waiting", interrupted: false, compatibility: null, request: REQUEST });
    await fireEvent.press(screen.getByText("Stop waiting"));
    // The cancel comes first, so focus starts on the choice that changes nothing.
    const buttons = within(screen.getByTestId("dialog")).getAllByRole("button").map((button) => button.props.accessibilityLabel);
    expect(buttons).toEqual(["Keep waiting", "Withdraw request", "Stop waiting"]);
    // Escape on the Web, the back gesture elsewhere: the modal's request to close, from inside it.
    await fireEvent(screen.getByTestId("dialog"), "requestClose");
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(given.stopWaiting).not.toHaveBeenCalled();
    expect(given.withdraw).not.toHaveBeenCalled();
  });

  it("say a request whose answer never came is of unknown result, and resume that same request or withdraw it", async () => {
    const given = await show({ step: "not_requested", reason: "unknown", target: TARGET, entryId: "e" });
    expect(screen.getByText("Request result unknown")).toBeTruthy();
    expect(screen.getByText(/resuming sends the same request again, never a second one/)).toBeTruthy();
    expect(screen.queryByText(/failed|cancelled|not sent/i)).toBeNull();
    await fireEvent.press(screen.getByText("Resume this request"));
    expect(given.resume).toHaveBeenCalledWith("e");
    await fireEvent.press(screen.getByText("Withdraw request"));
    expect(given.withdraw).toHaveBeenCalledWith("e");
  });

  it("say pairing could not be prepared when nothing was sent", async () => {
    await show({ step: "not_requested", reason: "storage", target: TARGET, entryId: null });
    expect(screen.getByText("Couldn't prepare pairing")).toBeTruthy();
    expect(screen.getByText(/Nothing was sent/)).toBeTruthy();
  });

  it("show the saved request being sent, and a confirmation under way, as their own steps", async () => {
    await show({ step: "requesting", target: TARGET });
    expect(screen.getByText("Sending saved request")).toBeTruthy();
    await show({ step: "confirming", entryId: "e" });
    expect(screen.getByText("Finishing your connection")).toBeTruthy();
    expect(screen.getByText("Finishing automatically")).toBeTruthy(); // No tap of its own (O15, O22)
  });

  it("say a withdrawal without an answer is of unknown result, keeping what it needs, and offer to withdraw again", async () => {
    const given = await show({ step: "leaving", entryId: "e", interrupted: true });
    expect(screen.getByText("Withdrawal result unknown")).toBeTruthy();
    expect(screen.queryByText(/Request withdrawn/)).toBeNull();
    await fireEvent.press(screen.getByText("Withdraw again"));
    expect(given.withdraw).toHaveBeenCalledWith("e");
  });

  it.each([
    ["approved", "Confirmation result unknown"],
    ["sent", "Request result unknown"],
    ["leaving", "Withdrawal result unknown"],
  ] as const)("say an interruption at the %s stage is of unknown result, and resume it", async (stage: CredentialStage, title: string) => {
    const given = await show({ step: "interrupted", entryId: "e", storage: null, outcome: null }, actions(), { stageOf: () => stage });
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(/Not a failure: the result is unknown/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Resume"));
    expect(given.resume).toHaveBeenCalledWith("e");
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
    await fireEvent.press(screen.getByText("Open Host overview"));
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

  it("in a browser, offer remembering it, the tab's session otherwise", async () => {
    await show({ step: "idle" }, actions(), { client: BROWSER, deviceName: BROWSER.deviceName });
    expect(screen.getByText("Remember this browser")).toBeTruthy();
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
    expect(screen.getByText("Couldn't finish saving")).toBeTruthy();
    expect(screen.getByText("Confirmed")).toBeTruthy();
    expect(screen.queryByText(/Confirmation result unknown/)).toBeNull();
    expect(screen.queryByLabelText("Withdraw request")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Try saving again"));
    expect(given.resume).toHaveBeenCalledWith("e");
    expect(given.begin).not.toHaveBeenCalled();
  });

  describe("on the Host's own computer", () => {
    const HERE: PairingTarget = { kind: "local", address: "http://127.0.0.1:8091", routes: ["http://127.0.0.1:8091"], code: "", generation: null, expected: null, deviceName: "AlphaAvatar in a browser", persistence: "session" };
    const LOCAL = { ...REQUEST, kind: "local" as const, comparisonCode: "714206" };

    it("asks to authorize this browser for the Host and its devices, nothing to compare by hand", async () => {
      const given = await show({ step: "confirm", target: HERE, host: { hostId: HOST, fingerprint: "79CC-80D5-EC05-CD23", version: "0.7.0" }, transport: { state: "plain_loopback", key: null, listed: null }, scopes: ["manage", "pair"], compare: false });
      expect(screen.getByText("Authorize this browser on this computer")).toBeTruthy();
      expect(screen.getByText("Manage this Host and its devices")).toBeTruthy();
      expect(screen.queryByText(/Compare the fingerprint/)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Open approval"));
      expect(given.request).toHaveBeenCalled();
    });

    it("waits for the Host window with the request code the Host chose; checking reads the same request", async () => {
      const given = await show({ step: "waiting", interrupted: false, compatibility: null, request: LOCAL });
      expect(screen.getByText("Approve in the Host window")).toBeTruthy();
      expect(screen.getByText("Comparison code")).toBeTruthy();
      expect(screen.getByText("714 206")).toBeTruthy();
      expect(screen.queryByText(/Saved request/)).toBeTruthy(); // The request ID only as a detail
      await fireEvent.press(screen.getByLabelText("Continue checking"));
      expect(given.resume).toHaveBeenCalledWith("e");
      expect(given.begin).not.toHaveBeenCalled();
    });

    it("O34: the Host window was closed: still waiting, nothing decided by it; keep checking the same request", async () => {
      const given = await show({ step: "waiting", interrupted: false, compatibility: null, request: LOCAL, hostWindow: "closed" });
      expect(screen.getByText("The Host window was closed")).toBeTruthy();
      expect(screen.getByText("Your local request is still waiting for a decision.")).toBeTruthy();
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
      await fireEvent.press(screen.getByLabelText("Cancel connection"));
      expect(given.withdraw).toHaveBeenCalledTimes(1);
    });

    it("O33, O39: declined or canceled, no access granted; reviewing access makes no request until approval is opened again", async () => {
      const onClose = jest.fn();
      // The local entry's page: a browser.
      const given = await show({ step: "rejected", entryId: "e", of: { kind: "local", requestId: "Zm9yLXRoZS10ZXN0LTAwMQ", address: "http://127.0.0.1:8091", deviceName: "AlphaAvatar in a browser" } }, actions(), { onClose, client: BROWSER });
      expect(screen.getByText("Local authorization was declined")).toBeTruthy();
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
      const given = await show({ step: "left", entryId: "e", of: ASKED }, actions(), { onClose, client: BROWSER }); // The local entry's page: a browser
      expect(screen.getByText("This device's access removed")).toBeTruthy();
      expect(screen.getByText("Removed after approval")).toBeTruthy();
      expect(screen.getByText(/Other devices keep their access/)).toBeTruthy();
      expect(screen.queryByLabelText("Pair again")).toBeNull();
      expect(screen.queryByText(/Zm9yLXRo/)).toBeNull();
      await fireEvent.press(screen.getByLabelText("Review access"));
      expect(given.begin).toHaveBeenCalledWith(HERE);
      expect(given.request).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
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

    it("says the Host takes no first device now, a device managing it, and that nothing was sent", async () => {
      await show({ step: "local_unavailable", reason: "closed", target: HERE });
      expect(screen.getByText("This Host already has an owner")).toBeTruthy();
      expect(screen.getByText(/Nothing was sent/)).toBeTruthy();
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
    await press("Try again");
    expect(given.begin).toHaveBeenCalledTimes(2);
  });

  it("the platform unable to say: not reached, the setting one possible cause among others, never said not allowed", async () => {
    const system = settings();
    await show({ step: "unreachable", reason: "timeout", target: TARGET, localNetwork: "unknown" }, actions(), { client: MOBILE, settings: system });
    expect(screen.getByText(/^Cannot reach/)).toBeTruthy();
    expect(screen.getByText(/iOS could not say which/)).toBeTruthy();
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
