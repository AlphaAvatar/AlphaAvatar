import { HostsScreen } from "../../screens/settings/hosts/HostsScreen";
import { useConnections, useHostRegistry, useServices } from "../../services/react";

export default function Hosts() {
  const { registry, connections } = useServices();
  const list = useHostRegistry(registry);
  const states = useConnections(connections, list.hosts.map((host) => host.id));
  return <HostsScreen list={list} connections={states} />;
}
