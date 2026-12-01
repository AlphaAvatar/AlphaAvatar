import { Slot } from "expo-router";

import { appRuntime } from "../services/app-runtime";
import { AppServicesProvider } from "../services/react";

export default function RootLayout() {
  return (
    <AppServicesProvider runtime={appRuntime()}>
      <Slot />
    </AppServicesProvider>
  );
}
