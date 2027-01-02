/**
 * A Host's Settings pages (Figma C05, Connection details, C40, C41, F00, O42–O47): what each state
 * offers (only what this App can do: never pairing again for a 403, never an update, start, stop
 * or diagnosis, no row to a page not implemented), what a change not known or a forget left
 * offers (checking again, each its own retry), and the route's management target: opening a Host
 * chooses it, and a late state of the Host managed before never reaches its page.
 */
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import HostSetup from "../../src/app/settings/host/[id]/setup";
import HostConnection from "../../src/app/settings/host/[id]/connection";
import HostOverview from "../../src/app/settings/host/[id]/index";
import HostRelayUse from "../../src/app/settings/host/[id]/relay";
import HostRemote from "../../src/app/settings/host/[id]/remote";
import HostAccessPage from "../../src/app/settings/host/[id]/access";
import { HeldChanges } from "../../src/services/hosts/host/access/held-changes";
import { ReachEvidence } from "../../src/services/hosts/host/access/remote/evidence";
import { HostError } from "../../src/protocol";
import { clockTime } from "../../src/components/host/facts";
import { fonts } from "../../src/theme";
import { TextProvider } from "../../src/i18n";
import { runtimeLock } from "../../src/platform/storage/lock";
import { SaveModeScreen } from "../../src/screens/settings/hosts/host/overview/connection/save-mode/SaveModeScreen";
import { HostSetupScreen } from "../../src/screens/settings/hosts/host/setup/HostSetupScreen";
import { HostConnectionScreen } from "../../src/screens/settings/hosts/host/overview/connection/HostConnectionScreen";
import { HostOverviewScreen } from "../../src/screens/settings/hosts/host/overview/HostOverviewScreen";
import type { HostPageProps } from "../../src/screens/settings/hosts/host/page";
import { HostsScreen } from "../../src/screens/settings/hosts/HostsScreen";
import { HostShell } from "../../src/screens/settings/shells";
import { EMPTY_VIEW, connectionState, current, lastSeen, type ConnectionState, type ConnectionView } from "../../src/services/hosts/host/connection/connection-view";
import { HostRegistry, HostRegistryError, type HostEntry, type RegistrySnapshot } from "../../src/services/hosts/host-registry";
import { settle } from "../support/clock";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { FINGERPRINT, NOW, avatarView, configList, connected, lost, recordedConfigs, rowGroupOf, runOf, savedHost, BROWSER, DESKTOP, MOBILE } from "../support/screens";
import { zhHans } from "../../src/i18n/messages/zh-Hans";
import { englishShown } from "../support/no-english";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
const mockParams: { id: string; from?: string; view?: string } = { id: "host-b" };
// The window's width where a test sets one (the four sizes); the test window's otherwise.
const mockWidth: { value: number | null } = { value: null };
// The page shown, as the router says it: its path, query and route segments.
const mockPlace: { path: string; params: Record<string, string>; segments: string[] } = { path: "/", params: {}, segments: [] };
const mockServices: { current: unknown } = { current: null };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => mockPlace.path, useGlobalSearchParams: () => mockPlace.params, useSegments: () => mockPlace.segments, useRootNavigationState: () => undefined, useLocalSearchParams: () => mockParams }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => (mockWidth.value === null ? actual.useLayout() : actual.layoutFor(mockWidth.value)) };
});
// What a page reads of a restart asked from this device, where a test gives none: none held, and a
// connection that never answers.
const mockQuiet = {
  hostOperations: () => ({ held: async () => [] }),
  connections: { of: () => ({ operate: () => new Promise(() => undefined), subscribe: () => () => undefined, snapshot: () => ({ host: { freshness: "unknown" } }), refresh: () => undefined }) },
};
// The same services for the same test's, as the App's are one for its life.
const mockMerged = new WeakMap<object, object>();
jest.mock("../../src/services/react", () => ({
  ...jest.requireActual<object>("../../src/services/react"),
  useServices: () => {
    const given = mockServices.current as object;
    if (!mockMerged.has(given)) mockMerged.set(given, { ...mockQuiet, ...given });
    return mockMerged.get(given);
  },
}));

beforeEach(() => {
  mockWidth.value = null;
  mockPlace.path = "/";
  mockPlace.params = {};
  mockPlace.segments = [];
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
  mockRouter.back.mockClear();
});

function pageProps(entry: HostEntry, connection: ConnectionState, more: Partial<HostPageProps> = {}): HostPageProps {
  return { entry, connection, now: NOW, client: MOBILE, problem: null, onRetry: jest.fn(), ...more };
}

/** Setup's props: the page's, no draft kept, editing as `editable` says (none by default). */
function setupProps(entry: HostEntry, connection: ConnectionState, more: Partial<Parameters<typeof HostSetupScreen>[0]> = {}): Parameters<typeof HostSetupScreen>[0] {
  return { ...pageProps(entry, connection), drafts: [], editable: false, onEdit: jest.fn(), onRepair: jest.fn(), restartNeeded: false, onRestart: jest.fn(), onNew: jest.fn(), ...more };
}

type ConnectionPageProps = Parameters<typeof HostConnectionScreen>[0];

/** The Connection details page's props, each handler a stand-in that succeeds. */
function connectionProps(entry: HostEntry, connection: ConnectionState, more: Partial<ConnectionPageProps> = {}) {
  return {
    ...pageProps(entry, connection),
    onRefresh: jest.fn(),
    onConnected: jest.fn(async (_: boolean) => undefined),
    onReread: jest.fn(async (): Promise<HostEntry | null> => entry),
    onForget: jest.fn(async () => undefined),
    onForgotten: jest.fn(),
    onAddRoute: jest.fn(async (_: string) => undefined),
    onRemoveRoute: jest.fn(async (_: string) => undefined),
    onRelayUse: jest.fn(),
    copy: jest.fn(async (_: string) => "copied" as const),
    ...more,
  };
}

const buttons = () => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);

/** When a reading was taken, as C06's evidence lines say it to the second (the key, the fingerprint). */
const seconds = (at: number) => `${clockTime(at)}:${String(new Date(at).getSeconds()).padStart(2, "0")}`;

/** What a panel's row says, its name first. */
const said = (label: string) => screen.getByLabelText(new RegExp(`^${label}, `)).props.accessibilityLabel as string;

const UNSUPPORTED = /^(Start|Stop|Restart|Update|Upgrade|Install|Run Doctor|Diagnose|Roll ?back|Approve|Reject|Edit|Save|Open Avatar|Remote access)/;

/** A failure of the saved Hosts' storage, as the registry gives it. */
const failed = (outcome: "unchanged" | "partial" | "unknown", stage: "credential" | "record" | null = null) => new HostRegistryError("storage", "Synthetic failure", "write_failed", outcome, stage);

const overview = (entry: HostEntry, state: ConnectionState, more: Partial<HostPageProps> = {}) => <HostOverviewScreen {...pageProps(entry, state, more)} onContinuePairing={jest.fn()} />;

