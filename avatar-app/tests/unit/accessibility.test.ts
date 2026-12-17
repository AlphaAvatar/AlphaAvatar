/**
 * The checks every page test runs after it (tests/support/accessibility-setup.ts), checked
 * themselves: each problem they name is found, and a page that owes nothing passes; and the
 * theme's colors on its surfaces, materials included, read at WCAG AA (text 4.5:1; focus rings,
 * state marks and other non-text cues 3:1), with Reduce Transparency too.
 */
import { describe, expect, it } from "@jest/globals";

import { colors, materials, stateColors } from "../../src/theme";
import { accessibilityProblems, type HostNode } from "../support/accessibility";

const node = (type: string, props: Record<string, unknown>, children: (HostNode | string)[] = []): HostNode => ({ type, props, children });
const press = () => undefined;

describe("the page checks", () => {
  it("pass a page whose controls have a role, a name and 44 points", () => {
    const page = node("View", {}, [
      node("View", { accessible: true, onClick: press, accessibilityRole: "button", accessibilityLabel: "Save", style: { minHeight: 44 } }),
      node("View", { accessible: true, onClick: press, accessibilityRole: "link", style: [{ height: 24 }], hitSlop: { top: 10, bottom: 10 } }, [node("Text", {}, ["Back to app"])]),
      node("View", { accessible: true, onClick: press, accessibilityRole: "button", accessibilityLabel: "Close the menu", style: { position: "absolute", top: 0, bottom: 0 } }),
      node("TextInput", { accessibilityLabel: "Host name" }),
      node("View", { accessibilityRole: "button", accessible: false }),
    ]);
    expect(accessibilityProblems(page)).toEqual([]);
  });

  it("name a control without a role, one without a name, one under 44 points, and a text field without a label", () => {
    const page = node("View", {}, [
      node("View", { accessible: true, onClick: press, style: { minHeight: 44 } }, [node("Text", {}, ["Open"])]),
      node("View", { accessible: true, onResponderRelease: press, accessibilityRole: "button", style: { minHeight: 44 } }),
      node("View", { accessible: true, onClick: press, accessibilityRole: "link", accessibilityLabel: "Details", style: { height: 32 } }),
      node("View", { accessibilityRole: "switch" }),
      node("TextInput", { placeholder: "Name" }),
    ]);
    expect(accessibilityProblems(page)).toEqual([
      'View "Open": pressable without a role',
      "View[role=button]: pressable without a name",
      'View[role=link] "Details": under 44 points tall',
      "View[role=switch]: a control without a name",
      "TextInput: a text field without a label",
    ]);
  });
});

/** WCAG's contrast of `top` (alpha blended) over the opaque color `under`. */
type Rgb = readonly [number, number, number];
const parse = (hex: string): { rgb: Rgb; alpha: number } => {
  const h = hex.replace("#", "");
  return { rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as unknown as Rgb, alpha: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
};
const over = (top: string, under: Rgb): Rgb => {
  const { rgb, alpha } = parse(top);
  return rgb.map((c, i) => c * alpha + under[i]! * (1 - alpha)) as unknown as Rgb;
};
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (top: string, under: Rgb) => {
  const [a, b] = [luminance(over(top, under)), luminance(under)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
};

const canvas = parse(colors.canvas).rgb;
const panel = over(materials.panel.fill, canvas);
const opaque = parse(materials.opaque).rgb;
/** Every surface text stands on: the canvas; panels, the navigation column and overlays (over the
 * scrim), drawn as glass or opaque; the cards and the choices inside them; and actions' fills. */
const surfaces: Record<string, Rgb> = {
  canvas,
  panel,
  "panel, reduced transparency": opaque,
  navigation: over(materials.navigation.fill, canvas),
  overlay: over(materials.overlay.fill, over(colors.scrim, canvas)),
  "card in a panel": over(colors.card, panel),
  "card in an opaque panel": over(colors.card, opaque),
  choice: parse(colors.choice).rgb,
  "choice selected": parse(colors.choiceSelected).rgb,
  action: over(colors.action, canvas),
  "action hovered": over(colors.actionHover, canvas),
  "row selected": over(colors.selected, canvas),
};

describe("the theme's contrast (WCAG AA)", () => {
  it("text reads at 4.5:1 on every surface, glass or opaque", () => {
    for (const [text, color] of Object.entries({ text: colors.text, textSecondary: colors.textSecondary, actionText: colors.actionText, dangerQuiet: colors.dangerQuiet })) {
      for (const [surface, rgb] of Object.entries(surfaces)) expect([text, surface, contrast(color, rgb) >= 4.5]).toEqual([text, surface, true]);
    }
  });

  it("text on the primary and destructive fills reads at 4.5:1", () => {
    expect(contrast(colors.onPrimary, parse(colors.primary).rgb)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.onPrimary, parse(colors.primaryHover).rgb)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.onDestructive, parse(colors.destructive).rgb)).toBeGreaterThanOrEqual(4.5);
  });

  it("focus rings, the progress bar and the state marks stand out at 3:1", () => {
    for (const cue of [colors.focus, colors.linkFocus, colors.accent, colors.progress]) {
      for (const surface of [canvas, panel, opaque]) expect(contrast(cue, surface)).toBeGreaterThanOrEqual(3);
    }
    // A single choice row's focus edge, inside the row, on either of its fills.
    for (const fill of [colors.choice, colors.choiceSelected, colors.choiceHover, colors.choicePressed]) expect(contrast(colors.choiceFocus, parse(fill).rgb)).toBeGreaterThanOrEqual(3);
    for (const [state, color] of Object.entries(stateColors)) {
      for (const [surface, rgb] of Object.entries({ "card in a panel": surfaces["card in a panel"]!, "card in an opaque panel": surfaces["card in an opaque panel"]! })) {
        expect([state, surface, contrast(color, rgb) >= 3]).toEqual([state, surface, true]);
      }
    }
  });
});
