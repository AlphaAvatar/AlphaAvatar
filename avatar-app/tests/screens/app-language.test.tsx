/**
 * The interface language with the real router, the root's language provider and a runtime over
 * stand-in storage and Hosts: chosen on its page, shown at once in place, saved on this device and
 * restored by the next start; following the system, the system's (Chinese: Simplified Chinese;
 * any other: English), read again when the App becomes active. A change renders the pages again
 * and starts nothing again: entered text, a pairing waiting for approval, the runtime and its
 * transport stay as they were.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Slot } from "expo-router";
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";
import { AppState } from "react-native";

import { InterfaceLanguage } from "../../src/app/_layout";
import Start from "../../src/app/index";
import Interaction from "../../src/app/interaction";
import Pair from "../../src/app/pair";
import HostOverview from "../../src/app/settings/host/[id]/index";
import Hosts from "../../src/app/settings/hosts";
import Settings from "../../src/app/settings/index";
import Preferences from "../../src/app/settings/preferences/index";
import Language from "../../src/app/settings/preferences/language";
import Welcome from "../../src/app/welcome";
import Workbench from "../../src/app/workbench";
import { NavigationFlows } from "../../src/components/shell/navigation";
import { runtimeLock } from "../../src/platform/storage/lock";
import { AppServicesProvider } from "../../src/services/react";
import { AppRuntime } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeHost, FakeNetwork, counterKey, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
const mockSystem: { tags: string[] } = { tags: ["en-US"] };
jest.mock("expo-localization", () => ({ getLocales: () => mockSystem.tags.map((languageTag) => ({ languageTag })) }));
// The root layout's module brings the App's own runtime (not started here): its storage module
// loads AsyncStorage's native module.
jest.mock("@react-native-async-storage/async-storage", () =>
  jest.requireActual("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const HTTPS = "https://192.168.1.20:8091";
const OWN_KEY = "k".repeat(43);
const CODE = "ABCD-EFGH";
const KEY = "alphaavatar.preferences";

let clock: FakeClock;
let network: FakeNetwork;
let records: MemoryRecords;
let host: FakeHost;
let runtime: AppRuntime;
let locks = 0;
const appState = new Set<(state: string) => void>();

function runtimeOver(stored: MemoryRecords): AppRuntime {
  locks += 1;
  let ids = 0;
  return new AppRuntime({
    records: stored,
    secrets: new MemorySecrets(),
    lock: runtimeLock(`app-language-${locks}`),
    transport: network,
    activity: new FakeActivity(),
    network: new FakeDeviceNetwork(),
    newId: () => `id-${(ids += 1)}`,
    newKey: counterKey(),
    sha256: async (text) => sha256Hex(text),
    crypto: testCrypto,
    clock,
  });
}

beforeEach(() => {
  mockSystem.tags = ["en-US"];
  appState.clear();
  jest.spyOn(AppState, "addEventListener").mockImplementation((type, listener) => {
    if (type === "change") appState.add(listener as (state: string) => void);
    return { remove: () => appState.delete(listener as (state: string) => void) } as ReturnType<typeof AppState.addEventListener>;
  });
  clock = new FakeClock();
  network = new FakeNetwork(clock);
  records = new MemoryRecords();
  host = new FakeHost();
  host.certificate = { key: OWN_KEY, trusted: false, own: true };
  host.code = CODE;
  network.hosts.set(HTTPS, host);
  runtime = runtimeOver(records);
});

const invitation = () =>
  `alphaavatar://pair?v=2&ik=${host.identity.identityKey}&code=${CODE}&g=${host.generation}` +
  `&expires=${encodeURIComponent("2026-12-01T00:10:00Z")}&r=${encodeURIComponent(HTTPS)}&spki=${OWN_KEY}`;

const press = (label: string | RegExp) => act(() => fireEvent.press(screen.getByLabelText(label)));
const settled = () => act(() => settle());
const changes = () => network.received.filter((request) => request.method !== "GET" && request.path !== "/api/host/challenge").length;
/** The system's languages changed while the App was away; it becomes active again. */
const systemBecomes = (tags: string[]) =>
  act(() => {
    mockSystem.tags = tags;
    appState.forEach((listener) => listener("active"));
  });

