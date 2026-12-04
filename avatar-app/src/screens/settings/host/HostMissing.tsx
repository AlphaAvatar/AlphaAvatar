import { FactCard, PageHeading, Panel } from "../../../components/content/blocks";
import { paths, useNavigate } from "../../../components/shell/navigation";
import { AppSettingsShell } from "../shells";

/** A Host page whose Host is not saved here (forgotten, or another device's link), or not loaded yet. */
export function HostMissing({ loading }: { readonly loading: boolean }) {
  const navigate = useNavigate();
  return (
    <AppSettingsShell page="hosts" title="Settings / Hosts" footer={loading ? undefined : { actions: [{ label: "Back to Hosts", onPress: () => navigate.replace(paths.hosts), primary: true }] }}>
      <PageHeading eyebrow="Hosts" title={loading ? "Loading saved Hosts" : "This Host is not saved here"} />
      <Panel>
        <FactCard
          fact={
            loading
              ? { caption: "Saved Hosts", title: "Loading", tone: "waiting" }
              : { caption: "Saved Hosts", title: "Not found", lines: ["It was forgotten on this device, or it was never saved here."] }
          }
        />
      </Panel>
    </AppSettingsShell>
  );
}
