/**
 * The Hosts saved on this device (Figma C04): each with what is saved for it here, and, for the
 * one Settings manages, how its connection is. Opening one makes it the Host Settings manages.
 */
import { FactCard, Note, PageHeading, Panel } from "../../../components/content/blocks";
import { PressableCard } from "../../../components/controls/inputs";
import { hostSummary } from "../../../components/host/facts";
import { paths, useNavigate } from "../../../components/shell/navigation";
import type { ConnectionState } from "../../../services/connection/connection-view";
import type { RegistrySnapshot } from "../../../services/hosts/host-registry";
import { AppSettingsShell } from "../shells";

const STORAGE = {
  unavailable: "This browser or device cannot keep saved Hosts safely here.",
  read_failed: "They could not be read.",
  write_failed: "They could not be written.",
  corrupt: "What is stored cannot be read.",
} as const;

/** `connections`: each saved Host's own connection (every saved Host is connected at once). */
export function HostsScreen({ list, connections }: { readonly list: RegistrySnapshot; readonly connections: Readonly<Record<string, ConnectionState>> }) {
  const navigate = useNavigate();
  const add = { label: "Add Host", onPress: () => navigate.go(paths.pair()), primary: true };

  let body;
  if (list.state === "failed") {
    body = (
      <Panel>
        <FactCard fact={{ caption: "Saved Hosts", title: "Couldn't read the saved Hosts", lines: [STORAGE[list.failure ?? "read_failed"], "Nothing was changed on any Host."] }} />
      </Panel>
    );
  } else if (list.state !== "ready") {
    body = (
      <Panel>
        <FactCard fact={{ caption: "Saved Hosts", title: "Loading", tone: "waiting" }} />
      </Panel>
    );
  } else if (list.hosts.length === 0) {
    body = (
      <Panel side={<Note title="Connecting a Host">Show a pairing code on the computer with alphaavatar host pair, then add it here.</Note>}>
        <FactCard fact={{ caption: "Saved Hosts", title: "No saved Hosts", lines: ["This device has not been paired with a Host."] }} />
      </Panel>
    );
  } else {
    body = (
      <Panel side={<Note title="Every Host stays connected">Opening a Host chooses the one Settings shows. The others stay connected; Interaction and Workbench do not follow this choice.</Note>}>
        {list.hosts.map((entry) => (
          <PressableCard key={entry.id} label={`${entry.name}, manage`} hint="Opens this Host's overview" onPress={() => navigate.replace(paths.host(entry.id))} testID={`host-${entry.id}`}>
            <FactCard
              fact={{
                ...hostSummary(entry, connections[entry.id]!),
                caption: [entry.name, entry.local ? "On this computer" : (entry.address ?? "No saved route"), list.selectedId === entry.id ? "Managed in Settings" : null].filter(Boolean).join(" · "),
              }}
            />
          </PressableCard>
        ))}
      </Panel>
    );
  }

  return (
    <AppSettingsShell page="hosts" title="Settings / Hosts" footer={{ actions: [add] }}>
      <PageHeading eyebrow="Hosts" title="Your saved Hosts" lead="Manage saved connections and devices." />
      {body}
    </AppSettingsShell>
  );
}
