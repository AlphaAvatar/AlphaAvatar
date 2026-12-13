/**
 * Scanning the computer's code, and opening its invitation as a link (Figma Add Host C16–C18,
 * O20), over the App's real routes and runtime (the real pairing service and registry), a
 * stand-in Host on a stand-in network, and a stand-in camera, Settings and App activity: what is
 * read is opened as a link the system opens is, the same check, dedup and queue; nothing is sent
 * by scanning; the camera runs only while the page is in use.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Slot, router } from "expo-router";
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";

import Start from "../../src/app/index";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import Scan from "../../src/app/scan";
import Hosts from "../../src/app/settings/hosts";
import Settings from "../../src/app/settings/index";
import Welcome from "../../src/app/welcome";
import Workbench from "../../src/app/workbench";
import { NavigationFlows } from "../../src/components/shell/navigation";
import type { CameraAccess, CodePreviewProps, CodeScanner } from "../../src/platform/camera";
import type { LocalNetwork, LocalNetworkAccess } from "../../src/platform/network";
import { runtimeLock } from "../../src/platform/storage/lock";
import { AppServicesProvider } from "../../src/services/react";
import { AppRuntime } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeNetwork, counterKey, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

/** The camera: its access, and its view's last props (a code read through `onCode`). */
const mockCamera: { access: CameraAccess; asked: number; active: boolean | null; onCode: ((text: string) => void) | null } = { access: "granted", asked: 0, active: null, onCode: null };
const mockScanner: CodeScanner = {
  access: async () => mockCamera.access,
  ask: async () => ((mockCamera.asked += 1), mockCamera.access),
  Preview: ({ active, onCode }: CodePreviewProps) => {
    mockCamera.active = active;
    mockCamera.onCode = onCode;
    return null;
  },
};
/** Settings (opened, come back from) and the App's activity, as the routes read them. */
const mockSettings = { opened: 0, listeners: new Set<() => void>() };
const mockActivity = new FakeActivity();
jest.mock("../../src/platform/camera", () => ({ codeScanner: () => mockScanner }));
jest.mock("../../src/platform/environment", () => ({
  ...jest.requireActual<object>("../../src/platform/environment"),
  appFocus: () => mockActivity,
  systemSettings: () => ({
    open: async () => void (mockSettings.opened += 1),
    returned: (listener: () => void) => (mockSettings.listeners.add(listener), () => void mockSettings.listeners.delete(listener)),
  }),
}));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

/** The platform's Local Network setting: what it says now, and each watch (kept, however late
 * its `allowed` comes). */
const mockLocal: { said: LocalNetworkAccess; watches: { address: string; stopped: boolean; allowed: () => void }[] } = { said: "allowed", watches: [] };
const localNetwork: LocalNetwork = {
  check: async () => mockLocal.said,
  watch: (address, allowed) => {
    const watch = { address, stopped: false, allowed };
    mockLocal.watches.push(watch);
    return () => void (watch.stopped = true);
  },
};

const LAN = "https://192.168.1.20:8091";
const OTHER = "https://studio.local:8091"; // Its second route, not answering here
const OWN_KEY = "k".repeat(43);
const CODE = "ABCD-EFGH";

let clock: FakeClock;
let network: FakeNetwork;
let host: FakeHost;
let runtime: AppRuntime;
let locks = 0;

beforeEach(() => {
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  host = new FakeHost();
  host.certificate = { key: OWN_KEY, trusted: false, own: true };
  host.code = CODE;
  network.hosts.set(LAN, host);
  Object.assign(mockCamera, { access: "granted", asked: 0, active: null, onCode: null });
  mockSettings.opened = 0;
  mockSettings.listeners.clear();
  mockActivity.set(true);
  Object.assign(mockLocal, { said: "allowed", watches: [] });
  locks += 1;
  let ids = 0;
  runtime = new AppRuntime({
    records: new MemoryRecords(),
    secrets: new MemorySecrets(["remembered"]), // As the Keychain keeps them: no tab's session
    lock: runtimeLock(`scan-page-${locks}`),
    transport: network,
    activity: new FakeActivity(),
    network: new FakeDeviceNetwork(),
    newId: () => `id-${(ids += 1)}`,
    newKey: counterKey(),
    sha256: async (text) => sha256Hex(text),
    crypto: testCrypto,
    clock,
    client: "mobile",
    localNetwork,
  });
});

