/**
 * A Host's Setup (Figma F00, final instances 4516:93132 / 4516:97308): the bundles saved on the
 * Host and its saved default, each with where it is read from and when, and that an empty
 * directory is not an unconfigured Host; then, read-only, the running configuration: what the
 * Avatar was started with and a restart its saved changes wait for, apart from what is saved
 * (until the Avatar page takes it). Nothing here saves or restarts anything; editing and Doctor
 * come with the pages that implement them. Not read yet is never an empty configuration;
 * management access is named only where this device does not have it.
 */
import { StyleSheet, View } from "react-native";

import { FactCard, Grid, GridCell, PageHeading, type FactModel } from "../../../../../components/content/blocks";
import { ago, authorized, clockTime, restartFact, runningConfigFact } from "../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../i18n";
import type { ConnectionState } from "../../../../../services/connection/connection-view";
import { space } from "../../../../../theme";
import { HostShell } from "../../../shells";
import type { HostPageProps } from "../page";

/** The two cards (saved bundles, saved default), each from the same configuration read. */
function savedFacts(connection: ConnectionState, now: number, t: Messages["host"]): readonly [FactModel, FactModel] {
  const s = t.setup;
  const { configs } = connection;
  if (configs.freshness === "unknown") {
    // Not read: never an empty configuration; management access said only where it is missing.
    const unread = authorized(connection) ? { title: s.notRead, lines: [s.notReadLine] } : { title: s.unknown, lines: [s.managementOnly] };
    return [
      { caption: s.bundles, ...unread },
      { caption: s.savedDefault, ...unread },
    ];
  }
  const list = configs.value;
  const when = configs.freshness === "current" ? s.read(ago(configs.at, now, t.facts)) : s.lastRead(clockTime(configs.at));
  const seen = (title: string) => (configs.freshness === "current" ? title : s.lastSeen(title));
  return [
    {
      caption: s.bundles,
      title: seen(list.bundles.length === 0 ? s.noBundles : s.bundleCount(list.bundles.length)),
      lines: [
        ...list.bundles.map((bundle) => (bundle.name === list.default_bundle ? s.defaultBundle(bundle.name) : bundle.name)),
        s.profiles(list.profiles.map((profile) => profile.name)),
        s.bundlesSource(when),
      ],
    },
    {
      caption: s.savedDefault,
      title: seen(list.default_bundle ?? s.notSet),
      lines: [...(list.settings_problem === null ? [] : [s.settingsProblem(list.settings_problem)]), s.defaultSource(when)],
    },
  ];
}

export function HostSetupScreen({ entry, connection, now, problem, onRetry, onDevicesAndAccess }: HostPageProps) {
  const t = useText().host;
  const s = t.setup;
  const [bundles, saved] = savedFacts(connection, now, t);
  return (
    <HostShell entry={entry} page="setup" problem={problem} onRetry={onRetry} onDevicesAndAccess={onDevicesAndAccess}>
      <PageHeading title={t.pages.setup} lead={s.lead} />
      <Grid>
        <GridCell>
          <FactCard outlined fact={bundles} />
        </GridCell>
        <GridCell>
          <FactCard outlined fact={saved} />
        </GridCell>
      </Grid>
      {/* What runs, read-only, directly below what is saved (Figma 5587:22467): one summary. */}
      <View style={styles.cards}>
        <FactCard outlined fact={runningConfigFact(connection, now, t.facts)} />
        <FactCard outlined fact={restartFact(connection, now, t.facts)} />
        <FactCard outlined fact={{ caption: s.information, title: s.emptyTitle, lines: [s.emptyLine] }} />
      </View>
    </HostShell>
  );
}

const styles = StyleSheet.create({
  cards: { gap: space.sm, marginTop: space.sm },
});
