/**
 * A Settings list (Figma App / Settings / Group heading, Navigation row, Single choice row): a
 * group under its heading; rows of one object or group of facts in one panel, hairlines between
 * them (RowGroup); a setting, whole-row navigation to its page (an arrow at its end) or a fact
 * shown as it is, with no arrow; a fact's name, value and evidence (InfoRow); and one choice among
 * options, the chosen one checked, the whole row the target. A value takes the width its text
 * needs, beside the setting's name while both fit and under it when they do not (a narrow window,
 * a large text, a long word); the arrow or check stays at the row's end. Text wraps between words
 * rather than shrinks.
 */
import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type TextStyle } from "react-native";

import { colors, fonts, radius, size, space, type } from "../../theme";
import { useLayout } from "../shell/layout";
import { Icon, type IconName } from "./icons";
import { Button, PressableCard, useInteraction, type ButtonProps } from "./inputs";

/** A group under its heading; `action`, what acts on the whole group (Figma C04's Refresh),
 * beside the heading while both fit and under it when they do not. */
export function SettingsGroup({ title, action, children }: { readonly title: string; readonly action?: ButtonProps; readonly children: ReactNode }) {
  return (
    <View style={styles.group}>
      <View style={styles.groupHeading}>
        <Text accessibilityRole="header" style={[styles.groupTitle, styles.groupTitleText]}>
          {title}
        </Text>
        {action !== undefined ? <Button {...action} /> : null}
      </View>
      {children}
    </View>
  );
}

/** A long address or key breaks anywhere rather than run off a narrow screen (Web). */
const BREAK = (Platform.OS === "web" ? { wordBreak: "break-word", overflowWrap: "anywhere" } : {}) as TextStyle;

/** The rows given, as shown, each with its own key: a fragment's rows are rows of the group too
 * (a branch giving two), their keys scoped to it so that two fragments' never meet; null,
 * undefined and booleans (a row not shown) are none, and take no key from the rows after them.
 * Children.toArray keys a row by its own key or its place among its siblings, so a row added or
 * removed before another never changes the other's. */
function rowsOf(children: ReactNode, scope = ""): { readonly key: string; readonly row: ReactNode }[] {
  return Children.toArray(children).flatMap((child, index) => {
    const key = `${scope}${isValidElement(child) && child.key !== null ? child.key : `#${index}`}`;
    return isValidElement<{ readonly children?: ReactNode }>(child) && child.type === Fragment ? rowsOf(child.props.children, `${key}/`) : [{ key, row: child }];
  });
}

/** Rows of one object or one group of facts (Figma's grouped panel): one surface, a hairline
 * between each two rows shown, none around an empty one; `footer`, an action of the panel's own
 * (Figma TC's Copy), the panel's width at its end, with no hairline. */
export function RowGroup({ children, footer }: { readonly children: ReactNode; readonly footer?: ReactNode }) {
  const rows = rowsOf(children);
  if (rows.length === 0) return null;
  return (
    <View style={styles.panel}>
      {/* Keyed by the row, never by its place: one added before another leaves the other (its
          focus, its state) as it is. */}
      {rows.map(({ key, row }, index) => (
        <View key={key} style={index > 0 ? styles.hairline : undefined}>
          {row}
        </View>
      ))}
      {footer}
    </View>
  );
}

/** A fact in a panel (Figma Fact): what it is, what it says, and its evidence (its source and
 * freshness, more lines); an identifier to compare or copy (`code`) in the code face; a value to
 * select and copy as it is (`technical`: an address, a key in full) in the body face (Figma C06
 * D1, TC); either selectable, a long one wrapping anywhere. Read only. */