async function app(initialUrl: string): Promise<void> {
  await renderRouter(
    {
      _layout: () => (
        <AppServicesProvider runtime={runtime}>
          <InterfaceLanguage>
            <NavigationFlows>
              <Slot />
            </NavigationFlows>
          </InterfaceLanguage>
        </AppServicesProvider>
      ),
      index: Start,
      interaction: Interaction,
      workbench: Workbench,
      welcome: Welcome,
      pair: Pair,
      "settings/index": Settings,
      "settings/preferences/index": Preferences,
      "settings/preferences/language": Language,
      "settings/hosts": Hosts,
      "settings/host/[id]/index": HostOverview,
    },
    { initialUrl },
  );
  // The App's own time is the runtime's clock: settling takes real turns of the event loop.
  jest.useRealTimers();
  await settled();
}

describe("choosing the language", () => {
  it("shown at once on the same page, saved on this device, Done back to Preferences", async () => {
    await app("/settings/preferences");
    const services = runtime.services;
    expect(screen.getByText("Currently using English")).toBeTruthy();
    expect(records.values.has(KEY)).toBe(false); // Following the system: nothing saved

    await press("Language, System, Currently using English");
    expect(screen).toHavePathname("/settings/preferences/language");
    expect(screen.getByLabelText("System, Currently using English")).toBeTruthy();
    await press("简体中文");
    // Shown at once, in place: the page and its frame.
    expect(screen).toHavePathname("/settings/preferences/language");
    expect(screen.getByText("语言")).toBeTruthy();
    expect(screen.getByRole("link", { name: "偏好设置" })).toBeTruthy(); // The page above
    expect(screen.getByLabelText("返回 App")).toBeTruthy();
    expect(screen.getByLabelText("跟随系统, 跟随系统时使用 English")).toBeTruthy();
    await settled();
    expect(screen.getByText("已保存到此设备")).toBeTruthy();
    expect(screen.getByText("当前显示：简体中文")).toBeTruthy();
    expect(screen.getByText("已保存的偏好：简体中文")).toBeTruthy();
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "zh-Hans", reduceMotion: false, reduceTransparency: false });
    // Nothing started again.
    expect(runtime.services).toBe(services);
    expect(network.opened).toBe(1);

    await press("完成");
    expect(screen).toHavePathname("/settings/preferences");
    expect(screen.getByText("当前显示：简体中文 · 已保存")).toBeTruthy();
    expect(screen.getByText("更改仅应用于本机，每次更改都会显示保存状态。")).toBeTruthy();
  });

  it("chosen in an earlier run: the next start opens in it, the system's English unchanged", async () => {
    const earlier = runtimeOver(records);
    await earlier.start();
    earlier.services.preferences.choose("zh-Hans");
    await settle();
    await earlier.close();

    await app("/settings");
    expect(screen.getByText("此设备上的偏好，以及你可以访问的 Host。")).toBeTruthy();
    expect(screen.getByLabelText("返回 App")).toBeTruthy();
    expect(screen.getByLabelText("偏好设置, 外观和语言。")).toBeTruthy();
  });

  it("back to System: the system's language again, saved as System", async () => {
    records.values.set(KEY, JSON.stringify({ language: "zh-Hans" }));
    await app("/settings/preferences/language");
    expect(screen.getByText("语言")).toBeTruthy();

    await press("跟随系统, 跟随系统时使用 English");
    expect(screen.getByText("Language")).toBeTruthy();
    await settled();
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(screen.getByText("Saved preference: System")).toBeTruthy();
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "system", reduceMotion: false, reduceTransparency: false });
  });

  it("not saved: still shown, said so, saved again from the page; not known: kept checking, nothing chosen again", async () => {
    await app("/settings/preferences/language");
    records.faults.fail("set");
    await press("简体中文");
    await settled();
    expect(screen.getByText("语言偏好未保存")).toBeTruthy();
    expect(screen.getByText("界面仍使用简体中文。已确认保存的偏好仍为跟随系统。你可以重试保存，连接和正在进行的操作不会受影响。")).toBeTruthy();
    await press("重试保存");
    await settled();
    expect(screen.getByText("已保存到此设备")).toBeTruthy();

    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get");
    await press("English");
    await settled();
    expect(screen.getByText("Not yet confirmed saved")).toBeTruthy();
    const writes = records.writes;
    await press("Keep checking");
    await settled();
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(records.writes).toBe(writes); // Read back, not written again
  });
});

