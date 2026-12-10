/**
 * Whether the App is in use: in the foreground on iOS, a visible page on the Web. Work that
 * only serves what is shown (polling a Host) pauses when it is not (plan §13.10).
 */
export interface AppActivity {
  active(): boolean;
  /** Called with each change; returns the function that stops it. */
  subscribe(listener: (active: boolean) => void): () => void;
}

/** The Web: the page's visibility. Without a document (a test, a worker), always active. */
export function appActivity(): AppActivity {
  const page = globalThis.document;
  if (page === undefined) return { active: () => true, subscribe: () => () => undefined };
  const active = () => page.visibilityState !== "hidden";
  return {
    active,
    subscribe(listener) {
      const changed = () => listener(active());
      page.addEventListener("visibilitychange", changed);
      return () => page.removeEventListener("visibilitychange", changed);
    },
  };
}

/** Whether the App is in front and active, as the camera needs it: the Web, as `appActivity`
 * (it has no in-App scanning). */
export function appFocus(): AppActivity {
  return appActivity();
}
