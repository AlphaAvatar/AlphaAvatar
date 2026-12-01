import { useRouter } from "expo-router";

import { connectionLines } from "../components/connection-lines";
import { appVersion } from "../platform/app-info";
import { StartScreen } from "../screens/onboarding/StartScreen";
import { useConnection, useHostRegistry, useServices } from "../services/react";

export default function Start() {
  const router = useRouter();
  const { registry, supervisor } = useServices();
  const saved = useHostRegistry(registry);
  const connection = useConnection(supervisor);
  const chosen = saved.hosts.find((host) => host.id === saved.selectedId) ?? null;

  return (
    <StartScreen
      version={appVersion()}
      host={chosen === null ? null : { name: chosen.name, address: chosen.address, lines: connectionLines(connection) }}
      waiting={saved.hosts.some((host) => host.credential.state === "pairing")}
      onPair={() => router.push("/pair")}
    />
  );
}
