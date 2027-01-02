/**
 * The App's pages, as its routes compose them, over the App's real runtime (one `AppRuntime`: the
 * saved Hosts, supervision and pairing, as one JS runtime has them), against real Hosts
 * (`alphaavatar host start` in temporary homes, no Avatar configuration but what a case writes,
 * no model, no paid service), over real HTTP. Stand-ins: the routes' navigation (expo-router's
 * router and parameters: what a page asks for is recorded), the safe area, the device's network
 * kind and its foreground (`FakeActivity`: a simulated background, not iOS's), and memory for the
 * stores (secrets kept as the Keychain keeps them: no tab's session). The test is also each
 * Host's own user, through its local socket: it makes codes, approves requests, starts runs that
 * fail, revokes the device. Credentials are synthetic, made by the App's own pairing.
 */
import { execFile } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ReactElement } from "react";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";

import Start from "../../src/app/index";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import HostSetup from "../../src/app/settings/host/[id]/setup";
import HostSetupNew from "../../src/app/settings/host/[id]/setup/new";
import HostSetupCredentials from "../../src/app/settings/host/[id]/setup/credentials";
import HostSetupEdit from "../../src/app/settings/host/[id]/setup/edit";
import HostSetupFile from "../../src/app/settings/host/[id]/setup/file";
import HostAvatarPage from "../../src/app/settings/host/[id]/avatar/index";
import HostAvatarStart from "../../src/app/settings/host/[id]/avatar/start";
import HostConnection from "../../src/app/settings/host/[id]/connection";
import HostOverview from "../../src/app/settings/host/[id]/index";
import Welcome from "../../src/app/welcome";
import Workbench from "../../src/app/workbench";
import { fetchTransport, TransportError, type HttpResponse, type OwnedTransport } from "../../src/platform/http";
import { runtimeLock } from "../../src/platform/storage/lock";
import { SetupDrafts } from "../../src/services/hosts/host/setup/edit/drafts";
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

/** `text` as a regular expression matches it, character for character. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Origins whose requests go to a closed port instead: the device losing its way to that Host. */
const cutOff = new Set<string>();
let deadOrigin = "http://127.0.0.1:9";

/**
 * A pairing poll of the App's own, held by this test (nothing in the App is changed for it): at
 * `request`, before it reaches the Host; at `answer`, with the Host's real answer back and not yet
 * handed to the App. `reached` says it got there (with the answer, at `answer`); `release` lets it
 * go on; `delivered` says the App has the answer. One round at a time: the App's next poll of
 * that Host after the gate is set. A gate never outlives its test: a test lets it go on every way
 * out (`finally`), `releasePolls` lets go of all still set (after each test, and before the
 * runtime closes), and a poll held gives up as soon as the App cancels it.
 */
interface PollGate {
  readonly reached: Promise<HttpResponse | null>;
  readonly delivered: Promise<void>;
  release(): void;
}

const pollGates = new Map<string, { readonly at: "request" | "answer"; readonly reached: (answer: HttpResponse | null) => void; readonly released: Promise<void>; readonly delivered: () => void }>();

/** Every gate's release while it is not let go yet. */
const openGates = new Set<() => void>();

/** Hold the App's next poll of the Host at `origin` (see PollGate). */
function holdPoll(origin: string, at: "request" | "answer"): PollGate {
  let reached!: (answer: HttpResponse | null) => void;
  let release!: () => void;
  let delivered!: () => void;
  const released = new Promise<void>((done) => (release = done));
  const letGo = () => {
    openGates.delete(letGo);
    release();
  };
  openGates.add(letGo);
  const gate: PollGate = {
    reached: new Promise((done) => (reached = done)),
    delivered: new Promise((done) => (delivered = done)),
    release: letGo,
  };
  pollGates.set(origin, { at, reached, released, delivered });
  return gate;
}

/** Let go of every gate: those not reached yet hold nothing more, those holding a poll let it on. */
function releasePolls(): void {
  pollGates.clear();
  for (const letGo of [...openGates]) letGo();
}

/** Until the gate is let go, or the App cancels the poll held (then given up as cancelled). */
async function heldUntil(released: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return released;
  await Promise.race([released, new Promise<void>((done) => (signal.aborted ? done() : signal.addEventListener("abort", () => done(), { once: true })))]);
  if (signal.aborted) throw new TransportError("aborted", "Canceled while held by the test");
}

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
      const gate = request.method === "GET" && /^\/api\/pairing\/requests\/[^/]+$/.test(url.pathname) ? pollGates.get(url.origin) : undefined;
      if (gate !== undefined) {
        pollGates.delete(url.origin);
        return (async () => {
          if (gate.at === "request") {
            gate.reached(null);
            await heldUntil(gate.released, request.signal);
          }
          const answer = await inner.send(request);
          if (gate.at === "answer") {
            gate.reached(answer);
            await heldUntil(gate.released, request.signal);
          }
          gate.delivered();
          return answer;
        })();
      }
      if (!cutOff.has(url.origin)) return inner.send(request);
      return inner.send({ ...request, url: `${deadOrigin}${url.pathname}${url.search}` });
    },
  };
}

const records = new MemoryRecords();
const secrets = new MemorySecrets(["remembered"]); // As the Keychain keeps them: the App on a device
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
const findAll = (text: string | RegExp, timeout = 30_000) => screen.findAllByText(text, {}, { timeout });
const findLabel = (label: string | RegExp, timeout = 30_000) => screen.findByLabelText(label, {}, { timeout });
/** A row's whole label (SettingRow): its name, then what it says, line by line. */
const row = (label: RegExp) => screen.getByLabelText(label).props.accessibilityLabel as string;

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Press Check now, or Check again where the connection does not stand as it should
 * (Connection details, C06 D1 and TE), once it can be pressed (not while a check runs). */
const CHECK = /^Check (now|again)$/;
async function checkNow(): Promise<void> {
  const button = await screen.findByLabelText(CHECK, {}, { timeout: 30_000 });
  await waitFor(() => expect(screen.getByLabelText(CHECK).props.accessibilityState.disabled).toBe(false), { timeout: 30_000 });
  await fireEvent.press(button);
}

/** Connection details' heading for a Host reached and verified: its name, then how (C06 D1). */
const reached = (name: string) => new RegExp(`^${name.replace(/[()]/g, "\\$&")} · Connected directly`);

