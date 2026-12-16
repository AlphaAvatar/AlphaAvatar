import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../components/shell/navigation";
import { systemSettings } from "../platform/environment";
import { NearbyScreen } from "../screens/settings/hosts/add/nearby/NearbyScreen";
import { useHostRegistry, useNearby, useServices } from "../services/react";

/** Hosts on this network (KD-63): watched while this page shows, one chosen paired by hand. */
export default function Nearby() {
  const navigate = useNavigate();
  const { nearby, registry } = useServices();
  const state = useNearby(nearby);
  const saved = useHostRegistry(registry);
  useEffect(() => nearby.watch(), [nearby]);
  const settings = useMemo(() => systemSettings(), []);

  return (
    <NearbyScreen
      state={state}
      savedName={(entryId) => saved.hosts.find((host) => host.id === entryId)?.name ?? null}
      onChoose={(address) => navigate.replace(paths.pair({ address }))}
      onRetry={nearby.retry}
      onSettings={settings === null ? null : () => settings.open()}
      onInvitation={() => navigate.replace(paths.pair())}
      onManual={() => navigate.replace(paths.pair({}))}
      onClose={() => navigate.close("onboarding", paths.interaction)}
    />
  );
}