describe("review of 7eedba66, P2: a save that failed says which change it was, across pages", () => {
  it("the language saved, only Reduce motion changed, its write failed and read back: the language is still saved on both pages; Save again saves the change", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    await app("/settings/preferences");
    expect(screen.getByText("Currently using English · Saved")).toBeTruthy();

    records.faults.fail("set"); // This write fails; reading back finds the earlier record
    await press("Reduce motion");
    await settled();
    expect(screen.getByText("Your change to Reduce motion wasn't saved on this device. It applies until the App restarts.")).toBeTruthy();
    expect(screen.getByText("Currently using English · Saved")).toBeTruthy(); // Its row: the language's own
    expect(screen.queryByText("Display changed · Not saved")).toBeNull();

    await press(/^Language, /);
    expect(screen).toHavePathname("/settings/preferences/language");
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(screen.getByText("Saved preference: English")).toBeTruthy();
    expect(screen.queryByText("Language preference not saved")).toBeNull();
    expect(screen.queryByLabelText("Save again")).toBeNull();

    await press("Done");
    await press("Save again");
    await settled();
    expect(screen.getByText("Changes apply on this device. Save status is shown with each change.")).toBeTruthy();
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "en", reduceMotion: true, reduceTransparency: false });
  });

  it("the language's own change failing, then not known, with a reduction unsaved too: both named; the Language page says the language's, and its Keep checking reads back only", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    await app("/settings/preferences");
    records.faults.fail("set");
    await press("Reduce transparency");
    await settled();

    // The language changed (to System, still English here), its write failing too.
    await press(/^Language, /);
    records.faults.fail("set");
    await press("System, System language: English");
    await settled();
    expect(screen.getByText("Language preference not saved")).toBeTruthy();
    expect(screen.getByText("The App still shows English. The saved preference is still English. You can save it again. Connections and work under way are not affected.")).toBeTruthy();
    await press("Done");
    expect(screen.getByText("Display changed · Not saved")).toBeTruthy();
    expect(screen.getByText("Your change to Language and Reduce transparency wasn't saved on this device. It applies until the App restarts.")).toBeTruthy();

    // Saved again with the outcome not known, nor anything read back: not known for both.
    records.faults.fail("set", 1, { done: true, outcome: "unknown" });
    records.faults.fail("get");
    await press("Save again");
    await settled();
    expect(screen.getByText("Your change to Language and Reduce transparency isn't confirmed saved yet.")).toBeTruthy();
    await press(/^Language, /);
    expect(screen.getByText("Not yet confirmed saved")).toBeTruthy();
    const writes = records.writes;
    await press("Keep checking");
    await settled();
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(records.writes).toBe(writes); // Read back, not written again
    expect(JSON.parse(records.values.get(KEY)!)).toEqual({ language: "system", reduceMotion: false, reduceTransparency: true });
  });
});

