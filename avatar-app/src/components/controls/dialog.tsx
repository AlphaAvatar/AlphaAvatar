/**
 * A question asked over the page (Figma App / Dialog): focus stays inside it while open (the
 * browser's Tab and Shift-Tab, iOS's accessibility focus), Escape or the system's back closes it
 * as its cancel does, and focus returns to what opened it. Its actions say what each one does;
 * the cancel comes first, so focus starts on the choice that changes nothing.
 */
import type { ReactNode } from "react";
import { Animated, Modal, ScrollView, StyleSheet, Text, View } from "react-native";

import { colors, radius, space, type } from "../../theme";
import { Button, useScrollFocus, type ButtonProps } from "./inputs";
import { useEntrance, useLayout, useMaterial } from "../shell/layout";

/** The dialog's surface: overlay glass, coming in as what opens over a page does. */
function DialogSurface({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const { compact } = useLayout();
  const surface = useMaterial("overlay");
  const entrance = useEntrance();
  return (
    <Animated.View testID="dialog" style={[styles.dialog, surface, compact && styles.dialogCompact, entrance]} accessibilityViewIsModal accessibilityRole="alert" accessibilityLabel={title}>
      {children}
    </Animated.View>
  );
}

export function Dialog({
  visible,
  title,
  lead,
  children,
  actions,
  onCancel,
}: {
  readonly visible: boolean;
  readonly title: string;
  readonly lead?: string;
  readonly children?: ReactNode;
  /** Its actions, the primary one last; cancelling is `onCancel`, offered first. */
  readonly actions: readonly ButtonProps[];
  readonly onCancel: { readonly label: string; readonly onPress: () => void };
}) {
  const { compact } = useLayout();
  // Its body, scrolled where it is taller than the dialog: a Tab stop of its own then, ringed.
  const scroll = useScrollFocus();
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onCancel.onPress} supportedOrientations={["portrait", "landscape"]}>
      <View style={styles.scrim}>
        <DialogSurface title={title}>
          <ScrollView testID="dialog-body" style={scroll.style} contentContainerStyle={styles.body} {...scroll.handlers}>
            <Text accessibilityRole="header" style={[type.headingMedium, styles.title]}>
              {title}
            </Text>
            {lead !== undefined ? <Text style={styles.lead}>{lead}</Text> : null}
            {children}
          </ScrollView>
          <View style={styles.actions}>
            <Button label={onCancel.label} onPress={onCancel.onPress} wide={compact} />
            {actions.map((action) => (
              <Button key={action.label} {...action} wide={compact} />
            ))}
          </View>
        </DialogSurface>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: colors.scrim, alignItems: "center", justifyContent: "center", padding: space.md },
  dialog: {
    width: "100%",
    maxWidth: 560,
    maxHeight: "90%",
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.lg,
  },
  dialogCompact: { padding: space.md },
  body: { gap: space.sm },
  title: { color: colors.text },
  lead: { ...type.reading, color: colors.textSecondary },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space.xs, justifyContent: "flex-end" },
});
