/**
 * A Host's Settings pages: what each state offers (only what this App can do: never pairing
 * again for a 403, never an update, start, stop or diagnosis), and the route's management
 * target: opening a Host chooses it, and a late state of the Host managed before never reaches
 * its page.
 */
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import HostOverview from "../../src/app/settings/host/[id]/index";
import { HostConfigurationScreen } from "../../src/screens/settings/host/configuration/HostConfigurationScreen";
import { HostConnectionScreen } from "../../src/screens/settings/host/connection/HostConnectionScreen";
import { HostOverviewScreen } from "../../src/screens/settings/host/overview/HostOverviewScreen";
import type { HostPageProps } from "../../src/screens/settings/host/page";
import { HostsScreen } from "../../src/screens/settings/hosts/HostsScreen";
import { EMPTY_VIEW, connectionState, current, type ConnectionState, type ConnectionView } from "../../src/services/connection/connection-view";
import type { HostEntry, RegistrySnapshot } from "../../src/services/hosts/host-registry";
import { NOW, avatarView, configList, connected, lost, runOf, savedHost } from "../support/screens";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockParams: { id: string } = { id: "host-b" };
const mockServices: { current: unknown } = { current: null };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => mockParams }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/services/react", () => ({
  ...jest.requireActual<object>("../../src/services/react"),
  useServices: () => mockServices.current,
}));

beforeEach(() => {
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
});

function pageProps(entry: HostEntry, connection: ConnectionState, more: Partial<HostPageProps> = {}): HostPageProps {
  return { entry, connection, now: NOW, web: false, problem: null, onRefresh: jest.fn(), ...more };
}

const buttons = () => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);

const UNSUPPORTED = /^(Start|Stop|Restart|Update|Upgrade|Install|Run Doctor|Diagnose|Roll ?back|Approve|Reject|Edit|Save)/;

describe("a Host's overview", () => {
  it("shows each axis on its own card, and offers only checking again and the connection's details", async () => {
    const entry = savedHost();
    await render(<HostOverviewScreen {...pageProps(entry, connected(entry))} onContinuePairing={jest.fn()} />);
    for (const title of ["Connected", "My Mac verified", "Compatible", "Management access allowed", "Stopped", "Not running", "No bundles found", "Running settings have not changed", "Managing My Mac"]) {
      expect(screen.getByText(title)).toBeTruthy();
    }
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0); // The diagnostic input.
    expect(buttons().filter((label) => UNSUPPORTED.test(label))).toEqual([]);
    expect(buttons()).toEqual(expect.arrayContaining(["Check now", "Connection details"]));
    expect(buttons()).not.toContain("Pair again");
  });

  it("checks again on request, and not while the App is in the background", async () => {
    const entry = savedHost();
    const onRefresh = jest.fn();
    const shown = await render(<HostOverviewScreen {...pageProps(entry, connected(entry), { onRefresh })} onContinuePairing={jest.fn()} />);
    await fireEvent.press(screen.getByLabelText("Check now"));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    await shown.rerender(<HostOverviewScreen {...pageProps(entry, { ...connected(entry), supervision: "paused" }, { onRefresh })} onContinuePairing={jest.fn()} />);
    expect(screen.getByLabelText("Check now").props.accessibilityState.disabled).toBe(true);
  });

  it("marks every fact last seen once the connection is lost, and never says the Avatar stopped", async () => {
    const entry = savedHost();
    const running = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW - 60_000) });
    await render(<HostOverviewScreen {...pageProps(entry, lost(running))} onContinuePairing={jest.fn()} />);
    expect(screen.getByText("Last seen: Running")).toBeTruthy();
    expect(screen.queryByText("Stopped")).toBeNull();
    expect(screen.getByText(/this does not mean the Avatar stopped/)).toBeTruthy();
    expect(screen.getByText("No route answered")).toBeTruthy();
  });

  it("offers no pairing again for a 403", async () => {
    const entry = savedHost();
    const state = connected(entry, { authorization: current({ state: "insufficient", scopes: ["manage"], because: null, cleanup: null, storage: null }, NOW) });
    await render(<HostOverviewScreen {...pageProps(entry, state)} onContinuePairing={jest.fn()} />);
    expect(screen.getByText("This device lacks management permission")).toBeTruthy();
    expect(buttons().filter((label) => /Pair/.test(label))).toEqual([]);
  });

  it("offers pairing again after a 401 only once the refused credential is removed", async () => {
    const entry = savedHost();
    const rejected = (cleanup: "cleared" | "unknown") => connected(entry, { authorization: current({ state: "rejected", scopes: [], because: null, cleanup, storage: null }, NOW) });
    const shown = await render(<HostOverviewScreen {...pageProps(entry, rejected("unknown"))} onContinuePairing={jest.fn()} />);
    expect(buttons().filter((label) => /Pair/.test(label))).toEqual([]);

    await shown.rerender(<HostOverviewScreen {...pageProps(entry, rejected("cleared"))} onContinuePairing={jest.fn()} />);
    await fireEvent.press(screen.getByLabelText("Pair again"));
    expect(mockRouter.push).toHaveBeenCalledWith("/pair?mode=manual&address=https%3A%2F%2Fmy-mac.local%3A8091");
  });

  it("offers what a state calls for: a route where there is none, the identity where another answered, a kept pairing", async () => {
    const none = savedHost({ routes: [], address: null });
    const shown = await render(<HostOverviewScreen {...pageProps(none, lost(connected(none), "no_route"))} onContinuePairing={jest.fn()} />);
    expect(screen.getByText("No available route")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Add a route"));
    expect(mockRouter.push).toHaveBeenLastCalledWith("/settings/host/host-a/connection");

    const entry = savedHost();
    const changed = connected(entry, { identity: current({ state: "changed", recordedHostId: "hostid-a", observedHostId: "x", fingerprint: null, problem: null }, NOW) });
    await shown.rerender(<HostOverviewScreen {...pageProps(entry, changed)} onContinuePairing={jest.fn()} />);
    expect(screen.getByText("Another Host answered")).toBeTruthy();
    expect(buttons()).toContain("Review Host identity");

    const onContinuePairing = jest.fn();
    const pairing = savedHost({ credential: { state: "pairing", stage: "sent" } });
    await shown.rerender(<HostOverviewScreen {...pageProps(pairing, connected(pairing))} onContinuePairing={onContinuePairing} />);
    await fireEvent.press(screen.getByLabelText("Continue pairing"));
    expect(onContinuePairing).toHaveBeenCalled();
  });

  it("keeps long names, addresses and errors on the page", async () => {
    const long = "very-long-host-name-".repeat(8);
    const entry = savedHost({ name: long, address: `https://${long}.local:8091`, routes: [{ address: `https://${long}.local:8091`, source: "manual", trust: null }] });
    const failure = { code: "x", message: "y".repeat(400), problems: null, stage: "configuration" };
    await render(<HostOverviewScreen {...pageProps(entry, connected(entry, { avatar: current(avatarView({ state: "failed", run: runOf({ state: "failed", failure }) }), NOW) }))} onContinuePairing={jest.fn()} />);
    expect(screen.getByText(long)).toBeTruthy();
    expect(screen.getAllByText(new RegExp("y{400}")).length).toBeGreaterThan(0);
  });
});

