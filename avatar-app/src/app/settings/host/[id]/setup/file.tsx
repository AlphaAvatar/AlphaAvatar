/**
 * A configuration file's text of a saved Host: read as the Host shows it, edited and saved over
 * its revision where the Host says it may be; a write asked is taken up again when the page is
 * shown again.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { OriginalFileScreen } from "../../../../../screens/settings/hosts/host/setup/file/OriginalFileScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { endedAs, useServices, useSnapshot } from "../../../../../services/react";
import { fileNamed, originalFile } from "../../../../../services/hosts/host/setup/file/original-file";

export default function HostSetupFile() {
  const { id, file, line, bundle, setup } = useLocalSearchParams<{ id: string; file: string; line?: string; bundle?: string; setup?: string }>();
  const managed = useManagedHost(id);
  const named = fileNamed(file);
  if (managed.entry === null || managed.connection === null || named === null) return <HostMissing list={managed.list} />;
  return <Shown managed={managed} file={file} named={named} line={line === undefined ? null : Number(line)} bundle={bundle ?? null} inSetup={setup === "1" && bundle !== undefined} />;
}

function Shown({
  managed,
  file,
  named,
  line,
  bundle,
  inSetup,
}: {
  readonly managed: ReturnType<typeof useManagedHost>;
  readonly file: string;
  readonly named: NonNullable<ReturnType<typeof fileNamed>>;
  readonly line: number | null;
  readonly bundle: string | null;
  /** Opened to repair a check of that bundle's Setup: back to it, and there once saved. */
  readonly inSetup: boolean;
}) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const control = useMemo(() => originalFile(entry, named.kind, named.name, services), [entry.id, entry.credential.generation, named.kind, named.name, services]);
  const state = useSnapshot(control);
  useEffect(() => {
    control.open();
    return () => control.leave();
  }, [control]);
  const back = () => navigate.replace(bundle === null ? paths.hostSetup(entry.id) : inSetup ? paths.hostSetupNew(entry.id, bundle) : paths.hostSetupEdit(entry.id, bundle));
  // Its write's end shown: let go and the file read again; saved so from a Setup, back to it,
  // where its check is asked again as the person chooses (never on before both are done).
  const done = () => {
    const saved = endedAs(control.snapshot().asked) === "succeeded";
    void control.done().then((finished) => finished && saved && inSetup && back());
  };
  return (
    <OriginalFileScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      name={file}
      line={line}
      state={state}
      onEdit={(text) => control.edit(text)}
      onDecide={(index, keep) => control.decide(index, keep)}
      onDiscard={() => control.discard()}
      onSave={() => void control.save()}
      onRead={() => void control.read()}
      onCheckAsked={() => void control.checkAsked()}
      onDone={done}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onBack={back}
      onForm={bundle === null ? null : () => navigate.replace(paths.hostSetupEdit(entry.id, bundle, undefined, inSetup))}
    />
  );
}
