/**
 * Remote access of this computer's Host in its application's own window (review of f1bcea33, K5):
 * the owner, verified on this computer, sees every way in and switches each, over the window's
 * bridge (a stand-in for its native side) and the real store of held changes; not verified, it
 * says so and sends nothing; a change whose answer was lost is read back, never sent again.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Text, View } from "react-native";

import { Button } from "../../src/components/controls/inputs";
import { TextProvider } from "../../src/i18n";
import type { HostWindowBridge, OwnerChange } from "../../src/platform/desktop";
import { runtimeLock } from "../../src/platform/storage/lock";
import type { RemoteAccess, RemoteSetting, RemoteStatus } from "../../src/protocol";
import { HostRemoteScreen, type HostRemoteFrame } from "../../src/screens/settings/hosts/host/access/window/remote/HostRemoteScreen";
import { HeldChanges } from "../../src/services/hosts/host/access/held-changes";
import { ownerPort } from "../../src/services/hosts/host/access/ports";
import { AccessSwitch, type SwitchState } from "../../src/services/hosts/host/access/remote/access-switch";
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

type Applying = { readonly access: RemoteAccess; readonly requestId: string };

/** The window's bridge over a Host that keeps its setting: a change applied there (whatever this
 * side hears of it, `apply`) is what it reads after, and one read back by its request is told as
 * applied (a request it never had: not told). */
function bridgeOf() {
  const rest = nativeRest();
  const host = { access: ACCESS, revision: 1, applied: new Map<string, NonNullable<RemoteSetting["request"]>>() };
  const apply = (change: Applying): RemoteSetting => {
    host.revision += 1;
    host.access = change.access;
    const request = { request_id: change.requestId, state: "applied" as const, revision: host.revision, access: change.access };
    host.applied.set(change.requestId, request);
    return settingOf(host.access, host.revision, request);
  };
  rest.remote.mockImplementation(async (_hostId, request) => ({
    outcome: "done",
    answer: { setting: settingOf(host.access, host.revision, request === null ? null : (host.applied.get(request.id) ?? null)), status: STATUS },
  }));
  rest.changeRemote.mockImplementation(async (_hostId, change) => ({ outcome: "done", answer: apply(change) }));
  return Object.assign(rest, { host, apply });
}

let locks = 0;
/** The page's service over the window's bridge, its changes held in a store of its own. */
function switchOf(of: ReturnType<typeof bridgeOf>, records = new MemoryRecords()): AccessSwitch {
  locks += 1;
  const held = new HeldChanges({ records, lock: runtimeLock(`owner-remote-${locks}`) });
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
      {footer?.status !== undefined ? <Text>{footer.status}</Text> : null}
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
/** The footer's buttons among `labels`, in the tree's order: what is shown, and what keyboard
 * focus follows. */
const buttonOrder = (labels: readonly string[]) => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string).filter((label) => labels.includes(label));


