/**
 * Plain building blocks for the screens this batch needs before the design system's components
 * arrive (plan §13.14 step 6): no styling beyond legibility, every text a real label.
 */
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";

import { colors, emphasis, font, radius, size, space } from "../theme";

export function Screen({ children }: { readonly children: ReactNode }) {
  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

export function Heading({ eyebrow, title, lead }: { readonly eyebrow?: string; readonly title: string; readonly lead?: string }) {
  return (
    <View style={styles.heading}>
      {eyebrow !== undefined ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {lead !== undefined ? <Text style={styles.lead}>{lead}</Text> : null}
    </View>
  );
}

/** A labelled fact, with what it means or does not. */
export function Fact({ label, value, note }: { readonly label: string; readonly value: string; readonly note?: string }) {
  return (
    <View style={styles.fact}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value} selectable>
        {value}
      </Text>
      {note !== undefined ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

export function Button({
  title,
  onPress,
  primary = false,
  disabled = false,
}: {
  readonly title: string;
  readonly onPress: () => void;
  readonly primary?: boolean;
  readonly disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.button, primary ? styles.primary : styles.secondary, disabled ? styles.disabled : null]}
    >
      <Text style={primary ? styles.primaryText : styles.secondaryText}>{title}</Text>
    </Pressable>
  );
}

export function Actions({ children }: { readonly children: ReactNode }) {
  return <View style={styles.actions}>{children}</View>;
}

export function Field({
  label,
  value,
  onChange,
  placeholder,
  note,
  multiline = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly note?: string;
  readonly multiline?: boolean;
}) {
  return (
    <View style={styles.fact}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={multiline}
        onChangeText={onChange}
        placeholder={placeholder}
        style={[styles.input, multiline ? styles.multiline : null]}
        value={value}
      />
      {note !== undefined ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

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
  return (
    <View style={styles.fact}>
      <View style={styles.toggle}>
        <Text style={styles.value}>{label}</Text>
        <Switch accessibilityLabel={label} onValueChange={onChange} value={value} />
      </View>
      {note !== undefined ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { padding: space.xxl, gap: space.xl, maxWidth: size.content, width: "100%", alignSelf: "center" },
  heading: { gap: space.xs },
  eyebrow: { fontSize: font.caption, letterSpacing: 1, opacity: emphasis.muted, textTransform: "uppercase" },
  title: { fontSize: font.title, fontWeight: font.strong },
  lead: { fontSize: font.body, opacity: emphasis.lead },
  fact: { gap: space.xxs },
  label: { fontSize: font.caption, opacity: emphasis.muted },
  value: { fontSize: font.body },
  note: { fontSize: font.note, opacity: emphasis.quiet },
  actions: { gap: space.md, marginTop: space.sm },
  button: {
    minHeight: size.control,
    borderRadius: radius.control,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.xl,
  },
  primary: { backgroundColor: colors.accent },
  secondary: { borderWidth: 1, borderColor: colors.border },
  disabled: { opacity: emphasis.disabled },
  primaryText: { color: colors.onAccent, fontSize: font.body, fontWeight: font.strong },
  secondaryText: { fontSize: font.body },
  input: {
    minHeight: size.control,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.field,
    paddingHorizontal: space.lg,
    fontSize: font.body,
  },
  multiline: { minHeight: size.multiline, paddingVertical: space.md, textAlignVertical: "top" },
  toggle: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
});