/** The Host's invitation, naming its two routes (`r` twice), as it makes one. */
const invitation = (generation = host.generation) =>
  `alphaavatar://pair?v=2&ik=${host.identity.identityKey}&code=${CODE}&g=${generation}` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent(LAN)}&r=${encodeURIComponent(OTHER)}&spki=${OWN_KEY}`;

const press = (label: string) => act(() => fireEvent.press(screen.getByLabelText(label)));
const settled = () => act(() => settle());
const read = (text: string) => act(() => mockCamera.onCode?.(text));
/** What the Host was asked: its version and identity (no change before the person asks). */
const asked = () => network.received.length;
const changes = () => network.received.filter((request) => request.method !== "GET" && request.path !== "/api/host/challenge").length;

async function app(initialUrl = "/pair") {
  const shown = await renderRouter(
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
      scan: Scan,
      "settings/index": Settings,
      "settings/hosts": Hosts,
    },
    { initialUrl },
  );
  jest.useRealTimers();
  await settled();
  return shown;
}

describe("scanning the computer's code", () => {
  it("from Add a Host (D00): Scan an invitation, the camera on; the Host's invitation read: checked as a link is, both its routes kept; nothing sent until asked; read again late, not again", async () => {
    await app("/welcome");
    await press("Scan an invitation, Scan the QR code from the Host you want to connect to.");
    expect(screen).toHavePathname("/scan");
    await settled();
    expect(mockCamera.active).toBe(true);
    const late = mockCamera.onCode!;

    await read(invitation());
    await settled();
    expect(screen).toHavePathname("/pair");
    expect(screen.getByLabelText("Request access")).toBeTruthy();
    const step = runtime.services.pairing.snapshot();
    expect(step).toMatchObject({ target: { routes: [LAN, OTHER], code: CODE } });
    expect(changes()).toBe(0);

    const before = asked();
    await act(() => late(invitation())); // The camera's callback, late, after the page was left
    await settled();
    expect(asked()).toBe(before);
  });

  it("a code that is no invitation: said, the camera still on, the Host never asked", async () => {
    await app("/scan");
    await read("https://example.com/menu");
    expect(screen.getByText(/isn't an AlphaAvatar invitation/)).toBeTruthy();
    expect(screen).toHavePathname("/scan");
    expect(mockCamera.active).toBe(true);
    expect(asked()).toBe(0);
  });

  it("review of 151bfd27: a callback taken while scanning; the App left (not active): delivered then, never taken; back, a new session: the old one still never taken, the new one is", async () => {
    await app("/scan");
    const old = mockCamera.onCode!;
    await act(() => mockActivity.set(false));
    await act(() => old(invitation()));
    await settled();
    expect(screen).toHavePathname("/scan");
    expect(asked()).toBe(0);

    await act(() => mockActivity.set(true));
    await settled();
    await act(() => old(invitation())); // The last session's, late
    await settled();
    expect(screen).toHavePathname("/scan");
    expect(asked()).toBe(0);
    await read(invitation()); // This session's
    await settled();
    expect(screen).toHavePathname("/pair");
    expect(changes()).toBe(0);
  });

  it("review of 151bfd27 and f34a8c1b: a callback delivered as the App stops being active, before the page shows it: never taken; back in front, scanning goes on and the next read is taken", async () => {
    await app("/scan");
    const old = mockCamera.onCode!;
    await act(() => {
      mockActivity.set(false); // Told at once; the page shows it at its next render
      old(invitation());
    });
    await settled();
    expect(screen).toHavePathname("/scan");
    expect(asked()).toBe(0);

    await act(() => mockActivity.set(true));
    await settled();
    expect(mockCamera.active).toBe(true);
    await read(invitation()); // The same code, still in view
    await settled();
    expect(screen).toHavePathname("/pair");
    expect(asked()).toBeGreaterThan(0);
    expect(changes()).toBe(0);
  });

  it.each([
    ["the system's Back", () => router.back()],
    ["another page opened over it", () => router.push("/settings/hosts")],
    ["the page replaced (gone)", () => router.replace("/workbench")],
  ])("review of 151bfd27: a callback taken while scanning, then %s: delivered late, never taken; the Host never asked", async (_what, away) => {
    const shown = await app("/workbench");
    await act(() => router.push("/scan"));
    await settled();
    expect(mockCamera.active).toBe(true);
    const old = mockCamera.onCode!;
    await act(() => away());
    await settled();
    const at = shown.getPathname();
    expect(at).not.toBe("/scan");
    await act(() => old(invitation()));
    await settled();
    expect(asked()).toBe(0);
    expect(changes()).toBe(0);
    expect(screen).toHavePathname(at);
    expect(runtime.services.pairing.snapshot().step).toBe("idle");
  });

  it("the App in the background: the camera off, nothing read; back in use, on again", async () => {
    await app("/scan");
    expect(mockCamera.active).toBe(true);
    await act(() => mockActivity.set(false));
    expect(mockCamera.active).toBe(false);
    await act(() => mockActivity.set(true));
    await settled();
    expect(mockCamera.active).toBe(true);
  });

  it("refused: Settings; turned on there and come back, scanning goes on by itself", async () => {
    mockCamera.access = "denied";
    await app("/scan");
    expect(screen.getByText("Allow camera access to scan")).toBeTruthy();
    await press("Open Settings");
    expect(mockSettings.opened).toBe(1);
    mockCamera.access = "granted";
    await act(() => mockSettings.listeners.forEach((listener) => listener()));
    await settled();
    expect(screen.getByText("Scan the computer's code")).toBeTruthy();
    expect(mockCamera.active).toBe(true);
  });

  it("not asked yet (O20): Enable camera asks the system once; the person allowing it, the camera on", async () => {
    mockCamera.access = "undetermined";
    await app("/scan");
    mockCamera.access = "granted";
    await press("Enable camera");
    await settled();
    expect(mockCamera.asked).toBe(1);
    expect(mockCamera.active).toBe(true);
  });

  it("a pairing waiting for approval: another invitation scanned waits for it to end (the pairing service's own queue)", async () => {
    await app();
    await act(() => fireEvent.changeText(screen.getByLabelText("Invitation"), invitation()));
    await press("Continue checking");
    await settled();
    await press("Request access");
    await settled();
    expect(runtime.services.pairing.snapshot().step).toBe("waiting");

    await act(() => router.push("/scan"));
    await settled();
    await read(invitation("fedcba9876543210"));
    await settled();
    expect(screen).toHavePathname("/pair");
    expect(screen.getByText(/A new invitation is waiting/)).toBeTruthy();
    expect(runtime.services.pairing.snapshot().step).toBe("waiting");
  });
});

describe("an invitation opened as a link (the system opening it)", () => {
  it("the App started by it (cold start): its routes all kept, checked", async () => {
    await app(`/pair?${invitation().slice("alphaavatar://pair?".length)}`);
    await settled();
    expect(screen.getByLabelText("Request access")).toBeTruthy();
    expect(runtime.services.pairing.snapshot()).toMatchObject({ target: { routes: [LAN, OTHER] } });
  });

  it("the App already running, on another page: opened over it, checked", async () => {
    await app("/workbench");
    await act(() => router.push(`/pair?${invitation().slice("alphaavatar://pair?".length)}`));
    await settled();
    expect(screen).toHavePathname("/pair");
    expect(screen.getByLabelText("Request access")).toBeTruthy();
  });
});

describe("Local Network access, as the pairing page shows it (C18)", () => {
  it("review of f34a8c1b: shown, iOS watched; the page left: the watch stopped, its late allowed checks nothing and ends nothing; back on the page: watched again, and allowed, checked by itself", async () => {
    mockLocal.said = "blocked";
    network.hosts.delete(LAN);
    await app(`/pair?${invitation().slice("alphaavatar://pair?".length)}`);
    await settled();
    expect(screen.getByText("Allow local network access")).toBeTruthy();
    expect(mockLocal.watches).toMatchObject([{ address: LAN, stopped: false }]);

    await act(() => router.push("/settings/hosts")); // Another page
    await settled();
    expect(mockLocal.watches[0]!.stopped).toBe(true);
    const before = asked();
    network.hosts.set(LAN, host);
    await act(() => mockLocal.watches[0]!.allowed());
    await settled();
    expect(asked()).toBe(before);
    expect(runtime.services.pairing.snapshot()).toMatchObject({ step: "unreachable", localNetwork: "blocked" });

    await act(() => router.back());
    await settled();
    expect(screen).toHavePathname("/pair");
    expect(mockLocal.watches).toHaveLength(2);
    await act(() => mockLocal.watches[1]!.allowed());
    await settled();
    expect(screen.getByLabelText("Request access")).toBeTruthy();
    expect(changes()).toBe(0);
  });
});
