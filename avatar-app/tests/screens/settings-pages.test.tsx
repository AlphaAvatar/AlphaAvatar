/**
 * This App's Settings pages as the design gives them (Figma S00, S01–S07, C04, H00): Settings
 * itself, its two pages and adding a Host; the saved Hosts, and none yet; what saving the
 * language says. In English and Simplified Chinese, on a laptop, a tablet and a phone. No page
 * offers what this App cannot do (an update, a per-Host check), and none tells a person to run a
 * command.
 */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { StyleSheet } from "react-native";

import { hostSummary } from "../../src/components/host/facts";
import { TextProvider } from "../../src/i18n";
import { en } from "../../src/i18n/messages/en";
import { HostsScreen } from "../../src/screens/settings/hosts/HostsScreen";
import { HostMissing } from "../../src/screens/settings/hosts/host/HostMissing";
import { SettingsScreen } from "../../src/screens/settings/overview/SettingsScreen";
import { LanguageScreen } from "../../src/screens/settings/preferences/LanguageScreen";
import { PreferencesScreen } from "../../src/screens/settings/preferences/PreferencesScreen";
import { EMPTY_VIEW, connectionState } from "../../src/services/connection/connection-view";
import type { RegistrySnapshot } from "../../src/services/hosts/host-registry";
import type { PreferencesSnapshot } from "../../src/services/preferences/app-preferences";
import { connected, rowGroupOf, savedHost } from "../support/screens";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
const mockWidth = { value: 1440 };

jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => "/", useGlobalSearchParams: () => ({}), useSegments: () => [], useRootNavigationState: () => undefined }));
jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);
jest.mock("../../src/components/shell/layout", () => {
  const actual = jest.requireActual<typeof import("../../src/components/shell/layout")>("../../src/components/shell/layout");
  return { ...actual, useLayout: () => actual.layoutFor(mockWidth.value) };
});

beforeEach(() => {
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
  mockWidth.value = 1440;
});

const buttons = () => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole("button", { name }));
const zh = (page: ReactElement) => (
  <TextProvider language="zh-Hans" system="en">
    {page}
  </TextProvider>
);
/** Whether `label` is in the page's scroll (after its content), not in a fixed footer. */
const inScroll = (label: string | RegExp) => {
  let parent = screen.getByLabelText(label).parent;
  while (parent !== null && parent.type !== "RCTScrollView") parent = parent.parent;
  return parent !== null;
};
const NONE: RegistrySnapshot = { state: "ready", failure: null, hosts: [], selectedId: null };
const UNREADABLE: RegistrySnapshot = { state: "failed", failure: "read_failed", hosts: [], selectedId: null };

describe("Settings itself (Figma S00 3390:53817, 3390:55299, 3390:56845)", () => {
  it.each([1440, 1024, 390])("at %i (S00 3372:3502): App preferences and Hosts under App and Hosts; after them, under Get started, Connect another device (Add a Host) and Set up a Host (Get AlphaAvatar), each a navigation row", async (width) => {
    mockWidth.value = width;
    await render(<SettingsScreen />);
    expect(screen.getAllByRole("header", { name: "Settings" }).length).toBeGreaterThan(0);
    expect(screen.getByText("Preferences for this device, and access to your Hosts.")).toBeTruthy();
    const all = buttons();
    const rows = [all.indexOf("App preferences, Appearance and language."), all.indexOf("Hosts, Choose a Host to manage. This does not switch execution for the App.")];
    const actions = ["Connect another device, Use an invitation or connect manually.", "Set up a Host, Get AlphaAvatar and choose an installation method."].map((label) => all.indexOf(label));
    expect([...rows, ...actions].every((index) => index >= 0)).toBe(true);
    expect(Math.max(...rows)).toBeLessThan(Math.min(...actions)); // After the rows
    expect(inScroll(/^Set up a Host, /)).toBe(true);
    expect(screen.getAllByRole("header").map((header) => header.props.children)).toEqual(expect.arrayContaining(["App and Hosts", "Get started"]));

    // No single merged entry, no version or count it has no place for, no update to run.
    expect(screen.queryByLabelText("Set up a device")).toBeNull();
    expect(screen.queryByText(/First use|Version|saved$/)).toBeNull();
    expect(screen.queryByText(/^Updates$/)).toBeNull();
    expect(all.filter((label) => /^(Update|Check for updates|Install)/.test(label))).toEqual([]);

    await press(/^App preferences, /);
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/preferences");
    await press(/^Hosts, /);
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/hosts");
    await press(/^Connect another device, /);
    expect(mockRouter.push).toHaveBeenLastCalledWith("/welcome");
    await press(/^Set up a Host, /);
    expect(mockRouter.push).toHaveBeenLastCalledWith("/install");
  });
});

