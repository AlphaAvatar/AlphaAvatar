/** Scanning the computer's code (Figma Add Host C16, C16a–c, C17, O20): each state of the camera's access,
 * and what a code read is, with a stand-in camera view that the test reads codes through. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { ScanScreen, type ScanAccess, type ScanPreviewProps } from "../../src/screens/settings/hosts/add/pairing/scan/ScanScreen";
import { colors } from "../../src/theme";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/scan", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + "A".repeat(86);
const INVITATION =
  `alphaavatar://pair?v=2&ik=${KEY}&code=ABCD-EFGH&g=0123456789abcdef` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent("https://192.168.1.20:8091")}&r=${encodeURIComponent("https://studio.local:8091")}`;

/** The camera's view: its last props, every callback it was ever given (kept, never dropped: a
 * real camera may still call one it had), and a code read through the last. */
function camera() {
  const seen: { active: boolean | null; onCode: ((text: string) => void) | null; given: ((text: string) => void)[]; shown: number } = { active: null, onCode: null, given: [], shown: 0 };
  const Preview = ({ active, onCode }: ScanPreviewProps) => {
    seen.active = active;
    seen.onCode = onCode;
    seen.given.push(onCode);
    seen.shown += 1;
    return null;
  };
  const read = (text: string) => act(() => seen.onCode?.(text));
  return { seen, Preview, read };
}

function handlers() {
  return { onAsk: jest.fn(), onSettings: jest.fn(), onInvitation: jest.fn((_text: string) => true), onOpenInvitation: jest.fn(), onManual: jest.fn(), onCancel: jest.fn(), onClose: jest.fn() };
}

async function show(access: ScanAccess, given = handlers(), view = camera(), active = true) {
  const page = await render(<ScanScreen access={access} Preview={view.Preview} active={active} {...given} />);
  return { page, given, view };
}

const press = (label: string) => act(() => fireEvent.press(screen.getByLabelText(label)));

