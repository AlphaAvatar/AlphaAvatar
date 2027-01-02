/**
 * What is pressed or typed into (Figma App / Button, App / Field, App / Toggle): at least 44
 * points to touch, a 2-point blue ring around the one with keyboard focus, a label read by
 * assistive technology, and a disabled state that says so.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from "react-native";

import { useText } from "../../i18n";
import { colors, feedback, liquidLayer, motion, opaqueFaces, radius, size, space, type } from "../../theme";
import { useReducedMotion, useReducedTransparency } from "../shell/layout";
import { Icon, type IconName } from "./icons";

/** The ring around what has focus: drawn outside it, never by color alone (it is a shape). */
export const FOCUS_RING: ViewStyle = {
  outlineColor: colors.focus,
  outlineStyle: "solid",
  outlineWidth: size.focusRing,
  outlineOffset: size.focusOffset,
};

/** The same ring drawn inside, for a control that fills a menu or a grouped panel edge to edge (a
 * menu's items, a switch's row), where a ring outside would be cut off. A single choice row draws
 * its own (theme `choiceFocus`). */
export const INSET_FOCUS_RING: ViewStyle = { ...FOCUS_RING, outlineOffset: -size.focusRing };

/** The outline of a navigation link with focus (Settings' crumbs, the page above, Back to app,
 * as text or as the compact header's round buttons; Figma App / Settings / Navigation text
 * action): 2 points of brand blue drawn inside it, apart from a button's ring around it. */
export const LINK_FOCUS: ViewStyle = {
  outlineColor: colors.linkFocus,
  outlineStyle: "solid",
  outlineWidth: size.focusRing,
  outlineOffset: -size.focusRing,
};

/** Focus and hover, as a control draws them: kept by its own events, on every platform. Every
 * control drawn here or in the shell and rows uses it, so that each shows its focus. */
export function useInteraction() {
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

/** A scrolling area's own focus: where nothing in it can take focus, the browser gives the area
 * itself a Tab stop (Chrome's keyboard-focusable scrollers), so that its arrows scroll it. While
 * the area, not something in it, has that focus, it draws the same ring inside its edge. The stop
 * and its scrolling stay; only focus arriving from inside it (`target` not the area) is left to
 * what has it. */
export function useScrollFocus() {
  const [focused, setFocused] = useState(false);
  const own = (event: { readonly target?: unknown; readonly currentTarget?: unknown }) => event.target === event.currentTarget;
  return {
    style: focused ? INSET_FOCUS_RING : null,
    handlers: {
      onFocus: (event: { readonly target?: unknown; readonly currentTarget?: unknown }) => {
        if (own(event)) setFocused(true);
      },
      onBlur: (event: { readonly target?: unknown; readonly currentTarget?: unknown }) => {
        if (own(event)) setFocused(false);
      },
    },
  };
}

export interface ButtonProps {
  readonly label: string;
  /** What a press does. A promise it answers is the work the page waits on (a request sent, a
   * reading asked): the button is under way, as with `busy`, from the press until that promise
   * settles, said in `working`'s words. A page's action is passed on with its promise, never
   * dropped (`() => void request()`), so that every press of a button waits the same way. */
  readonly onPress: () => unknown;
  readonly primary?: boolean;
  readonly disabled?: boolean;
  /** Under way: the task in words ("Saving…", "Checking…") in the label's place, a moving bar
   * under it, and no second press until it ends. Cancelling it is an action of its own. */
  readonly busy?: string | null;
  /** The task in words while the work its own press answered runs (the controls' general words
   * where none are given). */
  readonly working?: string;
  readonly icon?: IconName;
  /** Fills its row (a phone's footer). */
  readonly wide?: boolean;
  readonly hint?: string;
  /** The section it opens is the one shown: outlined in the accent color, and said so. */
  readonly current?: boolean;
  /** It removes or revokes something, never in the primary color: `quiet` offers it on a page
   * (Figma DangerQuiet, red text on the secondary surface), `confirm` is the final confirmation
   * that does it (Danger). */
  readonly danger?: "quiet" | "confirm";
  /** It shows or hides a section: whether that section is shown, said so. */
  readonly expanded?: boolean;
  readonly testID?: string;
}

const SEGMENT = 25;

/** A task under way, without a measure of how far (Figma Progress / Indeterminate): a segment
 * crossing its track; still where motion is reduced, the words beside it saying the same. */
function Indeterminate() {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [at] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (reduced || width === 0) return;
    const loop = Animated.loop(Animated.timing(at, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.ease), useNativeDriver: false }));
    loop.start();
    return () => loop.stop();
  }, [at, reduced, width]);
  const x = at.interpolate({ inputRange: [0, 1], outputRange: [-SEGMENT, Math.max(width, SEGMENT)] });
  return (
    <View pointerEvents="none" onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.progressTrack}>
      <Animated.View style={[styles.progressSegment, reduced ? styles.progressStill : { transform: [{ translateX: x }] }]} />
    </View>
  );
}