export function InfoRow({
  label,
  value,
  lines = [],
  code,
  technical = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly lines?: readonly string[];
  readonly code?: string | null;
  readonly technical?: boolean;
}) {
  return (
    // Said as a setting row is: its name, then what it says, line by line.
    <View style={styles.info} accessible accessibilityLabel={`${label}, ${[value, code, ...lines].filter((part): part is string => typeof part === "string" && part !== "").join("\n")}`}>
      <Text accessibilityRole="header" style={styles.infoLabel}>
        {label}
      </Text>
      <Text selectable={technical} style={[styles.infoValue, BREAK]}>
        {value}
      </Text>
      {code ? (
        <Text selectable style={[styles.infoCode, BREAK]}>
          {code}
        </Text>
      ) : null}
      {lines.map((line, index) => (
        <Text key={index} style={[styles.infoLine, BREAK]}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** A setting: its name, what it is now (`detail`), its value; with `onPress`, the whole row
 * opens its page, its symbol (`icon`) included. */
export function SettingRow({
  label,
  detail,
  value,
  icon,
  onPress,
}: {
  readonly label: string;
  readonly detail?: string;
  readonly value?: string;
  /** What the row is about (Figma C05's symbols), before its name. */
  readonly icon?: IconName;
  readonly onPress?: () => void;
}) {
  const { compact } = useLayout();
  const content = (
    <View style={styles.rowContent}>
      {icon !== undefined ? <Icon name={icon} /> : null}
      <View style={styles.rowMain}>
        <View style={[styles.rowText, compact && styles.rowTextCompact]}>
          <Text style={[styles.rowLabel, BREAK]}>{label}</Text>
          {detail !== undefined ? <Text style={[styles.rowDetail, BREAK]}>{detail}</Text> : null}
        </View>
        {value !== undefined ? <Text style={[styles.rowValue, BREAK]}>{value}</Text> : null}
      </View>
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
  const { focused, hovered, handlers } = useInteraction();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen }}
      accessibilityLabel={detail === undefined ? label : `${label}, ${detail}`}
      onPress={onPress}
      style={({ pressed }) => [styles.choice, chosen && styles.choiceChosen, hovered && styles.choiceHovered, pressed && styles.choicePressed, focused && styles.choiceFocused]}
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
  groupHeading: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space.md, rowGap: space.xs },
  groupTitleText: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 },
  panel: { backgroundColor: colors.choice, borderWidth: 1, borderColor: colors.border, borderRadius: radius.lg, overflow: "hidden" },
  hairline: { borderTopWidth: 1, borderTopColor: colors.border },
  row: { minHeight: 56, paddingHorizontal: space.md, paddingVertical: space.sm, justifyContent: "center" },
  info: { paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.xxs },
  infoLabel: { fontFamily: fonts.semibold, fontSize: 14, lineHeight: 20, color: colors.text },
  infoValue: { ...type.body, color: colors.text },
  infoCode: { ...type.codeSmall, color: colors.text },
  infoLine: { ...type.body, color: colors.textSecondary },
  rowContent: { flexDirection: "row", alignItems: "center", gap: space.md },
  // A basis, so that a value wider than what is left goes under the name rather than squeezing it.
  rowText: { flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, gap: space.xxs },
  rowLabel: { fontFamily: fonts.semibold, fontSize: 16, lineHeight: 24, color: colors.text },
  rowDetail: { ...type.body, color: colors.textSecondary },
  // The name and its value side by side while both fit, else the value under it.
  rowMain: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.md, rowGap: space.xxs },
  rowTextCompact: { flexBasis: 160 },
  rowValue: { ...type.body, color: colors.text, flexShrink: 1 },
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
  // Hovered or pressed, chosen or not, the row takes the state's fill; focus is a 2-point edge
  // inside it (Figma Single choice row, Focus), the group around clipping anything outside.
  choiceHovered: { backgroundColor: colors.choiceHover },
  choicePressed: { backgroundColor: colors.choicePressed },
  choiceFocused: { outlineColor: colors.choiceFocus, outlineStyle: "solid", outlineWidth: size.focusRing, outlineOffset: -size.focusRing },
  choiceDetail: { ...type.body, color: colors.text },
  checkSpace: { width: size.icon, height: size.icon },
});
