/**
 * Settings (Figma S00): this App's (its preferences, the Hosts saved here, its version), apart
 * from any Host's.
 */
import { FactCard, PageHeading, Panel, SectionCaption } from "../../../components/content/blocks";
import { PressableCard } from "../../../components/controls/inputs";
import { paths, useNavigate } from "../../../components/shell/navigation";
import { AppSettingsShell } from "../shells";

export function SettingsScreen({ version, hostCount }: { readonly version: string | null; readonly hostCount: number | null }) {
  const navigate = useNavigate();
  return (
    <AppSettingsShell page="overview" title="Settings">
      <PageHeading title="Settings" lead="Manage this App and the Hosts it connects to." />
      <Panel>
        <PressableCard label="Open App preferences" onPress={() => navigate.replace(paths.preferences)}>
          <FactCard fact={{ caption: "This App", title: "App preferences", lines: ["Appearance, language, motion and text size on this device."] }} />
        </PressableCard>
        <PressableCard label="Open Hosts" onPress={() => navigate.replace(paths.hosts)}>
          <FactCard
            fact={{
              caption: hostCount === null ? "Hosts" : `Hosts · ${hostCount} saved`,
              title: "Hosts",
              lines: ["Connect, pair and manage a specific Host."],
            }}
          />
        </PressableCard>
        <FactCard fact={{ caption: "This App", title: `Version ${version ?? "unknown"}`, lines: ["Updates come from where the App was installed."] }} />
      </Panel>
      <SectionCaption>First use & connection</SectionCaption>
      <Panel>
        <PressableCard label="Set up a device" onPress={() => navigate.go(paths.welcome)}>
          <FactCard fact={{ caption: "Get started", title: "Set up a device", lines: ["Install guidance, connect or pair again. Saved Hosts stay saved."] }} />
        </PressableCard>
      </Panel>
    </AppSettingsShell>
  );
}
