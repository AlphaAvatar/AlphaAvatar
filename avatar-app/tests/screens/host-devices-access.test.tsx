/**
 * Devices & access of one Host, as pages (Figma Settings — Host — Access, P00–P20, O60–O71), over
 * the real service, the real store of held changes and a stand-in port: what each step says and
 * offers, what pressing sends, and what a page closed and shown again finds (review of 69161a32).
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { useEffect, useMemo, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Shell, type Crumb } from "../../src/components/shell/shell";
import { colors } from "../../src/theme";
import { rowGroupOf } from "../support/screens";
import type { OwnerSession } from "../../src/platform/desktop";
import { TextProvider } from "../../src/i18n";
import { clockTime } from "../../src/components/host/facts";
import { HostError, type CodeOperation, type DeviceView, type IssuedCode, type PairingRequest, type PairingView, type RemoteSetting } from "../../src/protocol";
import { AccessScreen, type AccessFrame, type TextOut } from "../../src/screens/settings/hosts/host/access/devices/AccessScreen";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HeldChanges } from "../../src/services/hosts/host/access/held-changes";
import { HostAccess } from "../../src/services/hosts/host/access/host-access";
import type { AccessPort, Change, RemoteChange, RemoteRead } from "../../src/services/hosts/host/access/ports";
import { AccessSwitch, type SwitchState } from "../../src/services/hosts/host/access/remote/access-switch";
import { settle } from "../support/clock";
import { MemoryRecords } from "../support/stores";
import { useAccess, useSwitch } from "../../src/services/react";
import { zhHans } from "../../src/i18n/messages/zh-Hans";
import { englishShown } from "../support/no-english";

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
    selfId: "d0",
    held: new HeldChanges({ records, lock: runtimeLock(`page-${locks}`) }).scope("entry-1"),
    pairing: jest.fn(async (_signal: AbortSignal): Promise<PairingView | "other_host"> => view([request("r1", "Studio iPhone"), request("r2", "Kitchen iPad")])),
    devices: jest.fn(async (_hostId: string, _signal: AbortSignal): Promise<readonly DeviceView[] | "other_host" | "unverified" | "lapsed"> => [device("d0", "This phone"), device("d1", "Old laptop")]),
    invite: jest.fn(async (_hostId: string, _operation: string, _replaces: string | null, _signal: AbortSignal): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued() })),
    recover: jest.fn(async (_hostId: string, operation: string, _signal: AbortSignal): Promise<CodeOperation | null | "other_host" | "unverified" | "lapsed"> => ({ host_id: HOST, operation, state: "done", issued: issued() })),
    revoke: jest.fn(async (deviceId: string, _hostId: string, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device(deviceId, "Old laptop") })),
    remote: jest.fn(async (_hostId: string, _request: { readonly id: string; readonly baseRevision: number } | null, _signal: AbortSignal): Promise<Change<RemoteRead>> => ({ outcome: "unknown" })),
    changeRemote: null as AccessPort["changeRemote"], // A device reads remote access only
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

/** A device the Host refuses device access (403 on reading it): what it may do is the Host's to say. */
function refusing(): ReturnType<typeof port> {
  return port({ pairing: jest.fn(async (): Promise<PairingView> => Promise.reject(new HostError("forbidden", "This device may not", { status: 403, code: "forbidden" }))) });
}

const NOW = Date.parse("2026-12-08T00:05:00Z");
const still = { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined };
let operations = 0;
const newOperation = () => `b3BlcmF0aW9uLTAwMDAw${String((operations += 1) % 100).padStart(2, "0")}`;
/** As a Host's Settings frames it (HostShell): a view of the page's own has the page as its crumb
 * ("Access", its list), then the view above it when one of the page's own, named for it. */
let path: readonly Crumb[] = [];
const frame = ({ inner, up, parent, home, footer, children }: AccessFrame): ReactNode => {
  const trail = inner === undefined || up === undefined ? [] : [{ label: "Access", onPress: parent === undefined ? up : (home ?? up) }, ...(parent === undefined ? [] : [{ label: parent, onPress: up }])];
  path = trail;
  return (
    <Shell section="settings" location={{ title: "Studio Mac" }} trail={trail} footer={footer}>
      {children}
    </Shell>
  );
};

function Page({ given, out, onReview, made, now = NOW, onConnection, onRemote }: { readonly given: AccessPort; readonly out: TextOut; readonly onReview?: (id: string) => void; readonly made?: HostAccess; readonly now?: number; readonly onConnection?: () => void; readonly onRemote?: (view?: "relay") => void }) {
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

const tap = async (label: string | RegExp) => {
  // The path's page above, Access (its list): shown whole from a tablet up; on a phone only the
  // view above is (Previous), so it is the path's own crumb that is pressed.
  if (label === "Access" && screen.queryAllByLabelText("Access").length === 0) {
    const crumb = path.find((one) => one.label === "Access");
    expect(crumb).toBeTruthy();
    await act(async () => crumb!.onPress());
    await act(() => settle());
    return;
  }
  await fireEvent.press(screen.getByLabelText(label));
  await act(() => settle());
};

/** Back by the view above (a phone's Previous): it must say where it goes, then it goes there. */
const up = async (named: string) => {
  const previous = screen.getAllByRole("link").at(-1)!;
  expect(previous.props.accessibilityLabel).toBe(named);
  await fireEvent.press(previous);
  await act(() => settle());
};

/** Press `label`: a button by its label, else a row by its label (`row`). A request or a device
 * not on the page is reached the way the page offers it (PX): through Pending requests (the one
 * waiting opened directly, several listed) or Paired devices. */
const press = async (label: string | RegExp) => {
  if (screen.queryAllByLabelText(label).length > 0) return tap(label);
  if (typeof label === "string" && screen.queryAllByLabelText(row(label)).length > 0) return tap(row(label));
  // An invitation not settled has its own row in place of Invite a device (it opens its check,
  // as Invite a device did then).
  if (label === "Invite a device" && screen.queryAllByLabelText(row("Invitation not confirmed")).length > 0) return tap(row("Invitation not confirmed"));
  const requestRow = typeof label !== "string" && /^\^(Pending request|Local browser request|待处理的请求|本机浏览器请求), /.test(label.source);
  for (const waiting of ["Pending requests", "待处理的请求"]) {
    if (requestRow && screen.queryAllByLabelText(row(waiting)).length > 0) {
      await tap(row(waiting));
      if (screen.queryAllByLabelText(label).length > 0) await tap(label);
      return;
    }
  }
  if (screen.queryAllByLabelText(row("Paired devices")).length > 0) {
    await tap(row("Paired devices"));
    if (screen.queryAllByLabelText(label).length > 0) return tap(label);
    if (typeof label === "string" && screen.queryAllByLabelText(row(label)).length > 0) return tap(row(label));
  }
  return tap(label);
};

/** Up to Access itself, by the path's crumb, through the views between (a request's list). */
const toAccess = async () => {
  await tap("Access");
  expect(screen.getByText("Devices and invitations")).toBeTruthy(); // The page's list, at once
};

/** The heading of the view shown (its title; the frame's own is the Host's name). */
const heading = () => screen.getAllByRole("header").map((one) => String(one.props.children)).filter((text) => text !== "Studio Mac")[0]!;

/** The path HostShell builds for the view shown: Access, then the view above when it is one of
 * the page's own (on a phone only the last shows, as Previous). */
const crumbs = () => path.map((crumb) => crumb.label);
/** The footer's buttons among `labels`, in the tree's order: what is shown, and what keyboard
 * focus follows. */
const buttonOrder = (labels: readonly string[]) => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string).filter((label) => labels.includes(label));