/** The work a press answered (a promise): under way until it settles, one at a time; a press
 * while it runs does nothing. Its failure is left to whoever sent it, as before the press waited. */
function usePressWork() {
  const [under, setUnder] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = (press: () => unknown) => {
    if (under) return;
    const work = press();
    if (!(work instanceof Promise)) return;
    setUnder(true);
    const end = () => {
      if (mounted.current) setUnder(false);
    };
    void work.then(end, (error: unknown) => {
      end();
      throw error;
    });
  };
  return { under, run };
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A press's feedback (Motion master 1625:87): the control's face to 0.97 in 80 ms, back in 160 ms
 * once released or the press cancelled; its text kept as it was (scaled back) and its target the
 * same. None while it cannot be pressed, or with reduced motion. Only what is drawn moves: the
 * press itself acts as it always does, never waiting for it. */
function usePressScale(still: boolean) {
  const reduced = useReducedMotion();
  const [scale] = useState(() => new Animated.Value(1));
  const [counter] = useState(() => Animated.divide(1, scale));
  const to = (value: number, duration: number) => Animated.timing(scale, { toValue: value, duration, easing: Easing.bezier(...motion.easing), useNativeDriver: Platform.OS !== "web" }).start();
  const moving = !still && !reduced;
  return {
    face: { transform: [{ scale }] },
    text: { transform: [{ scale: counter }] },
    onPressIn: () => (moving ? to(motion.pressScale, motion.press) : undefined),
    onPressOut: () => to(1, moving ? motion.release : 0),
  };
}

/** A face's color changing (hovered, left, pressed, released), as the Web draws it: in 120 ms on
 * the shared easing; at once where motion is reduced. Nothing waits for it. */
export function useFaceTransition(): ViewStyle {
  const reduced = useReducedMotion();
  if (reduced || Platform.OS !== "web") return {};
  // Transition styles are the Web's, which React Native's types do not name.
  return { transitionProperty: "background-color, border-color", transitionDuration: `${motion.hover}ms`, transitionTimingFunction: `cubic-bezier(${motion.easing.join(", ")})` } as ViewStyle;
}

/** A navigation target's face (the path, a parent link, Back to app, a column's destination): at
 * rest nothing, hovered or pressed the shared feedback (`feedback`), opaque where transparency is
 * reduced; the destination shown keeps a steady face (`current`). Its color changes as
 * `useFaceTransition` draws it. */
export function useNavigationFace() {
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  return ({ hovered, pressed, current = false }: { readonly hovered: boolean; readonly pressed: boolean; readonly current?: boolean }): ViewStyle => {
    if (pressed) return { ...transition, backgroundColor: opaque ? feedback.opaque.pressed : feedback.pressed, borderColor: feedback.pressedEdge };
    if (current) return { ...transition, backgroundColor: opaque ? feedback.opaque.current : feedback.current, borderColor: "transparent" };
    if (hovered) return { ...transition, backgroundColor: opaque ? feedback.opaque.hover : feedback.hover, borderColor: feedback.hoverEdge };
    return { ...transition, backgroundColor: "transparent", borderColor: "transparent" };
  };
}

/**
 * An action (Figma App / Button): Primary, Secondary, DangerQuiet or Danger (`danger`), each
 * at rest, hovered (a light edge), pressed (a shade and a dark edge) and focused (the ring),
 * disabled (dimmed) or under way (`busy`, or while the work its press answered runs: Loading, which
 * never dispatches). Its edges are drawn over its fill, so that none moves its label; a long label
 * wraps and the button grows, at any text size.
 */
export function Button({ label, onPress, primary = false, disabled = false, busy, working: words, icon, wide = false, hint, current = false, danger, expanded, testID }: ButtonProps) {
  const t = useText();
  const { focused, hovered, handlers } = useInteraction();
  const running = usePressWork();
  const told = busy !== undefined && busy !== null ? busy : running.under ? (words ?? t.controls.working) : null;
  const working = told !== null;
  const inactive = disabled || working;
  const confirm = danger === "confirm";
  // Where transparency is reduced, every face opaque (`opaqueFaces`): pressed a face of its own,
  // never a shade laid over it.
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  const [down, setDown] = useState(false);
  const fill = working
    ? opaque
      ? opaqueFaces.working
      : colors.actionHover
    : primary
      ? colors.primary
      : confirm
        ? colors.destructive
        : opaque
          ? down && !inactive
            ? opaqueFaces.pressed
            : hovered && !inactive
              ? opaqueFaces.hover
              : opaqueFaces.rest
          : hovered && !inactive
            ? colors.actionHover
            : colors.action;
  const ink = primary ? colors.onPrimary : confirm ? colors.onDestructive : danger === "quiet" && !working ? colors.dangerQuiet : colors.text;
  // A secondary action with reduced transparency keeps a one-point opaque edge in every state
  // (stronger pressed), its ring apart; otherwise the edge belongs to hover and press alone.
  const secondary = !primary && !confirm;
  const edge = (pressed: boolean): ViewStyle | null =>
    current
      ? styles.edgeCurrent
      : opaque && secondary
        ? pressed && !inactive
          ? styles.edgePressedOpaque
          : styles.edgeOpaque
        : pressed && !inactive
          ? styles.edgePressed
          : hovered && !inactive
            ? styles.edgeHovered
            : confirm
              ? styles.edgeDestructive
              : null;
  // The liquid control layer, behind the label (never over it): a secondary action's only.
  const layer = secondary && !working ? liquidLayer("control", opaque) : null;
  const shown = told ?? label;
  const press = usePressScale(inactive);
  return (
    <AnimatedPressable
      {...handlers}
      testID={testID}
      onPress={() => running.run(onPress)}
      onPressIn={() => {
        setDown(true);
        press.onPressIn();
      }}
      onPressOut={() => {
        setDown(false);
        press.onPressOut();
      }}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={shown}
      accessibilityHint={hint}
      accessibilityState={{ disabled: inactive, busy: working, selected: current }}
      aria-expanded={expanded}
      style={[styles.button, transition, { backgroundColor: fill }, wide && styles.wide, disabled && !working && styles.disabled, focused && FOCUS_RING, press.face]}
    >
      {({ pressed }: { readonly pressed: boolean }) => (
        <>
          {layer !== null ? <View pointerEvents="none" style={layer} /> : null}
          <Animated.View style={[styles.buttonContent, press.text]}>
            {icon !== undefined ? <Icon name={icon} /> : null}
            <Text style={[styles.buttonText, { color: ink }]}>{shown}</Text>
          </Animated.View>
          <View pointerEvents="none" style={[styles.edge, edge(pressed || down)]} />
          {working ? <Indeterminate /> : null}
        </>
      )}
    </AnimatedPressable>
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
  const face = useNavigationFace();
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  // Round (a control of its own): the secondary fill, opaque faces with reduced transparency; a
  // plain one the navigation feedback. A press changes the face, never its opacity.
  const roundFace = (pressed: boolean): ViewStyle =>
    opaque
      ? { ...transition, backgroundColor: pressed ? opaqueFaces.pressed : hovered ? opaqueFaces.hover : opaqueFaces.rest, borderColor: current ? colors.accent : pressed ? opaqueFaces.pressedEdge : opaqueFaces.edge }
      : { ...transition, backgroundColor: pressed || hovered ? colors.actionHover : colors.action, borderColor: current ? colors.accent : pressed ? feedback.pressedEdge : colors.border };
  return (
    <Pressable
      {...handlers}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: current }}
      style={({ pressed }) => [styles.iconButton, round ? styles.round : styles.iconPlain, round ? roundFace(pressed) : face({ hovered, pressed }), focused && FOCUS_RING]}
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
  maxWidth,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly icon?: IconName;
  readonly hint?: string;
  readonly strong?: boolean;
  readonly flush?: boolean;
  /** Outlined and rounded (a phone's header): its label at most two lines, said whole. */
  readonly pill?: boolean;
  /** Its label's widest (a path's crumb, Figma Hierarchy): one line, an ellipsis beyond it, said
   * whole. */
  readonly maxWidth?: number;
}) {
  const { focused, hovered, handlers } = useInteraction();
  const face = useNavigationFace();
  const opaque = useReducedTransparency();
  // Outlined (a pill): the secondary fill, opaque faces with reduced transparency; pressed a face of
  // its own, never its opacity.
  const pillFace = (pressed: boolean): ViewStyle =>
    opaque
      ? { backgroundColor: pressed ? opaqueFaces.pressed : hovered ? opaqueFaces.hover : opaqueFaces.rest, borderColor: pressed ? opaqueFaces.pressedEdge : opaqueFaces.edge }
      : { backgroundColor: pressed ? colors.actionHover : colors.action, borderColor: pressed ? feedback.pressedEdge : colors.border };
  return (
    <Pressable
      {...handlers}
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [styles.link, !pill && face({ hovered, pressed }), flush && styles.linkFlush, icon !== undefined && !pill && !strong && styles.linkParent, pill && styles.linkPill, pill && pillFace(pressed), focused && LINK_FOCUS]}
    >
      {icon !== undefined ? <Icon name={icon} /> : null}
      <Text style={[styles.linkText, strong && styles.linkStrong, maxWidth !== undefined && { maxWidth }]} numberOfLines={maxWidth !== undefined ? 1 : pill ? 2 : undefined}>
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
  // The row feedback (a whole-row entry's): hovered and pressed faces, opaque with reduced
  // transparency, never a press that dims the row.
  const face = useNavigationFace();
  return (
    <Pressable
      {...handlers}
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [style, (hovered || pressed) && face({ hovered, pressed }), focused && FOCUS_RING]}
    >
      {children}
    </Pressable>
  );
}

