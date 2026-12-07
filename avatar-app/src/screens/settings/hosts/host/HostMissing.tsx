import { FactCard, PageHeading, Panel } from "../../../../components/content/blocks";
import { paths, useNavigate } from "../../../../components/shell/navigation";
import type { RegistrySnapshot } from "../../../../services/hosts/host-registry";
import { AppSettingsShell } from "../../shells";

const STORAGE = {
  unavailable: "This browser or device cannot keep saved Hosts safely here.",
  read_failed: "Secure storage could not be read.",
  write_failed: "Secure storage could not be written.",
  corrupt: "What is stored cannot be read.",
} as const;

/**
 * A Host page without its Host: the saved Hosts not read yet; not readable (then whether this Host
 * is saved here is unknown, never "not saved"); or read, and it is not among them (forgotten, or a
 * link from another device).
 */
export function HostMissing({ list }: { readonly list: RegistrySnapshot }) {
  const navigate = useNavigate();
  const back = { actions: [{ label: "Back to Hosts", onPress: () => navigate.replace(paths.hosts), primary: true }] };
  if (list.state === "idle" || list.state === "loading") {
    return (
      <AppSettingsShell page="hosts" title="Settings / Hosts">
        <PageHeading eyebrow="Hosts" title="Loading saved Hosts" />
        <Panel>
          <FactCard fact={{ caption: "Saved Hosts", title: "Loading", tone: "waiting" }} />
        </Panel>
      </AppSettingsShell>
    );
  }
  if (list.state === "failed") {
    return (
      <AppSettingsShell page="hosts" title="Settings / Hosts" footer={back}>
        <PageHeading eyebrow="Hosts" title="Couldn't read the saved Hosts" />
        <Panel>
          <FactCard
            fact={{
              caption: "This Host",
              title: "Unknown",
              lines: [STORAGE[list.failure ?? "read_failed"], "Whether this Host is saved here is unknown: nothing was removed, here or on the Host."],
            }}
          />
        </Panel>
      </AppSettingsShell>
    );
  }
  return (
    <AppSettingsShell page="hosts" title="Settings / Hosts" footer={back}>
      <PageHeading eyebrow="Hosts" title="This Host is not saved here" />
      <Panel>
        <FactCard fact={{ caption: "Saved Hosts", title: "Not found", lines: ["It was forgotten on this device, or it was never saved here."] }} />
      </Panel>
    </AppSettingsShell>
  );
}
