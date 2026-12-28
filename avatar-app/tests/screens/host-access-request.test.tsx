/**
 * The Host's local authorization window pages (Figma O30–O32, O35–O37, O50, O51) over a
 * stand-in bridge: what each page says and offers, and that the page decides only through the
 * window service. The bridge's native side (the system's authentication, the Host's socket) and
 * any real window are not here; neither is a browser.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect, useMemo, useSyncExternalStore } from "react";

import HostWindowPage from "../../src/app/host-window/request";
import type { HostWindowBridge, HostWindowOutcome } from "../../src/platform/desktop";
import type { PairingDecision, PairingRequest, PairingView } from "../../src/protocol";
import { HostRequestScreen } from "../../src/screens/settings/hosts/host/access/window/request/HostRequestScreen";
import { HostWindow } from "../../src/services/hosts/host/access/window/host-window";
import { HOST_INFO, nativeRest } from "../support/host-bridge";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: mockReplace }), usePathname: () => "/host-window", useGlobalSearchParams: () => ({}), useLocalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const REQUEST: PairingRequest = {
  id: "Zm9yLXRoZS10ZXN0LTAwMQ",
  kind: "local",
  generation: "g",
  device_name: "Family browser",
  fingerprint: "AAAA-BBBB-CCCC-DDDD",
  comparison_code: "714206",
  credential_sha256: "a".repeat(64),
  scopes: ["manage", "pair"],
  state: "pending",
  created_at: "2026-12-06T00:00:00Z",
  expires_at: "2026-12-06T00:10:00Z",
  decided_at: null,
  device_id: null,
};
const DEVICE = { id: "d1", name: "Family browser", fingerprint: "AAAA-BBBB-CCCC-DDDD", scopes: ["manage", "pair"], created_at: "2026-12-06T00:01:00Z", last_seen_at: null, confirmed_at: null } as unknown as PairingDecision["device"];

function view(...requests: PairingRequest[]): PairingView {
  return viewOn(HOST_INFO.hostId!, ...requests);
}

/** Host `hostId`'s pairing, as it answers: its requests and its own ID in the one answer. */
function viewOn(hostId: string, ...requests: PairingRequest[]): PairingView {
  return { host_id: hostId, code: null, requests, first_authorization: "open", local_window: null };
}

