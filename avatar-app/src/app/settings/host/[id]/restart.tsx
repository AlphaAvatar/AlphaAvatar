/**
 * Restarting a saved Host from the App: what it stops said and confirmed first, asked once, then
 * the same Host followed until it runs what was installed; starting the Avatar is its own step.
 * Opened from a Setup under way (`bundle`), it returns to that Setup where it stands.
 */
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { HostMissing } from "../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../screens/settings/hosts/host/now";
import { RestartScreen } from "../../../../screens/settings/hosts/host/RestartScreen";
import { useServices, useSnapshot } from "../../../../services/react";
import { hostRestart } from "../../../../services/hosts/host/host-restart";

export default function HostRestart() {
  const { id, bundle } = useLocalSearchParams<{ id: string; bundle?: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} setup={bundle || null} />;
}

function Shown({ managed, setup }: { readonly managed: ReturnType<typeof useManagedHost>; readonly setup: string | null }) {
  const entry = managed.entry!;
  const connection = managed.connection!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const restart = useMemo(() => hostRestart(entry, services), [entry.id, entry.credential.generation, services]);
  const state = useSnapshot(restart);
  const [needed, setNeeded] = useState<boolean | null>(null);
  // Whether the Host needs a restart, read as the page opens and again as a refusal is reviewed.
  const reading = useRef<AbortController | null>(null);
  const readNeeded = useCallback(() => {
    reading.current?.abort();
    const own = new AbortController();
    reading.current = own;
    services.connections
      .of(entry.id)
      .operate((client, signal) => client.setupParts({ signal }), { signal: own.signal })
      .then(
        (parts) => setNeeded(parts.environment?.restart_required ?? false),
        () => setNeeded(null),
      );
  }, [services, entry.id]);
  useEffect(() => {
    restart.start();
    readNeeded();
    return () => {
      reading.current?.abort();
      restart.leave();
    };
  }, [restart, readNeeded]);
  const avatar = connection.avatar;
  const active = avatar.freshness !== "unknown" && (avatar.value.state === "running" || avatar.value.state === "starting" || avatar.value.state === "stopping");
  return (
    <RestartScreen
      entry={entry}
      connection={connection}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      state={state}
      needed={needed}
      avatarActive={active}
      onRestart={() => void restart.ask({ stopAvatar: active })}
      onCheck={() => {
        services.connections.of(entry.id).refresh();
        void restart.check();
      }}
      onRecheck={() => restart.recheck()}
      onReview={() => {
        void restart.done();
        setNeeded(null);
        readNeeded();
      }}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      setup={setup}
      onDone={() => {
        void restart.done();
        navigate.replace(setup === null ? paths.hostSetup(entry.id) : paths.hostSetupNew(entry.id, setup));
      }}
      onStart={() => {
        // Back from a Setup's restart: on with that Setup at its step (it reads the Host again).
        void restart.done();
        navigate.replace(setup === null ? paths.hostAvatarStart(entry.id) : paths.hostSetupNew(entry.id, setup));
      }}
      onBack={() => navigate.replace(setup === null ? paths.hostSetup(entry.id) : paths.hostSetupNew(entry.id, setup))}
    />
  );
}
