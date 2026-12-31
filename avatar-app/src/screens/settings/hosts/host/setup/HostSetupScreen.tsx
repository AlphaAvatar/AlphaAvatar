/**
 * A Host's Setup: the bundles saved on the Host and its saved default, each with where it is read
 * from and when, and that an empty directory is not an unconfigured Host; then, read-only, the
 * Running configuration: a summary of what runs and its restart status, its details (saved vs.
 * running, the restart report, the files changed, when they were read) shown on asking. Each
 * saved bundle opens its editor (a draft kept on this device said so), and the repair after an
 * update opens from here. Showing and hiding details is the page's own: nothing saves, switches,
 * starts or restarts anything. Not read yet is never an empty configuration; management access is
 * named only where this device lacks it.
 */
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ButtonRow, FactCard, Grid, GridCell, PageHeading, type FactModel } from "../../../../../components/content/blocks";
import { Button } from "../../../../../components/controls/inputs";
import { RowGroup, SettingRow, SettingsGroup } from "../../../../../components/controls/settings-rows";
import { useLayout } from "../../../../../components/shell/layout";
import { ago, authorized, clockTime, runningConfiguration, savedDefault, type RunningConfiguration } from "../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../i18n";
import type { ConnectionState } from "../../../../../services/hosts/host/connection/connection-view";
import { colors, radius, space, type } from "../../../../../theme";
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
  // The saved default as the Running configuration says it: unreadable is never "Not set".
  const saved = savedDefault(configs);
  const defaultFact: FactModel =
    saved.state === "unreadable"
      ? { caption: s.savedDefault, title: s.defaultUnreadable, lines: [s.settingsProblem(saved.problem), s.defaultSource(saved.current ? s.checkFailed(ago(saved.at, now, t.facts)) : s.lastCheckFailed(clockTime(saved.at)))] }
      : { caption: s.savedDefault, title: seen(list.default_bundle ?? s.notSet), lines: [s.defaultSource(when)] };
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
    defaultFact,
  ];
}

/** The Running configuration card: its summary, and its details on asking (its button the card's
 * width on a phone, as Figma 5619:138634 has it). */
function RunningCard({ running, t }: { readonly running: RunningConfiguration; readonly t: Messages["host"]["facts"]["runningConfig"] }) {
  const { compact } = useLayout();
  const [shown, setShown] = useState(false);
  const part = (title: string, lines: readonly string[]) => (
    <View style={styles.part}>
      <Text accessibilityRole="header" style={styles.partTitle}>
        {title}
      </Text>
      {lines.map((line, index) => (
        <Text key={index} style={styles.line}>
          {line}
        </Text>
      ))}
    </View>
  );
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.cardTitle}>
        {t.title}
      </Text>
      <Text style={styles.summary}>{running.summary}</Text>
      {shown ? (
        <>
          {part(t.comparisonTitle, running.comparison)}
          {part(t.restartTitle, [running.restart])}
          {part(t.changedTitle, [running.changed])}
          <Text style={styles.read}>{running.read}</Text>
        </>
      ) : null}
      <ButtonRow>
        <Button label={shown ? t.hide : t.show} expanded={shown} wide={compact} onPress={() => setShown(!shown)} />
      </ButtonRow>
    </View>
  );
}

export interface HostSetupProps extends HostPageProps {
  /** The bundles a draft is kept for on this device. */
  readonly drafts: readonly string[];
  /** Whether this device may edit (manage access); this computer's Host is the application's. */
  readonly editable: boolean;
  readonly onEdit: (bundle: string) => void;
  readonly onRepair: () => void;
  /** Whether the Host reports a restart needed to use what an installation added (null: not read). */
  readonly restartNeeded: boolean | null;
  readonly onRestart: () => void;
  /** Set up a new configuration (Setup · first use). */
  readonly onNew: () => void;
  /** The Setups under way on this device for this Host, newest first: each taken up where it
   * stands (`onContinue`), after a page left or the App restarted. */
  readonly flows?: readonly { readonly bundle: string; readonly stage: string; readonly started: { readonly at: number } | null }[];
  readonly onContinue?: (bundle: string) => void;
}

export function HostSetupScreen({ entry, connection, now, problem, onRetry, onDevicesAndAccess, drafts, editable, onEdit, onRepair, restartNeeded, onRestart, onNew, flows = [], onContinue }: HostSetupProps) {
  const text = useText();
  const t = text.host;
  const e = text.editing;
  const s = t.setup;
  const [bundles, saved] = savedFacts(connection, now, t);
  const listed = connection.configs.freshness === "unknown" ? [] : connection.configs.value.bundles;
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
      {editable && flows.length > 0 && onContinue !== undefined ? (
        <View style={styles.cards}>
          <SettingsGroup title={text.first.underWay}>
            <RowGroup>
              {flows.map((flow) => (
                <SettingRow key={flow.bundle} label={text.first.underWayRow(flow.bundle)} detail={flow.started !== null ? text.first.startedRow : `${text.first.stepNow}: ${text.first.stepNames[flow.stage] ?? flow.stage}`} onPress={() => onContinue(flow.bundle)} />
              ))}
            </RowGroup>
          </SettingsGroup>
        </View>
      ) : null}
      {editable && restartNeeded ? (
        <View style={styles.cards}>
          <RowGroup>
            <SettingRow label={text.restart.entry} detail={text.restart.entryLine} onPress={onRestart} />
          </RowGroup>
        </View>
      ) : null}
      {editable ? (
        <View style={styles.cards}>
          <SettingsGroup title={e.saved}>
            <Text style={styles.line}>{e.savedLead}</Text>
            <RowGroup>
              {listed.map((bundle) => (
                <SettingRow key={bundle.name} label={e.edit(bundle.name)} detail={drafts.includes(bundle.name) ? e.draftKept : e.savedSettings} onPress={() => onEdit(bundle.name)} />
              ))}
              <SettingRow label={text.first.entry} detail={text.first.entryLine} onPress={onNew} />
              {listed.length > 0 ? <SettingRow label={e.repairEntry} onPress={onRepair} /> : null}
            </RowGroup>
          </SettingsGroup>
        </View>
      ) : null}
      {/* What runs, read-only, directly below what is saved: one card, its details on asking. */}
      <View style={styles.cards}>
        <RunningCard running={runningConfiguration(connection, now, t.facts)} t={t.facts.runningConfig} />
        <FactCard outlined fact={{ caption: s.information, title: s.emptyTitle, lines: [s.emptyLine] }} />
      </View>
    </HostShell>
  );
}

const styles = StyleSheet.create({
  cards: { gap: space.sm, marginTop: space.sm },
  card: { backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.glassEdge, padding: space.md, gap: space.xs },
  cardTitle: { ...type.readingMedium, color: colors.text },
  summary: { ...type.body, color: colors.text },
  part: { gap: space.xxs, marginTop: space.xs },
  partTitle: { ...type.labelMedium, color: colors.text },
  line: { ...type.body, color: colors.textSecondary },
  read: { ...type.body, color: colors.textSecondary, marginTop: space.xs },
});
