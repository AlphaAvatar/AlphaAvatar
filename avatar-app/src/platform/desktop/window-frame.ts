/**
 * The desktop application's window frame, as it tells its pages (macOS: PageWindow): its title bar
 * runs over the page's canvas, so a page keeps its content below it, the band above left to the
 * system (dragging, a double click as the system is set). Its height, in points, is given before
 * the page's scripts run (`alphaavatarFrame`) and again as it changes (`{type: "frame"}` on either
 * window's event): 0 in full screen, where the system hides it. Null outside the application's
 * windows; a value out of reason reads as 0.
 */

/** The schemes the application's two windows are served under. */
const SCHEMES = new Set(["alphaavatar-app:", "alphaavatar-host:"]);
/** Their events, where the frame's changes are said. */
const EVENTS = ["alphaavatar-app", "alphaavatar-host"] as const;

export interface WindowFrame {
  /** The title bar's height over the page, in points. */
  top(): number;
  subscribe(listener: () => void): () => void;
}

export function windowFrame(): WindowFrame | null {
  const page = globalThis as { location?: { protocol?: string }; alphaavatarFrame?: { top?: unknown } } & Partial<EventTarget>;
  if (!SCHEMES.has(page.location?.protocol ?? "") || typeof page.addEventListener !== "function") return null;
  const events = page as EventTarget;
  return {
    top: () => {
      const top = page.alphaavatarFrame?.top;
      return typeof top === "number" && Number.isFinite(top) && top >= 0 && top <= 120 ? top : 0;
    },
    subscribe: (listener) => {
      const changed = (event: Event) => {
        if ((event as CustomEvent<{ readonly type?: unknown }>).detail?.type === "frame") listener();
      };
      for (const name of EVENTS) events.addEventListener(name, changed);
      return () => {
        for (const name of EVENTS) events.removeEventListener(name, changed);
      };
    },
  };
}
