/**
 * The App's visual values, named after the design's variables (Figma AlphaAvatar, App design
 * system): one dark appearance, Geist type, the runtime state colors. Colors with an alpha are
 * `#rrggbbaa`, as the design gives them.
 */

export const colors = {
  canvas: "#02040b",
  text: "#ffffff",
  textSecondary: "#ffffff94",
  /** The navigation column and the header's edge. */
  navigation: "#ffffff0b",
  navigationEdge: "#ffffff11",
  /** A row chosen in the navigation column. */
  selected: "#ffffff1a",
  /** Glass panels, and the cards inside them. */
  glass: "#12162085",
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
  /** A single choice's options (App / Settings / Single choice row): their surface, the chosen
   * one's, and the hairlines between them. */
  choice: "#121620",
  choiceSelected: "#172945",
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

/** The design's text styles: size and line height in points. */
export const type = {
  headingLarge: { fontFamily: fonts.semibold, fontSize: 28, lineHeight: 34, letterSpacing: -0.56 },
  headingMedium: { fontFamily: fonts.semibold, fontSize: 24, lineHeight: 30, letterSpacing: -0.48 },
  reading: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 24 },
  readingMedium: { fontFamily: fonts.medium, fontSize: 16, lineHeight: 24 },
  body: { fontFamily: fonts.regular, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 16 },
  labelMedium: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 20 },
  labelSmall: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 16 },
  overline: { fontFamily: fonts.medium, fontSize: 12, lineHeight: 16, letterSpacing: 0.6 },
  codeSmall: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 16 },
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
  /** The widest the content column grows. */
  content: 1100,
  /** Forms and single-column pages. */
  reading: 760,
  icon: 16,
  /** A row's symbol (Settings / Symbol): what the row is about, before its name. */
  symbol: 20,
} as const;
