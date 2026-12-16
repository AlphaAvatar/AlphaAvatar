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
  return new AccessSwitch(port, () => HOST, { clock: { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined }, newRequest: () => `cmVxdWVzdC0wMDAwMDAw${String((requests += 1)).padStart(2, "0")}` });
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

async function open(of: ReturnType<typeof bridgeOf>, onVerify = jest.fn()) {
  await render(
    <TextProvider language="en" system="en">
      <Page remote={switchOf(of)} onVerify={onVerify} />
    </TextProvider>,
  );
  await act(() => settle());
  return onVerify;
}

const pressAt = async (label: string, index = 0) => {
  await fireEvent.press(screen.getAllByLabelText(label)[index]!);
  await act(() => settle());
};

describe("Remote access in the Host application's own window", () => {
  it("every way in is seen, and each switched there: asked first, the whole access sent once through the bridge, confirmed", async () => {
    const of = bridgeOf();
    await open(of);
    expect(screen.getByText("From outside its network")).toBeTruthy();
    expect(screen.getByText("Devices on this network")).toBeTruthy();
    expect(screen.getByText("Encrypted relay")).toBeTruthy();
    expect(screen.getByText('On · announced as "Studio Mac"')).toBeTruthy();
    expect(screen.getByText("Routes published · not verified from outside")).toBeTruthy();

    // From outside, turned off: asked, then sent once, the other parts as read.
    await pressAt("Turn off", 0);
    expect(screen.getByText("Stop access from outside?")).toBeTruthy();
    expect(of.changeRemote).not.toHaveBeenCalled();
    await pressAt("Stop");
    expect(of.changeRemote).toHaveBeenCalledTimes(1);
    expect(of.changeRemote.mock.calls[0]![1]).toMatchObject({ access: { nearby: true, outside: false, relay: false }, baseRevision: 1 });
    expect(screen.getByText("Studio Mac confirmed: remote access off.")).toBeTruthy();

    // Devices on this network, turned off from here too: no second device, no command line.
    await pressAt("Turn off", 0);
    await pressAt("Stop");
    expect(of.changeRemote).toHaveBeenCalledTimes(2);
  });

  it("not verified on this computer: said so, nothing read or sent, and Verify goes to the window's verification", async () => {
    const of = bridgeOf();
    of.remote.mockImplementation(async () => ({ outcome: "not_verified" }) as OwnerChange<never>);
    const onVerify = await open(of);
    expect(screen.getByText("Verify on this computer first")).toBeTruthy();
    expect(screen.queryByText("Turn off")).toBeNull();
    await pressAt("Verify");
    expect(onVerify).toHaveBeenCalledTimes(1);
    expect(of.changeRemote).not.toHaveBeenCalled();
  });

  it("a change whose answer was lost is read back by its request through the bridge, never sent again", async () => {
    const of = bridgeOf();
    of.changeRemote.mockImplementation(async () => ({ outcome: "unknown" }));
    await open(of);
    await pressAt("Turn off", 0);
    await pressAt("Stop");
    expect(screen.getByText(/^Do not assume remote access is off/)).toBeTruthy();

    await pressAt("Check original change");
    expect(of.changeRemote).toHaveBeenCalledTimes(1);
    expect(of.remote.mock.calls.at(-1)![1]).toMatchObject({ id: "cmVxdWVzdC0wMDAwMDAw01", baseRevision: 1 });
    expect(screen.getByText("Studio Mac confirmed: remote access off.")).toBeTruthy();
  });
});
