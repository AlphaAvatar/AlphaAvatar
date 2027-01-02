/**
 * Repair after an update (Setup · Updated, Held, UpgradeFailed, Unmapped, Verify, Ready): how the
 * Host says its last update ended, kept apart: updated with bundles to repair, pending (nothing
 * changed, the previous installation retained, the target unable to tell what to install until
 * the configuration is repaired and the same command runs on the Host again), failed or stopped.
 * Each setting at fault is located (bundle, section and part, file, line): one a form field types
 * opens there, any other its file's text, the value kept. A bundle passes only once its check
 * here says so; nothing is migrated, overwritten or guessed.
 */
import { StyleSheet, Text, View } from "react-native";

import { FactCard, PageHeading, Stack } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import type { UpgradeBundle, UpgradeProblem } from "../../../../../../protocol";
import type { BundleCheck, RepairState } from "../../../../../../services/hosts/host/setup/repair/repair";
import { useReconnect } from "../../../../../../services/react";
import { colors, space, type } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import { trackedActivity, type HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";

export interface RepairProps extends HostPageProps {
  readonly state: RepairState;
  readonly onRead: () => void;
  readonly onCheck: (bundle: string) => void;
  readonly onCheckAsked: () => void;
  readonly onDone: () => void;
  /** The Host's connection checked again (a check refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  readonly onForm: (bundle: string, location: string) => void;
  readonly onFile: (bundle: string, file: string, line: number | null) => void;
  readonly onAvatar: () => void;
  readonly onBack: () => void;
}

/** A setting at fault, as the API names its file (`profiles/…`), from where loading read it. */
function fileName(problem: UpgradeProblem): string | null {
  return problem.file === null ? null : problem.file.replace(/^configs\//, "").replace(/\.ya?ml$/, "");
}

function Problems({ bundle, problems, props }: { readonly bundle: string; readonly problems: readonly UpgradeProblem[]; readonly props: RepairProps }) {
  const t = useText().editing;
  return (
    <RowGroup>
      {problems.map((problem) => {
        const file = fileName(problem);
        const where = [problem.part ?? problem.section, problem.file, problem.line === null ? null : t.written(problem.line)].filter((one): one is string => one !== null).join(" · ");
        return (
          <View key={`${problem.location}|${problem.file ?? ""}|${problem.line ?? ""}`} style={styles.problem}>
            <InfoRow label={problem.location} value={problem.problem} lines={[where]} />
            <SettingRow label={t.fixInForm} onPress={() => props.onForm(bundle, problem.location)} />
            {file !== null ? <SettingRow label={t.openFile} onPress={() => props.onFile(bundle, file, problem.line)} /> : null}
          </View>
        );
      })}
    </RowGroup>
  );
}

/** A bundle the update named, with its check here, if any. */
function Bundle({ entry, check, props }: { readonly entry: UpgradeBundle; readonly check: BundleCheck | undefined; readonly props: RepairProps }) {
  const t = useText().editing;
  const busy = props.state.asked.step === "sending" || props.state.asked.step === "accepted" || props.state.asked.step === "reading";
  const action: ButtonProps = { label: t.checkBundle, onPress: () => props.onCheck(entry.bundle), disabled: busy };
  if (check?.state === "passed") {
    return (
      <SettingsGroup title={t.bundleOf(entry.bundle)}>
        <FactCard outlined fact={{ caption: entry.bundle, title: t.passed, lines: [t.passedLine] }} />
        <SettingRow label={t.goToAvatar} onPress={props.onAvatar} />
      </SettingsGroup>
    );
  }
  const problems = check?.state === "refused" ? check.problems : entry.problems;
  const detail = check?.state === "untold" ? t.untold(check.detail) : check === undefined && entry.problems.length === 0 ? (entry.detail ?? t.uncheckedLine) : null;
  return (
    <SettingsGroup title={t.bundleOf(entry.bundle)} action={action}>
      {detail !== null ? <Text style={styles.note}>{detail}</Text> : null}
      {problems.length > 0 ? <Problems bundle={entry.bundle} problems={problems} props={props} /> : null}
    </SettingsGroup>
  );
}

export function RepairScreen(props: RepairProps) {
  const words = useText();
  const t = words.editing;
  const { state } = props;
  // A check refused as the Host stopped or restarted: reconnecting to the same Host, then reviewed.
  const stopped = state.asked.step === "refused" && state.asked.code === "host_stopping";
  const reconnect = useReconnect(props.connection, props.onReconnect, stopped ? "check" : null);
  const read = state.upgrade;
  const shell = (content: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={props.entry} page="setup" inner={t.repairTitle} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <Stack>
        <PageHeading title={t.repairTitle} lead={t.repairLead} activity={trackedActivity(state.asked)} />
        {content}
      </Stack>
    </HostShell>
  );
  const asked = state.asked;
  const askedActions: ButtonProps[] =
    asked.step === "unknown" || asked.step === "storage"
      ? [{ label: t.checkStatus, primary: true, onPress: props.onCheckAsked }, ...(asked.step === "unknown" && asked.final ? [{ label: t.stopTracking, onPress: props.onDone }] : [])]
      : asked.step === "ended" || asked.step === "refused"
        ? [{ label: t.done, onPress: props.onDone }]
        : [];
  const back: ButtonProps = { label: t.backToSetup, onPress: props.onBack };

  if (stopped) {
    // Nothing of it started: back to the configurations to check once the same Host is verified.
    const shown = stoppedPage(reconnect.step, { host: props.entry.name, request: t.requestRepairCheck, kept: t.keptRepair, next: t.nextRepair, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: props.onDone, onLater: props.onBack, t: words.stopping });
    return shell(<FactCard outlined fact={{ caption: t.repairTitle, title: shown.title, lines: [...shown.lines] }} />, shown.actions);
  }
  if (read.state !== "read") {
    const failed = read.state === "failed" ? read : null;
    return shell(<FactCard outlined fact={{ caption: t.repairTitle, title: failed === null ? t.reading : failed.code, lines: failed === null ? [] : [failed.message] }} />, failed === null ? [back] : [{ label: t.checkAgain, primary: true, onPress: props.onRead }, back]);
  }
  if (read.upgrade === null) {
    return shell(<FactCard outlined fact={{ caption: t.repairTitle, title: read.problem === null ? t.noUpgrade : t.upgradeProblem(read.problem), lines: [] }} />, [back]);
  }
  const upgrade = read.upgrade;
  const named = [...upgrade.repair, ...upgrade.unchecked];
  const title = upgrade.state === "upgraded" ? (named.length > 0 || !upgrade.checked ? t.upgraded : t.upgradedClean) : t[upgrade.state];
  const lines = [
    t.builds(upgrade.previous, upgrade.target),
    t.installedNow(upgrade.current),
    upgrade.state === "pending" ? t.pendingLine : upgrade.state === "upgraded" ? t.upgradedLine : t.upgradeFailedLine,
    ...(upgrade.failure !== null ? [upgrade.failure] : []),
    ...(!upgrade.checked ? [t.recovered] : []),
  ];
  const checking = asked.step === "sending" || asked.step === "accepted" || asked.step === "reading";
  return shell(
    <View style={styles.stack}>
      <FactCard outlined fact={{ caption: upgrade.at, title, lines }} />
      {checking ? <FactCard outlined fact={{ caption: t.checking, title: t.checking, lines: [t.checkingRepair] }} /> : null}
      {asked.step === "unknown" ? <FactCard outlined fact={{ caption: t.checking, title: t.unclearTitle, lines: [t.notKnown[asked.why]] }} /> : null}
      {named.map((entry) => (
        <Bundle key={entry.bundle} entry={entry} check={state.checks[entry.bundle]} props={props} />
      ))}
    </View>,
    [...askedActions, back],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  problem: { gap: space.xxs },
  note: { ...type.body, color: colors.textSecondary },
});
