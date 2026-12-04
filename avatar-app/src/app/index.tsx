import { Redirect } from "expo-router";
import { View } from "react-native";

import { paths } from "../components/shell/navigation";
import { useHostRegistry, useServices } from "../services/react";
import { colors } from "../theme";

/** Where the App opens: getting started while no Host is saved here, else Interaction. */
export default function Start() {
  const { registry } = useServices();
  const saved = useHostRegistry(registry);
  if (saved.state === "idle" || saved.state === "loading") return <View style={{ flex: 1, backgroundColor: colors.canvas }} />;
  return <Redirect href={saved.state === "ready" && saved.hosts.length === 0 ? paths.welcome : paths.interaction} />;
}
