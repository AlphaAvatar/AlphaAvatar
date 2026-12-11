/**
 * Settings (Figma S00): this App's (its preferences, the Hosts saved here, its version), apart
 * from any Host's.
 */
import { FactCard, PageHeading, Panel, SectionCaption } from "../../../components/content/blocks";
import { PressableCard } from "../../../components/controls/inputs";
import { paths, useNavigate } from "../../../components/shell/navigation";
import { useText } from "../../../i18n";
import { AppSettingsShell } from "../shells";

export function SettingsScreen({ version, hostCount }: { readonly version: string | null; readonly hostCount: number | null }) {
  const navigate = useNavigate();
  const t = useText().settings;
  const o = t.overview;
  return (
    <AppSettingsShell page="overview">
      <PageHeading title={t.title} lead={o.lead} />
      <Panel>
        <PressableCard label={o.openPreferences} onPress={() => navigate.replace(paths.preferences)}>
          <FactCard fact={{ caption: o.thisApp, title: o.preferencesTitle, lines: [o.preferencesDetail] }} />
        </PressableCard>
        <PressableCard label={o.openHosts} onPress={() => navigate.replace(paths.hosts)}>
          <FactCard fact={{ caption: hostCount === null ? o.hosts : o.hostsSaved(hostCount), title: o.hosts, lines: [o.hostsDetail] }} />
        </PressableCard>
        <FactCard fact={{ caption: o.thisApp, title: o.version(version), lines: [o.versionDetail] }} />
      </Panel>
      <SectionCaption>{o.firstUse}</SectionCaption>
      <Panel>
        <PressableCard label={o.setUp} onPress={() => navigate.go(paths.welcome)}>
          <FactCard fact={{ caption: o.getStarted, title: o.setUp, lines: [o.setUpDetail] }} />
        </PressableCard>
      </Panel>
    </AppSettingsShell>
  );
}
