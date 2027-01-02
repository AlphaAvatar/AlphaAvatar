/**
 * A question asked over the page (Figma App / Dialog): focus stays inside it while open (the
 * browser's Tab and Shift-Tab, iOS's accessibility focus), Escape or the system's back closes it
 * as its cancel does, and focus returns to what opened it. Its actions say what each one does;
 * the cancel comes first, so focus starts on the choice that changes nothing.
 *
 * It comes in and goes out as what opens over a page does (`usePresence`: 240 ms in, 180 ms out,
 * opacity only with reduced motion; opened again while going, it turns back from where it stands).
 * Closed, it takes nothing more at once (no press, key or accessibility focus) and shows what it
 * last asked while it fades, its owner having let go of it; the fade's end only takes it down.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Animated, Modal, ScrollView, StyleSheet, Text, View, type ViewStyle } from "react-native";

import { colors, radius, space, type } from "../../theme";
import { Button, useScrollFocus, type ButtonProps } from "./inputs";
import { useLayout, useMaterial, usePresence } from "../shell/layout";

/** The dialog's surface: overlay glass, as it stands in its coming and going (`appear`). */
function DialogSurface({ title, appear, children }: { readonly title: string; readonly appear: ViewStyle; readonly children: ReactNode }) {
  const { compact } = useLayout();
  const surface = useMaterial("overlay");
  return (
    <Animated.View testID="dialog" style={[styles.dialog, surface, compact && styles.dialogCompact, appear]} accessibilityViewIsModal accessibilityRole="alert" accessibilityLabel={title}>
      {children}
    </Animated.View>
  );
}

interface Asked {
  readonly title: string;
  readonly lead?: string;
  readonly children?: ReactNode;
  readonly actions: readonly ButtonProps[];
  readonly onCancel: { readonly label: string; readonly onPress: () => void };
}

const nothing = () => undefined;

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
  const presence = usePresence();
  const { show, hide } = presence;
  useEffect(() => (visible ? show() : hide()), [visible, show, hide]);
  // What it asks while shown; going out, what it last asked (its owner may have let go of it).
  const [kept, setKept] = useState<Asked | null>(null);
  if (visible && (kept === null || kept.title !== title || kept.lead !== lead || kept.children !== children || kept.actions !== actions || kept.onCancel !== onCancel)) setKept({ title, lead, children, actions, onCancel });
  const asked: Asked | null = visible ? { title, lead, children, actions, onCancel } : kept;
  const open = presence.open && visible;
  if (asked === null) return null;
  return (
    <Modal visible={presence.mounted} transparent animationType="none" onRequestClose={open ? asked.onCancel.onPress : nothing} supportedOrientations={["portrait", "landscape"]}>
      <View style={styles.scrim} pointerEvents={open ? "auto" : "none"} accessibilityElementsHidden={!open} importantForAccessibility={open ? "auto" : "no-hide-descendants"}>
        <DialogSurface title={asked.title} appear={presence.style as unknown as ViewStyle}>
          <ScrollView testID="dialog-body" style={scroll.style} contentContainerStyle={styles.body} {...scroll.handlers}>
            <Text accessibilityRole="header" style={[type.headingMedium, styles.title]}>
              {asked.title}
            </Text>
            {asked.lead !== undefined ? <Text style={styles.lead}>{asked.lead}</Text> : null}
            {asked.children}
          </ScrollView>
          <View style={styles.actions}>
            <Button label={asked.onCancel.label} onPress={open ? asked.onCancel.onPress : nothing} wide={compact} />
            {asked.actions.map((action) => (
              <Button key={action.label} {...action} onPress={open ? action.onPress : nothing} wide={compact} />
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
