/**
 * The pairing page over the App's real runtime: its real routes (expo-router's testing router),
 * the real pairing service and registry, a stand-in Host on a stand-in network, and in-memory
 * storage whose operations a test fails or holds. What only the page shows: leaving it (up the
 * path, any other page) ends a choosing of the Host paired not written yet, and coming back goes on
 * with it, asking the Host nothing again.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Slot } from "expo-router";
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";

import Start from "../../src/app/index";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import HostOverview from "../../src/app/settings/host/[id]/index";
import Hosts from "../../src/app/settings/hosts";
import Settings from "../../src/app/settings/index";
import Welcome from "../../src/app/welcome";
import Workbench from "../../src/app/workbench";
import { NavigationFlows } from "../../src/components/shell/navigation";
import { runtimeLock } from "../../src/platform/storage/lock";
import { AppServicesProvider } from "../../src/services/react";
import { AppRuntime } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeNetwork, counterKey, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const HTTPS = "https://192.168.1.20:8091";
const OWN_KEY = "k".repeat(43);
const CODE = "ABCD-EFGH";

let clock: FakeClock;
let network: FakeNetwork;
let records: MemoryRecords;
let host: FakeHost;
let runtime: AppRuntime;
let locks = 0;

beforeEach(() => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  records = new MemoryRecords();
  host = new FakeHost();
  host.certificate = { key: OWN_KEY, trusted: false, own: true };
  host.code = CODE;
  network.hosts.set(HTTPS, host);
  locks += 1;
  let ids = 0;
  runtime = new AppRuntime({
    records,
    secrets: new MemorySecrets(),
    lock: runtimeLock(`pairing-page-${locks}`),
    transport: network,
    activity: new FakeActivity(),
    network: new FakeDeviceNetwork(),
    newId: () => `id-${(ids += 1)}`,
    newKey: counterKey(),
    sha256: async (text) => sha256Hex(text),
    crypto: testCrypto,
    clock,
  });
});

const invitation = () =>
  `alphaavatar://pair?v=2&ik=${host.identity.identityKey}&code=${CODE}&g=${host.generation}` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent(HTTPS)}&spki=${OWN_KEY}`;

const press = (label: string | RegExp) => act(() => fireEvent.press(screen.getByLabelText(label)));
/** The page above, in Settings' path (here a phone's: only the one just above is a link). */
const up = (label: string) => act(() => fireEvent.press(screen.getByRole("link", { name: label })));
/** Up the path from a page of Add a Host to the Hosts: Add Host, then Hosts (each closing it to there). */
const upToHosts = async () => {
  await up("Add Host");
  await up("Hosts");
};
/** Add a Host's Open invitation (D00), from the Hosts. */
const openInvitation = async () => {
  await press("Add Host");
  await press(/^Open an invitation, /);
};
const settled = () => act(() => settle());
/** Changes sent to the Host: a request, a confirmation, a withdrawal (not reads, not challenges). */
const changes = () => network.received.filter((request) => request.method !== "GET" && request.path !== "/api/host/challenge").length;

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
      index: Start,
      interaction: Interaction,
      workbench: Workbench,
      welcome: Welcome,
      pair: Pair,
      "settings/index": Settings,
      "settings/hosts": Hosts,
      "settings/host/[id]/index": HostOverview,
    },
    { initialUrl: "/workbench" },
  );
  // The testing router turns Jest's fake timers on; the App's own time is the runtime's clock,
  // so settling (storage, services) takes real turns of the event loop.
  jest.useRealTimers();
  await settled();
}

/** From the Hosts, Add Host: paired with the invitation, approved, confirmed; its choosing here
 * then failing (storage refusing that one write). The page shows O24. */
async function confirmedNotChosen(): Promise<string> {
  await app();
  await press("Settings");
  await press(/^Hosts, /);
  await openInvitation();
  await act(() => fireEvent.changeText(screen.getByLabelText("Invitation link"), invitation()));
  await press("Review device");
  await press("Continue"); // This tab (C21B)
  await settled();
  await press("Request access");
  await settled();
  records.faults.fail("set", 1, { skip: 2 }); // Approved and confirmed stages written; choosing not
  host.approve(host.lastRequest);
  await act(async () => {
    await clock.advance(2_000);
    await settle();
  });
  expect(screen.getByText("Access not saved")).toBeTruthy();
  const [entry] = runtime.services.registry.snapshot().hosts;
  expect(entry?.credential.stage).toBe("confirmed");
  expect(runtime.services.registry.snapshot().selectedId).toBeNull();
  return entry!.id;
}

describe("O24: confirmed by the Host, not saved here", () => {
  it("offers saving again and changing the save mode (a browser), never asking the Host again", async () => {
    await confirmedNotChosen();
    const asked = changes();
    expect(screen.getByText("Only saving needs to finish. You don't need to ask for approval again.")).toBeTruthy();
    expect(screen.getByLabelText("Change save mode")).toBeTruthy();
    expect(screen.queryByLabelText("Request access")).toBeNull();
    expect(changes()).toBe(asked);
  });
});

describe("a request waiting while its Host is disconnected here (review of 79730374, P2)", () => {
  it("says the wait is paused and nothing is sent; connected again, it goes on", async () => {
    await app();
    await press("Settings");
    await press(/^Hosts, /);
    await openInvitation();
    await act(() => fireEvent.changeText(screen.getByLabelText("Invitation link"), invitation()));
    await press("Review device");
    await press("Continue"); // This tab (C21B)
    await settled();
    await press("Request access");
    await settled();
    const id = runtime.services.registry.snapshot().hosts[0]!.id;
    await act(() => runtime.services.registry.setConnected(id, false));
    await settled();
    expect(screen.getByText(/waiting is paused and nothing is sent/)).toBeTruthy();
    expect(screen.queryByLabelText("Request access")).toBeNull(); // Never asked again

    await act(() => runtime.services.registry.setConnected(id, true));
    await settled();
    expect(screen.queryByText(/waiting is paused/)).toBeNull();
  });
});

