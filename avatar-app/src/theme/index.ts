/**
 * The App's visual values, named after the design's variables (Figma AlphaAvatar, App design
 * system): one dark appearance, Geist type, the runtime state colors, the surfaces' materials and
 * motion. Colors with an alpha are `#rrggbbaa`, as the design gives them.
 */
import { Platform, type ViewStyle } from "react-native";

export const colors = {
  canvas: "#02040b",
  /** Titles. */
  text: "#ffffff",
  /** What a page reads as its content: a row's or field's name, a destination (about 90%). */
  content: "#ffffffe5",
  /** Supporting text: a value under its name, help, the path, metadata (about 72%: 4.5:1 or more
   * on every surface it is drawn on). */
  textSecondary: "#ffffffb8",
  /** The header's edge (the navigation column's own surface is `materials.navigation`). */
  navigationEdge: "#ffffff11",
  /** A row chosen in the navigation column. */
  selected: "#ffffff1a",
  /** The cards inside glass panels (the panels themselves are `materials.panel`), and an outlined
   * card's edge. */
  glassEdge: "#ffffff11",
  card: "#ffffff0b",
  border: "#ffffff1a",
  /** Secondary actions (and fields): color/action/secondary-background, and its hover. */
  action: "#ffffff0d",
  actionHover: "#ffffff1a",
  actionText: "#ffffffe5",
  /** The primary action: brand/blue/600. */
  primary: "#2563eb",
  primaryHover: "#1d4ed8",
  onPrimary: "#ffffff",
  /** A pressed action's shade over its fill, and its edge; a hovered one's edge (alpha/white/58). */
  pressedShade: "#00000033",
  pressedEdge: "#0000008c",
  hoverEdge: "#ffffff94",
  /** Removing or revoking, offered on a page (DangerQuiet: status/red/400 on the secondary
   * surface), and its final confirmation (Color/Action/Destructive). Never the primary color. */
  dangerQuiet: "#fb7185",
  destructive: "#41242d",
  destructiveEdge: "#ac6272",
  onDestructive: "#ffd9df",
  /** The open section's outline (the Settings button in Settings): brand/blue/400. */
  accent: "#60a5fa",
  /** The focus ring: brand/blue/300, around a button. */
  focus: "#93c5fd",
  /** A navigation text link's focus outline (App / Settings / Navigation text action): brand/blue/600. */
  linkFocus: "#2563eb",
  /** A task under way's bar (Progress / Indeterminate): its track and its segment. */
  progressTrack: "#00000033",
  progress: "#60a5fa",
  scrim: "#000000b3",
  /** A single choice's options (App / Settings / Single choice row 5084:19300): their surface, the
   * chosen one's, hovered and pressed (either), the keyboard focus drawn inside the row, and the
   * hairlines between them. */
  choice: "#121620",
  choiceSelected: "#172945",
  choiceHover: "#1a2130",
  choicePressed: "#213047",
  choiceFocus: "#59a3ff",
  choiceEdge: "#292e38",
} as const;

/**
 * The runtime state colors (running, healthy, waiting, failed, inactive), for runtime states only,
 * and always beside their label: never a state told by color alone.
 */
export const stateColors = {
  running: "#60a5fa",
  healthy: "#10b981",
  waiting: "#fde047",
  failed: "#f43f5e",
  inactive: "#ffffff66",
} as const;

export type StateTone = keyof typeof stateColors;

/** The font families the root layout loads (assets/fonts, SIL OFL 1.1), by weight. */
export const fonts = {
  regular: "Geist-Regular",
  medium: "Geist-Medium",
  semibold: "Geist-SemiBold",
  mono: "GeistMono-Regular",
} as const;

/**
 * The design's text styles (Brand System · Settings type and reading hierarchy): size and line
 * height in points, grown with the person's text size. Weight tells a role, never emphasis:
 * - a page's title, SemiBold 28/34 (24/30 compact);
 * - a group's name and a button's label, Medium (`groupTitle` 16/24, `labelMedium` 14/20);
 * - a destination in the navigation, a function's or field's name, Regular 16/24 (`reading`);
 * - the path, a state, body text and help, Regular 14/20 (`body`);
 * - times and other metadata, Regular 12/16 (`caption`);
 * - identifiers and paths shown in details, Geist Mono.
 * Nothing is bold beyond these; the current destination keeps its weight.
 */