describe("scanning the computer's code", () => {
  it("C16: the camera runs while the page is in use; an invitation read is handed on once, as read, however often the camera reads it", async () => {
    const { given, view } = await show("granted");
    expect(screen.getByText("Scan an invitation")).toBeTruthy(); // Figma KS
    expect(screen.getByText("Point the camera at the code shown in Access on the other device.")).toBeTruthy();
    expect(screen.getByText("Only scan a code from a computer you trust.")).toBeTruthy();
    expect(view.seen.active).toBe(true);
    await view.read(INVITATION);
    await view.read(INVITATION);
    await view.read(`${INVITATION}&x=1`); // Another code read after: nothing more is
    expect(given.onInvitation).toHaveBeenCalledTimes(1);
    expect(given.onInvitation).toHaveBeenCalledWith(INVITATION);
  });

  it("review of f34a8c1b: an invitation refused (the page no longer taking it): scanning goes on; read again, it is handed on, then once only", async () => {
    const given = handlers();
    given.onInvitation.mockReturnValueOnce(false);
    const { view } = await show("granted", given);
    await view.read(INVITATION);
    expect(given.onInvitation).toHaveBeenCalledTimes(1);
    await view.read(INVITATION);
    await view.read(INVITATION);
    expect(given.onInvitation).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["https://example.com/menu", /isn't an AlphaAvatar invitation/],
    [INVITATION.replace("v=2", "v=9"), /version this App can't read/],
    [INVITATION.replace("g=0123456789abcdef", "g=nothex"), /can't be read/],
  ])("a code that is no invitation to hand on (%s): said so, scanning goes on, nothing handed on", async (text, said) => {
    const { given, view } = await show("granted");
    await view.read(text);
    expect(screen.getByText(said)).toBeTruthy();
    expect(given.onInvitation).not.toHaveBeenCalled();
    expect(view.seen.active).toBe(true);
    await view.read(INVITATION); // Then the right one
    expect(given.onInvitation).toHaveBeenCalledWith(INVITATION);
  });

  it("not in use (another page shown, the App not active): the camera off, and what it reads anyway is not taken", async () => {
    const { given, view } = await show("granted", handlers(), camera(), false);
    expect(view.seen.active).toBe(false);
    await view.read(INVITATION);
    expect(given.onInvitation).not.toHaveBeenCalled();
  });

  it("review of 151bfd27: a callback taken while scanning, the page then not in use: never taken; scanning again, still not (it was the last session's); the new session's is", async () => {
    const given = handlers();
    const view = camera();
    const { page } = await show("granted", given, view);
    const old = view.seen.onCode!;
    await page.rerender(<ScanScreen access="granted" Preview={view.Preview} active={false} {...given} />);
    await act(() => old(INVITATION));
    expect(given.onInvitation).not.toHaveBeenCalled();

    await page.rerender(<ScanScreen access="granted" Preview={view.Preview} active {...given} />);
    expect(view.seen.active).toBe(true);
    await act(() => old(INVITATION)); // The last session's, late
    expect(given.onInvitation).not.toHaveBeenCalled();
    await view.read(INVITATION); // This session's
    expect(given.onInvitation).toHaveBeenCalledTimes(1);
  });

  it("review of 151bfd27: access lost, or the page gone: a callback taken before is never taken", async () => {
    const given = handlers();
    const view = camera();
    const { page } = await show("granted", given, view);
    const old = view.seen.onCode!;
    await page.rerender(<ScanScreen access="denied" Preview={view.Preview} active {...given} />);
    await act(() => old(INVITATION));
    await page.unmount();
    await act(() => old(INVITATION));
    expect(given.onInvitation).not.toHaveBeenCalled();
  });

  it.each(["Cancel scan", "Open a link instead, Use this if the camera is unavailable."])("left (%s): a code the camera reads late is never handed on", async (label) => {
    const { given, view } = await show("granted");
    const late = view.seen.onCode!;
    await press(label);
    await act(() => late(INVITATION));
    expect(given.onInvitation).not.toHaveBeenCalled();
  });

  it("KS: in the first use, Cancel scan is the neutral way back to Add a Host (in Settings, the path above is); the other way in, a link instead, a row", async () => {
    const { given } = await show("granted");
    expect(screen.getByLabelText("Open a link instead, Use this if the camera is unavailable.")).toBeTruthy();
    expect(screen.queryByText("Other connection methods")).toBeNull();
    expect(StyleSheet.flatten(screen.getByLabelText("Cancel scan").props.style).backgroundColor).not.toBe(colors.primary); // Neutral
    await press("Cancel scan");
    expect(given.onCancel).toHaveBeenCalledTimes(1);
    expect(given.onOpenInvitation).not.toHaveBeenCalled();
  });

  it("not asked yet (O20): Scan an invitation, Enable camera asks the system; the invitation opened or pasted instead", async () => {
    const { given } = await show("undetermined");
    expect(screen.getByText("Scan an invitation")).toBeTruthy();
    expect(screen.getByText("Camera access required")).toBeTruthy();
    await press("Enable camera");
    expect(given.onAsk).toHaveBeenCalledTimes(1);
    await press("Open or paste invitation");
    expect(given.onOpenInvitation).toHaveBeenCalledTimes(1);
  });

  it("C17: refused: Settings, the invitation opened instead, or the address and code; no camera shown", async () => {
    const { given, view } = await show("denied");
    expect(screen.getByText("Allow camera access to scan")).toBeTruthy();
    expect(screen.getByText("Not allowed")).toBeTruthy();
    expect(view.seen.shown).toBe(0);
    expect(screen.getByText(/scanning goes on by itself/)).toBeTruthy();
    await press("Open Settings");
    expect(given.onSettings).toHaveBeenCalledTimes(1);
    await press("Open an invitation");
    expect(given.onOpenInvitation).toHaveBeenCalledTimes(1);
    await press("Enter details, Use another connection method");
    expect(given.onManual).toHaveBeenCalledTimes(1);
  });

  it("KN, no camera here (a simulator, a browser): the invitation and the details as rows; Check again only where there is a camera to look for", async () => {
    const { given, view } = await show("unavailable");
    expect(screen.getByText("Can’t use the camera")).toBeTruthy();
    expect(screen.getByText("On the other device, choose Copy invitation and send the link privately.")).toBeTruthy();
    expect(view.seen.shown).toBe(0);
    await press("Open an invitation, Paste the link here.");
    expect(given.onOpenInvitation).toHaveBeenCalledTimes(1);
    await press("Enter details, Use an address and code.");
    expect(given.onManual).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Open Settings")).toBeNull();
    expect(screen.queryByLabelText("Check again")).toBeNull();

    const check = jest.fn();
    await render(<ScanScreen access="unavailable" Preview={null} active onCheck={check} {...handlers()} />);
    await press("Check again");
    expect(check).toHaveBeenCalledTimes(1);
  });
});
