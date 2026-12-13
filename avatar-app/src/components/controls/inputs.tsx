/**
 * What is pressed or typed into (Figma App / Button, App / Field, App / Toggle): at least 44
 * points to touch, a 2-point blue ring around the one with keyboard focus, a label read by
 * assistive technology, and a disabled state that says so.
 */
import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from "react-native";

import { colors, radius, size, space, stateColors, type } from "../../theme";
import { Icon, type IconName } from "./icons";

/** The ring around what has focus: drawn outside it, never by color alone (it is a shape). */
export const FOCUS_RING: ViewStyle = {
  outlineColor: colors.focus,
  outlineStyle: "solid",
  outlineWidth: size.focusRing,
  outlineOffset: size.focusOffset,
};

/** Focus and hover, as a control draws them: kept by its own events, on every platform. */
function useInteraction() {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  return {
    focused,
    hovered,
    handlers: {
      onFocus: () => setFocused(true),
      onBlur: () => setFocused(false),
      onHoverIn: () => setHovered(true),
      onHoverOut: () => setHovered(false),
    },
  };
}

export interface ButtonProps {
  readonly label: string;
  readonly onPress: () => void;
  readonly primary?: boolean;
  readonly disabled?: boolean;
  readonly icon?: IconName;
  /** Fills its row (a phone's footer). */
  readonly wide?: boolean;
  readonly hint?: string;
  /** The section it opens is the one shown: outlined in the accent color, and said so. */
  readonly current?: boolean;
  /** It removes something (a device's access): in the failed state's color, never the primary
   * one, so it is never taken for the page's main action. */
  readonly danger?: boolean;
  /** It shows or hides a section: whether that section is shown, said so. */
  readonly expanded?: boolean;
  readonly testID?: string;
}

export function Button({ label, onPress, primary = false, disabled = false, icon, wide = false, hint, current = false, danger = false, expanded, testID }: ButtonProps) {
  const { focused, hovered, handlers } = useInteraction();
  const fill = primary ? (hovered && !disabled ? colors.primaryHover : colors.primary) : hovered && !disabled ? colors.actionHover : colors.action;
  return (
    <Pressable
      {...handlers}
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled, selected: current }}
      aria-expanded={expanded}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: fill, borderColor: primary ? colors.primary : danger ? stateColors.failed : current ? colors.accent : colors.border },
        wide && styles.wide,
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
        focused && FOCUS_RING,
      ]}
    >
      {icon !== undefined ? <Icon name={icon} /> : null}
      <Text style={[styles.buttonText, { color: primary ? colors.onPrimary : danger ? stateColors.failed : colors.actionText }]} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A round button that is only an icon (the Settings button): its label is spoken, not shown. */
export function IconButton({
  icon,
  label,
  onPress,
  current = false,
  round = false,
}: {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  /** The section it opens is the one shown: outlined in the accent color, and said so. */
  readonly current?: boolean;
  readonly round?: boolean;
}) {
  const { focused, hovered, handlers } = useInteraction();
  return (
    <Pressable
      {...handlers}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: current }}
      style={({ pressed }) => [
        styles.iconButton,
        round ? styles.round : null,
        round ? { borderColor: current ? colors.accent : colors.border, backgroundColor: hovered ? colors.actionHover : colors.action } : hovered && styles.hover,
        pressed && styles.pressed,
        focused && FOCUS_RING,
      ]}
    >
      <Icon name={icon} />
    </Pressable>
  );
}

/** A link drawn as text (a crumb of the path, Back to app): 44 points tall to touch, its icon
 * (back) before the text, if any. `flush`: no padding of its own, its text where the link
 * starts (in a path, whose gaps space it). A long label wraps. */
export function TextLink({
  label,
  onPress,
  icon,
  hint,
  strong = false,
  flush = false,
  pill = false,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly icon?: IconName;
  readonly hint?: string;
  readonly strong?: boolean;
  readonly flush?: boolean;
  /** Outlined and rounded (a phone's header): its label at most two lines, said whole. */
  readonly pill?: boolean;
}) {
  const { focused, hovered, handlers } = useInteraction();
  return (
    <Pressable
      {...handlers}
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [styles.link, flush && styles.linkFlush, pill && styles.linkPill, hovered && styles.hover, pressed && styles.pressed, focused && FOCUS_RING]}
    >
      {icon !== undefined ? <Icon name={icon} /> : null}
      <Text style={[styles.linkText, strong && styles.linkStrong]} numberOfLines={pill ? 2 : undefined}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A pressable row or card (a saved Host, a Settings section): its whole area is the target. */
export function PressableCard({
  label,
  hint,
  onPress,
  children,
  style,
  testID,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly onPress: () => void;
  readonly children: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
}) {
  const { focused, hovered, handlers } = useInteraction();
  return (
    <Pressable
      {...handlers}
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [style, hovered && styles.hover, pressed && styles.pressed, focused && FOCUS_RING]}
    >
      {children}
    </Pressable>
  );
}