export const type = {
  headingLarge: { fontFamily: fonts.semibold, fontSize: 28, lineHeight: 34, letterSpacing: -0.56 },
  headingMedium: { fontFamily: fonts.semibold, fontSize: 24, lineHeight: 30, letterSpacing: -0.48 },
  reading: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 24 },
  readingMedium: { fontFamily: fonts.medium, fontSize: 16, lineHeight: 24 },
  groupTitle: { fontFamily: fonts.medium, fontSize: 16, lineHeight: 24 },
  body: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 16 },
  labelMedium: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 20 },
  labelSmall: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 16 },
  overline: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 16, letterSpacing: 0.6 },
  codeSmall: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 16 },
} as const;

/**
 * A navigation target's feedback (Settings / Row feedback 7005:28138; the parent link, path,
 * Back to app and a column's destinations alike): nothing at rest; hovered, a 4.5% white face and a
 * 6.5% edge; pressed, 8% and 16%; the destination shown, a steady 10%; keyboard focus a 2-point
 * ring inside it, apart from the chosen face. Where transparency is reduced, opaque faces instead.
 */
export const feedback = {
  hover: "#ffffff0b",
  hoverEdge: "#ffffff11",
  pressed: "#ffffff14",
  pressedEdge: "#ffffff29",
  current: "#ffffff1a",
  opaque: { hover: "#1d202a", pressed: "#252932", current: "#2a2d36" },
} as const;

/**
 * A control's faces where transparency is reduced (App / Surface / Reduced transparency; the
 * opaque secondary button and the opaque compact navigation): the opaque surface at rest, the
 * pre-composed hover and pressed faces (under way as hovered), each with a one-point opaque edge
 * (`edge`; pressed, `pressedEdge`). Nothing on top of them is see-through either: a press changes
 * the face and its edge, never its opacity; keyboard focus keeps its ring.
 */
export const opaqueFaces = {
  rest: "#121620",
  hover: "#1d202a",
  pressed: "#252932",
  working: "#1d202a",
  edge: "#344153",
  pressedEdge: "#52647a",
  /** An input's shell: darker than the surface it sits on, and its edge. */
  input: "#0a0e16",
  inputEdge: "#454b58",
} as const;

/** Gaps, padding and margins. */
export const space = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 48,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  full: 999,
} as const;

export const size = {
  /** The least height and width of anything pressed: 44 points. */
  control: 44,
  /** A disabled control's opacity (App / Button, Disabled). */
  disabledOpacity: 0.42,
  /** The focus ring's width, and its gap from what it rings. */
  focusRing: 2,
  focusOffset: 2,
  multiline: 96,
  /** Forms and single-column pages. */
  reading: 760,
  icon: 16,
  /** A row's symbol (Settings / Symbol): what the row is about, before its name. */
  symbol: 20,
} as const;

/**
 * The surfaces' materials (Brand System, Product UI Colors & Materials 1238:66 and Edge-attached
 * glass navigation 1606:18; App / Surface / Overlay glass 3999:6109): a translucent fill, a
 * background blur, a soft drop shadow and a one-point highlight along the top edge.
 * - `panel`: reading panels (Product UI / Glass / Panel);
 * - `navigation`: the full-height navigation column (4.5% white, 18 point blur), no shadow;
 * - `floating`: a small control floating over the page (the compact header's Directory, the page
 *   above and Back to app): 4.5% white, 24 point blur, the panels' shadow and top highlight;
 * - `overlay`: what opens over a page, a menu or a dialog (App / Surface / Overlay glass).
 * The blur is drawn where the platform draws one (the Web); elsewhere the fill stands alone.
 * With the system's Reduce Transparency every surface is `opaque`, with no blur, keeping its edge
 * and shadow (App / Surface / Reduced transparency).
 */
export const materials = {
  panel: { fill: "#12162085", edge: "#ffffff11", blur: 18, shadow: true },
  navigation: { fill: "#ffffff0b", edge: "#ffffff11", blur: 18, shadow: false },
  floating: { fill: "#ffffff0b", edge: "#ffffff11", blur: 24, shadow: true },
  overlay: { fill: "#121620b8", edge: "#ffffff1f", blur: 32, shadow: true },
  opaque: "#121620",
  /** The drop shadow (y 12, blur 28, spread −8) and the top highlight (y 1) of panels and overlays. */
  shadow: "0px 12px 28px -8px #09132117, inset 0px 1px 0px 0px #ffffff11",
} as const;

export type Material = keyof Omit<typeof materials, "opaque" | "shadow">;