describe("a Host's overview (C05)", () => {
  it("shows its name, how it is reached and its status; Connection details and the Avatar's state; nothing it cannot do", async () => {
    const entry = savedHost();
    await render(overview(entry, connected(entry)));
    for (const text of ["My Mac", "Remote device", "Connected", "Checked just now", "Connection", "On this Host", "Usual connection in use"]) expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    expect(screen.getByText("Stopped\nChecked just now.")).toBeTruthy(); // The Avatar's state, as read
    expect(buttons().filter((label) => UNSUPPORTED.test(label))).toEqual([]);
    expect(buttons()).not.toContain("Pair again");
    expect(buttons()).not.toContain("Check now"); // On Connection details
    for (const absent of ["Remote access", "Doctor", "Management target only"]) expect(screen.queryByText(absent)).toBeNull();
    expect(screen.queryByText(/have not changed/)).toBeNull();
  });

  it("review of cb5c08cc, item 1: the Avatar row keeps its state and last failure, and opens the Avatar page; none of Setup's configuration is here", async () => {
    const entry = savedHost();
    const failure = { code: "x", message: "error: ValueError", problems: null, stage: "construct Host" };
    const run = runOf({ state: "failed", source: { bundle: "home", default: false, file: null }, target: "home", failure });
    const state = connected(entry, { avatar: current(avatarView({ state: "failed", run, restart_required: true, changed_files: ["bundles/home.yaml"] }), NOW) });
    await render(overview(entry, state));
    const avatar = screen.getByLabelText(/^Avatar, /);
    expect(avatar.props.accessibilityLabel).toBe("Avatar, Failed\nLast attempt failed during construct Host · error: ValueError\nChecked just now.");
    expect(avatar.props.accessibilityRole).toBe("button");
    await fireEvent.press(avatar);
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/avatar");
    for (const absent of ["bundles/home.yaml", "Restart required", /Bundle · home/, /Running configuration|Last run used/]) expect(screen.queryByText(absent)).toBeNull();
  });

  it("review of cb5c08cc, item 1: Setup, named for what it opens, opens this Host's Setup, once on each of the four sizes: on this Host's list beside the navigation column, under More for this Host without it (C05)", async () => {
    const entry = savedHost();
    for (const [size, width] of [["large", 1920], ["laptop", 1440], ["tablet", 900], ["mobile", 390]] as const) {
      mockWidth.value = width;
      mockRouter.replace.mockClear();
      const shown = await render(overview(entry, connected(entry)));
      const entries = screen.getAllByRole("button", { name: /^Setup, / });
      expect([size, entries.map((button) => button.props.accessibilityLabel)]).toEqual([size, ["Setup, View running and saved configuration"]]);
      expect([size, screen.queryByText("More for this Host") !== null]).toEqual([size, size === "tablet" || size === "mobile"]);
      await fireEvent.press(entries[0]!);
      expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/setup");
      await shown.unmount();
    }
  });

  it("offers no row leading nowhere: the Avatar's state opens its page; Devices & access only where this device may open it", async () => {
    const entry = savedHost();
    const shown = await render(overview(entry, connected(entry)));
    await fireEvent.press(screen.getByRole("button", { name: /^Avatar, / }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/avatar");
    await fireEvent.press(screen.getByLabelText(/^Devices & access, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/access");

    // Not paired, or its pairing not finished: no Access to open.
    for (const credential of [{ state: "none" as const, stage: null }, { state: "pairing" as const, stage: "sent" as const }]) {
      const unpaired = savedHost({ credential });
      await shown.rerender(overview(unpaired, connected(unpaired)));
      expect(screen.queryByLabelText(/^Devices & access/)).toBeNull();
    }

    // This computer's Host: its own page asks the application to open it, back to this one.
    const local = savedHost({ id: "here", name: "Test Mac", address: null, routes: [], local: true, credential: { state: "none", stage: null } });
    mockPlace.path = "/settings/host/here";
    await shown.rerender(overview(local, connected(local), { client: DESKTOP }));
    expect(screen.getByText("This computer")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^Devices & access, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/here/access?from=${encodeURIComponent("/settings/host/here")}`);
  });

  it("review of 3acfe649, item 8: another saved route taken says which, never that the usual one is unavailable (no failure was seen)", async () => {
    const entry = savedHost({ routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, { address: "https://my-mac-backup.local:8443", source: "host", trust: null }] });
    const state = connected(entry, { route: { address: "https://my-mac-backup.local:8443", kind: "lan", network: "wifi" } });
    const shown = await render(overview(entry, state));
    expect(screen.getByText("Connected over https://my-mac-backup.local:8443")).toBeTruthy();
    expect(screen.getAllByText("Connected").length).toBeGreaterThan(0);
    expect(screen.queryByText(/backup (route|connection)|unavailable/i)).toBeNull();
    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, state)} />);
    expect(screen.queryByText(/backup route|unavailable|Not taken this time/i)).toBeNull();
    expect(screen.getAllByText("https://my-mac-backup.local:8443").length).toBeGreaterThan(0); // The address in use
  });

  it("marks the Avatar last seen once the connection is lost, and never says it stopped", async () => {
    const entry = savedHost();
    const running = connected(entry, { avatar: current(avatarView({ state: "running", run: runOf() }), NOW - 60_000) });
    await render(overview(entry, lost(running)));
    expect(screen.getByText(/^Last seen: Running/)).toBeTruthy();
    expect(screen.queryByText(/^Stopped/)).toBeNull();
    expect(screen.getByText(/this does not mean the Avatar stopped/)).toBeTruthy();
    expect(screen.getAllByText("No route answered").length).toBeGreaterThan(0);
  });

  it("offers no pairing again for a 403", async () => {
    const entry = savedHost();
    const state = connected(entry, { authorization: current({ state: "insufficient", scopes: ["manage"], because: null, cleanup: null, storage: null }, NOW) });
    await render(overview(entry, state));
    expect(screen.getByText("This device lacks management permission")).toBeTruthy();
    expect(buttons().filter((label) => /Pair/.test(label))).toEqual([]);
  });

  it("offers pairing again after a 401 only once the refused credential is removed", async () => {
    const entry = savedHost();
    const rejected = (cleanup: "cleared" | "unknown") => connected(entry, { authorization: current({ state: "rejected", scopes: [], because: null, cleanup, storage: null }, NOW) });
    const shown = await render(overview(entry, rejected("unknown")));
    expect(screen.getByText("This device's authorization was rejected")).toBeTruthy();
    expect(buttons().filter((label) => /Pair/.test(label))).toEqual([]);

    await shown.rerender(overview(entry, rejected("cleared")));
    await fireEvent.press(screen.getByLabelText("Pair again"));
    expect(mockRouter.push).toHaveBeenCalledWith("/pair?mode=manual&address=https%3A%2F%2Fmy-mac.local%3A8091");
  });

  it("offers what a state calls for: a route where there is none, the identity where another answered, a kept pairing, pairing where none", async () => {
    const none = savedHost({ routes: [], address: null });
    const shown = await render(overview(none, lost(connected(none), "no_route")));
    expect(screen.getAllByText("No available route").length).toBeGreaterThan(0);
    await fireEvent.press(screen.getByLabelText("Add a route"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/connection");

    const entry = savedHost();
    const changed = connected(entry, { identity: current({ state: "changed", recordedHostId: "hostid-a", observedHostId: "x", fingerprint: null, problem: null }, NOW) });
    await shown.rerender(overview(entry, changed));
    expect(screen.getByText("Another Host answered")).toBeTruthy();
    expect(buttons()).toContain("Review Host identity");

    const onContinuePairing = jest.fn();
    const pairing = savedHost({ credential: { state: "pairing", stage: "sent" } });
    await shown.rerender(<HostOverviewScreen {...pageProps(pairing, connected(pairing))} onContinuePairing={onContinuePairing} />);
    await fireEvent.press(screen.getByLabelText("Continue pairing"));
    expect(onContinuePairing).toHaveBeenCalled();

    const unpaired = savedHost({ credential: { state: "none", stage: null, scopes: [] } });
    await shown.rerender(overview(unpaired, { ...connected(unpaired), authorization: { freshness: "unknown" } }));
    expect(screen.getByText("Not paired")).toBeTruthy();
    expect(buttons()).toContain("Pair this Host");
  });

  it("keeps long names (64 characters, between words), addresses and errors on the page", async () => {
    const long = "Studio Mac in the shared family workshop and remote creative room";
    expect(long.length).toBeGreaterThanOrEqual(64);
    const entry = savedHost({ name: long, address: "https://very-long-host-name.local:8091", routes: [{ address: "https://very-long-host-name.local:8091", source: "manual", trust: null }] });
    const failure = { code: "x", message: "y".repeat(400), problems: null, stage: "configuration" };
    await render(overview(entry, connected(entry, { avatar: current(avatarView({ state: "failed", run: runOf({ state: "failed", failure }) }), NOW) })));
    const heading = screen.getAllByText(long).find((node) => node.props.accessibilityRole === "header")!;
    expect(heading.props.numberOfLines).toBeUndefined(); // Wraps, never cut
    expect(screen.queryByText(long.toUpperCase())).toBeNull(); // No eyebrow repeating it
    expect(screen.getAllByText(new RegExp("y{400}")).length).toBeGreaterThan(0);
  });

  it("in Chinese: the Overview shows no English the Chinese says otherwise", async () => {
    const entry = savedHost();
    await render(
      <TextProvider language="zh-Hans" system="en">
        {overview(entry, connected(entry))}
      </TextProvider>,
    );
    expect(englishShown()).toEqual([]);
  });
});

describe("a Host's overview while a restart asked from this device is not confirmed back (P3)", () => {
  it("says the restart, never the last reading as now: neither connected and checked just now nor the Avatar running", async () => {
    const entry = savedHost();
    const running = connected(entry, { avatar: current(avatarView({ state: "running" }), NOW) });
    const shown = await render(<HostOverviewScreen {...pageProps(entry, running)} onContinuePairing={jest.fn()} restart="restarting" />);
    expect(screen.getAllByText("Restarting").length).toBeGreaterThan(0);
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.queryByText("Checked just now")).toBeNull();
    expect(screen.getByLabelText(/^Avatar, Not confirmed while the Host restarts/)).toBeTruthy();
    expect(screen.queryByText(/^Running/)).toBeNull();

    await shown.rerender(<HostOverviewScreen {...pageProps(entry, running)} onContinuePairing={jest.fn()} restart="checking" />);
    expect(screen.getAllByText("Checking after the restart").length).toBeGreaterThan(0);
    expect(screen.queryByText("Connected")).toBeNull();
    // 33403078 review: its restart page, where checking again reads it back, reached from here.
    await fireEvent.press(screen.getByLabelText("Host restart, Checking after the restart"));
    expect(mockRouter.replace).toHaveBeenCalledWith(`/settings/host/${encodeURIComponent(entry.id)}/restart`);

    // Confirmed back: its readings stand again.
    await shown.rerender(<HostOverviewScreen {...pageProps(entry, running)} onContinuePairing={jest.fn()} restart={null} />);
    expect(screen.getAllByText("Connected").length).toBeGreaterThan(0);
  });
});

describe("a Host's pages", () => {
  it("review of a96a7828: Access reached by a link while not listed (this device not paired) is named Access in the menu, never Overview; nothing more is offered", async () => {
    const entry = savedHost({ credential: { state: "none", stage: null, requestId: null, deviceId: null, scopes: [] } as never });
    await render(
      <HostShell entry={entry} page="access" problem={null} onRetry={jest.fn()}>
        <></>
      </HostShell>,
    );
    const menu = screen.getByRole("button", { name: "Access" });
    expect(menu.props.accessibilityHint).toBe("Shows the pages of My Mac");
    expect(screen.queryByRole("button", { name: "Overview" })).toBeNull();
    await fireEvent.press(menu);
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.props.accessibilityLabel)).toEqual(["Overview", "Avatar", "Setup"]); // Still not listed
    expect(items.every((item) => item.props.accessibilityHint !== "The page shown")).toBe(true);
    expect(screen.queryByText("Current")).toBeNull();
  });

  // Shown here as on a phone (the test window's 750 points at 200% text): the page just above.
  it("go up to the page above (Figma C05); Connection details is Overview's: Overview stays chosen and it goes up to it", async () => {
    const entry = savedHost();
    const shown = await render(<HostConnectionScreen {...connectionProps(entry, connected(entry))} />);
    // The section menu names the function chosen: Overview, on its Connection details page.
    expect(screen.getByRole("button", { name: "Overview" }).props.accessibilityHint).toBe("Shows the pages of My Mac");
    expect(screen.queryByLabelText("Setup")).toBeNull();
    expect(screen.getByLabelText("Back to app")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("My Mac"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a");

    await shown.rerender(<HostSetupScreen {...setupProps(entry, connected(entry))} />);
    expect(screen.getByRole("button", { name: "Setup" }).props.accessibilityHint).toBe("Shows the pages of My Mac");
    expect(screen.getByLabelText("My Mac").props.accessibilityRole).toBe("link");

    await shown.rerender(overview(entry, connected(entry)));
    expect(screen.queryByLabelText("My Mac")).toBeNull(); // The page shown is no link to itself
    await fireEvent.press(screen.getByLabelText("Hosts"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/hosts");
    expect(mockRouter.back).not.toHaveBeenCalled();
    // A Host's own pages take one another's place: none stacks over another.
    await fireEvent.press(screen.getByLabelText(/^Connection details, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/connection");
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("reach Connection details, never Access, for a Host this device holds no access to", async () => {
    const entry = savedHost({ credential: { state: "none" } as HostEntry["credential"] });
    await render(<HostConnectionScreen {...connectionProps(entry, connected(entry))} />);
    expect(screen.getAllByText("Connection details").length).toBeGreaterThan(0);
    expect(screen.queryByLabelText("Access")).toBeNull();
    expect(screen.getByLabelText("Forget this Host…")).toBeTruthy();
  });
});

describe("a Host's Setup (F00)", () => {
  it("review of fb986d87, item 3: lists each Setup under way kept on this device, each taken up where it stands", async () => {
    const entry = savedHost();
    const onContinue = jest.fn();
    const flows = [{ bundle: "studio", stage: "credentials", started: null }, { bundle: "lab", stage: "restart", started: null }, { bundle: "home", stage: "start", started: { at: 1 } }];
    await render(<HostSetupScreen {...setupProps(entry, connected(entry), { editable: true, flows, onContinue })} />);
    // Listed on Setup home itself, as the originals' notes say (In progress on this device).
    expect(screen.getByText("In progress on this device")).toBeTruthy();
    expect(screen.getByText("Current: Credentials")).toBeTruthy();
    expect(screen.getByText("Current: Restart Host")).toBeTruthy();
    // Started by its Setup: finished, only its record on this device left, never its start step.
    expect(screen.getByText("Avatar started · Finishing on this device")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^lab · Continue setup/));
    expect(onContinue).toHaveBeenCalledWith("lab");
  });

  it("shows the saved bundles and the saved default apart, each with its source and read time; the default marked once", async () => {
    const entry = savedHost();
    const state = connected(entry, {
      avatar: current(avatarView({ state: "running", run: runOf({ source: { bundle: "lab", default: false, file: null }, target: "lab" }) }), NOW),
      configs: current(configList({ bundles: [{ name: "home", revision: "1" }, { name: "lab", revision: "2" }], default_bundle: "home", profiles: [{ name: "fast", revision: "1" }] }), NOW),
    });
    await render(<HostSetupScreen {...setupProps(entry, state)} />);
    expect(screen.getByText("2 bundles")).toBeTruthy();
    expect(screen.getByText("home — default bundle")).toBeTruthy();
    expect(screen.getByText("lab")).toBeTruthy();
    expect(screen.queryByText("lab — default bundle")).toBeNull();
    expect(screen.getByText("Profiles: fast.")).toBeTruthy();
    expect(screen.getByText("Configuration directory · Read just now")).toBeTruthy();
    expect(screen.getByText("Saved default")).toBeTruthy();
    expect(screen.getByText("home")).toBeTruthy();
    expect(screen.getByText("Host settings · Read just now")).toBeTruthy();
    expect(screen.getByText("An empty directory is not an unconfigured Host")).toBeTruthy();
    // Its running configuration, read-only (until the Avatar page takes it), folded to its summary;
    // no Doctor card, no footer status, nothing to press but the frame's and Show details.
    expect(screen.getByText("Running configuration")).toBeTruthy();
    expect(screen.getByText("Bundle · lab · No restart reported")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show details", expanded: false })).toBeTruthy();
    for (const absent of ["Diagnostic input · Unknown", "Read-only Setup facts", "lab was started by name."]) expect(screen.queryByText(absent)).toBeNull();
    expect(buttons().filter((label) => UNSUPPORTED.test(label) || /Check now|Restart|Save|Apply/.test(label))).toEqual([]);
  });

  it("review of cb5c08cc, item 2: the Running configuration folded by default to one summary and Show details; Show details shows the source, saved vs. running, the restart report, the files changed and when each was read; Hide details the summary again; neither saves, restarts nor reads anything", async () => {
    const entry = savedHost();
    const onRetry = jest.fn();
    const run = runOf({ source: { bundle: null, default: false, file: "/home/owner/configs/studio.yaml" }, target: "/home/owner/configs/studio.yaml" });
    const state = connected(entry, {
      avatar: current(avatarView({ state: "running", run, restart_required: true, changed_files: ["studio.yaml", "voice.yaml"] }), NOW),
      configs: current(configList({ bundles: [{ name: "home", revision: "1" }], default_bundle: "home" }), NOW - 5 * 60_000),
    });
    const details = ["Saved vs. running", "This Host started from studio.yaml.", "The saved default is home.", "Saving a default does not switch this run.", "Restart", "This Host requires a restart to apply the reported changes.", "Changed files", "studio.yaml, voice.yaml", "Avatar status read just now · saved settings read 5 min ago · Read only"];
    for (const width of [1920, 1440, 900, 390]) {
      mockWidth.value = width;
      const shown = await render(<HostSetupScreen {...setupProps(entry, state, { onRetry })} />);
      expect(screen.getByText("Explicit file · studio.yaml · Restart required")).toBeTruthy();
      for (const text of details) expect([width, text, screen.queryByText(text)]).toEqual([width, text, null]);

      await fireEvent.press(screen.getByRole("button", { name: "Show details", expanded: false }));
      expect(screen.getByText("Explicit file · studio.yaml · Restart required")).toBeTruthy(); // The summary stays
      for (const text of details) expect(screen.getByText(text)).toBeTruthy();
      expect(screen.queryByText(/\/home\/owner/)).toBeNull(); // No private directory
      expect(screen.queryByRole("button", { name: "Show details" })).toBeNull();

      await fireEvent.press(screen.getByRole("button", { name: "Hide details", expanded: true }));
      expect(screen.getByText("Explicit file · studio.yaml · Restart required")).toBeTruthy();
      for (const text of details) expect(screen.queryByText(text)).toBeNull();
      expect(screen.getByRole("button", { name: "Show details", expanded: false })).toBeTruthy();
      await shown.unmount();
    }
    // Disclosure only: nothing read again, nothing opened, nothing to save, restart or apply.
    expect(onRetry).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("review of cb5c08cc, item 2: each state in its own words, folded and shown: not read, a report out of date, starting with no source, a last run after it stopped, none run", async () => {
    const entry = savedHost();
    const before = NOW - 5 * 60_000;
    const failure = { code: "x", message: "error: ValueError", problems: null, stage: "construct Host" };
    const saved = configList({ bundles: [{ name: "home", revision: "1" }], default_bundle: "home" });
    const home = runOf({ source: { bundle: "home", default: true, file: null }, target: null });
    const cases: readonly [string, ConnectionState, string, readonly string[]][] = [
      ["not read", { ...connected(entry), avatar: { freshness: "unknown" } }, "Source unknown · Restart status unknown", ["Not read yet.", "Unknown", "Avatar status not read yet · saved settings read just now · Read only"]],
      ["out of date", lost(connected(entry, { avatar: current(avatarView({ state: "running", run: home, restart_required: true }), before), configs: current(saved, before) })), `Last seen · home at ${clockTime(before)} · Restart status unknown`, ["The last report named home. The current source could not be read.", "The saved settings could not be read now.", "A stale report cannot establish whether a restart is needed.", "Unknown · the report is out of date", `Avatar status last read at ${clockTime(before)} · saved settings last read at ${clockTime(before)} · Read only`]],
      ["starting", connected(entry, { avatar: current(avatarView({ state: "starting", run: runOf({ state: "starting", source: null, target: "lab" }) }), NOW) }), "Starting · Source unknown · Restart status unknown", ["lab was requested. This Host has not confirmed the source of this run.", "Waiting for a current restart report.", "Unknown · no report yet"]],
      ["stopped", connected(entry, { configs: current(saved, NOW), avatar: current(avatarView({ state: "stopped", run: runOf({ ...home, state: "stopped" }) }), NOW) }), "Stopped · Last run used home · Restart not applicable", ["The last run used the home bundle, the default at startup.", "home is also the saved default. Matching names do not confirm identical contents.", "Nothing is running.", "Restart advice does not apply while Avatar is not running.", "Not applicable"]],
      ["failed", connected(entry, { avatar: current(avatarView({ state: "failed", run: runOf({ ...home, state: "failed", failure }) }), NOW) }), "Failed · Last run used home · Restart not applicable", ["The last run used the home bundle, the default at startup.", "Last attempt failed during construct Host · error: ValueError"]],
      ["none run", connected(entry), "Not running · Restart not applicable", ["No run reported since the Host started.", "No saved default is set."]],
    ];
    for (const [name, state, summary, shownLines] of cases) {
      const shown = await render(<HostSetupScreen {...setupProps(entry, state)} />);
      expect([name, screen.queryByText(summary) !== null]).toEqual([name, true]);
      for (const line of shownLines) expect([name, line, screen.queryByText(line)]).toEqual([name, line, null]);
      await fireEvent.press(screen.getByRole("button", { name: "Show details" }));
      for (const line of shownLines) expect([name, line, screen.queryAllByText(line).length > 0]).toEqual([name, line, true]);
      await shown.unmount();
    }
  });

  it("review of effebfc3, item 3: what runs (as reported, its file named only), what is saved (its own freshness) and a restart waited for, apart, on Setup (Figma 5587:22467, details 5619:137609)", async () => {
    const entry = savedHost();
    // An explicit file's run, no bundle saved: the run said by its file's name; no bundle is not "unconfigured".
    const fileRun = runOf({ source: { bundle: null, default: false, file: "/home/owner/configs/custom.yaml" }, target: "/home/owner/configs/custom.yaml" });
    const shown = await render(<HostSetupScreen {...setupProps(entry, connected(entry, { avatar: current(avatarView({ state: "running", run: fileRun }), NOW), configs: current(configList(), NOW) }))} />);
    expect(screen.getByText("Explicit file · custom.yaml · No restart reported")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByText("This Host started from custom.yaml.")).toBeTruthy();
    expect(screen.getByText("No saved default is set.")).toBeTruthy();
    expect(screen.queryByText(/\/home\/owner/)).toBeNull(); // No private directory
    expect(screen.getByText("No bundles found")).toBeTruthy();
    expect(screen.getByText("Not set")).toBeTruthy(); // The saved default
    expect(screen.getByText("An empty directory is not an unconfigured Host")).toBeTruthy();
    expect(screen.queryByText(/not configured|unconfigured\./)).toBeNull();

    // Bundles read before, the Avatar now, a restart waited for: each its own freshness.
    const before = NOW - 5 * 60_000;
    const homeRun = runOf({ source: { bundle: "home", default: false, file: null }, target: "home" });
    await shown.rerender(
      <HostSetupScreen
        {...setupProps(entry, connected(entry, {
          avatar: current(avatarView({ state: "running", run: homeRun, restart_required: true, changed_files: ["bundles/home.yaml"] }), NOW),
          configs: lastSeen(current(configList({ bundles: [{ name: "home", revision: "1" }], default_bundle: "home" }), before)),
        }))}
      />,
    );
    // A new reading keeps the details shown: showing them is the page's own.
    expect(screen.getByRole("button", { name: "Hide details", expanded: true })).toBeTruthy();
    expect(screen.getByText("Bundle · home · Restart required")).toBeTruthy();
    expect(screen.getByText("home was started by name.")).toBeTruthy();
    expect(screen.getByText("Last seen: 1 bundle")).toBeTruthy(); // Saved, read before: never under the Avatar's freshness
    expect(screen.getByText("Last seen: home")).toBeTruthy(); // The saved default
    expect(screen.getByText(`Configuration directory · Last read ${clockTime(before)}`)).toBeTruthy();
    expect(screen.getByText("The saved settings could not be read now.")).toBeTruthy(); // Never compared with the run read now
    expect(screen.getByText(`Avatar status read just now · saved settings last read at ${clockTime(before)} · Read only`)).toBeTruthy();
    expect(screen.getByText("This Host requires a restart to apply the reported changes.")).toBeTruthy();
    expect(screen.getByText("bundles/home.yaml")).toBeTruthy();
    expect(buttons().filter((label) => /Restart|Save|Apply/.test(label))).toEqual([]); // Read-only
  });

  it("review of a6a8c379: settings the Host could not read (as a real Host answers it): the saved default unknown with its problem on both cards, never Not set; the bundles and the run as read", async () => {
    const entry = savedHost();
    const read = NOW - 5 * 60_000;
    const run = runOf({ source: { bundle: "demo", default: false, file: null }, target: "demo" });
    const state = (configs: ConnectionState["configs"]) => connected(entry, { avatar: current(avatarView({ state: "running", run }), NOW), configs });
    const problem = "Settings problem reported: Settings are not valid YAML: /home/user/.local/share/alphaavatar/settings/settings.yaml at line 2";

    const shown = await render(<HostSetupScreen {...setupProps(entry, state(current(recordedConfigs("configs-settings-problem"), read)))} />);
    // Saved default: could not be read, why, and when the check failed (not "read").
    expect(screen.getByText("Could not be read")).toBeTruthy();
    expect(screen.getByText(problem)).toBeTruthy();
    expect(screen.getByText("Host settings · Check failed 5 min ago")).toBeTruthy();
    // The bundles, read all the same; none marked the default.
    expect(screen.getByText("1 bundle")).toBeTruthy();
    expect(screen.getByText("demo")).toBeTruthy();
    expect(screen.getByText("Configuration directory · Read 5 min ago")).toBeTruthy();
    expect(screen.queryByText("demo — default bundle")).toBeNull();
    // The run, its own report.
    expect(screen.getByText("Bundle · demo · No restart reported")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByText("demo was started by name.")).toBeTruthy();
    expect(screen.getByText(`The saved default could not be read. ${problem}`)).toBeTruthy();
    expect(screen.getByText("Avatar status read just now · saved default check failed 5 min ago · Read only")).toBeTruthy();
    for (const absent of ["Not set", "No saved default is set.", /also the saved default|does not switch|saved settings read/]) expect(screen.queryByText(absent)).toBeNull();

    // Read before and not since: still could not be read, the check's time its own.
    await shown.rerender(<HostSetupScreen {...setupProps(entry, state(lastSeen(current(recordedConfigs("configs-settings-problem"), read))))} />);
    expect(screen.getByText("Could not be read")).toBeTruthy();
    expect(screen.getByText(`Host settings · Last check failed ${clockTime(read)}`)).toBeTruthy();
    expect(screen.getByText("The saved settings could not be read now.")).toBeTruthy();
    expect(screen.queryByText("Not set")).toBeNull();

    // Read, none set: Not set on both; read, one set: its name on both (as a real Host answers each).
    await shown.rerender(<HostSetupScreen {...setupProps(entry, state(current(recordedConfigs("configs-empty"), NOW)))} />);
    expect(screen.getByText("Not set")).toBeTruthy();
    expect(screen.getByText("No saved default is set.")).toBeTruthy();
    expect(screen.getByText("Host settings · Read just now")).toBeTruthy();
    expect(screen.queryByText("Could not be read")).toBeNull();
    await shown.rerender(<HostSetupScreen {...setupProps(entry, state(current(recordedConfigs("configs-default"), NOW)))} />);
    expect(screen.getByText("demo — default bundle")).toBeTruthy();
    expect(screen.getAllByText("demo").length).toBeGreaterThan(0); // The saved default card
    // Profiles by their whole path below configs/profiles (the Avatar's, then by function), never the last part.
    expect(screen.getByText(/^Profiles: demo\/agent\/runtime\/main, demo\/host\/host\/main, demo\/plugins\/foundation\/context\/main, /)).toBeTruthy();
    expect(screen.getByText("demo is also the saved default. Matching names do not confirm identical contents.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hide details", expanded: true })).toBeTruthy(); // Still shown: new readings keep it
  });

  it("not read while authorized: not read yet, not an empty configuration, and no word of management access; unauthorized: management access only", async () => {
    const entry = savedHost();
    const unread = { ...connected(entry), configs: { freshness: "unknown" } as const };
    const shown = await render(<HostSetupScreen {...setupProps(entry, unread)} />);
    expect(screen.getAllByText("Not read yet")).toHaveLength(2);
    expect(screen.getAllByText("This is not an empty configuration: it has not been read from the Host.").length).toBeGreaterThan(0);
    expect(screen.queryByText(/management access/)).toBeNull();
    expect(screen.queryByText("No bundles found")).toBeNull();

    // This computer's Host, its owner: the same.
    const local = savedHost({ id: "here", local: true, routes: [], address: null, credential: { state: "none", stage: null } });
    await shown.rerender(<HostSetupScreen {...setupProps(local, { ...unread, entryId: "here", authorization: current({ state: "owner", scopes: [], because: null, cleanup: null, storage: null }, NOW) })} />);
    expect(screen.queryByText(/management access/)).toBeNull();

    await shown.rerender(<HostSetupScreen {...setupProps(entry, { ...unread, authorization: { freshness: "unknown" } })} />);
    expect(screen.getAllByText("Read with management access only.")).toHaveLength(2);
    expect(screen.queryByText("Not read yet")).toBeNull();
  });

  it("read before and not since: last seen, with its time", async () => {
    const entry = savedHost();
    const before = NOW - 5 * 60_000;
    const state = { ...connected(entry), configs: lastSeen(current(configList({ bundles: [{ name: "home", revision: "1" }], default_bundle: "home" }), before)) };
    await render(<HostSetupScreen {...setupProps(entry, state)} />);
    expect(screen.getByText("Last seen: 1 bundle")).toBeTruthy();
    expect(screen.getByText(`Configuration directory · Last read ${clockTime(before)}`)).toBeTruthy();
    expect(screen.queryByText(/Read just now/)).toBeNull();
  });

  it("in Chinese: Setup not read yet, its settings unreadable, its details: no English the Chinese says otherwise", async () => {
    const entry = savedHost();
    const page = (configs: Parameters<typeof pageProps>[1]["configs"]) => (
      <TextProvider language="zh-Hans" system="en">
        <HostSetupScreen {...setupProps(entry, { ...connected(entry), configs })} />
      </TextProvider>
    );
    const shown = await render(page({ freshness: "unknown" }));
    expect(englishShown()).toEqual([]);
    await shown.rerender(page(current(recordedConfigs("configs-settings-problem"), NOW)));
    expect(englishShown()).toEqual([]);
    await shown.rerender(page({ freshness: "unknown" }));
    await fireEvent.press(screen.getByRole("button", { name: zhHans.host.facts.runningConfig.show }));
    expect(englishShown()).toEqual([]);
  });
});

describe("a Host's Connection details", () => {
  it("C06 D1 (5948:138602): its title and the connection in one line, checking again under it; one panel, each fact its value and what observed it when, Technical details last; no full key or fingerprint on the page", async () => {
    const entry = savedHost();
    const onRefresh = jest.fn();
    const shown = await render(<HostConnectionScreen {...connectionProps(entry, connected(entry), { onRefresh })} />);
    expect(screen.getAllByText("Connection details").length).toBeGreaterThan(0);
    expect(screen.getByText("My Mac · Connected directly over Wi-Fi")).toBeTruthy();
    const at = NOW - 5_000;
    expect(rowGroupOf(screen.getByLabelText(/^Connection in use, /)).rows).toEqual([
      `Connection in use, Direct · Local network\nThis device · Verified today at ${clockTime(at)}`,
      "Address and source, https://my-mac.local:8091\nEntered on this device",
      `Transport, Encrypted connection\nThis device · ${clockTime(at)}`,
      `Identity, Matches the saved device\nIdentity check · ${clockTime(at)}`,
      `Compatibility, Compatible with this app\nMy Mac · ${clockTime(at)}`,
      `Access, Management access allowed\nMy Mac · ${clockTime(at)}`,
      `TLS public key, Current · Matches the signed record\nTLS handshake · This device · Today at ${seconds(at)}`,
      `Host identity fingerprint, Current · Matches the saved identity\nSigned identity · My Mac · Today at ${seconds(at)}`,
      expect.stringMatching(/^Technical details/),
    ]);
    expect(screen.queryByText(FINGERPRINT)).toBeNull(); // In full under Technical details only
    expect(screen.queryByText("k")).toBeNull();
    // What is saved here, one row; the actions in a column; checking again, a quiet action.
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(screen.getByLabelText("My Mac, Device identity and access saved\nDisconnecting keeps both.")).toBeTruthy();
    expect(buttons()).toEqual(expect.arrayContaining(["Check now", "Disconnect…", "Forget this Host…"]));
    expect(screen.queryByLabelText("Check again")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Check now"));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Not supervised now (the App in the background): nothing to check again.
    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, { ...connected(entry), supervision: "paused" }, { onRefresh })} />);
    expect(screen.getByText("My Mac · Paused while the App is in the background")).toBeTruthy();
    expect(screen.queryByLabelText("Check now")).toBeNull();
    expect(screen.queryByLabelText("Check again")).toBeNull();
  });

  it("C06 TE and TFail: read before and not since, each value out of date at its own time and Check again the step under the facts; another Host answering, the page's title says the check failed", async () => {
    const entry = savedHost();
    const onRefresh = jest.fn();
    const shown = await render(<HostConnectionScreen {...connectionProps(entry, lost(connected(entry)), { onRefresh })} />);
    expect(screen.getByText("My Mac · No route answered")).toBeTruthy();
    expect(said("Connection in use")).toContain("A failed request cannot show whether the Host or its Avatar stopped.");
    expect(said("Connection in use")).toContain(`This device · Today at ${clockTime(NOW - 1_000)}`);
    expect(said("TLS public key")).toBe(`TLS public key, Out of date · Matches the signed record\nTLS handshake · This device · Today at ${seconds(NOW - 5_000)}`);
    expect(said("Host identity fingerprint")).toBe(`Host identity fingerprint, Out of date · Matches the saved identity\nSigned identity · My Mac · Today at ${seconds(NOW - 5_000)}`);
    expect(screen.queryByLabelText("Check now")).toBeNull();
    await fireEvent.press(screen.getByLabelText("Check again"));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Reached, the identity not verified: verification needs attention.
    const unverified = connected(entry, { identity: current({ state: "unverified", recordedHostId: "hostid-a", observedHostId: null, fingerprint: null, problem: "malformed" }, NOW - 5_000) });
    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, unverified, { onRefresh })} />);
    expect(screen.getByText("My Mac · Verification needs attention. Reconnect before using saved access.")).toBeTruthy();
    expect(said("Host identity fingerprint")).toBe(`Host identity fingerprint, Unknown · Couldn't read the signed identity\nThis device · Read failed today at ${seconds(NOW - 5_000)}`);

    const changed = connected(entry, { identity: current({ state: "changed", recordedHostId: "hostid-a", observedHostId: "hostid-x", fingerprint: null, problem: null }, NOW - 5_000) });
    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, changed, { onRefresh })} />);
    expect(screen.getByText("Identity check failed")).toBeTruthy();
    expect(screen.getByText("The saved identity does not match. Access is paused. Confirm the device before you try again.")).toBeTruthy();
    expect(said("Host identity fingerprint")).toBe(`Host identity fingerprint, Failed · Different Host\nIdentity check · Today at ${seconds(NOW - 5_000)}`);
    expect(said("Identity")).toContain("Your saved access was not sent.");
  });

  it("review of 7eedba66, P2: a key or an identity check that failed or was not verified, read before and not since, stays that result, said out of date, at its own time and by what actually observed it; never a match, never a signed identity read", async () => {
    const entry = savedHost();
    const key = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEstale+key";
    const keyAt = NOW - 7_000;
    const idAt = NOW - 9_000;
    const keys = [
      [{ state: "pinned", key, listed: false }, "Not in the signed record"],
      [{ state: "untrusted", key, listed: null }, "Not trusted"],
      [{ state: "pinned", key, listed: true }, "Matches the signed record"], // The control: a match stays a match
    ] as const;
    for (const [transport, result] of keys) {
      const shown = await render(<HostConnectionScreen {...connectionProps(entry, lost(connected(entry, { transport: current(transport, keyAt) })))} />);
      expect(said("TLS public key")).toBe(`TLS public key, Out of date · ${result}\nTLS handshake · This device · Today at ${seconds(keyAt)}`);
      // Its key in full still there to compare and copy, said out of date.
      await fireEvent.press(screen.getByLabelText(/^Technical details/));
      const full = screen.getByLabelText(new RegExp(`^TLS public key, ${key.replace(/\+/g, "\\+")}\\s`));
      expect(within(full).getByText(key).props.selectable).toBe(true);
      expect(full.props.accessibilityLabel).toContain(`Out of date · TLS handshake · This device · Today at ${seconds(keyAt)}`);
      expect(buttons()).toContain("Copy public key");
      await shown.unmount();
    }

    const checks = [
      [{ state: "changed", recordedHostId: "hostid-a", observedHostId: "hostid-x", fingerprint: null, problem: null }, "Out of date · Failed · Different Host", `Identity check · Today at ${seconds(idAt)}`],
      [{ state: "unverified", recordedHostId: "hostid-a", observedHostId: null, fingerprint: null, problem: "malformed" }, "Out of date · Unknown · Couldn't read the signed identity", `This device · Read failed today at ${seconds(idAt)}`],
      [{ state: "unverified", recordedHostId: "hostid-a", observedHostId: "hostid-a", fingerprint: null, problem: "signature" }, "Out of date · Unknown · Not verified", `Identity check · Today at ${seconds(idAt)}`],
      [{ state: "verified", recordedHostId: "hostid-a", observedHostId: "hostid-a", fingerprint: FINGERPRINT, problem: null }, "Out of date · Matches the saved identity", `Signed identity · My Mac · Today at ${seconds(idAt)}`], // The control
    ] as const;
    for (const [identity, result, seen] of checks) {
      const shown = await render(<HostConnectionScreen {...connectionProps(entry, lost(connected(entry, { identity: current(identity, idAt) })))} />);
      expect([identity.state, said("Host identity fingerprint")]).toEqual([identity.state, `Host identity fingerprint, ${result}\n${seen}`]);
      if (identity.state !== "verified") expect(said("Host identity fingerprint")).not.toMatch(/Matches|Signed identity/);
      // The fingerprint in full: the one verified, else the one saved, said to be saved; copied either way.
      await fireEvent.press(screen.getByLabelText(/^Technical details/));
      const full = screen.getByLabelText(new RegExp(`^Host identity fingerprint, ${FINGERPRINT}\\s`));
      expect(full.props.accessibilityLabel).toContain(identity.state === "verified" ? `Out of date · Signed identity · My Mac · Today at ${seconds(idAt)}` : "Saved on this device · Confirmed ");
      expect(buttons()).toContain("Copy fingerprint");
      await shown.unmount();
    }
  });

  it("review of 0c75c441, item 1, as C06 now places it (D1, TC): the key's row says how it stands, pinned (listed or not) or not trusted, read by the handshake when; the key itself, selectable, under Technical details with its own copy, apart from the fingerprint", async () => {
    const entry = savedHost();
    const key = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEtls+key+of+this+route";
    const at = NOW - 5_000;
    const states = [
      [{ state: "pinned", key, listed: true }, "Matches the signed record", "Transport, Encrypted connection"],
      [{ state: "pinned", key, listed: false }, "Not in the signed record", "Transport, Pinned key not listed by the Host's identity\nNothing secret is sent over it."],
      [{ state: "untrusted", key, listed: null }, "Not trusted", "Transport, Not trusted\nNothing is sent over it."],
    ] as const;
    for (const [transport, value, transportRow] of states) {
      const shown = await render(<HostConnectionScreen {...connectionProps(entry, connected(entry, { transport: current(transport, at) }))} />);
      expect(said("TLS public key")).toBe(`TLS public key, Current · ${value}\nTLS handshake · This device · Today at ${seconds(at)}`);
      expect(said("Transport")).toContain(transportRow);
      expect(screen.queryByText(key)).toBeNull();
      await fireEvent.press(screen.getByLabelText(/^Technical details/));
      const full = screen.getByLabelText(new RegExp(`^TLS public key, ${key.replace(/\+/g, "\\+")}\\s`));
      expect(within(full).getByText(key).props.selectable).toBe(true);
      expect(full.props.accessibilityLabel).toContain(`Current · TLS handshake · This device · Today at ${seconds(at)}`);
      expect(full.props.accessibilityLabel).not.toContain(FINGERPRINT); // Never the identity's key
      expect(buttons()).toContain("Copy public key");
      await shown.unmount();
    }
    // Read before the connection was lost: its key still there to compare, out of date.
    await render(<HostConnectionScreen {...connectionProps(entry, lost(connected(entry, { transport: current(states[0][0], at) })))} />);
    await fireEvent.press(screen.getByLabelText(/^Technical details/));
    expect(within(screen.getByLabelText(/^TLS public key, MFkw/)).getByText(key).props.selectable).toBe(true);
    expect(said("TLS public key")).toContain("Out of date · TLS handshake");
  });

  it("review of 68fce750, item 2, as C06 says it: each fact what observed it and at its own time (current, out of date), never another's or the page's; never read, no time", async () => {
    const entry = savedHost();
    const base = connected(entry);
    const at = { transport: NOW - 60_000, identity: NOW - 2 * 60_000, compatibility: NOW - 3 * 60_000, authorization: NOW - 4 * 60_000 };
    const own = <T,>(observed: { readonly freshness: string; readonly value?: T }, when: number) => current(observed.value as T, when);
    const state = connected(entry, {
      transport: own(base.transport, at.transport),
      identity: own(base.identity, at.identity),
      compatibility: own(base.compatibility, at.compatibility),
      authorization: own(base.authorization, at.authorization),
    });
    const rows = [
      ["Transport", "Encrypted connection", "This device", at.transport],
      ["Identity", "Matches the saved device", "Identity check", at.identity],
      ["Compatibility", "Compatible with this app", "My Mac", at.compatibility],
      ["Access", "Management access allowed", "My Mac", at.authorization],
    ] as const;
    const others = (time: number) => rows.map((row) => row[3]).filter((other) => other !== time).map(clockTime);

    const shown = await render(<HostConnectionScreen {...connectionProps(entry, state)} />);
    for (const [label, value, observer, time] of rows) expect(said(label)).toBe(`${label}, ${value}\n${observer} · ${clockTime(time)}`);

    // Read before the connection was lost: out of date, each at its own time, never another's.
    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, lost(state))} />);
    for (const [label, value, observer, time] of rows) {
      expect(said(label)).toBe(`${label}, Out of date · ${value}\n${observer} · ${clockTime(time)}`);
      for (const other of others(time)) expect([label, said(label).includes(other)]).toEqual([label, false]);
    }

    // Never read: not checked yet, with no time.
    const unread = { freshness: "unknown" } as const;
    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, connected(entry, { transport: unread, identity: unread, compatibility: unread, authorization: unread }))} />);
    for (const [label] of rows) expect(said(label)).toBe(`${label}, Not checked yet`);
    expect(said("TLS public key")).toBe("TLS public key, Unknown · Not read yet");
    expect(said("Host identity fingerprint")).toBe("Host identity fingerprint, Unknown · Not read yet");
  });

  it("review of 0c75c441, item 2, as C06 D1 draws it: the address in use, selectable to copy, in the body face, wrapping rather than cut; where it came from beside it", async () => {
    const entry = savedHost();
    const shown = await render(<HostConnectionScreen {...connectionProps(entry, connected(entry))} />);
    const address = within(screen.getByLabelText(/^Address and source, /)).getByText("https://my-mac.local:8091");
    expect(address.props.selectable).toBe(true);
    expect(address.props.numberOfLines).toBeUndefined();
    expect(StyleSheet.flatten(address.props.style).fontFamily).toBe(fonts.regular);
    // Listed by the Host's signed document: published by it.
    const listed = savedHost({ routes: [{ address: "https://my-mac.local:8091", source: "host", trust: null }] });
    await shown.rerender(<HostConnectionScreen {...connectionProps(listed, connected(listed))} />);
    expect(said("Address and source")).toBe("Address and source, https://my-mac.local:8091\nPublished by My Mac");
  });

  it("asks before forgetting (C41), keep first, saying it neither stops the Avatar nor revokes the device, with no command to type", async () => {
    const entry = savedHost();
    const given = connectionProps(entry, connected(entry));
    await render(<HostConnectionScreen {...given} />);
    await fireEvent.press(screen.getByLabelText("Forget this Host…"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("Forget My Mac on this device?")).toBeTruthy();
    expect(dialog.getByText("Remove this device's saved connection and credentials for My Mac, then close its connection.")).toBeTruthy();
    expect(dialog.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Keep Host", "Forget on this device"]);
    expect(dialog.getByText("Keeps its current state")).toBeTruthy();
    expect(dialog.getByText("Stays authorized until revoked there")).toBeTruthy();
    expect(dialog.getByText(/Use Devices → Revoke/)).toBeTruthy();
    expect(dialog.queryByText(/alphaavatar host devices/)).toBeNull();

    await fireEvent.press(dialog.getByText("Keep Host"));
    expect(given.onForget).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText("Forget this Host…"));
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget on this device")));
    expect(given.onForget).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(mockRouter.replace).not.toHaveBeenCalled(); // Where to go next is the route's.
  });

  it("asks before disconnecting (C40): this device's connection only; disconnected, it offers Reconnect", async () => {
    const entry = savedHost();
    const given = connectionProps(entry, connected(entry));
    const shown = await render(<HostConnectionScreen {...given} />);
    await fireEvent.press(screen.getByLabelText("Disconnect…"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("Disconnect from My Mac?")).toBeTruthy();
    expect(dialog.getByText("This closes this device's connection. It does not stop Avatar or revoke the saved device.")).toBeTruthy();
    expect(dialog.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Stay connected", "Disconnect"]);
    await fireEvent.press(dialog.getByText("Stay connected"));
    expect(given.onConnected).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText("Disconnect…"));
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Disconnect")));
    expect(given.onConnected).toHaveBeenLastCalledWith(false);
    expect(screen.queryByTestId("dialog")).toBeNull();

    const disconnected = { ...entry, disconnected: true };
    await shown.rerender(<HostConnectionScreen {...given} entry={disconnected} connection={{ ...connected(disconnected), supervision: "disconnected" }} />);
    expect(screen.getByText("My Mac · Disconnected on this device")).toBeTruthy();
    expect(screen.getByLabelText("My Mac, Device identity and access saved\nDisconnected on this device. What is saved is kept.")).toBeTruthy();
    expect(screen.queryByLabelText("Check now")).toBeNull();
    expect(screen.queryByLabelText("Check again")).toBeNull();
    expect(screen.queryByLabelText("Disconnect…")).toBeNull();
    await act(() => fireEvent.press(screen.getByLabelText("Reconnect")));
    expect(given.onConnected).toHaveBeenLastCalledWith(true); // No dialog: reconnecting asks nothing
  });

  it("a disconnect that changed nothing says so once, in the dialog", async () => {
    const entry = savedHost();
    const given = connectionProps(entry, connected(entry), { onConnected: jest.fn(async () => Promise.reject(failed("unchanged"))) });
    await render(<HostConnectionScreen {...given} />);
    await fireEvent.press(screen.getByLabelText("Disconnect…"));
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Disconnect")));
    expect(screen.getAllByText("Couldn't disconnect: nothing was changed.")).toHaveLength(1);
    expect(within(screen.getByTestId("dialog")).getByText("Couldn't disconnect: nothing was changed.")).toBeTruthy();
    expect(screen.queryByText("Synthetic failure")).toBeNull();
  });

  it("a disconnect whose result is not known (LC09): Continue checking reads storage again, never disconnects again", async () => {
    const entry = savedHost();
    const onReread = jest.fn(async (): Promise<HostEntry | null> => Promise.reject(failed("unchanged")));
    const given = connectionProps(entry, connected(entry), { onConnected: jest.fn(async () => Promise.reject(failed("unknown"))), onReread });
    const shown = await render(<HostConnectionScreen {...given} />);
    await fireEvent.press(screen.getByLabelText("Disconnect…"));
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Disconnect")));
    expect(screen.queryByTestId("dialog")).toBeNull();
    // The registry says it unsettled for this Host (as HostRegistry.setConnected does).
    const unsettled = { ...entry, unsettled: "disconnect" as const };
    await shown.rerender(<HostConnectionScreen {...given} entry={unsettled} />);
    expect(screen.getByText("Checking your change")).toBeTruthy();
    expect(screen.getByText("Result not yet confirmed")).toBeTruthy();
    expect(screen.queryByLabelText("Disconnect…")).toBeNull(); // Never asked again from here
    expect(screen.queryByLabelText("Reconnect")).toBeNull();

    // Storage still unreadable: still checking, said once.
    await act(() => fireEvent.press(screen.getByLabelText("Continue checking")));
    expect(onReread).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("The saved Hosts still couldn't be read. Nothing was changed by checking.")).toHaveLength(1);
    expect(screen.getByLabelText("Continue checking")).toBeTruthy();

    // Read: it was disconnected. The page shows what storage holds.
    const disconnected = { ...entry, disconnected: true };
    onReread.mockImplementation(async () => disconnected);
    await act(() => fireEvent.press(screen.getByLabelText("Continue checking")));
    await shown.rerender(<HostConnectionScreen {...given} entry={disconnected} connection={{ ...connected(disconnected), supervision: "disconnected" }} />);
    expect(screen.queryByText("Checking your change")).toBeNull();
    expect(screen.getByLabelText("Reconnect")).toBeTruthy();
    expect(given.onConnected).toHaveBeenCalledTimes(1);
    expect(onReread).toHaveBeenCalledTimes(2);
  });

  it("review of 3acfe649, item 3: a disconnect not known, the page left and opened again, is still checked, never offered again", async () => {
    const entry = { ...savedHost(), unsettled: "disconnect" as const };
    const onReread = jest.fn(async (): Promise<HostEntry | null> => Promise.reject(failed("unchanged")));
    const given = connectionProps(entry, connected(entry), { onReread });
    // A new page for the same Host: nothing of the earlier page's own state.
    await render(<HostConnectionScreen {...given} />);
    expect(screen.getByText("Checking your change")).toBeTruthy();
    expect(screen.queryByLabelText("Disconnect…")).toBeNull();
    expect(screen.queryByLabelText("Reconnect")).toBeNull();
    await act(() => fireEvent.press(screen.getByLabelText("Continue checking")));
    expect(onReread).toHaveBeenCalledTimes(1);
    expect(given.onConnected).not.toHaveBeenCalled(); // Checking writes nothing
    expect(screen.getByText("Checking your change")).toBeTruthy();
  });

  it("review of 3acfe649, item 3: a forget whose record is not known, the page opened again, offers reading the saved Hosts again, never another forget", async () => {
    const entry = { ...savedHost(), unsettled: "forget" as const };
    const onForgotten = jest.fn();
    const onReread = jest.fn(async (): Promise<HostEntry | null> => Promise.reject(failed("unchanged")));
    const given = connectionProps(entry, connected(entry), { onReread, onForgotten });
    await render(<HostConnectionScreen {...given} />);
    expect(screen.getByText("Check the saved record")).toBeTruthy();
    expect(screen.queryByLabelText("Forget this Host…")).toBeNull();
    await act(() => fireEvent.press(screen.getByLabelText("Reload saved Hosts")));
    expect(screen.getByText("The saved Hosts still couldn't be read. Nothing was removed by checking.")).toBeTruthy();
    expect(given.onForget).not.toHaveBeenCalled();
    onReread.mockImplementation(async () => null); // Gone: it was forgotten
    await act(() => fireEvent.press(screen.getByLabelText("Reload saved Hosts")));
    expect(onForgotten).toHaveBeenCalledTimes(1);
    expect(given.onForget).not.toHaveBeenCalled();
  });

  it("a change not known that storage shows was not made: said once, and the page as it is", async () => {
    const entry = savedHost();
    const given = connectionProps(entry, connected(entry), { onConnected: jest.fn(async () => Promise.reject(failed("unknown"))), onReread: jest.fn(async () => entry) });
    const shown = await render(<HostConnectionScreen {...given} />);
    await fireEvent.press(screen.getByLabelText("Disconnect…"));
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Disconnect")));
    await shown.rerender(<HostConnectionScreen {...given} entry={{ ...entry, unsettled: "disconnect" }} />);
    await act(() => fireEvent.press(screen.getByLabelText("Continue checking")));
    await shown.rerender(<HostConnectionScreen {...given} entry={entry} />); // Read again: settled, connected
    expect(screen.getAllByText("Not disconnected: the saved record still says connected.")).toHaveLength(1);
    expect(screen.getByLabelText("Disconnect…")).toBeTruthy();
    expect(given.onConnected).toHaveBeenCalledTimes(1);
  });

  it("shows where this browser keeps the credential, and offers changing it only where it can be", async () => {
    const entry = savedHost({ credential: { ...savedHost().credential, persistence: "session" } });
    const onSaveMode = jest.fn();
    const shown = await render(<HostConnectionScreen {...connectionProps(entry, connected(entry))} onSaveMode={onSaveMode} />);
    expect(screen.getByText("This tab")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^Save mode, This tab/));
    expect(onSaveMode).toHaveBeenCalledTimes(1);

    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, connected(entry))} />);
    expect(screen.queryByLabelText(/^Save mode/)).toBeNull();
  });

  it("adds a route of the same Host, and removes only one entered here (kept below, no design yet)", async () => {
    const entry = savedHost({
      routes: [
        { address: "https://my-mac.local:8091", source: "manual", trust: null },
        { address: "https://listed.example:8443", source: "host", trust: null },
      ],
    });
    const given = connectionProps(entry, connected(entry));
    await render(<HostConnectionScreen {...given} />);
    expect(buttons()).toContain("Remove https://my-mac.local:8091");
    expect(buttons()).not.toContain("Remove https://listed.example:8443");

    await fireEvent.changeText(screen.getByLabelText("Add a route"), " https://backup.local:8091 ");
    await act(() => fireEvent.press(screen.getByLabelText("Add route")));
    expect(given.onAddRoute).toHaveBeenCalledWith("https://backup.local:8091");
  });

  it("says a route was not changed in its own words, never the service's", async () => {
    const entry = savedHost();
    const given = connectionProps(entry, connected(entry), { onAddRoute: jest.fn(async () => Promise.reject(new HostRegistryError("exists", "A saved Host already has this address"))) });
    await render(<HostConnectionScreen {...given} />);
    await fireEvent.changeText(screen.getByLabelText("Add a route"), "https://lab.local:8091");
    await act(() => fireEvent.press(screen.getByLabelText("Add route")));
    expect(screen.getByText("Another saved Host already has this address: the route was not changed.")).toBeTruthy();
    expect(screen.queryByText("A saved Host already has this address")).toBeNull();
  });

  it("in Chinese: Connection details and forgetting the Host show no English the Chinese says otherwise", async () => {
    const entry = savedHost();
    await render(
      <TextProvider language="zh-Hans" system="en">
        <HostConnectionScreen {...connectionProps(entry, connected(entry))} />
      </TextProvider>,
    );
    expect(englishShown()).toEqual([]);
    await fireEvent.press(screen.getByLabelText(zhHans.connection.forget));
    expect(englishShown()).toEqual([]);
  });
});

