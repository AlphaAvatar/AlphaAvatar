/**
 * Devices & access of one Host, as pages (Figma Settings — Host — Access, P00–P20, O60–O71), over
 * the real service, the real store of held changes and a stand-in port: what each step says and
 * offers, what pressing sends, and what a page closed and shown again finds (review of 69161a32).
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { useMemo, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Shell } from "../../src/components/shell/shell";
import { colors } from "../../src/theme";
import { rowGroupOf } from "../support/screens";
import type { OwnerSession } from "../../src/platform/desktop";
import { TextProvider } from "../../src/i18n";
import { HostError, type CodeOperation, type DeviceView, type IssuedCode, type PairingRequest, type PairingView, type RemoteSetting } from "../../src/protocol";
import { AccessScreen, type AccessFrame, type TextOut } from "../../src/screens/settings/hosts/host/access/devices/AccessScreen";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HeldChanges } from "../../src/services/access/held-changes";
import { HostAccess } from "../../src/services/access/host-access";
import type { AccessPort, Change, RemoteChange, RemoteRead } from "../../src/services/access/ports";
import { settle } from "../support/clock";
import { MemoryRecords } from "../support/stores";
import { useAccess } from "../../src/services/react";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/settings/host/h/access", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const HOST = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEL8zjCQW2sy7VAMHITQkupElJ8yEauPy5XI-vBAvrgcr18KW9qKiiFlUqdkbP_uutOpc6ZWIwNQqowW48D-H-LQ";
const GENERATION = "0123456789abcdef";

function invitation(route: string): string {
  return `alphaavatar://pair?${new URLSearchParams([["v", "2"], ["ik", KEY], ["code", "ABCD2345"], ["g", GENERATION], ["expires", "2099-01-01T00:10:00+00:00"], ["r", route]]).toString()}`;
}

function issued(route = "https://192.168.1.20:8091"): IssuedCode {
  return { code: "ABCD2345", created_at: "2026-12-08T00:00:00Z", expires_at: "2099-01-01T00:10:00Z", generation: GENERATION, host_fingerprint: "FP", host_id: HOST, invitation: invitation(route), invitation_problem: null, invitation_url: null, routes: [{ address: route, source: "configured" }], state: "active", tls_spki: null, url: null };
}

function request(id: string, name: string): PairingRequest {
  return { id, kind: "invitation", generation: GENERATION, device_name: name, fingerprint: "AAAA-BBBB", comparison_code: "714206", credential_sha256: "a".repeat(64), scopes: ["manage"], state: "pending", created_at: "2026-12-08T00:01:00Z", expires_at: "2099-01-01T00:10:00Z", decided_at: null, device_id: null };
}

const device = (id: string, name: string): DeviceView => ({ id, name, fingerprint: "AAAA-BBBB", scopes: ["manage", "pair"], created_at: "2026-12-08T00:02:00Z", confirmed_at: "2026-12-08T00:03:00Z", last_seen_at: null });
const view = (requests: PairingRequest[]): PairingView => ({ host_id: HOST, code: { created_at: "2026-12-08T00:00:00Z", expires_at: "2099-01-01T00:10:00Z", generation: GENERATION, state: "active" }, first_authorization: "closed", local_window: null, requests });

let locks = 0;
function port(overrides: Partial<AccessPort> = {}, records = new MemoryRecords()) {
  locks += 1;
  const base = {
    kind: "device" as "device" | "owner",
    allowed: true,
    selfId: "d0",
    held: new HeldChanges({ records, lock: runtimeLock(`page-${locks}`) }).scope("entry-1"),
    pairing: jest.fn(async (_signal: AbortSignal): Promise<PairingView | "other_host"> => view([request("r1", "Studio iPhone"), request("r2", "Kitchen iPad")])),
    devices: jest.fn(async (_hostId: string, _signal: AbortSignal): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d0", "This phone"), device("d1", "Old laptop")]),
    invite: jest.fn(async (_hostId: string, _operation: string, _replaces: string | null, _signal: AbortSignal): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued() })),
    recover: jest.fn(async (_hostId: string, operation: string, _signal: AbortSignal): Promise<CodeOperation | null | "other_host" | "unverified" | "lapsed"> => ({ host_id: HOST, operation, state: "done", issued: issued() })),
    revoke: jest.fn(async (deviceId: string, _hostId: string, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device(deviceId, "Old laptop") })),
    remote: jest.fn(async (_hostId: string, _request: { readonly id: string; readonly baseRevision: number } | null, _signal: AbortSignal): Promise<Change<RemoteRead>> => ({ outcome: "unknown" })),
    changeRemote: jest.fn(async (_hostId: string, _change: RemoteChange, _signal: AbortSignal): Promise<Change<RemoteSetting>> => ({ outcome: "unknown" })),
    decides: {
      kinds: ["invitation"] as readonly ("invitation" | "local")[],
      approve: jest.fn(async (_request: PairingRequest, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device("d2", "Studio iPhone") })),
      reject: jest.fn(async (given: PairingRequest): Promise<Change<PairingRequest>> => ({ outcome: "done", value: { ...given, state: "rejected" } })),
      decision: jest.fn(async (given: PairingRequest) => ({ host_id: HOST, request: given, device: null as DeviceView | null })),
    },
    verification: null as AccessPort["verification"],
  };
  return { ...base, ...overrides } as typeof base; // Each override is a stand-in too
}

const NOW = Date.parse("2026-12-08T00:05:00Z");
const still = { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined };
let operations = 0;
const newOperation = () => `b3BlcmF0aW9uLTAwMDAw${String((operations += 1) % 100).padStart(2, "0")}`;
/** As a Host's Settings frames it: a view of the page's own has the page as its crumb ("Access"). */
const frame = ({ inner, up, footer, children }: AccessFrame): ReactNode => (
  <Shell section="settings" location={{ title: "Studio Mac" }} trail={inner === undefined || up === undefined ? [] : [{ label: "Access", onPress: up }]} footer={footer}>
    {children}
  </Shell>
);

