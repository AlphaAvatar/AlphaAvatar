import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate, useEntryNote } from "../components/shell/navigation";
import { codeScanner } from "../platform/camera";
import { systemSettings } from "../platform/environment";
import { PairingScreen } from "../screens/settings/hosts/add/pairing/PairingScreen";
import { useConnection, useHostRegistry, usePairing, useServices } from "../services/react";

/** The invitation the App was opened with (alphaavatar://pair?…, the system opening it, or a
 * code scanned), rebuilt from the route's query; none when the route was opened by hand. A
 * name given more than once (an invitation's routes, `r`) keeps each, in order. */
export function invitationOf(params: Record<string, string | string[] | undefined>): string | undefined {
  if (params.v === undefined) return undefined;
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    for (const one of typeof value === "string" ? [value] : (value ?? [])) query.append(name, one);
  }
  return `alphaavatar://pair?${query.toString()}`;
}

/** Outcomes that end a pairing: opening this page again starts afresh from them. */
const FINISHED = new Set(["saved", "rejected", "expired", "invalidated", "withdrawn", "left"]);

export default function Pair() {
  const navigate = useNavigate();
  const params = useLocalSearchParams();
  const { pairing, supervisor, registry, client } = useServices();
  const { step, queued } = usePairing(pairing);
  const connection = useConnection(supervisor);
  const saved = useHostRegistry(registry);
  const invitation = useMemo(() => invitationOf(params), [params]);
  // The invitation this history entry took: coming back to the entry (the history's Back, a Close
  // returning here) shows the pairing it began and never begins it again; another invitation,
  // even given to this same entry (a link the system opens on this page), is taken.
  const entry = useEntryNote();
  // A pairing under way (checking, waiting, kept) is shown as it is: leaving the page never ended it.
  useEffect(() => {
    if (invitation === undefined && FINISHED.has(pairing.snapshot().step)) pairing.cancel();
  }, [invitation, pairing]);
  // Choosing the Host paired is this page's: once it leaves (Close, Back, any other page), a
  // choice not written yet is not written, and goes on when the page comes back.
  useEffect(() => {
    pairing.attach();
    return () => pairing.detach();
  }, [pairing]);

  const manual =
    params.mode === "manual"
      ? { address: typeof params.address === "string" ? params.address : "", nearby: params.nearby === "1", saved: typeof params.saved === "string" ? params.saved : null }
      : undefined;
  const scans = useMemo(() => codeScanner() !== null, []);
  // iOS: Settings (its Local Network switch).
  const settings = useMemo(() => systemSettings(), []);

  return (
    <PairingScreen
      step={step}
      queued={queued}
      actions={pairing}
      invitation={invitation}
      taken={(link) => entry.noted() === link}
      onTaken={entry.note}
      manual={manual}
      client={client}
      deviceName={client.deviceName}
      now={Date.now}
      connection={connection}
      stageOf={(entryId) => saved.hosts.find((host) => host.id === entryId)?.credential.stage ?? null}
      requestOf={(entryId) => saved.hosts.find((host) => host.id === entryId)?.credential.requestId ?? null}
      hostName={(entryId) => saved.hosts.find((host) => host.id === entryId)?.name ?? null}
      settings={settings}
      onClose={() => navigate.close("onboarding", paths.interaction)}
      onAddHost={() => navigate.replace(paths.welcome)}
      onScan={() => navigate.replace(paths.scan)}
      onNearby={() => navigate.replace(paths.nearby)}
      scans={scans}
      onOpenHost={(entryId) => navigate.finish("onboarding", paths.host(entryId))}
      onSaveMode={client.sessionSecrets ? (entryId) => navigate.go(paths.hostSaveMode(entryId)) : undefined}
      onDone={() => navigate.close("onboarding", paths.interaction)}
    />
  );
}