/** An input's shell as transparency allows: the secondary fill and its edge; opaque (the input's
 * own shell color and edge) with reduced transparency. */
function useInputShell(): ViewStyle {
  const opaque = useReducedTransparency();
  return opaque ? { backgroundColor: opaqueFaces.input, borderColor: opaqueFaces.inputEdge } : { backgroundColor: colors.action };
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
  onDone,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** What was typed is confirmed: Return, or the field left. */
  readonly onDone?: () => void;
  readonly placeholder?: string;
  readonly note?: string;
  readonly multiline?: boolean;
  readonly secure?: boolean;
  /** What is wrong with the value: said in words beside it, not only by the outline. */
  readonly problem?: string | null;
}) {
  const [focused, setFocused] = useState(false);
  const shell = useInputShell();
  const opaque = useReducedTransparency();
  // The liquid input layer under the shell's translucent fill, never over the typed text.
  const layer = liquidLayer("input", opaque);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.inputShell}>
        {layer !== null ? <View pointerEvents="none" style={[layer, styles.inputLayer]} /> : null}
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
        onBlur={() => {
          setFocused(false);
          onDone?.();
        }}
        onSubmitEditing={onDone}
        style={[
          styles.input,
          shell,
          multiline && styles.multiline,
          focused ? { borderColor: colors.accent } : problem ? { borderColor: colors.textSecondary } : opaque ? null : { borderColor: colors.border },
          focused && FOCUS_RING,
        ]}
        />
      </View>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {note !== undefined ? <Text style={styles.fieldNote}>{note}</Text> : null}
    </View>
  );
}

