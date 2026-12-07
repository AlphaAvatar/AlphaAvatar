import { appVersion } from "../../platform/environment";
import { SettingsScreen } from "../../screens/settings/overview/SettingsScreen";
import { useHostRegistry, useServices } from "../../services/react";

export default function Settings() {
  const { registry } = useServices();
  const saved = useHostRegistry(registry);
  return <SettingsScreen version={appVersion()} hostCount={saved.state === "ready" ? saved.hosts.length : null} />;
}