describe("the saved Hosts (Figma C04 3390:53899, 3390:56919)", () => {
  const mine = savedHost();
  const here = savedHost({ id: "host-c", name: "This Mac", address: null, routes: [], local: true, credential: { state: "none", stage: null, requestId: null, deviceId: null, scopes: [], generation: null, persistence: null } });
  const idle = connectionState({ ...EMPTY_VIEW, supervision: "idle" });
  const listed: RegistrySnapshot = { state: "ready", failure: null, hosts: [mine, here], selectedId: "host-a" };
  const line = (entry: typeof mine, state: typeof idle) => {
    const summary = hostSummary(entry, state, en.host.facts);
    return [summary.title, ...(summary.lines ?? [])].join(" · ");
  };

  it.each([1440, 390])("at %i: each a row, its name and where it is, one line of how it is; opening it manages it; Add Host opens Add a Host", async (width) => {
    mockWidth.value = width;
    await render(<HostsScreen list={listed} connections={{ "host-a": connected(mine), "host-c": idle }} />);
    expect(screen.getByRole("header", { name: "Your Hosts" })).toBeTruthy();
    expect(screen.getByText("Local and remote Hosts can stay connected together. Open a Host to manage it.")).toBeTruthy();
    expect(screen.getByText("My Mac · Remote")).toBeTruthy();
    expect(screen.getByText(line(mine, connected(mine)))).toBeTruthy();
    expect(screen.getByText("This Mac · This computer")).toBeTruthy();
    expect(screen.getByText(line(here, idle))).toBeTruthy(); // Its own, not another Host's
    expect(screen.queryByText(/my-mac\.local/)).toBeNull(); // Where, not the address
    expect(screen.getByText(/^Each Host has its own connection and access\./)).toBeTruthy();
    expect(screen.queryByText(/^HOSTS$/)).toBeNull(); // No eyebrow

    // Checking a Host again from its row is not offered yet (which states offer it is undecided).
    expect(buttons().filter((label) => /^(Check|Checking|Try status read|Refresh)\b/.test(label))).toEqual([]);

    await press(/^My Mac · Remote, /);
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a");
    await press("Add Host");
    expect(mockRouter.push).toHaveBeenLastCalledWith("/welcome");
    expect(inScroll("Add Host")).toBe(true);
  });

  it("unreadable: said in the same words here and on a Host's page, never as none saved", async () => {
    const shown = await render(<HostsScreen list={UNREADABLE} connections={{}} />);
    expect(screen.getByText("Couldn't read the saved Hosts")).toBeTruthy();
    expect(screen.getByText("Storage on this device could not be read.")).toBeTruthy();
    expect(screen.queryByText("No saved Hosts")).toBeNull();
    expect(screen.queryByText("Add your first Host")).toBeNull();

    await shown.rerender(<HostMissing list={UNREADABLE} />);
    expect(screen.getByText("Couldn't read the saved Hosts")).toBeTruthy();
    expect(screen.getByText("Storage on this device could not be read.")).toBeTruthy();
    expect(screen.getByText(/Whether this Host is saved here is unknown/)).toBeTruthy();
  });
});

