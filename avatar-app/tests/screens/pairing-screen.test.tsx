/** The pairing screens: what each step says and offers, with stand-in actions. */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { PairingScreen, type PairingActions } from "../../src/screens/pairing/PairingScreen";
import type { PairingStep, PairingTarget } from "../../src/services/pairing/pairing";

const PIN = "aF5vNmwIl8YqJJy7_bu2oyOiQ2LUgXFNbpiAEksh27I";
const HOST = "0123456789abcdef0123456789abcdef";
const INVITATION =
  `alphaavatar://pair?v=1&url=${encodeURIComponent("https://192.168.1.20:8091")}&code=ABCD-EFGH` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&host=${HOST}&fp=FP&spki=${PIN}`;
const TARGET: PairingTarget = {
  address: "https://192.168.1.20:8091",
  code: "ABCD-EFGH",
  expected: { hostId: HOST, fingerprint: "FP", spki: PIN, expiresAt: Date.parse("2026-12-01T00:10:00Z") },
  deviceName: "Phone",
  persistence: "session",
};

function actions(): PairingActions & Record<string, jest.Mock> {
  return {
    begin: jest.fn(async () => undefined),
    trustKey: jest.fn(async () => undefined),
    request: jest.fn(async () => undefined),
    stopWaiting: jest.fn(),
    resume: jest.fn(async () => undefined),
    retrySave: jest.fn(async () => undefined),
    cancel: jest.fn(async () => undefined),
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
  it("check an invitation the App was opened with at once: its key and Host expected", async () => {
    const given = await show({ step: "idle" }, actions(), { invitation: INVITATION });
    expect(given.begin).toHaveBeenCalledWith({
      address: "https://192.168.1.20:8091",
      code: "ABCD-EFGH",
      expected: { expiresAt: Date.parse("2026-12-01T00:10:00Z"), hostId: HOST, fingerprint: "FP", spki: PIN },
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
      request: { entryId: "e", requestId: "r", fingerprint: null, expiresAt: null, scopes: ["manage"], deviceName: "Phone", resumable: true },
    };
    await shown.rerender(screenWith(waiting, NEXT));
    expect(given.begin).toHaveBeenCalledTimes(2);
    expect(given.begin).toHaveBeenLastCalledWith(expect.objectContaining({ code: "WXYZ-2345" }));

    // The same link again is not passed on twice.
    await shown.rerender(screenWith({ step: "idle" }, NEXT));
    expect(given.begin).toHaveBeenCalledTimes(2);
  });

  it("say when a new invitation waits for the pairing under way", async () => {
    await show({ step: "stopped", request: { entryId: "e", requestId: "r", fingerprint: null, expiresAt: null, scopes: ["manage"], deviceName: "", resumable: true } }, actions(), { queued: true });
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

  it("confirm the target with what was checked, never calling the Host ID a proof", async () => {
    const given = await show({
      step: "confirm",
      target: TARGET,
      host: { hostId: HOST, fingerprint: "FP", version: "0.7.0" },
      transport: { state: "pinned", key: PIN, hostCertificate: true },
      scopes: ["manage"],
    });

    expect(screen.getByText("Connect to 192.168.1.20:8091?")).toBeTruthy();
    expect(screen.getByText(/matches the invitation \(the Host's own certificate\)/)).toBeTruthy();
    expect(screen.getByText(/not an independent cryptographic proof/)).toBeTruthy();
    expect(screen.getByText("Manage this Host")).toBeTruthy();
    expect(screen.queryByText(/verified/i)).toBeNull();
    await fireEvent.press(screen.getByText("Request access"));
    expect(given.request).toHaveBeenCalled();
  });

  it("offer no way past a key that differs from the invitation's", async () => {
    await show({ step: "untrusted", shown: "x".repeat(43), expected: PIN, target: TARGET });
    expect(screen.getByText("Not the certificate the invitation names")).toBeTruthy();
    expect(screen.queryByText(/trust this key/)).toBeNull();
  });

  it("let the user trust a key they compared, for an address entered by hand", async () => {
    const given = await show({ step: "untrusted", shown: PIN, expected: null, target: { ...TARGET, expected: null } });
    await fireEvent.press(screen.getByText("The keys match: trust this key"));
    expect(given.trustKey).toHaveBeenCalledWith(PIN);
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
        resumable: true,
      },
    });
    expect(screen.getByText("B742-9A18-0000-0000")).toBeTruthy();
    expect(screen.getByText("Expires in 03:48")).toBeTruthy();

    await fireEvent.press(screen.getByText("Stop waiting"));
    expect(screen.getByText(/does not cancel the pending request/)).toBeTruthy();
    await fireEvent.press(screen.getByText("Stop waiting"));
    expect(given.stopWaiting).toHaveBeenCalled();
  });

  it("offer another try at saving a token held in memory, and say what is saved", async () => {
    const given = await show({ step: "save_failed", entryId: "e", storage: "write_failed", outcome: "unchanged" });
    await fireEvent.press(screen.getByText("Retry saving"));
    expect(given.retrySave).toHaveBeenCalled();
  });

  it("show the access granted and the Avatar as read, once saved", async () => {
    await show({ step: "saved", entryId: "e", scopes: ["manage"], persistence: "remembered" });
    expect(screen.getByText("Manage this Host")).toBeTruthy();
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
  });
});
