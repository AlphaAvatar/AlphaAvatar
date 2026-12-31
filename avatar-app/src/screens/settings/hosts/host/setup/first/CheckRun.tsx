/**
 * A Setup's check as it runs and as it ended (Setup · Check): each check the Host reports, in the
 * order it first reported it, with how it stands; how many have ended, with a bar, only once the
 * Host says how many there are, else the stage it is at. What is shown is the Host's report alone:
 * nothing advances with time, and nothing but a newer report changes it. Each says what it is: a
 * validation of the configuration as written, installed and stored, or a service's server reached
 * (nothing asked of it); neither is the Avatar running or a call, which a start and a call say. A
 * part's check kept from the last one over what is unchanged is said so.
 */
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { Body, ProgressBar } from "../../../../../../components/content/blocks";
import { RowGroup, SettingRow } from "../../../../../../components/controls/settings-rows";
import { localized, useLanguage, useText, type Language, type Messages } from "../../../../../../i18n";
import type { CheckItem } from "../../../../../../protocol";
import type { CheckRun as Run } from "../../../../../../services/react";
import { colors, fonts, space, stateColors, type } from "../../../../../../theme";

/** What a check is called: a part or a service as its module names it (what the parts reach, as
 * the check names it, where it is none of them), else as the check names it. */
export function checkTitle(item: CheckItem, language: Language, t: Messages["guided"]): string {
  if (item.scope === "part" || item.scope === "service") return (item.shown && localized(item.shown.title, language)) ?? item.part ?? t.checkItems[item.id] ?? item.id;
  return t.checkItems[item.scope] ?? item.id;
}

/** How a check stands, in words: a service reached, not reached or whose reaching cannot be told
 * here (never said not reached), what the parts reach not read (never said not reached either),
 * a part kept unchanged, else as it is. */
function stateWords(item: CheckItem, t: Messages["guided"]): string {
  if (item.state === "skipped" && item.reason === "unchanged") return t.unchanged;
  if (item.kind === "reachability" && item.reason === "unverifiable") return t.reachStates.unverifiable!;
  if (item.kind === "reachability" && item.state === "failed" && item.reason !== "unreachable") return t.reachStates.unread!;
  if (item.kind === "reachability" && (item.state === "passed" || item.state === "failed")) return t.reachStates[item.state]!;
  return t.checkStates[item.state] ?? item.state;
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
  const state = stateWords(item, t);
  const kept = item.state === "skipped" && item.reason === "unchanged";
  const what = t.checkKinds[item.kind] ?? item.kind;
  // One whose reaching can't be told here: what to look at, beside what the Host said of it.
  const unverifiable = item.kind === "reachability" && item.reason === "unverifiable";
  const said = unverifiable ? [t.unverifiableLine, item.detail].filter(Boolean).join(" ") : item.detail;
  const detail = item.state === "failed" ? said : kept ? t.unchangedLine : item.state === "skipped" ? t.blocked : null;
  return (
    <View style={styles.row} accessible accessibilityLabel={[title, what, state, detail].filter(Boolean).join(", ")}>
      <View style={styles.line}>
        <View style={styles.name}>
          <Text style={styles.label}>{title}</Text>
          <Text style={styles.kind}>{what}</Text>
        </View>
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
 * attention once it ended); `details`, the row of the check of that scope opening what the
 * results cover, by its label; `more`, a last row of the list (all of them shown, or those
 * alone). */
export function CheckRunBody({
  run,
  items,
  rechecking,
  bundle,
  details,
  more,
}: {
  readonly run: Run;
  readonly items?: readonly CheckItem[];
  readonly rechecking: boolean;
  readonly bundle: string;
  readonly details?: { readonly scope: CheckItem["scope"]; readonly label: string; readonly onPress: () => void };
  readonly more?: { readonly label: string; readonly onPress: () => void };
}) {
  const t = useText().guided;
  const { language } = useLanguage();
  const shown = items ?? run.items;
  const kept = run.items.filter((item) => item.state === "skipped" && item.reason === "unchanged").length;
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
          {shown.map((item) =>
            details !== undefined && item.scope === details.scope ? (
              <SettingRow key={item.id} label={details.label} detail={item.state === "failed" ? (item.detail ?? undefined) : undefined} value={stateWords(item, t)} onPress={details.onPress} />
            ) : (
              <CheckRow key={item.id} item={item} language={language} t={t} />
            ),
          )}
          {more !== undefined ? <SettingRow label={more.label} onPress={more.onPress} /> : null}
        </RowGroup>
      ) : null}
      {rechecking ? <Body>{kept > 0 ? t.recheckedSome(bundle, kept) : t.rechecked(bundle)}</Body> : null}
      {shown.some((item) => item.kind === "reachability") ? <Body>{t.reachMeaning}</Body> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  progress: { gap: space.xs },
  complete: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 24, color: colors.accent },
  row: { minHeight: 48, paddingHorizontal: space.md, paddingVertical: space.sm, justifyContent: "center", gap: space.xxs },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space.md, rowGap: space.xxs },
  name: { flexShrink: 1, flexGrow: 1, flexBasis: 160, minWidth: 0, gap: space.xxs },
  label: { ...type.body, color: colors.text },
  kind: { ...type.caption, color: colors.textSecondary },
  state: { flexDirection: "row", alignItems: "center", gap: space.xs },
  stateText: { ...type.body },
  detail: { ...type.body, color: colors.textSecondary },
});
