/**
 * A Setup's check as it runs and as it ended (Setup · Check): each check the Host reports, in the
 * order it first reported it, with how it stands; how many have ended, with a bar, only once the
 * Host says how many there are, else the stage it is at. What is shown is the Host's report alone:
 * nothing advances with time, and nothing but a newer report changes it. A check is a validation
 * of the configuration as written, installed and stored, said so beside its result.
 */
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { Body, ProgressBar } from "../../../../../../components/content/blocks";
import { RowGroup } from "../../../../../../components/controls/settings-rows";
import { localized, useLanguage, useText, type Language, type Messages } from "../../../../../../i18n";
import type { CheckItem } from "../../../../../../protocol";
import type { CheckRun as Run } from "../../../../../../services/react";
import { colors, fonts, space, stateColors, type } from "../../../../../../theme";

/** What a check is called: a part as its module names it, else as the check names it. */
export function checkTitle(item: CheckItem, language: Language, t: Messages["guided"]): string {
  if (item.scope === "part") return (item.shown && localized(item.shown.title, language)) ?? item.part ?? item.id;
  return t.checkItems[item.scope] ?? item.id;
}

const TONES: Readonly<Record<CheckItem["state"], string>> = {
  waiting: colors.textSecondary,
  running: colors.progress,
  passed: stateColors.healthy,
  failed: stateColors.failed,
  skipped: colors.textSecondary,
};

/** One check: its name, then how it stands, in words and its state's color, the one under way with
 * an indicator; a failed one with what the Host said of it. */
function CheckRow({ item, language, t }: { readonly item: CheckItem; readonly language: Language; readonly t: Messages["guided"] }) {
  const title = checkTitle(item, language, t);
  const state = t.checkStates[item.state] ?? item.state;
  const detail = item.state === "failed" ? item.detail : item.state === "skipped" ? t.blocked : null;
  return (
    <View style={styles.row} accessible accessibilityLabel={[title, state, detail].filter(Boolean).join(", ")}>
      <View style={styles.line}>
        <Text style={styles.label}>{title}</Text>
        <View style={styles.state}>
          {item.state === "running" ? <ActivityIndicator size="small" color={colors.progress} /> : null}
          <Text style={[styles.stateText, { color: TONES[item.state] }]}>{state}</Text>
        </View>
      </View>
      {detail ? <Text style={styles.detail}>{detail}</Text> : null}
    </View>
  );
}

/** The check's items, and where it stands: `items` the ones shown (all, or those that need
 * attention once it ended). */
export function CheckRunBody({ run, items, rechecking, bundle }: { readonly run: Run; readonly items?: readonly CheckItem[]; readonly rechecking: boolean; readonly bundle: string }) {
  const t = useText().guided;
  const { language } = useLanguage();
  const shown = items ?? run.items;
  const done = run.items.filter((item) => item.state === "passed" || item.state === "failed" || item.state === "skipped").length;
  const running = run.items.find((item) => item.state === "running");
  // A total the Host gave, and every check it counts reported: only then a count and a bar.
  const counted = run.total !== null && run.items.length === run.total;
  return (
    <View style={styles.stack}>
      {counted ? (
        <View style={styles.progress}>
          <Text style={styles.complete} accessibilityLiveRegion="polite">
            {t.complete(done, run.total!)}
          </Text>
          <ProgressBar completed={done} total={run.total!} label={t.complete(done, run.total!)} />
        </View>
      ) : !run.ended ? (
        <Text style={styles.complete} accessibilityLiveRegion="polite">
          {running !== undefined ? t.checkingItem(checkTitle(running, language, t)) : run.accepted ? t.readingConfiguration : t.askingCheck}
        </Text>
      ) : null}
      {shown.length > 0 ? (
        <RowGroup>
          {shown.map((item) => (
            <CheckRow key={item.id} item={item} language={language} t={t} />
          ))}
        </RowGroup>
      ) : null}
      {rechecking ? <Body>{t.rechecked(bundle)}</Body> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  progress: { gap: space.xs },
  complete: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 24, color: colors.accent },
  row: { minHeight: 48, paddingHorizontal: space.md, paddingVertical: space.sm, justifyContent: "center", gap: space.xxs },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space.md, rowGap: space.xxs },
  label: { ...type.body, color: colors.text, flexShrink: 1, flexGrow: 1, flexBasis: 160, minWidth: 0 },
  state: { flexDirection: "row", alignItems: "center", gap: space.xs },
  stateText: { ...type.body },
  detail: { ...type.body, color: colors.textSecondary },
});