/**
 * A switch (Figma App / Settings / Toggle control 4474:13952): its name and note, then a 48 by 28
 * track with its knob at its state's side and the state in a word; the whole row is its target,
 * at least 44 high, the name wrapping above the switch where both do not fit. Its role and state
 * are the ARIA ones (`role`, `aria-checked`), which React Native Web writes to the page and iOS
 * reads as a switch's; Space turns it as a switch's does (React Native Web presses only buttons
 * with Space), without scrolling the page, and Enter or a press too. `inset`: inside a grouped
 * panel's row, with the row's padding.
 */
export function Toggle({
  label,
  value,
  onChange,
  note,
  inset = false,
  disabled = false,
}: {
  readonly label: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
  readonly note?: string;
  readonly inset?: boolean;
  /** Shown as it stands and not changed: why is said beside it. */
  readonly disabled?: boolean;
}) {
  const t = useText();
  const { focused, handlers } = useInteraction();
  const opaque = useReducedTransparency();
  const onKeyDown = (event: { readonly nativeEvent: { readonly key?: string; readonly repeat?: boolean }; preventDefault(): void }) => {
    const { key, repeat } = event.nativeEvent;
    if (key !== " " && key !== "Spacebar") return;
    event.preventDefault();
    if (!repeat && !disabled) onChange(!value);
  };
  return (
    <Pressable
      {...handlers}
      onPress={() => (disabled ? undefined : onChange(!value))}
      onKeyDown={onKeyDown}
      disabled={disabled || undefined}
      role="switch"
      aria-checked={value}
      aria-disabled={disabled || undefined}
      accessibilityLabel={label}
      accessibilityHint={note}
      style={[styles.toggle, inset && styles.toggleInset, disabled && styles.toggleDisabled, focused && (inset ? INSET_FOCUS_RING : FOCUS_RING)]}
    >
      <View style={styles.toggleText}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {note !== undefined ? <Text style={styles.fieldNote}>{note}</Text> : null}
      </View>
      <View style={styles.switchRow}>
        <View style={[styles.track, opaque && styles.trackOpaque, value && styles.trackOn]}>
          <View style={[styles.knob, value && styles.knobOn]} />
        </View>
        <Text style={styles.switchState}>{value ? t.controls.on : t.controls.off}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: size.control,
    minWidth: size.control,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.xs,
  },
  wide: { flexGrow: 1, flexBasis: 0 },
  buttonContent: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.xs, flexShrink: 1 },
  buttonText: { ...type.labelMedium, textAlign: "center", flexShrink: 1 },
  edge: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderRadius: radius.sm },
  edgeHovered: { borderWidth: 1, borderColor: colors.hoverEdge },
  edgePressed: { borderWidth: 2, borderColor: colors.pressedEdge, backgroundColor: colors.pressedShade },
  // Reduced transparency: the opaque edge at rest, hovered and under way; pressed, the stronger one,
  // the face itself changed (nothing laid over it).
  edgeOpaque: { borderWidth: 1, borderColor: opaqueFaces.edge },
  edgePressedOpaque: { borderWidth: 1, borderColor: opaqueFaces.pressedEdge },
  edgeCurrent: { borderWidth: 1, borderColor: colors.accent },
  edgeDestructive: { borderWidth: 1, borderColor: colors.destructiveEdge },
  progressTrack: { position: "absolute", left: space.md, right: space.md, bottom: space.xxs, height: 3, borderRadius: radius.full, backgroundColor: colors.progressTrack, overflow: "hidden" },
  progressSegment: { width: SEGMENT, height: 3, borderRadius: radius.full, backgroundColor: colors.progress },
  progressStill: { marginLeft: "auto", marginRight: "auto" },
  pressed: { opacity: 0.8 },
  // At least 44 by 44: a short crumb ("Hosts") is as wide as it is tall, its label centered.
  // At least 44 by 44, 8 at each side, rounded 8, its edge drawn (clear at rest) so that no state
  // moves its label (Navigation row, Hierarchy crumb).
  link: { minHeight: size.control, minWidth: size.control, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.xs, paddingHorizontal: space.xs, borderRadius: radius.sm, borderWidth: 1, borderColor: "transparent", flexShrink: 1 },
  // A parent page above the content (← Add Host): 12 at each side, at least 128 wide where room.
  linkParent: { paddingHorizontal: space.sm, minWidth: 128, justifyContent: "flex-start" },
  linkFlush: { paddingHorizontal: space.xs },
  linkPill: { paddingHorizontal: space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.full, backgroundColor: colors.action },
  // The path, a parent link and Back to app read as text, Regular 14/20.
  linkText: { ...type.body, color: colors.textSecondary, flexShrink: 1 },
  linkStrong: { color: colors.content },
  disabled: { opacity: size.disabledOpacity },
  hover: { backgroundColor: colors.actionHover },
  // A navigation text link hovered (App / Settings / Navigation text action, Hover): the secondary fill.
  linkHover: { backgroundColor: colors.action },
  iconButton: {
    width: size.control,
    height: size.control,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  // Its edge drawn (clear at rest) so that no state moves its icon.
  iconPlain: { borderWidth: 1 },
  round: { borderRadius: radius.full, borderWidth: 1 },
  field: { gap: space.xs },
  fieldLabel: { ...type.reading, color: colors.content },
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
  },
  inputShell: { position: "relative" },
  inputLayer: { borderRadius: radius.sm },
  multiline: { minHeight: size.multiline, textAlignVertical: "top" },
  toggle: {
    minHeight: size.control,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    columnGap: space.sm,
    rowGap: space.xs,
    borderRadius: radius.sm,
  },
  toggleInset: { padding: space.md, borderRadius: 0 },
  toggleDisabled: { opacity: size.disabledOpacity },
  // A basis, so that a long name goes above the switch rather than squeezing it.
  toggleText: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0, gap: space.xxs },
  toggleLabel: { ...type.reading, color: colors.content },
  switchRow: { minHeight: size.control, minWidth: 96, flexDirection: "row", alignItems: "center", gap: space.xs },
  switchState: { ...type.body, color: colors.textSecondary },
  // Off: 4.5% white with a 10% white edge, the knob at the start; on: brand blue, the knob at the end.
  track: { width: 48, height: 28, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, justifyContent: "center", paddingHorizontal: 3 },
  // Reduced transparency: the off track opaque, its edge the opaque edge.
  trackOpaque: { backgroundColor: opaqueFaces.rest, borderColor: opaqueFaces.edge },
  trackOn: { backgroundColor: colors.primary },
  knob: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.onPrimary },
  knobOn: { transform: [{ translateX: 18 }] },
});
