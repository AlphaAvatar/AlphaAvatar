/**
 * This device's relay use for a Host as a page of its own (review of 064a3582; Figma CP, CYes,
 * COff, CAllow, CStop): its scope (this device and this Host), each fact with its own source and
 * time, allowing and turning it off asked first, nothing sent to the Host, and a choice not saved
 * said so.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import { runtimeLock } from "../../src/platform/storage/lock";
import type { HostDocument, RemoteStatus } from "../../src/protocol";
import { RelayPermissionScreen } from "../../src/screens/settings/hosts/host/access/relay/RelayPermissionScreen";
import type { Observed } from "../../src/services/hosts/host/connection/connection-view";
import type { HostClient } from "../../src/services/hosts/host/connection/host-client";
import { HostRegistry, type ConfirmedIdentity, type HostEntry, type HostRoute } from "../../src/services/hosts/host-registry";
import { recordReached, type Reached } from "../../src/services/hosts/host/connection/reach";
import { settle } from "../support/clock";
import { FakeIdentity } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";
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
    const unverified = savedHost({ routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, manual], identity: { ...savedHost().identity, sequence: 0 }, documented: null });
    const { shown } = await open(unverified, undefined, MOBILE, UNKNOWN);
    expect(screen.queryByText("Offered")).toBeNull();
    expect(screen.getByText("Not known")).toBeTruthy();
    expect(screen.getByText("My Mac hasn't answered this page yet.")).toBeTruthy();
    expect(screen.getByText(`${RELAY} · entered here or from an invitation · no signed document verified here yet`)).toBeTruthy();

    // Document #1 listed the relay, #2 withdrew it; the address entered here is kept, said as such.
    const withdrawn = savedHost({ routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, manual], identity: { ...savedHost().identity, sequence: 2 }, documented: { routes: ["https://my-mac.local:8091"], at: new Date(NOW - 60_000).toISOString() } });
    await shown.rerender(<RelayPermissionScreen entry={withdrawn} connection={connected(withdrawn)} status={{ freshness: "current", value: statusOf(), at: NOW }} now={NOW} client={MOBILE} page="access" problem={null} onRetry={jest.fn()} onAllow={jest.fn(async () => undefined)} onUp={jest.fn()} />);
    expect(screen.getByText(`${RELAY} · entered here or from an invitation · not listed by signed document #2, verified here 1 min ago`)).toBeTruthy();
    // The service as the Host says it now: its own time, and this device's.
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByText(/by the Host's clock$/)).toBeTruthy();
    expect(screen.getByText("Read by this device · just now")).toBeTruthy();

    // Listed by the latest document; the Host not answering now: as last read, with when.
    const listed = savedHost({ ...offering(false, null), documented: { routes: ["https://my-mac.local:8091", RELAY], at: new Date(NOW - 60_000).toISOString() } });
    await shown.rerender(<RelayPermissionScreen entry={listed} connection={connected(listed)} status={{ freshness: "last_seen", value: statusOf({ state: "linked", service: "https://relay.example.org", route: RELAY }), at: NOW }} now={NOW} client={MOBILE} page="access" problem={null} onRetry={jest.fn()} onAllow={jest.fn(async () => undefined)} onUp={jest.fn()} />);
    expect(screen.getByText(`${RELAY} · taken from its signed document · listed by signed document #1, verified here 1 min ago`)).toBeTruthy();
    expect(screen.getByText("As last read · On · linked")).toBeTruthy();
    expect(screen.getByText("Last answered by My Mac just now · not current")).toBeTruthy();
    expect(screen.queryByText("On · linked")).toBeNull();
  });

  it("review of 4549edd9, N2: through the real registry, how an address was saved and whether the latest verified document lists it are two facts", async () => {
    const identity = new FakeIdentity();
    const LAN = "https://my-mac.local:8091";
    let clock = Date.parse("2026-12-01T10:30:00Z");
    const hosts = new HostRegistry({ records: new MemoryRecords(), secrets: new MemorySecrets(), newId: () => "host-a", now: () => new Date(clock), lock: runtimeLock("relay-permission-n2") });
    await hosts.load();
    const verified = (address: string, sequence: number, routes: string[], record: string | null): ConfirmedIdentity => ({
      address,
      manual: true,
      record,
      identity: { hostId: identity.hostId, identityKey: identity.identityKey, fingerprint: identity.fingerprint, sequence },
      trust: { kind: "pinned", pins: ["k"] },
      listed: { routes, tlsSpki: ["k"] },
      network: null,
    });
    const shownWith = async (entry: HostEntry, status: Observed<RemoteStatus>) => {
      await render(<RelayPermissionScreen entry={entry} connection={connected(entry)} status={status} now={NOW} client={MOBILE} page="access" problem={null} onRetry={jest.fn()} onAllow={jest.fn(async () => undefined)} onUp={jest.fn()} />);
      await act(() => settle());
    };

    // Saved by checking the LAN address (document #1 lists it only), then the relay address
    // given here (an invitation's): no evidence yet that a document lists that one.
    const host = await hosts.confirmIdentity(verified(LAN, 1, [LAN], null));
    let entry = await hosts.addRoute(host.id, RELAY);
    await shownWith(entry, UNKNOWN);
    expect(screen.getByText(`${RELAY} · entered here or from an invitation · not listed by signed document #1, verified here 12 min ago`)).toBeTruthy();

    // Document #2 lists the address given here: listed, still saved as given here.
    clock = Date.parse("2026-12-01T10:40:00Z");
    entry = await hosts.followDocument({ record: host.id, identity: { identityKey: identity.identityKey, sequence: 2 }, listed: { routes: [LAN, RELAY], tlsSpki: ["k"] } });
    expect(entry.routes.find((route) => route.address === RELAY)?.source).toBe("manual");
    await shownWith(entry, { freshness: "current", value: statusOf({ state: "linked", service: "https://relay.example.org", route: RELAY }), at: NOW });
    expect(screen.getByText(`${RELAY} · entered here or from an invitation · listed by signed document #2, verified here 2 min ago`)).toBeTruthy();
    expect(screen.queryByText(/not listed by signed document #2/)).toBeNull();
    // The service as the Host's status says it, with its own times.
    expect(screen.getByText("On · linked")).toBeTruthy();
    expect(screen.getByText("Read by this device · just now")).toBeTruthy();

    // Document #3 withdraws it: the address given here is kept, and said not listed.
    clock = Date.parse("2026-12-01T10:41:00Z");
    entry = await hosts.followDocument({ record: host.id, identity: { identityKey: identity.identityKey, sequence: 3 }, listed: { routes: [LAN], tlsSpki: ["k"] } });
    expect(entry.routes.map((route) => route.address)).toContain(RELAY);
    await shownWith(entry, { freshness: "last_seen", value: statusOf(), at: NOW - 60_000 });
    expect(screen.getByText(`${RELAY} · entered here or from an invitation · not listed by signed document #3, verified here 1 min ago`)).toBeTruthy();
    expect(screen.getByText("As last read · Off")).toBeTruthy();
  });

  it("review of 2e5cf685, N2: a record from before the document's evidence gets it once the same document is verified again, kept through a reload; never rewritten after", async () => {
    const identity = new FakeIdentity();
    const LAN = "https://my-mac.local:8091";
    const records = new MemoryRecords();
    let clock = Date.parse("2026-12-01T10:30:00Z");
    let locks = 0;
    const registry = async () => {
      locks += 1;
      const made = new HostRegistry({ records, secrets: new MemorySecrets(), newId: () => "host-a", now: () => new Date(clock), lock: runtimeLock(`relay-permission-n2-upgrade-${locks}`) });
      await made.load();
      return made;
    };
    const document: HostDocument = {
      v: 1,
      host_id: identity.hostId,
      identity_key: identity.identityKey,
      sequence: 1,
      routes: [LAN, RELAY],
      tls_spki: ["k"],
      issued_at: "2026-12-01T00:00:00Z",
      expires_at: "2027-12-01T00:00:00Z",
      protocol: "p",
      version: "0.7.0",
    };
    const shownWith = async (entry: HostEntry) => {
      const shown = await render(<RelayPermissionScreen entry={entry} connection={connected(entry)} status={UNKNOWN} now={NOW} client={MOBILE} page="access" problem={null} onRetry={jest.fn()} onAllow={jest.fn(async () => undefined)} onUp={jest.fn()} />);
      await act(() => settle());
      return shown;
    };

    // Saved by a check of document #1, then stored as a version before the evidence wrote it.
    const first = await registry();
    await first.confirmIdentity({
      address: LAN,
      manual: true,
      record: null,
      identity: { hostId: identity.hostId, identityKey: identity.identityKey, fingerprint: identity.fingerprint, sequence: 1 },
      trust: { kind: "pinned", pins: ["k"] },
      listed: { routes: document.routes, tlsSpki: document.tls_spki },
      network: null,
    });
    for (const [key, text] of records.values) {
      const stored = JSON.parse(text) as { hosts?: Record<string, unknown>[] };
      if (stored.hosts === undefined) continue;
      for (const host of stored.hosts) delete host.documented;
      records.values.set(key, JSON.stringify(stored));
    }
    const upgraded = await registry();
    const before = upgraded.snapshot().hosts[0]!;
    expect(before.documented).toBeNull();
    const old = await shownWith(before);
    expect(screen.getByText(`${RELAY} · taken from its signed document · no signed document verified here yet`)).toBeTruthy();
    old.unmount();

    // Reached again over the LAN, the same document verified: its evidence is recorded.
    clock = Date.parse("2026-12-01T10:31:00Z");
    const reached: Reached = { verified: { document, tls: null, spki: "k" }, observed: false, held: true, trust: { kind: "pinned", pins: ["k"] }, sending: {} as HostClient };
    await recordReached(upgraded, before, LAN, reached, null);

    // Read again from storage: the page says it is listed, verified then.
    const reloaded = (await registry()).snapshot().hosts[0]!;
    expect(reloaded.documented).toEqual({ routes: [LAN, RELAY], at: "2026-12-01T10:31:00.000Z" });
    const after = await shownWith(reloaded);
    expect(screen.getByText(`${RELAY} · taken from its signed document · listed by signed document #1, verified here 11 min ago`)).toBeTruthy();
    after.unmount();

    // Verified again later, the same document: nothing is written, its time is kept.
    clock = Date.parse("2026-12-01T10:40:00Z");
    const again = await registry();
    await recordReached(again, again.snapshot().hosts[0]!, LAN, reached, null);
    const kept = (await registry()).snapshot().hosts[0]!;
    expect(kept.documented?.at).toBe("2026-12-01T10:31:00.000Z");
    await shownWith(kept);
    expect(screen.getByText(`${RELAY} · taken from its signed document · listed by signed document #1, verified here 11 min ago`)).toBeTruthy();
  });
});
