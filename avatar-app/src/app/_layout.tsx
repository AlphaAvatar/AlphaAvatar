import { useFonts } from "expo-font";
import { Slot } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { View } from "react-native";
import { SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { OwnReductionsProvider } from "../components/shell/layout";
import { NavigationFlows } from "../components/shell/navigation";
import { TextProvider, languageOf, systemLanguage } from "../i18n";
import { windowFrame } from "../platform/desktop";
import { systemLanguages } from "../platform/environment";
import { appRuntime } from "../services/app-runtime";
import { AppServicesProvider, usePreferences, useServices } from "../services/react";
import { colors, fonts } from "../theme";

/** Geist (SIL OFL 1.1, assets/fonts/OFL.txt), by the family names the theme draws with. */
const FONTS = {
  [fonts.regular]: require("../../assets/fonts/Geist-Regular.ttf"),
  [fonts.medium]: require("../../assets/fonts/Geist-Medium.ttf"),
  [fonts.semibold]: require("../../assets/fonts/Geist-SemiBold.ttf"),
  [fonts.mono]: require("../../assets/fonts/GeistMono-Regular.ttf"),
};

/**
 * The interface language: the one chosen in Preferences, or, following the system, the
 * system's (read again as the platform says it changed); and the App's own Reduce motion and
 * Reduce transparency, which reduce as the system's settings do. The pages wait for what was
 * saved, so the App never opens in one language and turns to another; a change then renders them
 * again in place, nothing mounted anew: entered text, a pairing or a change under way stay as they
 * are.
 */
export function InterfaceLanguage({ children }: { readonly children: ReactNode }) {
  const { preferences } = useServices();
  const { loaded, language, reduceMotion, reduceTransparency } = usePreferences(preferences);
  const system = useMemo(() => systemLanguages(), []);
  const tags = useSyncExternalStore(system.subscribe, system.current, system.current);
  const own = useMemo(() => ({ motion: reduceMotion, transparency: reduceTransparency }), [reduceMotion, reduceTransparency]);
  if (!loaded) return <View style={{ flex: 1, backgroundColor: colors.canvas }} />;
  return (
    <OwnReductionsProvider value={own}>
      <TextProvider language={languageOf(language, tags)} system={systemLanguage(tags)}>
        {children}
      </TextProvider>
    </OwnReductionsProvider>
  );
}

const NO_FRAME = { top: () => 0, subscribe: () => () => undefined };

/** The desktop application's title bar, over the page's canvas, taken in as the top of the safe
 * area: every page's column and header start below it, the band above left empty to the system
 * (its buttons, dragging). Elsewhere the safe area as the platform says it. */
function WindowInsets({ children }: { readonly children: ReactNode }) {
  const frame = useMemo(() => windowFrame() ?? NO_FRAME, []);
  const top = useSyncExternalStore(frame.subscribe, frame.top, frame.top);
  const insets = useSafeAreaInsets();
  const value = useMemo(() => (top === 0 ? insets : { ...insets, top: insets.top + top }), [insets, top]);
  return <SafeAreaInsetsContext.Provider value={value}>{children}</SafeAreaInsetsContext.Provider>;
}

export default function RootLayout() {
  // Pages wait for the fonts, briefly; fonts that fail to load leave the system's in their place.
  const [loaded, failed] = useFonts(FONTS);
  return (
    <SafeAreaProvider style={{ backgroundColor: colors.canvas }}>
      <StatusBar style="light" />
      <WindowInsets>
        <AppServicesProvider runtime={appRuntime()}>
          <InterfaceLanguage>
            <NavigationFlows>{loaded || failed !== null ? <Slot /> : <View style={{ flex: 1, backgroundColor: colors.canvas }} />}</NavigationFlows>
          </InterfaceLanguage>
        </AppServicesProvider>
      </WindowInsets>
    </SafeAreaProvider>
  );
}
