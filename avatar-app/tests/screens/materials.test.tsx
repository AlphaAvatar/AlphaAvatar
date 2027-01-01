/**
 * Surfaces and motion as the Brand System draws them (Product UI Colors & Materials 1238:66,
 * Liquid glass & motion 1625:87, App / Surface / Overlay glass and Reduced transparency
 * 3999:6109), and as the system's Reduce Transparency and Reduce Motion change them: glass panels,
 * the navigation column and what opens over a page; opaque with no blur when transparency is
 * reduced, edges and shadows kept; what opens rising and fading in, or only fading, briefly.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, Platform, StyleSheet, Text, type ViewStyle } from "react-native";

import { Panel } from "../../src/components/content/blocks";
import { Dialog } from "../../src/components/controls/dialog";
import { Button, Toggle } from "../../src/components/controls/inputs";
import { OwnReductionsProvider } from "../../src/components/shell/layout";
import { TextProvider } from "../../src/i18n";
import { material, materials, motion } from "../../src/theme";

jest.mock("react-native-safe-area-context", () => jest.requireActual<{ default: unknown }>("react-native-safe-area-context/jest/mock").default);

type Listener = (value: boolean) => void;
const listeners: Record<string, Listener[]> = {};

/** The system's settings as this test sets them, followed as they change. */
function system({ transparency = false, motion: reducedMotion = false }: { readonly transparency?: boolean; readonly motion?: boolean }) {
  jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(transparency);
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(reducedMotion);
  jest.spyOn(AccessibilityInfo, "addEventListener").mockImplementation(((event: string, listener: Listener) => {
    (listeners[event] ??= []).push(listener);
    return { remove: () => (listeners[event] = (listeners[event] ?? []).filter((one) => one !== listener)) };
  }) as never);
}

afterEach(() => {
  jest.restoreAllMocks();
  for (const event of Object.keys(listeners)) delete listeners[event];
});

const styleOf = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style) as ViewStyle & { opacity?: number };

describe("materials", () => {
  it("panels and overlays are glass: a translucent fill, a drop shadow and a top highlight; the navigation column is edge-attached, with no shadow", () => {
    expect(material("panel", false)).toEqual({ backgroundColor: "#12162085", borderColor: "#ffffff11", boxShadow: materials.shadow });
    expect(material("overlay", false)).toEqual({ backgroundColor: "#121620b8", borderColor: "#ffffff1f", boxShadow: materials.shadow });
    expect(material("navigation", false)).toEqual({ backgroundColor: "#ffffff0b", borderColor: "#ffffff11" });
    expect(materials.shadow).toBe("0px 12px 28px -8px #09132117, inset 0px 1px 0px 0px #ffffff11");
  });

  it("with reduced transparency, every surface is opaque #121620 and keeps its edge and shadow", () => {
    expect(material("panel", true)).toEqual({ backgroundColor: "#121620", borderColor: "#ffffff11", boxShadow: materials.shadow });
    expect(material("overlay", true)).toEqual({ backgroundColor: "#121620", borderColor: "#ffffff1f", boxShadow: materials.shadow });
    expect(material("navigation", true)).toEqual({ backgroundColor: "#121620", borderColor: "#ffffff11" });
  });

  it("on the Web the blur is drawn behind the glass (18, 18 and 32 points), never with reduced transparency", () => {
    jest.replaceProperty(Platform, "OS", "web");
    expect(material("panel", false)).toMatchObject({ backdropFilter: "blur(18px)" });
    expect(material("navigation", false)).toMatchObject({ backdropFilter: "blur(18px)" });
    expect(material("overlay", false)).toMatchObject({ backdropFilter: "blur(32px)" });
    for (const kind of ["panel", "navigation", "overlay"] as const) expect(material(kind, true)).not.toHaveProperty("backdropFilter");
  });

  it("a panel follows the system's Reduce Transparency as it changes", async () => {
    system({});
    await render(
      <Panel>
        <Text testID="inside">Facts</Text>
      </Panel>,
    );
    const panel = () => StyleSheet.flatten(screen.getByTestId("inside").parent!.parent!.props.style) as ViewStyle;
    expect(panel().backgroundColor).toBe(materials.panel.fill);
    await act(async () => listeners.reduceTransparencyChanged?.forEach((listener) => listener(true)));
    expect(panel()).toMatchObject({ backgroundColor: materials.opaque, borderColor: materials.panel.edge, boxShadow: materials.shadow });
  });

  it("a panel is opaque from the first reading when the system already reduces transparency", async () => {
    system({ transparency: true });
    await render(
      <Panel>
        <Text testID="inside">Facts</Text>
      </Panel>,
    );
    await act(async () => undefined);
    expect((StyleSheet.flatten(screen.getByTestId("inside").parent!.parent!.props.style) as ViewStyle).backgroundColor).toBe(materials.opaque);
  });
});

