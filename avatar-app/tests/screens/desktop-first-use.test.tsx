/**
 * The desktop application's first use over the App's real runtime and real routes (expo-router's
 * testing router): this computer's Host found and connected by the application, with no address,
 * code, approval or prompt, and the App going on into use; its management service started from
 * the page where it is not running; beside a remote Host the user chose, which stays chosen.
 * The application's link is a stand-in (tests/support/local-host.ts) to a stand-in Host: the
 * native side, WKWebView and the real Host are not here. Every Host and key is synthetic.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Slot, router } from "expo-router";
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";

import Start from "../../src/app/index";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import HostOverview from "../../src/app/settings/host/[id]/index";
import HostAccessRoute from "../../src/app/settings/host/[id]/access";
import Hosts from "../../src/app/settings/hosts";
import Settings from "../../src/app/settings/index";
import Welcome from "../../src/app/welcome";
import { NavigationFlows } from "../../src/components/shell/navigation";
import { runtimeLock } from "../../src/platform/storage/lock";
import { AppServicesProvider } from "../../src/services/react";
import { AppRuntime } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeIdentity, FakeNetwork, counterKey, savePaired, sha256Hex, testCrypto } from "../support/fake-hosts";
import { FakeLocalLink, SOCKET } from "../support/local-host";
import { MemoryRecords, MemorySecrets } from "../support/stores";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

let clock: FakeClock;
let network: FakeNetwork;
let link: FakeLocalLink;
let records: MemoryRecords;
let secrets: MemorySecrets;
let runtime: AppRuntime;
let locks = 0;

beforeEach(() => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  network.hosts.set(SOCKET, new FakeHost(new FakeIdentity()));
  link = new FakeLocalLink(network);
  records = new MemoryRecords();
  secrets = new MemorySecrets(["remembered"]); // As the Keychain keeps them: no tab's session
  locks += 1;
  let ids = 0;
  runtime = new AppRuntime({
    records,
    secrets,
    lock: runtimeLock(`desktop-${locks}`),
    transport: network,
    activity: new FakeActivity(),
    network: new FakeDeviceNetwork(),
    newId: () => `id-${(ids += 1)}`,
    newKey: counterKey(),
    sha256: async (text) => sha256Hex(text),
    crypto: testCrypto,
    clock,
    localHost: link,
    client: "desktop",
  });
});

const settled = () => act(() => settle());
const press = (label: string | RegExp) => act(() => fireEvent.press(screen.getByLabelText(label)));

async function app(initialUrl = "/"): Promise<void> {
  await renderRouter(
    {
      _layout: () => (
        <AppServicesProvider runtime={runtime}>
          <NavigationFlows>
            <Slot />
          </NavigationFlows>
        </AppServicesProvider>
      ),
      index: Start,
      interaction: Interaction,
      welcome: Welcome,
      pair: Pair,
      "settings/index": Settings,
      "settings/hosts": Hosts,
      "settings/host/[id]/index": HostOverview,
      "settings/host/[id]/connection": () => null,
      "settings/host/[id]/access": HostAccessRoute,
    },
    { initialUrl },
  );
  // The testing router turns Jest's fake timers on; the App's own time is the runtime's clock.
  jest.useRealTimers();
  await settled();
  await settled();
}

describe("the desktop application, opened for the first time", () => {
  it("is the desktop application by what it does: secrets saved, Host keys seen, named after this computer", () => {
    expect(runtime.services.client).toEqual({ kind: "desktop", sessionSecrets: false, seesKeys: true, deviceName: "AlphaAvatar on Test Mac" });
  });

  it("connects this computer's Host by itself and goes on into the App: no address, code, approval or prompt", async () => {
    await app();
    expect(screen).toHavePathname("/interaction");
    const [entry] = runtime.services.registry.snapshot().hosts;
    expect(entry).toMatchObject({ local: true, routes: [] });
    expect(runtime.services.registry.snapshot().selectedId).toBe(entry!.id);
    expect(runtime.services.supervisor.snapshot().authorization).toMatchObject({ value: { state: "owner" } });
    expect(network.received.filter((request) => request.method !== "GET")).toEqual([]); // No request, approval or challenge
    expect(network.authenticated()).toEqual([]);
    await expect(secrets.names()).resolves.toEqual([]); // No credential made
  });

  it("the management service not running: says so; started from the page, the App goes on", async () => {
    link.state = { state: "stopped", owned: false, problem: null };
    await app();
    expect(screen).toHavePathname("/welcome");
    expect(screen.getByText("Management service is stopped")).toBeTruthy();
    expect(screen.getByText("Starting this service does not start Avatar. Other Hosts remain available.")).toBeTruthy();
    await press("Start management service");
    await settled();
    expect(link.starts).toBe(1);
    expect(screen).toHavePathname("/interaction");
  });

  it("is a page of Settings' Hosts (O74–O81): its path and Back to app, no step or Close of getting started; Connection details once saved", async () => {
    link.state = { state: "stopped", owned: false, problem: null };
    await app();
    expect(screen).toHavePathname("/welcome");
    expect(screen.getByRole("link", { name: "Back to app" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Hosts" })).toBeTruthy(); // The page above (a phone's path)
    expect(screen.queryByLabelText("Close Onboarding")).toBeNull();
    expect(screen.queryByText(/^THIS COMPUTER$|Verify & pair/)).toBeNull();
    expect(screen.queryByLabelText("Connection details")).toBeNull(); // Nothing saved yet
    await press("Start management service");
    await settled();
    expect(screen).toHavePathname("/interaction");

    await act(() => router.push("/welcome"));
    await settled();
    expect(screen.getByText(/^Connected to /)).toBeTruthy();
    const [entry] = runtime.services.registry.snapshot().hosts;
    await press("Connection details");
    expect(screen).toHavePathname(`/settings/host/${entry!.id}/connection`);
  });

  it("failed to start (O77): its reason shown, tried again from the page; no Other Hosts there", async () => {
    link.state = { state: "failed", owned: false, problem: "Port 8091 is in use" };
    link.startsAs = { state: "failed", owned: false, problem: "Port 8091 is in use" };
    await app();
    expect(screen.getByText("Couldn't start the service")).toBeTruthy();
    expect(screen.getByText("Port 8091 is in use")).toBeTruthy();
    expect(screen.queryByLabelText("Other Hosts")).toBeNull();
    await press("Try again");
    await settled();
    expect(link.starts).toBe(1);
    expect(screen).toHavePathname("/welcome"); // Still not running: nothing connected
    expect(runtime.services.registry.snapshot().hosts).toEqual([]);
  });

  it("another Host found on this computer: reviewed (O80, O81) before it is used, never used by itself", async () => {
    await app();
    const [before] = runtime.services.registry.snapshot().hosts;
    network.hosts.set(SOCKET, new FakeHost(new FakeIdentity())); // A home made afresh, say
    await act(async () => link.change(link.state)); // The application says the Host running changed
    await settled();
    await act(() => router.push("/welcome"));
    await settled();
    expect(screen.getByText("The local Host has changed")).toBeTruthy();
    expect(screen.queryByLabelText("Use this Host")).toBeNull(); // Not before it is reviewed
    await press("Review Host");
    expect(screen.getByText("Review this computer's Host")).toBeTruthy();
    await press("Back");
    expect(screen.getByText("The local Host has changed")).toBeTruthy();
    expect(runtime.services.registry.snapshot().hosts).toEqual([before]); // Nothing changed meanwhile
    await press("Review Host");
    await press("Use this Host");
    await settled();
    const [now] = runtime.services.registry.snapshot().hosts;
    expect(now).toMatchObject({ local: true });
    expect(now!.identity.identityKey).not.toBe(before!.identity.identityKey);
  });

  it("another Host found while one is under review (O81): back to O80 for the one found, nothing used; the one confirmed is the one reviewed", async () => {
    await app();
    const [before] = runtime.services.registry.snapshot().hosts;
    const b = new FakeHost(new FakeIdentity());
    network.hosts.set(SOCKET, b);
    await act(async () => link.change(link.state));
    await settled();
    await act(() => router.push("/welcome"));
    await settled();
    await press("Review Host");
    expect(screen.getByText(`Host ID ${b.identity.hostId}`)).toBeTruthy();
    const c = new FakeHost(new FakeIdentity()); // Found while B's review is shown
    network.hosts.set(SOCKET, c);
    await act(async () => link.change(link.state));
    await settled();
    expect(screen.getByText("The local Host has changed")).toBeTruthy();
    expect(screen.queryByLabelText("Use this Host")).toBeNull();
    expect(runtime.services.registry.snapshot().hosts).toEqual([before]);
    await press("Review Host");
    expect(screen.getByText(`Host ID ${c.identity.hostId}`)).toBeTruthy();
    await press("Use this Host");
    await settled();
    const [now] = runtime.services.registry.snapshot().hosts;
    expect(now!.identity).toMatchObject({ hostId: c.identity.hostId, identityKey: c.identity.identityKey });
  });

  it("the update written but its answer lost: not confirmed, never \"kept\"; Check again shows B saved", async () => {
    await app();
    const b = new FakeHost(new FakeIdentity());
    network.hosts.set(SOCKET, b);
    await act(async () => link.change(link.state));
    await settled();
    await act(() => router.push("/welcome"));
    await settled();
    await press("Review Host");
    records.faults.fail("set", 1, { done: true, outcome: "unknown" }); // Written, the answer lost
    records.faults.fail("get", 1, { skip: 1 }); // Read back: no answer either
    await press("Use this Host");
    await settled();
    expect(screen.getByText("Couldn't confirm the update")).toBeTruthy();
    expect(screen.queryByText(/is kept/)).toBeNull();
    expect(screen.queryByLabelText("Use this Host")).toBeNull(); // Not replaced again from here
    await press("Check again");
    await settled();
    const [now] = runtime.services.registry.snapshot().hosts;
    expect(now!.identity).toMatchObject({ hostId: b.identity.hostId, identityKey: b.identity.identityKey });
    expect(screen).toHavePathname("/interaction");
  });

  it("a Host of another release on this computer: an update is needed, nothing read from it or saved", async () => {
    const other = new FakeHost(new FakeIdentity());
    other.version = "0.0.1";
    network.hosts.set(SOCKET, other);
    await app();
    expect(screen).toHavePathname("/welcome");
    expect(screen.getByText("An update is needed")).toBeTruthy();
    expect(screen.getByText("This App and this computer's management service can't work together yet.")).toBeTruthy();
    expect(runtime.services.registry.snapshot().hosts).toEqual([]);
    expect(link.starts).toBe(0); // Its service runs: not started again
  });

  it("beside a remote Host the user chose: listed on this computer, the choice kept; its Access page asks the application's window, and says what it answered", async () => {
    const away = new FakeHost(new FakeIdentity());
    network.hosts.set("http://127.0.0.1:8092", away);
    await runtime.start();
    const remote = await savePaired(runtime.services.registry as never, away, "http://127.0.0.1:8092", "synthetic-credential-for-the-remote-host-012");
    await runtime.services.registry.select(remote.id);
    await app("/settings/hosts");
    const mine = runtime.services.registry.snapshot().hosts.find((host) => host.local)!;
    expect(runtime.services.registry.snapshot().selectedId).toBe(remote.id);
    expect(screen.getByText(`${mine.name} · This computer`)).toBeTruthy();
    // Each row its own Host's connection: both connected, each said as its own.
    expect(screen.getByText("Connected · Your Host on this computer")).toBeTruthy();
    expect(screen.getByText("Connected · Paired · manage")).toBeTruthy();

    await press(new RegExp(`^${mine.name} · This computer, `));
    await settled();
    expect(screen).toHavePathname(`/settings/host/${mine.id}`);
    expect(screen.queryByLabelText("Pair this Host")).toBeNull();
    await press("Overview"); // The section menu (a phone): the function shown
    await act(() => fireEvent.press(screen.getByRole("menuitem", { name: "Access" })));
    await settled();
    // This computer's Access: the application's window asked, the page saying what it answered.
    expect(screen).toHavePathname(`/settings/host/${mine.id}/access`);
    expect(link.opened).toBe(1);
    // Both still connected, each its own.
    expect(runtime.services.connections.of(remote.id).snapshot().authorization).toMatchObject({ value: { state: "authorized" } });
    expect(runtime.services.connections.of(mine.id).snapshot().authorization).toMatchObject({ value: { state: "owner" } });
  });
});
