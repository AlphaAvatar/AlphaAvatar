/**
 * The save mode with the real router and a runtime over stand-in storage (Figma O42–O47): from
 * a Host's Connection, asked first, the new copy verified before it is used; the move is the
 * service's, so leaving the page and coming back finds it as it stands; a move not known is
 * checked, never made again; Disconnect and Reconnect from the same page, a disconnect whose
 * result is not known checked by reading storage again, never made again.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Slot, router } from "expo-router";
import { act, fireEvent, renderRouter, screen, within } from "expo-router/testing-library";

import Settings from "../../src/app/settings/index";
import HostConnection from "../../src/app/settings/host/[id]/connection";
import HostOverview from "../../src/app/settings/host/[id]/index";
import HostSaveMode from "../../src/app/settings/host/[id]/save-mode";
import Hosts from "../../src/app/settings/hosts";
import Workbench from "../../src/app/workbench";
import { NavigationFlows } from "../../src/components/shell/navigation";
import { runtimeLock } from "../../src/platform/storage/lock";
import type { HostRegistry } from "../../src/services/hosts/host-registry";
import { AppServicesProvider } from "../../src/services/react";
import { AppRuntime } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeIdentity, FakeNetwork, counterKey, savePaired, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const HERE = "http://127.0.0.1:8091";
let clock: FakeClock;
let network: FakeNetwork;
let records: MemoryRecords;
let secrets: MemorySecrets;
let runtime: AppRuntime;
let locks = 0;
let id: string;

beforeEach(async () => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  records = new MemoryRecords();
  secrets = new MemorySecrets();
  locks += 1;
  let ids = 0;
  runtime = new AppRuntime({
    records,
    secrets,
    lock: runtimeLock(`save-mode-page-${locks}`),
    transport: network,
    activity: new FakeActivity(),
    network: new FakeDeviceNetwork(),
    newId: () => `id-${(ids += 1)}`,
    newKey: counterKey(),
    sha256: async (text) => sha256Hex(text),
    crypto: testCrypto,
    clock,
    client: "browser",
  });
  const host = new FakeHost(new FakeIdentity());
  network.hosts.set(HERE, host);
});

const press = (label: string | RegExp) => act(() => fireEvent.press(screen.getByLabelText(label)));
const settled = () => act(() => settle());
const copies = () => [...secrets.values].filter(([name]) => name.startsWith(`alphaavatar.credential.${id}.`)).map(([, kept]) => kept.persistence);

async function app(): Promise<void> {
  await renderRouter(
    {
      _layout: () => (
        <AppServicesProvider runtime={runtime}>
          <NavigationFlows>
            <Slot />
          </NavigationFlows>
        </AppServicesProvider>
      ),
      workbench: Workbench,
      "settings/index": Settings,
      "settings/hosts": Hosts,
      "settings/host/[id]/index": HostOverview,
      "settings/host/[id]/connection": HostConnection,
      "settings/host/[id]/save-mode": HostSaveMode,
    },
    { initialUrl: "/workbench" },
  );
  jest.useRealTimers();
  await settled();
  const entry = await act(() => savePaired(runtime.services.registry as HostRegistry, network.hosts.get(HERE)!, HERE, "synthetic-credential-of-this-host-0123456"));
  id = entry.id;
  await act(() => runtime.services.registry.select(id));
  await settled();
}

describe("the save mode, from a Host's Connection", () => {
  it("asked first, then moved and verified; leaving and coming back finds the move as it stands", async () => {
    await app();
    await press("Settings");
    await act(() => runtimeRouterTo(`/settings/host/${id}`));
    await press(/^Connection details, /);
    expect(screen).toHavePathname(`/settings/host/${id}/connection`);
    expect(screen.getByText("This tab")).toBeTruthy();
    await press(/^Save mode, This tab/);
    expect(screen).toHavePathname(`/settings/host/${id}/save-mode`);
    expect(screen.getByText("Move saved access?")).toBeTruthy();
    expect(screen.getByLabelText("Connection details")).toBeTruthy(); // The page above, in its path

    const release = secrets.faults.hold("set");
    await press("Move saved access");
    expect(screen.getByText("Verifying the new saved copy")).toBeTruthy();
    await press("Connection details"); // Left while the copy is written
    expect(screen).toHavePathname(`/settings/host/${id}/connection`);
    await press(/^Save mode, /);
    expect(screen.getByText("Verifying the new saved copy")).toBeTruthy(); // As it stands

    release();
    await settled();
    expect(screen.getAllByText("Saved in Remember").length).toBeGreaterThan(0);
    expect(copies()).toEqual(["remembered"]);
    const asked = network.received.filter((request) => request.method !== "GET" && request.path !== "/api/host/challenge").length;
    expect(asked).toBe(0); // Nothing sent to the Host for it
    await press("Continue");
    expect(screen).toHavePathname(`/settings/host/${id}/connection`);
    expect(screen.getByText("Remember · This website")).toBeTruthy();
  });

  it("not known: both copies kept, checked from the page, never moved again", async () => {
    await app();
    await act(() => runtimeRouterTo(`/settings/host/${id}/save-mode`));
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get", 1, { skip: 1 });
    await press("Move saved access");
    expect(screen.getByText("Save-mode result unknown")).toBeTruthy();
    expect(copies().sort()).toEqual(["remembered", "session"]);

    const writes = secrets.values.size;
    await press("Check local save");
    expect(screen.getAllByText("Saved in Remember").length).toBeGreaterThan(0);
    expect(copies()).toEqual(["remembered"]);
    expect(secrets.values.size).toBe(writes - 1);
  });

  it("Disconnect from the Connection page keeps the Host saved, its credential and the save mode; Reconnect resumes", async () => {
    await app();
    await act(() => runtimeRouterTo(`/settings/host/${id}/connection`));
    await press("Disconnect…");
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Disconnect")));
    await settled();
    expect(screen.getAllByText("Disconnected on this device").length).toBeGreaterThan(0);
    expect(runtime.services.connections.of(id).snapshot().supervision).toBe("disconnected");
    expect(runtime.services.registry.snapshot().hosts[0]).toMatchObject({ disconnected: true, credential: { state: "held", persistence: "session" } });

    await press("Reconnect");
    await settled();
    expect(runtime.services.connections.of(id).snapshot().supervision).toBe("active");
  });
});

describe("a change whose result is not known, from a Host's Connection details", () => {
  it("a disconnect (LC09): Continue checking reads the saved Hosts again, and never disconnects again", async () => {
    await app();
    await act(() => runtimeRouterTo(`/settings/host/${id}/connection`));
    const setConnected = jest.spyOn(runtime.services.registry, "setConnected");
    await settled();
    await press("Disconnect…");
    records.faults.fail("set", 1, { done: true, outcome: "unknown" }); // Written, but it cannot say
    records.faults.fail("get", 1, { skip: 1 }); // Nor can reading it back (the change's own read first)
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Disconnect")));
    await settled();
    expect(screen.getByText("Checking your change")).toBeTruthy();
    expect(screen.queryByLabelText("Disconnect…")).toBeNull();

    await press("Continue checking");
    await settled();
    expect(screen.queryByText("Checking your change")).toBeNull();
    expect(screen.getAllByText("Disconnected on this device").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Reconnect")).toBeTruthy();
    expect(setConnected).toHaveBeenCalledTimes(1);
  });
});

/** Show `path` in Settings' place, as its own pages move. */
async function runtimeRouterTo(path: string): Promise<void> {
  router.replace(path);
  await settle();
}
