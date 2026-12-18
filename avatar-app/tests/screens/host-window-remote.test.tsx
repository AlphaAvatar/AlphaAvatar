/**
 * Remote access of this computer's Host in its application's own window (review of f1bcea33, K5):
 * the owner, verified on this computer, sees every way in and switches each, over the window's
 * bridge (a stand-in for its native side) and the real store of held changes; not verified, it
 * says so and sends nothing; a change whose answer was lost is read back, never sent again.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { View } from "react-native";

import { Button } from "../../src/components/controls/inputs";
import { TextProvider } from "../../src/i18n";
import type { HostWindowBridge, OwnerChange } from "../../src/platform/desktop";
import { runtimeLock } from "../../src/platform/storage/lock";
import type { RemoteAccess, RemoteSetting, RemoteStatus } from "../../src/protocol";
import { HostRemoteScreen, type HostRemoteFrame } from "../../src/screens/settings/hosts/host/access/window/remote/HostRemoteScreen";
import { HeldChanges } from "../../src/services/access/held-changes";
import { ownerPort } from "../../src/services/access/ports";
import { AccessSwitch } from "../../src/services/access/remote/access-switch";
import { settle } from "../support/clock";
import { HOST_INFO, nativeRest } from "../support/host-bridge";
import { NOW } from "../support/screens";
import { MemoryRecords } from "../support/stores";

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/host-window/remote", useGlobalSearchParams: () => ({}), useLocalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

const HOST = HOST_INFO.hostId!;
const ACCESS: RemoteAccess = { nearby: true, outside: true, relay: false };

const settingOf = (access: RemoteAccess, revision: number, request: RemoteSetting["request"] = null): RemoteSetting => ({
  host_id: HOST,
  setting: { ...access, revision, request_id: null, changed_at: null },
  request,
});
const STATUS: RemoteStatus = {
  host_id: HOST,
  state: "candidate",
  revision: 1,
  reason: null,
  routes: ["https://203.0.113.10:8092"],
  entries: [],
  facts: [],
  mappings: [],
  checked_at: new Date(NOW - 60_000).toISOString(),
  problem: null,
  nearby: { state: "announced", reason: null, name: "Studio Mac", at: new Date(NOW - 60_000).toISOString() },
  relay: { state: "off", service: null, route: null, problem: null, at: null, published_at: null, publish_problem: null },
};

function bridgeOf() {
  const rest = nativeRest();
  rest.remote.mockImplementation(async (_hostId, request) => ({
    outcome: "done",
    answer: { setting: settingOf(ACCESS, 1, request === null ? null : { request_id: request.id, state: "applied", revision: 2, access: { ...ACCESS, outside: false } }), status: STATUS },
  }));
  rest.changeRemote.mockImplementation(async (_hostId, change) => ({ outcome: "done", answer: settingOf(change.access, change.baseRevision + 1, { request_id: change.requestId, state: "applied", revision: change.baseRevision + 1, access: change.access }) }));
  return rest;
}

let locks = 0;
/** The page's service over the window's bridge, its changes held in a store of its own. */
function switchOf(of: ReturnType<typeof bridgeOf>): AccessSwitch {
  locks += 1;
  const held = new HeldChanges({ records: new MemoryRecords(), lock: runtimeLock(`owner-remote-${locks}`) });
  let requests = 0;
  const port = ownerPort(of as unknown as HostWindowBridge, held.scope("owner"));
  // As the window's route has it: a change verifies first unless a verification lasts already.
  const verify = async () => ((await of.session()).state === "verified" ? ("verified" as const) : of.verify());
  return new AccessSwitch(port, () => HOST, { clock: { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined }, newRequest: () => `cmVxdWVzdC0wMDAwMDAw${String((requests += 1)).padStart(2, "0")}`, verify });
}

