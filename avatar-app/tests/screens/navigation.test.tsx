/**
 * Leaving pages with the real router (expo-router's `renderRouter`, the App's own route modules
 * and the same layout of open flows as the root's), over stand-in services: Close returns to the
 * page a flow was entered from, however many of its pages were visited; Settings opened from
 * getting started closes back to it, and getting started hands over to Settings only when it
 * finishes; "Back to Hosts" goes to the Hosts; pressing Settings while it is open adds nothing
 * (Figma Navigation ownership 3401:4237).
 */
import { describe, expect, it, jest } from "@jest/globals";
import { Slot, router, useNavigationContainerRef } from "expo-router";
import { act, fireEvent, renderRouter, screen, testRouter } from "expo-router/testing-library";
import { useEffect, type ReactNode } from "react";

import Start from "../../src/app/index";
import Install from "../../src/app/install";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import Hosts from "../../src/app/settings/hosts";
import HostConfiguration from "../../src/app/settings/host/[id]/configuration";
import HostConnection from "../../src/app/settings/host/[id]/connection";
import HostOverview from "../../src/app/settings/host/[id]/index";
import Settings from "../../src/app/settings/index";
import Preferences from "../../src/app/settings/preferences/index";
import Language from "../../src/app/settings/preferences/language";
import Welcome from "../../src/app/welcome";
import Workbench from "../../src/app/workbench";
import { NavigationFlows, OpenFlows } from "../../src/components/shell/navigation";
import type { ConnectionView } from "../../src/services/connection/connection-view";
import type { RegistrySnapshot } from "../../src/services/hosts/host-registry";
import type { PairingStep } from "../../src/services/pairing/pairing";
import { AppPreferences } from "../../src/services/preferences/app-preferences";
import { AppServicesProvider } from "../../src/services/react";
import type { AppRuntime } from "../../src/services/runtime";
import type { LocalHostStep } from "../../src/services/hosts/local-host";
import { connected, savedHost, NO_LOCAL_HOST, connectionsOf, DESKTOP, MOBILE } from "../support/screens";
import { MemoryRecords } from "../support/stores";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

// The system's links: the router subscribes to them through expo-linking (which the router's
// test library stands in for); the URL handling after it is the router's own.
const system: { link: ((event: { url: string }) => void) | null } = { link: null };
jest.requireMock<Record<string, unknown>>("expo-linking").addEventListener = (_type: string, listener: (event: { url: string }) => void) => {
  system.link = listener;
  return { remove: () => undefined };
};

/** Where the page shown is in the history: its entry's key. */
function entryKey(shown: { getRouterState(): unknown }): string | undefined {
  const state = shown.getRouterState() as { routes: { state?: { index: number; routes: { key: string }[] } }[] };
  const pages = state.routes[0]?.state;
  return pages?.routes[pages.index]?.key;
}

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => value,
    set(next: T) {
      value = next;
      listeners.forEach((listener) => listener());
    },
  };
}

/** Services as the routes borrow them: one saved Host, managed, read; pairing idle. `desktop`: the
 * desktop application, its saved Host this computer's, at this step of finding it (saved by
 * default). */
function services({ desktop = false, step }: { readonly desktop?: boolean; readonly step?: LocalHostStep } = {}) {
  const entry = desktop ? savedHost({ address: null, routes: [], local: true }) : savedHost();
  const localHost = desktop ? { ...NO_LOCAL_HOST, ...store<LocalHostStep>(step ?? { step: "saved", entryId: entry.id }) } : NO_LOCAL_HOST;
  const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [entry], selectedId: entry.id });
  const supervisor = store<ConnectionView>(connected(entry));
  const pairing = store<PairingStep>({ step: "idle" });
  const runtime = {
    start: async () => undefined,
    services: {
      registry: { ...registry, select: jest.fn(async () => undefined), forget: jest.fn(async () => undefined) },
      supervisor: { ...supervisor, refresh: jest.fn() },
      connections: connectionsOf({ ...supervisor, refresh: jest.fn() }),
      localHost,
      client: desktop ? DESKTOP : MOBILE, // The App on a device (the tests run as iOS)
      preferences: new AppPreferences({ records: new MemoryRecords() }),
      pairing: { ...pairing, queued: () => null, begin: jest.fn(async () => undefined), attach: jest.fn(), detach: jest.fn(), beginLocal: jest.fn(async () => undefined), localEntry: jest.fn(async () => null), request: jest.fn(), stopWaiting: jest.fn(), resume: jest.fn(async () => undefined), withdraw: jest.fn(async () => undefined), cancel: jest.fn(() => pairing.set({ step: "idle" })) },
    },
  } as unknown as AppRuntime;
  return { runtime, pairing };
}

