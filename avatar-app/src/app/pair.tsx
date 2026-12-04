import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";

import { paths, useNavigate, useOncePerEntry } from "../components/shell/navigation";
import { PairingScreen } from "../screens/pairing/PairingScreen";
import { useConnection, useHostRegistry, usePairing, useServices } from "../services/react";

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

/** Outcomes that end a pairing: opening this page again starts afresh from them. */
const FINISHED = new Set(["saved", "rejected", "expired", "invalidated", "withdrawn", "left"]);

export default function Pair() {
  const navigate = useNavigate();
  const params = useLocalSearchParams();
  const { pairing, supervisor, registry } = useServices();
  const { step, queued } = usePairing(pairing);
  const connection = useConnection(supervisor);
  const saved = useHostRegistry(registry);
  // An invitation is taken once per history entry: coming back to this one (the history's Back, a
  // Close returning here) shows the pairing it began, never begins it again; a new invitation is
  // another entry.
  const once = useOncePerEntry();
  const [first] = useState(once.first);
  const linked = useMemo(() => invitationOf(params), [params]);
  const invitation = first ? linked : undefined;
  useEffect(() => {
    if (linked !== undefined) once.done();
  }, [linked, once]);
  // A pairing under way (checking, waiting, kept) is shown as it is: leaving the page never ended it.
  useEffect(() => {
    if (invitation === undefined && FINISHED.has(pairing.snapshot().step)) pairing.cancel();
  }, [invitation, pairing]);

  const manual = params.mode === "manual" ? { address: typeof params.address === "string" ? params.address : "" } : undefined;

  return (
    <PairingScreen
      step={step}
      queued={queued}
      actions={pairing}
      invitation={invitation}
      manual={manual}
      web={Platform.OS === "web"}
      deviceName={Platform.OS === "web" ? "AlphaAvatar in a browser" : "AlphaAvatar on iPhone"}
      now={Date.now}
      connection={connection}
      stageOf={(entryId) => saved.hosts.find((host) => host.id === entryId)?.credential.stage ?? null}
      onClose={() => navigate.close("onboarding", paths.interaction)}
      onOpenHost={(entryId) => navigate.finish("onboarding", paths.host(entryId))}
      onDone={() => navigate.close("onboarding", paths.interaction)}
    />
  );
}
