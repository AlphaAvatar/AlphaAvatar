/**
 * A Host's remote access as a device's page, over the real service, the real store of evidence
 * and a stand-in supervisor: read only, whatever the device holds (the Host's own user alone
 * changes it, on its computer); each fact with its source and time; the Host's own network said
 * as its word, apart from what this device verified from outside by its own check.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useMemo, type ReactNode } from "react";

import { Shell, type Crumb } from "../../src/components/shell/shell";
import { TextProvider } from "../../src/i18n";
import { runtimeLock } from "../../src/platform/storage/lock";
import { HostError, type RemoteSetting, type RemoteStatus } from "../../src/protocol";
import { RemoteAccessScreen, type RemoteFrame, type RemoteView } from "../../src/screens/settings/hosts/host/access/remote/RemoteAccessScreen";
import { ReachEvidence } from "../../src/services/hosts/host/access/remote/evidence";
import { HostRemoteAccess } from "../../src/services/hosts/host/access/remote/remote-access";
import type { BorrowedSupervisor } from "../../src/services/hosts/host/connection/connection-supervisor";
import type { ConnectionState } from "../../src/services/hosts/host/connection/connection-view";
import type { HostClient } from "../../src/services/hosts/host/connection/host-client";
import type { HostEntry } from "../../src/services/hosts/host-registry";
import { useRemoteAccess } from "../../src/services/react";
import { settle } from "../support/clock";
import { NOW, connected, lost, savedHost } from "../support/screens";
import { MemoryRecords } from "../support/stores";
import { englishShown } from "../support/no-english";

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
    remoteSetting: jest.fn(async (_request: { id: string; baseRevision: number } | null): Promise<RemoteSetting> => settingOf(enabled, enabled ? 1 : 0)),
    remoteStatus: jest.fn(async (): Promise<RemoteStatus> => status),
  };
}

/** What the page asked of the Host, by name: reading only, whatever this device holds. */
const asked: string[] = [];