/** The router's navigation container, to restore a history state as the browser's Forward does
 * (a RESET to the state saved for that entry, its keys included). */
const container: { current: ReturnType<typeof useNavigationContainerRef> | null } = { current: null };

function Container() {
  const ref = useNavigationContainerRef();
  useEffect(() => {
    container.current = ref;
  }, [ref]);
  return null;
}

/** The App's routes, under the root layout's providers (no fonts, stand-in services). */
async function app(initialUrl: string, options: { readonly desktop?: boolean; readonly step?: LocalHostStep } = {}) {
  const made = services(options);
  const Layout = ({ children }: { readonly children?: ReactNode }) => (
    <AppServicesProvider runtime={made.runtime}>
      <Container />
      <NavigationFlows>{children ?? <Slot />}</NavigationFlows>
    </AppServicesProvider>
  );
  const shown = await renderRouter(
    {
      _layout: () => <Layout />,
      index: Start,
      interaction: Interaction,
      workbench: Workbench,
      welcome: Welcome,
      install: Install,
      pair: Pair,
      "settings/index": Settings,
      "settings/preferences/index": Preferences,
      "settings/preferences/language": Language,
      "settings/hosts": Hosts,
      "settings/host/[id]/index": HostOverview,
      "settings/host/[id]/configuration": HostConfiguration,
      "settings/host/[id]/connection": HostConnection,
    },
    { initialUrl },
  );
  return { ...made, shown };
}

const press = (label: string) => act(() => fireEvent.press(screen.getByLabelText(label)));