export function Field({
  label,
  value,
  onChange,
  placeholder,
  note,
  multiline = false,
  secure = false,
  problem,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly note?: string;
  readonly multiline?: boolean;
  readonly secure?: boolean;
  /** What is wrong with the value: said in words beside it, not only by the outline. */
  readonly problem?: string | null;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={note}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.textSecondary}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={secure}
        multiline={multiline}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          styles.input,
          multiline && styles.multiline,
          { borderColor: focused ? colors.accent : problem ? colors.textSecondary : colors.border },
          focused && FOCUS_RING,
        ]}
      />
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {note !== undefined ? <Text style={styles.fieldNote}>{note}</Text> : null}
    </View>
  );
}

/**
 * A switch: the whole row is its target. Its role and state are the ARIA ones (`role`,
 * `aria-checked`), which React Native Web writes to the page and iOS reads as a switch's; Space
 * turns it as a switch's does (React Native Web presses only buttons with Space), without
 * scrolling the page, and Enter or a press too.
 */
export function Toggle({
  label,
  value,
  onChange,
  note,
}: {
  readonly label: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly note?: string;
}) {
  const { focused, handlers } = useInteraction();
  const onKeyDown = (event: { readonly nativeEvent: { readonly key?: string; readonly repeat?: boolean }; preventDefault(): void }) => {
    const { key, repeat } = event.nativeEvent;
    if (key !== " " && key !== "Spacebar") return;
    event.preventDefault();
    if (!repeat) onChange(!value);
  };
  return (
    <Pressable
      {...handlers}
      onPress={() => onChange(!value)}
      onKeyDown={onKeyDown}
      role="switch"
      aria-checked={value}
      accessibilityLabel={label}
      accessibilityHint={note}
      style={[styles.toggle, focused && FOCUS_RING]}
    >
      <View style={styles.toggleText}>
        <Text style={styles.fieldLabel}>{label}</Text>
        {note !== undefined ? <Text style={styles.fieldNote}>{note}</Text> : null}
      </View>
      <View style={styles.switchRow}>
        <Text style={styles.switchState}>{value ? "On" : "Off"}</Text>
        <View style={[styles.track, value && styles.trackOn]}>
          <View style={[styles.knob, value && styles.knobOn]} />
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: size.control,
    minWidth: size.control,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    borderRadius: radius.sm,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
  },
  wide: { flexGrow: 1, flexBasis: 0 },
  buttonText: { ...type.labelMedium, textAlign: "center" },
  pressed: { opacity: 0.8 },
  link: { minHeight: size.control, flexDirection: "row", alignItems: "center", gap: space.xxs, paddingHorizontal: space.xxs, borderRadius: radius.sm, flexShrink: 1 },
  linkFlush: { paddingHorizontal: 0 },
  linkPill: { paddingHorizontal: space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.full, backgroundColor: colors.action },
  linkText: { ...type.labelMedium, color: colors.textSecondary, flexShrink: 1 },
  linkStrong: { color: colors.text },
  disabled: { opacity: 0.45 },
  hover: { backgroundColor: colors.actionHover },
  iconButton: {
    width: size.control,
    height: size.control,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  round: { borderRadius: radius.full, borderWidth: 1 },
  field: { gap: space.xs },
  fieldLabel: { ...type.labelMedium, color: colors.text },
  fieldNote: { ...type.caption, color: colors.textSecondary },
  problem: { ...type.caption, color: colors.text },
  input: {
    ...type.body,
    color: colors.text,
    minHeight: size.control,
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    borderRadius: radius.sm,
    borderWidth: 1,
    backgroundColor: colors.action,
  },
  multiline: { minHeight: size.multiline, textAlignVertical: "top" },
  toggle: {
    minHeight: size.control,
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    borderRadius: radius.sm,
  },
  toggleText: { flex: 1, gap: space.xxs },
  switchRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  switchState: { ...type.labelSmall, color: colors.textSecondary },
  track: {
    width: 40,
    height: 24,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.action,
    padding: 2,
  },
  trackOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  knob: { width: 18, height: 18, borderRadius: radius.full, backgroundColor: colors.textSecondary },
  knobOn: { backgroundColor: colors.onPrimary, transform: [{ translateX: 16 }] },
});
