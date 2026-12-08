/**
 * Devices & access of one Host, as pages (Figma Settings — Host — Access, P00–P20, O71), over the
 * real service and a stand-in port: what each step says and offers, and what pressing sends.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useMemo, type ReactNode } from "react";

import { Shell } from "../../src/components/shell/shell";
import type { DeviceView, IssuedCode, PairingRequest, PairingView } from "../../src/protocol";
import { AccessScreen, type AccessFrame, type TextOut } from "../../src/screens/settings/hosts/host/access/devices/AccessScreen";
import { HostAccess } from "../../src/services/access/host-access";
import type { AccessPort, Change } from "../../src/services/access/ports";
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
  return { code: "ABCD2345", created_at: "2026-12-08T00:00:00Z", expires_at: "2099-01-01T00:10:00Z", generation: GENERATION, host_fingerprint: "FP", host_id: HOST, invitation: invitation(route), invitation_problem: null, invitation_url: null, state: "active", tls_spki: null, url: null };
}

function request(id: string, name: string): PairingRequest {
  return { id, kind: "invitation", generation: GENERATION, device_name: name, fingerprint: "AAAA-BBBB", comparison_code: "714206", credential_sha256: "a".repeat(64), scopes: ["manage"], state: "pending", created_at: "2026-12-08T00:01:00Z", expires_at: "2099-01-01T00:10:00Z", decided_at: null, device_id: null };
}

const device = (id: string, name: string): DeviceView => ({ id, name, fingerprint: "AAAA-BBBB", scopes: ["manage", "pair"], created_at: "2026-12-08T00:02:00Z", confirmed_at: "2026-12-08T00:03:00Z", last_seen_at: null });
const view = (requests: PairingRequest[]): PairingView => ({ host_id: HOST, code: { created_at: "2026-12-08T00:00:00Z", expires_at: "2099-01-01T00:10:00Z", generation: GENERATION, state: "active" }, first_authorization: "closed", local_window: null, requests });

function port(overrides: Partial<AccessPort> = {}) {
  const base = {
    kind: "device" as "device" | "owner",
    allowed: true,
    selfId: "d0",
    pairing: jest.fn(async (): Promise<PairingView | "other_host"> => view([request("r1", "Studio iPhone"), request("r2", "Kitchen iPad")])),
    devices: jest.fn(async (): Promise<readonly DeviceView[] | "other_host"> => [device("d0", "This phone"), device("d1", "Old laptop")]),
    invite: jest.fn(async (_hostId: string, _signal: AbortSignal): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued() })),
    revoke: jest.fn(async (deviceId: string, _hostId: string, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device(deviceId, "Old laptop") })),
    decides: {
      approve: jest.fn(async (_request: PairingRequest, _signal: AbortSignal): Promise<Change<DeviceView>> => ({ outcome: "done", value: device("d2", "Studio iPhone") })),
      reject: jest.fn(async (given: PairingRequest): Promise<Change<PairingRequest>> => ({ outcome: "done", value: { ...given, state: "rejected" } })),
      decision: jest.fn(async (given: PairingRequest) => ({ host_id: HOST, request: given, device: null })),
    },
  };
  return { ...base, ...overrides } as typeof base; // Each override is a stand-in too
}

const NOW = Date.parse("2026-12-08T00:05:00Z");
const still = { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined };
const onBack = jest.fn();
const frame = ({ footer, children }: AccessFrame): ReactNode => (
  <Shell section="settings" location={{ title: "Settings / Hosts / Studio Mac / Devices & access" }} footer={footer}>
    {children}
  </Shell>
);

function Page({ given, out, onReview }: { readonly given: AccessPort; readonly out: TextOut; readonly onReview?: (id: string) => void }) {
  const access = useMemo(() => new HostAccess(given, { clock: still }), [given]);
  const state = useAccess(access);
  return <AccessScreen state={state} access={access} host="Studio Mac" now={NOW} out={out} frame={frame} onReview={onReview} onBack={onBack} />;
}

const NONE: TextOut = { copy: null, share: null };

async function open(given: AccessPort, out: TextOut = NONE, onReview?: (id: string) => void) {
  await render(<Page given={given} out={out} onReview={onReview} />);
  await act(async () => undefined);
}

const press = async (label: string) => {
  await fireEvent.press(screen.getByLabelText(label));
  await act(async () => undefined);
};

describe("Devices & access of a Host", () => {
  it("P12: requests waiting, this device apart from the others, and inviting one", async () => {
    await open(port());
    expect(screen.getByText("Devices & access")).toBeTruthy();
    expect(screen.getByLabelText("Review Studio iPhone")).toBeTruthy();
    expect(screen.getByLabelText("This device")).toBeTruthy();
    expect(screen.getByLabelText("Manage Old laptop")).toBeTruthy();
    expect(screen.queryByLabelText("Manage This phone")).toBeNull();
    expect(screen.getByLabelText("Create invitation")).toBeTruthy();
  });

  it("P08: a device without device-access permission is told so, and offered nothing it cannot do", async () => {
    const given = port({ allowed: false });
    await open(given);
    expect(screen.getByText("Device management requires permission")).toBeTruthy();
    expect(screen.queryByLabelText("Create invitation")).toBeNull();
    expect(given.pairing).not.toHaveBeenCalled();
  });

  it("P00–P02: an invitation made, its QR code and link, copied where the platform can", async () => {
    const copy = jest.fn(async (_text: string) => true);
    const given = port();
    await open(given, { copy, share: null });
    await press("Create invitation");
    expect(screen.getByText("Invite a device")).toBeTruthy();
    await press("Create invitation");
    expect(given.invite).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Share this invitation")).toBeTruthy();
    expect(screen.getByTestId("qr-code")).toBeTruthy();
    expect(screen.getByText(invitation("https://192.168.1.20:8091"))).toBeTruthy();
    expect(screen.queryByLabelText("Share")).toBeNull(); // Not offered where it cannot be done
    await press("Copy invitation");
    expect(copy).toHaveBeenCalledWith(invitation("https://192.168.1.20:8091"));
    expect(screen.getByText("Invitation copied")).toBeTruthy();
  });

  it("an invitation naming this computer's loopback only: no QR code, no link, the reason said", async () => {
    await open(port({ invite: jest.fn(async (): Promise<Change<IssuedCode>> => ({ outcome: "done", value: issued("https://127.0.0.1:8091") })) }), { copy: jest.fn(async () => true), share: null });
    await press("Create invitation");
    await press("Create invitation");
    expect(screen.getByText("Other devices can't reach this Host yet")).toBeTruthy();
    expect(screen.queryByTestId("qr-code")).toBeNull();
    expect(screen.queryByLabelText("Copy invitation")).toBeNull();
  });

  it("P03, P04: a request reviewed by its comparison code, approved as shown", async () => {
    const given = port();
    await open(given);
    await press("Review Studio iPhone");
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
    await press("Review Studio iPhone");
    await press("Codes match · Approve");
    expect(screen.getByText("Checking approval result")).toBeTruthy();
    await press("Back to devices");
    await press("Review Kitchen iPad");
    expect(screen.getByText(/An earlier decision isn't confirmed yet/)).toBeTruthy();
    expect(screen.queryByLabelText("Codes match · Approve")).toBeNull();
    expect(screen.queryByLabelText("Reject")).toBeNull();
  });

  it("P14–P17: another device's access revoked after asking; this device's own never offered", async () => {
    const given = port();
    await open(given);
    await press("This device");
    expect(screen.queryByLabelText("Revoke access")).toBeNull();
    await press("Back to devices");
    await press("Manage Old laptop");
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
    await press("Review Studio iPhone");
    expect(onReview).toHaveBeenCalledWith("r1");
    expect(screen.getByLabelText("This computer")).toBeTruthy();
  });
});