describe("no saved Host yet (Figma H00 4761:20929, 4761:21111)", () => {
  it.each([
    [1440, ["Installation help", "Add Host"]],
    [390, ["Add Host", "Installation help"]],
  ] as const)("at %i: add the first Host by connection details, installation help or Add a Host; no command to run", async (width, order) => {
    mockWidth.value = width;
    await render(<HostsScreen list={NONE} connections={{}} />);
    expect(screen.getByRole("header", { name: "Add your first Host" })).toBeTruthy();
    expect(screen.getByText("Connect this App to a Host to manage it here.")).toBeTruthy();
    expect(screen.getByText("No saved Hosts")).toBeTruthy();
    expect(screen.getByText(/^Scan an invitation, open a link or add a Host address\./)).toBeTruthy();
    expect(screen.queryByText(/alphaavatar host|host pair|command/i)).toBeNull();
    expect(buttons().filter((label) => label === "Installation help" || label === "Add Host")).toEqual(order);

    await press("Connection details");
    expect(mockRouter.push).toHaveBeenLastCalledWith("/pair?mode=manual");
    await press("Installation help");
    expect(mockRouter.push).toHaveBeenLastCalledWith("/install");
    await press("Add Host");
    expect(mockRouter.push).toHaveBeenLastCalledWith("/welcome");
  });
});

describe("in Simplified Chinese", () => {
  it("Settings itself, the saved Hosts, none yet, and their storage unreadable", async () => {
    const shown = await render(zh(<SettingsScreen />));
    expect(screen.getAllByRole("header", { name: "设置" }).length).toBeGreaterThan(0);
    expect(screen.getByText("此设备上的偏好，以及你可以访问的 Host。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "App 偏好, 外观和语言。" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Hosts, 选择要管理的 Host。这不会切换 App 的执行来源。" })).toBeTruthy();
    expect(buttons()).toEqual(expect.arrayContaining(["连接另一台设备, 使用邀请，或手动连接。", "设置一台 Host, 获取 AlphaAvatar，并选择安装方式。"]));
    expect(screen.getByLabelText("返回 App")).toBeTruthy();

    const mine = savedHost();
    await shown.rerender(zh(<HostsScreen list={{ state: "ready", failure: null, hosts: [mine], selectedId: null }} connections={{ "host-a": connected(mine) }} />));
    expect(screen.getByRole("header", { name: "你的 Host" })).toBeTruthy();
    expect(screen.getByText("My Mac · 远程")).toBeTruthy();
    expect(screen.getByText(/^每台 Host 都有各自的连接和访问权限。/)).toBeTruthy();
    expect(screen.getByLabelText("添加 Host")).toBeTruthy();

    await shown.rerender(zh(<HostsScreen list={NONE} connections={{}} />));
    expect(screen.getByRole("header", { name: "添加你的第一台 Host" })).toBeTruthy();
    expect(buttons()).toEqual(expect.arrayContaining(["连接详情", "安装帮助", "添加 Host"]));

    await shown.rerender(zh(<HostMissing list={UNREADABLE} />));
    expect(screen.getByText("无法读取已保存的 Host")).toBeTruthy();
    expect(screen.getByText("无法读取此设备上的存储。")).toBeTruthy();
  });
});

