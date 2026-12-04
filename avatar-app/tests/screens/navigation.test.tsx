/**
 * Leaving pages with the real router (expo-router's `renderRouter`, the App's own route modules
 * and the same layout of open flows as the root's), over stand-in services: Close returns to the
 * page a flow was entered from, however many of its pages were visited; "Back to Hosts" goes to
 * the Hosts; pressing Settings while it is open adds nothing (Figma Navigation ownership 3401:4237).
 */
import { describe, expect, it, jest } from "@jest/globals";
import { Slot } from "expo-router";
import { act, fireEvent, renderRouter, screen, testRouter } from "expo-router/testing-library";
import type { ReactNode } from "react";

import Start from "../../src/app/index";
import Install from "../../src/app/install";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import Hosts from "../../src/app/settings/hosts";
import HostConfiguration from "../../src/app/settings/host/[id]/configuration";
import HostConnection from "../../src/app/settings/host/[id]/connection";
import HostOverview from "../../src/app/settings/host/[id]/index";
import Settings from "../../src/app/settings/index";
import Preferences from "../../src/app/settings/preferences";
import Welcome from "../../src/app/welcome";
import Workbench from "../../src/app/workbench";
import { NavigationFlows, OpenFlows } from "../../src/components/shell/navigation";
import type { ConnectionView } from "../../src/services/connection/connection-view";
import type { RegistrySnapshot } from "../../src/services/hosts/host-registry";
import type { PairingStep } from "../../src/services/pairing/pairing";
import { AppServicesProvider } from "../../src/services/react";
import type { AppRuntime } from "../../src/services/runtime";
import { connected, savedHost } from "../support/screens";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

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

/** Services as the routes borrow them: one saved Host, managed, read; pairing idle. */
function services() {
  const entry = savedHost();
  const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [entry], selectedId: entry.id });
  const supervisor = store<ConnectionView>(connected(entry));
  const pairing = store<PairingStep>({ step: "idle" });
  const runtime = {
    start: async () => undefined,
    services: {
      registry: { ...registry, select: jest.fn(async () => undefined), forget: jest.fn(async () => undefined) },
      supervisor: { ...supervisor, refresh: jest.fn() },
      pairing: { ...pairing, queued: () => null, begin: jest.fn(async () => undefined), request: jest.fn(), stopWaiting: jest.fn(), resume: jest.fn(async () => undefined), withdraw: jest.fn(async () => undefined), cancel: jest.fn(() => pairing.set({ step: "idle" })) },
    },
  } as unknown as AppRuntime;
  return { runtime, pairing };
}

/** The App's routes, under the root layout's providers (no fonts, stand-in services). */
async function app(initialUrl: string) {
  const made = services();
  const Layout = ({ children }: { readonly children?: ReactNode }) => (
    <AppServicesProvider runtime={made.runtime}>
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
      "settings/preferences": Preferences,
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

  it("follows a page reached from outside (a link, the browser's Back): a flow left that way is not returned to", async () => {
    await app("/interaction");
    await press("Settings");
    await press("Set up a device");
    expect(screen).toHavePathname("/welcome");
    await testRouter.navigate("/settings");
    expect(screen).toHavePathname("/settings");
    await press("Close Settings");
    expect(screen).toHavePathname("/interaction");
  });
});

describe("the open flows", () => {
  it("remember where each was entered from, nest getting started in Settings, and forget both on a primary page", () => {
    const flows = new OpenFlows();
    flows.moved("/workbench", "/settings");
    flows.moved("/settings", "/settings/hosts");
    flows.moved("/settings/hosts", "/pair");
    flows.moved("/pair", "/install");
    expect(flows.close("onboarding")).toBe("/settings/hosts");
    expect(flows.close("settings")).toBe("/workbench");

    flows.moved("/interaction", "/welcome");
    flows.moved("/pair", "/settings/host/x"); // Getting started ended on a Host: Settings inherits its entry.
    expect(flows.close("settings")).toBe("/interaction");

    flows.moved("/interaction", "/settings");
    flows.shown(null); // A primary page shown, however.
    expect(flows.close("settings")).toBeNull();
    flows.shown("settings"); // Shown without being opened here.
    expect(flows.close("settings")).toBeNull();
  });
});