describe("Devices & access of a Host", () => {
  it("PX (Figma 5948:79425): the requests waiting, inviting, and the devices paired, each a row of its own; the devices on a page of their own (P7)", async () => {
    await open(port());
    expect(screen.getByRole("header", { name: "Access" })).toBeTruthy();
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
    // One panel, a hairline between each two rows shown (none for a row not shown).
    expect(rowGroupOf(screen.getByLabelText(row("Pending requests")))).toEqual({
      rows: ["Pending requests, 2 invitation requests to review", "Invite a device, Create a private link or QR code.", "Paired devices, Review access or revoke a device."],
      hairlines: 2,
    });
    expect(screen.queryByLabelText(row("This device"))).toBeNull(); // On Paired devices
    expect(screen.queryByLabelText("Create invitation")).toBeNull(); // Nothing is created yet
    expect(screen.queryByLabelText("Invite a device")).toBeNull(); // No buttons of its own: each row is its way on

    await press(row("Paired devices"));
    expect(screen.getByRole("header", { name: "Paired devices" })).toBeTruthy();
    expect(screen.getByText(/^Current access · Read from Studio Mac at /)).toBeTruthy();
    expect(screen.getByLabelText(row("This device"))).toBeTruthy();
    expect(screen.getByLabelText(/^Old laptop, Use Avatar · Manage this Host · Manage other devices · Last authenticated/)).toBeTruthy(); // Figma's permission names, Use Avatar first
    expect(screen.queryByLabelText(row("This phone"))).toBeNull();
    await tap("Access");
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
  });

  it("in Settings: no Back of its own; a view of its own goes up by the path's crumb, never a footer Back", async () => {
    await open(port());
    expect(screen.queryByLabelText("Back")).toBeNull();
    await press("Invite a device");
    for (const back of ["Back", "Back to devices"]) expect(screen.queryByLabelText(back)).toBeNull();
    expect(screen.getByLabelText("Access")).toBeTruthy(); // The path: Access › Invite a device

    await render(<Page given={refusing()} out={NONE} />);
    await act(() => settle());
    expect(screen.getByText("Device management requires permission")).toBeTruthy();
    expect(screen.queryByLabelText("Back to Overview")).toBeNull();
  });

  it("the path in a view: Access returns to the list, the view above is named for it and returns there; nothing sent: a request, an invitation not known, a device's revocation not known", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    await open(given);
    const sent = () => [given.invite, given.recover, given.revoke, given.decides.approve, given.decides.reject, given.decides.decision].map((call) => call.mock.calls.length);
    await press(pending("Studio iPhone"));
    let before = sent();
    expect(crumbs()).toEqual(["Access", "Pending requests"]); // Its caller: several waiting
    await up("Pending requests");
    expect(screen.getByRole("header", { name: "Pending requests" })).toBeTruthy();
    expect(crumbs()).toEqual(["Access"]);
    await toAccess();
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
    expect(sent()).toEqual(before);

    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy(); // Figma 6064:132026
    before = sent();
    await press("Access");
    expect(sent()).toEqual(before); // Not asked about, not made again
    expect(screen.getByLabelText(row("Invitation not confirmed"))).toBeTruthy(); // Its way back

    await press(row("Old laptop"));
    await press("Revoke access");
    await press("Revoke access");
    before = sent();
    expect(crumbs()).toEqual(["Access", "Paired devices"]);
    await press("Access");
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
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
    // Figma P2: the QR code, the invitation code, then Copy (the main one) and Share, then the
    // requests: none among the page's footer actions.
    expect(shownOrder(["qr-code", "Invitation code", "Copy invitation", "Share", "View requests, 2 waiting for approval"])).toEqual(["qr-code", "Invitation code", "Copy invitation", "Share", "View requests, 2 waiting for approval"]);
    expect(screen.queryByText(invitation("https://192.168.1.20:8091"))).toBeNull(); // Handed on by Copy or Share: no link besides

    const invitationTitle = heading();
    await press(/^View requests/); // Two waiting: the list
    expect(crumbs()).toEqual(["Access", invitationTitle]);
    await press(pending("Studio iPhone"));
    // Stage 5 internal review, finding 3: Back returns to the view each was opened from: the
    // request to the list, the list to the invitation (not Access); nothing sent.
    const asked = given.decides.approve.mock.calls.length;
    await up("Pending requests");
    expect(screen.getByRole("header", { name: "Pending requests" })).toBeTruthy();
    await up(invitationTitle); // Named for the invitation, and back to it
    expect(screen.getByLabelText(/^View requests/)).toBeTruthy(); // The invitation again
    expect(given.decides.approve.mock.calls.length).toBe(asked);
    await press(/^View requests/);
    await press(pending("Studio iPhone"));
    // Figma P3: the code compared, the exact grants, the name only the request's claim.
    expect(screen.getByText("Allow Studio iPhone?")).toBeTruthy();
    expect(screen.getByLabelText("Comparison code, 714 206")).toBeTruthy();
    expect(screen.getByLabelText("Requested access, Manage this Host\nFor Studio Mac")).toBeTruthy();
    expect(screen.getByLabelText(/^Request details/)).toBeTruthy();
    const decide = screen.getByLabelText("Approve").parent!;
    expect(within(decide).queryByLabelText(/^Request details/)).toBeNull();
    await toAccess();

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

  it("P03: approving sends exactly the grants shown as requested (Figma P3: manage, pair)", async () => {
    const given = port();
    given.pairing.mockResolvedValue(view([{ ...request("r1", "Studio iPhone"), scopes: ["manage", "pair"] }]));
    await open(given);
    await press(pending("Studio iPhone"));
    const shown = screen.getByLabelText(/^Requested access, /).props.accessibilityLabel as string;
    expect(shown).toBe("Requested access, Manage this Host · Manage other devices\nFor Studio Mac");
    await press("Approve");
    const sent = given.decides.approve.mock.calls[0]![0].scopes;
    const names: Record<string, string> = { manage: "Manage this Host", pair: "Manage other devices" };
    expect(`Requested access, ${sent.map((scope) => names[scope]).join(" · ")}\nFor Studio Mac`).toBe(shown);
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
    expect(screen.getByText("Allow Studio iPhone?")).toBeTruthy();
    await press(/^Request details/);
    expect(crumbs()).toEqual(["Access", "Allow Studio iPhone?"]); // The request it details, named
    await up("Allow Studio iPhone?");
    expect(screen.getByText("Allow Studio iPhone?")).toBeTruthy();
    expect(crumbs()).toEqual(["Access", "Pending requests"]);
    await toAccess();
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
    expect(given.decides.approve).not.toHaveBeenCalled();
  });

  it("PX 6064:132006: a decision not known comes first, its row the way to its check (6064:132011); shown as last confirmed: only Try again", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await press(pending("Studio iPhone"));
    await press("Approve");
    await toAccess();
    const rows = rowGroupOf(screen.getByLabelText(row("Decision not confirmed"))).rows;
    expect(rows[0]).toBe("Decision not confirmed, Check before reviewing another request."); // Not settled first
    expect(screen.queryByLabelText("Continue checking")).toBeNull(); // No action of the list's own
    await press(row("Decision not confirmed"));
    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...request("r1", "Studio iPhone"), state: "approved" }, device: device("d2", "Studio iPhone") });
    await press("Check decision");
    expect(given.decides.approve).toHaveBeenCalledTimes(1); // Checked, never decided again
    expect(screen.getByText("Request approved")).toBeTruthy();

    await press("Done");
    given.pairing.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await made.load();
    });
    expect(fill("Try again")).toBe(colors.primary);
    expect(screen.queryByLabelText("Invite a device")).toBeNull();
  });

  it("in Chinese: the list, the paired devices, the form and the approval show no English the Chinese says otherwise", async () => {
    const words = zhHans.access;
    const crumbs = ["Access"]; // This harness's path (Page), in English as its other tests read it
    await render(
      <TextProvider language="zh-Hans" system="zh-Hans">
        <Page given={port()} out={NONE} />
      </TextProvider>,
    );
    await act(() => settle());
    expect(englishShown(crumbs)).toEqual([]);
    await press(row(words.home.devices));
    expect(englishShown(crumbs)).toEqual([]);
    await tap("Access");
    await press(words.home.invite);
    expect(englishShown(crumbs)).toEqual([]);
    await press(words.form.cancel);
    await press(new RegExp(`^${words.home.pending}, Studio iPhone`));
    expect(englishShown(crumbs)).toEqual([]);
  });

  it("P08: a device the Host refuses device access (its reading, never what this device saved) is told so, and offered nothing it cannot do", async () => {
    const given = refusing();
    await open(given);
    expect(screen.getByText("Device management requires permission")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    expect(given.invite).not.toHaveBeenCalled();
  });

  it("P00–P02: an invitation made, its QR code, copied where the platform can; the link said only where it can't be handed on", async () => {
    const copy = jest.fn(async (_text: string) => "copied" as const);
    const given = port();
    await open(given, { copy, share: null });
    await press("Invite a device");
    expect(screen.getByText("Invite a device")).toBeTruthy();
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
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
    // Review of f3518692, P3: this one request refused, nothing created; never the whole page's
    // "may not manage" from one refusal.
    expect(screen.getByText("Studio Mac refused this request from this device. No invitation was created.")).toBeTruthy();
    expect(screen.queryByText("Device management requires permission")).toBeNull();
    expect(screen.queryByText(/can no longer manage/)).toBeNull();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    await press("Review permissions"); // P11
    expect(given.invite).toHaveBeenCalledTimes(1); // Nothing sent by opening the form
    expect(screen.getByLabelText("Create invitation")).toBeTruthy();
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();

    // One shown: Invite a device on the list opens the form, never the invitation over again.
    await press(/^View requests/);
    expect(screen.getByLabelText(row("View invitation"))).toBeTruthy();
    await press("Invite a device");
    expect(screen.getByLabelText("Create invitation")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(2);
    await press("Cancel");
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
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
    await press(row("New invitation")); // Figma P6: reviewed before it is made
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
    expect(screen.getByText("Allow Studio iPhone?")).toBeTruthy();
    expect(screen.getByText("714 206")).toBeTruthy();
    await press("Approve");
    expect(given.decides.approve).toHaveBeenCalledWith(expect.objectContaining({ id: "r1", comparison_code: "714206" }), expect.anything());
    expect(screen.getByText("Request approved")).toBeTruthy();
  });

  it("O71: an approval's result not known; another request can be seen, not decided", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Approve");
    expect(screen.getByText("Decision not confirmed")).toBeTruthy();
    await press("Access");
    await press(pending("Kitchen iPad"));
    expect(screen.getByText(/An earlier decision isn't confirmed yet/)).toBeTruthy();
    expect(screen.queryByLabelText("Approve")).toBeNull();
    expect(screen.queryByLabelText("Decline")).toBeNull();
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

  it("this computer's owner: a request reviewed on the window's request page; This computer opens Access on this Mac, no Remote connections of a remote Host", async () => {
    const onReview = jest.fn();
    const onRemote = jest.fn();
    await render(<Page given={port({ kind: "owner", selfId: null, decides: null })} out={NONE} onReview={onReview} onRemote={onRemote} />);
    await act(() => settle());
    await press(pending("Studio iPhone"));
    expect(onReview).toHaveBeenCalledWith("r1");
    await toAccess();
    expect(screen.getByLabelText("This computer, Nearby devices, remote access and relay service.")).toBeTruthy();
    expect(screen.queryByText("Remote connections")).toBeNull();
    await press(row("This computer"));
    expect(onRemote).toHaveBeenCalledWith();
  });

  it("review of 69161a32, item 2: approve A, its answer lost, the page closed and opened again: A still checked, B only viewed", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const page = await open(given);
    await press(pending("Studio iPhone"));
    await press("Approve");
    expect(screen.getByText("Decision not confirmed")).toBeTruthy();
    await page.rerender(<View />); // Close: the page and its service gone
    await act(() => settle());
    expect(screen.queryByText("Decision not confirmed")).toBeNull();

    await page.rerender(<Page given={given} out={NONE} />); // Back: a new page and service, the same Host's held changes
    await act(() => settle());
    await press(pending("Kitchen iPad"));
    expect(screen.getByText(/An earlier decision isn't confirmed yet/)).toBeTruthy();
    expect(screen.queryByLabelText("Approve")).toBeNull();
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    await toAccess();
    await press(row("Decision not confirmed")); // PX's way back to the result not known yet
    expect(screen.getByText("Decision not confirmed")).toBeTruthy();
    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...request("r1", "Studio iPhone"), state: "approved" }, device: device("d2", "Studio iPhone") });
    await press("Check decision");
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
    expect(buttonOrder(["Continue checking", "Request removal again…"])).toEqual(["Continue checking", "Request removal again…"]); // A task: its main action first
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
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    await press("Check invitation");
    expect(given.recover.mock.calls[0]![1]).toBe(given.invite.mock.calls[0]![1]); // Asked about, by its operation
    expect(given.invite).toHaveBeenCalledTimes(1); // Never made again
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
  });

  it("review of 69161a32, item 5: a read failing after one that worked: kept as last confirmed, never as current; current again once read", async () => {
    const given = port({ kind: "owner", selfId: null, decides: null });
    const access = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={access} />);
    await act(() => settle());
    await press(row("Paired devices"));
    expect(screen.queryByText(/not confirmed now/)).toBeNull();

    given.pairing.mockRejectedValueOnce(new Error("No answer from the Host"));
    await act(async () => {
      await access.load();
    });
    // The devices as last confirmed, with when, never as current; reading again offered.
    expect(screen.getByText(/Shown as last confirmed at .*: not confirmed now/)).toBeTruthy();
    expect(screen.getByLabelText(row("Old laptop"))).toBeTruthy();
    expect(screen.getByLabelText("Try again")).toBeTruthy();
    await press("Access");
    expect(screen.getByText(/Shown as last confirmed at .*: not confirmed now/)).toBeTruthy();
    await press(row("Paired devices"));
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
    await press(row("Paired devices"));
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
    await press(row("Paired devices"));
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
    await press("Check invitation");
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy();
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
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
  });

  it("item 2: its recovery answered by another Host: kept, said so, checked again", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    given.recover.mockResolvedValueOnce("other_host");
    await open(given);
    await press("Invite a device");
    await press("Create invitation");
    await press("Check invitation");
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy();
    expect(screen.getByText(/A different Host answered instead of Studio Mac. This invitation is kept/)).toBeTruthy();
    await press("Check invitation");
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
  });

  it("item 3: a finished change not cleared on this device: said so, tried again by itself, and when asked", async () => {
    const records = new MemoryRecords();
    const given = port({}, records);
    const access = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={access} />);
    await act(() => settle());
    records.faults.fail("set", 2, { skip: 1 }); // Approved; letting its record go fails twice
    await press(pending("Studio iPhone"));
    await press("Approve");
    expect(screen.getByText("Request approved")).toBeTruthy();
    await press("Done");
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
    await press(row("Invitation not confirmed")); // B, the one asked for last
    await press("Check invitation");
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy(); // B, not offered before it is confirmed
    expect(screen.getByText(/Couldn't read Studio Mac just now/)).toBeTruthy();
    expect(screen.getByText("Result not confirmed yet")).toBeTruthy(); // A, beside it
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    expect(kept()).toEqual([A, B]);

    given.recover.mockImplementation(async (_hostId: string, operation: string) => ({ host_id: HOST, operation, state: operation === A ? "failed" : "done", issued: operation === A ? null : issued() }));
    const asked = given.recover.mock.calls.length;
    await press("Check invitation");
    expect(given.recover.mock.calls.slice(asked).map((call) => call[1])).toEqual([A]); // A asked; B known made, read
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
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
    await press(row("Invitation not confirmed"));
    await press("Check invitation");
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
    expect(screen.queryByText("Invitation invalidated")).toBeNull();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    await press(/^View requests/);
    expect(screen.getAllByLabelText(row("View invitation")).length).toBeGreaterThan(0);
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
    await press(row("Invitation not confirmed"));
    await press("Check invitation"); // B found made; A, no Host
    await press("Access");
    expect(screen.getByText(/Couldn't read Studio Mac just now/)).toBeTruthy();
    expect(screen.getByLabelText(row("Invitation not confirmed"))).toBeTruthy();

    given.recover.mockImplementation(async (_hostId: string, operation: string) => ({ host_id: HOST, operation, state: operation === A ? "failed" : "done", issued: operation === A ? null : issued() }));
    const asked = given.recover.mock.calls.length;
    await press("Try again"); // The facts read again
    expect(screen.queryByText(/Couldn't read Studio Mac just now/)).toBeNull();
    expect(given.recover.mock.calls.length).toBe(asked); // Nothing asked by reading
    expect(screen.getByLabelText(row("Invitation not confirmed"))).toBeTruthy(); // A still not known: still offered
    expect(screen.queryByLabelText("Create invitation")).toBeNull();

    await press(row("Invitation not confirmed"));
    await press("Check invitation");
    expect(given.recover.mock.calls.slice(asked).map((call) => call[1])).toEqual([A]);
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy(); // B, current as read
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
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
    await act(async () => {
      release();
      await background;
      await settle();
    });
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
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
    // Two waiting (this computer's browser's, and Kitchen iPad's with A): their list.
    await press(row("Pending requests"));
    expect(screen.getByLabelText(pending("Kitchen iPad"))).toBeTruthy();
    await tap("Access");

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
    // Only this computer's browser's still waiting: View requests opens it, decided there.
    await press(/^View requests/);
    expect(screen.getByText(/Couldn't read Studio Mac just now/)).toBeTruthy();
    expect(screen.queryByLabelText(pending("Kitchen iPad"))).toBeNull();
    expect(screen.getByText(/This computer's browser/)).toBeTruthy();
    expect(screen.queryByLabelText("Approve")).toBeNull();
    await toAccess();
    expect(screen.getByLabelText("Pending requests, 1 invitation request to review")).toBeTruthy();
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
    expect(screen.queryByText("Connect to Studio Mac")).toBeNull();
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
    expect(screen.queryByLabelText("Approve")).toBeNull();
    expect(screen.queryByLabelText("Decline")).toBeNull();
    await press("Access");
    await press(pending("Studio iPhone"));
    await press("Approve");
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(given.decides.approve).toHaveBeenCalledWith(expect.objectContaining({ id: "r1" }), expect.anything());
    expect(screen.getByText("Request approved")).toBeTruthy();
  });

  it("an approval refused as not this device's: said on that request, never the whole page; another still approved; once a reading is refused too, P08", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Approve");
    expect(screen.getByText(/Studio Mac refused this decision from this device\. Nothing was approved or declined\./)).toBeTruthy(); // This decision refused, nothing more said
    expect(screen.queryByText(/can no longer manage/)).toBeNull();
    expect(screen.queryByText("Device management requires permission")).toBeNull();
    expect(screen.queryByText("Recording your decision")).toBeNull();
    await press("Access");
    await press(pending("Kitchen iPad"));
    await press("Approve");
    expect(screen.getByText("Request approved")).toBeTruthy();

    await press("Done");
    given.decides.reject.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    given.pairing.mockRejectedValue(new HostError("forbidden", "This device may not", { status: 403, code: "forbidden" })); // `pair` gone indeed
    await press(pending("Studio iPhone"));
    await press("Decline");
    expect(screen.getByText("Device management requires permission")).toBeTruthy();
  });
});

describe("a revocation refused as not this device's (review of f3518692, P3)", () => {
  it("says that request was refused and nothing revoked, never that this device can no longer manage devices", async () => {
    const given = port();
    given.revoke.mockResolvedValueOnce({ outcome: "refused", code: "forbidden" });
    await open(given);
    await press(row("Old laptop"));
    await press("Revoke access");
    await press("Revoke access");
    expect(screen.getByText("Studio Mac refused this request from this device. Nothing was revoked.")).toBeTruthy();
    expect(screen.queryByText(/can no longer manage/)).toBeNull();
    expect(screen.queryByText("Device management requires permission")).toBeNull();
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
    expect(screen.queryByLabelText("Approve")).toBeNull();
    expect(screen.queryByLabelText("Decline")).toBeNull();
  });

  it("review of 171becca (the handoff's §8): a reading failed since offers no decision, revocation or invitation over what it last showed; an expired request no decision", async () => {
    const given = port();
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    expect(screen.getByLabelText(row("Invite a device"))).toBeTruthy();
    given.pairing.mockRejectedValue(new HostError("unreachable", "offline"));
    await act(async () => {
      await made.load();
      await settle();
    });
    expect(screen.queryByLabelText(row("Invite a device"))).toBeNull(); // Not over a failed reading
    await press(row("Pending requests"));
    await press(pending("Studio iPhone"));
    expect(screen.queryByLabelText("Approve")).toBeNull();
    expect(screen.queryByLabelText("Decline")).toBeNull();

  });

  it.each([
    ["the invitation form", async () => {
      await press("Invite a device");
      expect(screen.getByLabelText("Create invitation")).toBeTruthy();
    }, "Create invitation"],
    ["a revocation being confirmed", async () => {
      await press(row("Old laptop"));
      await press("Revoke access");
      expect(screen.getByRole("header", { name: "Revoke this device's access?" })).toBeTruthy();
    }, "Revoke access"],
  ] as const)("review of ad7a96fc: %s open, then a reading fails: it can no longer send; Try again says the reading until the Host answers, then it sends once", async (_, open, submit) => {
    const given = port();
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await open();
    let answered!: (read: PairingView) => void;
    const answer = new Promise<PairingView>((done) => (answered = done));
    given.pairing.mockRejectedValueOnce(new HostError("unreachable", "offline")).mockImplementationOnce(() => answer);
    await act(async () => {
      await made.load();
      await settle();
    });
    expect(screen.queryByLabelText(submit)).toBeNull(); // Nothing to send from what was last shown
    expect(screen.getByText(/^Couldn't read Studio Mac just now \(no answer\)\./)).toBeTruthy();
    await press("Try again");
    expect(screen.getAllByText(/Reading|Checking/).length).toBeGreaterThan(0); // Said as a reading, nothing to act on
    expect(screen.queryByLabelText(submit)).toBeNull();
    expect(given.invite).not.toHaveBeenCalled();
    expect(given.revoke).not.toHaveBeenCalled();
    await act(async () => {
      answered(view([request("r1", "Studio iPhone"), request("r2", "Kitchen iPad")]));
      await settle();
    });
    await press(submit); // Read now: the same form or confirmation sends, once
    expect(given.invite.mock.calls.length + given.revoke.mock.calls.length).toBe(1);
  });

  it("review of 171becca (the handoff's §8): a request that expires while it is shown offers no decision any longer", async () => {
    const soon = { ...request("r9", "Old tablet"), expires_at: "2026-12-08T00:06:00Z" };
    const given = port();
    given.pairing.mockResolvedValue(view([soon]));
    const made = new HostAccess(given, { clock: still, newOperation });
    const page = await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await press(row("Pending requests")); // One request: opened at once
    expect(screen.getByLabelText("Approve")).toBeTruthy();
    await page.rerender(<Page given={given} out={NONE} made={made} now={NOW + 120_000} />);
    expect(screen.queryByLabelText("Approve")).toBeNull();
    expect(screen.queryByLabelText("Decline")).toBeNull();
  });

  it("review of 171becca (the handoff's §8, state 6): the Host refusing this device's credential says its access is revoked, shows nothing it managed, and goes on to the Hosts", async () => {
    const given = port();
    const made = new HostAccess(given, { clock: still, newOperation });
    const onHosts = jest.fn();
    const shown = () => (
      <TextProvider language="en" system="en">
        <AccessScreen state={made.snapshot()} access={made} host="Studio Mac" now={NOW} out={NONE} frame={frame} onHosts={onHosts} />
      </TextProvider>
    );
    await act(async () => {
      await made.load();
      await settle();
    });
    const page = await render(shown());
    expect(screen.getByLabelText(row("Paired devices"))).toBeTruthy();
    given.pairing.mockRejectedValue(new HostError("unauthorized", "This device's credential was refused", { status: 401, code: "unauthorized" }));
    await act(async () => {
      await made.load();
      await settle();
    });
    expect(made.snapshot()).toMatchObject({ load: "revoked", requests: [], devices: [] });
    await page.rerender(shown());
    expect(screen.getAllByRole("header", { name: "This device no longer has access" }).length).toBeGreaterThan(0);
    for (const gone of ["Paired devices", "Invite a device", "Pending requests"]) expect(screen.queryByLabelText(row(gone))).toBeNull();
    await press("View Hosts");
    expect(onHosts).toHaveBeenCalledTimes(1);
  });
});

describe("invitations and approvals as the design draws them (stage 5 ③; Figma P1–P6, PC, PI, 6064)", () => {
  /** A step held until released: what the page says while it lasts. */
  function held<T>() {
    let release!: (value: T) => void;
    const promise = new Promise<T>((done) => (release = done));
    return { promise, release };
  }

  it("P2 → PC → P2: copied said on a page of its own (copying grants nothing), Show code back to the code; nothing made again", async () => {
    const given = port();
    await open(given, { copy: jest.fn(async () => "copied" as const), share: null });
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
    expect(screen.getByText("On the other device, choose Scan an invitation or open the private link.")).toBeTruthy();
    expect(screen.getByLabelText(/^Invitation code, ABCD2345 · Expires in \d+:\d\d\sReview the request before granting access\.$/)).toBeTruthy();
    await press("Copy invitation");
    expect(screen.getByText("Invitation copied")).toBeTruthy();
    expect(screen.getByText("Send the link privately. Check that both devices show the same comparison code before approving.")).toBeTruthy();
    expect(screen.getByText("Copying the invitation grants no access.")).toBeTruthy();
    expect(screen.queryByTestId("qr-code")).toBeNull();
    await press("Show code");
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
    expect(screen.getByTestId("qr-code")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(1);
  });

  const LOCAL: PairingRequest = { ...request("rl", "This computer's browser"), kind: "local", generation: "local-window" };
  it.each([
    ["the one waiting", [request("r1", "Studio iPhone")]],
    ["one decided at the Host's computer", [LOCAL]],
    ["several", [request("r1", "Studio iPhone"), request("r2", "Kitchen iPad")]],
  ] as const)("View requests, as Access's Pending requests (%s): that one itself (one decided at the Host's computer said so there, nothing to decide), several their list", async (_case, waiting) => {
    const given = port();
    given.pairing.mockResolvedValue(view([...waiting]));
    await open(given);
    await press("Invite a device");
    await press("Create invitation");
    await press(`View requests, ${waiting.length} waiting for approval`);
    if (waiting.length > 1) {
      expect(screen.getByRole("header", { name: "Pending requests" })).toBeTruthy();
      expect(screen.getByLabelText(pending("Kitchen iPad"))).toBeTruthy();
    } else if (waiting[0]!.kind === "local") {
      expect(screen.getByText(/This computer's browser/)).toBeTruthy();
      expect(screen.queryByLabelText("Approve")).toBeNull();
    } else {
      expect(screen.getByText("Allow Studio iPhone?")).toBeTruthy();
    }
  });

  it("P3 in one card (the code above it): the grants asked for and the request's details; Approve the main action, Decline beside it", async () => {
    await open(port());
    await press(pending("Studio iPhone"));
    expect(screen.getByText("Compare the code with Studio iPhone. If you don’t recognize this request or the codes differ, decline it.")).toBeTruthy();
    expect(rowGroupOf(screen.getByLabelText(/^Request details, /))).toEqual({ rows: ["Requested access, Manage this Host\nFor Studio Mac", "Request details, View request ID and device information"], hairlines: 1 });
    expect(fill("Approve")).toBe(colors.primary);
    expect(fill("Decline")).not.toBe(colors.primary);
  });

  it("P13: a decision being recorded says so (its device, its Host), busy, nothing to press; nothing decided twice; then P4, Done back to the list", async () => {
    const given = port();
    const answer = held<Change<DeviceView>>();
    given.decides.approve.mockImplementationOnce(() => answer.promise);
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Approve");
    expect(screen.getByText("Recording your decision")).toBeTruthy();
    expect(screen.getByLabelText("Your decision, Approve Studio iPhone\nStudio Mac · Waiting for confirmation")).toBeTruthy();
    expect(screen.getByLabelText("Recording…").props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    expect(screen.queryByLabelText("Approve")).toBeNull();
    expect(screen.queryByLabelText("Decline")).toBeNull();
    await act(async () => {
      answer.release({ outcome: "done", value: device("d2", "Studio iPhone") });
      await settle();
    });
    expect(screen.getByText("Request approved")).toBeTruthy();
    expect(screen.getByText("This request was approved. Check Paired devices for current access.")).toBeTruthy();
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    await press("Done");
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
  });

  it("6064:132011/132016: a decision not confirmed is read by its request while Checking… shows, never approved or declined again", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    const reading = held<{ host_id: string; request: PairingRequest; device: DeviceView | null }>();
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Approve");
    expect(screen.getByText("Decision not confirmed")).toBeTruthy();
    expect(screen.getByLabelText("Original request, Studio iPhone · Result unknown\nNo decision will be sent again.")).toBeTruthy();
    given.decides.decision.mockImplementationOnce(() => reading.promise);
    await press("Check decision");
    expect(screen.getByText("Checking the decision")).toBeTruthy();
    expect(screen.getByLabelText("Checking…").props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => {
      reading.release({ host_id: HOST, request: { ...request("r1", "Studio iPhone"), state: "rejected" }, device: null });
      await settle();
    });
    expect(screen.getByText("Request declined")).toBeTruthy();
    expect(given.decides.approve).toHaveBeenCalledTimes(1);
    expect(given.decides.reject).not.toHaveBeenCalled();
  });

  it("6064:132026/132031: an invitation not confirmed is looked up by its operation while Checking… shows; sharing paused, nothing created", async () => {
    const given = port();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    const reading = held<CodeOperation | null>();
    await open(given, { copy: jest.fn(async () => "copied" as const), share: null });
    await press("Invite a device");
    await press("Create invitation");
    expect(screen.getByLabelText("Invitation, Sharing paused\nNo new invitation will be created.")).toBeTruthy();
    expect(screen.queryByLabelText("Copy invitation")).toBeNull();
    given.recover.mockImplementationOnce(() => reading.promise);
    await press("Check invitation");
    expect(screen.getByText("Checking the invitation")).toBeTruthy();
    expect(screen.getByText("Looking up the original operation. We won’t create another invitation.")).toBeTruthy();
    await act(async () => {
      reading.release({ host_id: HOST, operation: given.invite.mock.calls[0]![1], state: "done", issued: issued() });
      await settle();
    });
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(1);
  });

  it("P5: declined, said of that device; a new invitation reviewed first (nothing made by the row); Done back to the list", async () => {
    const given = port();
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Decline");
    expect(given.decides.reject).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Request declined")).toBeTruthy();
    expect(screen.getByText("Studio iPhone wasn’t granted access. Create a new invitation if you meant to pair it.")).toBeTruthy();
    await press(row("Invite a device"));
    expect(screen.getByLabelText("Create invitation")).toBeTruthy();
    expect(given.invite).not.toHaveBeenCalled();
    await press("Cancel");
    await press(pending("Studio iPhone"));
    await press("Done");
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
  });

  it("P1: what is made, for which Host, its expiry the Host's; what making it ends said before; Cancel makes nothing", async () => {
    const given = port();
    await open(given);
    await press("Invite a device");
    expect(screen.getByText("Share the invitation privately. You’ll approve the request after comparing codes.")).toBeTruthy();
    expect(screen.getByLabelText("Device, Studio Mac\nThis invitation is for Studio Mac only.")).toBeTruthy();
    expect(screen.getByLabelText("Expires in, 10 minutes\nSet by Studio Mac")).toBeTruthy();
    expect(screen.getByText("Creating a new invitation ends the current one and its pending requests. Approved devices keep access.")).toBeTruthy();
    await press("Cancel");
    expect(given.invite).not.toHaveBeenCalled();
  });

  describe("PI: no address to share yet, devices on this network allowed from here by this computer's owner; read only on a device", () => {
    const SETTING = { nearby: false, outside: false, relay: false, revision: 1, request_id: null, changed_at: null };
    const read = Date.parse("2026-12-08T00:04:00Z");
    function NearbyPage({ given, nearby }: { readonly given: AccessPort; readonly nearby: { state: SwitchState; allow: () => void; check: () => void; reload: () => void } }) {
      const access = useMemo(() => new HostAccess(given, { clock: still, newOperation }), [given]);
      const state = useAccess(access);
      return <AccessScreen state={state} access={access} host="Studio Mac" now={NOW} out={NONE} frame={frame} nearby={nearby} />;
    }
    const invite = () => jest.fn(async (): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued("https://127.0.0.1:8091") }));
    const loopback = () => port({ kind: "owner", selfId: null, decides: null, invite: invite() });
    async function shown(change: SwitchState["change"], nearby = false, calls = { allow: jest.fn(), check: jest.fn(), reload: jest.fn() }, given = loopback()) {
      const state = { setting: { ...SETTING, nearby }, status: null, readAt: read, stale: false, readOrder: 1, read: "ready", change } as unknown as SwitchState;
      await render(<NearbyPage given={given} nearby={{ state, ...calls }} />);
      await act(() => settle());
      await press("Invite a device");
      await press("Create invitation");
      return { given, calls };
    }
    const at = clockTime(read);

    it("a device (whatever it holds): off, read when; nothing offered to change it, remote access being the Host's own user's to change", async () => {
      const { calls } = await shown({ step: "idle" }, false, undefined, port({ invite: invite() }));
      expect(screen.getByText("No address to share yet")).toBeTruthy();
      expect(screen.getByLabelText(`Nearby devices, Off\nStudio Mac · Read at ${at}`)).toBeTruthy();
      expect(screen.queryByLabelText("Allow nearby devices")).toBeNull();
      expect(calls.allow).not.toHaveBeenCalled();
    });

    it("PI, PIc: off, read when; Allow asks first on a page of its own (Figma 5989:117492); Cancel and the path's Back return to PI, nothing sent; only its Allow sends", async () => {
      const { calls } = await shown({ step: "idle" });
      expect(screen.getByText("No address to share yet")).toBeTruthy();
      expect(screen.getByLabelText(`Nearby devices, Off\nStudio Mac · Read at ${at}`)).toBeTruthy();
      for (const leave of ["Cancel", "No address to share yet"]) {
        await press("Allow nearby devices");
        expect(screen.getByRole("header", { name: "Allow nearby devices?" })).toBeTruthy(); // A page, not a dialog over PI
        expect(buttonOrder(["Cancel", "Allow"])).toEqual(["Cancel", "Allow"]); // Opening a way in: Cancel first
        expect(screen.queryByRole("header", { name: "No address to share yet" })).toBeNull();
        expect(crumbs()).toEqual(["Access", "No address to share yet"]); // Back named for PI
        expect(screen.getByText("Studio Mac will share its name and address on this network. Finding it grants no access.")).toBeTruthy();
        expect(screen.getByText("Check the code and confirm each pairing request on Studio Mac.")).toBeTruthy();
        if (leave === "Cancel") await press(leave);
        else await up(leave);
        expect(screen.getByRole("header", { name: "No address to share yet" })).toBeTruthy(); // Back to PI, never to Access
        expect(calls.allow).not.toHaveBeenCalled();
      }
      await press("Allow nearby devices");
      await press("Allow");
      expect(calls.allow).toHaveBeenCalledTimes(1);
    });

    it("PIw, PIy: saving busy; allowed by the change's answer (no reading since), Create invitation opens the form, which alone makes one", async () => {
      await shown({ step: "sending", what: "nearby", on: true });
      expect(screen.getByText("Allowing nearby devices")).toBeTruthy();
      expect(screen.getByLabelText("Saving…").props.accessibilityState).toMatchObject({ busy: true });
      const { given } = await shown({ step: "done", what: "nearby", on: true, after: 1 }); // No reading begun since
      expect(screen.getByText("Ready to invite")).toBeTruthy();
      expect(screen.getByLabelText("Nearby devices, Allowed\nStudio Mac · Confirmed")).toBeTruthy(); // The answer's: no reading time
      await press("Create invitation");
      expect(screen.getByLabelText("Device, Studio Mac\nThis invitation is for Studio Mac only.")).toBeTruthy(); // The form
      expect(given.invite).toHaveBeenCalledTimes(1);
      await press("Create invitation");
      expect(given.invite).toHaveBeenCalledTimes(2);
    });

    it("PIu, PIq: a change not confirmed, its last known setting said as possibly out of date; checked by its request, Checking… while it is", async () => {
      const { calls } = await shown({ step: "unknown", held: {} as never, checking: false, unread: false });
      expect(screen.getByText("Change not confirmed")).toBeTruthy();
      expect(screen.getByLabelText(`Nearby devices, Last known setting · Off\nStudio Mac · ${at} · May be out of date`)).toBeTruthy();
      await press("Check original change");
      expect(calls.check).toHaveBeenCalledTimes(1);
      await shown({ step: "unknown", held: {} as never, checking: true, unread: false });
      expect(screen.getByText("Checking your change")).toBeTruthy();
      expect(screen.queryByLabelText("Check original change")).toBeNull();
    });

    it("PIn, PIi: not applied, or not told: said with the setting as read; Review nearby access shows it again, Allow offered there", async () => {
      for (const [change, title] of [[{ step: "not_applied", what: "nearby", on: true }, "Change not applied"], [{ step: "untold" }, "Original result unavailable"]] as const) {
        await shown(change as SwitchState["change"]);
        expect(screen.getByText(title)).toBeTruthy();
        expect(screen.getByLabelText(`Nearby devices, Off\nStudio Mac · Read at ${at}`)).toBeTruthy();
        await press("Review nearby access");
        expect(screen.getByText("No address to share yet")).toBeTruthy();
        expect(screen.getByLabelText("Allow nearby devices")).toBeTruthy();
        }
    });

    it("PIx: allowed, still no address: said so, with the time it was read; Create invitation opens the form, which alone makes one", async () => {
      const { given } = await shown({ step: "idle" }, true);
      expect(screen.getByText("No local address yet")).toBeTruthy();
      expect(screen.getByLabelText(`Nearby devices, Allowed · Address pending\nStudio Mac · Read at ${at}`)).toBeTruthy();
      await press("Create invitation");
      expect(screen.getByLabelText("Device, Studio Mac\nThis invitation is for Studio Mac only.")).toBeTruthy();
      expect(given.invite).toHaveBeenCalledTimes(1);
      await press("Create invitation");
      expect(given.invite).toHaveBeenCalledTimes(2);
    });
  });

  it("in Chinese: the code page, the decision not confirmed and the paused sharing show no English the Chinese says otherwise", async () => {
    const words = zhHans.access;
    const crumbs = ["Access"]; // This harness's path (Page), in English as its other tests read it
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    await render(
      <TextProvider language="zh-Hans" system="zh-Hans">
        <Page given={given} out={{ copy: jest.fn(async () => "copied" as const), share: null }} />
      </TextProvider>,
    );
    await act(() => settle());
    await press(words.home.invite);
    expect(englishShown(crumbs)).toEqual([]);
    await press(words.form.create);
    expect(englishShown(crumbs)).toEqual([]);
    await press(words.shared.copy);
    expect(englishShown(crumbs)).toEqual([]);
    await press(words.shared.showCode);
    await press(new RegExp(`^${words.shared.viewRequests}`));
    await press(new RegExp(`^${words.home.pending}, Studio iPhone`));
    await press(words.request.approve);
    expect(englishShown(crumbs)).toEqual([]);
  });
});

describe("review of f3518692: a made invitation with no address, and nearby access as read (the real HostAccess and AccessSwitch, over this computer's owner: the one side that changes it)", () => {
  const STATUS = { host_id: HOST, state: "off", revision: 1, entries: [], reason: null, routes: [], facts: [], mappings: [], checked_at: null, problem: null, nearby: { state: "off", reason: null, name: null, at: null }, relay: { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null } } as unknown as RemoteRead["status"];
  const settingOf = (nearby: boolean, revision: number, request: RemoteSetting["request"] = null) => ({ host_id: HOST, setting: { nearby, outside: false, relay: false, revision, request_id: null, changed_at: null }, request }) as unknown as RemoteRead["setting"];
  let now = Date.parse("2026-12-08T00:04:00Z");
  const switchClock = { now: () => now, setTimeout: () => 0, clearTimeout: () => undefined };
  const timeOf = (at: number) => clockTime(at);

  /** The Host: its invitations name this computer's loopback only (no address another device can
   * use); its nearby setting as `host.nearby`, changed by this page's change or by another device. */
  function live(records = new MemoryRecords(), nearby = false) {
    const host = { nearby, revision: 1 };
    const changeRemote = jest.fn(async (_hostId: string, change: RemoteChange): Promise<Change<RemoteSetting>> => {
      host.nearby = change.access.nearby;
      host.revision += 1;
      return { outcome: "done", value: settingOf(host.nearby, host.revision, { request_id: change.requestId, state: "applied", revision: host.revision, access: change.access } as RemoteSetting["request"]) as unknown as RemoteSetting };
    });
    const given = port(
      {
        kind: "owner",
        selfId: null,
        decides: null,
        invite: jest.fn(async (): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued("https://127.0.0.1:8091") })),
        remote: jest.fn(async (_hostId: string, request: { readonly id: string; readonly baseRevision: number } | null): Promise<Change<RemoteRead>> => ({
          outcome: "done",
          value: { setting: settingOf(host.nearby, host.revision, request === null ? null : ({ request_id: request.id, state: "applied", revision: host.revision, access: { nearby: true, outside: false, relay: false } } as RemoteSetting["request"])), status: STATUS },
        })),
        changeRemote,
      },
      records,
    );
    return { given, host, changeRemote };
  }

  /** As the route assembles it: the page's own HostAccess and AccessSwitch over one port, the
   * switch read once an invitation names no address another device can use. */
  function Live({ given, seen }: { readonly given: AccessPort; readonly seen?: (control: AccessSwitch) => void }) {
    const access = useMemo(() => new HostAccess(given, { clock: still, newOperation }), [given]);
    const state = useAccess(access);
    const nearby = useMemo(() => new AccessSwitch(given, () => access.snapshot().hostId, { clock: switchClock }), [given, access]);
    const switched = useSwitch(nearby);
    useEffect(() => {
      seen?.(nearby);
    }, [nearby, seen]);
    const unreachable = state.invite.step === "unreachable";
    useEffect(() => {
      if (unreachable) void nearby.load();
    }, [nearby, unreachable]);
    return <AccessScreen state={state} access={access} host="Studio Mac" now={NOW} out={NONE} frame={frame} nearby={{ state: switched, allow: () => void nearby.set("nearby", true), check: () => void nearby.checkOriginal(), reload: () => void nearby.load() }} />;
  }
  const heldInvites = async (given: AccessPort) => (await given.held.list()).filter((change) => change.kind === "invite").length;

  /** The switch the page reads with, as its own timer would read it again. */
  let control: AccessSwitch | null = null;
  const seen = (made: AccessSwitch) => (control = made);
  async function made(given: AccessPort) {
    await render(<Live given={given} seen={seen} />);
    await act(() => settle());
    await press("Invite a device");
    await press("Create invitation");
  }

  it("P2 item 1: made with no address → nearby allowed → Create invitation opens the form, and only its own Create invitation makes one; the made one's record let go once read", async () => {
    now = Date.parse("2026-12-08T00:04:00Z");
    const { given, changeRemote } = live();
    await made(given);
    expect(screen.getByText("No address to share yet")).toBeTruthy();
    expect(await heldInvites(given)).toBe(0); // Its creation known, its record let go at the reading after

    await press("Allow nearby devices");
    now += 60_000;
    await press("Allow");
    expect(changeRemote).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Ready to invite")).toBeTruthy();
    expect(screen.getByLabelText(`Nearby devices, Allowed\nStudio Mac · Read at ${timeOf(now)}`)).toBeTruthy(); // As read after the change

    await press("Create invitation");
    expect(screen.getByLabelText("Device, Studio Mac\nThis invitation is for Studio Mac only.")).toBeTruthy(); // The form, not an invitation "not confirmed"
    expect(given.invite).toHaveBeenCalledTimes(1);
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(2);
  });

  it("P2 item 1: already allowed, still no local address → Create invitation opens the form; nothing made before its Create invitation", async () => {
    const { given } = live(new MemoryRecords(), true);
    await made(given);
    expect(screen.getByText("No local address yet")).toBeTruthy();
    await press("Create invitation");
    expect(screen.getByLabelText("Expires in, 10 minutes\nSet by Studio Mac")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(1);
    await press("Cancel");
    expect(given.invite).toHaveBeenCalledTimes(1);
  });

  it("control: a creation whose result is not known keeps its record and its check; Invite a device opens that check, never the form", async () => {
    const { given } = live();
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    await made(given);
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy();
    expect(await heldInvites(given)).toBe(1);
    await press("Access");
    await press("Invite a device");
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy();
    expect(screen.queryByLabelText("Device, Studio Mac\nThis invitation is for Studio Mac only.")).toBeNull();
    expect(given.invite).toHaveBeenCalledTimes(1);
  });

  it("control: the reading after it failing: its record kept until one succeeds, yet never counted as not settled (the form opens); let go once read", async () => {
    const { given } = live(new MemoryRecords(), true);
    given.pairing.mockResolvedValueOnce(view([request("r1", "Studio iPhone")])); // The page's first reading
    given.pairing.mockRejectedValueOnce(new Error("offline")); // The reading after the invitation
    await made(given);
    expect(screen.getByText("No local address yet")).toBeTruthy();
    expect(await heldInvites(given)).toBe(1); // Kept: not read since
    await press("Create invitation");
    expect(screen.getByLabelText("Device, Studio Mac\nThis invitation is for Studio Mac only.")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(1);
    await press("Cancel"); // The list, as last confirmed: only Try again offered there
    await press("Try again"); // A reading that succeeds: what became of it read, its record let go
    expect(await heldInvites(given)).toBe(0);
  });

  it("control: recovered on a page opened again (its record held from before): checked by its operation, found made with no address, then let go; the form opens", async () => {
    const records = new MemoryRecords();
    records.values.set("alphaavatar.access", JSON.stringify({ version: 2, held: { "entry-1": [{ kind: "invite", hostId: HOST, operation: "aW52aXRhdGlvbi1jLTAwMDE", before: null }] } }));
    const { given } = live(records);
    given.recover.mockImplementation(async (_hostId: string, operation: string) => ({ host_id: HOST, operation, state: "done", issued: issued("https://127.0.0.1:8091") }));
    await render(<Live given={given} />);
    await act(() => settle());
    await press(row("Invitation not confirmed"));
    expect(screen.getByText("Invitation not confirmed")).toBeTruthy();
    await press("Check invitation");
    expect(given.recover).toHaveBeenCalledWith(HOST, "aW52aXRhdGlvbi1jLTAwMDE", expect.anything());
    expect(screen.getByText("No address to share yet")).toBeTruthy();
    await act(async () => {
      await settle();
    });
    expect(await heldInvites(given)).toBe(0);
    await press("Access");
    await press("Invite a device");
    expect(screen.getByLabelText("Device, Studio Mac\nThis invitation is for Studio Mac only.")).toBeTruthy();
    expect(given.invite).not.toHaveBeenCalled();
  });

  it("P2 item 2: allowed here, then turned off by another device: the newer reading says Off at its own time; the change applied stays history, never Ready", async () => {
    now = Date.parse("2026-12-08T00:04:00Z");
    const { given, host } = live();
    await made(given);
    await press("Allow nearby devices");
    await press("Allow");
    expect(screen.getByText("Ready to invite")).toBeTruthy();

    host.nearby = false; // Turned off on another device
    now += 120_000;
    await act(async () => {
      await control!.load(); // Its next reading, as every few seconds
      await settle();
    });
    expect(screen.queryByText("Ready to invite")).toBeNull();
    expect(screen.getByText("No address to share yet")).toBeTruthy();
    expect(screen.getByLabelText(`Nearby devices, Off\nStudio Mac · Read at ${timeOf(now)}`)).toBeTruthy();
    expect(screen.getByLabelText("Original change, Applied\nNearby devices have been turned off since.")).toBeTruthy();
  });

  it("P2 item 2: a reading failing after it was allowed: the last value read, at its own time, not confirmed now; never Ready; Try again reads it", async () => {
    now = Date.parse("2026-12-08T00:04:00Z");
    const { given } = live();
    await made(given);
    await press("Allow nearby devices");
    now += 60_000;
    const readAt = now;
    await press("Allow");
    expect(screen.getByText("Ready to invite")).toBeTruthy();

    given.remote.mockResolvedValueOnce({ outcome: "unknown" });
    now += 120_000;
    await act(async () => {
      await control!.load(); // Its next reading, as every few seconds
      await settle();
    });
    expect(screen.queryByText("Ready to invite")).toBeNull();
    expect(screen.getByLabelText(`Nearby devices, Last known setting · Allowed\nStudio Mac · Read at ${timeOf(readAt)} · Not confirmed now`)).toBeTruthy();
    expect(screen.queryByLabelText("Allow nearby devices")).toBeNull(); // Nothing changed from a stale reading
    await press("Try again");
    expect(screen.getByText("Ready to invite")).toBeTruthy();
    expect(screen.getByLabelText(`Nearby devices, Allowed\nStudio Mac · Read at ${timeOf(now)}`)).toBeTruthy();
  });

  it("review of 329a18af, P2: a reading begun before Allow, its answer (Off) late: never said turned off since; a reading begun after; each of its outcomes said as it is", async () => {
    const lost: Change<RemoteRead> = { outcome: "unknown" };
    for (const outcome of ["on", "off", "failed"] as const) {
      now = Date.parse("2026-12-08T00:04:00Z");
      const { given, host, changeRemote } = live();
      let release = (_answer: Change<RemoteRead>) => undefined as void;
      let releaseAfter = (_answer: Change<RemoteRead>) => undefined as void;
      try {
        await made(given); // The switch read once: Off
        const before = new Promise<Change<RemoteRead>>((done) => (release = done));
        const after = new Promise<Change<RemoteRead>>((done) => (releaseAfter = done));
        given.remote.mockImplementationOnce(() => before).mockImplementationOnce(() => after);
        await act(async () => {
          void control!.load(); // Its next reading, begun before the change: its answer held
          await settle();
        });
        await press("Allow nearby devices");
        await press("Allow");
        expect(changeRemote).toHaveBeenCalledTimes(1);

        // The answer of the reading begun before, Off at revision 1, after the change applied.
        now += 60_000;
        const late = now;
        await act(async () => {
          release({ outcome: "done", value: { setting: settingOf(false, 1), status: STATUS } });
          await settle();
        });
        expect(screen.queryByText("Nearby devices have been turned off since.")).toBeNull();
        expect(screen.getByText("Ready to invite")).toBeTruthy(); // By the change's answer: no reading since yet
        expect(screen.getByLabelText("Nearby devices, Allowed\nStudio Mac · Confirmed")).toBeTruthy();
        expect(given.remote.mock.calls.length).toBe(3); // The switch's first reading, the one before, one begun after

        now += 60_000;
        await act(async () => {
          if (outcome === "failed") releaseAfter(lost);
          else {
            host.nearby = outcome === "on";
            host.revision = outcome === "on" ? 2 : 3;
            releaseAfter({ outcome: "done", value: { setting: settingOf(host.nearby, host.revision), status: STATUS } });
          }
          await settle();
        });
        if (outcome === "on") {
          expect(screen.getByText("Ready to invite")).toBeTruthy();
          expect(screen.getByLabelText(`Nearby devices, Allowed\nStudio Mac · Read at ${timeOf(now)}`)).toBeTruthy();
        } else if (outcome === "off") {
          expect(screen.getByText("No address to share yet")).toBeTruthy();
          expect(screen.getByLabelText(`Nearby devices, Off\nStudio Mac · Read at ${timeOf(now)}`)).toBeTruthy();
          expect(screen.getByLabelText("Original change, Applied\nNearby devices have been turned off since.")).toBeTruthy();
        } else {
          // The evidence kept, with its own time, not confirmed now; read again by Try again.
          expect(screen.getByLabelText(`Nearby devices, Last known setting · Off\nStudio Mac · Read at ${timeOf(late)} · Not confirmed now`)).toBeTruthy();
          expect(screen.getByLabelText("Try again")).toBeTruthy();
          expect(screen.queryByText("Ready to invite")).toBeNull();
        }
        expect(changeRemote).toHaveBeenCalledTimes(1); // Sent once, never again to set the page right
      } finally {
        release(lost);
        releaseAfter(lost);
      }
    }
  });

  it("P2 item 2: a change whose answer was lost, read back: the setting as that reading found it, at the reading's time (not the old reading's, not the change's)", async () => {
    now = Date.parse("2026-12-08T00:04:00Z");
    const { given, host, changeRemote } = live();
    changeRemote.mockImplementationOnce(async (_hostId: string, change: RemoteChange) => {
      host.nearby = change.access.nearby; // Applied on the Host; its answer lost
      host.revision += 1;
      return { outcome: "unknown" };
    });
    await made(given);
    const first = now;
    await press("Allow nearby devices");
    now += 60_000;
    await press("Allow");
    expect(screen.getByText("Change not confirmed")).toBeTruthy();
    expect(screen.getByLabelText(`Nearby devices, Last known setting · Off\nStudio Mac · ${timeOf(first)} · May be out of date`)).toBeTruthy();

    now += 300_000;
    await press("Check original change");
    expect(changeRemote).toHaveBeenCalledTimes(1); // Read back, never sent again
    expect(screen.getByText("Ready to invite")).toBeTruthy();
    expect(screen.getByLabelText(`Nearby devices, Allowed\nStudio Mac · Read at ${timeOf(now)}`)).toBeTruthy();
    expect(screen.queryByText(new RegExp(`Read at ${timeOf(first)}`))).toBeNull();
  });
});

describe("PX and P7 as the design draws them (stage 5 ①; Figma 5948:79425, 5948:79276–79278, 6064:132001–132021, 6071:109134/109139)", () => {
  const SET = { nearby: false, outside: true, relay: false, revision: 1, request_id: null, changed_at: null };
  const read = Date.parse("2026-12-08T00:04:00Z");
  const time = clockTime(read);
  type Nearby = { state: SwitchState; allow: () => void; check: () => void; reload: () => void };
  const switchOf = (more: Partial<SwitchState> = {}): Nearby => ({
    state: { setting: SET, status: null, readAt: read, stale: false, readOrder: 1, read: "ready", change: { step: "idle" }, ...more } as SwitchState,
    allow: jest.fn(),
    check: jest.fn(),
    reload: jest.fn(),
  });
  function PX({ given, nearby, onRemote, onReview }: { readonly given: AccessPort; readonly nearby?: Nearby; readonly onRemote?: (view?: "relay") => void; readonly onReview?: (id: string) => void }) {
    const access = useMemo(() => new HostAccess(given, { clock: still, newOperation }), [given]);
    const state = useAccess(access);
    return <AccessScreen state={state} access={access} host="Studio Mac" now={NOW} out={NONE} frame={frame} nearby={nearby} onRemote={onRemote} onReview={onReview} />;
  }
  const show = async (props: Parameters<typeof PX>[0]) => {
    await render(<PX {...props} />);
    await act(() => settle());
  };
  const rows = () => rowGroupOf(screen.getByLabelText(row("Paired devices"))).rows.map((one) => one.split(", ")[0]);

  it("not settled first, in order (a decision, the invitation, a removal), each its own way to its check; inviting only once the invitation is settled", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" });
    given.revoke.mockResolvedValueOnce({ outcome: "unknown" });
    given.invite.mockResolvedValueOnce({ outcome: "unknown" });
    const onRemote = jest.fn();
    await show({ given, onRemote, nearby: switchOf() });
    expect(rows()).toEqual(["Pending requests", "Invite a device", "Paired devices"]);

    await press(pending("Studio iPhone"));
    await press("Approve");
    await toAccess();
    await press(row("Old laptop"));
    await press("Revoke access");
    await press("Revoke access");
    await toAccess();
    await press("Invite a device");
    await press("Create invitation");
    await toAccess();
    expect(rows()).toEqual(["Decision not confirmed", "Invitation not confirmed", "Removal not confirmed", "Pending requests", "Paired devices"]);
    const sent = [given.decides.approve, given.revoke, given.invite].map((call) => call.mock.calls.length);

    await press(row("Removal not confirmed"));
    expect(screen.getByText(/Old laptop/)).toBeTruthy(); // Its device's page, the removal's check
    await toAccess();
    expect([given.decides.approve, given.revoke, given.invite].map((call) => call.mock.calls.length)).toEqual(sent); // Nothing sent by the rows
  });

  it("the Host's remote connections as this device read them: on or off with when, as last read once a reading failed, not read yet; each its way to Remote access (the relay its own view)", async () => {
    const onRemote = jest.fn();
    await show({ given: port(), onRemote, nearby: switchOf() });
    expect(screen.getByText("Remote connections")).toBeTruthy();
    expect(screen.getByLabelText(`Remote access, On · Read at ${time}`)).toBeTruthy();
    expect(screen.getByLabelText(`Relay service on Studio Mac, Off · Read at ${time}`)).toBeTruthy();
    await press(row("Remote access"));
    expect(onRemote).toHaveBeenLastCalledWith();
    await press(row("Relay service on Studio Mac"));
    expect(onRemote).toHaveBeenLastCalledWith("relay");
  });

  it.each([
    ["as last read once a reading failed", { stale: true, read: "failed" as const }, `Remote access, Last read · On · ${time}`],
    ["not read yet", { setting: null, readAt: null, read: "loading" as const }, "Remote access, Not read yet"],
  ])("the Host's remote access %s", async (_case, more, label) => {
    await show({ given: port(), onRemote: jest.fn(), nearby: switchOf(more) });
    expect(screen.getByLabelText(label)).toBeTruthy();
  });

  it("the current invitation once confirmed: View invitation, inviting beside it (the one way to a new one); one request opened directly, in the owner's window on its request page", async () => {
    const given = port();
    given.pairing.mockResolvedValue(view([request("r1", "Studio iPhone")]));
    await show({ given });
    expect(screen.getByLabelText("Pending requests, 1 invitation request to review")).toBeTruthy();
    await press("Invite a device");
    await press("Create invitation");
    await toAccess();
    expect(rows()).toEqual(["Pending requests", "View invitation", "Invite a device", "Paired devices"]);
    await press(row("View invitation"));
    expect(screen.getByText("Connect to Studio Mac")).toBeTruthy();
    expect(given.invite).toHaveBeenCalledTimes(1);
    await toAccess();
    await press(row("Pending requests"));
    expect(screen.getByText("Allow Studio iPhone?")).toBeTruthy(); // The one waiting, directly
    await tap("Access");
    expect(screen.getByText("Devices and invitations")).toBeTruthy(); // Back to Access: no list of one
  });

  it("one request in the owner's window: reviewed on the window's request page", async () => {
    const onReview = jest.fn();
    const owned = port({ kind: "owner", selfId: null, decides: null });
    owned.pairing.mockResolvedValue(view([request("r1", "Studio iPhone")]));
    await show({ given: owned, onReview, onRemote: jest.fn() });
    await press(row("Pending requests"));
    expect(onReview).toHaveBeenCalledWith("r1");
  });

  it("P7–P9: the devices paired, this device never revocable; a device goes back to them; its revocation asked on a page whose Back and Cancel return to the device, nothing sent; revoked, Done to Access", async () => {
    const given = port();
    await show({ given });
    await press(row("Paired devices"));
    await press(row("This device"));
    expect(screen.queryByLabelText("Revoke access")).toBeNull();
    expect(crumbs()).toEqual(["Access", "Paired devices"]);
    await up("Paired devices");
    expect(screen.getByRole("header", { name: "Paired devices" })).toBeTruthy(); // The device's caller
    await press(row("Old laptop"));
    const deviceTitle = heading();
    for (const leave of [deviceTitle, "Keep access"]) {
      await press("Revoke access");
      expect(screen.getByText("Revoke this device's access?")).toBeTruthy();
      expect(buttonOrder(["Keep access", "Revoke access"])).toEqual(["Keep access", "Revoke access"]); // Revoking: Cancel first
      expect(crumbs()).toEqual(["Access", deviceTitle]); // Its Back named for the device's page
      if (leave === "Keep access") await press(leave);
      else await up(leave);
      expect(screen.getByLabelText("Revoke access")).toBeTruthy(); // The device's own page again
      expect(given.revoke).not.toHaveBeenCalled();
    }
    await press("Revoke access");
    await press("Revoke access");
    expect(given.revoke).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Access revoked")).toBeTruthy();
    expect(screen.getByText("Studio Mac confirmed that Old laptop can no longer connect with its saved access.")).toBeTruthy();
    await press("Done");
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
  });
});

describe("Remote access from Access (log §110)", () => {
  // One render each (unmounting within a test leaves the file's later renders empty here).
  it.each([true, false])("is a row of Access for any paired device, one that may not manage access included (may manage: %s)", async (allowed) => {
    const onRemote = jest.fn();
    await render(<Page given={allowed ? port() : refusing()} out={NONE} onRemote={onRemote} />);
    await act(() => settle());
    // A device that may manage access sees it among the Host's remote connections; one that
    // may not, on the page saying so: the same way there.
    await fireEvent.press(screen.getByLabelText(allowed ? "Remote access, Not read yet" : "Remote access, Reach Studio Mac from outside its network"));
    expect(onRemote).toHaveBeenCalledTimes(1);
  });
});

describe("review of 74c1efe9: rows by identity, requests as last confirmed, the path named for where it goes", () => {
  /** A request that ends soon: its time left said by the minute. */
  const soon = (id: string, name: string) => ({ ...request(id, name), expires_at: new Date(NOW + 300_000).toISOString() });

  it("P2: a request's row is the same row as its time left counts down, and as rows before it come and go; nothing sent", async () => {
    const given = port({ pairing: jest.fn(async () => view([soon("r1", "Studio iPhone"), soon("r2", "Kitchen iPad")])) });
    const made = new HostAccess(given, { clock: still, newOperation });
    const shown = await render(<Page given={given} out={NONE} made={made} now={NOW} />);
    await act(() => settle());
    await press(row("Pending requests"));
    const kitchen = screen.getByLabelText(pending("Kitchen iPad"));
    const said = kitchen.props.accessibilityLabel as string;

    await shown.rerender(<Page given={given} out={NONE} made={made} now={NOW + 61_000} />);
    await act(() => settle());
    expect(screen.getByLabelText(pending("Kitchen iPad")).props.accessibilityLabel).not.toBe(said); // Counted down
    expect(screen.getByLabelText(pending("Kitchen iPad"))).toBe(kitchen); // The same row, never made again

    given.pairing.mockImplementation(async () => view([soon("r0", "Hall tablet"), soon("r1", "Studio iPhone"), soon("r2", "Kitchen iPad")]));
    await act(async () => {
      await made.load();
    });
    expect(screen.getAllByLabelText(/^Pending request, /)).toHaveLength(3);
    expect(screen.getByLabelText(pending("Kitchen iPad"))).toBe(kitchen); // A row before it added
    given.pairing.mockImplementation(async () => view([soon("r2", "Kitchen iPad"), soon("r3", "Desk laptop")]));
    await act(async () => {
      await made.load();
    });
    expect(screen.getByLabelText(pending("Kitchen iPad"))).toBe(kitchen); // Rows before it gone
    expect(given.decides.approve).not.toHaveBeenCalled();
    expect(given.decides.reject).not.toHaveBeenCalled();
  });

  it("P2: two devices alike in name, access and last use are two rows, each opening its own record", async () => {
    const given = port({ devices: jest.fn(async () => [device("d0", "This phone"), device("d1", "Old laptop"), device("d3", "Old laptop")]) });
    await open(given);
    await press(row("Paired devices"));
    const alike = screen.getAllByLabelText(row("Old laptop"));
    expect(alike).toHaveLength(2);
    for (const [index, id] of [[0, "d1"], [1, "d3"]] as const) {
      await fireEvent.press(screen.getAllByLabelText(row("Old laptop"))[index]!);
      await act(() => settle());
      const deviceTitle = heading();
      expect(crumbs()).toEqual(["Access", "Paired devices"]);
      await press(row("Authorization details"));
      expect(screen.getByText(id)).toBeTruthy(); // Its own record
      expect(crumbs()).toEqual(["Access", deviceTitle]);
      await up(deviceTitle);
      await up("Paired devices");
    }
    expect(given.revoke).not.toHaveBeenCalled();
  });

  it("P2: the requests waiting as last confirmed once a reading failed, on the list and reached from the list of Access; Try again reads again; nothing decided or sent", async () => {
    const given = port();
    const made = new HostAccess(given, { clock: still, newOperation });
    await render(<Page given={given} out={NONE} made={made} />);
    await act(() => settle());
    await press(row("Pending requests"));
    given.pairing.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await made.load();
    });
    expect(screen.getByText(/^Couldn't read Studio Mac just now \(no answer\)\. Shown as last confirmed at .+: not confirmed now\.$/)).toBeTruthy();
    expect(screen.getAllByLabelText(/^Pending request, /)).toHaveLength(2); // Kept, as last confirmed
    const reads = given.pairing.mock.calls.length;
    await press("Try again");
    expect(given.pairing.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.queryByText(/not confirmed now\.$/)).toBeNull();

    await toAccess();
    given.pairing.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await made.load();
    });
    expect(screen.getByLabelText("Try again")).toBeTruthy(); // The list of Access, as last confirmed
    await press(row("Pending requests"));
    expect(screen.getByText(/Shown as last confirmed at .+: not confirmed now\.$/)).toBeTruthy();
    expect(screen.getAllByLabelText(/^Pending request, /)).toHaveLength(2);
    expect([given.decides.approve, given.decides.reject, given.invite, given.revoke].map((call) => call.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it("P3: Review devices, an approval's access gone since (O37), opens the paired devices, their path Access, back there", async () => {
    const given = port();
    given.decides.approve.mockResolvedValueOnce({ outcome: "unknown" }); // Its answer lost
    await open(given);
    await press(pending("Studio iPhone"));
    await press("Approve");
    await toAccess();
    await press(row("Decision not confirmed"));
    given.decides.decision.mockResolvedValueOnce({ host_id: HOST, request: { ...request("r1", "Studio iPhone"), state: "approved" }, device: null });
    await press("Check decision");
    expect(screen.getByText("Access has been removed")).toBeTruthy();
    await press("Review devices");
    expect(screen.getByRole("header", { name: "Paired devices" })).toBeTruthy();
    expect(crumbs()).toEqual(["Access"]);
    await up("Access");
    expect(screen.getByText("Devices and invitations")).toBeTruthy();
    expect(given.decides.approve).toHaveBeenCalledTimes(1); // Approved once, nothing more
  });
});