describe("Access on this Mac, in the Host application's own window", () => {
  it("review of 064a3582: each way in is a row with how it stands and its evidence, opening its own page; switched there, verified, sent once", async () => {
    const of = bridgeOf();
    await open(of);
    expect(screen.getByText("Access on this Mac")).toBeTruthy();
    expect(screen.getByText("Use this Mac without pairing. Confirm changes with the usual system verification.")).toBeTruthy();
    expect(screen.getByLabelText("Nearby access, On · This Mac · just now")).toBeTruthy();
    expect(screen.getByLabelText("Automatic remote access, On · This Mac · just now")).toBeTruthy();
    expect(screen.getByLabelText("Relay service, Off · This Mac · just now")).toBeTruthy();
    expect(screen.queryByText("Turn off")).toBeNull(); // No buttons on the list

    // Automatic remote access: its own page (MC4), how it stands as read and as the Host says it,
    // then turned off once verified, the others as read.
    await row("Automatic remote access");
    expect(screen.getByText("Turn off automatic remote access?")).toBeTruthy();
    expect(screen.getByText("The separate public address may stay open. This will not revoke paired devices.")).toBeTruthy();
    expect(screen.getByLabelText("This Mac, Automatic remote access · On\nLocal setting · Read just now")).toBeTruthy();
    expect(screen.getAllByLabelText(/^From outside its network, Routes published · not verified from outside\s+Route: https:\/\/203\.0\.113\.10:8092/).length).toBe(1); // The Host's word, its own fact
    expect(screen.getByLabelText("System verification, Confirm this change on your Mac\nNo pairing or new account is needed.")).toBeTruthy();
    expect(screen.getAllByLabelText("Turn off and verify")[0]!.props.accessibilityState).not.toMatchObject({ disabled: true });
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
    expect(buttonOrder(["Cancel", "Turn on and verify"])).toEqual(["Cancel", "Turn on and verify"]); // Opening a way in: Cancel first
    await pressAt("Turn on and verify");
    expect(of.verify).toHaveBeenCalledTimes(1);
    expect(of.changeRemote).not.toHaveBeenCalled();
    // MExpired: nothing assumed changed; the setting as last confirmed.
    expect(screen.getByText("Verify again on this Mac")).toBeTruthy();
    expect(screen.getByText("The system verification was canceled before this change was confirmed. No setting is assumed to have changed.")).toBeTruthy();
    expect(screen.getByLabelText("Relay service, Last confirmed · Off\nThis Mac · just now")).toBeTruthy();

    await pressAt("Review change"); // Its own page again, the refusal said there
    expect(screen.getByText("Turn on relay service?")).toBeTruthy();
    expect(screen.getByText("The verification was canceled: nothing was changed.")).toBeTruthy();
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

  it.each(["on", "off", "failed"] as const)(
    "review of d828e41e, P2: a reading begun before a change, its answer late, is shown as read before it, nothing offered over it; the reading after it (%s) is said as it is",
    async (outcome) => {
      const of = bridgeOf();
      of.host.access = { nearby: false, outside: true, relay: false };
      const remote = switchOf(of);
      type Answer = Awaited<ReturnType<typeof of.remote>>;
      const lost = { outcome: "unknown" } as Answer;
      let release = (_answer: Answer) => undefined as void;
      let releaseAfter = (_answer: Answer) => undefined as void;
      try {
        await open(of, jest.fn(), remote);
        const reads = of.remote.mock.calls.length;
        of.remote.mockImplementationOnce(() => new Promise<Answer>((done) => (release = done))).mockImplementationOnce(() => new Promise<Answer>((done) => (releaseAfter = done)));
        await act(async () => {
          void remote.load(); // Begun before the change: its answer held
          await settle();
        });
        await row("Nearby access");
        await pressAt("Turn on and verify");
        expect(of.changeRemote).toHaveBeenCalledTimes(1);

        // The answer of the reading begun before, nearby off, after the change applied; the
        // reading after it under way.
        await act(async () => {
          release({ outcome: "done", answer: { setting: settingOf({ nearby: false, outside: true, relay: false }, 1), status: STATUS } } as Answer);
          await settle();
        });
        expect(of.remote.mock.calls.length).toBe(reads + 2);
        expect(screen.queryByLabelText("Nearby access, Off · This Mac · just now")).toBeNull(); // Never as current
        await row("Nearby access");
        expect(screen.getAllByLabelText("Turn on and verify")[0]!.props.accessibilityState).toMatchObject({ disabled: true }); // Nothing over the old value
        await pressAt("Cancel");
        expect(screen.getByLabelText("Nearby access, Last read · Off · This Mac · just now · not confirmed now")).toBeTruthy();
        expect(screen.getByText("Studio Mac confirmed: Nearby access on. What's shown was read before this change: not confirmed since.")).toBeTruthy();
        expect(screen.getByText("Reading Studio Mac again…")).toBeTruthy();

        await act(async () => {
          if (outcome === "failed") releaseAfter(lost);
          else {
            of.host.access = { nearby: outcome === "on", outside: true, relay: false };
            of.host.revision = outcome === "on" ? 2 : 3;
            releaseAfter({ outcome: "done", answer: { setting: settingOf(of.host.access, of.host.revision), status: STATUS } } as Answer);
          }
          await settle();
        });
        expect(screen.queryByText("Reading Studio Mac again…")).toBeNull();
        if (outcome === "on") {
          expect(screen.getByText("Studio Mac confirmed: Nearby access on.")).toBeTruthy();
          expect(screen.getByLabelText("Nearby access, On · This Mac · just now")).toBeTruthy();
          await row("Nearby access");
          expect(screen.getAllByLabelText("Turn off and verify")[0]!.props.accessibilityState).not.toMatchObject({ disabled: true });
        } else if (outcome === "off") {
          expect(screen.getByText("Studio Mac confirmed: Nearby access on. A reading after it found it off (just now).")).toBeTruthy();
          expect(screen.getByLabelText("Nearby access, Off · This Mac · just now")).toBeTruthy();
          await row("Nearby access");
          expect(screen.getAllByLabelText("Turn on and verify")[0]!.props.accessibilityState).not.toMatchObject({ disabled: true });
          await pressAt("Cancel");

          // Review of 093712bd, P3: a reading failing next, the reading after the change is said
          // as what it found then, never as how it stands now; nothing offered over it.
          of.remote.mockImplementationOnce(async () => lost);
          await act(async () => {
            await remote.load();
            await settle();
          });
          // MOffLast: not answering; each part as last read, now unknown; nothing changeable.
          expect(screen.getByText("Can't reach the service on this Mac")).toBeTruthy();
          expect(screen.getByText("Studio Mac confirmed: Nearby access on. A reading after it found it off (just now).")).toBeTruthy();
          expect(screen.queryByText(/ now\.$|现在已/)).toBeNull();
          expect(screen.getByLabelText("Nearby access, Last read · Off · Now unknown\nThis Mac · Read just now")).toBeTruthy();
          expect(screen.getAllByLabelText("Change access settings")[0]!.props.accessibilityState).toMatchObject({ disabled: true });
        } else {
          // Not answering (MOffLast): the reading before the change as last read, still never as
          // since; no part's page to change it from.
          expect(screen.getByText("Can't reach the service on this Mac")).toBeTruthy();
          expect(screen.getByText("Studio Mac confirmed: Nearby access on. What's shown was read before this change: not confirmed since.")).toBeTruthy();
          expect(screen.getByLabelText("Nearby access, Last read · Off · Now unknown\nThis Mac · Read just now")).toBeTruthy();
          expect(screen.getAllByLabelText("Change access settings")[0]!.props.accessibilityState).toMatchObject({ disabled: true });
          expect(screen.queryByLabelText("Turn on and verify")).toBeNull();
        }
        expect(of.changeRemote).toHaveBeenCalledTimes(1); // Sent once, never again to set the page right
      } finally {
        release(lost);
        releaseAfter(lost);
      }
    },
  );

  it.each(["failed", "not_verified"] as const)(
    "review of d828e41e, P2: a change read back, its answer coming after a newer reading %s: the change applied, the newer reading's word kept; a new reading answering brings it current",
    async (outcome) => {
      const of = bridgeOf();
      of.changeRemote.mockImplementation(async (_hostId, change) => {
        of.apply(change); // Applied there, its answer lost
        return { outcome: "unknown" };
      });
      const remote = switchOf(of);
      type Answer = Awaited<ReturnType<typeof of.remote>>;
      const real = of.remote.getMockImplementation()!;
      let release = (_answer: Answer) => undefined as void;
      try {
        await open(of, jest.fn(), remote);
        await row("Automatic remote access");
        await pressAt("Turn off and verify");
        expect(screen.getByText(/^Do not assume Automatic remote access is off/)).toBeTruthy();

        // The read-back held; a reading begun after it answers first, failing.
        of.remote.mockImplementationOnce(() => new Promise<Answer>((done) => (release = done))).mockImplementationOnce(async () => ({ outcome: outcome === "failed" ? "unknown" : "not_verified" }) as Answer);
        await pressAt("Check original change");
        await act(async () => {
          await remote.load();
          await settle();
        });
        const read = of.remote.mock.calls.length;

        // The read-back's answer: the change applied, its record let go; the newer failure stays.
        const request = of.remote.mock.calls.at(-2)![1];
        expect(request).toMatchObject({ id: "cmVxdWVzdC0wMDAwMDAw01", baseRevision: 1 });
        const answer = await real(HOST, request);
        await act(async () => {
          release(answer);
          await settle();
        });
        expect(screen.getByText("Studio Mac confirmed: Automatic remote access off.")).toBeTruthy();
        expect(remote.snapshot()).toMatchObject({ stale: true, read: outcome });
        if (outcome === "failed") {
          expect(screen.getByText("Can't reach the service on this Mac")).toBeTruthy();
          expect(screen.getByLabelText("Automatic remote access, Last read · Off · Now unknown\nThis Mac · Read just now")).toBeTruthy(); // As the read-back found it, not current
          expect(screen.getAllByLabelText("Change access settings")[0]!.props.accessibilityState).toMatchObject({ disabled: true });
        } else {
          // Review of 093712bd, P3: not readable now, verify to read again; never "nothing was sent".
          expect(screen.getByText("Whoever is at this computer isn't verified now, so Studio Mac can't be read: shown as last read just now, not current. Verify to read it again.")).toBeTruthy();
          expect(screen.queryByText(/nothing was sent/)).toBeNull();
          expect(screen.getAllByLabelText("Verify").length).toBeGreaterThan(0);
        }
        if (outcome === "not_verified") {
          expect(screen.getByLabelText("Automatic remote access, Last read · Off · This Mac · just now · not confirmed now")).toBeTruthy(); // As the read-back found it, not current
          await row("Automatic remote access");
          expect(screen.getAllByLabelText("Turn on and verify")[0]!.props.accessibilityState).toMatchObject({ disabled: true });
          await pressAt("Cancel");
        }

        // A new reading answering: current again.
        await act(async () => {
          await remote.load();
          await settle();
        });
        expect(of.remote.mock.calls.length).toBe(read + 1);
        expect(remote.snapshot()).toMatchObject({ stale: false, read: "ready" });
        expect(screen.getByLabelText("Automatic remote access, Off · This Mac · just now")).toBeTruthy();
        expect(of.changeRemote).toHaveBeenCalledTimes(1); // Sent once; read back by its request only
        expect(of.remote.mock.calls.filter((call) => call[1] !== null)).toHaveLength(1);
      } finally {
        release({ outcome: "unknown" } as Answer);
      }
    },
  );

  it.each(["failed", "not_verified"] as const)(
    "review of 093712bd, P2: a reading begun before the change is read back, answering after the read-back %s: never current over it; the change still not known, read back again later, never sent again",
    async (outcome) => {
      const of = bridgeOf();
      of.changeRemote.mockImplementation(async (_hostId, change) => {
        of.apply(change); // Applied there, its answer lost
        return { outcome: "unknown" };
      });
      const records = new MemoryRecords();
      const remote = switchOf(of, records);
      const kept = () => new HeldChanges({ records, lock: runtimeLock(`owner-remote-kept-${outcome}`) }).scope("owner").list();
      type Answer = Awaited<ReturnType<typeof of.remote>>;
      let release = (_answer: Answer) => undefined as void;
      try {
        await open(of, jest.fn(), remote);
        await row("Automatic remote access");
        await pressAt("Turn off and verify");
        expect(screen.getByText(/^Do not assume Automatic remote access is off/)).toBeTruthy();

        // A reading begun now, held; the read-back begun after it answers first, failing.
        of.remote.mockImplementationOnce(() => new Promise<Answer>((done) => (release = done))).mockImplementationOnce(async () => ({ outcome: outcome === "failed" ? "unknown" : "not_verified" }) as Answer);
        let under: Promise<void> = Promise.resolve();
        await act(async () => {
          under = remote.load();
          await settle();
        });
        await pressAt("Check original change");
        expect(of.remote.mock.calls.at(-1)![1]).toMatchObject({ id: "cmVxdWVzdC0wMDAwMDAw01" });

        // The older reading's answer, the setting as it was before the change (revision 1).
        await act(async () => {
          release({ outcome: "done", answer: { setting: settingOf(ACCESS, 1), status: STATUS } } as Answer);
          await under;
          await settle();
        });
        if (outcome === "not_verified") {
          expect(screen.getAllByLabelText("Verify").length).toBeGreaterThan(0);
          expect(screen.getByText("Whoever is at this computer isn't verified now, so Studio Mac can't be read: shown as last read just now, not current. Verify to read it again.")).toBeTruthy();
        } else {
          expect(screen.getByText("Can't reach the service on this Mac")).toBeTruthy();
        }
        expect(remote.snapshot()).toMatchObject({ stale: true, read: outcome });
        expect(screen.queryByLabelText("Automatic remote access, On · This Mac · just now")).toBeNull(); // Never current
        expect(screen.getByText(/^Do not assume Automatic remote access is off/)).toBeTruthy(); // Still not known
        expect(screen.getAllByLabelText("Check original change").length).toBeGreaterThan(0);
        expect(await kept()).toHaveLength(1); // Its record kept

        // Read back again, now answering: applied; a reading after brings it current.
        await pressAt("Check original change");
        expect(screen.getByText("Studio Mac confirmed: Automatic remote access off.")).toBeTruthy();
        await act(async () => {
          await remote.load();
          await settle();
        });
        expect(remote.snapshot()).toMatchObject({ stale: false, read: "ready" });
        expect(await kept()).toEqual([]); // Let go once read back as applied
        expect(of.changeRemote).toHaveBeenCalledTimes(1); // Never sent again
      } finally {
        release({ outcome: "unknown" } as Answer);
      }
    },
  );

  it("review of 064a3582, L4: a part that is off says whether that is current or as last read, with this device's reading of the setting; a reading failing since (MOffLast): each as last read, now unknown, nothing changeable until read again", async () => {
    const of = bridgeOf();
    of.host.access = { nearby: false, outside: false, relay: false };
    const remote = switchOf(of);
    await open(of, jest.fn(), remote);
    expect(screen.getAllByText("Off · This Mac · just now")).toHaveLength(3);

    // The Host stops answering: each off is as last read, with when; none said off now.
    const real = of.remote.getMockImplementation()!;
    of.remote.mockImplementation(async () => ({ outcome: "unknown" }));
    await act(() => remote.load());
    expect(screen.getByText("Can't reach the service on this Mac")).toBeTruthy();
    expect(screen.getByText("These saved readings may be out of date. Try again to see the current settings.")).toBeTruthy();
    expect(screen.queryByText("Off · This Mac · just now")).toBeNull();
    for (const part of ["Nearby access", "Automatic remote access", "Relay service"]) {
      expect(screen.getByLabelText(`${part}, Last read · Off · Now unknown\nThis Mac · Read just now`)).toBeTruthy();
    }
    expect(screen.getByText("Refresh these settings before you make a change.")).toBeTruthy();
    expect(screen.getAllByLabelText("Change access settings")[0]!.props.accessibilityState).toMatchObject({ disabled: true });
    await pressAt("Change access settings"); // Disabled: no page, nothing sent
    expect(screen.queryByText(/^Turn (on|off) /)).toBeNull();
    expect(of.changeRemote).not.toHaveBeenCalled();

    // Refresh status reads again: answering, current again.
    of.remote.mockImplementation(real);
    const reads = of.remote.mock.calls.length;
    await pressAt("Refresh status");
    expect(of.remote.mock.calls.length).toBe(reads + 1);
    expect(screen.getAllByText("Off · This Mac · just now")).toHaveLength(3);
    expect(screen.queryByText("Can't reach the service on this Mac")).toBeNull();
  });

  it("MCheck: the first reading under way is said, its busy action never a way to do anything; read, the list", async () => {
    const of = bridgeOf();
    type Answer = Awaited<ReturnType<typeof of.remote>>;
    const real = of.remote.getMockImplementation()!;
    let release = (_answer: Answer) => undefined as void;
    of.remote.mockImplementationOnce((hostId, request) => new Promise<Answer>((done) => (release = done)).then(() => real(hostId, request)));
    try {
      await open(of);
      expect(screen.getByText("Checking access on this Mac")).toBeTruthy();
      expect(screen.getByText("Reading local settings. This computer doesn't need to pair with itself.")).toBeTruthy();
      expect(screen.getAllByLabelText("Reading settings…").length).toBeGreaterThan(0);
      expect(screen.queryByText("Nearby access")).toBeNull();
      await act(async () => {
        release({ outcome: "unknown" } as Answer);
        await settle();
      });
      expect(screen.getByLabelText("Nearby access, On · This Mac · just now")).toBeTruthy();
    } finally {
      release({ outcome: "unknown" } as Answer);
    }
  });

  it("MExpired: a change refused as whoever is here is no longer verified: nothing sent or assumed changed; Back to access returns to the list, Review change to the part's page", async () => {
    const of = bridgeOf();
    of.session.mockResolvedValue({ state: "not_verified" } as never);
    of.verify.mockResolvedValue("not_verified");
    await open(of);
    await row("Nearby access");
    await pressAt("Turn off and verify");
    expect(of.verify).toHaveBeenCalledTimes(1);
    expect(of.changeRemote).not.toHaveBeenCalled();
    expect(screen.getByText("Verify again on this Mac")).toBeTruthy();
    expect(screen.getByText("The system verification expired before this change was confirmed. No setting is assumed to have changed.")).toBeTruthy();
    expect(screen.getByLabelText("Nearby access, Last confirmed · On\nThis Mac · just now")).toBeTruthy();

    await pressAt("Back to access");
    expect(screen.getByText("Access on this Mac")).toBeTruthy();
    expect(screen.getByLabelText("Nearby access, On · This Mac · just now")).toBeTruthy();
    expect(of.changeRemote).not.toHaveBeenCalled();

    await row("Nearby access");
    await pressAt("Turn off and verify");
    await pressAt("Review change");
    expect(screen.getByText("Turn off nearby access?")).toBeTruthy();
    expect(of.changeRemote).not.toHaveBeenCalled(); // Reviewing sends nothing
    await pressAt("Cancel");
    expect(screen.getByText("Access on this Mac")).toBeTruthy();
    expect(of.changeRemote).not.toHaveBeenCalled();
  });
});

describe("the heading's status mark on Access on this Mac (review of fcbc9198)", () => {
  const view = settingOf(ACCESS, 1).setting;
  const base: SwitchState = { setting: view, status: STATUS, readAt: NOW - 1000, stale: false, readOrder: 2, read: "ready", change: { step: "idle" } };
  const held = { kind: "remote" as const, hostId: HOST, requestId: "cmVxdWVzdC0wMDAwMDAwMQ", access: ACCESS, what: "outside" as const, baseRevision: 1 };
  const frame = ({ footer, children }: HostRemoteFrame): ReactNode => (
    <View>
      {children}
      {(footer?.actions ?? []).map((action) => (
        <Button key={action.label} {...action} />
      ))}
    </View>
  );
  const shown = (state: SwitchState) => (
    <TextProvider language="en" system="en">
      <HostRemoteScreen state={state} actions={{ load: async () => undefined, set: async () => undefined, checkOriginal: async () => undefined }} host="Studio Mac" now={NOW} onVerify={jest.fn()} frame={frame} />
    </TextProvider>
  );
  const marks = () => screen.queryAllByTestId(/^activity:/, { includeHiddenElements: true }).map((one) => String(one.props.testID).slice("activity:".length));

  it.each([
    ["read, nothing under way: no mark", base, []],
    ["the first reading", { ...base, setting: null, status: null, readAt: null, readOrder: 0, read: "loading" }, ["read"]],
    ["no answer to the first reading", { ...base, setting: null, status: null, readAt: null, readOrder: 0, read: "failed" }, ["failed"]],
    ["waiting for whoever is here to verify", { ...base, change: { step: "verifying", what: "outside", on: false } }, ["wait"]],
    ["the change being sent", { ...base, change: { step: "sending", what: "outside", on: false } }, ["run"]],
    ["applied, a reading since still to come", { ...base, readOrder: 1, change: { step: "done", what: "outside", on: false, after: 2 } }, ["read"]],
    ["applied and read since: followed by itself, nothing to do", { ...base, readOrder: 3, change: { step: "done", what: "outside", on: false, after: 2 } }, []],
    ["its result not known", { ...base, change: { step: "unknown", held, checking: false, unread: false } }, ["unknown"]],
    ["its result read back now", { ...base, change: { step: "unknown", held, checking: true, unread: false } }, ["read"]],
    ["readings failing since", { ...base, stale: true, read: "failed" }, ["failed"]],
  ] as const)("%s", async (_, state, expected) => {
    await render(shown(state as SwitchState));
    expect(marks()).toEqual(expected);
    // Checking by hand only where the result is not known: never while it is followed.
    expect(screen.queryAllByRole("button", { name: /^(Check original change|Reading the change)/ }).length > 0).toBe(state.change.step === "unknown");
  });
});
