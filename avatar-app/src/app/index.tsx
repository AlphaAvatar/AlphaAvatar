import { useRouter } from "expo-router";
import { useSyncExternalStore } from "react";

import { connectionLines } from "../features/hosts/connection-lines";
import { StartScreen } from "../features/onboarding/StartScreen";
import { useConnection } from "../state/connection";
import { useServices } from "../state/services";

export default function Start() {
  const router = useRouter();
  const { registry, supervisor } = useServices();
  const saved = useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot);
  const connection = useConnection(supervisor);
  const chosen = saved.hosts.find((host) => host.id === saved.selectedId) ?? null;

  return (
    <StartScreen
      host={chosen === null ? null : { name: chosen.name, address: chosen.address, lines: connectionLines(connection) }}
      waiting={saved.hosts.some((host) => host.pairing === "kept")}
      onPair={() => router.push("/pair")}
    />
  );
}
