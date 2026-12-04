import { InteractionScreen } from "../screens/interaction/InteractionScreen";
import { useHostRegistry, useServices } from "../services/react";

export default function Interaction() {
  const { registry } = useServices();
  const saved = useHostRegistry(registry);
  return <InteractionScreen hasHosts={saved.state === "ready" ? saved.hosts.length > 0 : null} />;
}
