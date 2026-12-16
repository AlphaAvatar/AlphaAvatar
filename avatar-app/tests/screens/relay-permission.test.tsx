/**
 * This device's relay use for a Host as a page of its own (review of 064a3582; Figma CP, CYes,
 * COff, CAllow, CStop): its scope (this device and this Host), each fact with its own source and
 * time, allowing and turning it off asked first, nothing sent to the Host, and a choice not saved
 * said so.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import type { RemoteStatus } from "../../src/protocol";
import { RelayPermissionScreen } from "../../src/screens/settings/hosts/host/access/relay/RelayPermissionScreen";
import type { Observed } from "../../src/services/connection/connection-view";
import type { HostEntry, HostRoute } from "../../src/services/hosts/host-registry";
import { settle } from "../support/clock";
import { BROWSER, MOBILE, NOW, connected, savedHost } from "../support/screens";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => ({}) }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const RELAY = `https://relay.example.org/v1/hosts/${"a".repeat(32)}`;
const offering = (relayAllowed: boolean, relayChangedAt: string | null): HostEntry =>
  savedHost({ relayAllowed, relayChangedAt, routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, { address: RELAY, source: "host", trust: null }] });

/** The Host's status, as this device read it, its relay service in it. */
const statusOf = (relay: Partial<RemoteStatus["relay"]> = {}): RemoteStatus => ({
  host_id: "hostid-a",
  state: "off",
  revision: 1,
  reason: null,
  routes: [],
  entries: [],
  facts: [],
  mappings: [],
  checked_at: null,
  problem: null,
  nearby: { state: "off", reason: null, name: null, at: null },
  relay: { state: "off", service: null, route: null, problem: null, at: new Date(NOW - 120_000).toISOString(), published_at: null, publish_problem: null, ...relay },
});
const UNKNOWN: Observed<RemoteStatus> = { freshness: "unknown" };

async function open(entry: HostEntry, onAllow = jest.fn(async (_: boolean) => undefined), client = MOBILE, status: Observed<RemoteStatus> = { freshness: "current", value: statusOf(), at: NOW }) {
  const shown = await render(<RelayPermissionScreen entry={entry} connection={connected(entry)} status={status} now={NOW} client={client} page="access" problem={null} onRetry={jest.fn()} onAllow={onAllow} onUp={jest.fn()} />);
  await act(() => settle());
  return { onAllow, shown };
}

const press = async (label: string) => {
  await act(() => fireEvent.press(screen.getByLabelText(label)));
  await act(() => settle());
};
/** The same, in the dialog shown. */
const confirm = async (label: string) => {
  await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText(label)));
  await act(() => settle());
};

describe("Relay use on this device", () => {
  it("never chosen: asks before its first use, this device and this Host only; allowed once asked what the relay sees", async () => {
    const { onAllow } = await open(offering(false, null));
    expect(screen.getByText("Use a relay for My Mac?")).toBeTruthy();
    expect(screen.getByText("This device → My Mac")).toBeTruthy();
    expect(screen.getByText("Ask before first use")).toBeTruthy();
    expect(screen.getByText("Saved here for My Mac only")).toBeTruthy();
    expect(screen.getByText("Relay service on My Mac")).toBeTruthy();
    expect(screen.getByText("This choice does not change the service.")).toBeTruthy();

    await press("Allow on this device");
    expect(screen.getByText("Sees who connects, not what")).toBeTruthy();
    expect(onAllow).not.toHaveBeenCalled(); // Asked first
    await confirm("Allow on this device");
    expect(onAllow).toHaveBeenCalledWith(true);
  });

  it("allowed: says when it was saved here and the connection as this device checked it; turned off once asked, the Host's relay kept", async () => {
    const { onAllow } = await open(offering(true, new Date(NOW - 60_000).toISOString()));
    expect(screen.getByText("Relay allowed on this device")).toBeTruthy();
    expect(screen.getByText("Allowed · Direct first")).toBeTruthy();
    expect(screen.getByText(/^Saved on this device · /)).toBeTruthy();
    expect(screen.getByText("Current connection")).toBeTruthy();

    await press("Turn off on this device");
    expect(screen.getByText("Stop using the relay here?")).toBeTruthy();
    expect(screen.getByText("Stopping only affects this device: the Host keeps its relay for others.")).toBeTruthy();
    expect(onAllow).not.toHaveBeenCalled();
    await confirm("Turn off on this device");
    expect(onAllow).toHaveBeenCalledWith(false);
  });

  it("off: only direct routes; a choice not saved is said; a browser says what it can do", async () => {
    await open(offering(false, new Date(NOW - 60_000).toISOString()), jest.fn(async (_: boolean) => Promise.reject(new Error("Synthetic"))), BROWSER);
    expect(screen.getByText("Relay off on this device")).toBeTruthy();
    expect(screen.getByText("Off · Direct only")).toBeTruthy();
    expect(screen.getByText(/connecting through the relay needs the App/)).toBeTruthy();
    await press("Allow on this device");
    await confirm("Allow on this device");
    expect(screen.getAllByText("The choice was not saved.").length).toBeGreaterThan(0);
  });

  it("review of 4e4f2ac9, M3: the relay service is the Host's status, current, as last read or not known, each with its time; never inferred from an address saved here", async () => {
    // Only a relay address entered here, never verified, and no status read: nothing is "offered".
    const manual: HostRoute = { address: RELAY, source: "manual", trust: null };
    const unverified = savedHost({ routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, manual], identity: { ...savedHost().identity, sequence: 0 } });
    const { shown } = await open(unverified, undefined, MOBILE, UNKNOWN);
    expect(screen.queryByText("Offered")).toBeNull();
    expect(screen.getByText("Not known")).toBeTruthy();
    expect(screen.getByText("My Mac hasn't answered this page yet.")).toBeTruthy();
    expect(screen.getByText(`${RELAY} · saved on this device, not verified by a signed document`)).toBeTruthy();

    // Document #1 listed the relay, #2 withdrew it; the address entered here is kept, said as such.
    const withdrawn = savedHost({ routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, manual], identity: { ...savedHost().identity, sequence: 2 } });
    await shown.rerender(<RelayPermissionScreen entry={withdrawn} connection={connected(withdrawn)} status={{ freshness: "current", value: statusOf(), at: NOW }} now={NOW} client={MOBILE} page="access" problem={null} onRetry={jest.fn()} onAllow={jest.fn(async () => undefined)} onUp={jest.fn()} />);
    expect(screen.getByText(`${RELAY} · saved on this device, not listed by its signed document #2`)).toBeTruthy();
    // The service as the Host says it now: its own time, and this device's.
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByText(/by the Host's clock$/)).toBeTruthy();
    expect(screen.getByText("Read by this device · just now")).toBeTruthy();

    // Listed by the latest document; the Host not answering now: as last read, with when.
    const listed = offering(false, null);
    await shown.rerender(<RelayPermissionScreen entry={listed} connection={connected(listed)} status={{ freshness: "last_seen", value: statusOf({ state: "linked", service: "https://relay.example.org", route: RELAY }), at: NOW }} now={NOW} client={MOBILE} page="access" problem={null} onRetry={jest.fn()} onAllow={jest.fn(async () => undefined)} onUp={jest.fn()} />);
    expect(screen.getByText(`${RELAY} · listed by its signed document #1, as this device verified it`)).toBeTruthy();
    expect(screen.getByText("As last read · On · linked")).toBeTruthy();
    expect(screen.getByText("Last answered by My Mac just now · not current")).toBeTruthy();
    expect(screen.queryByText("On · linked")).toBeNull();
  });
});
