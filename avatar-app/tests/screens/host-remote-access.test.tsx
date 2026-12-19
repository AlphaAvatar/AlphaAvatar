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

import { Shell, type Crumb } from "../../src/components/shell/shell";
import { TextProvider } from "../../src/i18n";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type RemoteAccess, type RemoteSetting, type RemoteStatus } from "../../src/protocol";
import { RemoteAccessScreen, type RemoteFrame, type RemoteView } from "../../src/screens/settings/hosts/host/access/remote/RemoteAccessScreen";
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
  { scopes = ["manage", "pair"] as ("manage" | "pair")[], records = new MemoryRecords(), routes = undefined as HostEntry["routes"] | undefined, clock = still as typeof still } = {},
) {
  locks += 1;
  const lock = runtimeLock(`remote-page-${locks}`);
  const entry = savedHost({ credential: { scopes }, ...(routes === undefined ? {} : { routes }) });
  let requests = 0;
  const remote = new HostRemoteAccess(() => entry, supervisor, new HeldChanges({ records, lock }).scope(entry.id), new ReachEvidence({ records, lock }), {
    device: "AlphaAvatar on iPhone",
    browser: false,
    clock,
    newRequest: () => `cmVxdWVzdC0wMDAwMDAw${String((requests += 1)).padStart(2, "0")}`,
  });
  return { entry, remote };
}

/** Leaving Remote access for Access (the route's). */
const leave = jest.fn();
/** As the route frames it (HostShell): Access the page above, out of Remote access (or Back, when
 * the view returns there); then the view above when one of the page's own, named for it. */
let path: readonly Crumb[] = [];
const frame = ({ inner, up, parent, footer, children }: RemoteFrame): ReactNode => {
  const trail = inner === undefined ? [] : [{ label: "Access", onPress: parent === undefined ? (up ?? leave) : leave }, ...(parent === undefined ? [] : [{ label: parent, onPress: up ?? leave }])];
  path = trail;
  return (
    <Shell section="settings" location={{ title: "My Mac" }} trail={trail} footer={footer}>
      {children}
    </Shell>
  );
};
/** The path HostShell builds for the view shown (on a phone only the last shows, as Previous). */
const crumbs = () => path.map((crumb) => crumb.label);

/** The page's own ways in, as the route gives them: the view opened first, leaving it, and this
 * device's relay use. */
interface Ways {
  readonly start?: RemoteView;
  readonly onExit?: () => void;
  readonly onRelayUse?: () => void;
}

function Page({ given, connection, ways }: { readonly given: ReturnType<typeof made>; readonly connection?: ConnectionState; readonly ways?: Ways }) {
  const remote = useMemo(() => given.remote, [given]);
  const state = useRemoteAccess(remote);
  return <RemoteAccessScreen entry={given.entry} state={state} remote={remote} connection={connection ?? connected(given.entry)} now={NOW} frame={frame} {...ways} />;
}

async function open(given: ReturnType<typeof made>, connection?: ConnectionState, language: "en" | "zh-Hans" = "en", ways?: Ways) {
  const page = await render(
    <TextProvider language={language} system="en">
      <Page given={given} connection={connection} ways={ways} />
    </TextProvider>,
  );
  await act(() => settle());
  return page;
}

const press = async (label: string | RegExp) => {
  await fireEvent.press(screen.getByLabelText(label));
  await act(() => settle());
};

