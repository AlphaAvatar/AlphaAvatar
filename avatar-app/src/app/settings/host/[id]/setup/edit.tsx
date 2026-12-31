/**
 * Editing a saved bundle of a saved Host: its form, the draft kept on this device, its check,
 * and the save or installation asked, taken up again when the page is shown again; leaving
 * stops only the waiting, the draft kept.
 */
import { useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";

import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { BundleEditorScreen } from "../../../../../screens/settings/hosts/host/setup/edit/BundleEditorScreen";
import { HostMissing } from "../../../../../screens/settings/hosts/host/HostMissing";
import { useManagedHost } from "../../../../../screens/settings/hosts/host/managed";
import { useNow } from "../../../../../screens/settings/hosts/host/now";
import { useServices, useSnapshot } from "../../../../../services/react";
import { setupEditor } from "../../../../../services/hosts/host/setup/edit/setup-editor";

export default function HostSetupEdit() {
  const { id, bundle, focus, setup, server } = useLocalSearchParams<{ id: string; bundle: string; focus?: string; setup?: string; server?: string }>();
  const managed = useManagedHost(id);
  return managed.entry === null || managed.connection === null ? <HostMissing list={managed.list} /> : <Shown managed={managed} bundle={bundle} focus={focus ?? null} inSetup={setup === "1"} server={server === "1" && focus !== undefined} />;
}

function Shown({ managed, bundle, focus, inSetup, server }: { readonly managed: ReturnType<typeof useManagedHost>; readonly bundle: string; readonly focus: string | null; readonly inSetup: boolean; readonly server: boolean }) {
  const entry = managed.entry!;
  const services = useServices();
  const navigate = useNavigate();
  const now = useNow();
  // One editor per saved Host, credential and bundle, and the one setting a service's address
  // page edits alone: another is another page.
  const only = server ? focus : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the credential's generation stands for the entry
  const editor = useMemo(() => setupEditor(entry, bundle, services, only), [entry.id, entry.credential.generation, bundle, services, only]);
  const state = useSnapshot(editor);
  useEffect(() => {
    editor.open();
    return () => editor.leave();
  }, [editor]);
  // What was asked and not read back for want of the connection: read again each time it reaches
  // the Host, as reading sends nothing.
  const reached = managed.connection!.link.state === "reachable" ? managed.connection!.link.lastReachableAt : null;
  const asked = state.asked;
  const waiting = (asked.step === "unknown" && asked.why === "unreadable") || (asked.step === "accepted" && asked.stale) || asked.step === "storage";
  useEffect(() => {
    if (reached !== null && waiting) void editor.checkAsked();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per time the connection reaches it
  }, [reached, editor]);
  // Opened from a Setup under way: back to it, where it stands; else to Setup's page.
  const back = () => navigate.replace(inSetup ? paths.hostSetupNew(entry.id, bundle) : paths.hostSetup(entry.id));
  // Saved or installed from a Setup: the Setup of this bundle taken up (or begun) where it stands.
  // What was asked is let go first, its end shown: not let go, or the form not read, the editor
  // says so where it stands, nothing left behind.
  const onward = () => {
    void editor.done().then((finished) => finished && navigate.replace(paths.hostSetupNew(entry.id, bundle)));
  };
  return (
    <BundleEditorScreen
      entry={entry}
      connection={managed.connection!}
      now={now}
      client={services.client}
      problem={managed.problem}
      onRetry={managed.retry}
      onDevicesAndAccess={() => void services.localHost.devicesAndAccess()}
      bundle={bundle}
      editor={state}
      focus={focus}
      server={server}
      onSet={(path, value) => editor.set(path, value)}
      onUnset={(path) => editor.unset(path)}
      onRevert={(path) => editor.revert(path)}
      onRestore={() => editor.restore()}
      onChoose={(section, name) => editor.choose(section, name)}
      onDecide={(path, keep) => editor.decide(path, keep)}
      onDecideProfile={(section, keep) => editor.decideProfile(section, keep)}
      onDiscard={() => void editor.discard()}
      onRead={() => void editor.read()}
      onCheck={() => void editor.check()}
      onSave={(options) => void editor.save(options)}
      onInstall={() => void editor.install()}
      onCancel={() => void editor.cancel()}
      onCheckAsked={() => void editor.checkAsked()}
      onDone={() => void editor.done()}
      onReconnect={() => services.connections.of(entry.id).refresh()}
      onBack={back}
      onPlan={() => void editor.plan()}
      onCredentials={() => (inSetup ? navigate.replace(paths.hostSetupCredentials(entry.id, bundle, true)) : navigate.go(paths.hostSetupCredentials(entry.id, bundle)))}
      inSetup={inSetup}
      onContinue={onward}
      onOpenFile={(file, line) => navigate.go(paths.hostSetupFile(entry.id, file, { line, bundle, setup: inSetup }))}
      onAvatar={() => navigate.replace(paths.hostAvatar(entry.id))}
    />
  );
}
