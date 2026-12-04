import { useFonts } from "expo-font";
import { Slot } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { NavigationFlows } from "../components/shell/navigation";
import { appRuntime } from "../services/app-runtime";
import { AppServicesProvider } from "../services/react";
import { colors, fonts } from "../theme";

/** Geist (SIL OFL 1.1, assets/fonts/OFL.txt), by the family names the theme draws with. */
const FONTS = {
  [fonts.regular]: require("../../assets/fonts/Geist-Regular.ttf"),
  [fonts.medium]: require("../../assets/fonts/Geist-Medium.ttf"),
  [fonts.semibold]: require("../../assets/fonts/Geist-SemiBold.ttf"),
  [fonts.mono]: require("../../assets/fonts/GeistMono-Regular.ttf"),
};

export default function RootLayout() {
  // Pages wait for the fonts, briefly; fonts that fail to load leave the system's in their place.
  const [loaded, failed] = useFonts(FONTS);
  return (
    <SafeAreaProvider style={{ backgroundColor: colors.canvas }}>
      <StatusBar style="light" />
      <AppServicesProvider runtime={appRuntime()}>
        <NavigationFlows>{loaded || failed !== null ? <Slot /> : <View style={{ flex: 1, backgroundColor: colors.canvas }} />}</NavigationFlows>
      </AppServicesProvider>
    </SafeAreaProvider>
  );
}
