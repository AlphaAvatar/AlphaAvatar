import { Slot } from "expo-router";

import { AppServicesProvider } from "../state/services";

export default function RootLayout() {
  return (
    <AppServicesProvider>
      <Slot />
    </AppServicesProvider>
  );
}
