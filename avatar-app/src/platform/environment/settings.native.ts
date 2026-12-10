import { Linking } from "react-native";

import { appActivity } from "./activity";
import type { SystemSettings } from "./settings";

export type { SystemSettings } from "./settings";

/** iOS: Settings › AlphaAvatar. Its listeners are told once the App is in use again after
 * `open` sent the person there: after it went into the background (going there passes through
 * `inactive`, which is not leaving), never on the way out. Watched only while listened to. */
export function systemSettings(): SystemSettings {
  const activity = appActivity();
  const listeners = new Set<() => void>();
  let away: "sent" | "gone" | null = null;
  let stop: (() => void) | null = null;
  const watch = (active: boolean) => {
    if (!active) {
      if (away === "sent") away = "gone";
      return;
    }
    if (away !== "gone") return;
    away = null;
    for (const listener of [...listeners]) listener();
  };
  return {
    async open() {
      away = "sent";
      try {
        await Linking.openSettings();
      } catch {
        away = null; // Not opened: nothing to come back from
      }
    },
    returned(listener) {
      listeners.add(listener);
      stop ??= activity.subscribe(watch);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop?.();
        stop = null;
      };
    },
  };
}
