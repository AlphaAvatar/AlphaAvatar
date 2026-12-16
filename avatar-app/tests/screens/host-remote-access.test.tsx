/**
 * A Host's remote access as a page (Figma Access — Remote access, RA00–RA08, RA10, RA13–RA15),
 * over the real service, the real stores of held changes and evidence, and a stand-in
 * supervisor: what each state says and offers, that turning it on or off asks first, that a
 * change whose answer was lost is read back (never sent again), and that the Host's own network
 * is said as its word, apart from what this device verified.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useMemo, type ReactNode } from "react";

import { Shell } from "../../src/components/shell/shell";
import { TextProvider } from "../../src/i18n";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type RemoteAccess, type RemoteSetting, type RemoteStatus } from "../../src/protocol";
import { RemoteAccessScreen, type RemoteFrame } from "../../src/screens/settings/hosts/host/access/remote/RemoteAccessScreen";
import { HeldChanges } from "../../src/services/access/held-changes";
import { ReachEvidence } from "../../src/services/access/remote/evidence";
import { HostRemoteAccess } from "../../src/services/access/remote/remote-access";
import type { BorrowedSupervisor } from "../../src/services/connection/connection-supervisor";
import type { ConnectionState } from "../../src/services/connection/connection-view";
import type { HostClient } from "../../src/services/hosts/host-client";
import type { HostEntry } from "../../src/services/hosts/host-registry";
import { useRemoteAccess } from "../../src/services/react";
import { settle } from "../support/clock";
import { NOW, connected, lost, savedHost } from "../support/screens";
import { MemoryRecords } from "../support/stores";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/settings/host/h/remote", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const OUTSIDE = "https://8.8.4.4:8092";
const still = { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined };

const settingOf = (enabled: boolean, revision: number, request: RemoteSetting["request"] = null): RemoteSetting => ({
  host_id: "hostid-a",
  setting: { nearby: false, outside: enabled, relay: false, revision, request_id: null, changed_at: null },
  request,
});
const statusOf = (state: RemoteStatus["state"], routes: string[] = [], reason: RemoteStatus["reason"] = null): RemoteStatus => ({
  host_id: "hostid-a",
  state,
  revision: 1,
  reason,
  routes,
  entries: routes.map((address) => ({ address, source: "automatic" as const, reach: "public" as const, switched: true })),
  facts: [],
  mappings: [],
  checked_at: new Date(NOW - 60_000).toISOString(),
  problem: null,
  nearby: { state: "off", reason: null, name: null, at: null },
  relay: { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null },
});

function host(enabled: boolean, status: RemoteStatus = statusOf(enabled ? "candidate" : "off", enabled ? [OUTSIDE] : [])) {
  return {
    remoteSetting: jest.fn(async (request: { id: string; baseRevision: number } | null): Promise<RemoteSetting> => settingOf(enabled, enabled ? 1 : 0, request === null ? null : { request_id: request.id, state: "applied", revision: 1, access: { nearby: false, outside: enabled, relay: false } })),
    remoteStatus: jest.fn(async (): Promise<RemoteStatus> => status),
    changeRemote: jest.fn(async (change: { access: RemoteAccess; baseRevision: number; requestId: string }): Promise<RemoteSetting> => settingOf(change.access.outside, change.baseRevision + 1, { request_id: change.requestId, state: "applied", revision: change.baseRevision + 1, access: change.access })),
  };
}

function supervisorOf(answers: ReturnType<typeof host>, network: "cellular" | "wifi" = "cellular") {
  return {
    subscribe: () => () => undefined,
    snapshot: () => ({}) as never,
    refresh: () => undefined,
    toJSON: () => ({}) as never,
    operate: jest.fn(async <T,>(work: (c: HostClient, signal: AbortSignal) => Promise<T>): Promise<T> => {
      return work(answers as unknown as HostClient, new AbortController().signal);
    }),
    reachOver: jest.fn(async () => ({ network, changed: false, reached: true, problem: null })),
  } as unknown as BorrowedSupervisor;
}

let locks = 0;
function made(
  supervisor: BorrowedSupervisor,
  { scopes = ["manage", "pair"] as ("manage" | "pair")[], records = new MemoryRecords(), routes = undefined as HostEntry["routes"] | undefined } = {},
) {
  locks += 1;
  const lock = runtimeLock(`remote-page-${locks}`);
  const entry = savedHost({ credential: { scopes }, ...(routes === undefined ? {} : { routes }) });
  let requests = 0;
  const remote = new HostRemoteAccess(() => entry, supervisor, new HeldChanges({ records, lock }).scope(entry.id), new ReachEvidence({ records, lock }), {
    device: "AlphaAvatar on iPhone",
    browser: false,
    clock: still,
    newRequest: () => `cmVxdWVzdC0wMDAwMDAw${String((requests += 1)).padStart(2, "0")}`,
  });
  return { entry, remote };
}

const frame = ({ inner, up, footer, children }: RemoteFrame): ReactNode => (
  <Shell section="settings" location={{ title: "My Mac" }} trail={inner === undefined || up === undefined ? [] : [{ label: "Remote access", onPress: up }]} footer={footer}>
    {children}
  </Shell>
);

function Page({ given, connection }: { readonly given: ReturnType<typeof made>; readonly connection?: ConnectionState }) {
  const remote = useMemo(() => given.remote, [given]);
  const state = useRemoteAccess(remote);
  return <RemoteAccessScreen entry={given.entry} state={state} remote={remote} connection={connection ?? connected(given.entry)} now={NOW} frame={frame} />;
}

async function open(given: ReturnType<typeof made>, connection?: ConnectionState, language: "en" | "zh-Hans" = "en") {
  const page = await render(
    <TextProvider language={language} system="en">
      <Page given={given} connection={connection} />
    </TextProvider>,
  );
  await act(() => settle());
  return page;
}

const press = async (label: string | RegExp) => {
  await fireEvent.press(screen.getByLabelText(label));
  await act(() => settle());
};

describe("Remote access of a Host", () => {
  it("RA00: off, confirmed by the Host; local access stays; enabling asks first (RA01), then checks", async () => {
    const answers = host(false);
    const supervisor = supervisorOf(answers);
    await open(made(supervisor));
    expect(screen.getAllByRole("header", { name: "Remote access" })[0]).toBeTruthy();
    expect(screen.getByText("Allow paired devices to try connecting to My Mac outside this network.")).toBeTruthy();
    expect(screen.getByLabelText(/^Remote access, Off\sConfirmed by My Mac · just now/)).toBeTruthy();
    expect(screen.getByText("Enabling remote access does not confirm that a connection will work.")).toBeTruthy();

    await press("Enable remote access");
    expect(screen.getByText("Enable remote access?")).toBeTruthy();
    expect(screen.getByLabelText(/^Connection method, Direct to this Host\sNo intermediary service/)).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled(); // Asked, nothing sent
    await press("Cancel");
    expect(answers.changeRemote).not.toHaveBeenCalled();

    await press("Enable remote access");
    answers.remoteStatus.mockResolvedValue(statusOf("candidate", [OUTSIDE])); // Published once it is on
    await press("Enable & check");
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(answers.changeRemote.mock.calls[0]![0]).toMatchObject({ access: { nearby: false, outside: true, relay: false }, baseRevision: 0 });
    expect(supervisor.reachOver).toHaveBeenCalled(); // "& check"
  });

  it("RA03: verified from outside by this device, its network and time; RA06 says when this connection is the remote route", async () => {
    const answers = host(true);
    const given = made(supervisorOf(answers, "cellular"));
    const entry = given.entry;
    await open(given, connected(entry, { route: { address: OUTSIDE, kind: "remote", network: "cellular" } }));
    await act(() => given.remote.check());
    expect(screen.getByRole("header", { name: "Remote connection verified" })).toBeTruthy();
    expect(screen.getByLabelText(/^Last external verification, AlphaAvatar on iPhone · Cellular · just now\sVerified by this device · just now/)).toBeTruthy();
    expect(screen.getByLabelText(/^Remote access setting, On · Confirmed by My Mac/)).toBeTruthy();

    await press("Turn off");
    expect(screen.getByText("Turn off remote access?")).toBeTruthy();
    expect(screen.getAllByText("You are using the remote route").length).toBeGreaterThan(0);
    await press("Keep enabled");
    expect(answers.changeRemote).not.toHaveBeenCalled();
  });

  it("a route reached over Wi-Fi is no verification from outside: RA13 says so, and the Host's network is its own word", async () => {
    const given = made(supervisorOf(host(true, statusOf("candidate", [OUTSIDE])), "wifi"));
    await open(given);
    expect(screen.getByRole("header", { name: "Checking remote access" })).toBeTruthy(); // RA02 before any check
    await act(() => given.remote.check());
    expect(screen.getByRole("header", { name: "Cannot confirm remote access" })).toBeTruthy();
    expect(screen.getAllByText(/Checked on Wi-Fi or a wired network, which may be the Host's own/).length).toBeGreaterThan(0);
    expect(screen.getByText("Routes published · not verified from outside")).toBeTruthy();
  });

  it("the Host's network says why there is no route (CGNAT), and a check then has nothing to try", async () => {
    const given = made(supervisorOf(host(true, statusOf("unavailable", [], "cgnat"))));
    await open(given);
    expect(screen.getByText("No route from outside")).toBeTruthy();
    expect(screen.getByText(/behind the carrier's NAT \(CGNAT\)/)).toBeTruthy();
    await press("Check connection");
    expect(screen.getByText("My Mac publishes no route from outside yet.")).toBeTruthy();
  });

  it("RA05: the Host not answering keeps what was verified as history only", async () => {
    const given = made(supervisorOf(host(true), "cellular"));
    await open(given);
    await act(() => given.remote.check());
    await open(given, lost(connected(given.entry)));
    expect(screen.getByRole("header", { name: "Host is not responding" })).toBeTruthy();
    expect(screen.getByLabelText(/^Last verified from outside, AlphaAvatar on iPhone · Cellular · just now\sHistory only · Current remote connection unknown/)).toBeTruthy();
  });

  it("RA07: a change whose answer was lost is read back by the same request, never sent again", async () => {
    const answers = host(true);
    answers.changeRemote.mockImplementation(async () => Promise.reject(new HostError("timeout", "no answer"))); // Sent, the answer lost
    const given = made(supervisorOf(answers, "cellular"));
    await open(given);
    await press("Turn off");
    await fireEvent.press(screen.getAllByLabelText("Turn off").at(-1)!); // The dialog's
    await act(() => settle());
    expect(screen.getByRole("header", { name: "Remote-access result unknown" })).toBeTruthy();
    expect(screen.getByText("Do not assume remote access is off")).toBeTruthy();
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
  });

  it("RA10 and view only: a device without pairing permission sees the setting and changes nothing", async () => {
    const answers = host(false);
    await open(made(supervisorOf(answers), { scopes: ["manage"] }));
    expect(screen.getByText("View only")).toBeTruthy();
    expect(screen.getByText("Remote access is off")).toBeTruthy();
    expect(screen.queryByLabelText("Enable remote access")).toBeNull();
  });

  it("RA14: connection facts, each with its source, as a view of the page's own", async () => {
    const given = made(supervisorOf(host(true), "cellular"));
    await open(given, connected(savedHost(), { route: { address: OUTSIDE, kind: "remote", network: "cellular" } }));
    await act(() => given.remote.check());
    await press("Connection details");
    expect(screen.getByRole("header", { name: "Connection facts" })).toBeTruthy();
    expect(screen.getByLabelText(/^Current connection, Connected · Direct internet connection · Cellular/)).toBeTruthy();
    expect(screen.getByLabelText(/^This check, Cellular · just now\sReached · https:\/\/8\.8\.4\.4:8092/)).toBeTruthy();
    expect(screen.getByLabelText(/^Saved Host identity, My Mac · hostid-a\sThis Host is still saved on this device\./)).toBeTruthy();
  });

  it("says it in Chinese", async () => {
    await open(made(supervisorOf(host(false))), undefined, "zh-Hans");
    expect(screen.getAllByRole("header", { name: "远程访问" }).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("开启远程访问")).toBeTruthy();
  });
});

describe("review of 074984cd", () => {
  it("R11: RA05 with only a failed check from outside never says access was verified", async () => {
    const answers = host(true);
    const supervisor = supervisorOf(answers, "cellular");
    (supervisor.reachOver as jest.Mock).mockImplementation(async () => ({ network: "cellular", changed: false, reached: false, problem: "timeout" }));
    const given = made(supervisor);
    await open(given);
    await act(() => given.remote.check());
    await open(given, lost(connected(given.entry)));
    expect(screen.getByRole("header", { name: "Host is not responding" })).toBeTruthy();
    expect(screen.queryByText(/verified access/)).toBeNull();
    expect(screen.getByLabelText(/^Last verified from outside, None on this device/)).toBeTruthy();
    expect(screen.getByLabelText(/^Last failed check from outside, AlphaAvatar on iPhone · Cellular · just now · no route reached/)).toBeTruthy();
  });

  it("R12: a setting read before and not since is said so wherever it shows, and changing it waits with its reason", async () => {
    const answers = host(false, statusOf("off", [], null));
    const supervisor = supervisorOf(answers);
    const given = made(supervisor);
    await open(given);
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => given.remote.load());
    expect(screen.getByLabelText(/^Remote access, Off\sLast confirmed by My Mac just now · not confirmed now/)).toBeTruthy();
    expect(screen.getByLabelText("Enable remote access").props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByText("My Mac's setting isn't confirmed now: it can be changed once it is read again.")).toBeTruthy();

    // View only, and the Host's network: each says it was read before, not now.
    const viewing = supervisorOf(host(true));
    const viewer = made(viewing, { scopes: ["manage"] });
    await open(viewer);
    (viewing.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => viewer.remote.load());
    // The view-only row, and each part that is off (on this network, the relay): the same reading.
    expect(screen.getAllByText("Last confirmed by My Mac just now · not confirmed now")).toHaveLength(3);
    expect(screen.getByText("Last answered by My Mac just now · not current")).toBeTruthy();
  });

  it("a route the Host's settings keep open (a public IP, an EIP) is said while remote access is off, and when turning it off", async () => {
    const EIP = "https://47.100.1.2:8092";
    const status = { ...statusOf("off"), entries: [{ address: EIP, source: "configured" as const, reach: "public" as const, switched: false }] };
    await open(made(supervisorOf(host(false, status))));
    expect(screen.getByText("Remote access is off, but My Mac's settings keep a route from outside open: turning remote access off does not close it.", { exact: false })).toBeTruthy();
    expect(screen.getByText(new RegExp(`${EIP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} · Set on the Host · public address`))).toBeTruthy();

    const on = { ...statusOf("candidate", [EIP]), entries: [{ address: EIP, source: "configured" as const, reach: "public" as const, switched: false }] };
    await open(made(supervisorOf(host(true, on))));
    await press("Turn off");
    expect(screen.getByText(/keep https:\/\/47\.100\.1\.2:8092 open: turning remote access off does not close it/)).toBeTruthy();
  });
});

describe("review of 7206f47c", () => {
  const PUBLISHED = [{ address: OUTSIDE, source: "host" as const, trust: { kind: "pinned" as const, pins: ["k"], confirmedAt: "2026-12-01T00:00:00Z" } }];

  it("F6: while a check runs, a setting read before and not since is still said so, apart from the check's progress", async () => {
    const supervisor = supervisorOf(host(true));
    let reached: (value: unknown) => void = () => undefined;
    (supervisor.reachOver as jest.Mock).mockImplementation(() => new Promise((resolve) => (reached = resolve)));
    const given = made(supervisor, { routes: PUBLISHED });
    await open(given);
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => given.remote.load());
    const checking = given.remote.check();
    await act(() => settle());

    expect(screen.getByRole("header", { name: "Checking remote access" })).toBeTruthy();
    expect(screen.getByLabelText(/^Remote access setting, On · Confirmed by My Mac\sLast confirmed by My Mac just now · not confirmed now/)).toBeTruthy();
    expect(screen.getByLabelText(/^External connection, Trying a direct connection from this device\sIn progress\sPending/)).toBeTruthy();
    reached({ network: "cellular", changed: false, reached: true, problem: null });
    await act(() => checking);
  });

  it("F7: the Host's own time of reading its network and this device's time of its answer are each named for their source", async () => {
    const status = { ...statusOf("candidate", [OUTSIDE]), checked_at: new Date(NOW - 10 * 60_000).toISOString() };
    const supervisor = supervisorOf(host(true, status));
    const given = made(supervisor);
    await open(given);
    expect(screen.getByText("Read by the Host · 10 min ago")).toBeTruthy();
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => given.remote.load());
    expect(screen.getByText("Read by the Host · 10 min ago")).toBeTruthy();
    expect(screen.getByText("Last answered by My Mac just now · not current")).toBeTruthy();
    expect(screen.queryByText(/Last read by the Host/)).toBeNull();
  });
});

describe("Other ways in: on this network and the relay (KD-63)", () => {
  const pressAt = async (label: string, index: number) => {
    await fireEvent.press(screen.getAllByLabelText(label)[index]!);
    await act(() => settle());
  };

  it("devices on this network: asked first, then the whole access sent once, the other parts as read", async () => {
    const answers = host(true);
    await open(made(supervisorOf(answers)));
    expect(screen.getByRole("header", { name: "OTHER WAYS IN" })).toBeTruthy();
    expect(screen.getAllByText("Off").length).toBeGreaterThanOrEqual(2); // Neither allowed yet

    await pressAt("Turn on", 0);
    expect(screen.getByText("Allow devices on this network?")).toBeTruthy();
    expect(screen.getByText(/being found grants nothing/)).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled(); // Asked, nothing sent
    await press("Allow");
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(answers.changeRemote.mock.calls[0]![0]).toMatchObject({ access: { nearby: true, outside: true, relay: false }, baseRevision: 1 });
  });

  it("the relay on, with no relay service set on the Host: said so, and who sets one up", async () => {
    const answers = host(false);
    answers.remoteSetting.mockResolvedValue({ host_id: "hostid-a", setting: { nearby: false, outside: false, relay: true, revision: 1, request_id: null, changed_at: null }, request: null });
    answers.remoteStatus.mockResolvedValue({ ...statusOf("off"), relay: { state: "unconfigured", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null } });
    await open(made(supervisorOf(answers)));
    expect(screen.getByText("On · no relay service is set on this Host")).toBeTruthy();
    expect(screen.getByText(/deployed and set on the Host by whoever runs it/)).toBeTruthy();
    expect(screen.getByText(/never the content/)).toBeTruthy();
  });

  it("a part's change whose answer was lost names that part, and is read back, never sent again", async () => {
    const answers = host(false);
    answers.changeRemote.mockImplementation(async () => Promise.reject(new HostError("timeout", "no answer")));
    await open(made(supervisorOf(answers)));
    await pressAt("Turn on", 0);
    await press("Allow");
    expect(screen.getByText("Do not assume access on this network is on")).toBeTruthy();
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);

    await press("Check original change");
    expect(answers.changeRemote).toHaveBeenCalledTimes(1); // Read back by its request, never resent
    expect(answers.remoteSetting.mock.calls.at(-1)![0]).toMatchObject({ id: "cmVxdWVzdC0wMDAwMDAw01", baseRevision: 0 });
  });

  it("review of f1bcea33, K10: a part read before and not since is said as last read, never as running now; the Host's time and this device's each named", async () => {
    const answers = host(false);
    answers.remoteSetting.mockResolvedValue({ host_id: "hostid-a", setting: { nearby: true, outside: false, relay: true, revision: 2, request_id: null, changed_at: null }, request: null });
    const at = (ago: number) => new Date(NOW - ago).toISOString();
    answers.remoteStatus.mockResolvedValue({
      ...statusOf("off"),
      nearby: { state: "announced", reason: null, name: "Studio", at: at(120_000) },
      relay: { state: "linked", service: "https://relay.example.org", route: "https://relay.example.org/v1/hosts/x", problem: null, at: at(60_000), published_at: at(30_000), publish_problem: null },
    });
    const supervisor = supervisorOf(answers);
    const given = made(supervisor);
    await open(given);
    expect(screen.getByText('On · announced as "Studio"')).toBeTruthy();
    expect(screen.getByText("On · linked")).toBeTruthy();
    expect(screen.getAllByText(/by the Host's clock$/).length).toBe(2);
    expect(screen.getAllByText("Read by this device · just now").length).toBe(2);
    expect(screen.getByText(/^Its route document is with the relay · /)).toBeTruthy();

    // The Host stops answering: what it said is as last read, with when; nothing is said running.
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => given.remote.load());
    expect(screen.queryByText('On · announced as "Studio"')).toBeNull();
    expect(screen.getByText('As last read · On · announced as "Studio"')).toBeTruthy();
    expect(screen.getByText("As last read · On · linked")).toBeTruthy();
    expect(screen.getAllByText("Last answered by My Mac just now · not current").length).toBeGreaterThanOrEqual(2);
  });

  it("review of 064a3582, L4: the setting never read, a part is not known, neither off nor on", async () => {
    const answers = host(false);
    const supervisor = supervisorOf(answers);
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await open(made(supervisor));
    expect(screen.getAllByText("Not known")).toHaveLength(2);
    expect(screen.queryByText("Off")).toBeNull();
  });
});