/**
 * The liquid layer (Colors & Materials: Liquid Selection, Control and Input): drawn only behind a
 * moving chosen face, a small control or an input's shell, never over its label, which stays a
 * crisp sibling. Each kind's radius, depth, refraction and lighting, the light from −45°, no
 * dispersion. What can be drawn here is its lighting (a gradient from the lit corner) and its depth
 * (an inner top edge); refraction needs the backdrop sampled and displaced, which neither the Web's
 * styles nor React Native can do safely, so it is left out and the surface stays neutral (the
 * degradation the materials give). Drawn where the backdrop is sampled (the Web) only, never with
 * reduced transparency.
 */
export const liquid = {
  selection: { radius: 8, depth: 2, refraction: 0.12, lighting: 0.22 },
  control: { radius: 8, depth: 1, refraction: 0.06, lighting: 0.16 },
  input: { radius: 12, depth: 1, refraction: 0.025, lighting: 0.12 },
  angle: -45,
} as const;

export type Liquid = keyof Omit<typeof liquid, "angle">;

/** The liquid layer of `kind`, as an absolutely placed view behind its content draws it (null:
 * not drawn: reduced transparency, or a platform without it). */
export function liquidLayer(kind: Liquid, reducedTransparency: boolean): ViewStyle | null {
  if (reducedTransparency || !samplesBackdrop()) return null;
  const { depth, lighting } = liquid[kind];
  const lit = (alpha: number) => `rgba(255, 255, 255, ${Math.round(alpha * 1000) / 1000})`;
  // Light from −45° (the top left): CSS angles run clockwise from the top, so it falls toward 135°.
  const toward = 90 - liquid.angle;
  // Web styles React Native's types do not name.
  return {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: liquid[kind].radius,
    backgroundImage: `linear-gradient(${toward}deg, ${lit(lighting * 0.5)} 0%, ${lit(0)} 55%)`,
    boxShadow: `inset 0px ${depth}px 0px 0px ${lit(lighting * 0.4)}`,
  } as ViewStyle;
}

/**
 * Whether this platform draws a surface over what it samples behind it: the Web's backdrop blur.
 * Where none is sampled safely (iOS's views), a translucent surface would show whatever lies
 * behind it unblurred, so surfaces are opaque there, as with reduced transparency (the materials'
 * own degradation): #121620, their edges, shadows, text and focus kept. A control's face drawn
 * over such a surface samples nothing and keeps its own values (pre-composited with reduced
 * transparency, which stays the person's setting, apart from reduced motion).
 */
export function samplesBackdrop(): boolean {
  return Platform.OS === "web";
}

/** A surface's fill, edge color, shadow and blur, as the platform (`samplesBackdrop`) and the
 * transparency setting allow; its edge's width, radius and placement stay with the view that has
 * the edge. */
export function material(kind: Material, reducedTransparency: boolean): ViewStyle {
  const { fill, edge, blur, shadow } = materials[kind];
  const opaque = reducedTransparency || !samplesBackdrop();
  // The blur is a Web style React Native's types do not name.
  const backdrop = opaque ? {} : ({ backdropFilter: `blur(${blur}px)` } as ViewStyle);
  return { backgroundColor: opaque ? materials.opaque : fill, borderColor: edge, ...(shadow ? { boxShadow: materials.shadow } : {}), ...backdrop };
}

/**
 * Motion (Product UI / Liquid glass & motion 1625:87; App / Motion / Shared / Popover 3873:5515):
 * motion answers a change of state and never plays by itself; an action never waits for it.
 * What opens over a page rises 12 points and fades in, in 240 ms on one easing. With the system's
 * Reduce Motion nothing travels, stretches or scales: opacity only, in 100 ms at most.
 */
export const motion = {
  /** cubic-bezier(0.2, 0.8, 0.2, 1). */
  easing: [0.2, 0.8, 0.2, 1] as const,
  /** What opens over a page: in, out (it rises at most 12). */
  enter: 240,
  exit: 180,
  rise: 12,
  /** A target hovered or left. */
  hover: 120,
  /** Pressed, its face to 0.97, and back once released or cancelled (text, edge and target stay). */
  press: 80,
  release: 160,
  pressScale: 0.97,
  /** The chosen face moving to another destination: desktop, touch; stretched at most 3.5%. */
  select: 220,
  selectTouch: 260,
  stretch: 0.035,
  /** Another context (up, the path, Back to app): its content's opacity alone, no travel. */
  context: 160,
  /** With Reduce Motion: nothing travels, stretches, scales or loops; opacity only, at most this. */
  reducedFade: 100,
} as const;
