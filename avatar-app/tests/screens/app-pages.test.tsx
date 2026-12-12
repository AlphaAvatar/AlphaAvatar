/**
 * First use, the primary sections and this App's Settings; the shell, its four layouts and what
 * keyboard and assistive technology rely on. No page offers an action this App cannot take: no
 * install, update, scan, start or stop button, and no invented session, task or run.
 */
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Linking, StyleSheet, Text } from "react-native";

import { Button, Toggle } from "../../src/components/controls/inputs";
import { layoutFor } from "../../src/components/shell/layout";
import { Shell } from "../../src/components/shell/shell";
import { InstallScreen, QUICK_START } from "../../src/screens/settings/hosts/add/install/InstallScreen";
import { WelcomeScreen } from "../../src/screens/settings/hosts/add/welcome/WelcomeScreen";
import { InteractionScreen } from "../../src/screens/interaction/InteractionScreen";
import { WorkbenchScreen } from "../../src/screens/workbench/WorkbenchScreen";
import { SettingsScreen } from "../../src/screens/settings/overview/SettingsScreen";
import { AppSettingsShell } from "../../src/screens/settings/shells";
import { colors } from "../../src/theme";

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
  mockRouter.back.mockClear();
  mockRouter.canGoBack.mockReturnValue(false);
  mockWidth.value = 1440;
});

const buttons = () => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string);

const UNSUPPORTED = /^(Install on|Scan|Start|Stop|Update|Upgrade|Check for updates|Run Doctor|Microphone)/;

describe("the four layouts", () => {
  it("follow the design's sizes, and reflow text enlarged to 200% into fewer columns", () => {
    expect(layoutFor(1920)).toMatchObject({ size: "large", sidebar: 272, columns: 2 });
    expect(layoutFor(1440)).toMatchObject({ size: "laptop", sidebar: 232, columns: 2 });
    expect(layoutFor(1024)).toMatchObject({ size: "tablet", sidebar: null, columns: 2 });
    expect(layoutFor(390)).toMatchObject({ size: "mobile", sidebar: null, columns: 1, compact: true });
    // Between them, the nearest smaller; text at 200% halves the room.
    expect(layoutFor(1280).size).toBe("laptop");
    expect(layoutFor(800)).toMatchObject({ size: "tablet", columns: 1 });
    expect(layoutFor(1440, 2)).toMatchObject({ size: "tablet", columns: 1 });
    expect(layoutFor(1920, 2)).toMatchObject({ size: "tablet", columns: 2 });
    expect(layoutFor(390, 2).size).toBe("mobile");
  });
});