function Page({ remote, onVerify }: { readonly remote: AccessSwitch; readonly onVerify: () => void }) {
  const state = useSyncExternalStore(remote.subscribe, remote.snapshot, remote.snapshot);
  useEffect(() => remote.watch(), [remote]);
  const frame = ({ footer, children }: HostRemoteFrame): ReactNode => (
    <View>
      {children}
      {(footer?.actions ?? []).map((action) => (
        <Button key={action.label} {...action} />
      ))}
    </View>
  );
  return <HostRemoteScreen state={state} actions={remote} host="Studio Mac" now={NOW} onVerify={onVerify} frame={frame} />;
}

async function open(of: ReturnType<typeof bridgeOf>, onVerify = jest.fn(), remote = switchOf(of)) {
  await render(
    <TextProvider language="en" system="en">
      <Page remote={remote} onVerify={onVerify} />
    </TextProvider>,
  );
  await act(() => settle());
  return onVerify;
}

const pressAt = async (label: string, index = 0) => {
  await fireEvent.press(screen.getAllByLabelText(label)[index]!);
  await act(() => settle());
};

const row = async (label: string) => {
  await fireEvent.press(screen.getByText(label));
  await act(() => settle());
};

describe("Access on this Mac, in the Host application's own window", () => {
  it("review of 064a3582: each way in is a row with how it stands and its evidence, opening its own page; switched there, verified, sent once", async () => {
    const of = bridgeOf();
    await open(of);
    expect(screen.getByText("Access on this Mac")).toBeTruthy();
    expect(screen.getByText('On · announced as "Studio Mac" · Read by this device · just now')).toBeTruthy();
    expect(screen.getByText("Routes published · not verified from outside · Read by this device · just now")).toBeTruthy();
    expect(screen.getByText("Off · Confirmed by Studio Mac · just now")).toBeTruthy(); // The relay service
    expect(screen.queryByText("Turn off")).toBeNull(); // No buttons on the list

    // Automatic remote access: its own page, then turned off once verified, the others as read.
    await row("Automatic remote access");
    expect(screen.getByText("Turn off automatic remote access?")).toBeTruthy();
    expect(screen.getByText("Confirm this change on your Mac")).toBeTruthy();
    expect(of.changeRemote).not.toHaveBeenCalled();
    await pressAt("Turn off and verify");
    expect(of.changeRemote).toHaveBeenCalledTimes(1);
    expect(of.changeRemote.mock.calls[0]![1]).toMatchObject({ access: { nearby: true, outside: false, relay: false }, baseRevision: 1 });
    expect(screen.getByText("Studio Mac confirmed: Automatic remote access off.")).toBeTruthy();
    expect(of.verify).not.toHaveBeenCalled(); // A verification lasted already

    // Nearby access, turned off from here too: no second device, no command line; Cancel sends nothing.
    await row("Nearby access");
    await pressAt("Cancel");
    expect(of.changeRemote).toHaveBeenCalledTimes(1);
    await row("Nearby access");
    await pressAt("Turn off and verify");
    expect(of.changeRemote).toHaveBeenCalledTimes(2);
  });

  it("review of 064a3582: no verification lasting, the system verifies first; canceled, nothing is written or sent", async () => {
    const of = bridgeOf();
    of.session.mockResolvedValue({ state: "not_verified" } as never);
    of.verify.mockResolvedValueOnce("canceled");
    await open(of);
    await row("Relay service");
    expect(screen.getByText("Turn on relay service?")).toBeTruthy();
    await pressAt("Turn on and verify");
    expect(of.verify).toHaveBeenCalledTimes(1);
    expect(of.changeRemote).not.toHaveBeenCalled();
    expect(screen.getByText("The verification was canceled: nothing was changed.")).toBeTruthy();

    await row("Relay service");
    await pressAt("Turn on and verify"); // Verified this time
    expect(of.verify).toHaveBeenCalledTimes(2);
    expect(of.changeRemote).toHaveBeenCalledTimes(1);
    expect(of.changeRemote.mock.calls[0]![1]).toMatchObject({ access: { nearby: true, outside: true, relay: true } });
  });

  it("not verified on this computer: said so, nothing read or sent, and Verify goes to the window's verification", async () => {
    const of = bridgeOf();
    of.remote.mockImplementation(async () => ({ outcome: "not_verified" }) as OwnerChange<never>);
    const onVerify = await open(of);
    expect(screen.getByText("Verify on this Mac first")).toBeTruthy();
    expect(screen.queryByText("Nearby access")).toBeNull();
    await pressAt("Verify");
    expect(onVerify).toHaveBeenCalledTimes(1);
    expect(of.changeRemote).not.toHaveBeenCalled();
  });

  it("review of 329a18af, P2: a reading begun before a change, its answer late, is never what is shown since; a reading begun after it is", async () => {
    const of = bridgeOf();
    const remote = switchOf(of);
    type Answer = Awaited<ReturnType<typeof of.remote>>;
    let release = (_answer: Answer) => undefined as void;
    try {
      await open(of, jest.fn(), remote);
      const reads = of.remote.mock.calls.length;
      of.remote.mockImplementationOnce(() => new Promise<Answer>((done) => (release = done)));
      await act(async () => {
        void remote.load(); // Begun before the change: its answer held
        await settle();
      });
      await row("Nearby access");
      await pressAt("Turn off and verify");
      expect(of.changeRemote).toHaveBeenCalledTimes(1);
      expect(remote.snapshot().change).toMatchObject({ step: "done", what: "nearby", on: false });

      // Its answer, nearby still on as read before the change, arrives late: a reading is begun
      // after the change, and what it reads is what is shown.
      await act(async () => {
        release({ outcome: "done", answer: { setting: settingOf(ACCESS, 1), status: STATUS } } as Answer);
        await settle();
      });
      expect(of.remote.mock.calls.length).toBe(reads + 2);
      const { change, readOrder, setting } = remote.snapshot();
      expect(change.step === "done" && readOrder > change.after).toBe(true);
      expect(setting).toMatchObject({ nearby: true }); // As the bridge's reading after it answers here
      expect(of.changeRemote).toHaveBeenCalledTimes(1);
    } finally {
      release({ outcome: "unknown" } as Answer);
    }
  });

  it("a change whose answer was lost is read back by its request through the bridge, never sent again", async () => {
    const of = bridgeOf();
    of.changeRemote.mockImplementation(async () => ({ outcome: "unknown" }));
    await open(of);
    await row("Automatic remote access");
    await pressAt("Turn off and verify");
    expect(screen.getByText(/^Do not assume Automatic remote access is off/)).toBeTruthy();

    await pressAt("Check original change");
    expect(of.changeRemote).toHaveBeenCalledTimes(1);
    expect(of.remote.mock.calls.at(-1)![1]).toMatchObject({ id: "cmVxdWVzdC0wMDAwMDAw01", baseRevision: 1 });
    expect(screen.getByText("Studio Mac confirmed: Automatic remote access off.")).toBeTruthy();
  });

  it("review of 064a3582, L4: a part that is off says whether that is current or as last read, with this device's reading of the setting", async () => {
    const of = bridgeOf();
    const off: RemoteAccess = { nearby: false, outside: false, relay: false };
    of.remote.mockImplementation(async () => ({ outcome: "done", answer: { setting: settingOf(off, 3), status: { ...STATUS, state: "off", routes: [], nearby: { state: "off", reason: null, name: null, at: null } } } }));
    const remote = switchOf(of);
    await open(of, jest.fn(), remote);
    expect(screen.getAllByText("Off · Confirmed by Studio Mac · just now")).toHaveLength(3);

    // The Host stops answering: each off is as last read, with when; none said off now.
    of.remote.mockImplementation(async () => ({ outcome: "unknown" }));
    await act(() => remote.load());
    expect(screen.queryByText("Off · Confirmed by Studio Mac · just now")).toBeNull();
    expect(screen.getAllByText("As last read · Off · Last confirmed by Studio Mac just now · not confirmed now")).toHaveLength(3);

    // A setting's own page says it in full.
    await row("Relay service");
    expect(screen.getByText("As last read · Off")).toBeTruthy();
    expect(screen.getByText("Last confirmed by Studio Mac just now · not confirmed now")).toBeTruthy();
  });
});
