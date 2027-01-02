/**
 * First use, the primary sections and this App's Settings; the shell, its four layouts and what
 * keyboard and assistive technology rely on. No page offers an action this App cannot take: no
 * install, update, scan, start or stop button, and no invented session, task or run.
 */
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { useState } from "react";
import { Dimensions, Linking, StyleSheet, Text, type ViewStyle } from "react-native";

import { Note, Panel } from "../../src/components/content/blocks";
import { Dialog } from "../../src/components/controls/dialog";
import { Button, TextLink, Toggle } from "../../src/components/controls/inputs";
import { ChoiceGroup, ChoiceRow, RowGroup, SettingRow } from "../../src/components/controls/settings-rows";
import { layoutFor, OwnReductionsProvider } from "../../src/components/shell/layout";
import { Shell } from "../../src/components/shell/shell";
import { InstallScreen, QUICK_START } from "../../src/screens/settings/hosts/add/install/InstallScreen";
import { WelcomeScreen } from "../../src/screens/settings/hosts/add/welcome/WelcomeScreen";
import { InteractionScreen } from "../../src/screens/interaction/InteractionScreen";
import { WorkbenchScreen } from "../../src/screens/workbench/WorkbenchScreen";
import { SettingsScreen } from "../../src/screens/settings/overview/SettingsScreen";
import { AppSettingsShell, HostShell } from "../../src/screens/settings/shells";
import { englishShown } from "../support/no-english";
import { rowGroupOf, savedHost } from "../support/screens";
import { TextProvider } from "../../src/i18n";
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