function Page({ given, out, onReview, made, now = NOW, onConnection, onRemote }: { readonly given: AccessPort; readonly out: TextOut; readonly onReview?: (id: string) => void; readonly made?: HostAccess; readonly now?: number; readonly onConnection?: () => void; readonly onRemote?: () => void }) {
  const access = useMemo(() => made ?? new HostAccess(given, { clock: still, newOperation }), [given, made]);
  const state = useAccess(access);
  return <AccessScreen state={state} access={access} host="Studio Mac" now={now} out={out} frame={frame} onReview={onReview} onConnection={onConnection} onRemote={onRemote} />;
}

const NONE: TextOut = { copy: null, share: null };

/** Which of `names` (a test ID, an accessibility label or a text) the page shows, in the order read. */
function shownOrder(names: readonly string[]): string[] {
  const found: string[] = [];
  // A rendered tree, as the renderer gives it: text, an element, a list of them, or nothing.
  type Node = string | null | readonly Node[] | { readonly props: Record<string, unknown>; readonly children?: readonly Node[] | null };
  const walk = (node: Node): void => {
    if (node === null || typeof node === "string") {
      if (typeof node === "string" && names.includes(node)) found.push(node);
      return;
    }
    if (!("props" in node)) return node.forEach(walk);
    const own = [node.props.testID, node.props.accessibilityLabel].find((name) => typeof name === "string" && names.includes(name)) as string | undefined;
    if (own !== undefined) found.push(own);
    else (node.children ?? []).forEach(walk);
  };
  walk(screen.toJSON() as Node);
  return found.filter((name, index) => found.indexOf(name) === index);
}

