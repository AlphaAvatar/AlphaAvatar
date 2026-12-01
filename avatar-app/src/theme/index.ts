/**
 * The App's visual values, in one place, named by use. They are the values the screens had;
 * they take the design's variable names when screens are built from Figma (step 6 onward).
 */

export const colors = {
  /** The primary action's fill, and what is drawn on it. */
  accent: "#2563eb",
  onAccent: "#ffffff",
  /** Outlines: secondary actions, fields, notices. */
  border: "#94a3b8",
} as const;

/** Text sizes. */
export const font = {
  caption: 12,
  note: 13,
  small: 14,
  body: 15,
  title: 22,
  display: 24,
  /** The weight of titles and primary actions. */
  strong: "600",
} as const;

/** How much less a secondary text shows: its opacity. */
export const emphasis = {
  muted: 0.6,
  quiet: 0.7,
  lead: 0.8,
  disabled: 0.5,
} as const;

/** Gaps, padding and margins. */
export const space = {
  xxs: 4,
  xs: 6,
  sm: 8,
  md: 10,
  lg: 12,
  xl: 16,
  xxl: 24,
} as const;

export const radius = {
  field: 10,
  control: 12,
} as const;

export const size = {
  /** The least height of a control a finger presses. */
  control: 44,
  multiline: 96,
  /** The widest a screen's content grows. */
  content: 640,
} as const;
