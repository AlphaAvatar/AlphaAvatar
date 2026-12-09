/**
 * The Host a request page names is the request's own (review of 69161a32, item 4): the route
 * (`app/host-window/request`) over a stand-in bridge whose request comes from one Host while the
 * application's name for this computer's Host is another's. The name is used, and the identity
 * said verified, only when both name the same Host; shown again with another Host's request, it
 * follows that request.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import HostRequestPage from "../../src/app/host-window/request";
import type { HostWindowBridge } from "../../src/platform/desktop";
import type { PairingRequest, PairingView } from "../../src/protocol";
import { settle } from "../support/clock";
import { HOST_INFO, nativeRest } from "../support/host-bridge";

const mockBridge: { current: HostWindowBridge | null } = { current: null };
jest.mock("../../src/platform/desktop", () => ({ ...jest.requireActual<object>("../../src/platform/desktop"), hostWindowBridge: () => mockBridge.current }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/host-window/request", useGlobalSearchParams: () => ({}), useLocalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const A = HOST_INFO.hostId!;
const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const REQUEST: PairingRequest = {
  id: "Zm9yLXRoZS10ZXN0LTAwMQ",
  kind: "local",
  generation: "g",
  device_name: "Family browser",
  fingerprint: "AAAA-BBBB-CCCC-DDDD",
  comparison_code: "714206",
  credential_sha256: "a".repeat(64),
  scopes: ["manage"],
  state: "pending",
  created_at: "2026-12-09T00:00:00Z",
  expires_at: "2099-01-01T00:10:00Z",
  decided_at: null,
  device_id: null,
};
const viewOn = (hostId: string, request: PairingRequest): PairingView => ({ host_id: hostId, code: null, requests: [request], first_authorization: "closed", local_window: null });

function bridge(views: PairingView[]) {
  const read = [...views];
  return {
    ...nativeRest(),
    pairing: jest.fn(async () => (read.length > 1 ? read.shift()! : read[0]!)),
    decision: jest.fn(async () => "other_host" as const),
    approve: jest.fn(async () => ({ outcome: "unknown" as const })),
    reject: jest.fn(async () => ({ outcome: "unknown" as const })),
    close: jest.fn(),
  } satisfies HostWindowBridge;
}

async function shown(given: HostWindowBridge) {
  mockBridge.current = given;
  await render(<HostRequestPage />);
  await act(() => settle());
}

describe("the Host a request page names", () => {
  it("B's request, the application naming A: B's ID shown, its name not confirmed, nothing to decide until it is (Figma P03)", async () => {
    const given = bridge([viewOn(B, REQUEST)]);
    await shown(given);
    expect(screen.getByText("Check this Host before deciding")).toBeTruthy();
    expect(screen.getByText("Host bbbbbbbb")).toBeTruthy();
    expect(screen.getByText(/Its name isn't confirmed/)).toBeTruthy();
    expect(screen.queryByText(/Verified channel/)).toBeNull();
    expect(screen.queryByText(/Studio Mac/)).toBeNull();
    for (const label of ["Approve access", "Reject"]) expect(screen.queryByRole("button", { name: label })).toBeNull();

    // The application names B now: asked again, the request is reviewed with B's own name.
    given.host.mockResolvedValue({ ...HOST_INFO, name: "Office Mac", hostId: B });
    await act(async () => {
      fireEvent.press(screen.getByRole("button", { name: "Try again" }));
      await settle();
    });
    expect(screen.getByText(`Office Mac · ${B.slice(0, 8)}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve access" })).toBeTruthy();
  });

  it("the application naming the request's own Host: its name, said verified", async () => {
    await shown(bridge([viewOn(A, REQUEST)]));
    expect(screen.getByText(`Studio Mac · ${A.slice(0, 8)}`)).toBeTruthy();
    expect(screen.getByText(/Verified channel/)).toBeTruthy();
  });

  it("shown again with another Host's request: the card follows the request, never the name read for the first", async () => {
    const R_B = { ...REQUEST, id: "Zm9yLXRoZS10ZXN0LTAwMg", comparison_code: "550012" };
    const given = bridge([viewOn(A, REQUEST), viewOn(B, R_B)]);
    await shown(given);
    expect(screen.getByText(`Studio Mac · ${A.slice(0, 8)}`)).toBeTruthy();
    await act(async () => {
      given.waits(R_B.id); // The application brings the window up for B's request
      await settle();
    });
    expect(screen.getByText("Host bbbbbbbb")).toBeTruthy();
    expect(screen.queryByText(/Verified channel/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve access" })).toBeNull();
    expect(given.host.mock.calls.length).toBeGreaterThan(1); // Read again for the new request's Host
  });
});