describe("this computer's page in the desktop application, with the real router", () => {
  const STOPPED: LocalHostStep = { step: "service", service: { state: "stopped", owned: false, problem: null } };

  it("opened from Settings: Manage this Host hands over to it, and closing Settings returns where Settings was opened from", async () => {
    await app("/workbench", { desktop: true });
    await press("Settings");
    await press("Set up a device");
    expect(screen).toHavePathname("/welcome");
    expect(screen.getByText("Connected to My Mac")).toBeTruthy();
    await press("Manage this Host");
    expect(screen).toHavePathname("/settings/host/host-a");
    await press("Back to Hosts");
    expect(screen).toHavePathname("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it("opened from Settings: Other Hosts opens Settings over it, closing back to it; then it closes where it was opened from", async () => {
    await app("/workbench", { desktop: true, step: STOPPED });
    await press("Settings");
    await press("Set up a device");
    await press("Other Hosts");
    expect(screen).toHavePathname("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/welcome");
    expect(screen.getByText("Management service is stopped")).toBeTruthy();
    await press("Close Onboarding");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it("opened directly: Manage this Host's Settings closes where getting started belongs; Other Hosts closes back to this page", async () => {
    await app("/welcome", { desktop: true });
    await press("Manage this Host");
    expect(screen).toHavePathname("/settings/host/host-a");
    await press("Back to Hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/interaction");

    await app("/welcome", { desktop: true, step: STOPPED });
    await press("Other Hosts");
    expect(screen).toHavePathname("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/welcome");
  });
});

describe("leaving pages with the real router", () => {
  it("closes getting started opened from Settings back to Settings, however many of its pages were visited", async () => {
    await app("/interaction");
    await press("Settings");
    expect(screen).toHavePathname("/settings");
    await press("Set up a device");
    expect(screen).toHavePathname("/welcome");
    await press("Installation guide");
    expect(screen).toHavePathname("/install");
    await press("Connect to a Host"); // Back to the first page of getting started: still one flow.
    expect(screen).toHavePathname("/welcome");
    await press("Installation guide");
    await press("Close Onboarding");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/interaction");
  });

  it("closes pairing opened from the Hosts back to the Hosts", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Open Hosts");
    await press("Add Host");
    expect(screen).toHavePathname("/pair");
    await press("Close Onboarding");
    expect(screen).toHavePathname("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  describe("a local request declined, withdrawn, or its access removed after approval (O33, O39): Review access", () => {
    const ENDED = { kind: "local" as const, requestId: "Zm9yLXRoZS10ZXN0LTAwMQ", address: "http://127.0.0.1:8091", deviceName: "AlphaAvatar in a browser" };
    const HERE = { kind: "local", address: ENDED.address, routes: [ENDED.address], code: "", generation: null, expected: null, deviceName: ENDED.deviceName, persistence: "remembered" }; // As the App on a device asks it: what its Keychain keeps

    it("from the Hosts: reviews this Host again on the same page, asking nothing; Close still returns to the Hosts", async () => {
      const { runtime, pairing } = await app("/workbench");
      await press("Settings");
      await press("Open Hosts");
      await press("Add Host");
      await act(() => pairing.set({ step: "rejected", entryId: "e", of: ENDED }));
      await press("Review access");
      const service = runtime.services.pairing as unknown as { begin: jest.Mock; request: jest.Mock };
      expect(service.begin).toHaveBeenCalledWith(HERE);
      expect(service.request).not.toHaveBeenCalled();
      expect(screen).toHavePathname("/pair");
      await press("Close Onboarding");
      expect(screen).toHavePathname("/settings/hosts");
    });

    it("access removed after approval (left), from the Hosts: reviews this Host again, asking nothing; Close returns to the Hosts", async () => {
      const { runtime, pairing } = await app("/workbench");
      await press("Settings");
      await press("Open Hosts");
      await press("Add Host");
      await act(() => pairing.set({ step: "left", entryId: "e", of: ENDED }));
      expect(screen.getByText("This device's access removed")).toBeTruthy();
      await press("Review access");
      const service = runtime.services.pairing as unknown as { begin: jest.Mock; request: jest.Mock };
      expect(service.begin).toHaveBeenCalledWith(HERE);
      expect(service.request).not.toHaveBeenCalled();
      expect(screen).toHavePathname("/pair");
      await press("Close Onboarding");
      expect(screen).toHavePathname("/settings/hosts");
    });

    it("access removed after approval (left), from getting started: the same; Close returns to Settings", async () => {
      const { runtime, pairing } = await app("/workbench");
      await press("Settings");
      await press("Set up a device");
      await press("Open invitation");
      await act(() => pairing.set({ step: "left", entryId: "e", of: ENDED }));
      await press("Review access");
      const service = runtime.services.pairing as unknown as { begin: jest.Mock; request: jest.Mock };
      expect(service.begin).toHaveBeenCalledWith(HERE);
      expect(service.request).not.toHaveBeenCalled();
      expect(screen).toHavePathname("/pair");
      await press("Close Onboarding");
      expect(screen).toHavePathname("/settings");
    });

    it("from getting started: reviews this Host again on the same page; Close returns as it would have without it", async () => {
      const { runtime, pairing } = await app("/workbench");
      await press("Settings");
      await press("Set up a device");
      expect(screen).toHavePathname("/welcome");
      await press("Open invitation");
      expect(screen).toHavePathname("/pair");
      await act(() => pairing.set({ step: "withdrawn", entryId: "e", of: ENDED }));
      await press("Review access");
      const service = runtime.services.pairing as unknown as { begin: jest.Mock; request: jest.Mock };
      expect(service.begin).toHaveBeenCalledWith(HERE);
      expect(service.request).not.toHaveBeenCalled();
      expect(screen).toHavePathname("/pair");
      await press("Close Onboarding");
      expect(screen).toHavePathname("/settings"); // Getting started opened from Settings closes back to it
    });
  });

  it("goes back to the Hosts from a Host's connection page, reached from its overview or its column alike", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Open Hosts");
    await press("My Mac, manage");
    expect(screen).toHavePathname("/settings/host/host-a");
    await press("Connection details");
    expect(screen).toHavePathname("/settings/host/host-a/connection");
    await press("Back to Hosts");
    expect(screen).toHavePathname("/settings/hosts");

    await press("My Mac, manage");
    await press("Connection"); // The column's page.
    expect(screen).toHavePathname("/settings/host/host-a/connection");
    await press("Back to Hosts");
    expect(screen).toHavePathname("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it("adds nothing when Settings is pressed while open: one Close leaves", async () => {
    await app("/interaction");
    await press("Settings");
    await press("Settings");
    await press("Settings");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/interaction");
    expect(testRouter.canGoBack()).toBe(false); // Closed by going back: no copy of Interaction left behind.
  });

  it("hands getting started's entry to Settings when it ends on the Host just paired", async () => {
    const { pairing } = await app("/workbench");
    await press("Settings");
    await press("Set up a device");
    await press("Open invitation");
    expect(screen).toHavePathname("/pair");
    await act(() => pairing.set({ step: "saved", entryId: "host-a", scopes: ["manage"], persistence: "remembered" }));
    await press("Open Host overview");
    expect(screen).toHavePathname("/settings/host/host-a");
    await press("Back to Hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it.each(["/welcome", "/install", "/pair", "/settings/hosts", "/settings/host/host-a/connection"])("closes %s opened directly (a link, the first page) to where it belongs", async (path) => {
    await app(path);
    await press(path.startsWith("/settings") ? (path === "/settings/hosts" ? "Close Settings" : "Back to Hosts") : "Close Onboarding");
    expect(screen).toHavePathname(path === "/settings/host/host-a/connection" ? "/settings/hosts" : "/interaction");
  });

  it("follows the history's Back, and a page reached from outside: a flow left that way is not returned to", async () => {
    await app("/interaction");
    await press("Settings");
    await press("Set up a device");
    expect(screen).toHavePathname("/welcome");
    await testRouter.back("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/interaction");

    await press("Settings");
    await press("Set up a device");
    await testRouter.navigate("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/interaction");
  });
});

describe("Settings opened from getting started", () => {
  it("closes back to the pairing page it was opened from, as it was (its mode and address)", async () => {
    await app("/pair?mode=manual&address=https%3A%2F%2Fmy-mac.local%3A8091");
    await press("Settings");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/pair");
    expect(screen).toHaveSearchParams({ mode: "manual", address: "https://my-mac.local:8091" });
    expect(screen.getByLabelText("Host address").props.value).toBe("https://my-mac.local:8091");
  });

  it("closes back to the welcome page it was opened from (its Saved Hosts)", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Set up a device");
    await press("Saved Hosts");
    expect(screen).toHavePathname("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/welcome");
    await press("Close Onboarding");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it("stacks over getting started opened from Settings: each Close leaves one", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Set up a device");
    await press("Installation guide");
    expect(screen).toHavePathname("/install");
    await press("Settings");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/install");
    await press("Close Onboarding");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it("leaves a pairing under way as it is, and returns to it", async () => {
    const { pairing, runtime } = await app("/interaction");
    const request = { entryId: "host-a", requestId: "request-1", kind: "invitation" as const, comparisonCode: null, expiresAt: null, scopes: ["manage" as const], deviceName: "Phone" };
    await act(() => pairing.set({ step: "waiting", request, interrupted: false, compatibility: null }));
    await testRouter.push("/pair");
    expect(screen.getByText("Approve on the computer")).toBeTruthy();
    await press("Settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/pair");
    expect(screen.getByText("Approve on the computer")).toBeTruthy();
    const services = runtime.services.pairing as unknown as { cancel: jest.Mock; stopWaiting: jest.Mock; withdraw: jest.Mock };
    expect(services.cancel).not.toHaveBeenCalled();
    expect(services.stopWaiting).not.toHaveBeenCalled();
    expect(services.withdraw).not.toHaveBeenCalled();
  });

});

/** An invitation link's query, with its own code. */
function invitation(code: string): string {
  const key = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + "A".repeat(86);
  return `v=2&ik=${key}&code=${code}&g=0123456789abcdef&expires=${encodeURIComponent("2099-01-01T00:00:00Z")}&r=${encodeURIComponent("https://192.168.1.20:8091")}`;
}

describe("an invitation, once per history entry", () => {
  it("is not begun again coming back to its entry, by Close or by the history's Back; a new one is", async () => {
    const { runtime, pairing } = await app("/interaction");
    const begin = (runtime.services.pairing as unknown as { begin: jest.Mock }).begin;
    await testRouter.push(`/pair?${invitation("ABCD-EFGH")}`);
    expect(begin).toHaveBeenCalledTimes(1);
    const request = { entryId: "host-a", requestId: "request-1", kind: "invitation" as const, comparisonCode: null, expiresAt: null, scopes: ["manage" as const], deviceName: "Phone" };
    await act(() => pairing.set({ step: "waiting", request, interrupted: false, compatibility: null }));

    // Settings over it, closed: back to the same entry.
    await press("Settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/pair");
    expect(screen.getByText("Approve on the computer")).toBeTruthy();
    expect(begin).toHaveBeenCalledTimes(1);

    // Settings over it, left by the history's Back: the same entry again.
    await press("Settings");
    await testRouter.back();
    expect(screen).toHavePathname("/pair"); // The entry as it was: its invitation in its address.
    expect(screen.getByText("Approve on the computer")).toBeTruthy();
    expect(begin).toHaveBeenCalledTimes(1);

    // A new invitation is a new entry: begun (the service decides whether it waits).
    await testRouter.push(`/pair?${invitation("WXYZ-2345")}`);
    expect(begin).toHaveBeenCalledTimes(2);
    expect(begin).toHaveBeenLastCalledWith(expect.objectContaining({ code: "WXYZ-2345" }));
  });
});

describe("closing a flow whose page was reached by a link (not the history's next entry)", () => {
  it("returns to its caller's address: a pairing's mode and address kept, an invitation not (never begun again)", async () => {
    await app("/pair?mode=manual&address=https%3A%2F%2Fmy-mac.local%3A8091");
    await press("Settings");
    await testRouter.push("/settings/hosts"); // A link to another of its pages: a later entry.
    await press("Close Settings");
    expect(screen).toHavePathname("/pair");
    expect(screen).toHaveSearchParams({ mode: "manual", address: "https://my-mac.local:8091" });

    const { runtime } = await app(`/pair?${invitation("ABCD-EFGH")}&mode=manual`);
    const begin = (runtime.services.pairing as unknown as { begin: jest.Mock }).begin;
    expect(begin).toHaveBeenCalledTimes(1);
    await press("Settings");
    await testRouter.push("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/pair");
    expect(screen).toHaveSearchParams({ mode: "manual" }); // Its invitation is its pairing's, held by the service.
    expect(begin).toHaveBeenCalledTimes(1);
  });
});

describe("an invitation the system gives the page shown", () => {
  it("is taken on the same entry, even after coming back to an old one; coming back again takes neither again", async () => {
    const { runtime, pairing, shown } = await app(`/pair?${invitation("ABCD-EFGH")}`);
    const begin = (runtime.services.pairing as unknown as { begin: jest.Mock }).begin;
    expect(begin).toHaveBeenCalledTimes(1);
    const request = { entryId: "host-a", requestId: "request-1", kind: "invitation" as const, comparisonCode: null, expiresAt: null, scopes: ["manage" as const], deviceName: "Phone" };
    await act(() => pairing.set({ step: "waiting", request, interrupted: false, compatibility: null }));
    await press("Settings");
    await testRouter.back();
    expect(begin).toHaveBeenCalledTimes(1); // Its own invitation, noted: not again.
    const entry = entryKey(shown);

    // A new invitation, opened by the system on the page shown: the same entry, new parameters.
    await act(async () => system.link!({ url: `alphaavatar://pair?${invitation("WXYZ-2345")}` }));
    await act(async () => jest.runOnlyPendingTimers());
    expect(entryKey(shown)).toBe(entry);
    expect(shown.getSearchParams().code).toBe("WXYZ-2345");
    expect(begin).toHaveBeenCalledTimes(2);
    expect(begin).toHaveBeenLastCalledWith(expect.objectContaining({ code: "WXYZ-2345" }));

    await press("Settings");
    await testRouter.back();
    expect(begin).toHaveBeenCalledTimes(2);
  });
});

describe("links the system opens after going back", () => {
  it("make new entries, not the history's Forward: Close returns to the outer Settings' caller", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Set up a device");
    await press("Settings"); // Inner Settings, over getting started.
    await act(() => {
      router.back();
      router.back();
    });
    expect(screen).toHavePathname("/settings");
    for (const page of ["settings/hosts", "settings/preferences"]) {
      await act(async () => system.link!({ url: `alphaavatar://${page}` }));
      await act(async () => jest.runOnlyPendingTimers());
    }
    expect(screen).toHavePathname("/settings/preferences");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });
});

describe("the history's Forward to a Host just paired", () => {
  it("returns to the Settings it was handed to, closing to that Settings' caller", async () => {
    const { pairing } = await app("/workbench");
    await press("Settings");
    await press("Set up a device");
    await press("Open invitation");
    await act(() => pairing.set({ step: "saved", entryId: "host-a", scopes: ["manage"], persistence: "remembered" }));
    await press("Open Host overview");
    expect(screen).toHavePathname("/settings/host/host-a");
    const saved = container.current!.getRootState();

    await act(() => {
      router.back();
      router.back();
    });
    expect(screen).toHavePathname("/workbench");
    await act(() => container.current!.reset(saved)); // Forward two: the very entries again.
    expect(screen).toHavePathname("/settings/host/host-a");
    await press("Back to Hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });
});

describe("going back past flows", () => {
  it("leaves the inner Settings going back two entries at once to the outer one: Close returns to the outer one's caller", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Set up a device");
    await press("Settings"); // Inner Settings, over getting started.
    expect(screen).toHavePathname("/settings");
    await act(() => {
      router.back();
      router.back();
    });
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it("tells an outer Settings page from an inner one by its place, not its path", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Open Hosts"); // Outer Settings, at its Hosts.
    await press("Add Host");
    await press("Settings"); // Inner Settings, at its overview.
    await act(() => {
      router.back();
      router.back();
    });
    expect(screen).toHavePathname("/settings/hosts");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });

  it("going back one entry at a time, closes each flow back to its own caller", async () => {
    await app("/workbench");
    await press("Settings");
    await press("Set up a device");
    await press("Settings");
    await testRouter.back("/welcome");
    await press("Close Onboarding");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/workbench");
  });
});

/** A history `at` + 1 entries long, its entries' keys as the router gives them (`branch`: from that
 * place on, entries made anew). */
function history(at: number, branch?: number): string[] {
  return Array.from({ length: at + 1 }, (_, place) => (branch !== undefined && place >= branch ? `new-${place}` : `entry-${place}`));
}

describe("the open flows", () => {
  it("remember where each was opened from, keep a flow opened from another over it, and hand over only on finishing", () => {
    const flows = new OpenFlows();
    const entry = (closed: { entry: string | null }) => closed.entry;
    flows.moved("/workbench", "/settings");
    flows.shown("settings", 1, history(1));
    flows.moved("/settings", "/settings/hosts"); // Within Settings.
    flows.moved("/settings/hosts", "/pair");
    flows.shown("onboarding", 2, history(2));
    flows.moved("/pair", "/install"); // Within getting started.
    flows.moved("/install", "/settings"); // Settings over it.
    flows.shown("settings", 3, history(3));
    expect(flows.close("settings", 3)).toEqual({ entry: "/install", previous: true });
    expect(entry(flows.close("onboarding", 2))).toBe("/settings/hosts");
    expect(entry(flows.close("settings", 1))).toBe("/workbench");

    flows.moved("/interaction", "/welcome");
    flows.shown("onboarding", 1, history(1));
    flows.finished("onboarding", "/settings/host/x"); // A Host just paired, opened: Settings returns where getting started would have.
    expect(flows.close("settings", 1)).toEqual({ entry: "/interaction", previous: true });
    flows.moved("/workbench", "/settings/hosts");
    flows.shown("settings", 1, history(1));
    flows.moved("/settings/hosts", "/pair");
    flows.shown("onboarding", 2, history(2));
    flows.finished("onboarding", "/settings/host/x"); // Opened from Settings: that Settings' caller, from the finished flow's place.
    flows.shown("settings", 2, history(2));
    expect(flows.close("settings", 2)).toEqual({ entry: "/workbench", previous: false }); // Not the previous entry: in its place.
    flows.shown(null, 2, history(2)); // Workbench, in its place.
    expect(entry(flows.close("onboarding", 2))).toBeNull();
    expect(entry(flows.close("settings", 2))).toBeNull();

    // Going back past flows leaves them, by their place in the history.
    flows.moved("/workbench", "/settings");
    flows.shown("settings", 1, history(1));
    flows.moved("/settings", "/welcome");
    flows.shown("onboarding", 2, history(2));
    flows.moved("/welcome", "/settings");
    flows.shown("settings", 3, history(3));
    flows.shown("settings", 1, history(1)); // Two entries back at once.
    expect(flows.close("settings", 1)).toEqual({ entry: "/workbench", previous: true });

    // The history's Forward returns to the flows left by going back; a move made here ends that.
    flows.moved("/workbench", "/settings");
    flows.shown("settings", 1, history(1));
    flows.moved("/settings", "/welcome");
    flows.shown("onboarding", 2, history(2));
    flows.moved("/welcome", "/settings");
    flows.shown("settings", 3, history(3));
    flows.shown("settings", 1, history(1)); // Back two.
    flows.shown("onboarding", 2, history(2)); // Forward one, then another.
    flows.shown("settings", 3, history(3));
    expect(flows.close("settings", 3)).toEqual({ entry: "/welcome", previous: true });
    expect(entry(flows.close("onboarding", 2))).toBe("/settings");
    expect(entry(flows.close("settings", 1))).toBe("/workbench");
    flows.moved("/workbench", "/settings");
    flows.shown("settings", 1, history(1));
    flows.moved("/settings", "/welcome");
    flows.shown("onboarding", 2, history(2));
    flows.shown("settings", 1, history(1)); // Back one; then a move made here: what was ahead is gone.
    flows.moved("/settings", "/settings/hosts");
    flows.shown("onboarding", 2, history(2)); // Reached by a link: opened from nowhere here.
    expect(entry(flows.close("onboarding", 2))).toBeNull();
    expect(entry(flows.close("settings", 2))).toBe("/workbench");

    // A new entry where a flow was left (a link opened there) is no Forward: what was left is gone.
    flows.moved("/workbench", "/settings");
    flows.shown("settings", 1, history(1));
    flows.moved("/settings", "/welcome");
    flows.shown("onboarding", 2, history(2));
    flows.moved("/welcome", "/settings");
    flows.shown("settings", 3, history(3));
    flows.shown("settings", 1, history(1)); // Back two.
    flows.shown("settings", 2, history(2, 2)); // A link: /settings/hosts, a new entry.
    flows.shown("settings", 3, history(3, 2)); // Another: /settings/preferences, at the place the inner Settings had.
    expect(flows.close("settings", 3)).toEqual({ entry: "/workbench", previous: false });

    flows.moved("/interaction", "/settings");
    flows.shown(null, 0, history(0)); // A primary page shown, however.
    expect(entry(flows.close("settings", 0))).toBeNull();
    flows.shown("settings", 0, history(0)); // Shown without being opened here.
    expect(entry(flows.close("settings", 0))).toBeNull();
  });
});
