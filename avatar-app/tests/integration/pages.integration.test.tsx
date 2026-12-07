/**
 * The App's pages, as its routes compose them, over the App's real runtime (one `AppRuntime`: the
 * saved Hosts, supervision and pairing, as one JS runtime has them), against real Hosts
 * (`alphaavatar host start` in temporary homes, no Avatar configuration but what a case writes,
 * no model, no paid service), over real HTTP. Stand-ins: the routes' navigation (expo-router's
 * router and parameters: what a page asks for is recorded), the safe area, the device's network
 * kind and its foreground (`FakeActivity`: a simulated background, not iOS's), and memory for the
 * stores. The test is also each Host's own user, through its local socket: it makes codes,
 * approves requests, starts runs that fail, revokes the device. Credentials are synthetic, made
 * by the App's own pairing.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ReactElement } from "react";

import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";

import Start from "../../src/app/index";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import HostConfiguration from "../../src/app/settings/host/[id]/configuration";
import HostConnection from "../../src/app/settings/host/[id]/connection";
import HostOverview from "../../src/app/settings/host/[id]/index";
import Welcome from "../../src/app/welcome";
import Workbench from "../../src/app/workbench";
import { fetchTransport, type OwnedTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { AppServicesProvider } from "../../src/services/react";
import { AppRuntime } from "../../src/services/runtime";
import { FakeActivity, FakeDeviceNetwork, webTestCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";
import { HOST_BIN, startHost, type RunningHost } from "./support/host";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
const mockParams: { current: Record<string, string> } = { current: {} };

jest.mock("expo-router", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    useRouter: () => mockRouter,
    usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined,
    useLocalSearchParams: () => mockParams.current,
    Redirect: ({ href }: { href: string }) => createElement(Text, { testID: "redirect" }, href),
  };
});
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

jest.setTimeout(120_000);

/** What the App sent, where, and with which credential: to check what reached which Host. */
interface Sent {
  readonly at: number;
  readonly origin: string;
  readonly method: string;
  readonly path: string;
  readonly credential: string | null;
}

const sent: Sent[] = [];
/** Origins whose requests go to a closed port instead: the device losing its way to that Host. */
const cutOff = new Set<string>();
let deadOrigin = "http://127.0.0.1:9";

/** Node's own fetch, which the test environment keeps (support/environment.js). */
const nodeFetch = (globalThis as { nodeFetch?: typeof fetch }).nodeFetch;

function transport(): OwnedTransport {
  const inner = fetchTransport(nodeFetch);
  return {
    seesKeys: false,
    open: () => undefined,
    close: async () => undefined,
    send(request) {
      const url = new URL(request.url);
      const credential = request.headers.Authorization?.replace(/^Bearer /, "") ?? null;
      sent.push({ at: Date.now(), origin: url.origin, method: request.method, path: url.pathname, credential });
      if (!cutOff.has(url.origin)) return inner.send(request);
      return inner.send({ ...request, url: `${deadOrigin}${url.pathname}${url.search}` });
    },
  };
}

const records = new MemoryRecords();
const secrets = new MemorySecrets();
const activity = new FakeActivity();
let ids = 0;

/** A runtime over this device's stores: a new one is the App started again. */
function makeRuntime(): AppRuntime {
  return new AppRuntime({
    records,
    secrets,
    lock: runtimeLock("pages-integration"),
    transport: transport(),
    activity,
    network: new FakeDeviceNetwork(),
    newId: () => `id-${(ids += 1)}`,
    newKey: (bytes) => randomBytes(bytes).toString("base64url"),
    sha256: async (text) => createHash("sha256").update(text).digest("hex"),
    crypto: webTestCrypto,
    client: "mobile", // The App on a device: the tests run as iOS
  });
}

let runtime = makeRuntime();
let shown: Awaited<ReturnType<typeof render>> | null = null;

