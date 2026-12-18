import { useEffect, useMemo } from "react";
import { Platform } from "react-native";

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
      onChoose={(address, saved) => navigate.replace(paths.pair({ address, nearby: true, saved }))}
      onRetry={nearby.retry}
      onSettings={settings === null ? null : () => settings.open()}
      system={Platform.OS === "ios" ? "phone" : "mac"}
      onInvitation={() => navigate.replace(paths.pair())}
      onManual={() => navigate.replace(paths.pair({}))}
      // The saved Hosts: up to them when Settings opened Add a Host (closing it there), else
      // Settings opened over it, as Add a Host's own row does.
      onSaved={saved.hosts.length === 0 ? null : () => (navigate.below("onboarding") === "settings" ? navigate.up("onboarding", paths.hosts) : navigate.go(paths.hosts))}
      onClose={() => navigate.close("onboarding", paths.interaction)}
    />
  );
}