/** A bridge whose decisions answer as given, in turn; what the Host says of a decision too. */
function bridge(outcomes: (HostWindowOutcome | Error)[], decisions: (PairingDecision | "other_host")[] = [], views: PairingView[] = [view(REQUEST)]) {
  const next = <T,>(list: T[]): T => (list.length > 1 ? list.shift()! : list[0]!);
  const answer = async () => {
    const outcome = next(outcomes);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  return {
    pairing: jest.fn(async () => next(views)),
    decision: jest.fn(async (_id: string, _sha: string, _hostId: string | null) => next(decisions)),
    approve: jest.fn((_id: string, _shown: unknown, _host: string, _recording?: () => void) => answer()),
    reject: jest.fn((_id: string, _host: string) => answer()),
    close: jest.fn(),
    ...nativeRest(),
  } satisfies HostWindowBridge;
}

function Window({ of, onDevices }: { readonly of: HostWindowBridge; readonly onDevices?: () => void }) {
  const window = useMemo(() => new HostWindow(of), [of]);
  const step = useSyncExternalStore(window.subscribe, window.snapshot, window.snapshot);
  useEffect(() => {
    void window.load();
    return () => window.leave();
  }, [window]);
  return <HostRequestScreen step={step} actions={window} onOpenApp={() => undefined} onDevices={onDevices} />;
}

async function shown(of: HostWindowBridge) {
  const page = await render(<Window of={of} />);
  await screen.findByText("Allow this client to access this Host?");
  return page;
}

async function press(label: string) {
  await act(async () => {
    fireEvent.press(screen.getByRole("button", { name: label }));
  });
}

describe("the Host window pages", () => {
  it("outside the Host's application (no bridge): says where it works; nothing to approve, reject or authenticate", async () => {
    await render(<HostWindowPage />);
    expect(await screen.findByText("Open AlphaAvatar on this computer")).toBeTruthy();
    for (const label of ["Approve access", "Reject", "Try system authentication", "Continue checking"]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
    await press("Open the App");
    expect(mockReplace).toHaveBeenCalledWith("/welcome");
  });

  it("O30: the comparison code, the client's own name as unverified, and the access asked for; approving names it as shown", async () => {
    const given = bridge([{ outcome: "approved", deviceId: "d1" }]);
    await shown(given);
    expect(screen.getByText("714 206")).toBeTruthy();
    expect(screen.getByText("This computer · “Family browser”")).toBeTruthy();
    expect(screen.getByText("Name supplied by the browser; not verified by the system.")).toBeTruthy();
    expect(screen.getByText("Manage this Host")).toBeTruthy();
    expect(screen.getByText("Manage device access")).toBeTruthy();
    await press("Request details");
    expect(screen.getByText(REQUEST.fingerprint)).toBeTruthy();

    await press("Approve access");
    expect(given.approve).toHaveBeenCalledWith(REQUEST.id, { comparisonCode: "714206", credentialSha256: "a".repeat(64), scopes: ["manage", "pair"] }, HOST_INFO.hostId!, expect.any(Function));
    // O37: the Host's decision, said once; the client finishes by itself.
    expect(await screen.findByText("Approval recorded")).toBeTruthy();
    expect(screen.getByText(/It will finish the connection and save access automatically/)).toBeTruthy();
    expect(screen.queryByText("Confirming and saving are its own steps")).toBeNull();
    await press("Return to App");
    expect(given.close).toHaveBeenCalled();
  });

  it("O31 → O32: the system's authentication, then the Host recording it", async () => {
    let recording: (() => void) | undefined;
    let release!: (outcome: HostWindowOutcome) => void;
    const given = { ...bridge([]), approve: jest.fn((_id: string, _shown: unknown, _host: string, said?: () => void) => { recording = said; return new Promise<HostWindowOutcome>((resolve) => (release = resolve)); }) };
    await shown(given);
    await press("Approve access");
    expect(screen.getByText("Verify it's you")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve access" })).toBeNull();
    // Review of 3acfe649, item 6: cancelling the prompt, leaving the window and the Host's record
    // said apart, as they are (closing the window never cancels the system's prompt).
    expect(screen.getByText(/Canceling the system prompt decides nothing: the request stays pending\./)).toBeTruthy();
    expect(screen.getByText(/Going back or closing this window doesn't cancel the prompt: completed, the approval is still recorded/)).toBeTruthy();
    expect(screen.queryByText(/leaving this page keeps the request pending/i)).toBeNull();
    await act(async () => recording!());
    expect(screen.getByText("Recording your approval")).toBeTruthy();
    await act(async () => release({ outcome: "approved", deviceId: "d1" }));
    expect(screen.getByText("Approval recorded")).toBeTruthy();
  });

  it("O35, O51: authentication cancelled or failed decides nothing: back to the review, or authenticate again", async () => {
    const given = bridge([{ outcome: "canceled" }, { outcome: "not_verified" }, { outcome: "approved", deviceId: "d1" }]);
    await shown(given);
    await press("Approve access");
    expect(await screen.findByText("Authentication canceled")).toBeTruthy();
    expect(screen.getByText("Request still pending")).toBeTruthy();
    expect(given.decision).not.toHaveBeenCalled();
    await press("Review request");
    expect(screen.getByText("Allow this client to access this Host?")).toBeTruthy();

    await press("Approve access");
    expect(await screen.findByText("System verification failed")).toBeTruthy();
    expect(screen.getByText("No authorization decision recorded")).toBeTruthy();
    await press("Try system authentication");
    expect(await screen.findByText("Approval recorded")).toBeTruthy();
    expect(given.approve).toHaveBeenCalledTimes(3);
  });

  it("a request changed after it was shown: the Host refuses the old one; it is reviewed again as it is, never approved as it was", async () => {
    const changed = { ...REQUEST, comparison_code: "130572", credential_sha256: "b".repeat(64) };
    const given = bridge([{ outcome: "refused", code: "pairing_mismatch" }], [{ host_id: "host-a", request: changed, device: null }]);
    await shown(given);
    await press("Approve access");
    expect(await screen.findByText("The request changed")).toBeTruthy();
    await press("Check the request");
    expect(await screen.findByText("This request changed since it was shown: review it again before deciding.")).toBeTruthy();
    expect(screen.getByText("130 572")).toBeTruthy();
    expect(given.approve).toHaveBeenCalledTimes(1);
  });

  it("O36: a result not known is read from the Host (the same request), never decided again; after a restart the device says it was approved", async () => {
    const given = bridge([new Error("no answer")], [{ host_id: "host-a", request: null, device: DEVICE }]);
    await shown(given);
    await press("Approve access");
    expect(await screen.findByText("Result not available yet")).toBeTruthy();
    expect(screen.getByText("A new request or second approval is not sent")).toBeTruthy();
    await press("Continue checking");
    expect(given.decision).toHaveBeenCalledWith(REQUEST.id, REQUEST.credential_sha256, HOST_INFO.hostId);
    expect(await screen.findByText("Approval recorded")).toBeTruthy();
    expect(given.approve).toHaveBeenCalledTimes(1);
  });

  it("O36, a different Host answering the check: the decision kept and said so; its Host back, it is read", async () => {
    const given = bridge([new Error("no answer")], ["other_host", { host_id: HOST_INFO.hostId!, request: null, device: DEVICE }]);
    await shown(given);
    await press("Approve access");
    await press("Continue checking");
    expect(await screen.findByText(/A different Host is answering on this computer right now\. Your decision is kept/)).toBeTruthy();
    expect(screen.queryByText("Earlier result can't be recovered")).toBeNull();
    expect(given.settled).not.toHaveBeenCalled();
    await press("Continue checking");
    expect(await screen.findByText("Approval recorded")).toBeTruthy();
  });

  it("a decision meant for the Host shown, a different Host answering: nothing decided, said so", async () => {
    const given = bridge([{ outcome: "refused", code: "other_host" }]);
    await shown(given);
    await press("Approve access");
    expect(await screen.findByText("A different Host answered")).toBeTruthy();
    expect(screen.getByText(/nothing was decided/)).toBeTruthy();
  });

  it("refused by a different Host: Check the request reads again, and the request of the Host answering now is reviewed and approved on it", async () => {
    const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const other: PairingRequest = { ...REQUEST, id: "Zm9yLXRoZS10ZXN0LTAwMg", device_name: "Other browser", comparison_code: "550012", credential_sha256: "b".repeat(64) };
    const given = bridge([{ outcome: "refused", code: "other_host" }, { outcome: "approved", deviceId: "d2" }], [], [view(REQUEST), viewOn(B, other)]);
    await shown(given);
    await press("Approve access");
    expect(await screen.findByText("A different Host answered")).toBeTruthy();
    await press("Check the request");
    expect(await screen.findByText("“Other browser”", { exact: false })).toBeTruthy();
    await press("Approve access");
    expect(await screen.findByText("Approval recorded")).toBeTruthy();
    expect(given.approve).toHaveBeenLastCalledWith(other.id, expect.anything(), B, expect.any(Function));
  });

  it("O36 after a restart, neither request nor device: whether it was approved is not known; never said to be none; O73: Review devices only", async () => {
    const onDevices = jest.fn();
    await render(<Window of={bridge([{ outcome: "unknown" }], [{ host_id: "host-a", request: null, device: null }])} onDevices={onDevices} />);
    await screen.findByText("Allow this client to access this Host?");
    await press("Reject");
    await press("Continue checking");
    expect(await screen.findByText("Earlier result can't be recovered")).toBeTruthy();
    expect(screen.getByText("Result cannot be confirmed")).toBeTruthy();
    expect(screen.getByText(/This cannot tell us what happened to the earlier request/)).toBeTruthy();
    expect(screen.queryByText(/No approval was recorded/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve access" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Return to App" })).toBeNull();
    await press("Review devices");
    expect(onDevices).toHaveBeenCalledTimes(1);
  });

  it("an approval whose access was removed since: recorded as approved, with no current access; nothing approved again", async () => {
    const given = bridge([new Error("no answer")], [{ host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: null }]);
    await shown(given);
    await press("Approve access");
    await press("Continue checking");
    expect(await screen.findByText("Access has been removed")).toBeTruthy();
    expect(screen.getByText("Approved")).toBeTruthy();
    expect(screen.getByText("Removed")).toBeTruthy();
    expect(screen.queryByText(/No approval was recorded/)).toBeNull();
    expect(given.approve).toHaveBeenCalledTimes(1);
  });

  it("a request ended without approval, as the Host's record says", async () => {
    await shown(bridge([{ outcome: "unknown" }], [{ host_id: "host-a", request: { ...REQUEST, state: "withdrawn" }, device: null }]));
    await press("Reject");
    await press("Continue checking");
    expect(await screen.findByText("This request is no longer waiting")).toBeTruthy();
    expect(screen.getByText(/withdrew it before a decision/)).toBeTruthy();
  });

  it("O36: still pending when checked after an unknown result: it stays O36, Approve never offered again; recorded later, shown", async () => {
    const given = bridge([new Error("no answer")], [{ host_id: "host-a", request: REQUEST, device: null }, { host_id: "host-a", request: { ...REQUEST, state: "approved", device_id: "d1" }, device: DEVICE }]);
    await shown(given);
    await press("Approve access");
    await press("Continue checking");
    expect(await screen.findByText(/still lists the request as waiting/)).toBeTruthy();
    expect(screen.getByText("Result not available yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve access" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    await press("Continue checking");
    expect(await screen.findByText("Approval recorded")).toBeTruthy();
    expect(given.approve).toHaveBeenCalledTimes(1);
  });

  it("O50: a rejection recorded; returning to the App makes no request", async () => {
    const given = bridge([{ outcome: "rejected" }]);
    await shown(given);
    await press("Reject");
    expect(await screen.findByText("Request rejected")).toBeTruthy();
    await press("Return to App");
    expect(given.close).toHaveBeenCalled();
    expect(given.approve).not.toHaveBeenCalled();
  });

  it("a page left takes no result that arrives after it", async () => {
    let release!: (outcome: HostWindowOutcome) => void;
    const given = { ...bridge([]), approve: jest.fn(() => new Promise<HostWindowOutcome>((resolve) => (release = resolve))) };
    const first = await shown(given);
    await press("Approve access");
    expect(screen.getByText("Verify it's you")).toBeTruthy();
    await act(async () => first.unmount()); // The page left: its window service with it
    await shown(bridge([{ outcome: "unknown" }]));
    await act(async () => release({ outcome: "approved", deviceId: "d1" }));
    expect(screen.queryByText("Approval recorded")).toBeNull();
    expect(screen.getByText("Allow this client to access this Host?")).toBeTruthy();
  });

  it("Reject, Close, then another request: the window kept (as the application keeps it) shows the new request", async () => {
    const second = { ...REQUEST, id: "Zm9yLXRoZS10ZXN0LTAwMg", device_name: "Second browser", comparison_code: "550012", credential_sha256: "b".repeat(64) };
    const given = bridge([{ outcome: "rejected" }], [], [view(REQUEST), view(second)]);
    await shown(given);
    await press("Reject");
    expect(await screen.findByText("Request rejected")).toBeTruthy();
    await press("Close");
    expect(given.close).toHaveBeenCalled();
    await act(async () => given.waits(second.id));
    expect(await screen.findByText("This computer · “Second browser”")).toBeTruthy();
    expect(screen.getByText("550 012")).toBeTruthy();
    expect(screen.queryByText("Request rejected")).toBeNull();
  });
});

describe("the window's request page in stage 2 (invitations)", () => {
  const INVITED: PairingRequest = { ...REQUEST, id: "Zm9yLXRoZS10ZXN0LTAwNA", kind: "invitation", device_name: "Studio iPhone", comparison_code: "220481", credential_sha256: "c".repeat(64), scopes: ["manage"] };

  it("an invited device is named as one, not as this computer's client", async () => {
    const of = bridge([{ outcome: "rejected" }], [], [view(INVITED)]);
    function Focused() {
      const window = useMemo(() => new HostWindow(of, { focus: INVITED.id }), []);
      const step = useSyncExternalStore(window.subscribe, window.snapshot, window.snapshot);
      useEffect(() => {
        void window.load();
        return () => window.leave();
      }, [window]);
      return <HostRequestScreen step={step} actions={window} onOpenApp={() => undefined} />;
    }
    await render(<Focused />);
    expect(await screen.findByText("“Studio iPhone”")).toBeTruthy();
    expect(screen.getByText("Requesting device")).toBeTruthy();
    expect(screen.queryByText(/This computer · “/)).toBeNull();
  });

  it("O71: a decision not known, a newer request beside it: seen, its code shown, never offered for a decision", async () => {
    const of = bridge([{ outcome: "unknown" }], [{ host_id: HOST_INFO.hostId!, request: REQUEST, device: null }], [view(INVITED)]);
    of.held.mockResolvedValue({ decision: "approve", phase: "unknown", hostId: HOST_INFO.hostId!, request: REQUEST });
    await render(<Window of={of} />);
    expect(await screen.findByText("A new request arrived")).toBeTruthy();
    // The new request and its code first, then the earlier decision still checked.
    expect(screen.getByText("“Studio iPhone”")).toBeTruthy();
    expect(screen.getByText("220 481")).toBeTruthy();
    const facts = screen.getAllByText(/^(“Studio iPhone”|220 481|Still checking the result)$/).map((node) => node.props.children as string);
    expect(facts).toEqual(["“Studio iPhone”", "220 481", "Still checking the result"]);
    for (const label of ["Approve access", "Reject"]) expect(screen.queryByRole("button", { name: label })).toBeNull();
    expect(screen.getByRole("button", { name: "Continue checking" })).toBeTruthy();
  });
});