describe("the shell", () => {
  it("names the page, keeps Interaction, Workbench and Settings, and marks the section shown", async () => {
    await render(
      <Shell section="workbench" location={{ title: "Workbench", subtitle: "Tasks and runs" }}>
        <Text>Page</Text>
      </Shell>,
    );
    expect(screen.getByRole("header", { name: "Workbench" })).toBeTruthy();
    expect(screen.getByLabelText("Workbench").props.accessibilityState.selected).toBe(true);
    expect(screen.getByLabelText("Settings").props.accessibilityState.selected).toBe(false);
    await fireEvent.press(screen.getByLabelText("Interaction"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/interaction");
    await fireEvent.press(screen.getByLabelText("Settings"));
    expect(mockRouter.push).toHaveBeenCalledWith("/settings");
  });

  it("on a laptop lists a section's functions in its column, unnumbered; on a phone, behind the current one's menu; a flow's steps numbered, a phone leaving them out", async () => {
    const hosts = jest.fn();
    const nav = { caption: "This App", items: [{ key: "a", label: "Overview", current: true, onPress: jest.fn() }, { key: "b", label: "Hosts", current: false, onPress: hosts }] };
    const shown = await render(<Shell section="settings" location={{ title: "Settings" }} nav={nav}><Text>Page</Text></Shell>);
    expect(screen.getByText("THIS APP")).toBeTruthy();
    expect(screen.queryByText("01")).toBeNull();

    mockWidth.value = 390;
    await shown.rerender(<Shell section="settings" location={{ title: "Settings" }} nav={nav}><Text>Page</Text></Shell>);
    expect(screen.queryByText("THIS APP")).toBeNull();
    expect(screen.queryByLabelText("Hosts")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Overview" }));
    await fireEvent.press(screen.getByRole("menuitem", { name: "Hosts" }));
    expect(hosts).toHaveBeenCalledTimes(1);

    const steps = { caption: "Get started", items: [{ key: "c", label: "Connect", current: true, onPress: null }] };
    await shown.rerender(<Shell section="onboarding" location={{ title: "This device" }} nav={steps}><Text>Page</Text></Shell>);
    expect(screen.queryByText("01 Connect")).toBeNull();
    mockWidth.value = 1440;
    await shown.rerender(<Shell section="onboarding" location={{ title: "This device" }} nav={steps}><Text>Page</Text></Shell>);
    expect(screen.getByText("01")).toBeTruthy(); // Steps keep their numbers
  });

  it("keeps the footer's actions outside the scrolling page", async () => {
    await render(
      <Shell section="settings" location={{ title: "Settings" }} footer={{ status: "Read-only", actions: [{ label: "Done", onPress: jest.fn(), primary: true }] }}>
        <Text>Page</Text>
      </Shell>,
    );
    const done = screen.getByLabelText("Done");
    let parent = done.parent;
    while (parent !== null && parent.type !== "RCTScrollView") parent = parent.parent;
    expect(parent).toBeNull();
  });
});

describe("controls", () => {
  it("ring the one with focus in 2 points of blue, are at least 44 points, and say when disabled", async () => {
    await render(<Button label="Check now" onPress={jest.fn()} />);
    const button = screen.getByLabelText("Check now");
    expect(StyleSheet.flatten(button.props.style)).toMatchObject({ minHeight: 44, minWidth: 44 });
    expect(StyleSheet.flatten(button.props.style).outlineWidth).toBeUndefined();
    await fireEvent(button, "focus");
    expect(StyleSheet.flatten(screen.getByLabelText("Check now").props.style)).toMatchObject({ outlineWidth: 2, outlineColor: colors.focus, outlineStyle: "solid" });

    await render(<Button label="Add route" onPress={jest.fn()} disabled />);
    expect(screen.getByLabelText("Add route").props.accessibilityState.disabled).toBe(true);
  });
});

describe("the switch", () => {
  it("is a switch whose checked state follows its value, turned by Space without scrolling the page", async () => {
    const onChange = jest.fn();
    const shown = await render(<Toggle label="Remember this browser" value={false} onChange={onChange} />);
    const toggle = screen.getByLabelText("Remember this browser");
    expect(toggle.props.role).toBe("switch");
    // Its ARIA state, as iOS reads it (the Web page's aria-checked is React Native Web's of the same prop).
    expect(toggle.props.accessibilityState).toEqual({ checked: false });

    const preventDefault = jest.fn();
    await fireEvent(toggle, "keyDown", { nativeEvent: { key: " " }, preventDefault });
    expect(onChange).toHaveBeenCalledWith(true);
    expect(preventDefault).toHaveBeenCalled();

    // Held down, Space repeats: still one turn. Other keys are not the switch's.
    await fireEvent(toggle, "keyDown", { nativeEvent: { key: " ", repeat: true }, preventDefault });
    await fireEvent(toggle, "keyDown", { nativeEvent: { key: "Tab" }, preventDefault: jest.fn() });
    expect(onChange).toHaveBeenCalledTimes(1);

    await fireEvent.press(toggle);
    expect(onChange).toHaveBeenCalledTimes(2);
    await shown.rerender(<Toggle label="Remember this browser" value onChange={onChange} />);
    expect(screen.getByLabelText("Remember this browser").props.accessibilityState).toEqual({ checked: true });
    expect(screen.getByText("On")).toBeTruthy();
  });
});

describe("first use", () => {
  it("on a device: show the code on the computer, open the invitation or enter it by hand; installing is guidance", async () => {
    await render(<WelcomeScreen browser={false} hasHosts={false} />);
    expect(screen.getByText("Connect to your computer")).toBeTruthy();
    expect(screen.getByText("alphaavatar host pair")).toBeTruthy();
    expect(buttons().filter((label) => UNSUPPORTED.test(label))).toEqual([]);
    expect(buttons()).not.toContain("Saved Hosts");
    await fireEvent.press(screen.getByLabelText("Enter address & code"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/pair?mode=manual"); // Within getting started: in its place.
    await fireEvent.press(screen.getByLabelText("Installation guide"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/install");
  });

  it("in a browser: install guidance, and connecting to a Host already installed, with no bypass", async () => {
    await render(<WelcomeScreen browser hasHosts />);
    expect(screen.getByText("Connect from your browser")).toBeTruthy();
    expect(screen.getByText(/there is no bypass/)).toBeTruthy();
    expect(buttons()).toContain("Saved Hosts");
    await fireEvent.press(screen.getByLabelText("I have a Host address"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/pair?mode=manual"); // Within getting started: in its place.
  });

  it("in a browser the Host on this computer serves: authorize this browser there, without a code", async () => {
    const authorize = jest.fn();
    await render(<WelcomeScreen browser hasHosts={false} onAuthorizeHere={authorize} />);
    expect(screen.getByText(/The Host on this computer opened this page/)).toBeTruthy();
    expect(buttons()).not.toContain("Open installation guide"); // Installed already: it serves this page
    await fireEvent.press(screen.getByLabelText("Authorize this browser"));
    expect(authorize).toHaveBeenCalledTimes(1);
  });

  it("guide installing with the release's commands, and offer no install button", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await render(<InstallScreen />);
    expect(screen.getByText(/releases\/latest\/download\/install.sh \| bash$/)).toBeTruthy();
    expect(screen.getByText(/Linux x86_64 with glibc 2.28/)).toBeTruthy();
    expect(buttons().filter((label) => /Install/.test(label))).toEqual([]);
    await fireEvent.press(screen.getByLabelText("Open the quick start"));
    expect(open).toHaveBeenCalledWith(QUICK_START);
  });
});

describe("Interaction and Workbench", () => {
  it("keep their places with no invented session, media, task or run, and no Host of Settings'", async () => {
    await render(<InteractionScreen hasHosts />);
    expect(screen.getByText("Not available in this App yet")).toBeTruthy();
    expect(screen.queryByText(/My Mac|Running|Connected/)).toBeNull();
    expect(buttons().filter((label) => /Start|Join|Call|Talk/.test(label))).toEqual([]);

    await render(<InteractionScreen hasHosts={false} />);
    await fireEvent.press(screen.getByLabelText("Connect a Host"));
    expect(mockRouter.push).toHaveBeenCalledWith("/welcome");

    await render(<WorkbenchScreen />);
    expect(screen.getByText(/does not read tasks or runs, so none are shown/)).toBeTruthy();
  });
});

describe("leaving a page shown alone", () => {
  it("goes to where it belongs when no page opened it (history is the router's: tests/screens/navigation.test.tsx)", async () => {
    const shown = await render(<SettingsScreen version="0.6.9" hostCount={0} />);
    await fireEvent.press(screen.getByLabelText("Back to app"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/"); // Where the App opens decides
    await shown.rerender(<WelcomeScreen browser={false} hasHosts={false} />);
    await fireEvent.press(screen.getByLabelText("Close Onboarding"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/interaction");
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

});

describe("Settings' frame (Figma 3914:13841, 3914:14030, 3914:14219, 3914:14408)", () => {
  const language = () => (
    <AppSettingsShell page="preferences" inner="Language">
      <Text>Page</Text>
    </AppSettingsShell>
  );
  const links = () => screen.getAllByRole("link").map((link) => link.props.accessibilityLabel as string);
  /** Anything else that would leave the page: a back or close of its own, or a section's button. */
  const others = () => buttons().filter((label) => /^(Back|Close|Interaction|Workbench|Settings)\b/.test(label));

  it.each([1920, 1440])("at %i: Back to app the column's first row; the path in the header, each page above a link", async (width) => {
    mockWidth.value = width;
    await render(language());
    expect(links()).toEqual(["Back to app", "Settings", "App preferences"]);
    expect(screen.getByRole("header", { name: "Language" })).toBeTruthy();
    expect(screen.getByText("THIS APP")).toBeTruthy();
    expect(others()).toEqual([]);

    await fireEvent.press(screen.getByRole("link", { name: "App preferences" }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/preferences");
    await fireEvent.press(screen.getByRole("link", { name: "Settings" }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings");
    await fireEvent.press(screen.getByRole("link", { name: "Back to app" }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/");
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it("spaces the path evenly, the page shown too, and starts it where the subtitle starts, with or without pages above (review of 38b9d44)", async () => {
    mockWidth.value = 1440;
    const shown = await render(language());
    const title = screen.getByRole("header", { name: "Language" });
    const path = title.parent!;
    const flat = (element: { props: { style?: unknown } }) => StyleSheet.flatten(element.props.style as never) ?? {};
    // No offset of its own, and no padding on any page in it: one gap apart, separators included.
    expect(flat(path).marginLeft ?? 0).toBe(0);
    expect(flat(path).columnGap).toBeGreaterThan(0);
    for (const link of screen.getAllByRole("link").filter((link) => link.props.accessibilityLabel !== "Back to app")) {
      expect(link.parent).toBe(path);
      expect(flat(link).paddingHorizontal ?? 0).toBe(0);
    }
    expect(flat(title).paddingHorizontal ?? 0).toBe(0);

    await shown.rerender(<SettingsScreen version="0.6.9" hostCount={0} />);
    const root = screen.getAllByRole("header", { name: "Settings" })[0]!;
    expect(flat(root.parent!).marginLeft ?? 0).toBe(0);
  });

  it("at 1024: no column; the path, then Back to app at the header's end; the section's pages behind its menu (a drawer), unnumbered", async () => {
    mockWidth.value = 1024;
    await render(language());
    expect(links()).toEqual(["Settings", "App preferences", "Back to app"]);
    expect(screen.getByRole("header", { name: "Language" })).toBeTruthy();
    const menu = screen.getByRole("button", { name: "App preferences" });
    expect(menu.props.accessibilityHint).toBe("Shows the pages of This App");
    expect(screen.queryByText(/^0\d /)).toBeNull();
    await fireEvent.press(menu);
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.props.accessibilityLabel)).toEqual(["Overview", "App preferences", "Hosts"]);
    expect(items[1]!.props.accessibilityHint).toBe("The page shown");
    expect(screen.getByText("Current")).toBeTruthy();
    await fireEvent.press(items[2]!);
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/hosts");
    expect(screen.queryByRole("menuitem")).toBeNull(); // Closed by choosing
    expect(others()).toEqual([]);
  });

  it("at 390: only the page just above, and Back to app; Settings itself names its page", async () => {
    mockWidth.value = 390;
    const shown = await render(language());
    expect(links()).toEqual(["App preferences", "Back to app"]);
    expect(others()).toEqual([]);
    await fireEvent.press(screen.getByRole("link", { name: "App preferences" }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/preferences");

    await shown.rerender(<SettingsScreen version="0.6.9" hostCount={0} />);
    expect(links()).toEqual(["Back to app"]);
    expect(screen.getAllByRole("header", { name: "Settings" }).length).toBeGreaterThan(0);
  });
});

describe("Settings", () => {
  it("are this App's, apart from any Host's, with its version and no update to run", async () => {
    await render(<SettingsScreen version="0.6.9" hostCount={2} />);
    expect(screen.getByText("Version 0.6.9")).toBeTruthy();
    expect(screen.getByText("Hosts · 2 saved")).toBeTruthy();
    expect(buttons().filter((label) => UNSUPPORTED.test(label))).toEqual([]);
    await fireEvent.press(screen.getByLabelText("Open Hosts"));
    expect(mockRouter.replace).toHaveBeenCalledWith("/settings/hosts");
  });
});