/** Show `route` in place of the page shown, with `params` as its route's. */
async function open(route: ReactElement, params: Record<string, string> = {}): Promise<void> {
  mockParams.current = params;
  if (shown !== null) await shown.unmount();
  shown = await render(<AppServicesProvider runtime={runtime}>{route}</AppServicesProvider>);
}

/** The same page, its route's parameters changed (the route component stays). */
async function reroute(route: ReactElement, params: Record<string, string>): Promise<void> {
  mockParams.current = params;
  await shown!.rerender(<AppServicesProvider runtime={runtime}>{route}</AppServicesProvider>);
}

const find = (text: string | RegExp, timeout = 30_000) => screen.findByText(text, {}, { timeout });
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Press "Check now" once it can be pressed (not while a check runs). */
async function checkNow(): Promise<void> {
  const button = await screen.findByLabelText("Check now", {}, { timeout: 30_000 });
  await waitFor(() => expect(screen.getByLabelText("Check now").props.accessibilityState.disabled).toBe(false), { timeout: 30_000 });
  await fireEvent.press(button);
}

const invitationParams = (invitation: string) => Object.fromEntries(new URL(invitation).searchParams);

async function code(host: RunningHost): Promise<string> {
  const made = await host.local("POST", "/api/pairing/codes");
  expect(made.status).toBe(201);
  return (made.json as { invitation: string }).invitation;
}

async function requests(host: RunningHost): Promise<{ id: string; state: string }[]> {
  return ((await host.local("GET", "/api/pairing")).json as { requests: { id: string; state: string }[] }).requests;
}

async function approveLast(host: RunningHost): Promise<void> {
  const pending = await requests(host);
  expect((await host.approve(pending.at(-1)!.id)).status).toBe(200);
}

/** Wait for the Host's Avatar to end the run asked for (here, always by failing). */
async function ended(host: RunningHost): Promise<void> {
  for (let waited = 0; waited < 30_000; waited += 200) {
    const avatar = (await host.local("GET", "/api/avatar")).json as { state: string; operation: string | null };
    if (avatar.operation === null && (avatar.state === "failed" || avatar.state === "stopped")) return;
    await delay(200);
  }
  throw new Error("The run did not end");
}

const registry = () => runtime.services.registry;
const entryAt = (host: RunningHost) => registry().snapshot().hosts.find((entry) => entry.routes.some((route) => route.address === host.url))!;

