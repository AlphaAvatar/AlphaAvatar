/**
 * A Host's Settings pages: what each state offers (only what this App can do: never pairing
 * again for a 403, never an update, start, stop or diagnosis), and the route's management
 * target: opening a Host chooses it, and a late state of the Host managed before never reaches
 * its page.
 */
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";

import HostSetup from "../../src/app/settings/host/[id]/setup";
import HostConnection from "../../src/app/settings/host/[id]/connection";
import HostOverview from "../../src/app/settings/host/[id]/index";
import { runtimeLock } from "../../src/platform/storage/lock";
import { SaveModeScreen } from "../../src/screens/settings/hosts/host/overview/connection/save-mode/SaveModeScreen";
import { HostSetupScreen } from "../../src/screens/settings/hosts/host/setup/HostSetupScreen";
import { HostConnectionScreen } from "../../src/screens/settings/hosts/host/overview/connection/HostConnectionScreen";
import { HostOverviewScreen } from "../../src/screens/settings/hosts/host/overview/HostOverviewScreen";
import type { HostPageProps } from "../../src/screens/settings/hosts/host/page";
import { HostsScreen } from "../../src/screens/settings/hosts/HostsScreen";
import { EMPTY_VIEW, connectionState, current, type ConnectionState, type ConnectionView } from "../../src/services/connection/connection-view";
import { HostRegistry, type HostEntry, type RegistrySnapshot } from "../../src/services/hosts/host-registry";
import { settle } from "../support/clock";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { NOW, avatarView, configList, connected, lost, runOf, savedHost, BROWSER, DESKTOP, MOBILE } from "../support/screens";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
const mockParams: { id: string } = { id: "host-b" };
const mockServices: { current: unknown } = { current: null };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined, useLocalSearchParams: () => mockParams }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/services/react", () => ({
  ...jest.requireActual<object>("../../src/services/react"),
  useServices: () => mockServices.current,
}));

beforeEach(() => {
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
  mockRouter.back.mockClear();
});

function pageProps(entry: HostEntry, connection: ConnectionState, more: Partial<HostPageProps> = {}): HostPageProps {
  return { entry, connection, now: NOW, client: MOBILE, problem: null, onRetry: jest.fn(), onRefresh: jest.fn(), ...more };
}

const buttons = () => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);

const UNSUPPORTED = /^(Start|Stop|Restart|Update|Upgrade|Install|Run Doctor|Diagnose|Roll ?back|Approve|Reject|Edit|Save)/;