function supervisorOf(answers: ReturnType<typeof host>, network: "cellular" | "wifi" = "cellular") {
  const noted = new Proxy(answers, { get: (target, name) => (asked.push(String(name)), target[name as keyof typeof target]) });
  return {
    subscribe: () => () => undefined,
    snapshot: () => ({}) as never,
    refresh: () => undefined,
    toJSON: () => ({}) as never,
    operate: jest.fn(async <T,>(work: (c: HostClient, signal: AbortSignal) => Promise<T>): Promise<T> => {
      return work(noted as unknown as HostClient, new AbortController().signal);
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
  const remote = new HostRemoteAccess(() => entry, supervisor, new ReachEvidence({ records, lock }), {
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

/** Nothing on the page changes remote access: no switch, nothing to turn on or off, allow or use. */
const nothingToChange = () => {
  expect(screen.queryAllByRole("switch")).toEqual([]);
  expect(screen.queryAllByRole("button").map((one) => one.props.accessibilityLabel as string).filter((label) => /^(Enable|Turn|Allow|Use the relay)/.test(label))).toEqual([]);
};
const OWNER = "To change it, open AlphaAvatar on the Host’s computer: only the Host’s owner can change remote access.";

describe("Remote access of a Host, read only on a device", () => {
  it.each([[["manage"]], [["pair"]], [["manage", "pair"]]] as [("manage" | "pair")[]][])("holding %p: off, confirmed by the Host with when; changed on the Host's computer only; nothing offered to change it, nothing asked but to read it", async (scopes) => {
    asked.length = 0;
    await open(made(supervisorOf(host(false)), { scopes }));
    expect(screen.getAllByRole("header", { name: "Remote access" })[0]).toBeTruthy();
    expect(screen.getByText("My Mac · View only on this device.")).toBeTruthy();
    expect(screen.getByText("Remote access is off")).toBeTruthy();
    expect(screen.getByText("My Mac confirmed this setting. You can still connect on the local network.")).toBeTruthy();
    expect(screen.getByText(OWNER)).toBeTruthy();
    nothingToChange();
    expect([...new Set(asked)].sort()).toEqual(["remoteSetting", "remoteStatus"]);
  });

  it("on: the Host's network as its word; a check from here verifies over cellular, with this device, network and time (Connection facts); still nothing to change", async () => {
    const given = made(supervisorOf(host(true), "cellular"));
    await open(given, connected(given.entry, { route: { address: OUTSIDE, kind: "remote", network: "cellular" } }));
    expect(screen.getByText("Remote access is on")).toBeTruthy();
    expect(screen.getByText("Routes published · not verified from outside")).toBeTruthy();
    await press("Check connection");
    nothingToChange();
    await press(row("Connection facts"));
    expect(screen.getByRole("header", { name: "Connection facts" })).toBeTruthy();
    expect(screen.getByLabelText(/^Last external verification, AlphaAvatar on iPhone · Cellular · just now\sVerified by this device · just now/)).toBeTruthy();
    expect(screen.getByLabelText(/^Current connection, Connected · Direct internet connection · Cellular/)).toBeTruthy();
    expect(screen.getByLabelText(/^This check, Cellular · just now\sReached · https:\/\/8\.8\.4\.4:8092/)).toBeTruthy();
    expect(screen.getByLabelText(/^Saved Host identity, My Mac · hostid-a\sThis Host is still saved on this device\./)).toBeTruthy();
    nothingToChange();
  });

  it("a route reached over Wi-Fi is no verification from outside: said so, and the Host's network is its own word", async () => {
    const given = made(supervisorOf(host(true, statusOf("candidate", [OUTSIDE])), "wifi"));
    await open(given);
    await act(() => given.remote.check());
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

  it("the Host not answering: what this device verified is history only; a failed check from outside is never said verified", async () => {
    for (const reached of [true, false]) {
      const supervisor = supervisorOf(host(true), "cellular");
      (supervisor.reachOver as jest.Mock).mockImplementation(async () => ({ network: "cellular", changed: false, reached, problem: reached ? null : "timeout" }));
      const given = made(supervisor);
      await open(given);
      await act(() => given.remote.check());
      await open(given, lost(connected(given.entry)));
      await press(row("Connection facts"));
      if (reached) expect(screen.getByLabelText(/^Last verified from outside, AlphaAvatar on iPhone · Cellular · just now\sHistory only · Current remote connection unknown/)).toBeTruthy();
      else {
        expect(screen.queryByText(/verified access/)).toBeNull();
        expect(screen.getByLabelText(/^Last verified from outside, None on this device/)).toBeTruthy();
        expect(screen.getByLabelText(/^Last failed check from outside, AlphaAvatar on iPhone · Cellular · just now · no route reached/)).toBeTruthy();
      }
    }
  });

  it("a setting read before and not since is said so wherever it shows: the setting, the Host's network, each part", async () => {
    const viewing = supervisorOf(host(true));
    const viewer = made(viewing);
    await open(viewer);
    (viewing.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => viewer.remote.load());
    expect(screen.getAllByText("Last confirmed by My Mac just now · not confirmed now")).toHaveLength(1);
    expect(screen.getByText("Last answered by My Mac just now · not current")).toBeTruthy();
    await press(row("Other ways to connect"));
    expect(screen.getByLabelText("Nearby devices, As last read · Off · Last confirmed by My Mac just now · not confirmed now")).toBeTruthy();
    expect(screen.getByLabelText("Relay service on My Mac, As last read · Off · Last confirmed by My Mac just now · not confirmed now")).toBeTruthy();
  });

  it("while a check runs, a setting read before and not since is still said so, apart from the check's progress", async () => {
    const supervisor = supervisorOf(host(true));
    let reached: (value: unknown) => void = () => undefined;
    (supervisor.reachOver as jest.Mock).mockImplementation(() => new Promise((resolve) => (reached = resolve)));
    const given = made(supervisor, { routes: [{ address: OUTSIDE, source: "host" as const, trust: { kind: "pinned" as const, pins: ["k"], confirmedAt: "2026-12-01T00:00:00Z" } }] });
    await open(given);
    (supervisor.operate as jest.Mock).mockImplementation(async () => Promise.reject(new HostError("unreachable", "gone")));
    await act(() => given.remote.load());
    const checking = given.remote.check();
    await act(() => settle());
    expect(screen.getByText("Last confirmed by My Mac just now · not confirmed now")).toBeTruthy();
    expect(screen.getByLabelText("Checking…").props.accessibilityState).toMatchObject({ busy: true });
    reached({ network: "cellular", changed: false, reached: true, problem: null });
    await act(() => checking);
  });

  it("a route the Host's settings keep open (a public IP, an EIP) is said while remote access is off", async () => {
    const EIP = "https://47.100.1.2:8092";
    const status = { ...statusOf("off"), entries: [{ address: EIP, source: "configured" as const, reach: "public" as const, switched: false }] };
    await open(made(supervisorOf(host(false, status))));
    expect(screen.getByText("Remote access is off, but My Mac's settings keep a route from outside open: turning remote access off does not close it.", { exact: false })).toBeTruthy();
    expect(screen.getByText(new RegExp(`${EIP.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} · Set on the Host · public address`))).toBeTruthy();
  });

  it("reading refused (this device's credential gone): no access, nothing of the Host shown, nothing offered", async () => {
    const answers = host(true);
    answers.remoteSetting.mockImplementation(async () => Promise.reject(new HostError("unauthorized", "no credential", { status: 401, code: "unauthorized" })));
    await open(made(supervisorOf(answers)));
    expect(screen.getByRole("header", { name: "Remote access can’t be read here" })).toBeTruthy();
    expect(screen.getByText("My Mac didn’t accept this device’s access.")).toBeTruthy();
    expect(screen.queryByLabelText(row("Connection facts"))).toBeNull();
    nothingToChange();
  });

  it.each([false, true])("in Chinese (remote access on: %p) shows no English the Chinese says otherwise, the note on who changes it included", async (on) => {
    await open(made(supervisorOf(host(on))), undefined, "zh-Hans");
    expect(screen.getByText("如需修改，请在 Host 所在的电脑上打开 AlphaAvatar：只有 Host 的所有者可以修改远程访问。")).toBeTruthy();
    expect(englishShown(["Access"])).toEqual([]); // This harness's path, in English
    nothingToChange();
  });
});

describe("review of 7206f47c", () => {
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
  });});

describe("Other ways in: on this network and the relay (KD-63)", () => {
  it("devices on this network and the relay, as read: each with its source and time, on a page of its own, nothing to switch", async () => {
    await open(made(supervisorOf(host(true))));
    await press(row("Other ways to connect"));
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();
    expect(screen.getByLabelText(/^Nearby devices, Off · Confirmed by My Mac · just now/)).toBeTruthy();
    expect(screen.getByLabelText(/^Relay service on My Mac, Off · Confirmed by My Mac · just now/)).toBeTruthy();
    await press(row("Nearby devices")); // Off: its own page, no asking
    expect(screen.getByRole("header", { name: "Nearby devices" })).toBeTruthy();
    expect(screen.getByText("The nearby access setting is off on My Mac. The service has stopped, as the Host reports.")).toBeTruthy();
    expect(screen.getByText(OWNER)).toBeTruthy();
    nothingToChange();
    await back();
    await press(row("Relay service on My Mac"));
    expect(screen.getByRole("header", { name: "Relay service on My Mac" })).toBeTruthy();
    nothingToChange();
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
  });});

describe("the page's own views (Figma R0, A0, AY, AR)", () => {
  it("R0: once read, its two ways on (Connection facts, Other ways to connect); none before", async () => {
    const answers = host(true);
    let release = (_value: RemoteSetting) => undefined as void;
    answers.remoteSetting.mockImplementationOnce(() => new Promise<RemoteSetting>((done) => (release = done)));
    const given = made(supervisorOf(answers));
    try {
      await open(given);
      expect(screen.queryByLabelText(row("Connection facts"))).toBeNull(); // Not read yet
      release(settingOf(true, 1));
      await act(() => settle());
      await act(() => given.remote.load());
      expect(screen.getByLabelText("Connection facts, Network and previous checks")).toBeTruthy();
      expect(screen.getByLabelText("Other ways to connect, Nearby devices and encrypted relay")).toBeTruthy();
    } finally {
      release(settingOf(true, 1));
    }
  });

  it("A0: this device's relay use is a row of its own; Back returns to the page", async () => {
    const onRelayUse = jest.fn();
    await open(made(supervisorOf(host(true))), undefined, "en", { onRelayUse });
    await press(row("Other ways to connect"));
    expect(screen.getByText("My Mac · The services it offers, and how this device connects.")).toBeTruthy();
    expect(screen.queryByText(/Advanced settings/)).toBeNull(); // No such page in the App yet
    await press(row("Relay use on this device"));
    expect(onRelayUse).toHaveBeenCalledTimes(1);
    await back();
    expect(screen.queryByRole("header", { name: "Other ways to connect" })).toBeNull();
    expect(screen.getByLabelText(row("Other ways to connect"))).toBeTruthy();
  });

  it("Back returns to the view a page was opened from; opened on the relay, Back leaves the page", async () => {
    const onExit = jest.fn();
    await open(made(supervisorOf(host(true))), undefined, "en", { start: "relay", onExit });
    await back(); // The view opened on: out of the page
    expect(onExit).toHaveBeenCalledTimes(1);
    onExit.mockClear();
    await open(made(supervisorOf(host(true))), undefined, "en", { onExit });
    await press(row("Other ways to connect"));
    await press(row("Nearby devices"));
    await back();
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy(); // Not out of the page
    await press(row("Relay service on My Mac"));
    await back();
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();
    expect(onExit).not.toHaveBeenCalled();
  });

  it("AY: nearby on, its fact and the pairing it still needs; nothing to turn off", async () => {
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
    nothingToChange();
  });

  it("AR: the relay linking says so and is read again by Refresh status", async () => {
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
    nothingToChange();
  });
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
    nothingToChange();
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

  it("P2, in Chinese: the relay connected, then as last read: no English the Chinese says otherwise", async () => {
    const answers = parts(announced, linked);
    const given = made(supervisorOf(answers));
    await open(given, undefined, "zh-Hans", { start: "relay" });
    expect(englishShown(["Access"])).toEqual([]); // This harness's path, in English
    answers.remoteStatus.mockRejectedValueOnce(lost());
    await act(async () => {
      await given.remote.load();
    });
    expect(englishShown(["Access"])).toEqual([]); // This harness's path, in English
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
    await back("Other ways to connect");
    expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();
    await press(row("Relay service on My Mac"));
    expect(crumbs()).toEqual(["Access", "Other ways to connect"]);
    await back("Other ways to connect");
    await back("Remote access");
    // The page itself (titled by where it stands), its own ways on, Access above it.
    expect(screen.getByLabelText(row("Other ways to connect"))).toBeTruthy();
    expect(crumbs()).toEqual(["Access"]);
  });

  it("P3: opened on the Host's relay service from Access: its path is Access, which leaves the page", async () => {
    const onExit = jest.fn();
    await open(made(supervisorOf(parts(announced, linked))), undefined, "en", { start: "relay", onExit });
    expect(crumbs()).toEqual(["Access"]);
    await back("Access");
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe("the setting and the Host's report on the service, each its own, as its owner changed it", () => {
  /** A Host whose owner turns a part off: the setting saved at once (revision 2), its report
   * still for the revision it applied before (`report`) until it applies it. */
  function apart(what: "nearby" | "relay") {
    const answers = host(true);
    const setting = { on: true, revision: 1 };
    const report = { revision: 1, on: true };
    answers.remoteSetting.mockImplementation(async () => ({ host_id: "hostid-a", setting: { nearby: what === "nearby" && setting.on, outside: true, relay: what === "relay" && setting.on, revision: setting.revision, request_id: null, changed_at: null }, request: null }));
    answers.remoteStatus.mockImplementation(async () => ({
      ...statusOf("candidate", [OUTSIDE]),
      revision: report.revision,
      nearby: what === "nearby" && report.on ? { state: "announced", reason: null, name: "Studio", at: new Date(NOW - 60_000).toISOString() } : { state: "off", reason: null, name: null, at: null },
      relay: what === "relay" && report.on ? { state: "linked", service: "relay.example.org", route: null, problem: null, at: new Date(NOW - 60_000).toISOString(), published_at: null, publish_problem: null } : { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null },
    }));
    return { answers, setting, report };
  }
  const was = { nearby: ["Listed on this network", "listed on this network"], relay: ["Linked", "linked"] } as const;
  const name = { nearby: "Nearby devices", relay: "Relay service on My Mac" } as const;
  const off = { nearby: "The nearby access setting is off on My Mac.", relay: "The relay setting is off on My Mac." } as const;

  it.each(["nearby", "relay"] as const)("%s turned off by its owner: the setting confirmed off; the report from before the setting kept, its result and time, never said running now nor stopped; applied, stopped", async (what) => {
    const { answers, setting, report } = apart(what);
    const given = made(supervisorOf(answers));
    await open(given);
    await press(row("Other ways to connect"));
    await press(row(name[what]));
    setting.on = false;
    setting.revision = 2;
    await act(async () => {
      await given.remote.load();
    });
    expect(screen.getByText(`${off[what]} My Mac's report on the service is from before this setting (${was[what][1]}): whether it has applied isn't confirmed yet.`)).toBeTruthy();
    expect(screen.getByText(was[what][0])).toBeTruthy(); // The report's own result, kept
    expect(screen.getByText("Reported before this setting: whether it has applied isn't confirmed yet.")).toBeTruthy();
    expect(screen.queryByText(/stopped/)).toBeNull();
    expect(screen.getByLabelText("Refresh status")).toBeTruthy();

    report.revision = 2;
    report.on = false;
    await press("Refresh status");
    expect(screen.getByText("Reported for this setting: stopped.")).toBeTruthy();
    expect(screen.getByText(`${off[what]} The service has stopped, as the Host reports.`)).toBeTruthy();
    nothingToChange();
  });

  it("the relay turned off, the report for it still linked: said unlike the setting, read again", async () => {
    const { answers, setting, report } = apart("relay");
    const given = made(supervisorOf(answers));
    await open(given, undefined, "en", { start: "relay" });
    setting.on = false;
    setting.revision = 2;
    report.revision = 2; // Applied, yet its service still linked
    await act(async () => {
      await given.remote.load();
    });
    expect(screen.getByText("Reported for this setting: the service doesn't match it.")).toBeTruthy();
    expect(screen.getByText("The relay setting is off on My Mac. My Mac reports the service still linked under this setting, unlike it: read again.")).toBeTruthy();
    expect(screen.getByLabelText("Refresh status")).toBeTruthy();
  });
});
