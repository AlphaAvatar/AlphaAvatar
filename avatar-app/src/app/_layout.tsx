import { Slot } from "expo-router";

import { createAppServices } from "../services/app-services";
import { AppServicesProvider } from "../services/react";

export default function RootLayout() {
  return (
    <AppServicesProvider make={createAppServices}>
      <Slot />
    </AppServicesProvider>
  );
}