/** Open Connection details' Technical details: the key, the fingerprint and the Host in full. */
async function technical(): Promise<void> {
  await fireEvent.press(screen.getByLabelText(/^Technical details/));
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
/** The run of the Avatar the App last read as current, by its ID. */
const runRead = () => {
  const { avatar } = runtime.services.supervisor.snapshot();
  return avatar.freshness === "current" ? (avatar.value.run?.id ?? null) : null;
};
const entryAt = (host: RunningHost) => registry().snapshot().hosts.find((entry) => entry.routes.some((route) => route.address === host.url))!;

/** Pair with `host` through the pages, from its invitation, its user approving; then name it. */
async function pairThroughPages(host: RunningHost, name: string): Promise<string> {
  await open(<Pair />, invitationParams(await code(host)));
  await fireEvent.press(await screen.findByLabelText("Request access", {}, { timeout: 30_000 }));
  await find("Waiting for approval");
  await approveLast(host);
  await find(/ is paired$/); // Figma KD
  const id = entryAt(host).id;
  await fireEvent.press(screen.getByLabelText("Open Host"));
  expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${id}`);
  await act(() => registry().rename(id, name));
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

// A test that failed while holding a poll: let it go, so nothing after it waits on that poll.
afterEach(releasePolls);

afterAll(async () => {
  // No held poll keeps the runtime's closing waiting; the Hosts stop whatever closing does.
  releasePolls();
  try {
    if (shown !== null) await shown.unmount();
    await runtime.close();
  } finally {
    await Promise.all([first?.stop(), second?.stop(), ...extra.map((made) => made.stop())]);
  }
});

describe("the App's pages against real Hosts", () => {
  it("open on first use with no Host saved here, and Interaction and Workbench invent nothing", async () => {
    await open(<Start />);
    expect((await screen.findByTestId("redirect", {}, { timeout: 10_000 })).props.children).toBe("/welcome");
    await open(<Welcome />);
    // Add a Host (K0): the ways to add one, none to type on a computer; no saved Host to choose yet.
    expect(screen.getByText("Add a Host")).toBeTruthy();
    for (const way of ["Find nearby devices", "(Scan an invitation|Can’t scan a code\\?)", "Open an invitation", "Enter details", "Get AlphaAvatar"]) expect(screen.getByLabelText(new RegExp(`^${way}, `))).toBeTruthy();
    expect(screen.queryByLabelText(/^Saved Hosts/)).toBeNull();
    expect(screen.queryByText(/alphaavatar host pair/)).toBeNull();
    await open(<Interaction />);
    expect(screen.getByText("No Host connected")).toBeTruthy();
    await open(<Workbench />);
    expect(screen.getByText(/does not read tasks or runs/)).toBeTruthy();
  });

  it("pair from an invitation; leaving the page keeps the request, and a request whose answers stop is resumed, never sent again", async () => {
    await open(<Pair />, invitationParams(await code(first)));
    await fireEvent.press(await screen.findByLabelText("Request access", {}, { timeout: 30_000 }));
    await find("Waiting for approval");

    // Another page, and the pairing page opened again by hand: the same request, still waited for.
    await open(<Interaction />);
    await open(<Pair />);
    await find("Waiting for approval");
    expect(await requests(first)).toHaveLength(1);

    // The way to the Host lost while waiting: the request kept, and checked for again.
    const origin = new URL(first.url).origin;
    cutOff.add(origin);
    await find("The Host does not answer: still trying");
    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    await approveLast(first); // Approved meanwhile, unseen.
    cutOff.delete(origin);
    await find(/ is paired$/, 60_000); // Figma KD

    // One request, one device: the request resumed, none made in its place.
    expect(await requests(first)).toHaveLength(1);
    const devices = ((await first.local("GET", "/api/devices")).json as { devices: { confirmed_at: string | null }[] }).devices;
    expect(devices).toHaveLength(1);
    expect(devices[0]!.confirmed_at).not.toBeNull();
    const submitted = sent.filter((request) => request.method === "PUT" && request.path.startsWith("/api/pairing/requests/"));
    expect(new Set(submitted.map((request) => request.path)).size).toBe(1); // Under one request ID, ever.

    const id = entryAt(first).id;
    await fireEvent.press(screen.getByLabelText("Open Host"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${id}`);
    await act(() => registry().rename(id, "Host A"));
  });

  it("show the Host's overview, Setup and connection from what it answers: no bundle is not \"unconfigured\"", async () => {
    const a = entryAt(first);
    // Overview (C05): its name, how it is reached and how it stands; Connection details; the Avatar's state as read.
    await open(<HostOverview />, { id: a.id });
    await find("Connected");
    expect(screen.getByText("Host A")).toBeTruthy();
    expect(screen.getByText("Remote device")).toBeTruthy();
    expect(screen.getByLabelText(/^Connection details, Usual connection in use$/)).toBeTruthy();
    expect(row(/^Avatar, /)).toMatch(/^Avatar, Stopped\nChecked /);
    expect(screen.getByLabelText(/^Devices & access, /)).toBeTruthy();
    expect(screen.queryByText(/unconfigured\.$|Not configured/)).toBeNull();
    // Its state and last failure, opening its page; Setup, named for what it opens, opens this
    // Host's Setup.
    await fireEvent.press(screen.getByRole("button", { name: /^Avatar, / }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/avatar`);
    await fireEvent.press(screen.getByRole("button", { name: "Setup, View running and saved configuration" }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/setup`);

    // Setup (F00): no bundle and no default, found as such, with where they were read and when;
    // then what runs and a restart, read-only, as the Host reports them: a summary, its details on asking.
    await open(<HostSetup />, { id: a.id });
    await find(/^(Last seen: )?No bundles found$/);
    await find("Not running · Restart not applicable");
    await fireEvent.press(screen.getByRole("button", { name: "Show details" }));
    for (const fact of ["No run reported since the Host started.", "Restart advice does not apply while Avatar is not running."]) await find(fact);
    expect(screen.getByText(/^(Last seen: )?Not set$/)).toBeTruthy();
    expect(screen.getByText(/^Configuration directory · (Read (just now|\d+ min ago)|Last read \d\d:\d\d)$/)).toBeTruthy();
    expect(screen.getByText(/^Host settings · (Read (just now|\d+ min ago)|Last read \d\d:\d\d)$/)).toBeTruthy();
    expect(screen.getByText("An empty directory is not an unconfigured Host")).toBeTruthy();
    expect(screen.queryByText(/unconfigured\.$|Not configured/)).toBeNull();

    // Connection details: the Host's identity, compatibility, this device's access, the transport;
    // the fingerprint in full under Technical details (C06 D1, TC).
    await open(<HostConnection />, { id: a.id });
    await find(reached("Host A"));
    expect(screen.getByLabelText(/^Identity, Matches the saved device\s/)).toBeTruthy();
    expect(screen.getByLabelText(/^Connection in use, This computer\s/)).toBeTruthy(); // A loopback route
    expect(screen.getByLabelText(/^Compatibility, Compatible with this app\s/)).toBeTruthy();
    expect(screen.getByLabelText(/^Access, Management access allowed\s/)).toBeTruthy();
    expect(screen.getByLabelText(/^Transport, Plain HTTP on this device only\s/)).toBeTruthy(); // Its transport, a row of its own (C06)
    expect(screen.getByLabelText(/^Address and source, http:\/\/127\.0\.0\.1:\d+\s/)).toBeTruthy();
    expect(screen.getByLabelText(/^Host A, Device identity and access saved\s/)).toBeTruthy();
    await technical();
    expect(screen.getByText(a.identity.fingerprint!)).toBeTruthy();
  });

  it("keep the Host when the App starts again: its runtime reads it saved, and checks it again", async () => {
    const id = entryAt(first).id;
    await open(<Interaction />);
    await runtime.close();
    runtime = makeRuntime(); // Another JS runtime over this device's stores.

    await open(<HostOverview />, { id });
    await find("Connected");
    expect(registry().snapshot().selectedId).toBe(id);
    await open(<HostConnection />, { id });
    await find(reached("Host A"));
    expect(screen.getByLabelText(/^Access, Management access allowed\s/)).toBeTruthy();
  });

  it("show each real run's failure as the Host reports it, however it was started; Setup's saved bundles and default; each fact's own freshness", async () => {
    const run = promisify(execFile);
    const environment: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? first.home, ALPHAAVATAR_HOME: first.home, ALPHAAVATAR_MODEL_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1", NO_COLOR: "1" };
    // Two bundles: the first made becomes the default.
    await run(HOST_BIN, ["config", "init", "lab", "--avatar-id", "lab-avatar"], { cwd: first.home, env: environment });
    await run(HOST_BIN, ["config", "init", "home", "--avatar-id", "home-avatar"], { cwd: first.home, env: environment });
    const a = entryAt(first);
    await open(<HostConnection />, { id: a.id });
    await find(reached("Host A"));

    // A run started and failed; checked now (Connection details), the App reads that run: the
    // Overview's Avatar row shows its failure as the Host reports it (its stage and message), and
    // Setup's running configuration what it was started with.
    const started = async (target: string | null) => {
      expect((await first.local("POST", "/api/avatar/start", target === null ? {} : { target })).status).toBe(202);
      await ended(first);
      const reported = ((await first.local("GET", "/api/avatar")).json as { run: { id: string; failure: { stage: string; message: string } } }).run;
      await open(<HostConnection />, { id: a.id });
      await checkNow();
      await waitFor(() => expect(runRead()).toBe(reported.id), { timeout: 30_000 });
      await open(<HostOverview />, { id: a.id });
      expect(row(/^Avatar, /)).toContain(`\nLast attempt failed during ${reported.failure.stage} · ${reported.failure.message}\n`);
      await open(<HostSetup />, { id: a.id });
      await fireEvent.press(screen.getByRole("button", { name: "Show details" }));
      return reported.failure;
    };

    // A bundle not the default, by name: its stage and message as reported, on the Avatar's row
    // and on the running configuration's card. Start checks the credentials its parts read before
    // it builds anything: none set here, it stops there, naming them.
    const failure = await started("home");
    expect(failure.stage).toBe("check the credentials");
    expect(failure.message).toContain("LIVEKIT_URL");
    const failed = new RegExp(`^Last attempt failed during check the credentials · ${escaped(failure.message.split("\n")[0]!)}`);
    await find("Failed · Last run used home · Restart not applicable");
    expect(screen.getByText("The last run used the home bundle, started by name.")).toBeTruthy(); // Its last run, chosen by name
    expect(await screen.findAllByText(failed)).toHaveLength(1);
    await find(/^(Last seen: )?2 bundles$/);
    expect(screen.getByText(/^(Last seen: )?lab$/)).toBeTruthy(); // The saved default (was "Default bundle: lab.")
    await open(<HostOverview />, { id: a.id });
    expect(row(/^Avatar, /)).toMatch(new RegExp(`^Avatar, Failed\n${failed.source.slice(1)}`));

    // The default bundle, by name: started by name, not called "not the default".
    await started("lab");
    await find("Failed · Last run used lab · Restart not applicable");
    expect(screen.getByText("The last run used the lab bundle, started by name.")).toBeTruthy();
    expect(screen.queryByText(/not the default|default at startup/)).toBeNull();

    // No name: the default chosen.
    await started(null);
    await find("The last run used the lab bundle, the default at startup.");
    expect(screen.getByText("Failed · Last run used lab · Restart not applicable")).toBeTruthy();

    // A file, by its path.
    const file = join(first.home, "configs", "bundles", "lab.yaml");
    await started(file);
    await find("Failed · Last run used lab.yaml · Restart not applicable");
    expect(screen.getByText("The last run used lab.yaml.")).toBeTruthy();
    expect(screen.queryByText(new RegExp(first.home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeNull(); // Its file named, never its directory

    // The Setup page: the default bundle marked, the other not; the saved default.
    await open(<HostSetup />, { id: a.id });
    await find("lab — default bundle");
    expect(screen.getByText("home")).toBeTruthy();
    expect(screen.queryByText("home — default bundle")).toBeNull();
    expect(screen.getByText(/^(Last seen: )?2 bundles$/)).toBeTruthy();
    expect(screen.getByText(/^(Last seen: )?lab$/)).toBeTruthy();

    // Supervision reads the Avatar often, the bundles less often: each keeps its own freshness.
    await find(/^Configuration directory · Last read \d\d:\d\d$/, 20_000);
    expect(screen.getByText("Last seen: 2 bundles")).toBeTruthy();
    expect(screen.getByText(/^Host settings · Last read \d\d:\d\d$/)).toBeTruthy();
    // The Avatar's, read now, beside the saved settings read before: never compared with them.
    await fireEvent.press(screen.getByRole("button", { name: "Show details" }));
    expect(screen.getByText(/^Avatar status read (just now|\d+ min ago) · saved settings last read at \d\d:\d\d · Read only$/)).toBeTruthy();
    expect(screen.getByText("The saved settings could not be read now.")).toBeTruthy();
    await open(<HostOverview />, { id: a.id });
    expect(row(/^Avatar, /)).toMatch(/^Avatar, Failed\n[^]*\nChecked (just now|\d+ min ago)\.$/);
  });

  it("start the Avatar from its page, reviewed first and asked once; the App started again reads it back, and shows its end as the Host reports it", async () => {
    const a = entryAt(first);
    const asked = () => sent.filter((one) => one.method === "POST" && one.path === "/api/avatar/start" && one.origin === first.url).length;
    await open(<HostAvatarPage />, { id: a.id });
    const review = await findLabel("Review another start"); // Its last start failed
    await waitFor(() => expect(screen.getByLabelText("Review another start").props.accessibilityState.disabled).toBe(false), { timeout: 30_000 });
    await fireEvent.press(review);
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/avatar/start`);

    // Reviewed: the saved default as read, then sent once; once answered, followed on the Avatar page.
    await open(<HostAvatarStart />, { id: a.id });
    await find(/^lab · Revision /);
    // Review of fb986d87, item 6: held until the Host is read not to need a restart (this one runs
    // from no installed package: nothing to restart for).
    await waitFor(() => expect(screen.getByLabelText("Start Avatar").props.accessibilityState.disabled).toBe(false), { timeout: 30_000 });
    const before = asked();
    await fireEvent.press(screen.getByLabelText("Start Avatar"));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/avatar`), { timeout: 30_000 });
    expect(asked()).toBe(before + 1);
    await ended(first);

    // The App started again before its end was shown: read back, nothing sent again; its end as
    // the Host reports it.
    await open(<Interaction />);
    await runtime.close();
    runtime = makeRuntime();
    await open(<HostAvatarPage />, { id: a.id });
    await findAll("Avatar did not start", 60_000);
    const operations = ((await first.local("GET", "/api/operations")).json as { operations: { kind: string; created_at: string; error: { message: string } | null }[] }).operations;
    const last = operations.filter((one) => one.kind === "avatar.start").sort((x, y) => y.created_at.localeCompare(x.created_at))[0]!;
    expect(screen.getByText(last.error!.message)).toBeTruthy();
    expect(asked()).toBe(before + 1);

    // Shown and let go: shown again, nothing is taken up.
    await fireEvent.press(screen.getByLabelText("Done"));
    await findLabel("Review another start");
    await open(<HostAvatarPage />, { id: a.id });
    await findLabel("Review another start");
    expect(screen.queryByText("Avatar did not start")).toBeNull();
    expect(asked()).toBe(before + 1);

    // Review of 5cdf947, item 1: reviewed at one revision, the bundle saved again before the Host
    // loads it: the start is bound to what was reviewed, so it fails before anything runs.
    await open(<HostAvatarStart />, { id: a.id });
    await find(/^lab · Revision /);
    await waitFor(() => expect(screen.getByLabelText("Start Avatar").props.accessibilityState.disabled).toBe(false), { timeout: 30_000 });
    mockRouter.replace.mockClear();
    await appendFile(join(first.home, "configs", "bundles", "lab.yaml"), "\n# Saved again after the review\n");
    await fireEvent.press(screen.getByLabelText("Start Avatar"));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/avatar`), { timeout: 30_000 });
    await ended(first);
    const failure = ((await first.local("GET", "/api/avatar")).json as { run: { failure: { code: string; stage: string } } }).run.failure;
    expect(failure).toMatchObject({ code: "configuration_changed", stage: "check the reviewed configuration" });
    await open(<HostAvatarPage />, { id: a.id });
    await find("The bundle was saved again after you reviewed it, so the Host started nothing. Review the start again.", 60_000);
    await fireEvent.press(screen.getByLabelText("Done"));
    await findLabel("Review another start");
    expect(asked()).toBe(before + 2);
  });

  it("33403078 review: the first Setup's parts step reviews a source chosen, its removal confirmed for that draft, saves and reads it again before the install; back on its credentials step, nothing is checked by itself", async () => {
    const run = promisify(execFile);
    const environment: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? first.home, ALPHAAVATAR_HOME: first.home, ALPHAAVATAR_MODEL_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1", NO_COLOR: "1" };
    await run(HOST_BIN, ["config", "init", "guided", "--avatar-id", "guided"], { cwd: first.home, env: environment });
    // Its status written in the bundle itself, a comment among it; its profile offered instead.
    const bundle = join(first.home, "configs", "bundles", "guided.yaml");
    const named = "  status: guided/plugins/perception/status/main\n";
    const tools = "  tools: guided/plugins/tools/tools/main\n";
    const written = await readFile(bundle, "utf8");
    expect(written).toContain(named);
    // a7c08e6e review: its tools too, an MCP server's header its module declares a credential's,
    // under a name no rule and no credential this Host knows of says is one.
    const secret = "session-0042-not-a-known-key";
    const own = `tools:\n  mcp:\n    plugin: default\n    servers:\n      docs:\n        url: https://mcp.invalid/\n        headers:\n          X-Session: "${secret}"\n`;
    await writeFile(bundle, `${written.replace(named, "").replace(tools, "")}status:\n  # Guided's own status.\n  plugin: default\n${own}`);
    const a = entryAt(first);

    await open(<HostSetupNew />, { id: a.id, bundle: "guided" });
    await screen.findByRole("header", { name: "01  Parts" }, { timeout: 60_000 });
    await fireEvent.press(await findLabel(/^Plugin configuration, /));
    // Each section's source chosen in its picker on the layer's page.
    await fireEvent.press(await findLabel(/^Status events, /));
    await fireEvent.press(await findLabel(/^profiles\/guided\/plugins\/perception\/status\/main/));
    await fireEvent.press(await findLabel(/^Tools, /));
    await fireEvent.press(await findLabel(/^profiles\/guided\/plugins\/tools\/tools\/main/));
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));

    // Reviewed as the Host checks the save: the lines it removes as written, the comment among them.
    await fireEvent.press(screen.getByRole("button", { name: "Review source changes" }));
    await screen.findByRole("header", { name: "Review the change" }, { timeout: 60_000 });
    expect(screen.getAllByLabelText("Current source, Direct settings in this configuration")).toHaveLength(2);
    expect(screen.getByLabelText(/^Lines \d+–\d+, [^]*# Guided's own status\.[^]*plugin: default[^]*$/)).toBeTruthy();
    // Its header masked where it is written, its line and URL kept; its value nowhere shown.
    expect(screen.getByLabelText(/url: https:\/\/mcp\.invalid\/[^]*X-Session: '\[redacted\]'/)).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).not.toContain(secret);
    const save = () => screen.getByRole("button", { name: "Save and continue" });
    expect(save().props.accessibilityState).toMatchObject({ disabled: true });
    expect(await readFile(bundle, "utf8")).toContain("# Guided's own status."); // Nothing saved yet
    await fireEvent.press(screen.getByRole("switch", { name: "Remove these settings from the bundle" }));
    // a7c08e6e review: its request written down, then not let go on this device once it ended.
    records.faults.fail("set", 1, { skip: 2 });
    await fireEvent.press(save());

    // Saved on the Host, the request still held here: said so on this step, never on before.
    await waitFor(async () => expect(await readFile(bundle, "utf8")).toContain(named), { timeout: 60_000 });
    expect(await readFile(bundle, "utf8")).not.toContain(secret);
    await screen.findByRole("header", { name: "Settings source saved" }, { timeout: 60_000 });
    expect(screen.getByLabelText("On this device, Couldn’t clear the completed request")).toBeTruthy();
    await delay(500);
    expect(screen.queryByRole("header", { name: /^(02  Install|This Host installs no packages)$/ })).toBeNull();

    // Read back as it ended, let go, the form read again: on to the install.
    await fireEvent.press(screen.getByRole("button", { name: "Retry cleanup" }));
    await screen.findByRole("header", { name: /^(02  Install|This Host installs no packages)$/ }, { timeout: 60_000 });
    expect(await readFile(bundle, "utf8")).not.toContain("# Guided's own status.");

    // On through its steps (this Host installs nothing; nothing changed: nothing saved) to its
    // credentials; shown again as the sign-in returns to it: there still, nothing checked.
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("header", { name: "03  Capabilities" }, { timeout: 60_000 });
    await fireEvent.press(await screen.findByRole("button", { name: "Continue" }, { timeout: 60_000 }));
    await screen.findByRole("header", { name: "04  Models" }, { timeout: 60_000 });
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("header", { name: "05  Credentials" }, { timeout: 60_000 });
    const checks = () => sent.filter((one) => one.method === "POST" && one.path === "/api/configs/check").length;
    const before = checks();
    await open(<HostSetupNew />, { id: a.id, bundle: "guided" });
    await screen.findByRole("header", { name: "05  Credentials" }, { timeout: 60_000 });
    await delay(1_000);
    expect(checks()).toBe(before);

    // From the credentials page of that Setup, going on returns to its credentials step: read
    // again there, nothing checked; a check only where a button says so (review of 171becca, P2).
    await open(<HostSetupCredentials />, { id: a.id, bundle: "guided", setup: "1" });
    await fireEvent.press(await screen.findByRole("button", { name: "Continue setup" }, { timeout: 60_000 }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/setup/new?bundle=guided`), { timeout: 30_000 });
    await open(<HostSetupNew />, { id: a.id, bundle: "guided" });
    await screen.findByRole("header", { name: "05  Credentials" }, { timeout: 60_000 });
    await delay(1_000);
    expect(checks()).toBe(before);
  });

  it("c2c5115c review: a setting a Setup's check located, opened in its file's text from that Setup: saved, let go and read again, then back to that Setup", async () => {
    const a = entryAt(first);
    const file = "profiles/guided/plugins/tools/tools/main";
    mockRouter.replace.mockClear();
    await open(<HostSetupFile />, { id: a.id, file, line: "3", bundle: "guided", setup: "1" });
    const field = await screen.findByLabelText("Original text", undefined, { timeout: 60_000 });
    await fireEvent.changeText(field, `${String(field.props.value)}# Repaired here\n`);
    await fireEvent.press(screen.getByRole("button", { name: "Save text" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Done" }, { timeout: 60_000 }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/setup/new?bundle=guided`), { timeout: 30_000 });
    expect(await readFile(join(first.home, "configs", "profiles", "guided/plugins/tools/tools/main.yaml"), "utf8")).toContain("# Repaired here");
  });

  it("25162a86 review: a Setup's MCP server not reached, its credential in the same file, another address's draft kept from before: its address alone edited, undone as it was, reviewed and saved; the other draft kept, never saved; back to that Setup with nothing checked by itself", async () => {
    const a = entryAt(first);
    const tools = join(first.home, "configs", "profiles", "guided/plugins/tools/tools/main.yaml");
    const text = await readFile(tools, "utf8");
    expect(text).toContain("  servers: {}\n");
    const secret = "session-0042-inline-not-a-key";
    const wrong = text.replace("  servers: {}\n", `  servers:\n    calendar:\n      url: https://calendar.invalid/mcp\n    docs:\n      url: https://wrong.invalid/mcp\n      headers:\n        X-Session: "${secret}"\n`);
    await writeFile(tools, wrong);
    const drafts = new SetupDrafts({ secrets }).scope(a.id, "remembered");
    const kept = async () => (await drafts.get("guided"))?.changes.map((one) => [one.path.join("."), one.value]) ?? [];
    const checks = () => sent.filter((one) => one.method === "POST" && one.path === "/api/configs/check").length;
    const before = checks();
    mockRouter.replace.mockClear();
    mockRouter.push.mockClear();
    const page = (server: string) => open(<HostSetupEdit />, { id: a.id, bundle: "guided", focus: `tools.mcp.servers.${server}.url`, setup: "1", server: "1" });
    const address = async () => ((await findLabel(/^Server address, /, 60_000)).props.accessibilityLabel as string).replace(/^Server address, /, "");
    // Typed in its edit panel and used: only then written to the draft.
    const use = async (value: string) => {
      await fireEvent.press(screen.getByLabelText(/^Server address, /));
      await fireEvent.changeText(screen.getByLabelText("Server address"), value);
      await fireEvent.press(screen.getByRole("button", { name: "Use this value" }));
    };

    // Kept from before: the other server's address typed and left, and this one's.
    await page("calendar");
    await address();
    await use("https://calendar-new.invalid/mcp");
    await waitFor(async () => expect(await kept()).toEqual([["tools.mcp.servers.calendar.url", "https://calendar-new.invalid/mcp"]]), { timeout: 30_000 });
    await page("docs");
    expect(await address()).toBe("https://wrong.invalid/mcp");
    await use("https://first.invalid/mcp");
    await waitFor(async () => expect((await kept()).length).toBe(2), { timeout: 30_000 });

    // Opened again, typed, cancelled: as the draft held it when the page opened, the other kept.
    await page("docs");
    expect(await address()).toBe("https://first.invalid/mcp");
    await fireEvent.press(screen.getByLabelText(/^Server address, /));
    await fireEvent.changeText(screen.getByLabelText("Server address"), "https://typo.invalid/mcp");
    await fireEvent.press(within(screen.getByTestId("picker-panel")).getByRole("button", { name: "Cancel" })); // The edit panel's: nothing written
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" })); // The page's
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/setup/new?bundle=guided`), { timeout: 30_000 });
    await waitFor(async () =>
      expect(await kept()).toEqual([
        ["tools.mcp.servers.calendar.url", "https://calendar-new.invalid/mcp"],
        ["tools.mcp.servers.docs.url", "https://first.invalid/mcp"],
      ]),
    );

    // Its address alone reviewed: as read and as typed, who shares it, where credentials may go;
    // neither the credential nor the other draft on the page.
    await page("docs");
    expect(await address()).toBe("https://first.invalid/mcp");
    await use("https://right.invalid/mcp");
    expect(JSON.stringify(screen.toJSON())).not.toContain(secret);
    await fireEvent.press(screen.getByRole("button", { name: "Review changes" }));
    await findLabel("Current address, https://wrong.invalid/mcp", 60_000);
    expect(screen.getByLabelText("New address, https://right.invalid/mcp")).toBeTruthy();
    expect(row(/^Configurations using it, /)).toMatch(/guided/);
    expect(screen.getByText(/its saved credentials may be sent there/)).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).not.toMatch(new RegExp(`${secret}|calendar`));
    await fireEvent.press(screen.getByRole("button", { name: "Save changes" }));

    // Saved: that line alone, the credential, the other server and every other byte kept; the
    // other address still a draft, said so; then let go, read again, and back to the same Setup,
    // where a new check is the person's to ask.
    await findLabel("Unsaved changes, 1 change is still a draft on this device", 60_000);
    await fireEvent.press(screen.getByRole("button", { name: "Continue setup" }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/setup/new?bundle=guided`), { timeout: 30_000 });
    expect(await readFile(tools, "utf8")).toBe(wrong.replace("url: https://wrong.invalid/mcp", "url: https://right.invalid/mcp"));
    expect(await kept()).toEqual([["tools.mcp.servers.calendar.url", "https://calendar-new.invalid/mcp"]]);
    expect(JSON.stringify([...records.values, ...secrets.values])).not.toContain(secret);
    await delay(500);
    expect(checks()).toBe(before);

    // From that Setup's editor, a file's text opened is that Setup's too: back to it once saved.
    await open(<HostSetupEdit />, { id: a.id, bundle: "guided", focus: "tools.mcp.servers.docs.transport", setup: "1" });
    await fireEvent.press(await findLabel(/^Headers, Edit original file, tools\.mcp\.servers\.docs\.headers/));
    expect(mockRouter.push).toHaveBeenLastCalledWith(expect.stringMatching(/\/setup\/file\?file=profiles%2Fguided%2Fplugins%2Ftools%2Ftools%2Fmain&line=\d+&bundle=guided&setup=1$/));
    await writeFile(tools, text);
    await drafts.remove("guided");
  });

  it("a7f52003 review: an address's earlier draft typed over, the Host's file changed elsewhere, cancelled: the earlier input merged over the latest, one state; opened again, the latest kept, nothing of it left to save; typed and reviewed over the latest reading, saved alone, the other draft kept, back to that Setup", async () => {
    const a = entryAt(first);
    const tools = join(first.home, "configs", "profiles", "guided/plugins/tools/tools/main.yaml");
    const text = await readFile(tools, "utf8");
    const secret = "session-0042-inline-not-a-key";
    const wrong = text.replace("  servers: {}\n", `  servers:\n    calendar:\n      url: https://calendar.invalid/mcp\n    docs:\n      url: https://wrong.invalid/mcp\n      headers:\n        X-Session: "${secret}"\n`);
    await writeFile(tools, wrong);
    const drafts = new SetupDrafts({ secrets }).scope(a.id, "remembered");
    const kept = async () => {
      const draft = await drafts.get("guided");
      return { changes: draft?.changes.map((one) => [one.path.join("."), one.value]) ?? [], conflicts: draft?.conflicts.map((one) => [one.path.join("."), one.mine.value, one.theirs]) ?? [] };
    };
    const calendar = ["tools.mcp.servers.calendar.url", "https://calendar-new.invalid/mcp"];
    const checks = () => sent.filter((one) => one.method === "POST" && one.path === "/api/configs/check").length;
    const before = checks();
    mockRouter.replace.mockClear();
    const page = (server: string) => open(<HostSetupEdit />, { id: a.id, bundle: "guided", focus: `tools.mcp.servers.${server}.url`, setup: "1", server: "1" });
    const address = async () => ((await findLabel(/^Server address, /, 60_000)).props.accessibilityLabel as string).replace(/^Server address, /, "");
    // Typed in its edit panel and used: only then written to the draft.
    const typed = async (value: string) => {
      await fireEvent.press(screen.getByLabelText(/^Server address, /));
      await fireEvent.changeText(screen.getByLabelText("Server address"), value);
      await fireEvent.press(screen.getByRole("button", { name: "Use this value" }));
    };

    // Kept from before: the other server's address, and this one's.
    await page("calendar");
    await address();
    await typed("https://calendar-new.invalid/mcp");
    await waitFor(async () => expect((await kept()).changes).toEqual([calendar]), { timeout: 30_000 });
    await page("docs");
    await address();
    await typed("https://first.invalid/mcp");
    await waitFor(async () => expect((await kept()).changes).toHaveLength(2), { timeout: 30_000 });

    // Typed over, the Host's file changed elsewhere meanwhile, found by its review; cancelled.
    await page("docs");
    expect(await address()).toBe("https://first.invalid/mcp");
    await typed("https://typo.invalid/mcp");
    const latest = wrong.replace("url: https://wrong.invalid/mcp", "url: https://latest.invalid/mcp");
    await writeFile(tools, latest);
    await fireEvent.press(screen.getByRole("button", { name: "Review changes" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Back to editing" }, { timeout: 60_000 }));
    await findLabel(/^Server address changed, /, 60_000);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/setup/new?bundle=guided`), { timeout: 30_000 });
    await waitFor(async () => expect(await kept()).toEqual({ changes: [calendar], conflicts: [["tools.mcp.servers.docs.url", "https://first.invalid/mcp", "https://latest.invalid/mcp"]] }), { timeout: 30_000 });

    // Opened again: the earlier input compared with the latest; the latest kept, nothing left to save.
    await page("docs");
    expect(await address()).toBe("https://latest.invalid/mcp");
    expect(screen.getByRole("button", { name: "Review changes" }).props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByLabelText(/^Server address changed, /));
    expect(screen.getByLabelText("Your edit, https://first.invalid/mcp")).toBeTruthy();
    expect(screen.getByLabelText(`Latest on ${a.name}, https://latest.invalid/mcp`)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Keep latest" }));
    await waitFor(async () => expect(await kept()).toEqual({ changes: [calendar], conflicts: [] }), { timeout: 30_000 });
    expect(screen.getByRole("button", { name: "Review changes" }).props.accessibilityState.disabled).toBe(true);

    // Typed again: reviewed over the latest reading, saved alone, the other draft kept.
    await typed("https://right.invalid/mcp");
    await fireEvent.press(screen.getByRole("button", { name: "Review changes" }));
    await findLabel("Current address, https://latest.invalid/mcp", 60_000);
    expect(screen.getByLabelText("New address, https://right.invalid/mcp")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Save changes" }));
    await findLabel("Unsaved changes, 1 change is still a draft on this device", 60_000);
    await fireEvent.press(screen.getByRole("button", { name: "Continue setup" }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenLastCalledWith(`/settings/host/${a.id}/setup/new?bundle=guided`), { timeout: 30_000 });
    expect(await readFile(tools, "utf8")).toBe(latest.replace("url: https://latest.invalid/mcp", "url: https://right.invalid/mcp"));
    expect(await kept()).toEqual({ changes: [calendar], conflicts: [] });
    expect(JSON.stringify([...records.values, ...secrets.values])).not.toContain(secret);
    await delay(500);
    expect(checks()).toBe(before);
    await writeFile(tools, text);
    await drafts.remove("guided");
  });

  it("keep two Hosts apart: their pages, their states, their credentials, a choice left before it is written", async () => {
    second = await startHost();
    const b = await pairThroughPages(second, "Host B");
    const a = entryAt(first).id;
    const aOrigin = new URL(first.url).origin;
    const bOrigin = new URL(second.url).origin;

    // Host B's page, then Host A's in its place: no Host's facts on the other's page, late or not.
    await open(<HostConnection />, { id: b });
    await find(reached("Host B"));
    const bFingerprint = registry().snapshot().hosts.find((entry) => entry.id === b)!.identity.fingerprint!;
    await reroute(<HostConnection />, { id: a });
    for (let waited = 0; screen.queryByText(reached("Host A")) === null; waited += 25) {
      expect(screen.queryByText(/^Host B · /)).toBeNull();
      expect(waited).toBeLessThan(30_000);
      await act(() => delay(25));
    }
    // Its fingerprint in full is A's, never B's.
    await technical();
    expect(screen.queryByText(bFingerprint)).toBeNull();
    expect(screen.getByText(registry().snapshot().hosts.find((entry) => entry.id === a)!.identity.fingerprint!)).toBeTruthy();
    const credentialsTo = (origin: string) => new Set(sent.filter((request) => request.origin === origin && request.credential !== null).map((request) => request.credential));
    expect(credentialsTo(aOrigin).size).toBe(1);
    expect(credentialsTo(bOrigin).size).toBe(1);
    expect([...credentialsTo(aOrigin)][0]).not.toBe([...credentialsTo(bOrigin)][0]);

    // B managed; A's page opened while another write holds storage, and left before its choice is written.
    await reroute(<HostConnection />, { id: b });
    await find(reached("Host B"));
    const release = records.faults.hold("set");
    const renaming = registry().rename(b, "Host B (lab)");
    await act(() => delay(50));
    await reroute(<HostConnection />, { id: a });
    await reroute(<HostConnection />, { id: b });
    const left = Date.now();
    release();
    await act(() => renaming);
    await act(() => delay(1_500));
    expect(registry().snapshot().selectedId).toBe(b);
    expect(sent.filter((request) => request.origin === aOrigin && request.at >= left)).toEqual([]);
    await find(reached("Host B (lab)"));

    // B's connection page: something typed, B forgotten while storage holds it; A's page in its place.
    mockRouter.replace.mockClear();
    await open(<HostConnection />, { id: b });
    await findLabel(/^Transport, Plain HTTP on this device only\s/);
    await fireEvent.changeText(screen.getByLabelText("Add a route"), "https://typed-for-b.example:8091");
    const forgetting = secrets.faults.hold("delete");
    await fireEvent.press(screen.getByLabelText("Forget this Host…"));
    await fireEvent.press(within(screen.getByTestId("dialog")).getByText("Forget on this device"));
    await reroute(<HostConnection />, { id: a });
    expect(screen.queryByTestId("dialog")).toBeNull();
    expect(screen.getByLabelText("Add a route").props.value).toBe("");
    forgetting();
    await waitFor(() => expect(registry().snapshot().hosts.map((entry) => entry.id)).toEqual([a]), { timeout: 10_000 });
    await find(reached("Host A"));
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
    await open(<HostConnection />, { id: a.id });
    await find(reached("Host A"));

    await first.halt();
    await checkNow();
    await find("Host A · No route answered"); // The page's heading, and the connection in use (C06)
    expect(screen.getByLabelText(/^Connection in use, No route answered\s/)).toBeTruthy();
    await findLabel(/^Identity, Out of date · Matches the saved device\s/);

    // The Overview: the Avatar's state last seen, said not to mean it stopped; never as its state now.
    await open(<HostOverview />, { id: a.id });
    expect(screen.getByLabelText(/^Connection details, No route answered$/)).toBeTruthy();
    const avatar = row(/^Avatar, /);
    expect(avatar).toMatch(/^Avatar, Last seen: (Failed|Stopped)\n/);
    expect(avatar).toContain("this does not mean the Avatar stopped");
    expect(screen.queryByLabelText(/^Avatar, (Failed|Stopped)/)).toBeNull();
    expect(screen.queryByText(/^(Failed|Stopped)$/)).toBeNull();

    await first.resume();
    await open(<HostConnection />, { id: a.id });
    await checkNow();
    await find(reached("Host A"));
    await technical();
    await find(/^Restarted 1× while managed/);

    // The App in the background (a simulated one): supervision pauses, and goes on in the foreground.
    await open(<HostOverview />, { id: a.id });
    await find("Connected");
    await act(() => activity.set(false));
    await findAll("Paused while the App is in the background");
    expect(screen.getByLabelText(/^Connection details, Paused while the App is in the background$/)).toBeTruthy();
    await act(() => activity.set(true));
    await find("Connected");
  });

  it("show the Host refusing this device's credential (401), offering to pair again only once it is removed here", async () => {
    const a = entryAt(first);
    await open(<HostConnection />, { id: a.id });
    await findLabel(/^Access, Management access allowed\s/);
    expect((await first.local("DELETE", `/api/devices/${a.credential.deviceId}`)).status).toBe(200);
    await checkNow();
    await findLabel(/^Access, This device's authorization was rejected\s/);

    // The Overview: the refusal, and pairing again offered once the credential is removed here.
    await open(<HostOverview />, { id: a.id });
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
    // Back to the entry it began with: an invitation.
    await fireEvent.press(screen.getByLabelText("Open invitation"));
  });

  it("call a server error what it is: something answered, with an error, and no version to update", async () => {
    const failing: Server = createServer((_, answer) => answer.writeHead(503).end("unavailable"));
    await new Promise<void>((done) => failing.listen(0, "127.0.0.1", done));
    extra.push({ stop: () => new Promise<void>((done) => failing.close(() => done())) });
    const address = `http://127.0.0.1:${(failing.address() as AddressInfo).port}`;

    await open(<Pair />, { mode: "manual" });
    await fireEvent.changeText(screen.getByLabelText("Device address"), address);
    await fireEvent.changeText(screen.getByLabelText("Pairing code"), "ABCD-EFGH");
    await fireEvent.press(screen.getByLabelText("Review device"));
    await find(`${address.replace("http://", "")} answered with an error`);
    expect(screen.getByText(/no update is needed/)).toBeTruthy();
    expect(screen.queryByText(/Update the Host|Update this App/)).toBeNull();
  });

  describe("waiting paused (Figma KQ): automatic checks stop; a check already under way may still bring the Host's answer", () => {
    /** Paired up to waiting with a Host of its own; its origin and request. */
    async function waitingWith(): Promise<{ readonly host: RunningHost; readonly origin: string; readonly id: string }> {
      const host = await startHost();
      extra.push(host);
      await open(<Pair />, invitationParams(await code(host)));
      await fireEvent.press(await screen.findByLabelText("Request access", {}, { timeout: 30_000 }));
      await find("Waiting for approval");
      return { host, origin: new URL(host.url).origin, id: (await requests(host)).at(-1)!.id };
    }
    const decide = async (host: RunningHost, id: string, decision: "approved" | "rejected") => {
      if (decision === "approved") expect((await host.approve(id)).status).toBe(200);
      else expect((await host.local("POST", `/api/pairing/requests/${encodeURIComponent(id)}/reject`)).status).toBe(200);
    };
    const polls = (origin: string) => sent.filter((request) => request.origin === origin && request.method === "GET" && /^\/api\/pairing\/requests\/[^/]+$/.test(request.path));
    /** This round's request (`id`), the only one on the Host, submitted exactly once: one PUT in
     * all, to its own path, never sent again under the same ID or another (review of ca40f7fd). */
    const askedOnce = async (host: RunningHost, origin: string, id: string) => {
      expect((await requests(host)).map((request) => request.id)).toEqual([id]);
      const submitted = sent.filter((request) => request.origin === origin && request.method === "PUT" && request.path.startsWith("/api/pairing/requests/"));
      expect(submitted.map((request) => request.path)).toEqual([`/api/pairing/requests/${encodeURIComponent(id)}`]);
    };

    it("paused with no check under way: the Host's later decision is read only once resumed, as that same request (review of c553bc68, P3: held, not slept on)", async () => {
      for (const decision of ["rejected", "approved"] as const) {
        const { host, origin, id } = await waitingWith();
        // The round under way held with the Host's real answer, "pending", in hand; paused then;
        // that round let finish, its answer given to the App: no check is under way after it.
        const round = holdPoll(origin, "answer");
        try {
          const answer = await round.reached;
          expect(JSON.parse(answer!.text)).toMatchObject({ state: "pending" });
          await fireEvent.press(screen.getByLabelText("Pause waiting"));
          await find("Waiting paused");
        } finally {
          round.release(); // On a failure's way out too: the held poll never keeps cleanup waiting
        }
        await act(() => round.delivered);
        const after = polls(origin).length;

        // Decided on the Host now: none of this device's checks starts while paused (it would
        // within 2 s otherwise), so the page says only that it is paused.
        await decide(host, id, decision);
        await act(() => delay(5_000));
        expect(polls(origin)).toHaveLength(after);
        expect(screen.getByText("Waiting paused")).toBeTruthy();
        expect(screen.getByText("Paused on this device · Latest result not checked")).toBeTruthy();
        expect(screen.queryByText(/hasn’t replied| is paired$|Request declined/)).toBeNull();

        // Resumed: that same request read, the Host's decision found.
        await fireEvent.press(screen.getByLabelText("Resume waiting"));
        await find(decision === "approved" ? / is paired$/ : "Request declined", 60_000);
        await askedOnce(host, origin, id);
      }
    });

    it("paused while a check is under way: that round may bring the Host's decision, and an approval finishes the same pairing (confirmed and saved), never a new request", async () => {
      for (const decision of ["approved", "rejected"] as const) {
        const { host, origin, id } = await waitingWith();
        // The round's poll held before it reaches the Host (its identity checked already); paused
        // then; decided on the Host; the poll let go, it brings the decision back.
        const round = holdPoll(origin, "request");
        try {
          await round.reached;
          await fireEvent.press(screen.getByLabelText("Pause waiting"));
          await find("Waiting paused");
          await decide(host, id, decision);
        } finally {
          round.release(); // On a failure's way out too: the held poll never keeps cleanup waiting
        }
        await find(decision === "approved" ? / is paired$/ : "Request declined", 60_000); // Without resuming
        await askedOnce(host, origin, id);
        if (decision === "approved") {
          const devices = ((await host.local("GET", "/api/devices")).json as { devices: { confirmed_at: string | null }[] }).devices;
          expect(devices).toHaveLength(1);
          expect(devices[0]!.confirmed_at).not.toBeNull(); // Confirmed by this device, the credential saved
        }
      }
    });
  });
});