describe("review of ef7fd3b7, P2: back to the saved language, a write since may have changed it", () => {
  it("English → 中文 → English quickly, the first written, the second failing and not read back: not known on both pages, Keep checking offered; read back, not saved (中文 stored); saved again, saved on both", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    await app("/settings/preferences/language");
    records.faults.fail("set", 1, { skip: 1 });
    records.faults.fail("get");
    const release = records.faults.hold("set"); // 中文's write finishes only once English is chosen
    await press("简体中文");
    await press("English");
    release();
    await settled();
    expect(JSON.parse(records.values.get(KEY)!).language).toBe("zh-Hans");
    expect(screen.getByText("Not yet confirmed saved")).toBeTruthy();
    expect(screen.getByText(/The last confirmed saved choice is 简体中文;/)).toBeTruthy();
    expect(screen.getByLabelText("Keep checking")).toBeTruthy();
    await press("Done");
    expect(screen.getByText("Currently using English · Not confirmed saved")).toBeTruthy();
    expect(screen.getByText("Your change to Language isn't confirmed saved yet.")).toBeTruthy();

    // Read back: 中文 stored, so English is not saved, said on both pages.
    await press("Keep checking");
    await settled();
    expect(screen.getByText("Display changed · Not saved")).toBeTruthy();
    expect(screen.getByText("Your change to Language wasn't saved on this device. It applies until the App restarts.")).toBeTruthy();
    await press(/^Language, /);
    expect(screen.getByText("Language preference not saved")).toBeTruthy();
    expect(screen.getByText(/The saved preference is still 简体中文\./)).toBeTruthy();

    // Saved again: saved on both.
    await press("Save again");
    await settled();
    expect(screen.getByText("Saved on this device")).toBeTruthy();
    expect(screen.getByText("Saved preference: English")).toBeTruthy();
    await press("Done");
    expect(screen.getByText("Currently using English · Saved")).toBeTruthy();
    expect(JSON.parse(records.values.get(KEY)!).language).toBe("en");
  });
});

describe("following the system", () => {
  it("Chinese: 简体中文; any other: English; read again when the App becomes active, nothing saved", async () => {
    mockSystem.tags = ["zh-Hant-TW", "en-US"];
    await app("/settings/preferences/language");
    expect(screen.getByText("语言")).toBeTruthy();
    expect(screen.getByLabelText("跟随系统, 当前显示：简体中文")).toBeTruthy();

    await systemBecomes(["fr-FR", "zh-CN"]);
    expect(screen.getByText("Language")).toBeTruthy();
    expect(screen.getByLabelText("System, Currently using English")).toBeTruthy();
    await systemBecomes(["zh-CN"]);
    expect(screen.getByText("语言")).toBeTruthy();
    expect(records.values.has(KEY)).toBe(false);
  });

  it("a language of the App's own chosen: the system's changes do not change it", async () => {
    records.values.set(KEY, JSON.stringify({ language: "en" }));
    mockSystem.tags = ["zh-CN"];
    await app("/settings/preferences/language");
    expect(screen.getByText("Language")).toBeTruthy();
    expect(screen.getByLabelText("System, System language: 简体中文")).toBeTruthy();
    await systemBecomes(["zh-Hans-CN"]);
    expect(screen.getByText("Language")).toBeTruthy();
  });
});

describe("a language change elsewhere in the App", () => {
  it("keeps entered text, a pairing waiting for approval and the runtime: nothing is asked of the Host again, and the pairing goes on", async () => {
    await app("/workbench");
    const services = runtime.services;
    await press("Settings");
    await press(/^Hosts, /);
    await press("Add Host"); // No Host saved yet: Add a Host (D00), then its invitation
    expect(screen).toHavePathname("/welcome");
    await press(/^Open invitation, /);
    expect(screen).toHavePathname("/pair");
    await act(() => fireEvent.changeText(screen.getByLabelText("Invitation"), invitation()));

    // Opened over Settings, pairing is in Settings' frame: its Back to app, in the language shown,
    // and the invitation entered is kept.
    await systemBecomes(["zh-CN"]);
    expect(screen.getByLabelText("返回 App")).toBeTruthy();
    expect(screen).toHavePathname("/pair");
    expect(screen.getByLabelText("邀请").props.value).toBe(invitation());

    await press("继续检查");
    await settled();
    await press("继续"); // This browser's save choice (C21B): this tab, as it was
    await settled();
    await press("请求访问");
    await settled();
    expect(runtime.services.pairing.snapshot().step).toBe("waiting");
    const asked = changes();

    await systemBecomes(["en-US"]);
    expect(screen.getByLabelText("Back to app")).toBeTruthy();
    expect(screen).toHavePathname("/pair");
    expect(runtime.services.pairing.snapshot().step).toBe("waiting");
    expect(changes()).toBe(asked);
    expect(runtime.services).toBe(services);
    expect(network.opened).toBe(1);

    host.approve(host.lastRequest);
    await act(async () => {
      await clock.advance(2_000);
      await settle();
    });
    expect(runtime.services.registry.snapshot().hosts[0]?.credential).toMatchObject({ state: "held", stage: "confirmed" });
  });
});