/** A way on of the page (a row: its label, then what it says). */
const row = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `);

/** Back by the path's last crumb (said to go up), never a button of the page: `named`, what it
 * must say (where it goes), checked before it is pressed. */
const back = async (named?: string) => {
  const crumb = screen.getAllByRole("link").at(-1);
  expect(crumb).toBeTruthy();
  if (named !== undefined) expect(crumb!.props.accessibilityLabel).toBe(named);
  await fireEvent.press(crumb!);
  await act(() => settle());
};

/** A step held until released. */
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((done) => (release = done));
  return { promise, release };
}

describe("Remote access of a Host", () => {
  it("RA00: off, confirmed by the Host; local access stays; enabling asks first (RA01), then checks", async () => {
    const answers = host(false);
    const supervisor = supervisorOf(answers);
    await open(made(supervisor));
    expect(screen.getAllByRole("header", { name: "Remote access" })[0]).toBeTruthy();
    expect(screen.getByText("My Mac · Paired devices can try connecting from another network.")).toBeTruthy(); // Figma R0
    expect(screen.getByLabelText(/^Remote access, Off\sConfirmed by My Mac · just now/)).toBeTruthy();
    expect(screen.getByText("Enabling remote access does not confirm that a connection will work.")).toBeTruthy();

    await press("Enable remote access");
    // R1 (Figma 5948:79280): a page of its own, asking first.
    expect(screen.getByRole("header", { name: "Enable remote access?" })).toBeTruthy();
    expect(screen.getByText("My Mac will try to accept connections outside its network. Paired devices still need permission.")).toBeTruthy();
    expect(screen.getByLabelText(/^Connection method, Direct to this Host\sNo intermediary service/)).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled(); // Asked, nothing sent
    await press("Cancel");
    expect(screen.queryByRole("header", { name: "Enable remote access?" })).toBeNull(); // Back where it was asked
    expect(screen.getByLabelText("Enable remote access")).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled();

    await press("Enable remote access");
    answers.remoteStatus.mockResolvedValue(statusOf("candidate", [OUTSIDE])); // Published once it is on
    await press("Enable and check");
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
    // R6 (Figma 5948:79286): a page of its own, saying this very connection may end.
    expect(screen.getByRole("header", { name: "Turn off automatic remote access?" })).toBeTruthy();
    expect(screen.getAllByText("You are using the remote route").length).toBeGreaterThan(0);
    await press("Cancel");
    expect(screen.getByRole("header", { name: "Remote connection verified" })).toBeTruthy();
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
    await press("Turn off automatic access"); // The page asking, confirmed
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
    await press(row("Connection facts"));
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
    expect(screen.getAllByText("Last confirmed by My Mac just now · not confirmed now")).toHaveLength(1);
    expect(screen.getByText("Last answered by My Mac just now · not current")).toBeTruthy();
    await press(row("Other ways to connect"));
    expect(screen.getByLabelText("Nearby devices, As last read · Off · Last confirmed by My Mac just now · not confirmed now")).toBeTruthy();
    expect(screen.getByLabelText("Relay service on My Mac, As last read · Off · Last confirmed by My Mac just now · not confirmed now")).toBeTruthy();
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
  it("devices on this network: asked first (AL, a page of its own), then the whole access sent once, the other parts as read", async () => {
    const answers = host(true);
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();
    expect(screen.getByLabelText(/^Nearby devices, Off · Confirmed by My Mac · just now/)).toBeTruthy(); // Neither allowed yet
    expect(screen.getByLabelText(/^Relay service on My Mac, Off · Confirmed by My Mac · just now/)).toBeTruthy();

    await press(row("Nearby devices")); // Off: straight to asking (Figma A0 → AL)
    expect(screen.getByRole("header", { name: "Let nearby devices find this Host?" })).toBeTruthy();
    expect(screen.getByText("People on this network will see its name and address. They still need the pairing code and approval on My Mac.")).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled(); // Asked, nothing sent
    await press("Allow discovery");
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(answers.changeRemote.mock.calls[0]![0]).toMatchObject({ access: { nearby: true, outside: true, relay: false }, baseRevision: 1 });
    expect(screen.queryByRole("header", { name: "Let nearby devices find this Host?" })).toBeNull(); // The change shown where the page stands
  });

  it("the relay on, with no relay service set on the Host: said so, and who sets one up", async () => {
    const answers = host(false);
    answers.remoteSetting.mockResolvedValue({ host_id: "hostid-a", setting: { nearby: false, outside: false, relay: true, revision: 1, request_id: null, changed_at: null }, request: null });
    answers.remoteStatus.mockResolvedValue({ ...statusOf("off"), relay: { state: "unconfigured", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null } });
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    expect(screen.getByLabelText(/^Relay service on My Mac, On · no relay service is set on this Host · /)).toBeTruthy();
    await press(row("Relay service on My Mac"));
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
    expect(screen.getByText("On · no relay service is set on this Host")).toBeTruthy();
    expect(screen.getByText(/deployed and set on the Host by whoever runs it/)).toBeTruthy();
    expect(screen.getByText(/never the content/)).toBeTruthy();
  });

  it("a part's change whose answer was lost names that part, and is read back, never sent again", async () => {
    const answers = host(false);
    answers.changeRemote.mockImplementation(async () => Promise.reject(new HostError("timeout", "no answer")));
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    await press("Allow discovery");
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
      revision: 2, // A Host at rest: its report is for the setting it holds
      nearby: { state: "announced", reason: null, name: "Studio", at: at(120_000) },
      relay: { state: "linked", service: "https://relay.example.org", route: "https://relay.example.org/v1/hosts/x", problem: null, at: at(60_000), published_at: at(30_000), publish_problem: null },
    });
    const supervisor = supervisorOf(answers);
    const given = made(supervisor);
    await open(given);
    await press(row("Other ways to connect"));
    expect(screen.getByLabelText('Nearby devices, On · announced as "Studio" · Read by this device · just now')).toBeTruthy();
    expect(screen.getByLabelText("Relay service on My Mac, On · linked · Read by this device · just now")).toBeTruthy();

    // Each part's own page: the Host's time and this device's, each named.
    await press(row("Nearby devices"));
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    expect(screen.getByText('On · announced as "Studio"')).toBeTruthy();
    expect(screen.getAllByText(/by the Host's clock$/).length).toBe(1);
    expect(screen.getAllByText("Read by this device · just now").length).toBe(1);
    await back();
    await press(row("Relay service on My Mac"));
    expect(screen.getByRole("header", { name: "Relay service connected" })).toBeTruthy(); // Figma ARy
    expect(screen.getByText("On · linked")).toBeTruthy();
    expect(screen.getAllByText(/by the Host's clock$/).length).toBe(1);
    expect(screen.getAllByText("Read by this device · just now").length).toBe(1);
    expect(screen.getByText(/^Its route document is with the relay · /)).toBeTruthy();

    // The Host stops answering: what it said is as last read, with when; nothing is said running.
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => given.remote.load());
    expect(screen.queryByText("On · linked")).toBeNull();
    expect(screen.getByText("As last read · On · linked")).toBeTruthy();
    expect(screen.getByText("Last answered by My Mac just now · not current")).toBeTruthy();
    await back();
    expect(screen.queryByLabelText(/^Nearby devices, On · announced as "Studio" · Read/)).toBeNull();
    expect(screen.getByLabelText('Nearby devices, As last read · On · announced as "Studio" · Last answered by My Mac just now · not current')).toBeTruthy();
    expect(screen.getByLabelText("Relay service on My Mac, As last read · On · linked · Last answered by My Mac just now · not current")).toBeTruthy();
  });

  it("review of 064a3582, L4: the setting never read, a part is not known, neither off nor on", async () => {
    const answers = host(false);
    const supervisor = supervisorOf(answers);
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    // Never read: the page's ways on wait for a reading; opened on the other ways in, each is not known.
    await open(made(supervisor), undefined, "en", { start: "other" });
    expect(screen.getAllByLabelText(/^(Nearby devices|Relay service on My Mac), Not known · /)).toHaveLength(2);
    expect(screen.queryByLabelText(/^(Nearby devices|Relay service on My Mac), Off/)).toBeNull();
  });
});

describe("stage 5 ②: the page's own views (Figma R0, A0, AY, AR, R1, R6, R7D)", () => {
  const records = () => new MemoryRecords();
  const heldOf = (kept: MemoryRecords, entry: HostEntry) => new HeldChanges({ records: kept, lock: runtimeLock(`remote-page-held-${(locks += 1)}`) }).scope(entry.id).list();

  it("R0: once read, its two ways on (Connection facts, Other ways to connect); none while a change is being sent or is not known", async () => {
    const answers = host(true);
    const changing = held<RemoteSetting>();
    try {
      await open(made(supervisorOf(answers)));
      expect(screen.getByLabelText("Connection facts, Network and previous checks")).toBeTruthy();
      expect(screen.getByLabelText("Other ways to connect, Nearby devices and encrypted relay")).toBeTruthy();

      answers.changeRemote.mockImplementationOnce(() => changing.promise);
      await press("Turn off");
      await press("Turn off automatic access");
      expect(screen.queryByLabelText(row("Connection facts"))).toBeNull(); // Being sent (RA15)
      expect(screen.queryByLabelText(row("Other ways to connect"))).toBeNull();
      changing.release(settingOf(false, 2, { request_id: "cmVxdWVzdC0wMDAwMDAw01", state: "applied", revision: 2, access: { nearby: false, outside: false, relay: false } }));
      await act(() => settle());
      expect(screen.getByLabelText(row("Other ways to connect"))).toBeTruthy();
      expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    } finally {
      changing.release(settingOf(false, 2));
    }

    const lostAnswer = host(true);
    lostAnswer.changeRemote.mockImplementation(async () => Promise.reject(new HostError("timeout", "no answer")));
    await open(made(supervisorOf(lostAnswer)));
    await press("Turn off");
    await press("Turn off automatic access");
    expect(screen.getByRole("header", { name: "Remote-access result unknown" })).toBeTruthy();
    expect(screen.queryByLabelText(row("Other ways to connect"))).toBeNull(); // Not known: its check first
  });

  it("A0: this device's relay use is a row of its own; Back returns to the page", async () => {
    const onRelayUse = jest.fn();
    await open(made(supervisorOf(host(true))), undefined, "en", { onRelayUse });
    await press(row("Other ways to connect"));
    expect(screen.getByText("My Mac · Change the services it offers or choose how this device connects.")).toBeTruthy();
    expect(screen.queryByText(/Advanced settings/)).toBeNull(); // No such page in the App yet
    await press(row("Relay use on this device"));
    expect(onRelayUse).toHaveBeenCalledTimes(1);
    await back();
    expect(screen.queryByRole("header", { name: "Other ways to connect" })).toBeNull();
    expect(screen.getByLabelText(row("Other ways to connect"))).toBeTruthy();
  });

  it("stage 5 internal review, finding 2: a page asking before a change confirms only over current evidence: a reading failing while it is shown disables it, nothing sent", async () => {
    const answers = host(true);
    const given = made(supervisorOf(answers));
    await open(given);
    await press("Turn off");
    expect(screen.getByRole("header", { name: "Turn off automatic remote access?" })).toBeTruthy();
    expect(screen.getByLabelText("Turn off automatic access").props.accessibilityState).not.toMatchObject({ disabled: true });

    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    await act(async () => {
      await given.remote.load();
    });
    expect(given.remote.snapshot().setting.freshness).toBe("last_seen");
    expect(screen.getByLabelText("Turn off automatic access").props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByLabelText("Turn off automatic access"));
    await act(() => settle());
    expect(answers.changeRemote).not.toHaveBeenCalled();

    await act(async () => {
      await given.remote.load(); // Read again: current, confirming possible again
    });
    expect(screen.getByLabelText("Turn off automatic access").props.accessibilityState).not.toMatchObject({ disabled: true });
  });

  it("stage 5 internal review, finding 3: Back returns to the view a page was opened from: asking from a part's own page returns there; a later visit to the view the page was opened on goes back inside it", async () => {
    const answers = host(true);
    const given = made(supervisorOf(answers));
    const onExit = jest.fn();
    await open(given, undefined, "en", { start: "relay", onExit });
    await back(); // The view opened on: out of the page
    expect(onExit).toHaveBeenCalledTimes(1);
    onExit.mockClear();
    await press("Turn on relay service…");
    await press("Cancel");
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
    await press("Turn on relay service…");
    await press("Use the relay"); // Sent: the page shows the change on its main view
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    // The Host applied it: what it reads now is for that setting (its report too).
    answers.remoteSetting.mockResolvedValue(settingOf(true, 2));
    answers.remoteStatus.mockResolvedValue({ ...statusOf("candidate", [OUTSIDE]), revision: 2 });
    await act(async () => {
      await given.remote.load();
    });

    // Asked from Other ways to connect (nearby off, current): Back returns there.
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));

    expect(screen.getByRole("header", { name: "Let nearby devices find this Host?" })).toBeTruthy();
    await back();
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();

    // Its setting not current: its own page instead; read again, asked from there: Cancel
    // returns to that page, not the list.
    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    await act(async () => {
      await given.remote.load();
    });
    await press(row("Nearby devices"));
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    await act(async () => {
      await given.remote.load();
    });
    await press("Allow discovery");
    expect(screen.getByRole("header", { name: "Let nearby devices find this Host?" })).toBeTruthy();
    await press("Cancel");
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    await back();
    await press(row("Relay service on My Mac"));
    await back();
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy(); // Not out of the page
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(onExit).not.toHaveBeenCalled();
  });

  it("AY → AF: nearby on, its fact and the pairing it still needs; turning it off asks on a page of its own, Cancel and Back return, confirming sends it once", async () => {
    const answers = host(true);
    answers.remoteSetting.mockResolvedValue({ host_id: "hostid-a", setting: { nearby: true, outside: true, relay: false, revision: 1, request_id: null, changed_at: null }, request: null });
    answers.remoteStatus.mockResolvedValue({ ...statusOf("candidate", [OUTSIDE]), nearby: { state: "announced", reason: null, name: "Studio", at: new Date(NOW - 60_000).toISOString() } });
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    expect(screen.getByText("My Mac is listed on this network. Finding it does not grant access.")).toBeTruthy();
    expect(screen.getByText('On · announced as "Studio"')).toBeTruthy();
    expect(screen.getByText("Code and approval required")).toBeTruthy();
    expect(screen.getByText("Check the device name before approving.")).toBeTruthy();

    await press("Turn off discovery…");
    expect(screen.getByRole("header", { name: "Stop showing this Host nearby?" })).toBeTruthy();
    expect(screen.getByText("My Mac will stop announcing itself. Devices may still reach it at another address.")).toBeTruthy();
    await press("Cancel");
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    await press("Turn off discovery…");
    await back();
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled(); // Asked twice, nothing sent

    await press("Turn off discovery…");
    await press("Turn off discovery");
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(answers.changeRemote.mock.calls[0]![0]).toMatchObject({ access: { nearby: false, outside: true, relay: false }, baseRevision: 1 });
    expect(screen.queryByRole("header", { name: "Nearby devices" })).toBeNull(); // Shown where the page stands
  });

  it("A0 → AL: nearby off goes straight to asking; Cancel returns to the other ways in, nothing sent", async () => {
    const answers = host(true);
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByRole("header", { name: "Let nearby devices find this Host?" })).toBeTruthy();
    expect(screen.getByText("You can stop sharing from Remote access at any time.")).toBeTruthy();
    await press("Cancel");
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled();
  });

  it("AR: the relay linking says so and is read again by Refresh status; off, turning it on asks first", async () => {
    const answers = host(false);
    answers.remoteSetting.mockResolvedValue({ host_id: "hostid-a", setting: { nearby: false, outside: false, relay: true, revision: 1, request_id: null, changed_at: null }, request: null });
    answers.remoteStatus.mockResolvedValue({ ...statusOf("off"), relay: { state: "linking", service: "https://relay.example.org", route: null, problem: null, at: new Date(NOW - 60_000).toISOString(), published_at: null, publish_problem: null } });
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
    expect(screen.getByRole("header", { name: "Connecting to the relay" })).toBeTruthy(); // Figma AR
    const reads = answers.remoteSetting.mock.calls.length;
    await press("Refresh status");
    expect(answers.remoteSetting.mock.calls.length).toBe(reads + 1);
    expect(answers.changeRemote).not.toHaveBeenCalled();

    const off = host(false);
    await open(made(supervisorOf(off)));
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
    expect(screen.queryByLabelText("Refresh status")).toBeNull();
    await press("Turn on relay service…");
    expect(screen.getByRole("header", { name: "Use the encrypted relay?" })).toBeTruthy();
    await press("Cancel");
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
    expect(off.changeRemote).not.toHaveBeenCalled();
  });

  it("R7D: reading the change back refused for want of pair: it can still be viewed, the check waits (disabled, said why), never sent again, kept", async () => {
    const answers = host(true);
    answers.changeRemote.mockImplementation(async () => Promise.reject(new HostError("timeout", "no answer")));
    const kept = records();
    const given = made(supervisorOf(answers), { records: kept });
    await open(given);
    await press("Turn off");
    await press("Turn off automatic access");
    answers.remoteSetting.mockImplementationOnce(async () => Promise.reject(new HostError("forbidden", "needs pair", { status: 403, code: "forbidden" })));
    await press("Check original change");
    expect(screen.getByText("This device can view the setting but no longer has permission to manage other devices.")).toBeTruthy();
    expect(screen.getByText("Check this request on the original device once it has permission to manage devices again.")).toBeTruthy();
    expect(screen.getByLabelText("Check original change").props.accessibilityState).toMatchObject({ disabled: true });
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(await heldOf(kept, given.entry)).toHaveLength(1);
    expect(given.remote.snapshot().load).toBe("ready"); // The setting still readable
  });

  it("a read-back finding this device's credential gone (unauthorized): no access as the newest answer, the change kept not known, never sent again", async () => {
    const answers = host(true);
    answers.changeRemote.mockImplementation(async () => Promise.reject(new HostError("timeout", "no answer")));
    const kept = records();
    const given = made(supervisorOf(answers), { records: kept });
    await open(given);
    await press("Turn off");
    await press("Turn off automatic access");
    answers.remoteSetting.mockImplementationOnce(async () => Promise.reject(new HostError("unauthorized", "no credential", { status: 401, code: "unauthorized" })));
    await press("Check original change");
    expect(given.remote.snapshot()).toMatchObject({ load: "forbidden", change: { step: "unknown", unread: true } });
    expect(screen.queryByText("This device can view the setting but no longer has permission to manage other devices.")).toBeNull(); // Not R7D
    // No access said first, nothing offered that would fail the same way; the change kept for later.
    expect(screen.getByRole("header", { name: "Remote-access permission required" })).toBeTruthy();
    expect(screen.queryByLabelText("Check original change")).toBeNull();
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(await heldOf(kept, given.entry)).toHaveLength(1);
  });

  it("opened on the Host's relay service (from Access): Back leaves the page, never to its main view", async () => {
    const onExit = jest.fn();
    await open(made(supervisorOf(host(false))), undefined, "en", { start: "relay", onExit });
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
    await back();
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
  });

  it.each(["read", "failed"] as const)(
    "a reading begun before a change, answering (%s) after the change's answer: the page keeps the setting the change confirmed, never the older one nor stale over it",
    async (late) => {
      const answers = host(false);
      const reading = held<RemoteSetting>();
      try {
        const given = made(supervisorOf(answers));
        await open(given);
        answers.remoteSetting.mockImplementationOnce(() => reading.promise.then((value) => (late === "read" ? value : Promise.reject(new HostError("unreachable", "gone")))));
        await act(async () => {
          void given.remote.load(); // Begun before the change: its answer held
          await settle();
        });
        await press("Enable remote access");
        await press("Enable and check");
        expect(answers.changeRemote).toHaveBeenCalledTimes(1);
        expect(screen.getByLabelText(/^Remote access setting, On · Confirmed by My Mac/)).toBeTruthy();

        // Its answer: the setting as it was before the change (revision 0, off), or none.
        await act(async () => {
          reading.release(settingOf(false, 0));
          await settle();
        });
        expect(screen.getByLabelText(/^Remote access setting, On · Confirmed by My Mac/)).toBeTruthy();
        expect(screen.queryByLabelText("Enable remote access")).toBeNull(); // Never off again
        expect(screen.queryByText(/not confirmed now/)).toBeNull(); // Nor stale over it
        expect(given.remote.snapshot()).toMatchObject({ load: "ready", setting: { freshness: "current", value: { outside: true, revision: 1 } } });
        expect(answers.changeRemote).toHaveBeenCalledTimes(1);
      } finally {
        reading.release(settingOf(false, 0));
      }
    },
  );
});

describe("review of 74c1efe9: a part's own page as it stands, and the path named for where it goes", () => {
  const all = { host_id: "hostid-a", setting: { nearby: true, outside: true, relay: true, revision: 1, request_id: null, changed_at: null }, request: null };
  const at = new Date(NOW - 60_000).toISOString();
  const lost = () => new HostError("unreachable", "no route");
  /** The Host with every part on, its nearby and relay as given. */
  function parts(nearby: RemoteStatus["nearby"], relay: RemoteStatus["relay"]) {
    const answers = host(true);
    answers.remoteSetting.mockResolvedValue(all);
    answers.remoteStatus.mockResolvedValue({ ...statusOf("candidate", [OUTSIDE]), nearby, relay });
    return answers;
  }
  const announced = { state: "announced", reason: null, name: "Studio", at } as RemoteStatus["nearby"];
  const linked = { state: "linked", service: "relay.example.org", route: null, problem: null, at, published_at: at, publish_problem: null } as RemoteStatus["relay"];

  it("P2: nearby listed now; then a reading failing: its name only, as last read with when, Refresh status; read again: listed again", async () => {
    const answers = parts(announced, linked);
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByText("My Mac is listed on this network. Finding it does not grant access.")).toBeTruthy();

    answers.remoteStatus.mockRejectedValueOnce(lost());
    await act(async () => {
      await given.remote.load();
    });
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    expect(screen.queryByText(/is listed on this network/)).toBeNull(); // Never as now
    expect(screen.getByText(/^The setting is as last read .+: not confirmed now\. My Mac's report on the service is from .+: listed on this network; not confirmed now\.$/)).toBeTruthy();
    await press("Refresh status");
    expect(screen.getByText("My Mac is listed on this network. Finding it does not grant access.")).toBeTruthy();
    expect(answers.changeRemote).not.toHaveBeenCalled();
  });

  it("P2: nearby on but its announcement unavailable is never said listed; never read, it is not known", async () => {
    const answers = parts({ state: "unavailable", reason: null, name: null, at } as RemoteStatus["nearby"], linked);
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.queryByText(/is listed on this network/)).toBeNull();
    expect(screen.getByText("Nearby access is on, but My Mac couldn't announce itself on this network.")).toBeTruthy();
  });

  it("P2: a part's page before anything is read: not known, read again on asking; nothing to change", async () => {
    const answers = parts(announced, linked);
    let release = (_value: RemoteSetting) => undefined as void;
    answers.remoteSetting.mockImplementationOnce(() => new Promise<RemoteSetting>((done) => (release = done)));
    try {
      await open(made(supervisorOf(answers)), undefined, "en", { start: "nearby" });
      expect(screen.getByText("The setting hasn't been read yet. My Mac's report on the service isn't confirmed yet.")).toBeTruthy();
      expect(screen.queryByLabelText("Turn off discovery…")).toBeNull();
      expect(screen.getByLabelText("Refresh status")).toBeTruthy();
    } finally {
      release(all);
    }
  });

  it("P2: the relay connected now; a reading failing: never titled connected, as last read; read again: connected; in Chinese as last read too", async () => {
    const answers = parts(announced, linked);
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
    expect(screen.getByRole("header", { name: "Relay service connected" })).toBeTruthy();

    answers.remoteStatus.mockRejectedValueOnce(lost());
    await act(async () => {
      await given.remote.load();
    });
    expect(screen.queryByRole("header", { name: "Relay service connected" })).toBeNull();
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
    expect(screen.getByText(/^The setting is as last read .+: not confirmed now\. My Mac's report on the service is from .+: linked; not confirmed now\.$/)).toBeTruthy();
    await press("Refresh status");
    expect(screen.getByRole("header", { name: "Relay service connected" })).toBeTruthy();
  });

  it("P2, in Chinese: a reading failing, as last read with when, never as now", async () => {
    const answers = parts(announced, linked);
    const given = made(supervisorOf(answers));
    await open(given, undefined, "zh-Hans", { start: "relay" });
    expect(screen.getByRole("header", { name: "中继服务已连接" })).toBeTruthy();
    answers.remoteStatus.mockRejectedValueOnce(lost());
    await act(async () => {
      await given.remote.load();
    });
    expect(screen.queryByRole("header", { name: "中继服务已连接" })).toBeNull();
    expect(screen.getByText(/^设置为 .+读到的内容，当前未确认。 My Mac 对这项服务的报告来自 .+：已连接，当前未确认。$/)).toBeTruthy();
  });

  it("P3: each view's path names where Back goes, and Back goes there: Remote access itself to Access; its views to the one they came from; nothing sent", async () => {
    const answers = parts(announced, linked);
    leave.mockClear();
    await open(made(supervisorOf(answers)));
    expect(crumbs()).toEqual(["Access"]);
    await back("Access");
    expect(leave).toHaveBeenCalledTimes(1); // Out of Remote access, to Access

    await press(row("Other ways to connect"));
    expect(crumbs()).toEqual(["Access", "Remote access"]);
    await press(row("Nearby devices"));
    expect(crumbs()).toEqual(["Access", "Other ways to connect"]);
    await press("Turn off discovery…");
    expect(crumbs()).toEqual(["Access", "Nearby devices"]); // Asked from the part's page
    await back("Nearby devices");
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    await back("Other ways to connect");
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();
    await press(row("Relay service on My Mac"));
    expect(crumbs()).toEqual(["Access", "Other ways to connect"]);
    await back("Other ways to connect");
    await back("Remote access");
    // The page itself (titled by where it stands), its own ways on, Access above it.
    expect(screen.getByLabelText(row("Other ways to connect"))).toBeTruthy();
    expect(crumbs()).toEqual(["Access"]);
    expect(answers.changeRemote).not.toHaveBeenCalled();
  });

  it("P3: opened on the Host's relay service from Access: its path is Access, which leaves the page", async () => {
    const onExit = jest.fn();
    await open(made(supervisorOf(parts(announced, linked))), undefined, "en", { start: "relay", onExit });
    expect(crumbs()).toEqual(["Access"]);
    await back("Access");
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe("a service's change rests on current evidence of it (review of ee2aff92, P2)", () => {
  /** A Host whose nearby service is on (announced), its setting at `revision`; changes it answers
   * apply to what it reads after. */
  function nearbyHost() {
    const answers = host(true);
    const now = { nearby: true, revision: 1 };
    answers.remoteSetting.mockImplementation(async (request) => ({
      host_id: "hostid-a",
      setting: { nearby: now.nearby, outside: true, relay: false, revision: now.revision, request_id: null, changed_at: null },
      request: request === null ? null : { request_id: request.id, state: "applied", revision: now.revision, access: { nearby: now.nearby, outside: true, relay: false } },
    }));
    // Its report follows the setting it applied: the revision it is for, and off once applied.
    answers.remoteStatus.mockImplementation(async () => ({ ...statusOf("candidate", [OUTSIDE]), revision: now.revision, nearby: now.nearby ? { state: "announced", reason: null, name: "Studio", at: new Date(NOW - 60_000).toISOString() } : { state: "off", reason: null, name: null, at: null } }));
    return { answers, now };
  }
  const lost = new HostError("timeout", "no answer");
  const disabled = (label: string) => screen.getByLabelText(label).props.accessibilityState?.disabled === true;

  it("control: current setting and service: its page and its confirmation may change it", async () => {
    const { answers } = nearbyHost();
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(disabled("Turn off discovery…")).toBe(false);
    expect(screen.queryByLabelText("Refresh status")).toBeNull();
    await press("Turn off discovery…");
    expect(disabled("Turn off discovery")).toBe(false);
  });

  it("a change's answer lost, a reading failing after, the change read back as applied: the setting current, the service as last read: nothing changed from it until read again; read again, it may be", async () => {
    const { answers, now } = nearbyHost();
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    await press("Turn off discovery…");
    answers.changeRemote.mockImplementationOnce(async () => {
      now.nearby = false; // Applied there
      now.revision = 2;
      return Promise.reject(lost); // Its answer lost
    });
    await press("Turn off discovery");
    expect(given.remote.snapshot().change).toMatchObject({ step: "unknown" });

    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    await act(async () => {
      await given.remote.load(); // Fails: the setting and the service as last read
    });
    await press("Check original change"); // Read back: applied; the setting current again
    expect(given.remote.snapshot()).toMatchObject({ change: { step: "done" }, setting: { freshness: "current" }, status: { freshness: "last_seen" } });

    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByLabelText("Refresh status")).toBeTruthy();
    expect(disabled("Allow discovery")).toBe(true); // Never over the service as last read
    await press("Refresh status");
    expect(given.remote.snapshot().status.freshness).toBe("current");
    expect(disabled("Allow discovery")).toBe(false);
    expect(answers.changeRemote).toHaveBeenCalledTimes(1); // Sent once
  });

  it("a held change taken up on a page opened again, its first reading failing, read back as applied: the service not known: nothing changed from it, Refresh status offered; read, it may be", async () => {
    const { answers, now } = nearbyHost();
    const records = new MemoryRecords();
    const first = made(supervisorOf(answers), { records });
    await first.remote.load();
    answers.changeRemote.mockImplementationOnce(async () => {
      now.nearby = false;
      now.revision = 2;
      return Promise.reject(lost);
    });
    await first.remote.change("nearby", false);
    expect(first.remote.snapshot().change).toMatchObject({ step: "unknown" });
    first.remote.leave();

    // Opened again: its first reading fails; the held change taken up, read back as applied.
    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    const again = made(supervisorOf(answers), { records });
    await open(again);
    await press("Check original change");
    expect(again.remote.snapshot()).toMatchObject({ change: { step: "done" }, setting: { freshness: "current" }, status: { freshness: "unknown" } });
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByLabelText("Refresh status")).toBeTruthy();
    expect(disabled("Allow discovery")).toBe(true);
    await press("Refresh status");
    expect(disabled("Allow discovery")).toBe(false);
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
  });

  it("the evidence failing while its confirmation is shown: confirming waits (says why), nothing sent; read again, it may confirm", async () => {
    const { answers } = nearbyHost();
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    await press("Turn off discovery…");
    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    await act(async () => {
      await given.remote.load();
    });
    expect(disabled("Turn off discovery")).toBe(true);
    await fireEvent.press(screen.getByLabelText("Turn off discovery"));
    await act(() => settle());
    expect(answers.changeRemote).not.toHaveBeenCalled();
    await act(async () => {
      await given.remote.load();
    });
    expect(disabled("Turn off discovery")).toBe(false);
  });
});

describe("the setting and the Host's report on the service said apart (review of d3f0f285, P3)", () => {
  /** A Host whose nearby service is on and listed; changes it answers apply to what it reads after. */
  function nearbyHost() {
    const answers = host(true);
    const now = { nearby: true, revision: 1 };
    answers.remoteSetting.mockImplementation(async (request) => ({
      host_id: "hostid-a",
      setting: { nearby: now.nearby, outside: true, relay: false, revision: now.revision, request_id: null, changed_at: null },
      request: request === null ? null : { request_id: request.id, state: "applied", revision: now.revision, access: { nearby: now.nearby, outside: true, relay: false } },
    }));
    // Its report follows the setting it applied: the revision it is for, and off once applied.
    answers.remoteStatus.mockImplementation(async () => ({ ...statusOf("candidate", [OUTSIDE]), revision: now.revision, nearby: now.nearby ? { state: "announced", reason: null, name: "Studio", at: new Date(NOW - 60_000).toISOString() } : { state: "off", reason: null, name: null, at: null } }));
    return { answers, now };
  }
  const lost = new HostError("timeout", "no answer");
  const disabled = (label: string) => screen.getByLabelText(label).props.accessibilityState?.disabled === true;

  it("the setting read back later and confirmed off, the service as read 10 minutes ago: each with its own source and time; changing waits for the report, not the setting; read again, both current", async () => {
    const { answers, now } = nearbyHost();
    const clock = { ...still, at: NOW - 600_000, now: () => clock.at };
    const given = made(supervisorOf(answers), { clock });
    await open(given); // Read 10 minutes ago: on, listed
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    await press("Turn off discovery…");
    answers.changeRemote.mockImplementationOnce(async () => {
      now.nearby = false;
      now.revision = 2;
      return Promise.reject(lost); // Applied there, its answer lost
    });
    await press("Turn off discovery");
    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    await act(async () => {
      await given.remote.load(); // Fails: both as last read
    });
    clock.at = NOW - 120_000;
    await press("Check original change"); // The setting read back 2 minutes ago: off, current
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByText("The nearby access setting is off on My Mac. My Mac's report on the service is from 10 min ago: listed on this network; not confirmed now.")).toBeTruthy();
    expect(screen.getByText(/Confirmed by My Mac · 2 min ago/)).toBeTruthy(); // The setting's own time
    expect(screen.queryByText(/setting is as last read/)).toBeNull(); // Never the confirmed setting said otherwise
    expect(screen.getByText("Changing it waits until My Mac's report on the service is read again.")).toBeTruthy();
    expect(disabled("Allow discovery")).toBe(true);

    clock.at = NOW;
    await press("Refresh status");
    expect(screen.queryByText(/report on the service is from/)).toBeNull(); // No longer as last read
    expect(screen.getByText("Reported for this setting: stopped.")).toBeTruthy(); // The report kept, as it is now
    expect(screen.getByText("The nearby access setting is off on My Mac. The service has stopped, as the Host reports.")).toBeTruthy();
    expect(disabled("Allow discovery")).toBe(false);
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
  });

  it("the setting confirmed off, the service never read: the report said not confirmed yet, never that the service is off; read, current", async () => {
    const { answers, now } = nearbyHost();
    const records = new MemoryRecords();
    const first = made(supervisorOf(answers), { records });
    await first.remote.load();
    answers.changeRemote.mockImplementationOnce(async () => {
      now.nearby = false;
      now.revision = 2;
      return Promise.reject(lost);
    });
    await first.remote.change("nearby", false);
    first.remote.leave();

    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    const again = made(supervisorOf(answers), { records });
    await open(again); // Its first reading fails: nothing known
    await press("Check original change"); // The setting read back: off, current; the report never read
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByText("The nearby access setting is off on My Mac. My Mac's report on the service isn't confirmed yet.")).toBeTruthy();
    expect(screen.getByText("Changing it waits until My Mac's report on the service is read again.")).toBeTruthy();
    await press("Refresh status");
    expect(screen.getByText("The nearby access setting is off on My Mac. The service has stopped, as the Host reports.")).toBeTruthy();
    expect(disabled("Allow discovery")).toBe(false);
  });

  it("control: both current, on: how the service runs, nothing waiting", async () => {
    const { answers } = nearbyHost();
    await open(made(supervisorOf(answers)));
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    expect(screen.getByText("My Mac is listed on this network. Finding it does not grant access.")).toBeTruthy();
    expect(screen.queryByText(/Changing it waits/)).toBeNull();
  });
});

describe("a setting turned off and the Host's report on the service, each its own (review of 0b011ffa, P3)", () => {
  /** A Host whose setting and service report change apart: a change answered saves the setting at
   * the next revision; the report moves only as `report` says (the Host applies it after). */
  function apart(what: "nearby" | "relay") {
    const answers = host(true);
    const setting = { nearby: what === "nearby", relay: what === "relay", revision: 1 };
    const report = { revision: 1, state: what === "nearby" ? "announced" : "linked" };
    answers.remoteSetting.mockImplementation(async () => ({ host_id: "hostid-a", setting: { nearby: setting.nearby, outside: true, relay: setting.relay, revision: setting.revision, request_id: null, changed_at: null }, request: null }));
    answers.remoteStatus.mockImplementation(async () => ({
      ...statusOf("candidate", [OUTSIDE]),
      revision: report.revision,
      nearby: what === "nearby" ? { state: report.state as never, reason: null, name: report.state === "announced" ? "Studio" : null, at: null } : { state: "off", reason: null, name: null, at: null },
      relay: what === "relay" ? { state: report.state as never, service: "relay.example.org", route: null, problem: null, at: null, published_at: null, publish_problem: null } : { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null },
    }));
    answers.changeRemote.mockImplementation(async (change) => {
      setting.nearby = change.access.nearby;
      setting.relay = change.access.relay;
      setting.revision = change.baseRevision + 1;
      return settingOf(change.access.outside, setting.revision, { request_id: change.requestId, state: "applied", revision: setting.revision, access: change.access });
    });
    return { answers, report };
  }
  const page = { nearby: ["Nearby devices", "Turn off discovery…", "Turn off discovery"], relay: ["Relay service on My Mac", "Turn off relay…", "Turn off relay"] } as const;
  const was = { nearby: ["Listed on this network", "listed on this network"], relay: ["Linked", "linked"] } as const;

  it.each(["nearby", "relay"] as const)("%s turned off: the setting confirmed off; the report from before the setting kept, its result and time, never said running now nor stopped", async (what) => {
    const { answers } = apart(what);
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row(page[what][0]));
    await press(page[what][1]);
    await press(page[what][2]);
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
    expect(given.remote.snapshot().setting).toMatchObject({ freshness: "current", value: { revision: 2 } });
    expect(given.remote.snapshot().status).toMatchObject({ freshness: "current", value: { revision: 1 } }); // Not read since
    await press(row("Other ways to connect"));
    await press(row(page[what][0]));
    const off = what === "nearby" ? "The nearby access setting is off on My Mac." : "The relay setting is off on My Mac.";
    expect(screen.getByText(`${off} My Mac's report on the service is from before this setting (${was[what][1]}): whether it has applied isn't confirmed yet.`)).toBeTruthy();
    expect(screen.getByText(was[what][0])).toBeTruthy(); // The report's own result, kept
    expect(screen.getByText("Reported before this setting: whether it has applied isn't confirmed yet.")).toBeTruthy();
    expect(screen.queryByText(/stopped/)).toBeNull();
    expect(screen.getByLabelText("Refresh status")).toBeTruthy();
  });

  it.each([
    ["stopped", { revision: 2, state: "off" }, "Reported for this setting: stopped.", "The service has stopped, as the Host reports."],
    ["still running, unlike the setting", { revision: 2, state: "linked" }, "Reported for this setting: the service doesn't match it.", "My Mac reports the service still linked under this setting, unlike it: read again."],
  ] as const)("relay turned off, then the Host reports it %s: said as its report for this setting says", async (_case, next, card, line) => {
    const { answers, report } = apart("relay");
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
    await press("Turn off relay…");
    await press("Turn off relay");
    report.revision = next.revision;
    report.state = next.state;
    await act(async () => {
      await given.remote.load();
    });
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
    expect(screen.getByText(card)).toBeTruthy();
    expect(screen.getByText(new RegExp(`^The relay setting is off on My Mac\\. ${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`))).toBeTruthy();
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
  });

  it("relay turned off, then a reading failing: the report as last read, its result and own time; read again, current", async () => {
    const { answers, report } = apart("relay");
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
    await press("Turn off relay…");
    await press("Turn off relay");
    answers.remoteStatus.mockRejectedValueOnce(new HostError("unreachable", "no route"));
    await act(async () => {
      await given.remote.load();
    });
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
    expect(screen.getByText(/My Mac's report on the service is from .+: linked; not confirmed now\./)).toBeTruthy();
    expect(screen.getByText(/Last answered by My Mac .+ · not current/)).toBeTruthy();
    report.revision = 2;
    report.state = "off";
    await press("Refresh status");
    expect(screen.getByText("Reported for this setting: stopped.")).toBeTruthy();
  });
});

describe("the Host's report says the revision it applied, its services as they run (review of 9ce9d6b1, P2)", () => {
  /** A Host that saves a setting at once and applies it after: its report keeps the revision it
   * last applied, and the relay as it runs, until the test says the application is done
   * (`report`); a setting's revision moving never moves the report. */
  function applying(relayOn: boolean) {
    const answers = host(true);
    const setting = { relay: relayOn, revision: 1 };
    const report = { revision: 1, relay: relayOn ? "linked" : "off" };
    answers.remoteSetting.mockImplementation(async () => ({ host_id: "hostid-a", setting: { nearby: false, outside: true, relay: setting.relay, revision: setting.revision, request_id: null, changed_at: null }, request: null }));
    answers.remoteStatus.mockImplementation(async () => ({
      ...statusOf("candidate", [OUTSIDE]),
      revision: report.revision,
      relay: { state: report.relay as never, service: "relay.example.org", route: null, problem: null, at: null, published_at: null, publish_problem: null },
    }));
    answers.changeRemote.mockImplementation(async (change) => {
      setting.relay = change.access.relay;
      setting.revision = change.baseRevision + 1;
      // Its answer: the setting it saved (the relay as asked), at the next revision.
      return { host_id: "hostid-a", setting: { ...change.access, revision: setting.revision, request_id: change.requestId, changed_at: null }, request: { request_id: change.requestId, state: "applied", revision: setting.revision, access: change.access } };
    });
    return { answers, report };
  }
  const disabled = (label: string) => screen.getByLabelText(label).props.accessibilityState?.disabled === true;
  const relayPage = async () => {
    await press(row("Other ways to connect"));
    await press(row("Relay service on My Mac"));
  };

  it("relay turned off: while it is still closing, readings keep the report from before (linked); closed, stopped; nothing said stopped before", async () => {
    const { answers, report } = applying(true);
    const given = made(supervisorOf(answers));
    await open(given);
    await relayPage();
    await press("Turn off relay…");
    await press("Turn off relay");
    // Still closing: a reading answers with the revision applied before, the relay linked.
    await act(async () => {
      await given.remote.load();
    });
    await relayPage();
    expect(screen.getByText("The relay setting is off on My Mac. My Mac's report on the service is from before this setting (linked): whether it has applied isn't confirmed yet.")).toBeTruthy();
    expect(screen.getByText("Reported before this setting: whether it has applied isn't confirmed yet.")).toBeTruthy();
    expect(screen.queryByText(/stopped/)).toBeNull();
    expect(screen.getByLabelText("Refresh status")).toBeTruthy();
    expect(disabled("Turn on relay service…")).toBe(true); // Never changed over it
    expect(screen.getByText("Changing it waits until My Mac's report on the service is read again.")).toBeTruthy();

    report.revision = 2; // Closed: applied
    report.relay = "off";
    await press("Refresh status");
    expect(screen.getByText("The relay setting is off on My Mac. The service has stopped, as the Host reports.")).toBeTruthy();
    expect(disabled("Turn on relay service…")).toBe(false);
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
  });

  it("relay turned off, its close failing: the report stays from before, never said stopped nor still applying; applied later, stopped", async () => {
    const { answers, report } = applying(true);
    const given = made(supervisorOf(answers));
    await open(given);
    await relayPage();
    await press("Turn off relay…");
    await press("Turn off relay");
    // Its application failed: the Host keeps revision 1, the relay linked, reading after reading.
    for (let i = 0; i < 2; i += 1) {
      await act(async () => {
        await given.remote.load();
      });
    }
    await relayPage();
    expect(screen.getByText("Reported before this setting: whether it has applied isn't confirmed yet.")).toBeTruthy();
    expect(screen.queryByText(/still applying|stopped/)).toBeNull();
    report.revision = 2; // Applied later (the Host applying it again)
    report.relay = "off";
    await press("Refresh status");
    expect(screen.getByText("Reported for this setting: stopped.")).toBeTruthy();
    expect(answers.changeRemote).toHaveBeenCalledTimes(1);
  });

  it("relay turned on, the report from before (off): said from before wherever it shows (the lead, its card, Other ways to connect); never as running now; applied, current", async () => {
    const { answers, report } = applying(false);
    const given = made(supervisorOf(answers));
    await open(given);
    await relayPage();
    await press("Turn on relay service…");
    await press("Use the relay");
    await press(row("Other ways to connect"));
    expect(screen.getByLabelText(/^Relay service on My Mac, As last read · Off · Last answered by My Mac/)).toBeTruthy(); // Its summary
    await press(row("Relay service on My Mac"));
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy(); // Never titled as running
    expect(screen.getByText("My Mac's report on the service is from before this setting (off): whether it has applied isn't confirmed yet.")).toBeTruthy();
    expect(screen.getAllByText("As last read · Off").length).toBeGreaterThan(0); // Its card
    expect(screen.getByLabelText("Refresh status")).toBeTruthy();

    report.revision = 2;
    report.relay = "linked";
    await press("Refresh status");
    expect(screen.getByRole("header", { name: "Relay service connected" })).toBeTruthy();
  });
});
