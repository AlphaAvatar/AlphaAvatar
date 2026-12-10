import { AppState, type AppStateStatus } from "react-native";

import type { AppActivity } from "./activity";

export type { AppActivity } from "./activity";

// `inactive` (the app switcher, a call coming in) is a moment, not the background; a state not
// known yet is not the background either.
const activeOf = (state: AppStateStatus | string | null | undefined) => state !== "background";

/** iOS: the App's state; it is in use unless it is in the background. */
export function appActivity(): AppActivity {
  return {
    active: () => activeOf(AppState.currentState),
    subscribe(listener) {
      const subscription = AppState.addEventListener("change", (state) => listener(activeOf(state)));
      return () => subscription.remove();
    },
  };
}

/** iOS: whether the App is in front and active (AppState `active`), as the camera needs it.
 * `inactive` (Control Center, a call coming in, the app switcher), `background`, and a state not
 * known yet are not: unlike `appActivity`, which counts all but the background as in use. */
export function appFocus(): AppActivity {
  return {
    active: () => AppState.currentState === "active",
    subscribe(listener) {
      const subscription = AppState.addEventListener("change", (state) => listener(state === "active"));
      return () => subscription.remove();
    },
  };
}
