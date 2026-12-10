/** Scanning the computer's code (Figma Add Host C16, C17, O20): each state of the camera's access,
 * and what a code read is, with a stand-in camera view that the test reads codes through. */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { ScanScreen, type ScanAccess, type ScanPreviewProps } from "../../src/screens/settings/hosts/add/pairing/scan/ScanScreen";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/scan", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + "A".repeat(86);
const INVITATION =
  `alphaavatar://pair?v=2&ik=${KEY}&code=ABCD-EFGH&g=0123456789abcdef` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent("https://192.168.1.20:8091")}&r=${encodeURIComponent("https://studio.local:8091")}`;

/** The camera's view: its last props, and a code read through it (as the camera would). */
function camera() {
  const seen: { active: boolean | null; onCode: ((text: string) => void) | null; shown: number } = { active: null, onCode: null, shown: 0 };
  const Preview = ({ active, onCode }: ScanPreviewProps) => {
    seen.active = active;
    seen.onCode = active ? onCode : null;
    seen.shown += 1;
    return null;
  };
  const read = (text: string) => act(() => seen.onCode?.(text));
  return { seen, Preview, read };
}

function handlers() {
  return { onAsk: jest.fn(), onSettings: jest.fn(), onInvitation: jest.fn(), onOpenInvitation: jest.fn(), onManual: jest.fn(), onClose: jest.fn() };
}

async function show(access: ScanAccess, given = handlers(), view = camera(), active = true) {
  const page = await render(<ScanScreen access={access} Preview={view.Preview} active={active} {...given} />);
  return { page, given, view };
}

const press = (label: string) => act(() => fireEvent.press(screen.getByLabelText(label)));

describe("scanning the computer's code", () => {
  it("C16: the camera runs while the page is in use; an invitation read is handed on once, as read, however often the camera reads it", async () => {
    const { given, view } = await show("granted");
    expect(screen.getByText("Scan the computer's code")).toBeTruthy();
    expect(screen.getByText("Only scan a code from a computer you trust.")).toBeTruthy();
    expect(view.seen.active).toBe(true);
    await view.read(INVITATION);
    await view.read(INVITATION);
    await view.read(`${INVITATION}&x=1`); // Another code read after: nothing more is
    expect(given.onInvitation).toHaveBeenCalledTimes(1);
    expect(given.onInvitation).toHaveBeenCalledWith(INVITATION);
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

  it("not in use (another page shown, the App in the background): the camera off, nothing read", async () => {
    const { given, view } = await show("granted", handlers(), camera(), false);
    expect(view.seen.active).toBe(false);
    await view.read(INVITATION);
    expect(given.onInvitation).not.toHaveBeenCalled();
  });

  it.each(["Cancel scan", "Enter address & code"])("left (%s): a code the camera reads late is never handed on", async (label) => {
    const { given, view } = await show("granted");
    const late = view.seen.onCode!;
    await press(label);
    await act(() => late(INVITATION));
    expect(given.onInvitation).not.toHaveBeenCalled();
  });

  it("not asked yet: what it is for, then the system's prompt when asked; the other ways in stay", async () => {
    const { given } = await show("undetermined");
    expect(screen.getByText(/Used only to scan this code/)).toBeTruthy();
    await press("Allow camera");
    expect(given.onAsk).toHaveBeenCalledTimes(1);
    await press("Enter address & code");
    expect(given.onManual).toHaveBeenCalledTimes(1);
  });

  it("C17: refused: Settings, the invitation opened instead, or the address and code; no camera shown", async () => {
    const { given, view } = await show("denied");
    expect(screen.getByText("Allow camera access to scan")).toBeTruthy();
    expect(screen.getByText("Not allowed")).toBeTruthy();
    expect(view.seen.shown).toBe(0);
    await press("Open Settings");
    expect(given.onSettings).toHaveBeenCalledTimes(1);
    await press("Open invitation");
    expect(given.onOpenInvitation).toHaveBeenCalledTimes(1);
  });

  it("no camera here (a simulator): the other ways in", async () => {
    const { given, view } = await show("unavailable");
    expect(screen.getByText("No camera to scan with")).toBeTruthy();
    expect(view.seen.shown).toBe(0);
    await press("Open invitation");
    expect(given.onOpenInvitation).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Open Settings")).toBeNull();
  });
});
