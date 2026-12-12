import { useLocalSearchParams } from "expo-router";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { SaveModeScreen } from "../../../../screens/settings/hosts/host/overview/connection/save-mode/SaveModeScreen";
import { useSaveMode, useServices } from "../../../../services/react";

export default function HostSaveMode() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { saveModes, client } = useServices();
  const navigate = useNavigate();
  const managed = useManagedHost(id);
  const step = useSaveMode(saveModes, id);
  if (managed.entry === null) return <HostMissing list={managed.list} />;
  return (
    <SaveModeScreen
      entry={managed.entry}
      step={step}
      twoWays={client.sessionSecrets}
      actions={{ move: (to) => void saveModes.move(id, to), check: () => void saveModes.check(id), dismiss: () => saveModes.dismiss(id) }}
      problem={managed.problem}
      onRetry={managed.retry}
      onDone={() => navigate.replace(paths.hostConnection(id))}
    />
  );
}