describe("what opens over a page", () => {
  const dialog = () => (
    <TextProvider language="en" system="en">
      <Dialog visible title="Revoke this device?" actions={[{ label: "Revoke", onPress: () => undefined }]} onCancel={{ label: "Keep", onPress: () => undefined }} />
    </TextProvider>
  );

  it("is overlay glass, and rises 12 points as it fades in, usable from its first frame", async () => {
    system({});
    await render(dialog());
    expect(styleOf("dialog")).toMatchObject({ backgroundColor: materials.overlay.fill, borderColor: materials.overlay.edge, boxShadow: materials.shadow });
    expect(styleOf("dialog").transform).toEqual([{ translateY: motion.rise }]);
    expect(screen.getByLabelText("Revoke")).toBeTruthy();
  });

  it("with reduced motion, only fades: it never travels", async () => {
    system({ motion: true });
    await render(dialog());
    await act(async () => undefined);
    expect(styleOf("dialog").transform).toEqual([{ translateY: 0 }]);
  });

  it("with reduced transparency, is opaque", async () => {
    system({ transparency: true });
    await render(dialog());
    await act(async () => undefined);
    expect(styleOf("dialog")).toMatchObject({ backgroundColor: materials.opaque, borderColor: materials.overlay.edge });
  });
});

describe("the App's own Reduce motion and Reduce transparency (Preferences)", () => {
  it("reduce as the system's settings do: opaque surfaces, and what opens only fades", async () => {
    system({});
    await render(
      <OwnReductionsProvider value={{ motion: true, transparency: true }}>
        <TextProvider language="en" system="en">
          <Dialog visible title="Revoke this device?" actions={[{ label: "Revoke", onPress: () => undefined }]} onCancel={{ label: "Keep", onPress: () => undefined }} />
        </TextProvider>
      </OwnReductionsProvider>,
    );
    expect(styleOf("dialog")).toMatchObject({ backgroundColor: materials.opaque, transform: [{ translateY: 0 }] });
  });
});

describe("the switch (Figma App / Settings / Toggle control 4474:13952)", () => {
  type Part = { readonly props: { readonly style?: unknown; readonly children?: unknown }; readonly children: readonly Part[] };
  const style = (part: Part) => StyleSheet.flatten(part.props.style as never) as Record<string, unknown>;
  // The switch's row: its name and note, then the switch: the track (its knob inside), the word.
  const parts = () => {
    const [, control] = (screen.getByRole("switch", { name: "Reduce motion" }) as unknown as Part).children;
    const [track, word] = control!.children;
    return { track: track!, knob: track!.children[0]!, word: word! };
  };

  it("is a 48 by 28 track, its 22 point knob at its state's side, then the state in a word", async () => {
    const shown = await render(<Toggle label="Reduce motion" value={false} onChange={() => undefined} />);
    expect(style(parts().track)).toMatchObject({ width: 48, height: 28, borderRadius: 14, backgroundColor: "#ffffff0b", borderColor: "#ffffff1a" });
    expect(style(parts().knob)).toMatchObject({ width: 22, height: 22, borderRadius: 11 });
    expect(style(parts().knob).transform).toBeUndefined();
    expect(parts().word.props.children).toBe("Off");
    await shown.rerender(<Toggle label="Reduce motion" value onChange={() => undefined} />);
    expect(style(parts().track)).toMatchObject({ backgroundColor: "#2563eb" });
    expect(style(parts().knob)).toMatchObject({ transform: [{ translateX: 18 }] });
    expect(parts().word.props.children).toBe("On");
  });
});

describe("a button whose press the page waits on (Figma App / Button, Loading)", () => {
  /** A request under way until the test settles it. */
  const deferred = () => {
    let settle: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => (settle = resolve));
    return { promise, settle };
  };
  const state = (name: string) => screen.getByRole("button", { name }).props.accessibilityState as Record<string, unknown>;

  it("is under way from the press until its request settles: the task in words, no second press; then as it was", async () => {
    const request = deferred();
    const onPress = jest.fn(() => request.promise);
    await render(
      <TextProvider language="en" system="en">
        <Button label="Check status" working="Checking…" primary onPress={onPress} />
      </TextProvider>,
    );
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Check status" })));
    expect(state("Checking…")).toMatchObject({ disabled: true, busy: true });
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Checking…" })));
    expect(onPress).toHaveBeenCalledTimes(1);
    await act(async () => request.settle());
    expect(state("Check status")).toMatchObject({ disabled: false, busy: false });
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Check status" })));
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it("says the controls' general words where the page gives none, in the page's language; a press answering nothing never waits", async () => {
    const request = deferred();
    const page = await render(
      <TextProvider language="zh-Hans" system="en">
        <Button label="保存" onPress={() => request.promise} />
      </TextProvider>,
    );
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "保存" })));
    expect(state("正在处理…")).toMatchObject({ disabled: true, busy: true });
    await act(async () => request.settle());
    const onPress = jest.fn();
    await page.rerender(
      <TextProvider language="en" system="en">
        <Button label="Leave for now" onPress={onPress} />
      </TextProvider>,
    );
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Leave for now" })));
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Leave for now" })));
    expect(onPress).toHaveBeenCalledTimes(2);
    expect(state("Leave for now")).toMatchObject({ disabled: false, busy: false });
  });

  it("is as it was once its request failed, the failure left to whoever sent it", async () => {
    let fail: (error: Error) => void = () => undefined;
    const failing = new Promise<void>((_, reject) => (fail = reject));
    const caught = jest.fn();
    const onPress = () => failing.catch(caught);
    await render(
      <TextProvider language="en" system="en">
        <Button label="Save" working="Saving…" onPress={onPress} />
      </TextProvider>,
    );
    await act(async () => fireEvent.press(screen.getByRole("button", { name: "Save" })));
    expect(state("Saving…")).toMatchObject({ busy: true });
    await act(async () => fail(new Error("refused")));
    expect(caught).toHaveBeenCalledTimes(1);
    expect(state("Save")).toMatchObject({ disabled: false, busy: false });
  });
});