const buttons = () => screen.queryAllByRole("button").map((button) => button.props.accessibilityLabel as string);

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
    expect(screen.getByText("This App")).toBeTruthy();
    expect(screen.queryByText("01")).toBeNull();

    mockWidth.value = 390;
    await shown.rerender(<Shell section="settings" location={{ title: "Settings" }} trail={[{ label: "Settings", onPress: jest.fn() }]} nav={nav}><Text>Page</Text></Shell>);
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

  it("puts a page's actions after its content, in the scroll (Brand System, Settings · Actions): a row from the start on a wider window, a hairline and 16 above it, the main action 160 wide at least and the others 128, 12 apart; a phone's one column the whole width; in the page's order whatever their emphasis", async () => {
    // A task: its main action first, as the page lists it.
    const actions = [{ label: "Approve", onPress: jest.fn(), primary: true }, { label: "Reject", onPress: jest.fn() }];
    const shown = await render(
      <Shell section="settings" location={{ title: "Settings" }} footer={{ status: "Read-only", actions }}>
        <Text>Page</Text>
      </Shell>,
    );
    const inScroll = (label: string) => {
      let parent = screen.getByLabelText(label).parent;
      while (parent !== null && parent.type !== "RCTScrollView") parent = parent.parent;
      return parent !== null;
    };
    expect(inScroll("Approve")).toBe(true);
    // The buttons in the tree's order: what is shown, and what keyboard focus follows.
    const order = (labels: readonly string[]) => screen.getAllByRole("button").map((button) => button.props.accessibilityLabel as string).filter((label) => labels.includes(label));
    const column = () => StyleSheet.flatten(screen.getByTestId("page-actions").props.style);
    expect(order(["Approve", "Reject"])).toEqual(["Approve", "Reject"]);
    expect(column()).toMatchObject({ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-start", gap: 12, borderTopWidth: 1, paddingTop: 16 });
    const width = (label: string) => StyleSheet.flatten(screen.getByLabelText(label).parent!.props.style);
    expect(width("Approve")).toMatchObject({ minWidth: 160, flexShrink: 0 });
    expect(width("Reject")).toMatchObject({ minWidth: 128, flexShrink: 0 });
    expect(screen.getByText("Read-only")).toBeTruthy();
    await shown.unmount();

    // The final step of opening a way in, or stopping one: Cancel first, the action after it,
    // never moved ahead for being the primary or the danger one.
    for (const final of [
      [{ label: "Cancel", onPress: jest.fn() }, { label: "Allow", onPress: jest.fn(), primary: true }],
      [{ label: "Cancel", onPress: jest.fn() }, { label: "Turn off", onPress: jest.fn(), danger: "confirm" as const }],
    ]) {
      const page = await render(
        <Shell section="settings" location={{ title: "Settings" }} footer={{ actions: final }}>
          <Text>Page</Text>
        </Shell>,
      );
      expect(order(final.map((one) => one.label))).toEqual(final.map((one) => one.label));
      await page.unmount();
    }

    mockWidth.value = 390;
    await render(
      <Shell section="settings" location={{ title: "Settings" }} footer={{ actions }}>
        <Text>Page</Text>
      </Shell>,
    );
    expect(order(["Approve", "Reject"])).toEqual(["Approve", "Reject"]);
    expect(column()).toMatchObject({ flexDirection: "column", gap: 12 });
    expect(column().maxWidth).toBeUndefined(); // The phone's whole width
  });

  it("keeps the content column as wide as the design's layout (Large 960, Laptop 860, Tablet 760, a phone's whole width), in the text's own scale", () => {
    expect(layoutFor(1920).content).toBe(960);
    expect(layoutFor(1440).content).toBe(860);
    expect(layoutFor(1024).content).toBe(760);
    expect(layoutFor(390).content).toBeNull();
    expect(layoutFor(1920, 2).content).toBe(1520); // A tablet's 760, its text twice the size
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
    expect(StyleSheet.flatten(screen.getByLabelText("Add route").props.style).opacity).toBe(0.42); // Figma Disabled
  });

  it("review of 88eb5076 (a gap there before, not made by it): a scrolling area the browser gives focus itself (a dialog's body, a page) shows it, a ring inside its edge; focus arriving from inside it is left to what has it; the stop stays", async () => {
    const style = (element: { props: Record<string, unknown> }) => (StyleSheet.flatten(element.props.style as never) ?? {}) as Record<string, unknown>;
    const own = (id: string) => ({ target: id, currentTarget: id });
    const RING = { outlineWidth: 2, outlineColor: colors.focus, outlineStyle: "solid", outlineOffset: -2 };

    // KI, KX: the dialog's body, scrolled where it is taller than the dialog.
    await render(
      <Dialog visible title="Device identity" lead="Compare these details on the other device." actions={[]} onCancel={{ label: "Back to review", onPress: jest.fn() }}>
        <Text>Host ID</Text>
      </Dialog>,
    );
    const body = () => screen.getByTestId("dialog-body");
    expect(style(body()).outlineWidth).toBeUndefined();
    expect(body().props.focusable).not.toBe(false); // Its Tab stop, and the arrows that scroll it, stay
    await fireEvent(body(), "focus", own("body"));
    expect(style(body())).toMatchObject(RING);
    await fireEvent(body(), "blur", own("body"));
    expect(style(body()).outlineWidth).toBeUndefined();
    await fireEvent(body(), "focus", { target: "a button in it", currentTarget: "body" });
    expect(style(body()).outlineWidth).toBeUndefined(); // That button rings itself
    expect(screen.getByLabelText("Back to review")).toBeTruthy(); // The dialog's own actions, outside its body

    // KF and the Host window: the page's scrolling area.
    await render(
      <Shell section="host_window" location={{ title: "This computer" }}>
        <Text>Open AlphaAvatar</Text>
      </Shell>,
    );
    const page = () => screen.getByTestId("page-scroll");
    expect(style(page()).outlineWidth).toBeUndefined();
    await fireEvent(page(), "focus", own("page"));
    expect(style(page())).toMatchObject(RING);
    await fireEvent(page(), "blur", own("page"));
    expect(style(page()).outlineWidth).toBeUndefined();
  });

  it("stage 5: every control shows its keyboard focus; the section menu's button, its items and a single choice's rows too, inside a row's edge where a ring outside would be cut off", async () => {
    const style = (element: { props: Record<string, unknown> }) => StyleSheet.flatten(element.props.style as never) as Record<string, unknown>;
    await render(
      <ChoiceGroup label="Where">
        <ChoiceRow label="This computer" chosen onPress={jest.fn()} />
        <ChoiceRow label="Another device" chosen={false} onPress={jest.fn()} />
      </ChoiceGroup>,
    );
    expect(style(screen.getByLabelText("Another device")).outlineWidth).toBeUndefined();
    await fireEvent(screen.getByLabelText("Another device"), "focus");
    // Figma Single choice row 5084:19300: focus a 2-point #59a3ff edge inside the row; hovered #1a2130, pressed #213047.
    expect(style(screen.getByLabelText("Another device"))).toMatchObject({ outlineWidth: 2, outlineColor: colors.choiceFocus, outlineOffset: -2 });
    await fireEvent(screen.getByLabelText("Another device"), "hoverIn");
    expect(style(screen.getByLabelText("Another device")).backgroundColor).toBe(colors.choiceHover);
    await fireEvent(screen.getByLabelText("Another device"), "hoverOut");
    await fireEvent(screen.getByLabelText("Another device"), "blur");
    expect(style(screen.getByLabelText("Another device")).outlineWidth).toBeUndefined();

    mockWidth.value = 390;
    const nav = { caption: "My Mac", items: [{ key: "a", label: "Overview", current: true, onPress: jest.fn() }, { key: "b", label: "Access", current: false, onPress: jest.fn() }] };
    await render(<Shell section="settings" location={{ title: "My Mac" }} trail={[{ label: "Hosts", onPress: jest.fn() }]} nav={nav}><Text>Page</Text></Shell>);
    const menu = () => screen.getByRole("button", { name: "Overview" });
    await fireEvent(menu(), "focus");
    expect(style(menu())).toMatchObject({ outlineWidth: 2, outlineColor: colors.focus, outlineOffset: 2 });
    await fireEvent.press(menu());
    const item = () => screen.getByRole("menuitem", { name: "Access" });
    await fireEvent(item(), "focus");
    expect(style(item())).toMatchObject({ outlineWidth: 2, outlineColor: colors.focus, outlineOffset: -2 });
    // The scrim closes the menu by pointer or for a screen reader; from the keyboard, Escape does.
    expect(screen.getByRole("button", { name: "Close the menu" }).props.focusable).toBe(false);
  });

  it("stage 5: a navigation text link is at least 44 by 44, a short one (a crumb) as wide as it is tall", async () => {
    await render(<TextLink label="Hosts" onPress={jest.fn()} />);
    expect(StyleSheet.flatten(screen.getByLabelText("Hosts").props.style)).toMatchObject({ minHeight: 44, minWidth: 44 });
  });

  const ink = (label: string) => (StyleSheet.flatten(screen.getByText(label).props.style) as { color?: string }).color;
  const fill = (label: string) => (StyleSheet.flatten(screen.getByLabelText(label).props.style) as { backgroundColor?: string }).backgroundColor;

  it("take the design's four meanings (Figma App / Button): Primary, Secondary, DangerQuiet offering a removal, Danger confirming it; never a removal in the primary color", async () => {
    await render(
      <>
        <Button label="Continue" primary onPress={jest.fn()} />
        <Button label="Previous step" onPress={jest.fn()} />
        <Button label="Forget this Host…" danger="quiet" onPress={jest.fn()} />
        <Button label="Forget on this device" danger="confirm" onPress={jest.fn()} />
      </>,
    );
    expect([fill("Continue"), ink("Continue")]).toEqual([colors.primary, colors.onPrimary]);
    expect([fill("Previous step"), ink("Previous step")]).toEqual([colors.action, colors.text]);
    expect([fill("Forget this Host…"), ink("Forget this Host…")]).toEqual([colors.action, colors.dangerQuiet]);
    expect([fill("Forget on this device"), ink("Forget on this device")]).toEqual([colors.destructive, colors.onDestructive]);
  });

  it("under way: the task in words in the label's place, a bar, said busy, and no second press until it ends", async () => {
    const onPress = jest.fn();
    const shown = await render(<Button label="Save" busy="Saving…" onPress={onPress} primary />);
    const button = screen.getByLabelText("Saving…");
    expect(screen.queryByText("Save")).toBeNull();
    expect(button.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    expect(StyleSheet.flatten(button.props.style).opacity).toBeUndefined(); // Not dimmed as disabled
    await fireEvent.press(button);
    expect(onPress).not.toHaveBeenCalled();

    await shown.rerender(<Button label="Save" busy={null} onPress={onPress} primary />);
    expect(screen.getByLabelText("Save").props.accessibilityState).toMatchObject({ busy: false, disabled: false });
    await fireEvent.press(screen.getByLabelText("Save"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("review of 68fce750, item 1: a grouped row keeps its identity (its focus, its state) when rows before it are added or removed, shown or hidden; a hidden row no space and no hairline", async () => {
    let born = 0;
    // A row that says when it was made: made again, it says another number.
    function Probe({ label }: { readonly label: string }) {
      const [made] = useState(() => (born += 1));
      return <SettingRow label={label} value={String(made)} />;
    }
    const list = (requests: readonly string[], invite: boolean) => (
      <RowGroup>
        {requests.map((id) => (
          <SettingRow key={id} label={`Request ${id}`} onPress={jest.fn()} />
        ))}
        {invite ? <SettingRow label="Invitation" onPress={jest.fn()} /> : null}
        <SettingRow key="d1" label="Old laptop" onPress={jest.fn()} />
        <Probe key="d2" label="Kitchen iPad" />
      </RowGroup>
    );
    const focused = () => StyleSheet.flatten(screen.getByLabelText("Old laptop").props.style).outlineWidth === 2;
    const shown = await render(list(["r1"], false));
    await fireEvent(screen.getByLabelText("Old laptop"), "focus");
    expect(focused()).toBe(true);
    expect(screen.getByLabelText("Kitchen iPad, 1")).toBeTruthy();

    for (const [requests, invite, rows] of [
      [["r0", "r1"], false, 4], // A request added before
      [["r0", "r1"], true, 5], // The invitation shown before
      [["r1"], false, 3], // Both gone again
      [[], false, 2], // None before
    ] as const) {
      await shown.rerender(list(requests, invite));
      expect([requests, invite, focused()]).toEqual([requests, invite, true]);
      expect(screen.getByLabelText("Kitchen iPad, 1")).toBeTruthy(); // Never made again
      expect(rowGroupOf(screen.getByLabelText("Old laptop"))).toMatchObject({ hairlines: rows - 1 });
      expect(rowGroupOf(screen.getByLabelText("Old laptop")).rows).toHaveLength(rows);
    }
  });

  it("review of 68fce750, item 1: two fragments' rows of one key stay apart (each fragment its own key scope), and a fragment's rows join the group's hairlines", async () => {
    const said = jest.spyOn(console, "error").mockImplementation(() => undefined);
    await render(
      <RowGroup>
        <>
          <SettingRow key="a" label="First of one" />
          <SettingRow key="b" label="Second of one" />
        </>
        <>
          <SettingRow key="a" label="First of another" />
        </>
      </RowGroup>,
    );
    expect(said.mock.calls.filter((call) => /same key/.test(String(call[0])))).toEqual([]);
    expect(rowGroupOf(screen.getByLabelText("First of one"))).toEqual({ rows: ["First of one", "Second of one", "First of another"], hairlines: 2 });
    said.mockRestore();
  });

  it("review of 68fce750, item 3: a navigation text link's focus is its own outline, 2 points of brand blue inside it (App / Settings / Navigation text action), a button's the light ring around it", async () => {
    await render(
      <>
        <TextLink label="Back to app" icon="back" strong onPress={jest.fn()} />
        <Button label="Continue" primary onPress={jest.fn()} />
      </>,
    );
    await fireEvent(screen.getByLabelText("Back to app"), "focus");
    expect(StyleSheet.flatten(screen.getByLabelText("Back to app").props.style)).toMatchObject({ outlineColor: colors.linkFocus, outlineStyle: "solid", outlineWidth: 2, outlineOffset: -2 });
    await fireEvent(screen.getByLabelText("Continue"), "focus");
    expect(StyleSheet.flatten(screen.getByLabelText("Continue").props.style)).toMatchObject({ outlineColor: colors.focus, outlineWidth: 2, outlineOffset: 2 });
    expect([colors.linkFocus, colors.focus]).toEqual(["#2563eb", "#93c5fd"]);
  });

  it("a panel with only its note gives it the whole panel, never beside an empty half (Access without permission)", async () => {
    mockWidth.value = 1440;
    await render(
      <Panel side={<Note title="Good to know">Ask a permitted device to manage access.</Note>}>{[]}</Panel>,
    );
    let node = screen.getByText("Good to know").parent;
    while (node !== null && (StyleSheet.flatten(node.props.style) as { borderWidth?: number } | undefined)?.borderWidth !== 1) node = node.parent;
    expect(node).not.toBeNull();
    expect(StyleSheet.flatten(node!.props.style).flexDirection).toBeUndefined(); // Not split into two halves
  });

  it("hovered and pressed draw their edge over the fill, never moving the label; a long label wraps and the button grows", async () => {
    await render(<Button label="Request removal again for every saved route of this Host" onPress={jest.fn()} />);
    const button = screen.getByLabelText("Request removal again for every saved route of this Host");
    expect(StyleSheet.flatten(button.props.style).borderWidth).toBeUndefined(); // No edge of its own to move the label
    expect(StyleSheet.flatten(screen.getByText(/^Request removal again/).props.style).flexShrink).toBe(1);
    expect(screen.getByText(/^Request removal again/).props.numberOfLines).toBeUndefined(); // Wraps, never cut
    // Its edge: a layer over the fill, of the hovered color once hovered.
    const edge = () => JSON.stringify(screen.toJSON()).includes(`"borderColor":"${colors.hoverEdge}"`);
    expect(edge()).toBe(false);
    await fireEvent(button, "hoverIn");
    expect(edge()).toBe(true);
    expect(StyleSheet.flatten(screen.getByLabelText(/^Request removal again/).props.style).borderWidth).toBeUndefined();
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

  it("says its state in the App's language", async () => {
    const zh = (value: boolean) => (
      <TextProvider language="zh-Hans" system="zh-Hans">
        <Toggle label="减少动态效果" value={value} onChange={jest.fn()} />
      </TextProvider>
    );
    const shown = await render(zh(false));
    expect(screen.getByText("关")).toBeTruthy();
    await shown.rerender(zh(true));
    expect(screen.getByText("开")).toBeTruthy();
    expect(englishShown()).toEqual([]);
  });
});

describe("first use", () => {
  /** Anything that runs, installs or acts beyond this App, or a command to type. */
  const ACTING = /^(Install on|Start|Stop|Update|Upgrade|Check for updates|Run Doctor|Microphone|Open AlphaAvatar)/;
  const COMMAND = /alphaavatar (host|setup|doctor)|curl |install\.sh/;
  const rows = () => screen.getAllByRole("button").map((button) => (button.props.accessibilityLabel as string).split(", ")[0]!).filter((label) => label !== "Close Onboarding" && !/^(Interaction|Workbench|Settings)$/.test(label));

  it("K0 (Figma 5948:25260): Add a Host's ways in, three headed groups of rows, each to its page; no step label, no note, no CLI step", async () => {
    await render(<WelcomeScreen hasHosts={false} scans={false} />);
    expect(screen.getByText("Add a Host")).toBeTruthy();
    expect(screen.getByText("Choose how to find the other device. You’ll review it before requesting access.")).toBeTruthy();
    expect(screen.queryByText(/STEP 1 OF 3/i)).toBeNull();
    for (const group of ["Nearby", "With an invitation", "More options"]) expect(screen.getByRole("header", { name: group })).toBeTruthy();
    // Without a code scanner (a browser, a computer), the camera row says it cannot scan here.
    expect(rows()).toEqual(["Find nearby devices", "Can’t scan a code?", "Open an invitation", "Enter details", "Get AlphaAvatar"]);
    expect(screen.queryByText(COMMAND)).toBeNull();
    await fireEvent.press(screen.getByLabelText(/^Find nearby devices, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/nearby"); // A browser's page there says it cannot look
    await fireEvent.press(screen.getByLabelText(/^Can’t scan a code\?, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/scan"); // Its page says the camera cannot be used
    await fireEvent.press(screen.getByLabelText(/^Open an invitation, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/pair"); // Within getting started: in its place.
    await fireEvent.press(screen.getByLabelText(/^Enter details, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/pair?mode=manual");
    await fireEvent.press(screen.getByLabelText(/^Get AlphaAvatar, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/install");
  });

  it("K0: Scan an invitation where this App has a code scanner; Saved Hosts only once Hosts are saved", async () => {
    await render(<WelcomeScreen hasHosts scans />);
    expect(rows()).toEqual(["Find nearby devices", "Scan an invitation", "Open an invitation", "Enter details", "Saved Hosts", "Get AlphaAvatar"]);
    await fireEvent.press(screen.getByLabelText(/^Scan an invitation, /));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/scan");
    await fireEvent.press(screen.getByLabelText(/^Saved Hosts, /));
    expect(mockRouter.push).toHaveBeenLastCalledWith("/settings/hosts"); // Settings opened over it
  });

  it("O10 on a computer: where to install, the downloads (the quick start), no command and no install or open button", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    await render(<InstallScreen client="desktop" share={null} />);
    expect(screen.getByText("Get AlphaAvatar")).toBeTruthy();
    expect(screen.getByLabelText("This computer").props.accessibilityState).toEqual({ checked: true });
    expect(screen.getByText("Install AlphaAvatar")).toBeTruthy();
    expect(screen.getByText("AlphaAvatar already installed")).toBeTruthy();
    expect(screen.queryByText(COMMAND)).toBeNull();
    expect(buttons().filter((label) => ACTING.test(label))).toEqual([]);
    await fireEvent.press(screen.getByLabelText("Available downloads"));
    expect(open).toHaveBeenCalledWith(QUICK_START);

    // Review of 0c75c441, item 3: each branch's two rows (a fragment) one panel, a hairline between.
    expect(rowGroupOf(screen.getByLabelText(/^Install AlphaAvatar, /))).toEqual({ rows: [expect.stringMatching(/^Install AlphaAvatar, /), expect.stringMatching(/^AlphaAvatar already installed, /)], hairlines: 1 });

    // Another device: its download page shared, or an invitation opened.
    await fireEvent.press(screen.getByLabelText("Another device"));
    expect(screen.getByText("Send the download page")).toBeTruthy();
    expect(rowGroupOf(screen.getByLabelText(/^Send the download page, /))).toEqual({ rows: [expect.stringMatching(/^Send the download page, /), expect.stringMatching(/^A Host is already available, /)], hairlines: 1 });
    await fireEvent.press(screen.getByLabelText("Open invitation"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/pair");
  });

  it("O10 in a browser the Host on this computer serves: AlphaAvatar already installed, authorize this browser there, without a code", async () => {
    const authorize = jest.fn();
    await render(<InstallScreen client="browser" share={null} onAuthorizeHere={authorize} />);
    expect(screen.getByText(/The Host on this computer opened this page/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Authorize this browser"));
    expect(authorize).toHaveBeenCalledTimes(1);
    await render(<InstallScreen client="browser" share={null} />);
    expect(screen.queryByLabelText("Authorize this browser")).toBeNull();
  });

  it("O11 on a phone: a computer is the Host; its download page shared, an invitation opened", async () => {
    const share = jest.fn(async (_text: string, _title: string) => "shared" as const);
    await render(<InstallScreen client="mobile" share={share} />);
    expect(screen.getByText("Use a computer as your Host")).toBeTruthy();
    expect(screen.queryByLabelText("This computer")).toBeNull();
    expect(screen.queryByText(COMMAND)).toBeNull();
    await fireEvent.press(screen.getByLabelText("Share link"));
    expect(share).toHaveBeenCalledWith(QUICK_START, "Get AlphaAvatar");
    await fireEvent.press(screen.getByLabelText("Open invitation"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/pair");
  });

  it("review of 3acfe649, item 7: O11's sharing dismissed says nothing; failed, it says so and shows the link to copy by hand", async () => {
    const share = jest.fn(async (_text: string, _title: string): Promise<"shared" | "not_shared" | "failed"> => "not_shared");
    await render(<InstallScreen client="mobile" share={share} />);
    await fireEvent.press(screen.getByLabelText("Share link"));
    expect(screen.queryByText(/Couldn't open sharing/)).toBeNull();
    expect(screen.queryByText(QUICK_START)).toBeNull();
    share.mockImplementation(async () => "failed");
    await fireEvent.press(screen.getByLabelText("Share link"));
    expect(screen.getByText("Couldn't open sharing. Select the link below and copy it.")).toBeTruthy();
    expect(screen.getByText(QUICK_START).props.selectable).toBe(true);
  });

  it("in Chinese: Add a Host and Get AlphaAvatar show no English the Chinese says otherwise", async () => {
    await render(
      <TextProvider language="zh-Hans" system="zh-Hans">
        <WelcomeScreen hasHosts={false} scans={false} />
      </TextProvider>,
    );
    expect(englishShown()).toEqual([]);
    await render(
      <TextProvider language="zh-Hans" system="zh-Hans">
        <InstallScreen client="desktop" share={null} />
      </TextProvider>,
    );
    expect(englishShown()).toEqual([]);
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
    const shown = await render(<SettingsScreen />);
    await fireEvent.press(screen.getByLabelText("Back to app"));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/"); // Where the App opens decides
    await shown.rerender(<WelcomeScreen hasHosts={false} scans={false} />);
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
    // The path in the header, then the page above again over the content (Figma "← Preferences",
    // Large and Laptop only), the same way up.
    expect(links()).toEqual(["Back to app", "Settings", "Preferences", "Preferences"]);
    expect(screen.getByRole("header", { name: "Language" })).toBeTruthy();
    expect(screen.getByText("This App")).toBeTruthy();
    expect(others()).toEqual([]);
    // Review of 68fce750, item 3: each a navigation text link, its focus its own outline inside it.
    for (const name of ["Back to app", "Settings", "Preferences"]) {
      await fireEvent(screen.getAllByRole("link", { name })[0]!, "focus");
      expect([name, StyleSheet.flatten(screen.getAllByRole("link", { name })[0]!.props.style)]).toEqual([name, expect.objectContaining({ outlineColor: colors.linkFocus, outlineWidth: 2, outlineOffset: -2 })]);
    }

    await fireEvent.press(screen.getAllByRole("link", { name: "Preferences" })[1]!); // Over the content
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/preferences");
    await fireEvent.press(screen.getAllByRole("link", { name: "Preferences" })[0]!); // In the path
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
    // Each page above a target of its own (at least 8 at each side, the handoff's §3), the path set
    // back by as much: its first word where the subtitle's is; one gap apart, separators included.
    expect(flat(path).columnGap).toBeGreaterThan(0);
    // The path's links (the page above over the content is apart from it).
    for (const link of screen.getAllByRole("link").filter((link) => link.props.accessibilityLabel !== "Back to app" && flat(link.parent!).alignSelf !== "flex-start")) {
      expect(link.parent).toBe(path);
      expect(flat(link).paddingHorizontal).toBeGreaterThanOrEqual(8);
      expect(flat(path).marginLeft).toBe(-flat(link).paddingHorizontal);
    }
    expect(flat(title).paddingHorizontal ?? 0).toBe(0);

    await shown.rerender(<SettingsScreen />);
    const root = screen.getAllByRole("header", { name: "Settings" })[0]!;
    expect(flat(root.parent!).marginLeft ?? 0).toBe(0);
  });

  it("at 1024: no column; the path, then Back to app at the header's end; a Host's functions behind its menu in the header's middle, unnumbered; this App's pages, none (Figma S01, C04, Compact header 5620:136838)", async () => {
    mockWidth.value = 1024;
    const shown = await render(language());
    expect(links()).toEqual(["Settings", "Preferences", "Back to app"]);
    expect(screen.getByRole("header", { name: "Language" })).toBeTruthy();
    expect(screen.queryAllByRole("button").filter((button) => button.props.accessibilityHint === "Shows the pages of This App")).toEqual([]);
    await shown.unmount();

    await render(
      <HostShell entry={savedHost()} page="setup" problem={null} onRetry={jest.fn()}>
        <Text>Page</Text>
      </HostShell>,
    );
    const menu = screen.getByRole("button", { name: "Setup" });
    expect(menu.props.accessibilityHint).toBe("Shows the pages of My Mac");
    expect(screen.queryByText(/^0\d /)).toBeNull();
    await fireEvent.press(menu);
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.props.accessibilityLabel)).toEqual(["Overview", "Access", "Avatar", "Setup"]);
    expect(items[3]!.props.accessibilityHint).toBe("The page shown");
    expect(screen.getByText("Current")).toBeTruthy();
    await fireEvent.press(items[0]!);
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/host/host-a");
    expect(screen.queryByRole("menuitem")).toBeNull(); // Closed by choosing
    expect(others()).toEqual([]);
  });

  it("the compact header (Figma Settings / Compact header 5620:136846, 5620:136838): the page above on the left, the functions' menu in the middle, Back to app a round button on the right; none of them in the page", async () => {
    const header = () => screen.getByTestId("compact-header");
    for (const width of [390, 1024]) {
      mockWidth.value = width;
      const shown = await render(
        <HostShell entry={savedHost()} page="access" problem={null} onRetry={jest.fn()}>
          <Text>Page</Text>
        </HostShell>,
      );
      const [left, middle, right] = header().children as unknown as { props: { children: unknown } }[];
      const inside = (part: unknown, name: string) => within(part as never).queryByLabelText(name) !== null;
      // A phone: the page just above, alone, on one line (said whole); a tablet: the path.
      expect(inside(left, "My Mac")).toBe(true);
      // Each label one line, at most its role's width (Figma: text nodes, not the controls): on a
      // phone the page above 80 and the directory 104; on a tablet each ancestor 96, the page
      // above 180, the directory 440. Said whole: the link's or the button's name is the full one.
      const widest = (part: unknown, text: string) => {
        const shown = within(part as never).getByText(text);
        return [shown.props.numberOfLines, StyleSheet.flatten(shown.props.style).maxWidth];
      };
      if (width === 390) {
        expect(widest(left, "My Mac")).toEqual([1, 80]);
        expect(widest(middle, "Access")).toEqual([1, 104]);
      } else {
        expect(inside(left, "Hosts")).toBe(true);
        expect(widest(left, "Hosts")).toEqual([1, 96]);
        expect(widest(left, "My Mac")).toEqual([1, 180]);
        expect(widest(middle, "Access")).toEqual([1, 440]);
        // The path's separators are never read, on the Web too.
        for (const mark of screen.getAllByText("›", { includeHiddenElements: true })) expect(mark.props["aria-hidden"]).toBe(true);
      }
      expect(screen.getByRole("link", { name: "My Mac" })).toBeTruthy();
      expect(inside(middle, "Access")).toBe(true);
      // The directory's label on one line too, an ellipsis where a large text leaves no room, never
      // over its neighbours (the user's 320-wide report); said whole.
      expect(within(middle as never).getByText("Access").props.numberOfLines).toBe(1);
      expect(screen.getByRole("button", { name: "Access" }).props.accessibilityHint).toBe("Shows the pages of My Mac");
      expect(inside(right, "Back to app")).toBe(true);
      expect(within(right as never).queryByText("Back to app")).toBeNull(); // An icon, said as Back to app
      await shown.unmount();
    }
  });

  it("review of fcbc9198: a page's content starts 24 below its header on a laptop or a tablet and 16 on a phone, its sides the layout's, the safe area's bottom counted once", async () => {
    for (const [width, start, side] of [
      [1440, 24, layoutFor(1440).gutter],
      [1024, 24, layoutFor(1024).gutter],
      [390, 16, layoutFor(390).gutter],
    ] as const) {
      mockWidth.value = width;
      const shown = await render(
        <HostShell entry={savedHost()} page="access" problem={null} onRetry={jest.fn()}>
          <Text>Page</Text>
        </HostShell>,
      );
      const content = StyleSheet.flatten(screen.getByTestId("page-scroll").props.contentContainerStyle) as ViewStyle;
      expect(content).toMatchObject({ paddingTop: start, paddingHorizontal: side, paddingBottom: start }); // No bottom inset in tests: counted once
      expect(content.padding).toBeUndefined();
      await shown.unmount();
    }
  });

  it("review of fcbc9198: with Reduce Transparency a secondary button keeps an opaque edge at rest and hovered and a stronger one pressed, the compact header's buttons theirs at rest and hovered; a row entry's face opaque, never dimmed", async () => {
    const opaque = (color: unknown) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color);
    type Part = { readonly props: { readonly style?: unknown }; readonly children?: readonly (Part | string)[] };
    const flat = (style: unknown) => StyleSheet.flatten((typeof style === "function" ? (style as (state: { pressed: boolean }) => unknown)({ pressed: false }) : style) as ViewStyle) as ViewStyle & { opacity?: number };
    // A button's edge: the view over its fill that draws it.
    const edgeOf = (button: Part) => (button.children ?? []).map((child) => (typeof child === "string" ? null : flat(child.props.style))).find((style) => style !== null && (style.borderWidth ?? 0) > 0);
    mockWidth.value = 390;
    await render(
      <OwnReductionsProvider value={{ motion: false, transparency: true }}>
        <HostShell entry={savedHost()} page="access" problem={null} onRetry={jest.fn()}>
          <Button label="Keep" onPress={jest.fn()} />
          <RowGroup>
            <SettingRow label="Devices" onPress={jest.fn()} />
          </RowGroup>
        </HostShell>
      </OwnReductionsProvider>,
    );
    const keep = () => screen.getByRole("button", { name: "Keep" }) as unknown as Part;
    const rest = edgeOf(keep());
    expect(rest?.borderWidth).toBe(1);
    expect(opaque(rest?.borderColor)).toBe(true);
    await act(async () => fireEvent(screen.getByRole("button", { name: "Keep" }), "hoverIn"));
    expect(edgeOf(keep())?.borderColor).toBe(rest?.borderColor);
    await act(async () => fireEvent(screen.getByRole("button", { name: "Keep" }), "pressIn"));
    const held = edgeOf(keep());
    expect(opaque(held?.borderColor)).toBe(true);
    expect(held?.borderColor).not.toBe(rest?.borderColor);
    for (const name of ["Access", "Back to app"]) {
      const at = () => flat(screen.getByLabelText(name).props.style);
      expect(opaque(at().borderColor)).toBe(true);
      const edge = at().borderColor;
      await act(async () => fireEvent(screen.getByLabelText(name), "hoverIn"));
      expect(opaque(at().backgroundColor)).toBe(true);
      expect(at().borderColor).toBe(edge);
    }
    await act(async () => fireEvent(screen.getByRole("button", { name: "Devices" }), "hoverIn"));
    const hoveredRow = flat(screen.getByRole("button", { name: "Devices" }).props.style);
    expect(hoveredRow.opacity ?? 1).toBe(1);
    expect(opaque(hoveredRow.backgroundColor)).toBe(true);
  });

  it("review of fcbc9198: the functions' menu, once a function is chosen, goes at once as far as anything goes (no press, nothing read) and is taken down once it has faded; the move does not wait for it", async () => {
    mockWidth.value = 390;
    const onPress = jest.fn();
    await render(
      <Shell section="settings" location={{ title: "Access" }} trail={[{ label: "Settings", onPress: jest.fn() }]} nav={{ caption: "My Mac", items: [{ key: "overview", label: "Overview", current: false, onPress }, { key: "access", label: "Access", current: true, onPress: jest.fn() }] }}>
        <Text>Page</Text>
      </Shell>,
    );
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Access" })));
    expect(screen.getAllByRole("menuitem").length).toBe(2);
    await act(async () => fireEvent.press(screen.getByRole("menuitem", { name: "Overview" })));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByRole("menuitem")).toEqual([]); // Read no more while it fades
    await act(async () => new Promise((done) => setTimeout(done, 400)));
    expect(screen.queryAllByRole("menuitem", { includeHiddenElements: true })).toEqual([]);
  });

  it("review of fcbc9198: a page reached through the path fades its content in; one reached otherwise shows it at once", async () => {
    mockWidth.value = 1440;
    const content = () => StyleSheet.flatten(screen.getByTestId("page-content").props.style) as ViewStyle & { opacity?: number };
    const page = (title: string) => (
      <Shell section="settings" location={{ title }} trail={[{ label: "Settings", onPress: jest.fn() }]}>
        <Text>{title}</Text>
      </Shell>
    );
    const first = await render(page("Hosts"));
    expect(content().opacity).toBe(1); // Not after a change of context
    await act(async () => fireEvent.press(screen.getAllByRole("link", { name: "Settings" })[0]!));
    await first.unmount();
    await render(page("Settings"));
    expect(content().opacity).toBe(0);
    await act(async () => new Promise((done) => setTimeout(done, 400)));
    expect(content().opacity).toBe(1);
  });

  it("review of ad7a96fc: with Reduce Transparency the compact header's buttons keep opaque faces at rest, hovered and pressed, never a see-through press; a secondary button's too, under way included", async () => {
    const opaque = (color: unknown) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color);
    const faceOf = (node: { props: { style: unknown } }, pressed = false) => StyleSheet.flatten((typeof node.props.style === "function" ? (node.props.style as (state: { pressed: boolean }) => unknown)({ pressed }) : node.props.style) as ViewStyle) as ViewStyle & { opacity?: number };
    mockWidth.value = 390;
    await render(
      <OwnReductionsProvider value={{ motion: false, transparency: true }}>
        <HostShell entry={savedHost()} page="access" problem={null} onRetry={jest.fn()}>
          <Text>Page</Text>
          <Button label="Save" onPress={() => new Promise(() => undefined)} />
        </HostShell>
      </OwnReductionsProvider>,
    );
    for (const name of ["Access", "Back to app"]) {
      const button = screen.getByLabelText(name);
      for (const pressed of [false, true]) {
        const face = faceOf(button as never, pressed);
        expect(opaque(face.backgroundColor)).toBe(true);
        expect(face.opacity ?? 1).toBe(1);
      }
      await act(async () => fireEvent(button, "hoverIn"));
      expect(opaque(faceOf(screen.getByLabelText(name) as never).backgroundColor)).toBe(true);
    }
    const save = () => screen.getByRole("button", { name: /Save|Working/ });
    expect(opaque(faceOf(save() as never).backgroundColor)).toBe(true);
    await act(async () => fireEvent(save(), "hoverIn"));
    expect(opaque(faceOf(save() as never).backgroundColor)).toBe(true);
    await act(async () => fireEvent(save(), "pressIn"));
    expect(opaque(faceOf(save() as never).backgroundColor)).toBe(true);
    await act(async () => fireEvent.press(save()));
    expect(save().props.accessibilityState).toMatchObject({ busy: true });
    expect(opaque(faceOf(save() as never).backgroundColor)).toBe(true);
  });

  it("review of ad7a96fc: the column's chosen face stands behind the destination shown, one face, opaque with Reduce Transparency; the destination keeps no face of its own then", async () => {
    mockWidth.value = 1440;
    await render(
      <OwnReductionsProvider value={{ motion: true, transparency: true }}>
        <HostShell entry={savedHost()} page="access" problem={null} onRetry={jest.fn()}>
          <Text>Page</Text>
        </HostShell>
      </OwnReductionsProvider>,
    );
    const rows = screen.getAllByRole("button").filter((one) => one.props.accessibilityState?.selected === true);
    expect(rows.map((one) => one.props.accessibilityLabel)).toEqual(["Access"]);
    await act(async () => fireEvent(rows[0]!, "layout", { nativeEvent: { layout: { x: 0, y: 96, width: 200, height: 44 } } }));
    const face = StyleSheet.flatten(screen.getByTestId("selection-face", { includeHiddenElements: true }).props.style) as ViewStyle & { top?: unknown };
    expect(face).toMatchObject({ position: "absolute", top: 96, height: 44 });
    expect(/^#[0-9a-f]{6}$/i.test(String(face.backgroundColor))).toBe(true);
    const own = StyleSheet.flatten(screen.getByRole("button", { name: "Access", selected: true }).props.style) as ViewStyle;
    expect(own.backgroundColor).toBe("transparent");
  });

  it("review of 2b15ffb9: A → B → C before B is reached: C's face turns from where the face is drawn then (its place and stretch), never from B's place, nothing of B finishing after", async () => {
    jest.useFakeTimers();
    try {
      mockWidth.value = 1440;
      const page = (shown: "overview" | "access" | "avatar") => (
        <HostShell entry={savedHost()} page={shown} problem={null} onRetry={jest.fn()}>
          <Text>Page</Text>
        </HostShell>
      );
      const ROWS = { Overview: 48, Access: 96, Avatar: 144 } as const;
      const placed = async () => {
        for (const [name, y] of Object.entries(ROWS)) await act(async () => fireEvent(screen.getByRole("button", { name }), "layout", { nativeEvent: { layout: { x: 0, y, width: 200, height: 44 } } }));
      };
      const face = () => StyleSheet.flatten(screen.getByTestId("selection-face", { includeHiddenElements: true }).props.style) as ViewStyle & { top: number; transform?: { scaleY: number }[] };
      const a = await render(page("overview"));
      await placed();
      await act(async () => void jest.advanceTimersByTime(1000));
      expect(face().top).toBe(48);
      await a.unmount();
      const b = await render(page("access"));
      await placed();
      await act(async () => void jest.advanceTimersByTime(90)); // On its way to B
      const midway = face().top;
      expect(midway).toBeGreaterThan(48);
      expect(midway).toBeLessThan(96);
      await b.unmount();
      await render(page("avatar"));
      await placed(); // Drawn once its destination is placed
      expect(face().top).toBe(midway); // From where it was drawn, not from B's 96
      await act(async () => void jest.advanceTimersByTime(40));
      const turning = face().top;
      expect(turning).toBeGreaterThan(midway); // Straight on to C, never back to B
      await act(async () => void jest.advanceTimersByTime(1000));
      expect(face().top).toBe(144);
      expect(face().transform?.[0]?.scaleY ?? 1).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("the compact header keeps its middle centered while the room allows (the right as wide as the left), and moves it right of a long left (the right its button alone), never shortening the left while the three fit", async () => {
    mockWidth.value = 390;
    // The text at its usual size (React Native's test default is twice it).
    const usual = { width: 390, height: 844, scale: 3, fontScale: 1 };
    Dimensions.set({ window: usual, screen: usual });
    await render(
      <HostShell entry={savedHost()} page="access" problem={null} onRetry={jest.fn()}>
        <Text>Page</Text>
      </HostShell>,
    );
    const header = screen.getByTestId("compact-header");
    const [left] = header.children as unknown as { props: { onLayout?: (event: unknown) => void } }[];
    const layout = (width: number) => ({ nativeEvent: { layout: { width, height: 44, x: 0, y: 0 } } });
    const right = () => (StyleSheet.flatten(screen.getByTestId("compact-right").props.style) as { width?: number }).width;
    // A phone 390 wide: 362 inside the header's padding (12 and 16); the directory 110 on one line
    // (a label of 64, 12 inside at each side, its arrow 8 apart: the handoff's §10),
    // measured in a room wide enough for one line (in none, a browser measures a Chinese label one
    // character wide), its own width, never stretched to the room's.
    expect(StyleSheet.flatten(screen.getByTestId("compact-measure-room", { includeHiddenElements: true }).props.style)).toMatchObject({ width: 10_000, alignItems: "flex-start" });
    // Never read: the measuring copy is hidden from screen readers on the Web too (aria-hidden).
    expect(screen.getByTestId("compact-measure-box", { includeHiddenElements: true }).props["aria-hidden"]).toBe(true);
    await act(async () => header.props.onLayout(layout(390)));
    await act(async () => screen.getByTestId("compact-measure", { includeHiddenElements: true }).props.onLayout(layout(64))); // Unseen, unread
    await act(async () => left!.props.onLayout?.(layout(96)));
    expect(right()).toBe(96); // 362 − 96 − 110 − 24 − 44 = 88 to spare: the right balances the left
    await act(async () => left!.props.onLayout?.(layout(180)));
    expect(right()).toBe(48); // 4 to spare: the right takes what is left, the middle moves right
    await act(async () => left!.props.onLayout?.(layout(213)));
    expect(right()).toBe(44); // None to spare: the right is its button alone

    // The middle keeps its whole label while the left can shorten (to 84); short even then (a large
    // text on a phone 320 wide: 292 inside), it takes what the left at its shortest leaves (Figma:
    // the two controls share 224 there, 84 + 140).
    const kept = () => (StyleSheet.flatten(screen.getByTestId("compact-middle").props.style) as { minWidth?: number }).minWidth;
    expect(kept()).toBe(110); // 362 − 84 − 24 − 44 = 210 to keep it in: all of its 110
    const large = { width: 320, height: 844, scale: 3, fontScale: 2 };
    await act(async () => Dimensions.set({ window: large, screen: large }));
    await act(async () => header.props.onLayout(layout(320)));
    await act(async () => screen.getByTestId("compact-measure", { includeHiddenElements: true }).props.onLayout(layout(140)));
    expect(kept()).toBe(140); // 292 − 84 − 24 − 44 = 140, short of its 146 (a label of 104 at most, 10 inside at each side, its arrow)
  });

  it("review of a96a7828: Settings itself lists its pages in its body, so no menu repeats them on a tablet or a phone; nor do its pages, which go up to it (Figma S01 3390:56883, C04 3390:56919)", async () => {
    const menus = () => screen.queryAllByRole("button").filter((button) => button.props.accessibilityHint === "Shows the pages of This App");
    for (const width of [1024, 390]) {
      mockWidth.value = width;
      const shown = await render(<SettingsScreen />);
      expect(menus()).toEqual([]);
      expect(screen.getByLabelText(/^Preferences, /)).toBeTruthy(); // The body's entries
      expect(screen.getByLabelText(/^Hosts, /)).toBeTruthy();
      await shown.rerender(language());
      expect(menus()).toEqual([]);
      expect(screen.getByLabelText(width === 390 ? "Preferences" : "Settings")).toBeTruthy(); // Up instead
      await shown.unmount();
    }
  });

  it("at 390: only the page just above, and Back to app; Settings itself names its page", async () => {
    mockWidth.value = 390;
    const shown = await render(language());
    expect(links()).toEqual(["Preferences", "Back to app"]);
    expect(others()).toEqual([]);
    // Review of 68fce750, item 3: the parent's back and Back to app (pills) are navigation text links too.
    for (const name of ["Preferences", "Back to app"]) {
      await fireEvent(screen.getByRole("link", { name }), "focus");
      expect([name, StyleSheet.flatten(screen.getByRole("link", { name }).props.style)]).toEqual([name, expect.objectContaining({ outlineColor: colors.linkFocus, outlineWidth: 2, outlineOffset: -2 })]);
    }
    await fireEvent.press(screen.getByRole("link", { name: "Preferences" }));
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/settings/preferences");

    await shown.rerender(<SettingsScreen />);
    expect(links()).toEqual(["Back to app"]);
    expect(screen.getAllByRole("header", { name: "Settings" }).length).toBeGreaterThan(0);
  });
});

describe("Settings", () => {
});