describe("what saving the language says (Figma S01 3390:53859, 5093:8375, 5104:11353, 5093:7818–8510; S02–S07)", () => {
  const snapshot = (change: Partial<PreferencesSnapshot>): PreferencesSnapshot => ({ loaded: true, language: "system", saved: "system", save: "saved", ...change });
  const prefs = (change: Partial<PreferencesSnapshot>) => <PreferencesScreen preferences={snapshot(change)} onLanguage={jest.fn()} />;
  const actions = { choose: jest.fn(), retry: jest.fn(), check: jest.fn() };

  it("review of 0c75c441, item 3: Appearance and Language, one grouped panel, a hairline between them", async () => {
    await render(prefs({}));
    expect(rowGroupOf(screen.getByLabelText(/^Appearance, /))).toEqual({ rows: [expect.stringMatching(/^Appearance, /), expect.stringMatching(/^Language, /)], hairlines: 1 });
  });

  it("App preferences in English: following the system, only what is shown; a language chosen, saved; saving, not yet confirmed", async () => {
    const shown = await render(prefs({}));
    expect(screen.getByText("Currently using English")).toBeTruthy();
    expect(screen.getByText("Changes apply on this device. Save status is shown with each change.")).toBeTruthy();
    await shown.rerender(prefs({ language: "en", saved: "en" }));
    expect(screen.getByText("Currently using English · Saved")).toBeTruthy();
    expect(screen.getByText("Language preference saved on this device.")).toBeTruthy();
    await shown.rerender(prefs({ language: "en", save: "saving" }));
    expect(screen.getByText("Currently using English · Saving")).toBeTruthy();
    expect(screen.getByText("The display language has changed. Saving this choice is not yet confirmed.")).toBeTruthy();
  });

  it.each([
    [{ language: "zh-Hans", saved: "zh-Hans" }, "当前显示：简体中文 · 已保存", "更改仅适用于此设备。语言偏好已保存。"],
    [{}, "当前显示：简体中文", "已保存“跟随系统”。系统语言变化时，此 App 会随之切换。"],
    [{ language: "zh-Hans", save: "saving" }, "界面已切换 · 正在保存", "界面已使用简体中文。正在保存偏好，你可以继续使用 App。"],
    [{ language: "zh-Hans", save: "failed" }, "界面已切换 · 保存失败", "语言偏好未保存。界面仍使用简体中文；打开“语言”可以重试保存。"],
    [{ language: "zh-Hans", save: "unknown" }, "界面已切换 · 保存未确认", "语言保存结果尚未确认。界面仍使用简体中文；打开“语言”继续检查。"],
  ] as const)("App preferences in Chinese, %j: the row and the note as the design's", async (change, detail, note) => {
    await render(zh(prefs(change)));
    expect(screen.getByText(detail)).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();
  });

  it("Language: saving System says the display follows this device; another choice names the one saved before", async () => {
    const shown = await render(<LanguageScreen preferences={snapshot({ language: "system", saved: "en", save: "saving" })} actions={actions} onDone={jest.fn()} />);
    expect(screen.getByText("Display: English, following this device.")).toBeTruthy();
    expect(screen.getByText("The new choice has not been confirmed saved.")).toBeTruthy();
    await shown.rerender(<LanguageScreen preferences={snapshot({ language: "en", saved: "system", save: "saving" })} actions={actions} onDone={jest.fn()} />);
    expect(screen.getByText("Previous saved choice: System. Saving is not yet confirmed.")).toBeTruthy();
  });

  it("Language on a phone (S04 5093:10566, S07 5093:10722): save again as wide as its label beside what failed; Done after the page, the column's width", async () => {
    mockWidth.value = 390;
    const done = jest.fn();
    const page = (save: PreferencesSnapshot["save"]) => zh(<LanguageScreen preferences={snapshot({ language: "zh-Hans", save })} actions={actions} onDone={done} />);
    const shown = await render(page("failed"));
    expect(screen.getByText("界面仍使用简体中文。已确认保存的偏好仍为跟随系统。你可以重试保存，连接和正在进行的操作不会受影响。")).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByLabelText("重试保存").props.style).flexGrow).toBeUndefined();
    expect(inScroll("完成")).toBe(true);
    expect(StyleSheet.flatten(screen.getByLabelText("完成").parent!.props.style)).toMatchObject({ flexDirection: "column", alignItems: "stretch" });
    expect(buttons().indexOf("重试保存")).toBeLessThan(buttons().indexOf("完成"));
    await press("重试保存");
    expect(actions.retry).toHaveBeenCalledTimes(1);
    await press("完成");
    expect(done).toHaveBeenCalledTimes(1);

    await shown.rerender(page("checking"));
    expect(screen.getByText("正在检查保存结果")).toBeTruthy();
    expect(screen.getByText("界面仍使用简体中文。正在确认刚才的保存结果，没有重新提交偏好。")).toBeTruthy();
    await shown.rerender(page("unknown"));
    expect(screen.getByText("界面仍使用简体中文。上次确认保存的是跟随系统，本次保存结果尚未确认。继续检查即可，无需重新选择语言；连接、输入和正在处理的请求会保留。")).toBeTruthy();
  });
});
