/**
 * Plain building blocks for the screens this batch needs before the design system's components
 * arrive (plan §13.14 step 6): no styling beyond legibility, every text a real label.
 */
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";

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
  screen: { padding: 24, gap: 16, maxWidth: 640, width: "100%", alignSelf: "center" },
  heading: { gap: 6 },
  eyebrow: { fontSize: 12, letterSpacing: 1, opacity: 0.6, textTransform: "uppercase" },
  title: { fontSize: 22, fontWeight: "600" },
  lead: { fontSize: 15, opacity: 0.8 },
  fact: { gap: 4 },
  label: { fontSize: 12, opacity: 0.6 },
  value: { fontSize: 15 },
  note: { fontSize: 13, opacity: 0.7 },
  actions: { gap: 10, marginTop: 8 },
  button: { minHeight: 44, borderRadius: 12, alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  primary: { backgroundColor: "#2563eb" },
  secondary: { borderWidth: 1, borderColor: "#94a3b8" },
  disabled: { opacity: 0.5 },
  primaryText: { color: "#ffffff", fontSize: 15, fontWeight: "600" },
  secondaryText: { fontSize: 15 },
  input: { minHeight: 44, borderWidth: 1, borderColor: "#94a3b8", borderRadius: 10, paddingHorizontal: 12, fontSize: 15 },
  multiline: { minHeight: 96, paddingVertical: 10, textAlignVertical: "top" },
  toggle: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
});
