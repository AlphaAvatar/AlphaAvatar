/** The pairing screens: what each step says and offers, with stand-in actions. */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PairingScreen, type PairingActions } from "../../src/screens/pairing/PairingScreen";
import type { PairingStep, PairingTarget } from "../../src/services/pairing/pairing";

const PIN = "aF5vNmwIl8YqJJy7_bu2oyOiQ2LUgXFNbpiAEksh27I";
const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + "A".repeat(86);
const HOST = "abcdefghijklmnopqrstuvwxyz234567";
const INVITATION =
  `alphaavatar://pair?v=2&ik=${KEY}&code=ABCD-EFGH` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent("https://192.168.1.20:8091")}&spki=${PIN}`;
const TARGET: PairingTarget = {
  address: "https://192.168.1.20:8091",
  routes: ["https://192.168.1.20:8091"],
  code: "ABCD-EFGH",
  expected: { identityKey: KEY, spki: PIN, expiresAt: Date.parse("2026-12-01T00:10:00Z") },
  deviceName: "Phone",
  persistence: "session",
};
const REQUEST = { entryId: "e", requestId: "r", fingerprint: null, expiresAt: null, scopes: ["manage" as const], deviceName: "Phone" };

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

async function show(step: PairingStep, given = actions(), more: { invitation?: string; web?: boolean; queued?: boolean } = {}) {
  await render(
    <PairingScreen
      step={step}
      queued={more.queued ?? false}
      actions={given}
      invitation={more.invitation}
      web={more.web ?? false}
      deviceName="Phone"
      now={() => Date.parse("2026-12-01T00:06:12Z")}
      avatar="running"
      onDone={() => undefined}
    />,
  );
  return given;
}

describe("the pairing screens", () => {
  it("check an invitation the App was opened with at once: the identity key and certificate key it names", async () => {
    const given = await show({ step: "idle" }, actions(), { invitation: INVITATION });
    expect(given.begin).toHaveBeenCalledWith({
      address: "https://192.168.1.20:8091",
      routes: ["https://192.168.1.20:8091"],
      code: "ABCD-EFGH",
      expected: { expiresAt: Date.parse("2026-12-01T00:10:00Z"), identityKey: KEY, spki: PIN },
      deviceName: "Phone",
      persistence: "session",
    });
  });

  it("pass each new invitation the same screen is given to the service once, whatever the step", async () => {
    const given = actions();
    const NEXT = INVITATION.replace("ABCD-EFGH", "WXYZ-2345");
    const screenWith = (step: PairingStep, invitation: string) => (
      <PairingScreen step={step} queued={false} actions={given} invitation={invitation} web={false} deviceName="Phone" now={() => 0} avatar={null} onDone={() => undefined} />
    );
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
    await show({ step: "unreachable", reason: "network", target: TARGET }, actions(), { web: true });
    expect(screen.getByText(/certificate it does not trust/)).toBeTruthy();
    expect(screen.getByText(/not a network path/)).toBeTruthy();
  });

  it("wait with this device's fingerprint and the time left; stopping asks first, and stops here only", async () => {
    const given = await show({
      step: "waiting",
      interrupted: false,
      compatibility: null,
      request: {
        entryId: "e",
        requestId: "r",
        fingerprint: "B742-9A18-0000-0000",
        expiresAt: Date.parse("2026-12-01T00:10:00Z"),
        scopes: ["manage"],
        deviceName: "Phone",
      },
    });
    expect(screen.getByText("B742-9A18-0000-0000")).toBeTruthy();
    expect(screen.getByText("Expires in 03:48")).toBeTruthy();

    await fireEvent.press(screen.getByText("Stop waiting"));
    expect(screen.getByText(/the request stays pending on the computer. Withdrawing cancels it there/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Only stop waiting"));
    expect(given.stopWaiting).toHaveBeenCalled();

    await fireEvent.press(screen.getByText("Stop waiting"));
    await fireEvent.press(screen.getByText("Withdraw the request"));
    expect(given.withdraw).toHaveBeenCalled();
  });

  it("offer to send a request whose answer never came again, or to withdraw it", async () => {
    const given = await show({ step: "not_requested", reason: "unknown", target: TARGET, entryId: "e" });
    expect(screen.getByText(/sending it again finds the same request, never a second one/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Send it again"));
    expect(given.resume).toHaveBeenCalledWith("e");
    await fireEvent.press(screen.getByText("Withdraw it"));
    expect(given.withdraw).toHaveBeenCalledWith("e");
  });

  it("say when withdrawing did not finish, keeping what it needs, and offer to go on", async () => {
    const given = await show({ step: "leaving", entryId: "e", interrupted: true });
    expect(screen.getByText("Withdrawing did not finish")).toBeTruthy();
    await fireEvent.press(screen.getByText("Try again"));
    expect(given.withdraw).toHaveBeenCalledWith("e");
  });

  it("say this Host is already paired here, and offer to go on with it", async () => {
    const given = await show({ step: "already_paired", entryId: "e", target: TARGET });
    await fireEvent.press(screen.getByText("Go on with it"));
    expect(given.resume).toHaveBeenCalledWith("e");
  });

  it("show the access granted and the Avatar as read, once saved", async () => {
    await show({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "remembered" });
    expect(screen.getByText("Manage this Host")).toBeTruthy();
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
  });
});