describe("a Host's configuration page", () => {
  it("marks only the default bundle default, and the run's source as reported", async () => {
    const entry = savedHost();
    const state = connected(entry, {
      avatar: current(avatarView({ state: "running", run: runOf({ source: { bundle: "lab", default: false, file: null }, target: "lab" }) }), NOW),
      configs: current(configList({ bundles: [{ name: "home", revision: "1" }, { name: "lab", revision: "2" }], default_bundle: "home", profiles: [{ name: "fast", revision: "1" }] }), NOW),
    });
    await render(<HostConfigurationScreen {...pageProps(entry, state)} />);
    expect(screen.getByText("home — default bundle")).toBeTruthy();
    expect(screen.getByText("lab")).toBeTruthy();
    expect(screen.queryByText("lab — default bundle")).toBeNull();
    expect(screen.getByText("Bundle · lab")).toBeTruthy();
    expect(screen.getByText(/not the default bundle/)).toBeTruthy();
    expect(buttons().filter((label) => UNSUPPORTED.test(label))).toEqual([]);
  });
});

describe("a Host's connection page", () => {
  const handlers = () => ({ onForget: jest.fn(async () => undefined), onAddRoute: jest.fn(async (_: string) => undefined), onRemoveRoute: jest.fn(async (_: string) => undefined) });

  it("asks before forgetting, cancel first, saying it neither stops the Avatar nor revokes the device", async () => {
    const entry = savedHost();
    const given = handlers();
    await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...given} />);
    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Keep it", "Forget"]);
    expect(dialog.getByText("Keeps its current state")).toBeTruthy();
    expect(dialog.getByText("Stays authorized until revoked there")).toBeTruthy();

    await fireEvent.press(dialog.getByText("Keep it"));
    expect(given.onForget).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget"));
    expect(given.onForget).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith("/settings/hosts");
  });

  it("says why forgetting failed, and stays", async () => {
    const entry = savedHost();
    const given = { ...handlers(), onForget: jest.fn(async () => Promise.reject(new Error("Forgetting the Host failed: its credential could not be removed"))) };
    await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...given} />);
    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget"));
    expect(screen.getByText(/its credential could not be removed/)).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("adds a route of the same Host, and removes only one entered here", async () => {
    const entry = savedHost({
      routes: [
        { address: "https://my-mac.local:8091", source: "manual", trust: null },
        { address: "https://listed.example:8443", source: "host", trust: null },
      ],
    });
    const given = handlers();
    await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...given} />);
    expect(buttons()).toContain("Remove https://my-mac.local:8091");
    expect(buttons()).not.toContain("Remove https://listed.example:8443");

    await fireEvent.changeText(screen.getByLabelText("Add a route"), " https://backup.local:8091 ");
    await fireEvent.press(screen.getByLabelText("Add route"));
    expect(given.onAddRoute).toHaveBeenCalledWith("https://backup.local:8091");
  });
});

