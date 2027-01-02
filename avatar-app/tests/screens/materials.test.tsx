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
  it("each surface keeps its edge and its shadow (panels and overlays; the edge-attached column none), its fill glass where the backdrop is sampled (the Web), opaque once transparency is reduced", () => {
    // What changes with the setting, whatever the values are (the theme's, from the design).
    jest.replaceProperty(Platform, "OS", "web");
    for (const kind of ["panel", "overlay", "navigation", "floating"] as const) {
      const glass = material(kind, false);
      const opaque = material(kind, true);
      expect(glass.backgroundColor).toBe(materials[kind].fill);
      expect(opaque.backgroundColor).toBe(materials.opaque);
      expect(opaque.borderColor).toBe(glass.borderColor);
      expect(opaque.boxShadow).toBe(glass.boxShadow);
      expect("boxShadow" in glass).toBe(kind !== "navigation");
    }
  });

  it("review of 2b15ffb9: where no backdrop is sampled safely (iOS), every surface is opaque whatever the setting, as the materials degrade: no blur, its edge and shadow kept", () => {
    jest.replaceProperty(Platform, "OS", "ios");
    for (const kind of ["panel", "overlay", "navigation", "floating"] as const) {
      for (const reduced of [false, true]) {
        const surface = material(kind, reduced);
        expect([kind, reduced, surface.backgroundColor]).toEqual([kind, reduced, materials.opaque]);
        expect(surface).not.toHaveProperty("backdropFilter");
        expect(surface.borderColor).toBe(materials[kind].edge);
        expect("boxShadow" in surface).toBe(kind !== "navigation");
      }
    }
  });

  it("on the Web the blur is drawn behind the glass, each surface's own, never with reduced transparency", () => {
    jest.replaceProperty(Platform, "OS", "web");
    for (const kind of ["panel", "navigation", "overlay"] as const) {
      expect(material(kind, false)).toMatchObject({ backdropFilter: `blur(${materials[kind].blur}px)` });
      expect(material(kind, true)).not.toHaveProperty("backdropFilter");
    }
  });

  it("on iOS a panel is opaque from the first, and a control on it follows the system's Reduce Transparency as it changes: its face pre-composited then", async () => {
    system({});
    await render(
      <TextProvider language="en" system="en">
        <Panel>
          <Text testID="inside">Facts</Text>
          <Button label="Check again" onPress={() => undefined} />
        </Panel>
      </TextProvider>,
    );
    const panel = () => StyleSheet.flatten(screen.getByTestId("inside").parent!.parent!.props.style) as ViewStyle;
    const button = () => StyleSheet.flatten(screen.getByRole("button", { name: "Check again" }).props.style) as ViewStyle;
    expect(panel()).toMatchObject({ backgroundColor: materials.opaque, borderColor: materials.panel.edge, boxShadow: materials.shadow });
    const before = button().backgroundColor;
    await act(async () => listeners.reduceTransparencyChanged?.forEach((listener) => listener(true)));
    expect(panel()).toMatchObject({ backgroundColor: materials.opaque, borderColor: materials.panel.edge, boxShadow: materials.shadow });
    expect(button().backgroundColor).not.toBe(before);
    expect(/^#[0-9a-f]{6}$/i.test(String(button().backgroundColor))).toBe(true); // Opaque: no alpha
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

  it("is overlay glass where the backdrop is sampled (the Web; opaque on iOS, its edge and shadow kept), and rises 12 points as it fades in, usable from its first frame", async () => {
    system({});
    const view = await render(dialog());
    expect(styleOf("dialog")).toMatchObject({ backgroundColor: materials.opaque, borderColor: materials.overlay.edge, boxShadow: materials.shadow });
    expect(styleOf("dialog").transform).toEqual([{ translateY: motion.rise }]);
    expect(screen.getByLabelText("Revoke")).toBeTruthy();
    await view.unmount();
    jest.replaceProperty(Platform, "OS", "web");
    await render(dialog());
    expect(styleOf("dialog")).toMatchObject({ backgroundColor: materials.overlay.fill, borderColor: materials.overlay.edge, boxShadow: materials.shadow });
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

describe("a dialog closing (review of 2b15ffb9; the handoff's §4)", () => {
  /** A dialog its owner shows and lets go of, as a page does: closed, its question let go too. */
  function Owner({ shown, onAction, onCancel }: { readonly shown: boolean; readonly onAction: () => void; readonly onCancel: () => void }) {
    return (
      <TextProvider language="en" system="en">
        <Dialog visible={shown} title={shown ? "Revoke this device?" : ""} actions={shown ? [{ label: "Revoke", onPress: onAction }] : []} onCancel={{ label: "Keep", onPress: onCancel }} />
      </TextProvider>
    );
  }
  const drawn = () => screen.queryByTestId("dialog", { includeHiddenElements: true });

  it("takes nothing more at once (no press, no Back, not read), fades out over what it last asked, then is gone; its fade's end does nothing; opened again on its way out, it turns back", async () => {
    system({});
    // Its motion driven where a test reads it (natively elsewhere, the same timing and curve).
    jest.replaceProperty(Platform, "OS", "web");
    jest.useFakeTimers();
    try {
      const onAction = jest.fn();
      const onCancel = jest.fn();
      const view = await render(<Owner shown onAction={onAction} onCancel={onCancel} />);
      await act(async () => void jest.advanceTimersByTime(motion.enter + 50));
      expect(styleOf("dialog").opacity).toBe(1);
      await view.rerender(<Owner shown={false} onAction={onAction} onCancel={onCancel} />);
      // Closed: no longer read, and whatever reaches it does nothing.
      expect(screen.queryByTestId("dialog")).toBeNull();
      expect(drawn()).not.toBeNull();
      expect(screen.getByText("Revoke this device?", { includeHiddenElements: true })).toBeTruthy(); // What it last asked
      await act(async () => fireEvent.press(screen.getByLabelText("Revoke", { includeHiddenElements: true })));
      await act(async () => fireEvent(screen.getByTestId("dialog", { includeHiddenElements: true }), "requestClose"));
      await act(async () => void jest.advanceTimersByTime(motion.exit / 2));
      const going = StyleSheet.flatten(drawn()!.props.style) as ViewStyle & { opacity: number };
      expect(going.opacity).toBeGreaterThan(0);
      expect(going.opacity).toBeLessThan(1);
      // Opened again on its way out: it turns back from where it stands, usable again.
      await view.rerender(<Owner shown onAction={onAction} onCancel={onCancel} />);
      await act(async () => void jest.advanceTimersByTime(20));
      expect((StyleSheet.flatten(drawn()!.props.style) as { opacity: number }).opacity).toBeGreaterThan(going.opacity);
      await act(async () => void jest.advanceTimersByTime(motion.enter));
      expect(screen.getByTestId("dialog")).toBeTruthy();
      // Closed again, to its end: gone, and nothing was done by its coming or going.
      await view.rerender(<Owner shown={false} onAction={onAction} onCancel={onCancel} />);
      await act(async () => void jest.advanceTimersByTime(motion.exit + 50));
      expect(drawn()).toBeNull();
      expect(onAction).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("with reduced motion, goes as it came: fading only, within 100 ms, never travelling", async () => {
    system({});
    jest.replaceProperty(Platform, "OS", "web");
    jest.useFakeTimers();
    const reduced = (shown: boolean) => (
      <OwnReductionsProvider value={{ motion: true, transparency: false }}>
        <Owner shown={shown} onAction={jest.fn()} onCancel={jest.fn()} />
      </OwnReductionsProvider>
    );
    try {
      const view = await render(reduced(true));
      await act(async () => void jest.advanceTimersByTime(motion.reducedFade + 20));
      await view.rerender(reduced(false));
      await act(async () => void jest.advanceTimersByTime(motion.reducedFade / 2));
      expect((StyleSheet.flatten(drawn()!.props.style) as ViewStyle).transform).toEqual([{ translateY: 0 }]);
      await act(async () => void jest.advanceTimersByTime(motion.reducedFade + 20));
      expect(drawn()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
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