/** A row of the list (its label, then what it says), and a request waiting in it. */
const row = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `);
const pending = (name: string) => new RegExp(`^Pending request, ${name} · `);

async function open(given: AccessPort, out: TextOut = NONE, onReview?: (id: string) => void) {
  const page = await render(<Page given={given} out={out} onReview={onReview} />);
  await act(() => settle());
  return page;
}

/** A button's fill: the primary one is the page's main action. */
const fill = (label: string) => (StyleSheet.flatten(screen.getByLabelText(label).props.style) as { backgroundColor?: string }).backgroundColor;

const press = async (label: string | RegExp) => {
  await fireEvent.press(screen.getByLabelText(label));
  await act(() => settle());
};

describe("Devices & access of a Host", () => {
  it("P12: one list of requests waiting, this device apart from the others, and inviting one", async () => {
    await open(port());
    expect(screen.getByRole("header", { name: "Access" })).toBeTruthy();
    expect(screen.getByText("Devices & authorization")).toBeTruthy();
    expect(screen.getByLabelText(pending("Studio iPhone"))).toBeTruthy();
    expect(screen.getByLabelText(row("This device"))).toBeTruthy();
    expect(screen.getByLabelText(/^Old laptop, Use Avatar · Manage Host · Manage other devices · Last authenticated/)).toBeTruthy(); // Figma's permission names, Use Avatar first
    expect(screen.queryByLabelText(row("This phone"))).toBeNull();
    expect(screen.getByLabelText("Invite a device")).toBeTruthy(); // It opens the form; nothing is created yet
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    // Review of 0c75c441, item 3: requests, this device and the others, one panel, a hairline
    // between each two rows shown (none for a row not shown).
    expect(rowGroupOf(screen.getByLabelText(pending("Studio iPhone")))).toEqual({
      rows: [expect.stringMatching(pending("Studio iPhone")), expect.stringMatching(pending("Kitchen iPad")), expect.stringMatching(row("This device")), expect.stringMatching(/^Old laptop, /)],
      hairlines: 3,
    });
  });

  it("in Settings: no Back of its own; a view of its own goes up by the path's crumb, never a footer Back", async () => {
    await open(port());
    expect(screen.queryByLabelText("Back")).toBeNull();
    await press("Invite a device");
    for (const back of ["Back", "Back to devices"]) expect(screen.queryByLabelText(back)).toBeNull();
    expect(screen.getByLabelText("Access")).toBeTruthy(); // The path: Access › Invite a device

    await render(<Page given={port({ allowed: false })} out={NONE} />);
    await act(() => settle());
    expect(screen.getByText("Device management requires permission")).toBeTruthy();
    expect(screen.queryByLabelText("Back to Overview")).toBeNull();
  });

  it("the Access crumb in a view returns to the list and sends nothing: a request, an invitation not known, a device's revocation not known", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    await open(given);
    const sent = () => [given.invite, given.recover, given.revoke, given.decides.approve, given.decides.reject, given.decides.decision].map((call) => call.mock.calls.length);
    await press(pending("Studio iPhone"));
    let before = sent();
    await press("Access");
    expect(screen.getByText("Devices & authorization")).toBeTruthy();
    expect(sent()).toEqual(before);

    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText("Checking invitation result")).toBeTruthy();
    before = sent();
    await press("Access");
    expect(sent()).toEqual(before); // Not asked about, not made again
    expect(screen.getByLabelText(row("Checking invitation result"))).toBeTruthy(); // Its way back

    await press(row("Old laptop"));
    await press("Revoke access");
    await press("Revoke access");
    before = sent();
    await press("Access");
    expect(sent()).toEqual(before);
  });

  it("review of 3acfe649, item 7: a clipboard that refuses says so and shows the whole link to copy by hand; a share sheet dismissed says nothing, one that fails says so", async () => {
    const link = invitation("https://192.168.1.20:8091");
    const copy = jest.fn(async (_text: string) => "failed" as const);
    const share = jest.fn(async (_text: string, _title: string): Promise<"shared" | "not_shared" | "failed"> => "not_shared");
    await open(port(), { copy, share });
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.queryByText(link)).toBeNull();

    // Dismissed by the person: nothing to say, nothing else shown.
    await press("Share");
    expect(share).toHaveBeenCalledWith(link, "Connect to Studio Mac");
    expect(screen.queryByText(/Couldn't/)).toBeNull();
    expect(screen.queryByText(link)).toBeNull();

    // The clipboard API there, refusing: never said copied; the link, whole and selectable.
    await press("Copy invitation");
    expect(copy).toHaveBeenCalledWith(link);
    expect(screen.queryByText("Invitation copied")).toBeNull();
    expect(screen.getByText("Couldn't copy the invitation. Select the link below and copy it.")).toBeTruthy();
    expect(screen.getByText(link).props.selectable).toBe(true);

    // Sharing that fails: said so, the link still there.
    share.mockImplementation(async () => "failed");
    await press("Share");
    expect(screen.getByText("Couldn't open sharing. Select the link below and copy it, or scan the code.")).toBeTruthy();
    expect(screen.getByText(link)).toBeTruthy();
  });

  it("review of effebfc3, item 2: what is said is the last handing on's: a failed share then a shared one says nothing; the whole link can always be shown", async () => {
    const link = invitation("https://192.168.1.20:8091");
    const share = jest.fn(async (_text: string, _title: string): Promise<"shared" | "not_shared" | "failed"> => "failed");
    await open(port(), { copy: jest.fn(async () => "copied" as const), share });
    await press("Invite a device");
    await press("Create invitation");
    await press("Share");
    expect(screen.getByText(/Couldn't open sharing/)).toBeTruthy();

    share.mockImplementation(async () => "shared");
    await press("Share");
    expect(screen.queryByText(/Couldn't open sharing/)).toBeNull();
    expect(screen.queryByText(link)).toBeNull();

    // Not shared (the sheet closed without sharing): no error, and the link to be found by asking.
    share.mockImplementation(async () => "not_shared");
    await press("Share");
    expect(screen.queryByText(/Couldn't/)).toBeNull();
    const show = screen.getByRole("button", { name: "Show invitation link", expanded: false });
    await act(async () => fireEvent.press(show));
    expect(screen.getByText(link).props.selectable).toBe(true);
    expect(screen.getByRole("button", { name: "Hide invitation link", expanded: true })).toBeTruthy();
  });

  it("aligned with the design (Access P00, P02, P03, P15): Invite a device only opens the form; the code first, Copy and Share right under it; what approving grants said; details an entry; revoking not the main action", async () => {
    const copy = jest.fn(async (_text: string) => "copied" as const);
    const share = jest.fn(async (_text: string, _title: string) => "shared" as const);
    const given = port();
    await open(given, { copy, share });
    await press("Invite a device");
    expect(given.invite).not.toHaveBeenCalled(); // Opening the form creates nothing
    expect(screen.getByText("Invite a device")).toBeTruthy();
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(1);
    // The QR code, then Copy (the main one) and Share, then the manual code: none among the page's actions.
    expect(shownOrder(["qr-code", "Copy invitation", "Share", "Manual invitation code"])).toEqual(["qr-code", "Copy invitation", "Share", "Manual invitation code"]);
    expect(screen.queryByText(invitation("https://192.168.1.20:8091"))).toBeNull(); // Handed on by Copy or Share: no link besides
    expect(screen.getByLabelText("View requests (2 pending)")).toBeTruthy();

    await press(/^View requests/);
    await press(pending("Studio iPhone"));
    expect(screen.getByText("Studio Mac · Identity confirmed")).toBeTruthy();
    expect(screen.getByText("Requested by Studio iPhone")).toBeTruthy();
    expect(screen.getByText("Access if approved")).toBeTruthy();
    expect(screen.getByText("Managing other devices is excluded.")).toBeTruthy();
    expect(screen.getByLabelText(/^Request details/)).toBeTruthy();
    const decide = screen.getByLabelText("Codes match · Approve").parent!;
    expect(within(decide).queryByLabelText(/^Request details/)).toBeNull();
    await press("Access");

    await press(row("Old laptop"));
    const revoke = screen.getByLabelText("Revoke access");
    const label = within(revoke).getByText("Revoke access");
    // Offered on the page as DangerQuiet (red text on the secondary surface), never the primary fill.
    expect((StyleSheet.flatten(label.props.style) as { color?: string }).color).toBe(colors.dangerQuiet);
    expect((StyleSheet.flatten(revoke.props.style) as { backgroundColor?: string }).backgroundColor).toBe(colors.action);
    await press(/^Authorization details/);
    expect(screen.getByText("d1")).toBeTruthy(); // Its ID, to match before revoking
    await press("Back to permissions");
    expect(screen.getByText("Device permissions")).toBeTruthy();
  });

  it("P03: approving sends exactly the access shown as granted", async () => {
    const given = port();
    given.pairing.mockResolvedValue(view([{ ...request("r1", "Studio iPhone"), scopes: ["manage", "pair"] }]));
    await open(given);
    await press(pending("Studio iPhone"));
    const shown = within(screen.getByTestId("granted")).getByText(/^Use Avatar/).props.children as string;
    expect(shown).toBe("Use Avatar · Manage Host · Manage other devices");
    expect(screen.getByText("Includes managing other devices.")).toBeTruthy();
    await press("Codes match · Approve");
    const sent = given.decides.approve.mock.calls[0]![0].scopes;
    const names: Record<string, string> = { manage: "Manage Host", pair: "Manage other devices" };
    expect(["Use Avatar", ...sent.map((scope) => names[scope])].join(" · ")).toBe(shown);
  });

  it("P19: a request's details are a view of its own: back to the request, or up to the list", async () => {
    const onConnection = jest.fn();
    const given = port();
    await render(<Page given={given} out={NONE} onConnection={onConnection} />);
    await act(() => settle());
    await press(pending("Studio iPhone"));
    await press(/^Request details/);
    expect(screen.getByRole("header", { name: "Request details" })).toBeTruthy();
    expect(screen.getByText("r1")).toBeTruthy();
    await press(/^Connection details/);
    expect(onConnection).toHaveBeenCalledTimes(1);
    await press("Back to request");
    expect(screen.getByText("Approve this device?")).toBeTruthy();
    await press(/^Request details/);
    await press("Access");
    expect(screen.getByText("Devices & authorization")).toBeTruthy();
    expect(given.decides.approve).not.toHaveBeenCalled();
  });

  it("P12, a decision not known: Continue checking is the main action; shown as last confirmed: only Try again, no invitation offered", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await press(pending("Studio iPhone"));
    await press("Codes match · Approve");
    await press("Access");
    expect(fill("Continue checking")).toBe(colors.primary);
    expect(fill("Invite a device")).not.toBe(colors.primary);
    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...request("r1", "Studio iPhone"), state: "approved" }, device: device("d2", "Studio iPhone") });
    await press("Continue checking");
    expect(given.decides.approve).toHaveBeenCalledTimes(1); // Checked, never decided again
    expect(screen.getByText("Request approved")).toBeTruthy();

    await press("View devices");
    given.pairing.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await made.load();
    });
    expect(fill("Try again")).toBe(colors.primary);
    expect(screen.queryByLabelText("Invite a device")).toBeNull();
  });

  it("in Chinese: the list, the form and the approval in the App's terms", async () => {
    await render(
      <TextProvider language="zh-Hans" system="zh-Hans">
        <Page given={port()} out={NONE} />
      </TextProvider>,
    );
    await act(() => settle());
    expect(screen.getByText("设备与授权")).toBeTruthy();
    expect(screen.getByLabelText(/^待处理的请求, Studio iPhone · 剩余 /)).toBeTruthy();
    expect(screen.getByLabelText(/^本设备, 已配对客户端/)).toBeTruthy();
    await press("邀请设备");
    expect(screen.getByText("在新设备上选择")).toBeTruthy();
    expect(screen.getByLabelText("创建邀请")).toBeTruthy();
    await press("取消");
    await press(/^待处理的请求, Studio iPhone/);
    expect(screen.getByText("批准这台设备？")).toBeTruthy();
    expect(within(screen.getByTestId("granted")).getByText("使用 Avatar · 管理 Host")).toBeTruthy();
    expect(screen.getByText("不包括管理其他设备。")).toBeTruthy();
    expect(screen.getByLabelText("代码一致 · 批准")).toBeTruthy();
  });

  it("P08: a device without device-access permission is told so, and offered nothing it cannot do", async () => {
    const given = port({ allowed: false });
    await open(given);
    expect(screen.getByText("Device management requires permission")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    expect(given.pairing).not.toHaveBeenCalled();
  });

  it("P00–P02: an invitation made, its QR code, copied where the platform can; the link said only where it can't be handed on", async () => {
    const copy = jest.fn(async (_text: string) => "copied" as const);
    const given = port();
    await open(given, { copy, share: null });
    await press("Invite a device");
    expect(screen.getByText("Invite a device")).toBeTruthy();
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Share this invitation")).toBeTruthy();
    expect(screen.getByTestId("qr-code")).toBeTruthy();
    expect(screen.queryByLabelText("Share")).toBeNull(); // Not offered where it cannot be done
    await press("Copy invitation");
    expect(copy).toHaveBeenCalledWith(invitation("https://192.168.1.20:8091"));
    expect(screen.getByText("Invitation copied")).toBeTruthy();

    await open(port(), NONE);
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText(invitation("https://192.168.1.20:8091"))).toBeTruthy();
  });

  it("every way to a new invitation is the form: only its Create invitation makes one (a refusal, one shown)", async () => {
    const given = port();
    given.pairing.mockResolvedValue(view([]));
    given.invite.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await open(given);
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText("Studio Mac declined this invitation")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    await press("Review permissions"); // P11
    expect(given.invite).toHaveBeenCalledTimes(1); // Nothing sent by opening the form
    expect(screen.getByLabelText("Create invitation")).toBeTruthy();
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Share this invitation")).toBeTruthy();

    // One shown: Invite a device on the list opens the form, never the invitation over again.
    await press(/^View requests/);
    expect(screen.getByLabelText(row("Invitation"))).toBeTruthy();
    await press("Invite a device");
    expect(screen.getByLabelText("Create invitation")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(2);
    await press("Cancel");
    expect(screen.getByText("Devices & authorization")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(2);
  });

  it("an invitation used or ended: Invite a device opens the form; nothing made before Create invitation", async () => {
    let state: "active" | "consumed" = "active";
    const given = port();
    given.pairing.mockImplementation(async () => ({ ...view([]), code: { ...view([]).code!, state } }));
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await press("Invite a device");
    await press("Create invitation");
    state = "consumed";
    await act(async () => {
      await made.load();
    });
    expect(screen.getByText("Invitation used")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    await press("Invite a device");
    expect(given.invite).toHaveBeenCalledTimes(1);
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(2);
  });

  it("an invitation naming this computer's loopback only: no QR code, no link, the reason said", async () => {
    await open(port({ invite: jest.fn(async (): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued("https://127.0.0.1:8091") })) }), { copy: jest.fn(async () => "copied" as const), share: null });
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText("Other devices can't reach this Host yet")).toBeTruthy();
    expect(screen.queryByTestId("qr-code")).toBeNull();
    expect(screen.queryByLabelText("Copy invitation")).toBeNull();
  });

  it("P03, P04: a request reviewed by its comparison code, approved as shown", async () => {
    const given = port();
    await open(given);
    await press(pending("Studio iPhone"));
    expect(screen.getByText("Approve this device?")).toBeTruthy();
    expect(screen.getByText("714 206")).toBeTruthy();
    await press("Codes match · Approve");
    expect(given.decides.approve).toHaveBeenCalledWith(expect.objectContaining({ id: "r1", comparison_code: "714206" }), expect.anything());
    expect(screen.getByText("Request approved")).toBeTruthy();
  });

  it("O71: an approval's result not known; another request can be seen, not decided", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Codes match · Approve");
    expect(screen.getByText("Checking approval result")).toBeTruthy();
    await press("Access");
    await press(pending("Kitchen iPad"));
    expect(screen.getByText(/An earlier decision isn't confirmed yet/)).toBeTruthy();
    expect(screen.queryByLabelText("Codes match · Approve")).toBeNull();
    expect(screen.queryByLabelText("Reject")).toBeNull();
  });

  it("P14–P17: another device's access revoked after asking; this device's own never offered", async () => {
    const given = port();
    await open(given);
    await press(row("This device"));
    expect(screen.queryByLabelText("Revoke access")).toBeNull();
    await press("Access");
    await press(row("Old laptop"));
    await press("Revoke access");
    expect(screen.getByText("Revoke this device's access?")).toBeTruthy();
    expect(given.revoke).not.toHaveBeenCalled();
    await press("Revoke access");
    expect(given.revoke).toHaveBeenCalledWith("d1", HOST, expect.anything());
    expect(screen.getByText("Access revoked")).toBeTruthy();
  });

  it("this computer's owner: a request reviewed on the window's request page; the computer's own access said apart", async () => {
    const onReview = jest.fn();
    await open(port({ kind: "owner", selfId: null, decides: null }), NONE, onReview);
    await press(pending("Studio iPhone"));
    expect(onReview).toHaveBeenCalledWith("r1");
    expect(screen.getByLabelText(row("This computer"))).toBeTruthy();
  });

  it("review of 69161a32, item 2: approve A, its answer lost, the page closed and opened again: A still checked, B only viewed", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const page = await open(given);
    await press(pending("Studio iPhone"));
    await press("Codes match · Approve");
    expect(screen.getByText("Checking approval result")).toBeTruthy();
    await page.rerender(<View />); // Close: the page and its service gone
    await act(() => settle());
    expect(screen.queryByText("Checking approval result")).toBeNull();

    await page.rerender(<Page given={given} out={NONE} />); // Back: a new page and service, the same Host's held changes
    await act(() => settle());
    await press(pending("Kitchen iPad"));
    expect(screen.getByText(/An earlier decision isn't confirmed yet/)).toBeTruthy();
    expect(screen.queryByLabelText("Codes match · Approve")).toBeNull();
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    await press("Access");
    await press(row("Earlier result")); // P12's way back to the result not known yet
    expect(screen.getByText("Checking approval result")).toBeTruthy();
    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...request("r1", "Studio iPhone"), state: "approved" }, device: device("d2", "Studio iPhone") });
    await press("Continue checking");
    expect(screen.getByText("Request approved")).toBeTruthy();
  });

  it("review of 69161a32, item 3: a revocation whose answer was lost, still listed: never said not revoked; revoking again is offered as the same one", async () => {
    const given = port();
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    await open(given);
    await press(row("Old laptop"));
    await press("Revoke access");
    await press("Revoke access");
    expect(screen.getByText("Checking access removal")).toBeTruthy();
    await press("Continue checking");
    expect(screen.getByText("Still checking access removal")).toBeTruthy();
    expect(screen.getByText(/still lists this device: the revocation may still be on its way/)).toBeTruthy();
    expect(screen.queryByText(/was not revoked/)).toBeNull();
    const danger = (label: string) => (StyleSheet.flatten(within(screen.getByLabelText(label)).getByText(label).props.style) as { color?: string }).color;
    expect(danger("Request removal again…")).toBe(colors.dangerQuiet); // Removal offered, never the main action
    expect(danger("Continue checking")).not.toBe(colors.dangerQuiet);
    expect(fill("Continue checking")).toBe(colors.primary); // Checking the same removal stays the main action
    expect(fill("Request removal again…")).not.toBe(colors.primary);
    await press("Request removal again…");
    expect(screen.getByText("Ask to remove access again?")).toBeTruthy();
    expect(given.revoke).toHaveBeenCalledTimes(1); // Only once confirmed
    // The final confirmation that does it: Danger, its own fill and text, never the primary.
    expect(danger("Request removal")).toBe(colors.onDestructive);
    expect(fill("Request removal")).toBe(colors.destructive);
    await press("Request removal");
    expect(given.revoke.mock.calls.map((call) => call[0])).toEqual(["d1", "d1"]);
    expect(screen.getByText("Access revoked")).toBeTruthy();
  });

  it("review of 69161a32, item 3: an invitation whose answer was lost is asked about by its operation; no other made meanwhile", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await open(given, { copy: jest.fn(async () => "copied" as const), share: null });
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText("Checking invitation result")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    await press("Continue checking");
    expect(given.recover.mock.calls[0]![1]).toBe(given.invite.mock.calls[0]![1]); // Asked about, by its operation
    expect(given.invite).toHaveBeenCalledTimes(1); // Never made again
    expect(screen.getByText("Share this invitation")).toBeTruthy();
  });

  it("review of 69161a32, item 5: a read failing after one that worked: kept as last confirmed, never as current; current again once read", async () => {
    const given = port({ kind: "owner", selfId: null, decides: null });
    const access = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={access} />);
    await act(() => settle());
    await press(row("This computer"));
    expect(screen.getByText("Local owner · Connected")).toBeTruthy();

    given.pairing.mockRejectedValueOnce(new Error("No answer from the Host"));
    await act(async () => {
      await access.load();
    });
    expect(screen.queryByText("Local owner · Connected")).toBeNull();
    expect(screen.getByText("Local owner · Not confirmed now")).toBeTruthy();
    expect(screen.getByText(/Couldn't read Studio Mac just now \(No answer from the Host\)/)).toBeTruthy();
    await press("Access");
    expect(screen.getByText(/Shown as last confirmed at .*: not confirmed now/)).toBeTruthy();
    expect(screen.getByLabelText(row("Old laptop"))).toBeTruthy(); // What was read stays, said as such
    await press(row("Old laptop"));
    expect(screen.getByText(/not confirmed now/)).toBeTruthy();

    await act(async () => {
      await access.load();
    });
    expect(screen.queryByText(/not confirmed now/)).toBeNull();
  });
});

describe("the owner's protected review (reviews of 69161a32 and 4e7903e3)", () => {
  /** This computer's owner: its verification as the native side tells it, without any Host. */
  function owner(devices: ReturnType<typeof port>["devices"], first: OwnerSession = { state: "unverified", endsAt: null }) {
    let session = first;
    const verify = jest.fn(async (): Promise<"verified" | "canceled" | "not_verified"> => "verified");
    const prompt = jest.fn(async () => {
      const verified = await verify();
      if (verified === "verified") session = { state: "verified", endsAt: NOW + 300_000 };
      return verified;
    });
    const cancel = jest.fn();
    const given = port({ kind: "owner", selfId: null, decides: null, devices, verification: { verify: prompt, cancel, state: jest.fn(async () => session) } });
    return { given, verify, cancel };
  }

  it("O60/O61: never verified, nothing of the review read or shown; verified, the review", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1", "Old laptop")]);
    const { given, verify } = owner(devices);
    await open(given);
    expect(screen.getByText("Review current device access")).toBeTruthy();
    expect(screen.queryByLabelText(pending("Studio iPhone"))).toBeNull();
    expect(screen.queryByLabelText(row("Old laptop"))).toBeNull();
    expect(given.pairing).not.toHaveBeenCalled();
    await press("Verify it's you");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(row("Old laptop"))).toBeTruthy();
  });

  it("O68/O67 and lapsed: cancelled, failed and ended said apart, each still locked", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1", "Old laptop")]);
    const { given, verify } = owner(devices, { state: "lapsed", endsAt: null });
    await open(given);
    expect(screen.getByText("Verify again to review devices")).toBeTruthy();
    verify.mockResolvedValueOnce("canceled");
    await press("Verify again");
    expect(screen.getByText("You canceled the system prompt. The device list stays hidden.")).toBeTruthy();
    verify.mockResolvedValueOnce("not_verified");
    await press("Verify it's you");
    expect(screen.getByText("Could not verify it's you")).toBeTruthy();
    expect(screen.queryByLabelText(row("Old laptop"))).toBeNull();
  });

  it("review of 4e7903e3, item 4: shown again after the verification ended, no Host answering: hidden at once, before any reading", async () => {
    const devices = jest.fn(async (): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d1", "Old laptop")]);
    const { given } = owner(devices, { state: "verified", endsAt: NOW + 60_000 });
    const access = new HostAccess(given, { clock: still, newOperation });
    const page = await render(<Page given={given} out={NONE} made={access} />);
    await act(() => settle());
    expect(screen.getByLabelText(row("Old laptop"))).toBeTruthy();
    given.pairing.mockRejectedValue(new Error("No answer from the Host")); // Offline from now
    await page.rerender(<Page given={given} out={NONE} made={access} now={NOW + 61_000} />); // Shown again, later
    expect(screen.getByText("Verify again to review devices")).toBeTruthy();
    expect(screen.queryByLabelText(row("Old laptop"))).toBeNull();
  });
});

describe("recovery said as it is (review of 4e7903e3)", () => {
  it("item 1: an invitation the Host has no record of: not taken for one never made; another only when asked for and confirmed", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    given.recover.mockResolvedValueOnce(null);
    await open(given);
    await press("Invite a device");
    await press("Create invitation");
    await press("Continue checking");
    expect(screen.getByText("We can't confirm this invitation yet")).toBeTruthy();
    expect(screen.getByText(/doesn't mean it ended or was never made/)).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(1);
    await press("Start another invitation…");
    expect(screen.getByText("Start a separate invitation?")).toBeTruthy();
    expect(screen.getByText(/ends the current invitation and any requests still waiting for approval through it/)).toBeTruthy();
    await press("Continue");
    // The form, opened for a separate invitation: nothing sent until its Create invitation.
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(screen.getByText("This one is separate: the earlier one is still checked on its own.")).toBeTruthy();
    await press("Create invitation");
    // Sent as a separate one (a plain invitation is never made while one is not known), under
    // an operation of its own.
    expect(given.invite).toHaveBeenCalledTimes(2);
    expect(given.invite.mock.calls[1]![1]).not.toBe(given.invite.mock.calls[0]![1]);
    expect(screen.getByText("Share this invitation")).toBeTruthy();
  });

  it("an earlier invitation not known: Invite a device on the list opens its check, never a form that would send nothing", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await open(given);
    await press("Invite a device");
    await press("Create invitation");
    await press("Access");
    await press("Invite a device");
    expect(screen.getByText("Checking invitation result")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    expect(given.invite).toHaveBeenCalledTimes(1);
  });

  it("item 2: its recovery answered by another Host: kept, said so, checked again", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    given.recover.mockResolvedValueOnce("other_host");
    await open(given);
    await press("Invite a device");
    await press("Create invitation");
    await press("Continue checking");
    expect(screen.getByText("Can't continue checking yet")).toBeTruthy();
    expect(screen.getByText(/A different Host answered instead of Studio Mac. This invitation is kept/)).toBeTruthy();
    await press("Continue checking");
    expect(screen.getByText("Share this invitation")).toBeTruthy();
  });

  it("item 3: a finished change not cleared on this device: said so, tried again by itself, and when asked", async () => {
    const records = new MemoryRecords();
    const given = port({}, records);
    const access = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={access} />);
    await act(() => settle());
    records.faults.fail("set", 2, { skip: 1 }); // Approved; letting its record go fails twice
    await press(pending("Studio iPhone"));
    await press("Codes match · Approve");
    expect(screen.getByText("Request approved")).toBeTruthy();
    await press("View devices");
    expect(screen.getByText(/Couldn't finish on this device/)).toBeTruthy();
    await press("Try again");
    expect(screen.queryByText(/Couldn't finish on this device/)).toBeNull();
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
  });
});

describe("several invitations held (review of 0ee72b0b, item 2)", () => {
  it("B found made, asking about A stopped: B said not confirmed yet, as last confirmed, A held; Continue checking pressed: A asked, B confirmed and offered (review of ba93b774)", async () => {
    const [A, B] = ["aW52aXRhdGlvbi1hLTAwMDE", "aW52aXRhdGlvbi1iLTAwMDE"];
    const records = new MemoryRecords();
    records.values.set("alphaavatar.access", JSON.stringify({ version: 2, held: { "entry-1": [A, B].map((operation) => ({ kind: "invite", hostId: HOST, operation, before: null })) } }));
    const given = port({}, records);
    const kept = () => (JSON.parse(records.values.get("alphaavatar.access") ?? '{"held":{}}') as { held: Record<string, { operation: string }[]> }).held["entry-1"]?.map((change) => change.operation) ?? [];
    given.recover.mockImplementation(async (_hostId: string, operation: string) => {
      if (operation === A) throw new Error("offline"); // No Host answered
      return { host_id: HOST, operation, state: "done", issued: issued() };
    });
    await open(given);
    await press(row("Checking invitation result")); // B, the one asked for last
    await press("Continue checking");
    expect(screen.getByText("Checking this invitation")).toBeTruthy(); // B, not offered before it is confirmed
    expect(screen.getByText(/Couldn't read Studio Mac just now/)).toBeTruthy();
    expect(screen.getByText("Result not confirmed yet")).toBeTruthy(); // A, beside it
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    expect(kept()).toEqual([A, B]);

    given.recover.mockImplementation(async (_hostId: string, operation: string) => ({ host_id: HOST, operation, state: operation === A ? "failed" : "done", issued: operation === A ? null : issued() }));
    const asked = given.recover.mock.calls.length;
    await press("Continue checking");
    expect(given.recover.mock.calls.slice(asked).map((call) => call[1])).toEqual([A]); // A asked; B known made, read
    expect(screen.getByText("Share this invitation")).toBeTruthy();
    expect(screen.queryByText(/Couldn't read Studio Mac just now/)).toBeNull();
    expect(kept()).toEqual([]);
    expect(given.invite).not.toHaveBeenCalled();
  });
});

describe("a made invitation offered only once the Host's code read after it says so; held ones checked on (review of ba93b774)", () => {
  const [A, B] = ["aW52aXRhdGlvbi1hLTAwMDE", "aW52aXRhdGlvbi1iLTAwMDE"];
  const heldOf = (records: MemoryRecords) => (JSON.parse(records.values.get("alphaavatar.access") ?? '{"held":{}}') as { held: Record<string, { operation: string }[]> }).held["entry-1"]?.map((change) => change.operation) ?? [];
  const holding = (records: MemoryRecords, changes: { operation: string; before: string | null }[]) => records.values.set("alphaavatar.access", JSON.stringify({ version: 2, held: { "entry-1": changes.map((change) => ({ kind: "invite", hostId: HOST, ...change })) } }));

  it("item 1: B found made after the page read A: offered as current at once, before any later reading; nothing to create over it, nothing made", async () => {
    const [G_A, G_B] = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"];
    const records = new MemoryRecords();
    holding(records, [{ operation: B, before: G_A }]);
    let current = G_A;
    const given = port({}, records);
    given.pairing.mockImplementation(async () => ({ ...view([]), code: { ...view([]).code!, generation: current } }));
    given.recover.mockImplementation(async (_hostId: string, operation: string) => {
      current = G_B; // B made before it is asked about
      return { host_id: HOST, operation, state: "done", issued: { ...issued(), generation: G_B } };
    });
    await open(given);
    await press(row("Checking invitation result"));
    await press("Continue checking");
    expect(screen.getByText("Share this invitation")).toBeTruthy();
    expect(screen.queryByText("Invitation invalidated")).toBeNull();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    await press(/^View requests/);
    expect(screen.getAllByLabelText(row("Invitation")).length).toBeGreaterThan(0);
    expect(given.invite).not.toHaveBeenCalled();
    expect(heldOf(records)).toEqual([]);
  });

  it("item 2: asking about A stopped: Try again on the page of devices reads the Host, asks nothing, and the earlier invitation stays offered; Continue checking there asks A", async () => {
    const records = new MemoryRecords();
    holding(records, [
      { operation: A, before: null },
      { operation: B, before: null },
    ]);
    const given = port({}, records);
    given.recover.mockImplementation(async (_hostId: string, operation: string) => {
      if (operation === A) throw new Error("offline");
      return { host_id: HOST, operation, state: "done", issued: issued() };
    });
    await open(given);
    await press(row("Checking invitation result"));
    await press("Continue checking"); // B found made; A, no Host
    await press("Access");
    expect(screen.getByText(/Couldn't read Studio Mac just now/)).toBeTruthy();
    expect(screen.getByLabelText(row("Earlier invitation"))).toBeTruthy();

    given.recover.mockImplementation(async (_hostId: string, operation: string) => ({ host_id: HOST, operation, state: operation === A ? "failed" : "done", issued: operation === A ? null : issued() }));
    const asked = given.recover.mock.calls.length;
    await press("Try again"); // The facts read again
    expect(screen.queryByText(/Couldn't read Studio Mac just now/)).toBeNull();
    expect(given.recover.mock.calls.length).toBe(asked); // Nothing asked by reading
    expect(screen.getByLabelText(row("Earlier invitation"))).toBeTruthy(); // A still not known: still offered
    expect(screen.queryByLabelText("Create invitation")).toBeNull();

    await press(row("Earlier invitation"));
    await press("Continue checking");
    expect(given.recover.mock.calls.slice(asked).map((call) => call[1])).toEqual([A]);
    expect(screen.getByText("Share this invitation")).toBeTruthy(); // B, current as read
    expect(screen.queryByText("Result not confirmed yet")).toBeNull();
    expect(heldOf(records)).toEqual([]);
    expect(given.invite).not.toHaveBeenCalled();
  });
});

describe("a reading begun before an invitation's answer (review of a49ef52e)", () => {
  it("as reported: a background reading reads A, its devices held back; Create invitation pressed, B made; the reading ends: B still offered, no Create invitation, nothing refused", async () => {
    const [G_A, G_B] = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"];
    let current = G_A;
    let release = () => undefined as void;
    let holding = false;
    const given = port();
    given.pairing.mockImplementation(async () => ({ ...view([]), code: { ...view([]).code!, generation: current } }));
    given.devices.mockImplementation(async () => {
      if (holding) {
        holding = false;
        await new Promise<void>((done) => (release = done));
      }
      return [device("d0", "This phone")];
    });
    given.invite.mockImplementation(async (_hostId: string, _operation: string, replaces: string | null) => {
      if (replaces !== current) return { outcome: "refused", code: "pairing_code_changed" };
      current = G_B;
      return { outcome: "done", value: { ...issued(), generation: G_B } };
    });
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());

    holding = true;
    let background: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      background = made.load(); // The page's own reading again, as every few seconds
      await settle();
    });
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText("Share this invitation")).toBeTruthy();
    await act(async () => {
      release();
      await background;
      await settle();
    });
    expect(screen.getByText("Share this invitation")).toBeTruthy();
    expect(screen.queryByText("Invitation invalidated")).toBeNull();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(made.snapshot().code?.generation).toBe(G_B);
  });
});

describe("what an invitation's answer ended stays ended on the page (review of 36e1a1cb)", () => {
  const [G_A, G_B] = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"];

  it("item 2: a request waiting with A, read before B, that reading ending after B's answer, the one after it failing: not offered for review; this computer's own still offered", async () => {
    let current = G_A;
    let release = () => undefined as void;
    let holding = false;
    let readings = 0;
    const local: PairingRequest = { ...request("rl", "This computer's browser"), kind: "local", generation: "local-window" };
    const given = port();
    given.pairing.mockImplementation(async () => {
      readings += 1;
      if (readings === 3) throw new Error("offline"); // The reading after B's answer
      return { ...view([local, ...(current === G_A ? [{ ...request("ra", "Kitchen iPad"), generation: G_A }] : [])]), code: { ...view([]).code!, generation: current } };
    });
    given.devices.mockImplementation(async () => {
      if (holding) {
        holding = false;
        await new Promise<void>((done) => (release = done));
      }
      return [device("d0", "This phone")];
    });
    given.invite.mockImplementation(async () => {
      current = G_B; // A's request ended with it
      return { outcome: "done", value: { ...issued(), generation: G_B } };
    });
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    expect(screen.getByLabelText(pending("Kitchen iPad"))).toBeTruthy();

    holding = true;
    let background: Promise<boolean> = Promise.resolve(true);
    await act(async () => {
      background = made.load(); // Reads A's request; its devices held back
      await settle();
    });
    await press("Invite a device");
    await press("Create invitation");
    await act(async () => {
      release();
      await background;
      await settle();
    });
    await press(/^View requests/);
    expect(screen.getByText(/Couldn't read Studio Mac just now/)).toBeTruthy();
    expect(screen.queryByLabelText(pending("Kitchen iPad"))).toBeNull();
    expect(screen.getByLabelText(row("Local browser request"))).toBeTruthy();
  });

  it("item 1: B read as used before its late answer, the reading after it held: said used, never offered for sharing", async () => {
    let current = G_A;
    let state: "active" | "consumed" = "active";
    let answer = () => undefined as void;
    const answered = new Promise<void>((done) => (answer = done));
    let readings = 0;
    const given = port();
    given.pairing.mockImplementation(async () => {
      readings += 1;
      if (readings === 3) await new Promise<void>(() => undefined); // The reading after B's answer, held
      return { ...view([]), code: { ...view([]).code!, generation: current, state } };
    });
    given.invite.mockImplementation(async () => {
      current = G_B; // Made now; its answer late
      await answered;
      return { outcome: "done", value: { ...issued(), generation: G_B } };
    });
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await press("Invite a device");
    await press("Create invitation");
    state = "consumed"; // A device approved with B
    await act(async () => {
      await made.load(); // Begun after B was asked for, before its answer
      answer();
      await settle();
    });
    expect(screen.getByText("Invitation used")).toBeTruthy();
    expect(screen.queryByText("Share this invitation")).toBeNull();
  });
});

describe("what this device may decide, and a refusal of one change (review of fc60d141)", () => {
  const local: PairingRequest = { ...request("rl", "This computer's browser"), kind: "local", generation: "local-window" };

  it("a request made at the Host's own computer: shown, decided there; no Approve or Reject here; one made with an invitation still approved", async () => {
    const given = port();
    given.pairing.mockResolvedValue(view([local, request("r1", "Studio iPhone")]));
    await open(given);
    await press(row("Local browser request"));
    expect(screen.getByText("Browser request")).toBeTruthy();
    expect(screen.getByText(/Only its owner can approve or decline this local request/)).toBeTruthy();
    expect(screen.queryByLabelText("Codes match · Approve")).toBeNull();
    expect(screen.queryByLabelText("Reject")).toBeNull();
    await press("Access");
    await press(pending("Studio iPhone"));
    await press("Codes match · Approve");
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(given.decides.approve).toHaveBeenCalledWith(expect.objectContaining({ id: "r1" }), expect.anything());
    expect(screen.getByText("Request approved")).toBeTruthy();
  });

  it("an approval refused as not this device's: said on that request, never the whole page; another still approved; once a reading is refused too, P08", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Codes match · Approve");
    expect(screen.getByText(/did not take that decision \(forbidden\)/)).toBeTruthy();
    expect(screen.queryByText("Device management requires permission")).toBeNull();
    expect(screen.queryByText("Recording your decision")).toBeNull();
    await press("Access");
    await press(pending("Kitchen iPad"));
    await press("Codes match · Approve");
    expect(screen.getByText("Request approved")).toBeTruthy();

    await press("View devices");
    given.decides.reject.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    given.pairing.mockRejectedValue(new HostError("forbidden", "This device may not", { status: 403, code: "forbidden" })); // `pair` gone indeed
    await press(pending("Studio iPhone"));
    await press("Reject");
    expect(screen.getByText("Device management requires permission")).toBeTruthy();
  });
});

describe("a request decided on the Host's computer, as last confirmed (review of 1d5ba116, item 2)", () => {
  it("a reading failed since: its page says so (shown as last confirmed, not now), with Try again; still nothing to decide", async () => {
    const local: PairingRequest = { ...request("rl", "This computer's browser"), kind: "local", generation: "local-window" };
    const given = port();
    given.pairing.mockResolvedValue(view([local]));
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await press(row("Local browser request"));
    expect(screen.getByText("Browser request")).toBeTruthy();
    expect(screen.queryByText(/Shown as last confirmed/)).toBeNull();

    given.pairing.mockRejectedValue(new HostError("unreachable", "offline"));
    await act(async () => {
      await made.load(); // The page's own reading again, as every few seconds: no Host
      await settle();
    });
    expect(screen.getByText(/Couldn't read Studio Mac just now/)).toBeTruthy();
    expect(screen.getByText(/Shown as last confirmed/)).toBeTruthy();
    expect(screen.getByLabelText("Try again")).toBeTruthy();
    expect(screen.queryByLabelText("Codes match · Approve")).toBeNull();
    expect(screen.queryByLabelText("Reject")).toBeNull();
  });
});

describe("Remote access from Access (log §110)", () => {
  it("is a row of Access for any paired device, one that may not manage access included", async () => {
    for (const allowed of [true, false]) {
      const onRemote = jest.fn();
      await render(<Page given={port({ allowed })} out={NONE} onRemote={onRemote} />);
      await act(() => settle());
      await fireEvent.press(screen.getByLabelText(/^Remote access, Reach Studio Mac from outside its network/));
      expect(onRemote).toHaveBeenCalledTimes(1);
      screen.unmount();
    }
  });
});
