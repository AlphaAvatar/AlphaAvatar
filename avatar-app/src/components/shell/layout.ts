import { createContext, useContext, useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, useWindowDimensions } from "react-native";

import { material, motion, type Material } from "../../theme";

/**
 * The four layouts of the design (Large 1920, Laptop 1440, Tablet 1024, Mobile 390 wide), chosen
 * by the width the text has: the window's width divided by the text scale, so that text enlarged
 * to 200% reflows a laptop's page into the tablet's or the phone's one column. With them, the
 * system's display settings that change how surfaces are drawn: reduced motion and reduced
 * transparency.
 */
export type LayoutSize = "large" | "laptop" | "tablet" | "mobile";

export interface Layout {
  readonly size: LayoutSize;
  /** The navigation column's width; none on a tablet or a phone. */
  readonly sidebar: number | null;
  /** Whether cards may stand side by side. */
  readonly columns: 1 | 2;
  /** Page padding around the content column. */
  readonly gutter: number;
  /** The content column's widest (Figma: Large 960, Laptop 860, Tablet 760, in the text's own
   * scale, so 200% text keeps its proportion); a phone's is the whole width (null). */
  readonly content: number | null;
  readonly compact: boolean;
}

export function layoutFor(width: number, fontScale = 1): Layout {
  const scale = Math.max(1, fontScale);
  const room = width / scale;
  if (room >= 1680) return { size: "large", sidebar: 272, columns: 2, gutter: 48, content: 960 * scale, compact: false };
  if (room >= 1180) return { size: "laptop", sidebar: 232, columns: 2, gutter: 40, content: 860 * scale, compact: false };
  if (room >= 720) return { size: "tablet", sidebar: null, columns: room >= 900 ? 2 : 1, gutter: 32, content: 760 * scale, compact: false };
  return { size: "mobile", sidebar: null, columns: 1, gutter: 16, content: null, compact: true };
}

export function useLayout(): Layout {
  const { width, fontScale } = useWindowDimensions();
  return layoutFor(width, fontScale);
}

/** The App's own Reduce motion and Reduce transparency (Preferences), which the root layout gives
 * from the App's preferences: either reduces as the system's setting does. */
const OwnReductions = createContext<{ readonly motion: boolean; readonly transparency: boolean }>({ motion: false, transparency: false });
export const OwnReductionsProvider = OwnReductions.Provider;

/** A Web query of the system's settings, followed as it changes; false where there is none. */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const changed = () => setMatches(media.matches);
    changed();
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [query]);
  return matches;
}

/** Whether the system asks for reduced motion, apart from the App's own choice. */
export function useSystemReducedMotion(): boolean {
  const web = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (live) setReduced(value);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return Platform.OS === "web" ? web : reduced;
}

/** Whether motion is reduced: the system asks for it (iOS's setting; a browser's
 * `prefers-reduced-motion`), or the App's own Preferences do. Nothing travels then, and what moved
 * only fades. */
export function useReducedMotion(): boolean {
  const own = useContext(OwnReductions).motion;
  return useSystemReducedMotion() || own;
}

/** Whether the system asks for reduced transparency, apart from the App's own choice. */
export function useSystemReducedTransparency(): boolean {
  const web = useMediaQuery("(prefers-reduced-transparency: reduce)");
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") return;
    let live = true;
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((value) => {
        if (live) setReduced(value);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener("reduceTransparencyChanged", setReduced);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return Platform.OS === "web" ? web : reduced;
}

/** Whether transparency is reduced: the system asks for it (iOS's setting; a browser's
 * `prefers-reduced-transparency`), or the App's own Preferences do. Surfaces are opaque then, with
 * no blur. */
export function useReducedTransparency(): boolean {
  const own = useContext(OwnReductions).transparency;
  return useSystemReducedTransparency() || own;
}

/** A surface's material as the system's transparency setting allows (theme `material`). */
export function useMaterial(kind: Material) {
  return material(kind, useReducedTransparency());
}

/**
 * What opens over a page coming in (theme `motion`): it rises and fades in; with reduced motion it
 * only fades, briefly. It takes presses from its first frame: nothing waits for the motion, and
 * closing removes it at once.
 */
export function useEntrance(): { readonly opacity: Animated.Value; readonly transform: { translateY: Animated.AnimatedInterpolation<number> }[] } {
  const reduced = useReducedMotion();
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const easing = Easing.bezier(...motion.easing);
    const animation = Animated.timing(progress, { toValue: 1, duration: reduced ? motion.reducedFade : motion.enter, easing, useNativeDriver: Platform.OS !== "web" });
    animation.start();
    return () => animation.stop();
  }, [progress, reduced]);
  const rise = reduced ? 0 : motion.rise;
  return { opacity: progress as Animated.Value, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [rise, 0] }) }] };
}

/**
 * What opens over a page and closes again (a menu): it comes in as `useEntrance` does (240 ms,
 * rising at most 12), and goes out the same way back in 180 ms, from wherever it stands (closed
 * while still coming in, it turns back; opened while going, it turns again). With reduced motion,
 * opacity only, in 100 ms at most. `open` is what it is now, for everything but the drawing:
 * closed, it takes no press and is read no more while it fades; `mounted`, whether it is still
 * drawn. Shown and hidden from the events that ask it, nothing waiting on the motion.
 */
export function usePresence(): {
  readonly open: boolean;
  readonly mounted: boolean;
  readonly show: () => void;
  readonly hide: () => void;
  readonly style: { readonly opacity: Animated.Value; readonly transform: { translateY: Animated.AnimatedInterpolation<number> }[] };
} {
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [progress] = useState(() => new Animated.Value(0));
  const to = (value: number, duration: number, done?: () => void) =>
    Animated.timing(progress, { toValue: value, duration: reduced ? Math.min(duration, motion.reducedFade) : duration, easing: Easing.bezier(...motion.easing), useNativeDriver: Platform.OS !== "web" }).start(({ finished }) => (finished ? done?.() : undefined));
  const show = () => {
    setOpen(true);
    setMounted(true);
    to(1, motion.enter);
  };
  const hide = () => {
    setOpen(false);
    // Taken down once it has faded: turned back by another show meanwhile, it stays.
    to(0, motion.exit, () => setMounted(false));
  };
  const rise = reduced ? 0 : motion.rise;
  return { open, mounted, show, hide, style: { opacity: progress, transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [rise, 0] }) }] } };
}
