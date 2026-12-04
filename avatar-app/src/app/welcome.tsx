import { Platform } from "react-native";

import { WelcomeScreen } from "../screens/onboarding/WelcomeScreen";
import { useHostRegistry, useServices } from "../services/react";

export default function Welcome() {
  const { registry } = useServices();
  const saved = useHostRegistry(registry);
  return <WelcomeScreen web={Platform.OS === "web"} hasHosts={saved.hosts.length > 0} />;
}
