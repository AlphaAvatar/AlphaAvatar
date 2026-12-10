/** What the App runs in: whether it is in use (`activity`), the time (`clock`), the origin a Web
 * page came from (`page`), and the App's own version (`app-info`). */
export { appActivity, appFocus, type AppActivity } from "./activity";
export { appVersion } from "./app-info";
export { clientKind, type ClientKind } from "./client";
export { systemClock, type Clock } from "./clock";
export { pageOrigin } from "./page";
export { systemSettings, type SystemSettings } from "./settings";