/** Pair with `host` through the pages, from its invitation, its user approving; then name it. */
async function pairThroughPages(host: RunningHost, name: string): Promise<string> {
  await open(<Pair />, invitationParams(await code(host)));
  await fireEvent.press(await screen.findByLabelText("Request access", {}, { timeout: 30_000 }));
  await find("Approve on the computer");
  await approveLast(host);
  await find("The Host is saved");
  const id = entryAt(host).id;
  await fireEvent.press(screen.getByLabelText("Open Host overview"));
  expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${id}`);
  await registry().rename(id, name);
  return id;
}

let first: RunningHost;
let second: RunningHost | null = null;
const extra: { stop(): Promise<void> }[] = [];

beforeAll(async () => {
  // A closed port, where routes cut off below lead.
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
  deadOrigin = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
  await new Promise<void>((done) => closed.close(() => done()));
  first = await startHost();
});

beforeEach(() => {
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
});

afterAll(async () => {
  if (shown !== null) await shown.unmount();
  await runtime.close();
  await Promise.all([first?.stop(), second?.stop(), ...extra.map((made) => made.stop())]);
});

describe("the App's pages against real Hosts", () => {
  it("open on first use with no Host saved here, and Interaction and Workbench invent nothing", async () => {
    await open(<Start />);
    expect((await screen.findByTestId("redirect", {}, { timeout: 10_000 })).props.children).toBe("/welcome");
    await open(<Welcome />);
    expect(screen.getByText("Connect to your computer")).toBeTruthy();
    expect(screen.getByText("alphaavatar host pair")).toBeTruthy();
    await open(<Interaction />);
    expect(screen.getByText("No Host connected")).toBeTruthy();
    await open(<Workbench />);
    expect(screen.getByText(/does not read tasks or runs/)).toBeTruthy();
  });

  it("pair from an invitation; leaving the page keeps the request, and a request whose answers stop is resumed, never sent again", async () => {
    await open(<Pair />, invitationParams(await code(first)));
    await fireEvent.press(await screen.findByLabelText("Request access", {}, { timeout: 30_000 }));
    await find("Approve on the computer");

    // Another page, and the pairing page opened again by hand: the same request, still waited for.
    await open(<Interaction />);
    await open(<Pair />);
    await find("Approve on the computer");
    expect(await requests(first)).toHaveLength(1);

    // The way to the Host lost while waiting: the request kept, and checked for again.
    const origin = new URL(first.url).origin;
    cutOff.add(origin);
    await find("The Host does not answer: still trying");
    await approveLast(first); // Approved meanwhile, unseen.
    cutOff.delete(origin);
    await find("The Host is saved", 60_000);

    // One request, one device: the request resumed, none made in its place.
    expect(await requests(first)).toHaveLength(1);
    const devices = ((await first.local("GET", "/api/devices")).json as { devices: { confirmed_at: string | null }[] }).devices;
    expect(devices).toHaveLength(1);
    expect(devices[0]!.confirmed_at).not.toBeNull();
    const submitted = sent.filter((request) => request.method === "PUT" && request.path.startsWith("/api/pairing/requests/"));
    expect(new Set(submitted.map((request) => request.path)).size).toBe(1); // Under one request ID, ever.

    const id = entryAt(first).id;
    await fireEvent.press(screen.getByLabelText("Open Host overview"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${id}`);
    await registry().rename(id, "Host A");
  });

  it("show the Host's overview, configuration and connection from what it answers: no bundle is not \"unconfigured\"", async () => {
    const a = entryAt(first);
    await open(<HostOverview />, { id: a.id });
    await find("Connected");
    await find("Host A verified");
    expect(screen.getByText(a.identity.fingerprint!)).toBeTruthy();
    for (const fact of ["Compatible", "Management access allowed", "Stopped", "Not running", "No bundles found", "Not applicable"]) await find(fact);
    expect(screen.queryByText(/unconfigured\.$|Not configured/)).toBeNull();

    await open(<HostConfiguration />, { id: a.id });
    await find("Configuration facts");
    await find("No bundles found");
    expect(screen.getByText(/does not establish that the Host is unconfigured/)).toBeTruthy();

    await open(<HostConnection />, { id: a.id });
    await find("Plain HTTP on this device only");
    expect(screen.getByText("Paired")).toBeTruthy();
    expect(screen.getByText("Management access allowed")).toBeTruthy();
  });

  it("keep the Host when the App starts again: its runtime reads it saved, and checks it again", async () => {
    const id = entryAt(first).id;
    await open(<Interaction />);
    await runtime.close();
    runtime = makeRuntime(); // Another JS runtime over this device's stores.

    await open(<HostOverview />, { id });
    await find("Host A verified");
    await find("Management access allowed");
    expect(registry().snapshot().selectedId).toBe(id);
  });

  it("show real runs as the Host reports them: by name, by default, from a file; failures by stage; each fact's own freshness", async () => {
    const run = promisify(execFile);
    const environment: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? first.home, ALPHAAVATAR_HOME: first.home, ALPHAAVATAR_MODEL_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1", NO_COLOR: "1" };
    // Two bundles: the first made becomes the default.
    await run(HOST_BIN, ["config", "init", "lab", "--avatar-id", "lab-avatar"], { cwd: first.home, env: environment });
    await run(HOST_BIN, ["config", "init", "home", "--avatar-id", "home-avatar"], { cwd: first.home, env: environment });
    const a = entryAt(first);
    await open(<HostOverview />, { id: a.id });
    await find("Host A verified");

    const started = async (target: string | null) => {
      expect((await first.local("POST", "/api/avatar/start", target === null ? {} : { target })).status).toBe(202);
      await ended(first);
      await checkNow();
    };

    // A bundle not the default, by name.
    await started("home");
    await find("Last run: Bundle · home. Started by name.");
    // On the Avatar's card and the running configuration's: its stage and message as reported.
    expect(await screen.findAllByText(/^Last attempt failed during construct Host · error: ValueError/)).toHaveLength(2);
    await find(/^(Last seen: )?2 bundles$/);
    expect(screen.getByText("Default bundle: lab.")).toBeTruthy();

    // The default bundle, by name: started by name, not called "not the default".
    await started("lab");
    await find("Last run: Bundle · lab. Started by name.");
    expect(screen.queryByText(/not the default/)).toBeNull();

    // No name: the default chosen.
    await started(null);
    await find("Last run: Bundle · lab. Chosen as the default bundle (no name given).");

    // A file, by its path.
    const file = join(first.home, "configs", "bundles", "lab.yaml");
    await started(file);
    await find(`Last run: Explicit file · lab.yaml. Source: ${file}`);

    // The configuration page: the default bundle marked, the other not; the run's failure as reported.
    await open(<HostConfiguration />, { id: a.id });
    await find("lab — default bundle");
    expect(screen.getByText("home")).toBeTruthy();
    expect(screen.queryByText("home — default bundle")).toBeNull();

    // Supervision reads the Avatar often, the bundles less often: each keeps its own freshness.
    await open(<HostOverview />, { id: a.id });
    await find(/^Saved bundles · Last seen \d\d:\d\d$/, 20_000);
    expect(screen.getByText("Running configuration · Current")).toBeTruthy();
  });

  it("keep two Hosts apart: their pages, their states, their credentials, a choice left before it is written", async () => {
    second = await startHost();
    const b = await pairThroughPages(second, "Host B");
    const a = entryAt(first).id;
    const aOrigin = new URL(first.url).origin;
    const bOrigin = new URL(second.url).origin;

    // Host B's page, then Host A's in its place: no Host's facts on the other's page, late or not.
    await open(<HostOverview />, { id: b });
    await find("Host B verified");
    await reroute(<HostOverview />, { id: a });
    for (let waited = 0; screen.queryByText("Host A verified") === null; waited += 25) {
      expect(screen.queryByText("Host B verified")).toBeNull();
      expect(waited).toBeLessThan(30_000);
      await act(() => delay(25));
    }
    const credentialsTo = (origin: string) => new Set(sent.filter((request) => request.origin === origin && request.credential !== null).map((request) => request.credential));
    expect(credentialsTo(aOrigin).size).toBe(1);
    expect(credentialsTo(bOrigin).size).toBe(1);
    expect([...credentialsTo(aOrigin)][0]).not.toBe([...credentialsTo(bOrigin)][0]);

    // B managed; A's page opened while another write holds storage, and left before its choice is written.
    await reroute(<HostOverview />, { id: b });
    await find("Host B verified");
    const release = records.faults.hold("set");
    const renaming = registry().rename(b, "Host B (lab)");
    await act(() => delay(50));
    await reroute(<HostOverview />, { id: a });
    await reroute(<HostOverview />, { id: b });
    const left = Date.now();
    release();
    await act(() => renaming);
    await act(() => delay(1_500));
    expect(registry().snapshot().selectedId).toBe(b);
    expect(sent.filter((request) => request.origin === aOrigin && request.at >= left)).toEqual([]);
    await find("Host B (lab) verified");

    // B's connection page: something typed, B forgotten while storage holds it; A's page in its place.
    mockRouter.replace.mockClear();
    await open(<HostConnection />, { id: b });
    await find("Plain HTTP on this device only");
    await fireEvent.changeText(screen.getByLabelText("Add a route"), "https://typed-for-b.example:8091");
    const forgetting = secrets.faults.hold("delete");
    await fireEvent.press(screen.getByLabelText("Forget on this device"));
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget"));
    await reroute(<HostConnection />, { id: a });
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(screen.getByLabelText("Add a route").props.value).toBe("");
    forgetting();
    await waitFor(() => expect(registry().snapshot().hosts.map((entry) => entry.id)).toEqual([a]), { timeout: 10_000 });
    await find("Host A verified");
    expect(mockRouter.replace).not.toHaveBeenCalled(); // B's page was left: nowhere to go.
    expect(screen.queryByTestId("dialog")).toBeNull();

    // Interaction and Workbench never follow the Host Settings manages.
    await open(<Interaction />);
    expect(screen.queryByText(/Host A|Host B/)).toBeNull();
    expect(screen.getByText("Not available in this App yet")).toBeTruthy();
    await open(<Workbench />);
    expect(screen.queryByText(/Host A|Host B/)).toBeNull();
  });

  it("show a lost connection as facts last seen, never as the Avatar stopped; read again once back; pause in the background", async () => {
    const a = entryAt(first);
    await open(<HostOverview />, { id: a.id });
    await find("Host A verified");

    await first.halt();
    await checkNow();
    await find("No route answered");
    await find(/^Last seen: (Failed|Stopped)$/);
    expect(screen.getByText(/this does not mean the Avatar stopped/)).toBeTruthy();
    expect(screen.queryByText(/^(Failed|Stopped)$/)).toBeNull();

    await first.resume();
    await checkNow();
    await find("Connected");
    await find("Host A verified");
    await open(<HostConnection />, { id: a.id });
    await find(/^Restarted 1× while managed/);

    // The App in the background (a simulated one): supervision pauses, and goes on in the foreground.
    await open(<HostOverview />, { id: a.id });
    await find("Connected");
    await act(() => activity.set(false));
    await find("Paused while the App is in the background");
    await act(() => activity.set(true));
    await find("Connected");
  });

  it("show the Host refusing this device's credential (401), offering to pair again only once it is removed here", async () => {
    const a = entryAt(first);
    await open(<HostOverview />, { id: a.id });
    await find("Management access allowed");
    expect((await first.local("DELETE", `/api/devices/${a.credential.deviceId}`)).status).toBe(200);
    await checkNow();
    await find("This device's authorization was rejected");
    await find(/Removed from this device: pair again to manage this Host\./);
    expect(screen.getByLabelText("Pair again")).toBeTruthy();
  });

  it("name the side to update for a Host of another release, having sent it nothing but the version check", async () => {
    const older = await startHost({ other: { version: "0.0.1" } });
    extra.push(older);
    await open(<Pair />, invitationParams(await code(older)));
    await find("Update the Host to match this App");
    expect(await requests(older)).toEqual([]);
    expect(sent.filter((request) => request.origin === new URL(older.url).origin).map((request) => request.path)).toEqual(["/hello"]);
    await fireEvent.press(screen.getByLabelText("Back"));
  });

  it("call a server error what it is: something answered, with an error, and no version to update", async () => {
    const failing: Server = createServer((_, answer) => answer.writeHead(503).end("unavailable"));
    await new Promise<void>((done) => failing.listen(0, "127.0.0.1", done));
    extra.push({ stop: () => new Promise<void>((done) => failing.close(() => done())) });
    const address = `http://127.0.0.1:${(failing.address() as AddressInfo).port}`;

    await open(<Pair />, { mode: "manual" });
    await fireEvent.changeText(screen.getByLabelText("Host address"), address);
    await fireEvent.changeText(screen.getByLabelText("Pairing code"), "ABCD-EFGH");
    await fireEvent.press(screen.getByLabelText("Check connection"));
    await find(`${address.replace("http://", "")} answered with an error`);
    expect(screen.getByText(/no update is needed/)).toBeTruthy();
    expect(screen.queryByText(/Update the Host|Update this App/)).toBeNull();
  });
});