describe("connecting through a Host's relay, on its Connection details (KD-63)", () => {
  const RELAY = `https://relay.example.org/v1/hosts/${"a".repeat(32)}`;
  const offering = (relayAllowed = false, relayChangedAt: string | null = null) =>
    savedHost({ relayAllowed, relayChangedAt, routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, { address: RELAY, source: "host", trust: null }] });

  it("review of 064a3582: a Host its direct routes did not reach, offering a relay this device has not allowed, says so and opens this device's relay use; no relay buttons here", async () => {
    const entry = offering();
    const onRelayUse = jest.fn();
    await render(<HostConnectionScreen {...connectionProps(entry, lost(connected(entry)), { onRelayUse })} />);
    expect(screen.getByText("This Host offers a relay")).toBeTruthy();
    expect(screen.getByText("This device has not allowed it")).toBeTruthy();
    expect(screen.getByLabelText(/^Relay use on this device, Ask before first use/)).toBeTruthy();
    expect(buttons()).not.toContain("Stop using the relay");
    expect(buttons()).not.toContain("Allow the relay…");

    await fireEvent.press(screen.getByLabelText("Review relay use…"));
    expect(onRelayUse).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByLabelText(/^Relay use on this device/));
    expect(onRelayUse).toHaveBeenCalledTimes(2);
  });

  it("says nothing of it for a Host reached, or one offering none; one allowed says so in its row", async () => {
    const reached = offering();
    const shown = await render(<HostConnectionScreen {...connectionProps(reached, connected(reached))} />);
    expect(screen.queryByText("This Host offers a relay")).toBeNull(); // Reached: nothing beside it

    const none = savedHost();
    await shown.rerender(<HostConnectionScreen {...connectionProps(none, lost(connected(none)))} />);
    expect(screen.queryByText("Relay use on this device")).toBeNull();

    const allowed = offering(true, new Date(NOW - 60_000).toISOString());
    await shown.rerender(<HostConnectionScreen {...connectionProps(allowed, connected(allowed))} />);
    expect(screen.getByLabelText(/^Relay use on this device, Allowed for My Mac · Direct first/)).toBeTruthy();
  });
});

