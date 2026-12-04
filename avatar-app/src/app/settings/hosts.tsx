import { HostsScreen } from "../../screens/settings/hosts/HostsScreen";
import { useConnection, useHostRegistry, useServices } from "../../services/react";

export default function Hosts() {
  const { registry, supervisor } = useServices();
  const list = useHostRegistry(registry);
  const connection = useConnection(supervisor);
  return <HostsScreen list={list} connection={connection} />;
}
