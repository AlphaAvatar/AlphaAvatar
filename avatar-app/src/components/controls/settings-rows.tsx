/**
 * A Settings list (Figma App / Settings / Group heading, Navigation row, Single choice row): a
 * group under its heading; a setting, whole-row navigation to its page (an arrow at its end) or a
 * fact shown as it is; and one choice among options, the chosen one checked, the whole row the
 * target. Values keep one column at the row's end whatever the language, so arrows and checks
 * never move with the text; text wraps rather than shrinks.
 */
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { colors, fonts, radius, size, space, type } from "../../theme";
import { useLayout } from "../shell/layout";
import { Icon } from "./icons";
import { PressableCard } from "./inputs";

export function SettingsGroup({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.groupTitle}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** A setting: its name, what it is now (`detail`), its value; with `onPress`, the whole row
 * opens its page. */
export function SettingRow({
  label,
  detail,
  value,
  onPress,
}: {
  readonly label: string;
  readonly detail?: string;
  readonly value?: string;
  readonly onPress?: () => void;
}) {
  const { compact } = useLayout();
  const content = (
    <View style={styles.rowContent}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {detail !== undefined ? <Text style={styles.rowDetail}>{detail}</Text> : null}
      </View>
      {value !== undefined ? <Text style={[styles.rowValue, compact && styles.rowValueCompact]}>{value}</Text> : null}
      {onPress !== undefined ? <Icon name="back" style={styles.forward} /> : <View style={styles.forward} />}
    </View>
  );
  const spoken = [label, value, detail].filter((part) => part !== undefined).join(", ");
  return onPress !== undefined ? (
    <PressableCard label={spoken} onPress={onPress} style={styles.row}>
      {content}
    </PressableCard>
  ) : (
    <View style={styles.row} accessible accessibilityLabel={spoken}>
      {content}
    </View>
  );
}

/** One choice among options, its rows joined by hairlines. */
export function ChoiceGroup({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View style={styles.choices} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {children}
    </View>
  );
}

/** An option: its name, what it would mean (`detail`); chosen, checked. */
export function ChoiceRow({ label, detail, chosen, onPress }: { readonly label: string; readonly detail?: string; readonly chosen: boolean; readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen }}
      accessibilityLabel={detail === undefined ? label : `${label}, ${detail}`}
      onPress={onPress}
      style={({ pressed }) => [styles.choice, chosen && styles.choiceChosen, pressed && !chosen && styles.choicePressed]}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {detail !== undefined ? <Text style={styles.choiceDetail}>{detail}</Text> : null}
      </View>
      {chosen ? <Icon name="check" /> : <View style={styles.checkSpace} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  group: { gap: space.xs, paddingTop: space.xs },
  groupTitle: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 24, color: colors.text },
  row: { minHeight: 56, padding: space.md, borderBottomWidth: 1, borderBottomColor: colors.border, justifyContent: "center" },
  rowContent: { flexDirection: "row", alignItems: "center", gap: space.md },
  rowText: { flex: 1, minWidth: 0, gap: space.xxs },
  rowLabel: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 24, color: colors.text },
  rowDetail: { ...type.body, color: colors.textSecondary },
  // One column for values, the same in every language: arrows stay where they are.
  rowValue: { ...type.body, color: colors.text, width: 160 },
  rowValueCompact: { width: 104 },
  forward: { width: size.icon, height: size.icon, transform: [{ rotate: "180deg" }] },
  choices: { backgroundColor: colors.choiceEdge, borderRadius: radius.md, overflow: "hidden", gap: 1 },
  choice: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: 14,
    backgroundColor: colors.choice,
  },
  choiceChosen: { backgroundColor: colors.choiceSelected },
  choicePressed: { backgroundColor: colors.actionHover },
  choiceDetail: { ...type.body, color: colors.text },
  checkSpace: { width: size.icon, height: size.icon },
});