describe("C06 technical details (review of 064a3582; Figma TC, TK, TF)", () => {
  it("a row opens the key and the fingerprint in full (TC), each in its own panel with its observation and its copy button inside; copied, a page of its own back to them (TK); the Host behind them last", async () => {
    const entry = savedHost();
    const copy = jest.fn(async (_: string) => "copied" as const);
    await render(<HostConnectionScreen {...connectionProps(entry, connected(entry), { copy })} />);
    // The evidence rows stay on the page; the details are a row that opens them.
    expect(screen.getByLabelText(/^Technical details, View and copy each value separately/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText(/^Technical details/));

    expect(screen.getByText("My Mac · The key protects this connection. The fingerprint identifies the Host.")).toBeTruthy();
    const stamp = `Today at ${clockTime(NOW - 5_000)}:${String(new Date(NOW - 5_000).getSeconds()).padStart(2, "0")}`;
    const key = screen.getByLabelText(`TLS public key, k\nCurrent · TLS handshake · This device · ${stamp}`);
    expect(rowGroupOf(key).rows).toEqual([key.props.accessibilityLabel, "Copy public key"]); // Its copy inside its panel
    const fingerprint = screen.getByLabelText(`Host identity fingerprint, ${FINGERPRINT}\nCurrent · Signed identity · My Mac · ${stamp}`);
    expect(rowGroupOf(fingerprint).rows).toEqual([fingerprint.props.accessibilityLabel, "Copy fingerprint"]);
    expect(rowGroupOf(fingerprint).hairlines).toBe(0);
    expect(screen.getByLabelText(/^Host, /)).toBeTruthy(); // Its version and restarts, for diagnosis

    await act(() => fireEvent.press(screen.getByLabelText("Copy public key")));
    expect(copy).toHaveBeenLastCalledWith("k");
    expect(screen.getAllByText("Public key copied").length).toBeGreaterThan(0);
    expect(screen.getByText("The full TLS public key for My Mac was copied.")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Back to technical details"));
    await act(() => fireEvent.press(screen.getByLabelText("Copy fingerprint")));
    expect(copy).toHaveBeenLastCalledWith(FINGERPRINT);
    expect(screen.getByText("The full Host identity fingerprint for My Mac was copied.")).toBeTruthy();
  });

  it("not read in this connection: the fingerprint saved for the Host, said to be the saved one, with when it was confirmed", async () => {
    const entry = savedHost();
    await render(<HostConnectionScreen {...connectionProps(entry, connected(entry, { identity: { freshness: "unknown" } }))} />);
    await fireEvent.press(screen.getByLabelText(/^Technical details/));
    const saved = screen.getByLabelText(new RegExp(`^Host identity fingerprint, ${FINGERPRINT}\\sSaved on this device · Confirmed today at `));
    expect(within(saved).getByText(FINGERPRINT).props.selectable).toBe(true);
    expect(buttons()).toContain("Copy fingerprint");
  });

  it("where copying is not possible, or failed, it says so; values not read are not offered to copy", async () => {
    const entry = savedHost();
    const failing = jest.fn(async (_: string) => "failed" as const);
    const shown = await render(<HostConnectionScreen {...connectionProps(entry, connected(entry), { copy: failing })} />);
    await fireEvent.press(screen.getByLabelText(/^Technical details/));
    await act(() => fireEvent.press(screen.getByLabelText("Copy public key")));
    expect(screen.getByText("It couldn't be copied here: select the value to copy it.")).toBeTruthy();

    await shown.rerender(<HostConnectionScreen {...connectionProps(entry, connected(entry), { copy: null })} />);
    expect(buttons()).not.toContain("Copy public key");
    expect(screen.getByText("Copying isn't available here: select a value to copy it.")).toBeTruthy();
  });
});

describe("what a forget left (C41 results, 5519:30764)", () => {
  async function forgetWith(error: unknown, entry = savedHost(), more: Partial<ConnectionPageProps> = {}) {
    const given = connectionProps(entry, connected(entry), { onForget: jest.fn(async () => Promise.reject(error)), ...more });
    await render(<HostConnectionScreen {...given} />);
    await fireEvent.press(screen.getByLabelText("Forget this Host…"));
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Forget on this device")));
    return given;
  }
  const actions = () => within(screen.getByTestId("dialog")).getAllByRole("button").map((button) => button.props.accessibilityLabel as string);
  const NONE = { state: "none" as const, stage: null, persistence: null, requestId: null, deviceId: null, scopes: [] };

  it.each([
    ["the credential not removed", failed("unchanged", "credential"), savedHost(), "My Mac is still saved", "Try local removal again"],
    ["the credential's removal not known", failed("unknown", "credential"), savedHost(), "Check this device", "Try local removal again"],
    ["the record not removed, the credential gone", failed("partial", "record"), savedHost(), "Finish removing My Mac", "Retry local cleanup"],
    ["no credential, the record not removed", failed("unchanged", "record"), savedHost({ credential: NONE }), "Remove the remaining record", "Retry local cleanup"],
    ["a failure that says nothing of what it left", new Error("Something else"), savedHost(), "Couldn't forget My Mac", "Try again"],
  ] as const)("%s: its own panel, retried by forgetting again, shown once", async (_case, error, entry, title, retry) => {
    const given = await forgetWith(error, entry);
    expect(within(screen.getByTestId("dialog")).getByText(title)).toBeTruthy();
    expect(actions()).toEqual(["Back to confirmation", retry]);
    expect(screen.queryByText("Synthetic failure")).toBeNull();
    expect(screen.queryByText("Something else")).toBeNull();
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText(retry)));
    expect(given.onForget).toHaveBeenCalledTimes(2);
    expect(given.onReread).not.toHaveBeenCalled();
    expect(screen.getAllByText(title)).toHaveLength(1);
  });

  it("the record not known to be removed: Reload saved Hosts reads them again; gone, it is forgotten", async () => {
    const given = await forgetWith(failed("unknown", "record"), savedHost(), { onReread: jest.fn(async () => null) });
    expect(within(screen.getByTestId("dialog")).getByText("Check the saved record")).toBeTruthy();
    expect(actions()).toEqual(["Back to confirmation", "Reload saved Hosts"]);
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Reload saved Hosts")));
    expect(given.onReread).toHaveBeenCalledTimes(1);
    expect(given.onForget).toHaveBeenCalledTimes(1); // Read, not forgotten again
    expect(given.onForgotten).toHaveBeenCalledTimes(1);
  });

  it("reloaded, the record still saved: Retry local cleanup; still unreadable: said once, still to reload", async () => {
    const entry = savedHost();
    const onReread = jest.fn(async (): Promise<HostEntry | null> => Promise.reject(failed("unchanged")));
    const given = await forgetWith(failed("unknown", "record"), entry, { onReread });
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Reload saved Hosts")));
    expect(screen.getAllByText("The saved Hosts still couldn't be read. Nothing was removed by checking.")).toHaveLength(1);
    expect(actions()).toEqual(["Back to confirmation", "Reload saved Hosts"]);

    onReread.mockImplementation(async () => entry);
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Reload saved Hosts")));
    expect(within(screen.getByTestId("dialog")).getByText("Finish removing My Mac")).toBeTruthy();
    expect(given.onForgotten).not.toHaveBeenCalled();
  });

  it("no credential, the record not known to be removed: the remaining record, reloaded", async () => {
    const given = await forgetWith(failed("unknown", "record"), savedHost({ credential: NONE }), { onReread: jest.fn(async () => null) });
    expect(within(screen.getByTestId("dialog")).getByText("Remove the remaining record")).toBeTruthy();
    expect(within(screen.getByTestId("dialog")).getByText("We could not verify whether it was removed. Reload the saved Hosts to check.")).toBeTruthy();
    expect(within(screen.getByTestId("dialog")).queryByText(/The credential was removed/)).toBeNull();
    await act(() => fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Reload saved Hosts")));
    expect(given.onForgotten).toHaveBeenCalledTimes(1);
  });

  it("Back to confirmation asks again", async () => {
    await forgetWith(failed("partial", "record"));
    await fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Back to confirmation"));
    expect(within(screen.getByTestId("dialog")).getByText("Forget My Mac on this device?")).toBeTruthy();
    await fireEvent.press(within(screen.getByTestId("dialog")).getByLabelText("Keep Host"));
    expect(screen.queryByTestId("dialog")).toBeNull();
  });
});

describe("this computer's Host's Connection details (the desktop application)", () => {
  const NONE = { state: "none" as const, stage: null, persistence: null, requestId: null, deviceId: null, scopes: [], generation: null, expiresAt: null };
  const local = (credential: Partial<HostEntry["credential"]> = NONE) => savedHost({ id: "here", name: "Test Mac", address: null, routes: [], local: true, credential });
  const owned = (entry: HostEntry) =>
    connected(entry, {
      transport: current({ state: "this_computer", key: null, listed: null }, NOW),
      authorization: current({ state: "owner", scopes: [], because: null, cleanup: null, storage: null }, NOW),
    });

  it("says how it is reached and that it is its owner's: no route to add, nothing paired, no browser said", async () => {
    const entry = local();
    await render(<HostConnectionScreen {...connectionProps(entry, owned(entry), { client: DESKTOP })} />);
    expect(screen.getByText("Test Mac · Connected on this computer")).toBeTruthy();
    expect(said("Connection in use")).toMatch(/^Connection in use, This computer\n/);
    expect(screen.getByText("Through AlphaAvatar's link to this Host")).toBeTruthy();
    expect(screen.queryByLabelText(/^TLS public key, /)).toBeNull(); // No key on this computer's link
    expect(screen.getByLabelText(/^Test Mac, Your Host on this computer\sAlphaAvatar reaches this Host directly on this computer, as its owner/)).toBeTruthy(); // What this device keeps for it
    for (const absent of [/^Not paired/, /No saved route/, /Browser guarantee/]) expect(screen.queryByText(absent)).toBeNull();
    expect(screen.queryByLabelText("Add a route")).toBeNull();
    expect(screen.queryByLabelText("Add route")).toBeNull();
  });

  it("disconnecting it (LC01): this App only; the management service keeps running", async () => {
    const entry = local();
    await render(<HostConnectionScreen {...connectionProps(entry, owned(entry), { client: DESKTOP })} />);
    await fireEvent.press(screen.getByLabelText("Disconnect…"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("Disconnect this App?")).toBeTruthy();
    expect(dialog.getByText("The management service keeps running")).toBeTruthy();
    expect(dialog.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Keep connected", "Disconnect"]);
  });

  it("removing its record (LC03): found again without pairing; no device on the Host to revoke", async () => {
    const entry = local();
    await render(<HostConnectionScreen {...connectionProps(entry, owned(entry), { client: DESKTOP })} />);
    await fireEvent.press(screen.getByLabelText("Remove local record…"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("Remove the local record?")).toBeTruthy();
    expect(dialog.getByText("Host data and owner access stay")).toBeTruthy();
    expect(dialog.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Keep record", "Remove local record"]);
    expect(dialog.queryByText("Stays authorized until revoked there")).toBeNull();
    expect(dialog.queryByText(/alphaavatar host devices/)).toBeNull();
  });

  it("one that came from an earlier pairing: its credential kept but unused, and the device the Host still lists", async () => {
    const entry = local({ state: "held", stage: "confirmed", persistence: "remembered", requestId: "r", deviceId: "d7", scopes: ["manage"], generation: "g" });
    await render(<HostConnectionScreen {...connectionProps(entry, owned(entry), { client: DESKTOP })} />);
    expect(screen.getByText(/An earlier pairing's credential is kept on this device, unused here\. The Host still lists that device \(d7\)/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Remove local record…"));
    const dialog = within(screen.getByTestId("dialog"));
    expect(dialog.getByText("An earlier pairing of this device")).toBeTruthy();
    expect(dialog.getByText("Stays authorized until revoked there")).toBeTruthy();
  });

  it("not read yet, or its service stopped or failed to start: owner access unknown, never \"Not paired\"", async () => {
    const unread = local();
    const stopped = { ...connected(unread), authorization: connectionState({ ...EMPTY_VIEW, supervision: "idle" }).authorization };
    await render(<HostConnectionScreen {...connectionProps(unread, stopped, { client: DESKTOP })} />);
    expect(screen.getByLabelText(/^Access, Owner access not confirmed yet/)).toBeTruthy();
    for (const absent of [/^Not paired/, /This device holds no access to this Host\./]) expect(screen.queryByText(absent)).toBeNull();
    await render(overview(unread, stopped, { client: DESKTOP }));
    for (const absent of [/^Not paired/, /This device holds no access to this Host\./]) expect(screen.queryByText(absent)).toBeNull();
    expect(screen.queryByLabelText("Pair this Host")).toBeNull();
    // A remote Host with no credential is still not paired.
    const remote = savedHost({ credential: { state: "none", stage: null, requestId: null, deviceId: null, scopes: [], generation: null, persistence: null } });
    await render(<HostConnectionScreen {...connectionProps(remote, { ...connected(remote), authorization: stopped.authorization }, { client: DESKTOP })} />);
    expect(screen.getAllByText("Not paired").length).toBeGreaterThan(0);
  });

  it("a remote Host in the desktop application: its transport said as the device's, not a browser's", async () => {
    const entry = savedHost();
    await render(<HostConnectionScreen {...connectionProps(entry, connected(entry), { client: DESKTOP })} />);
    expect(screen.queryByText(/Browser guarantee/)).toBeNull();
    await render(<HostConnectionScreen {...connectionProps(entry, connected(entry), { client: BROWSER })} />);
    expect(screen.getByText(/Browser guarantee/)).toBeTruthy();
  });
});

describe("a Host's saved access", () => {
  it("is unknown, not \"Not paired\", when secure storage cannot say whether the credential is there", async () => {
    const entry = savedHost({ credential: { state: "unknown", persistence: null, scopes: [] } });
    await render(<HostConnectionScreen {...connectionProps(entry, connected(entry))} />);
    expect(screen.getByLabelText("My Mac, Access unknown: secure storage could not be read\nDisconnecting keeps what is saved.")).toBeTruthy();
    expect(screen.queryByText(/^Not paired/)).toBeNull();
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
    expect(screen.getByText("My Mac · Remote")).toBeTruthy();
    expect(screen.getByText("Lab Mac · Remote")).toBeTruthy();
    expect(screen.getByText("This Mac · This computer")).toBeTruthy(); // No address shown
    expect(screen.queryByText(/lab\.local/)).toBeNull();
    expect(screen.getByText(/^Your Host on this computer/)).toBeTruthy(); // Not "Not paired"
    await fireEvent.press(screen.getByLabelText(/^My Mac · Remote, /));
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
    expect(screen.getAllByText("Lab Mac").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Checking routes").length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Running(\n| ·|$)/)).toBeNull();
    expect(screen.queryByText("Usual connection in use")).toBeNull();

    // A late state of the Host managed before: still not this one's.
    await act(() => supervisor.set(connected(a, { avatar: current(avatarView({ state: "starting" }), NOW) })));
    expect(screen.queryByText(/^Starting/)).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();

    // Supervision of this Host: its own facts.
    await act(() => supervisor.set(connected(b)));
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByLabelText(/^Avatar, Stopped/)).toBeTruthy();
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
      // As HostRegistry fails it: its storage code, its message English data the page never shows.
      if (fail) throw Object.assign(new Error("Choosing the Host failed: storage could not be written"), { kind: "storage", storage: "write_failed" });
      registry.set({ ...registry.snapshot(), selectedId: id });
    });
    const refresh = jest.fn();
    const drafts = new SetupDrafts({ secrets: new MemorySecrets() });
    // Setup reads whether the Host must restart over the Host's own connection: never answered here.
    const connections = mockQuiet.connections;
    mockServices.current = { client: MOBILE, registry: { ...registry, select }, supervisor: { ...store<ConnectionView>(connected(a)), refresh }, pairing: {}, drafts, connections };
    mockParams.id = "host-b";

    await render(<Page />);
    expect(await screen.findByText("Couldn't manage Lab Mac from Settings")).toBeTruthy();
    expect(screen.getByText("It could not be chosen: secure storage could not be written.")).toBeTruthy();
    expect(screen.queryByText(/Choosing the Host failed/)).toBeNull();
    // Nothing is being checked for it, and checking again would check another Host.
    expect(screen.queryByText("Checking routes")).toBeNull();
    if (_page === "connection") for (const check of ["Check now", "Check again"]) expect(screen.queryByLabelText(check)).toBeNull();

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
    await fireEvent.press(screen.getByLabelText("Forget this Host…"));
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget on this device"));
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
    await fireEvent.press(screen.getByLabelText("Forget this Host…"));
    expect(within(screen.getByTestId("dialog")).getByText("Forget Lab Mac on this device?")).toBeTruthy();
    expect(within(screen.getByTestId("dialog")).queryByText(/still saved|could not be removed/)).toBeNull();
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget on this device"));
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
    await render(page({ step: "failed", move: "m-1", to: "remembered", reason: "not_saved" }, given));
    expect(screen.getByText("Could not move saved access")).toBeTruthy();
    expect(screen.getByText("The new copy could not be written and read back on this device.")).toBeTruthy();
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
    expect(screen.getByText("m-3 · This tab → Remember · This website")).toBeTruthy();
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

  it("O46: the short mode in the title; the note plain text, never a card with an empty title; no eyebrow", async () => {
    await render(page({ step: "moved", move: "m-6", to: "remembered", cleanup: "done" }));
    expect(screen.getAllByText("Saved in Remember").length).toBeGreaterThan(0);
    expect(screen.queryByText("Saved in Remember · This website")).toBeNull();
    const note = screen.getByText(/^Disconnect keeps saved data\./);
    expect(screen.queryAllByText("")).toHaveLength(0);
    expect(note).toBeTruthy();
    expect(screen.queryByText(/MY MAC · SAVE MODE/)).toBeNull();
  });

  it("O44 when this device's record still names the earlier copy: said as this device's, in Chinese too", async () => {
    const shown = await render(page({ step: "failed", move: "m-7", to: "remembered", reason: "kept" }));
    expect(screen.getByText("This device's saved record still names the earlier copy.")).toBeTruthy();
    expect(screen.queryByText(/The Host's record/)).toBeNull();
    await shown.rerender(<TextProvider language="zh-Hans" system="en">{page({ step: "failed", move: "m-7", to: "remembered", reason: "kept" })}</TextProvider>);
    expect(screen.getByText("此设备保存的记录仍指向原来的副本。")).toBeTruthy();
    expect(screen.getByLabelText("重试本机迁移")).toBeTruthy();
  });

  it("where secrets are kept one way only (iOS, the desktop application): nothing to change", async () => {
    await render(page({ step: "idle" }, actions(), false));
    expect(screen.getByText("This platform keeps credentials one way only: there is no save mode to change.")).toBeTruthy();
    expect(screen.queryByLabelText("Move saved access")).toBeNull();
  });
});

describe("This device's relay use, back to the page it was opened from (review of 4e4f2ac9, M5)", () => {
  const RELAY = `https://relay.example.org/v1/hosts/${"a".repeat(32)}`;
  const entry = savedHost({ id: "host-a", routes: [{ address: "https://my-mac.local:8091", source: "manual", trust: null }, { address: RELAY, source: "host", trust: null }] });
  let locks = 0;
  /** The page above in the path (its crumb, said to go up), not the sidebar's item of that name. */
  const up = async (label: string) => {
    const crumb = screen.getAllByLabelText(label).find((element) => typeof element.props.accessibilityHint === "string" && element.props.accessibilityHint.length > 0);
    expect(crumb).toBeTruthy();
    await act(() => fireEvent.press(crumb!));
  };

  /** The routes' services: the Host saved and checked, its remote status never answering. */
  function services() {
    locks += 1;
    const records = new MemoryRecords();
    const lock = runtimeLock(`relay-route-${locks}`);
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [entry], selectedId: "host-a" });
    const silent = { ...store<ConnectionView>(connected(entry)), refresh: jest.fn(), operate: jest.fn(async () => Promise.reject(new HostError("unreachable", "No answer"))), reachOver: jest.fn() };
    mockServices.current = {
      client: MOBILE,
      registry: { ...registry, select: jest.fn(async () => undefined), allowRelay: jest.fn(async () => entry) },
      supervisor: { ...store<ConnectionView>(connected(entry)), refresh: jest.fn() },
      connections: { of: () => silent },
      changes: new HeldChanges({ records, lock }),
      evidence: new ReachEvidence({ records, lock }),
      localHost: {},
      pairing: {},
    };
  }

  it("Connection details opens it saying so", async () => {
    services();
    mockParams.id = "host-a";
    delete mockParams.from;
    await render(<HostConnection />);
    await act(() => fireEvent.press(screen.getByLabelText(/^Relay use on this device/)));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/relay?from=connection");
  });

  it("Remote access opens it saying so, from its other ways to connect", async () => {
    services();
    mockParams.id = "host-a";
    delete mockParams.from;
    // The Host never answers here: the page's ways on wait for a reading, so the route is opened on
    // its other ways in (as the relay-use page's Back does).
    mockParams.view = "other";
    try {
      await render(<HostRemote />);
      await act(() => settle());
      expect(screen.getByRole("header", { name: "Other ways to connect" })).toBeTruthy();
      await act(() => fireEvent.press(screen.getByLabelText(/^Relay use on this device/)));
      expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a/relay?from=remote");
    } finally {
      delete mockParams.view;
    }
  });

  it.each([
    ["from Connection details", "connection", "Connection details", "/settings/host/host-a/connection"],
    ["from Remote access", "remote", "Access", "/settings/host/host-a/remote?view=other"],
    ["opened directly (a link, the address typed)", undefined, "Access", "/settings/host/host-a/remote?view=other"],
  ])("opened %s, Back returns to its page", async (_, from, crumb, path) => {
    services();
    mockParams.id = "host-a";
    if (from === undefined) delete mockParams.from;
    else mockParams.from = from;
    await render(<HostRelayUse />);
    await act(() => settle());
    await up(crumb);
    expect(mockRouter.replace).toHaveBeenLastCalledWith(path);
  });
});

describe("Access in Settings reads the Host's remote connections once its Host is known (stage 5 internal review, finding 1)", () => {
  it("its Remote connections rows say the setting as read, not 'Not read yet': read once Access has read the Host", async () => {
    const entry = savedHost({ id: "host-a", credential: { scopes: ["manage", "pair"] } });
    const records = new MemoryRecords();
    const lock = runtimeLock("access-route-1");
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [entry], selectedId: "host-a" });
    const client = {
      pairing: jest.fn(async () => ({ host_id: "hostid-a", code: { created_at: "2026-12-08T00:00:00Z", expires_at: "2099-01-01T00:10:00Z", generation: "0123456789abcdef", state: "active" }, first_authorization: "closed", local_window: null, requests: [] })),
      devices: jest.fn(async () => []),
      remoteSetting: jest.fn(async () => ({ host_id: "hostid-a", setting: { nearby: false, outside: true, relay: false, revision: 3, request_id: null, changed_at: null }, request: null })),
      remoteStatus: jest.fn(async () => ({ host_id: "hostid-a", state: "candidate", revision: 3, reason: null, routes: [], entries: [], facts: [], mappings: [], checked_at: null, problem: null, nearby: { state: "off", reason: null, name: null, at: null }, relay: { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null } })),
    };
    const supervisor = { ...store<ConnectionView>(connected(entry)), refresh: jest.fn(), operate: jest.fn(async (work: (c: unknown, signal: AbortSignal) => Promise<unknown>) => work(client, new AbortController().signal)), reachOver: jest.fn() };
    mockServices.current = {
      client: MOBILE,
      registry: { ...registry, select: jest.fn(async () => undefined) },
      supervisor: { ...store<ConnectionView>(connected(entry)), refresh: jest.fn() },
      connections: { of: () => supervisor },
      changes: new HeldChanges({ records, lock }),
      evidence: new ReachEvidence({ records, lock }),
      localHost: {},
      pairing: {},
    };
    mockParams.id = "host-a";
    await render(<HostAccessPage />);
    await act(() => settle());
    expect(client.pairing).toHaveBeenCalled();
    expect(client.remoteSetting).toHaveBeenCalled(); // Read once its Host was known
    expect(screen.getByLabelText(/^Remote access, On · Read at /)).toBeTruthy();
    expect(screen.getByLabelText(/^Relay service on My Mac, Off · Read at /)).toBeTruthy();
    expect(screen.queryByText("Not read yet")).toBeNull();
  });
});

describe("this computer's Host's Devices & access, asked of the application (review of fcbc9198)", () => {
  /** Services with this computer's Host saved, its application answering each ask as `answers` say. */
  function local(answers: readonly ("opened" | "failed" | "unavailable")[]) {
    const entry = savedHost({ id: "here", name: "Test Mac", address: null, routes: [], local: true, credential: { state: "none", stage: null } });
    const registry = store<RegistrySnapshot>({ state: "ready", failure: null, hosts: [entry], selectedId: "here" });
    const queue = [...answers];
    const devicesAndAccess = jest.fn(async () => queue.shift() ?? "opened");
    mockServices.current = {
      client: DESKTOP,
      registry: { ...registry, select: jest.fn(async () => undefined) },
      supervisor: { ...store<ConnectionView>(connected(entry)), refresh: jest.fn() },
      connections: { of: () => ({ ...store<ConnectionView>(connected(entry)), refresh: jest.fn() }) },
      localHost: { devicesAndAccess },
      pairing: {},
    };
    mockParams.id = "here";
    return { devicesAndAccess };
  }

  it("says it is opening, then that it opened in its own window, and moves nowhere by itself; Open again asks again", async () => {
    const { devicesAndAccess } = local(["opened", "opened"]);
    mockRouter.replace.mockClear();
    await render(<HostAccessPage />);
    await act(() => settle());
    expect(screen.getByRole("header", { name: "Open in its own window" })).toBeTruthy();
    expect(devicesAndAccess).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled(); // Never sent on to Overview
    await act(() => fireEvent.press(screen.getByRole("button", { name: "Open again" })));
    expect(devicesAndAccess).toHaveBeenCalledTimes(2);
  });

  it("not opened: said, nothing changed, tried again as asked (the mark says it failed), or back to Overview", async () => {
    const { devicesAndAccess } = local(["failed", "opened"]);
    mockRouter.replace.mockClear();
    await render(<HostAccessPage />);
    await act(() => settle());
    expect(screen.getByRole("header", { name: "Devices & access didn't open" })).toBeTruthy();
    expect(screen.getByTestId("activity:failed", { includeHiddenElements: true })).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    await act(() => fireEvent.press(screen.getByRole("button", { name: "Try again" })));
    await act(() => settle());
    expect(devicesAndAccess).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("header", { name: "Open in its own window" })).toBeTruthy();
  });

  it("no application here to ask (a browser): said plainly, nothing to change from here; opened from nowhere of its Host's, Back goes to the Host's Overview", async () => {
    local(["unavailable"]);
    mockRouter.replace.mockClear();
    await render(<HostAccessPage />);
    await act(() => settle());
    expect(screen.getByRole("header", { name: "Managed on the Host's computer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(() => fireEvent.press(screen.getByRole("button", { name: "Back" })));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/here");
  });

  it("review of 2b15ffb9: opened from a page of its Host's (the Host's own entry recording it), Back returns to that very page, its bundle and Setup's stage kept, nothing else asked; from elsewhere, or from itself, the Overview", async () => {
    const SETUP = "/settings/host/here/setup/new?bundle=home&from=credentials";
    // Its entry, on that page: the Host's Access item opens it, the page it is opened from kept.
    const { devicesAndAccess } = local(["failed", "opened"]);
    const entry = savedHost({ id: "here", name: "Test Mac", address: null, routes: [], local: true, credential: { state: "none", stage: null } });
    mockPlace.path = "/settings/host/here/setup/new";
    mockPlace.params = { bundle: "home", from: "credentials" };
    mockWidth.value = 1440;
    const overview = await render(<HostOverviewScreen {...pageProps(entry, connected(entry), { client: DESKTOP })} onContinuePairing={jest.fn()} />);
    await act(() => fireEvent.press(screen.getByRole("button", { name: "Access" })));
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/here/access?from=${encodeURIComponent(SETUP)}`);
    await overview.unmount();

    for (const [from, back] of [
      [SETUP, SETUP],
      ["/settings/host/here/avatar", "/settings/host/here/avatar"],
      ["/settings/host/other/setup", "/settings/host/here"], // Another Host's page
      ["/settings/host/here/access", "/settings/host/here"], // Itself
      ["/settings/host/here/remote?view=other", "/settings/host/here"],
      ["https://example.com/settings/host/here", "/settings/host/here"],
    ] as const) {
      mockParams.from = from;
      mockPlace.path = "/settings/host/here/access";
      mockPlace.params = { from };
      devicesAndAccess.mockClear();
      mockRouter.replace.mockClear();
      mockRouter.push.mockClear();
      try {
        const page = await render(<HostAccessPage />);
        await act(() => settle());
        await act(() => fireEvent.press(screen.getByRole("button", { name: "Back" })));
        expect([from, mockRouter.replace.mock.calls]).toEqual([from, [[back]]]);
        expect(mockRouter.push).not.toHaveBeenCalled();
        expect(devicesAndAccess).toHaveBeenCalledTimes(1); // Asked as shown, never again by going back
        await page.unmount();
      } finally {
        delete mockParams.from;
      }
    }
  });

  it.each([1440, 390])("review of 2b15ffb9: every state keeps its Host's pages, Devices & access the one shown, at %i wide; its item asks again, never while asking", async (width) => {
    mockWidth.value = width;
    let answer: (opened: "opened" | "failed" | "unavailable") => void = () => undefined;
    const { devicesAndAccess } = local([]);
    devicesAndAccess.mockImplementation(() => new Promise((done) => (answer = done)));
    await render(<HostAccessPage />);
    const current = () => (width === 1440 ? screen.getByRole("button", { name: "Access", selected: true }) : screen.getByRole("button", { name: /^Access/ }));
    const pages = () => (width === 1440 ? ["Overview", "Access", "Avatar", "Setup"].map((name) => screen.getByRole("button", { name }).props.accessibilityState?.selected === true) : null);
    expect(screen.getByRole("header", { name: "Devices & access" })).toBeTruthy(); // Opening
    expect(current()).toBeTruthy();
    if (width === 1440) {
      expect(pages()).toEqual([false, true, false, false]);
      await act(() => fireEvent.press(current()));
      expect(devicesAndAccess).toHaveBeenCalledTimes(1); // Still asking: not asked twice
    }
    for (const step of ["opened", "failed", "unavailable"] as const) {
      await act(async () => answer(step));
      await act(() => settle());
      expect(current()).toBeTruthy();
      if (width === 1440) expect(pages()).toEqual([false, true, false, false]);
      expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
      if (width === 1440 && step !== "unavailable") {
        await act(() => fireEvent.press(current()));
        expect(screen.getByRole("header", { name: "Devices & access" })).toBeTruthy(); // Asked again
      }
    }
  });

  it("review of 2b15ffb9: left while asking (Back), the application's later answer moves nothing and is said nowhere", async () => {
    let answer: (opened: "opened" | "failed" | "unavailable") => void = () => undefined;
    const { devicesAndAccess } = local([]);
    devicesAndAccess.mockImplementation(() => new Promise((done) => (answer = done)));
    mockParams.from = "/settings/host/here/setup";
    mockRouter.replace.mockClear();
    try {
      const page = await render(<HostAccessPage />);
      await act(() => fireEvent.press(screen.getByRole("button", { name: "Back" })));
      expect(mockRouter.replace.mock.calls).toEqual([["/settings/host/here/setup"]]);
      await page.unmount();
      await act(async () => answer("failed"));
      await act(() => settle());
      expect(mockRouter.replace.mock.calls).toEqual([["/settings/host/here/setup"]]);
      expect(mockRouter.push).not.toHaveBeenCalled();
    } finally {
      delete mockParams.from;
    }
  });

  it("its remote access, opened from a link: the same ask, said for remote access, never sent to Overview by itself", async () => {
    const { devicesAndAccess } = local(["opened"]);
    mockRouter.replace.mockClear();
    await render(<HostRemote />);
    await act(() => settle());
    expect(devicesAndAccess).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Remote access of this computer's Host is read and changed there, by whoever is verified at this computer.")).toBeTruthy();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["connection", "/settings/host/here/connection"],
    ["remote", "/settings/host/here/remote"],
  ])("its relay use, opened from %s (never through a relay): back where it was opened from", async (from, path) => {
    local([]);
    mockParams.from = from;
    mockRouter.replace.mockClear();
    try {
      await render(<HostRelayUse />);
      await act(() => settle());
      expect(mockRouter.replace).toHaveBeenLastCalledWith(path);
    } finally {
      delete mockParams.from;
    }
  });

  it("in Chinese: each state in Chinese, no English", async () => {
    local(["failed"]);
    await render(
      <TextProvider language="zh-Hans" system="en">
        <HostAccessPage />
      </TextProvider>,
    );
    await act(() => settle());
    expect(screen.getByRole("header", { name: "设备与访问权限没有打开" })).toBeTruthy();
    expect(englishShown(["Test Mac", "AlphaAvatar", "Host"])).toEqual([]);
  });
});