describe("O24: the Host confirmed this device, saving that here failed, the record still approved (review of 79730374, P5)", () => {
  it("shows O24 with saving again and changing the save mode, asking the Host nothing again", async () => {
    await app();
    await press("Settings");
    await press(/^Hosts, /);
    await openInvitation();
    await act(() => fireEvent.changeText(screen.getByLabelText("Invitation link"), invitation()));
    await press("Review device");
    await press("Continue"); // This tab (C21B)
    await settled();
    await press("Request access");
    await settled();
    records.faults.fail("set", 1, { skip: 1 }); // Approved written; confirmed not
    host.approve(host.lastRequest);
    await act(async () => {
      await clock.advance(2_000);
      await settle();
    });
    expect(runtime.services.registry.snapshot().hosts[0]?.credential.stage).toBe("approved");
    expect(screen.getByText("Access not saved")).toBeTruthy();
    expect(screen.getByLabelText("Change save mode")).toBeTruthy();
    const asked = changes();
    await press("Retry saving");
    await settled();
    expect(runtime.services.registry.snapshot().hosts[0]?.credential.stage).toBe("confirmed");
    expect(changes()).toBe(asked + 1); // Confirmed again by its credential: no new request
  });
});

describe("the pairing page, left while its Host is being chosen", () => {
  it("Close before the choice is written: it is never written; back on the page, it is, nothing asked again", async () => {
    const entryId = await confirmedNotChosen();
    const asked = changes();
    const release = records.faults.hold("get", 1); // Choosing's own read of storage
    await press("Retry saving");
    await settled();
    expect(screen.getByText("Finishing your connection")).toBeTruthy();

    await upToHosts(); // Up the path to the Hosts: the pairing page left, nothing withdrawn
    expect(screen).toHavePathname("/settings/hosts");
    const writes = records.writes;
    release();
    await settled();
    // Left before it was written: no choice was made at all.
    expect(runtime.services.registry.snapshot().selectedId).toBeNull();
    expect(records.writes).toBe(writes);

    await openInvitation(); // The pairing page again: only the choosing is left, and done
    await settled();
    expect(screen).toHavePathname("/pair");
    expect(screen.getByText(/ is paired$/)).toBeTruthy(); // Figma KD
    expect(runtime.services.registry.snapshot().selectedId).toBe(entryId);
    expect(changes()).toBe(asked); // No request, no confirmation again
  });

  it("Close, then back on the page before the left choice has ended: it is chosen once it ends, on that page", async () => {
    const entryId = await confirmedNotChosen();
    const asked = changes();
    const release = records.faults.hold("get", 1); // Choosing's own read of storage
    await press("Retry saving");
    await settled();

    await upToHosts(); // Up the path to the Hosts: the pairing page left, nothing withdrawn
    expect(screen).toHavePathname("/settings/hosts");
    await openInvitation(); // Back while the choice left is still waiting on storage
    expect(screen).toHavePathname("/pair");
    expect(runtime.services.registry.snapshot().selectedId).toBeNull();

    const writes = records.writes;
    release();
    await settled();
    expect(screen.getByText(/ is paired$/)).toBeTruthy(); // Figma KD
    expect(runtime.services.registry.snapshot().selectedId).toBe(entryId);
    expect(records.writes).toBe(writes + 1); // Chosen once
    expect(changes()).toBe(asked); // No request, no confirmation again
  });

  it("left and back twice before the left choice has ended: chosen once, on the page shown", async () => {
    const entryId = await confirmedNotChosen();
    const asked = changes();
    const release = records.faults.hold("get", 1);
    await press("Retry saving");
    await settled();

    await upToHosts();
    await openInvitation();
    await upToHosts();
    await openInvitation();
    expect(screen).toHavePathname("/pair");

    const writes = records.writes;
    release();
    await settled();
    expect(screen.getByText(/ is paired$/)).toBeTruthy(); // Figma KD
    expect(runtime.services.registry.snapshot().selectedId).toBe(entryId);
    expect(records.writes).toBe(writes + 1);
    expect(changes()).toBe(asked);
  });

  it("left, and not back when the left choice ends: nothing chosen behind the page", async () => {
    await confirmedNotChosen();
    const release = records.faults.hold("get", 1);
    await press("Retry saving");
    await settled();
    await upToHosts();
    await press("Back to app"); // Further away
    const writes = records.writes;
    release();
    await settled();
    expect(runtime.services.registry.snapshot().selectedId).toBeNull();
    expect(records.writes).toBe(writes);
    expect(runtime.services.pairing.snapshot().step).toBe("confirming"); // Kept, for the page
  });

  it("Close once the choice is being written: it stays written, and is said so", async () => {
    const entryId = await confirmedNotChosen();
    const release = records.faults.hold("set"); // Choosing's write, under way
    await press("Retry saving");
    await settled();

    await upToHosts(); // Up the path to the Hosts: the pairing page left, nothing withdrawn
    expect(screen).toHavePathname("/settings/hosts");
    release();
    await settled();
    // Written before the page left took effect: it stands, and the pairing says it was saved.
    expect(runtime.services.registry.snapshot().selectedId).toBe(entryId);
    expect(runtime.services.pairing.snapshot()).toMatchObject({ step: "saved", entryId });
  });
});
