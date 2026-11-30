import Constants from "expo-constants";

/** The App's release version, from its Expo configuration (package.json, from VERSION). */
export function appVersion(): string | null {
  return Constants.expoConfig?.version ?? null;
}
