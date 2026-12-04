import { useEffect, useState } from "react";
import { AccessibilityInfo, useWindowDimensions } from "react-native";

/**
 * The four layouts of the design (Large 1920, Laptop 1440, Tablet 1024, Mobile 390 wide), chosen
 * by the width the text has: the window's width divided by the text scale, so that text enlarged
 * to 200% reflows a laptop's page into the tablet's or the phone's one column.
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
  readonly compact: boolean;
}

export function layoutFor(width: number, fontScale = 1): Layout {
  const room = width / Math.max(1, fontScale);
  if (room >= 1680) return { size: "large", sidebar: 272, columns: 2, gutter: 48, compact: false };
  if (room >= 1180) return { size: "laptop", sidebar: 232, columns: 2, gutter: 40, compact: false };
  if (room >= 720) return { size: "tablet", sidebar: null, columns: room >= 900 ? 2 : 1, gutter: 32, compact: false };
  return { size: "mobile", sidebar: null, columns: 1, gutter: 16, compact: true };
}

export function useLayout(): Layout {
  const { width, fontScale } = useWindowDimensions();
  return layoutFor(width, fontScale);
}

/** Whether the system asks for reduced motion: nothing moves then (a spinner becomes text). */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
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
  return reduced;
}