describe("a Host's overview", () => {
  it("shows each axis on its own card, and offers only checking again and the connection's details", async () => {
    const entry = savedHost();
    await render(<HostOverviewScreen {...pageProps(entry, connected(entry))} onContinuePairing={jest.fn()} />);
    for (const title of ["Connected", "My Mac verified", "Compatible", "Management access allowed", "Stopped", "Not running", "No bundles found", "Not applicable", "Managing My Mac"]) {
      expect(screen.getByText(title)).toBeTruthy();
    }
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0); // The diagnostic input.
    expect(buttons().filter((label) => UNSUPPORTED.test(label))).toEqual([]);
    expect(buttons()).toEqual(expect.arrayContaining(["Check now", "Connection details"]));
    expect(buttons()).not.toContain("Pair again");
    expect(screen.queryByText(/have not changed/)).toBeNull();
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
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/connection");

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

describe("a Host's pages", () => {
  const handlers = () => ({ onConnected: jest.fn(async (_: boolean) => undefined), onForget: jest.fn(async () => undefined), onAddRoute: jest.fn(async (_: string) => undefined), onRemoveRoute: jest.fn(async (_: string) => undefined) });

  // Shown here as on a phone (the test window's 750 points at 200% text): the page just above.
  it("go up to the page above (Figma 3914:14408); Connection is Overview's: Overview stays chosen and Connection goes up to it", async () => {
    const entry = savedHost();
    const shown = await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...handlers()} />);
    // The section menu names the function chosen: Overview, on its Connection page.
    expect(screen.getByRole("button", { name: "Overview" }).props.accessibilityHint).toBe("Shows the pages of My Mac");
    expect(screen.queryByLabelText("Setup")).toBeNull();
    expect(screen.getByLabelText("Back to app")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("My Mac"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a");

    await shown.rerender(<HostSetupScreen {...pageProps(entry, connected(entry))} />);
    expect(screen.getByRole("button", { name: "Setup" }).props.accessibilityHint).toBe("Shows the pages of My Mac");
    expect(screen.getByLabelText("My Mac").props.accessibilityRole).toBe("link");

    await shown.rerender(<HostOverviewScreen {...pageProps(entry, connected(entry))} onContinuePairing={jest.fn()} />);
    expect(screen.queryByLabelText("My Mac")).toBeNull(); // The page shown is no link to itself
    await fireEvent.press(screen.getByLabelText("Hosts"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/hosts");
    expect(mockRouter.back).not.toHaveBeenCalled();
    // A Host's own pages take one another's place: none stacks over another.
    await fireEvent.press(screen.getByLabelText("Connection details"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/connection");
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("reach Connection, never Access, for a Host this device holds no access to", async () => {
    const entry = savedHost({ credential: { state: "none" } as HostEntry["credential"] });
    await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...handlers()} />);
    expect(screen.getByText("Connection & verification")).toBeTruthy();
    expect(screen.queryByLabelText("Access")).toBeNull();
    expect(screen.getByLabelText("Forget on this device")).toBeTruthy();
  });
});

describe("a Host's configuration page", () => {
  it("marks only the default bundle default, and the run's source as reported", async () => {
    const entry = savedHost();
    const state = connected(entry, {
      avatar: current(avatarView({ state: "running", run: runOf({ source: { bundle: "lab", default: false, file: null }, target: "lab" }) }), NOW),
      configs: current(configList({ bundles: [{ name: "home", revision: "1" }, { name: "lab", revision: "2" }], default_bundle: "home", profiles: [{ name: "fast", revision: "1" }] }), NOW),
    });
    await render(<HostSetupScreen {...pageProps(entry, state)} />);
    expect(screen.getByText("home — default bundle")).toBeTruthy();
    expect(screen.getByText("lab")).toBeTruthy();
    expect(screen.queryByText("lab — default bundle")).toBeNull();
    expect(screen.getByText("Bundle · lab")).toBeTruthy();
    expect(screen.getByText("Running · Started by name.")).toBeTruthy();
    expect(screen.getByText("Default bundle: home.")).toBeTruthy(); // On the saved bundles' own card.
    expect(screen.queryByText(/saved default bundle is/)).toBeNull();
    expect(buttons().filter((label) => UNSUPPORTED.test(label))).toEqual([]);
  });
});

describe("a Host's connection page", () => {
  const handlers = () => ({ onConnected: jest.fn(async (_: boolean) => undefined), onForget: jest.fn(async () => undefined), onAddRoute: jest.fn(async (_: string) => undefined), onRemoveRoute: jest.fn(async (_: string) => undefined) });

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
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(mockRouter.replace).not.toHaveBeenCalled(); // Where to go next is the route's.
  });

  it("asks before disconnecting (C40): this device's connection only, the Avatar and the saved device kept; disconnected, it offers Connect", async () => {
    const entry = savedHost();
    const given = handlers();
    const shown = await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...given} />);
    await fireEvent.press(screen.getByLabelText("Disconnect"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("Disconnect from My Mac?")).toBeTruthy();
    expect(dialog.getByText("This closes this device's connection. It does not stop Avatar or revoke the saved device.")).toBeTruthy();
    expect(dialog.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Stay connected", "Disconnect"]);
    await fireEvent.press(dialog.getByText("Stay connected"));
    expect(given.onConnected).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText("Disconnect"));
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Disconnect")));
    expect(given.onConnected).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId("dialog")).toBeNull();

    const disconnected = { ...entry, disconnected: true };
    await shown.rerender(<HostConnectionScreen {...pageProps(disconnected, { ...connected(disconnected), supervision: "disconnected" })} {...given} />);
    expect(screen.getByText("Disconnected on this device")).toBeTruthy();
    expect(screen.getByLabelText("Check now").props.accessibilityState.disabled).toBe(true);
    await act(() => fireEvent.press(screen.getByLabelText("Connect")));
    expect(given.onConnected).toHaveBeenLastCalledWith(true); // No dialog: connecting asks nothing
  });

  it("shows where this browser keeps the credential, and offers changing it only where it can be", async () => {
    const entry = savedHost({ credential: { ...savedHost().credential, persistence: "session" } });
    const onSaveMode = jest.fn();
    const shown = await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...handlers()} onSaveMode={onSaveMode} />);
    expect(screen.getByText("This tab")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Change save mode"));
    expect(onSaveMode).toHaveBeenCalledTimes(1);

    await shown.rerender(<HostConnectionScreen {...pageProps(entry, connected(entry))} {...handlers()} />);
    expect(screen.queryByLabelText("Change save mode")).toBeNull();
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

describe("this computer's Host's connection page (the desktop application)", () => {
  const handlers = () => ({ onConnected: jest.fn(async (_: boolean) => undefined), onForget: jest.fn(async () => undefined), onAddRoute: jest.fn(async (_: string) => undefined), onRemoveRoute: jest.fn(async (_: string) => undefined) });
  const NONE = { state: "none" as const, stage: null, persistence: null, requestId: null, deviceId: null, scopes: [], generation: null, expiresAt: null };
  const local = (credential: Partial<HostEntry["credential"]> = NONE) => savedHost({ id: "here", name: "Test Mac", address: null, routes: [], local: true, credential });
  const owned = (entry: HostEntry) =>
    connected(entry, {
      transport: current({ state: "this_computer", key: null, listed: null }, NOW),
      authorization: current({ state: "owner", scopes: [], because: null, cleanup: null, storage: null }, NOW),
    });

  it("says how it is reached and that it is its owner's: no route to add, nothing paired, no browser said", async () => {
    const entry = local();
    await render(<HostConnectionScreen {...pageProps(entry, owned(entry), { client: DESKTOP })} {...handlers()} />);
    expect(screen.getByText("Through AlphaAvatar's link to this Host")).toBeTruthy();
    expect(screen.getByText("This computer's owner")).toBeTruthy();
    expect(screen.getByText("Your Host on this computer")).toBeTruthy();
    for (const absent of ["Not paired", "No saved route", "Browser guarantee"]) expect(screen.queryByText(absent)).toBeNull();
    expect(screen.queryByLabelText("Add a route")).toBeNull();
    expect(screen.queryByLabelText("Add route")).toBeNull();
  });

  it("forgetting it: found again and saved anew; no device on the Host to revoke", async () => {
    const entry = local();
    await render(<HostConnectionScreen {...pageProps(entry, owned(entry), { client: DESKTOP })} {...handlers()} />);
    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("Found again and saved anew")).toBeTruthy();
    expect(dialog.queryByText("Stays authorized until revoked there")).toBeNull();
    expect(dialog.queryByText(/alphaavatar host devices/)).toBeNull();
  });

  it("one that came from an earlier pairing: its credential kept but unused, and the device the Host still lists", async () => {
    const entry = local({ state: "held", stage: "confirmed", persistence: "remembered", requestId: "r", deviceId: "d7", scopes: ["manage"], generation: "g" });
    await render(<HostConnectionScreen {...pageProps(entry, owned(entry), { client: DESKTOP })} {...handlers()} />);
    expect(screen.getByText(/An earlier pairing's credential is kept on this device, unused here\. The Host still lists that device \(d7\)/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("An earlier pairing of this device")).toBeTruthy();
    expect(dialog.getByText("Stays authorized until revoked there")).toBeTruthy();
  });

  it("not read yet, or its service stopped or failed to start: owner access unknown, never \"Not paired\"", async () => {
    const unread = local();
    const stopped = { ...connected(unread), authorization: connectionState({ ...EMPTY_VIEW, supervision: "idle" }).authorization };
    for (const page of [HostConnectionScreen, HostOverviewScreen] as const) {
      await render(page === HostConnectionScreen ? <HostConnectionScreen {...pageProps(unread, stopped, { client: DESKTOP })} {...handlers()} /> : <HostOverviewScreen {...pageProps(unread, stopped, { client: DESKTOP })} onContinuePairing={jest.fn()} />);
      expect(screen.getByText("Owner access not confirmed yet")).toBeTruthy();
      for (const absent of ["Not paired", "This device holds no access to this Host.", "Your Host on this computer"]) expect(screen.queryByText(absent)).toBeNull();
      expect(screen.queryByLabelText("Pair this Host")).toBeNull();
    }
    // An earlier pairing's credential kept: still this computer's owner access, not that pairing's.
    const converted = local({ state: "held", stage: "confirmed", persistence: "remembered", requestId: "r", deviceId: "d7", scopes: ["manage"], generation: "g" });
    await render(<HostOverviewScreen {...pageProps(converted, { ...connected(converted), authorization: stopped.authorization }, { client: DESKTOP })} onContinuePairing={jest.fn()} />);
    expect(screen.getByText("Owner access not confirmed yet")).toBeTruthy();
    // A remote Host with no credential is still not paired.
    const remote = savedHost({ credential: { state: "none", stage: null, requestId: null, deviceId: null, scopes: [], generation: null, persistence: null } });
    await render(<HostConnectionScreen {...pageProps(remote, { ...connected(remote), authorization: stopped.authorization }, { client: DESKTOP })} {...handlers()} />);
    expect(screen.getAllByText("Not paired").length).toBeGreaterThan(0);
  });

  it("a remote Host in the desktop application: its transport said as the device's, not a browser's", async () => {
    const entry = savedHost();
    await render(<HostConnectionScreen {...pageProps(entry, connected(entry), { client: DESKTOP })} {...handlers()} />);
    expect(screen.queryByText("Browser guarantee")).toBeNull();
    await render(<HostConnectionScreen {...pageProps(entry, connected(entry), { client: BROWSER })} {...handlers()} />);
    expect(screen.getByText("Browser guarantee")).toBeTruthy();
  });
});

describe("a Host's saved access", () => {
  it("is unknown, not \"Not paired\", when secure storage cannot say whether the credential is there", async () => {
    const entry = savedHost({ credential: { state: "unknown", persistence: null, scopes: [] } });
    await render(<HostConnectionScreen {...pageProps(entry, connected(entry))} onConnected={jest.fn(async () => undefined)} onForget={jest.fn(async () => undefined)} onAddRoute={jest.fn(async () => undefined)} onRemoveRoute={jest.fn(async () => undefined)} />);
    expect(screen.getByText("Saved access")).toBeTruthy();
    expect(screen.queryByText("Not paired")).toBeNull();
    expect(screen.getByText("Secure storage could not say whether it is here.")).toBeTruthy();
  });
});

describe("the saved Hosts", () => {
  it("show what is saved for each, and the managed one's connection only for it", async () => {
    const a = savedHost();
    const b = savedHost({ id: "host-b", name: "Lab Mac", address: "https://lab.local:8091" });
    const list: RegistrySnapshot = { state: "ready", failure: null, hosts: [a, b], selectedId: "host-b" };
    const here = savedHost({ id: "host-c", name: "This Mac", address: null, routes: [], local: true, credential: { state: "none", stage: null, requestId: null, deviceId: null, scopes: [], generation: null, persistence: null } });
    const listed: RegistrySnapshot = { ...list, hosts: [a, b, here] };
    // Each Host its own connection: every saved Host is connected at once.
    await render(<HostsScreen list={listed} connections={{ "host-a": connected(a), "host-b": connected(b), "host-c": connectionState({ ...EMPTY_VIEW, supervision: "idle" }) }} />);
    expect(screen.getAllByText("Connected · Paired · manage")).toHaveLength(2);
    expect(screen.getByText(/My Mac · https:\/\/my-mac.local:8091$/)).toBeTruthy();
    expect(screen.getByText("Lab Mac · https://lab.local:8091 · Managed in Settings")).toBeTruthy();
    expect(screen.getByText("This Mac · This computer")).toBeTruthy(); // No address shown
    expect(screen.getByText("Your Host on this computer")).toBeTruthy(); // Not "Not paired"
    await fireEvent.press(screen.getByLabelText("My Mac, manage"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/settings/host/host-a");
  });

  it("say when they cannot be read, without calling the device unpaired", async () => {
    await render(<HostsScreen list={{ state: "failed", failure: "read_failed", hosts: [], selectedId: null }} connections={{}} />);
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
    const select = jest.fn(async (id: string | null, _options?: { readonly signal?: AbortSignal }) => registry.set({ ...registry.snapshot(), selectedId: id }));
    const running = connected(a, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW) });
    const supervisor = store<ConnectionView>(running);
    mockServices.current = { client: MOBILE, registry: { ...registry, select }, supervisor: { ...supervisor, refresh: jest.fn() }, pairing: {} };
    mockParams.id = "host-b";

    await render(<HostOverview />);
    expect(select).toHaveBeenCalledWith("host-b", { signal: expect.any(AbortSignal) });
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

  it.each([
    ["overview", HostOverview],
    ["setup", HostSetup],
    ["connection", HostConnection],
  ] as const)("says on its %s page when the Host could not be chosen, and chooses it again on request", async (_page, Page) => {
    const a = savedHost();
    const b = savedHost({ id: "host-b", name: "Lab Mac" });
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [a, b], selectedId: "host-a" });
    let fail = true;
    const select = jest.fn(async (id: string | null) => {
      if (fail) throw new Error("Choosing the Host failed: storage could not be written");
      registry.set({ ...registry.snapshot(), selectedId: id });
    });
    const refresh = jest.fn();
    mockServices.current = { client: MOBILE, registry: { ...registry, select }, supervisor: { ...store<ConnectionView>(connected(a)), refresh }, pairing: {} };
    mockParams.id = "host-b";

    await render(<Page />);
    expect(await screen.findByText("Couldn't manage Lab Mac from Settings")).toBeTruthy();
    expect(screen.getByText(/storage could not be written/)).toBeTruthy();
    // Nothing is being checked for it, and checking again would check another Host.
    expect(screen.queryByText("Checking routes")).toBeNull();
    expect(screen.getByLabelText("Check now").props.accessibilityState.disabled).toBe(true);

    fail = false;
    await fireEvent.press(screen.getByLabelText("Try again"));
    await settle();
    expect(select).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Couldn't manage Lab Mac from Settings")).toBeNull();
  });

  it("aborts the choice of a page left before it is written, keeping the Host managed then", async () => {
    const records = new MemoryRecords();
    let ids = 0;
    const real = new HostRegistry({ records, secrets: new MemorySecrets(), newId: () => `id-${(ids += 1)}`, lock: runtimeLock("pages") });
    await real.load();
    const a = await real.add({ name: "My Mac", address: "http://127.0.0.1:8091" });
    const b = await real.add({ name: "Lab Mac", address: "http://127.0.0.1:8092" });
    await real.select(b.id);
    const select = jest.spyOn(real, "select");
    mockServices.current = { client: MOBILE, registry: real, supervisor: { ...store<ConnectionView>(connected(b)), refresh: jest.fn() }, pairing: {} };

    // Another write holds the storage lock: opening A's page waits for it to choose A.
    const release = records.faults.hold("set");
    const renaming = real.rename(b.id, "Lab Mac mini");
    await settle();
    mockParams.id = a.id;
    const shown = await render(<HostOverview />);
    expect(select).toHaveBeenCalledWith(a.id, { signal: expect.any(AbortSignal) });

    // Back to B's page before the lock is released.
    mockParams.id = b.id;
    await shown.rerender(<HostOverview />);
    release();
    await renaming;
    await settle();

    expect(real.snapshot().selectedId).toBe(b.id);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("says the saved Hosts could not be read: whether the Host is saved is unknown, not \"not saved\"", async () => {
    const registry = store<RegistrySnapshot>({ state: "failed", failure: "read_failed", hosts: [], selectedId: null });
    mockServices.current = { client: MOBILE, registry: { ...registry, select: jest.fn() }, supervisor: { ...store<ConnectionView>(EMPTY_VIEW), refresh: jest.fn() }, pairing: {} };
    mockParams.id = "host-a";
    await render(<HostOverview />);
    expect(screen.getByText("Couldn't read the saved Hosts")).toBeTruthy();
    expect(screen.getByText(/Whether this Host is saved here is unknown/)).toBeTruthy();
    expect(screen.queryByText("This Host is not saved here")).toBeNull();
  });

  it("says a Host not saved here is not found", async () => {
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [savedHost()], selectedId: "host-a" });
    mockServices.current = { client: MOBILE, registry: { ...registry, select: jest.fn() }, supervisor: { ...store<ConnectionView>(EMPTY_VIEW), refresh: jest.fn() }, pairing: {} };
    mockParams.id = "gone";
    await render(<HostOverview />);
    expect(screen.getByText("This Host is not saved here")).toBeTruthy();
  });
});

describe("forgetting a Host from its connection page", () => {
  /** A registry whose `forget` ends when the test says: then the Host is gone from the list. */
  function forgetting() {
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [savedHost(), savedHost({ id: "host-b", name: "Lab Mac" })], selectedId: "host-a" });
    let finish = () => undefined as void;
    const forget = jest.fn(
      (id: string) =>
        new Promise<void>((done) => {
          finish = () => {
            registry.set({ ...registry.snapshot(), hosts: registry.snapshot().hosts.filter((host) => host.id !== id), selectedId: null });
            done();
          };
        }),
    );
    mockServices.current = { client: MOBILE, registry: { ...registry, select: jest.fn(async () => undefined), forget }, supervisor: { ...store<ConnectionView>(connected(savedHost())), refresh: jest.fn() }, pairing: {} };
    mockParams.id = "host-a";
    return { forget, finish: () => finish() };
  }

  async function ask() {
    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget"));
  }

  it("goes on to the Hosts once forgotten, from the page still showing it", async () => {
    const { forget, finish } = forgetting();
    await render(<HostConnection />);
    await ask();
    expect(forget).toHaveBeenCalledWith("host-a");
    await act(async () => finish());
    expect(screen.getByText("This Host is not saved here")).toBeTruthy();
    expect(mockRouter.replace).toHaveBeenCalledWith("/settings/hosts");
  });

  it("goes nowhere when the page was left before forgetting ended", async () => {
    const { finish } = forgetting();
    const shown = await render(<HostConnection />);
    await ask();
    await shown.unmount();
    await act(async () => finish());
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("gives another Host's page in its place none of the first one's dialog, input or result", async () => {
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [savedHost(), savedHost({ id: "host-b", name: "Lab Mac" })], selectedId: "host-a" });
    let fail = (_: Error) => undefined as void;
    const forget = jest.fn(
      (id: string) =>
        new Promise<void>((_done, failed) => {
          if (id === "host-a") fail = failed;
        }),
    );
    mockServices.current = { client: MOBILE, registry: { ...registry, select: jest.fn(async () => undefined), forget }, supervisor: { ...store<ConnectionView>(connected(savedHost())), refresh: jest.fn() }, pairing: {} };
    mockParams.id = "host-a";
    const shown = await render(<HostConnection />);
    await fireEvent.changeText(screen.getByLabelText("Add a route"), "https://typed-for-a.local:8091");
    await ask();
    expect(forget).toHaveBeenCalledWith("host-a");

    // The same route, now Lab Mac's: no dialog, nothing typed, nothing under way.
    mockParams.id = "host-b";
    await shown.rerender(<HostConnection />);
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(screen.getByLabelText("Add a route").props.value).toBe("");

    // My Mac's forgetting fails afterwards: it reports to no page.
    await act(async () => fail(new Error("Forgetting the Host failed: its credential could not be removed")));
    expect(screen.queryByText(/its credential could not be removed/)).toBeNull();
    expect(screen.queryByTestId("dialog")).toBeNull();

    // Lab Mac's own dialog asks about Lab Mac, and forgets Lab Mac only.
    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    expect(within(screen.getByTestId("dialog")).getByText("Forget Lab Mac on this device?")).toBeTruthy();
    expect(within(screen.getByTestId("dialog")).queryByText(/could not be removed/)).toBeNull();
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget"));
    expect(forget.mock.calls).toEqual([["host-a"], ["host-b"]]);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("goes nowhere when another Host's page took its place", async () => {
    const { finish } = forgetting();
    const shown = await render(<HostConnection />);
    await ask();
    mockParams.id = "host-b";
    await shown.rerender(<HostConnection />);
    await act(async () => finish());
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

describe("a Host's save mode page (O42–O47)", () => {
  const actions = () => ({ move: jest.fn(), check: jest.fn(), dismiss: jest.fn() });
  const session = () => savedHost({ credential: { ...savedHost().credential, persistence: "session" } });
  const page = (step: Parameters<typeof SaveModeScreen>[0]["step"], given = actions(), twoWays = true) => (
    <SaveModeScreen entry={session()} step={step} twoWays={twoWays} actions={given} problem={null} onRetry={jest.fn()} onDone={jest.fn()} />
  );

  it("O44, not moved: the current mode kept, nothing sent; retry moves again, Keep current mode ends it", async () => {
    const given = actions();
    await render(page({ step: "failed", move: "m-1", to: "remembered", problem: "Writing the moved credential failed" }, given));
    expect(screen.getByText("Could not move saved access")).toBeTruthy();
    expect(screen.getByText(/A copy that was not verified never replaces the one in use/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Retry local move"));
    expect(given.move).toHaveBeenCalledWith("remembered");
    await fireEvent.press(screen.getByLabelText("Keep current mode"));
    expect(given.dismiss).toHaveBeenCalledTimes(1);
  });

  it("O47, moved but the earlier copy left: cleanup retried by checking, never by moving or revoking", async () => {
    const given = actions();
    await render(page({ step: "moved", move: "m-2", to: "remembered", cleanup: "incomplete" }, given));
    expect(screen.getByText("Saved; local cleanup incomplete")).toBeTruthy();
    expect(screen.getByText(/Cleanup does not revoke the device/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Retry local cleanup"));
    expect(given.check).toHaveBeenCalledTimes(1);
    expect(given.move).not.toHaveBeenCalled();
  });

  it("O45 while checking: one check at a time; O43: nothing to press while the copy is verified", async () => {
    const shown = await render(page({ step: "checking", move: "m-3", to: "remembered" }));
    expect(screen.getByLabelText("Checking…").props.accessibilityState.disabled).toBe(true);
    await shown.rerender(page({ step: "moving", move: "m-3", to: "remembered" }));
    expect(screen.getByText("Move m-3 · This tab → Remember · This website")).toBeTruthy();
    expect(screen.queryByLabelText("Move saved access")).toBeNull();
  });

  it("O45 claims no copy it has not read; missing says so, and only closes (review of fec75feb, P3)", async () => {
    const given = actions();
    const shown = await render(page({ step: "unknown", move: "m-5", to: "remembered" }, given));
    expect(screen.getByText("Which copy is in use: not known yet")).toBeTruthy();
    expect(screen.queryByText(/Both local copies kept/)).toBeNull();

    await shown.rerender(page({ step: "missing", move: "m-5", to: "remembered" }, given));
    expect(screen.getAllByText("No saved access on this device").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Saved in/)).toBeNull();
    expect(screen.queryByLabelText("Retry local move")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Close"));
    expect(given.dismiss).toHaveBeenCalledTimes(1);
  });

  it("where secrets are kept one way only (iOS, the desktop application): nothing to change", async () => {
    await render(page({ step: "idle" }, actions(), false));
    expect(screen.getByText("This platform keeps credentials one way only: there is no save mode to change.")).toBeTruthy();
    expect(screen.queryByLabelText("Move saved access")).toBeNull();
  });
});
