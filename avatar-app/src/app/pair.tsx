import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { Platform } from "react-native";

import { PairingScreen } from "../features/pairing/PairingScreen";
import { useConnection } from "../state/connection";
import { usePairing, useServices } from "../state/services";

/** The invitation the App was opened with (alphaavatar://pair?…), rebuilt from the route's
 * query; none when the route was opened by hand. */
function invitationOf(params: Record<string, string | string[] | undefined>): string | undefined {
  if (params.v === undefined) return undefined;
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (typeof value === "string") query.set(name, value);
  }
  return `alphaavatar://pair?${query.toString()}`;
}

export default function Pair() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const { pairing, supervisor } = useServices();
  const { step, queued } = usePairing(pairing);
  const connection = useConnection(supervisor);
  const invitation = useMemo(() => invitationOf(params), [params]);
  const avatar =
    connection.avatar.freshness === "current" ? connection.avatar.value.state : null;

  return (
    <PairingScreen
      step={step}
      queued={queued}
      actions={pairing}
      invitation={invitation}
      web={Platform.OS === "web"}
      deviceName={Platform.OS === "web" ? "AlphaAvatar in a browser" : "AlphaAvatar on iPhone"}
      now={Date.now}
      avatar={avatar}
      onDone={() => router.replace("/")}
    />
  );
}