describe("the saved Hosts", () => {
  it("show what is saved for each, and the managed one's connection only for it", async () => {
    const a = savedHost();
    const b = savedHost({ id: "host-b", name: "Lab Mac", address: "https://lab.local:8091" });
    const list: RegistrySnapshot = { state: "ready", failure: null, hosts: [a, b], selectedId: "host-b" };
    await render(<HostsScreen list={list} connection={connected(b)} />);
    expect(screen.getByText("Connected · Paired · manage")).toBeTruthy();
    expect(screen.getByText(/My Mac · https:\/\/my-mac.local:8091$/)).toBeTruthy();
    expect(screen.getByText("Lab Mac · https://lab.local:8091 · Managed in Settings")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("My Mac, manage"));
    expect(mockRouter.push).toHaveBeenCalledWith("/settings/host/host-a");
  });

  it("say when they cannot be read, without calling the device unpaired", async () => {
    await render(<HostsScreen list={{ state: "failed", failure: "read_failed", hosts: [], selectedId: null }} connection={connectionState(EMPTY_VIEW)} />);
    expect(screen.getByText("Couldn't read the saved Hosts")).toBeTruthy();
    expect(screen.queryByText("No saved Hosts")).toBeNull();
  });
});

/** A store as the services expose one: a snapshot, and listeners told of each change. */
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

describe("the Host page's management target", () => {
  it("chooses the Host it names, and shows another Host's state, late or not, as none of its own", async () => {
    const a = savedHost();
    const b = savedHost({ id: "host-b", name: "Lab Mac", address: "https://lab.local:8091" });
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [a, b], selectedId: "host-a" });
    const select = jest.fn(async (id: string | null) => registry.set({ ...registry.snapshot(), selectedId: id }));
    const running = connected(a, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW) });
    const supervisor = store<ConnectionView>(running);
    mockServices.current = { registry: { ...registry, select }, supervisor: { ...supervisor, refresh: jest.fn() }, pairing: {} };
    mockParams.id = "host-b";

    await render(<HostOverview />);
    expect(select).toHaveBeenCalledWith("host-b");
    expect(screen.getByText("Lab Mac")).toBeTruthy();
    expect(screen.getAllByText("Checking routes").length).toBeGreaterThan(0);
    expect(screen.queryByText("Running")).toBeNull();
    expect(screen.queryByText("My Mac verified")).toBeNull();

    // A late state of the Host managed before: still not this one's.
    await act(() => supervisor.set(connected(a, { avatar: current(avatarView({ state: "starting" }), NOW) })));
    expect(screen.queryByText("Starting")).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();

    // Supervision of this Host: its own facts.
    await act(() => supervisor.set(connected(b)));
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText("Lab Mac verified")).toBeTruthy();
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("says when the Host could not be chosen", async () => {
    const a = savedHost();
    const b = savedHost({ id: "host-b", name: "Lab Mac" });
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [a, b], selectedId: "host-a" });
    const select = jest.fn(async () => Promise.reject(new Error("Choosing the Host failed: storage could not be written")));
    mockServices.current = { registry: { ...registry, select }, supervisor: { ...store<ConnectionView>(connected(a)), refresh: jest.fn() }, pairing: {} };
    mockParams.id = "host-b";

    await render(<HostOverview />);
    expect(await screen.findByText("Couldn't manage this Host from Settings")).toBeTruthy();
    expect(screen.getByText(/storage could not be written/)).toBeTruthy();
  });

  it("says a Host not saved here is not found", async () => {
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [savedHost()], selectedId: "host-a" });
    mockServices.current = { registry: { ...registry, select: jest.fn() }, supervisor: { ...store<ConnectionView>(EMPTY_VIEW), refresh: jest.fn() }, pairing: {} };
    mockParams.id = "gone";
    await render(<HostOverview />);
    expect(screen.getByText("This Host is not saved here")).toBeTruthy();
  });
});
