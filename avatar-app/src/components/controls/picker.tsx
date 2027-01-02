/**
 * The shared picker (Settings and Setup's choice panel): one field's value, chosen in a panel over
 * the page. The field shows its value as the draft holds it; pressing it opens the panel beside it
 * (6 points below, 424 wide and about 414 high at most, above it where there is no room below;
 * on a phone a touch panel at most 354 wide), listing only that field's options, the one chosen
 * checked. Choosing confirms once and closes; closing, Esc, a press outside or the system's Back
 * change nothing and give focus back to the field.
 *
 * - **Levels.** A choice may open another list first (a provider, then the models it offers):
 *   nothing is written until the last one is chosen, and Back returns a level.
 * - **Whatever the list's state.** Being read (the field and its value kept), not read (only the
 *   options read again), read empty, a search matching nothing (the query kept, cleared on
 *   request): never taken for one another, and none changes the value. An option unavailable says
 *   why and cannot be chosen; the value no longer offered is kept, listed as such, until another
 *   is chosen.
 * - **Typed in, then used.** A value of one's own is typed in the panel and written only when
 *   used (Use, or Enter), never as it is typed; closing drops it.
 * - **Search** where a list is long: typing filters it, its results scroll apart from the panel's
 *   header and its ways out.
 * - **Keyboard.** Up and Down move the focus (scrolled into view), Home and End to the ends,
 *   Enter or Space choose the option focused; a letter typed goes to the search.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View, type LayoutRectangle, type ViewStyle } from "react-native";

import { useText } from "../../i18n";
import { colors, feedback, material, motion, radius, size, space, type } from "../../theme";
import { useLayout, useReducedMotion, useReducedTransparency } from "../shell/layout";
import { Icon } from "./icons";
import { Button, INSET_FOCUS_RING, useFaceTransition, useInteraction } from "./inputs";

/** An option of a list: its ID, its name and what it means (`detail`); `unavailable`: why it
 * cannot be chosen now. */
export interface PickOption {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly unavailable?: string;
}

/** A list as it stands: being read, not read (`retry` reads only it again), or read. */
export type PickList = { readonly state: "loading" } | { readonly state: "failed"; readonly retry: () => void } | { readonly state: "ready"; readonly options: readonly PickOption[] };

/** One list of a picker. `chosen`: the option checked (null: none); `kept`: the value as the
 * draft holds it where no option is it (no longer offered); `empty`: what an empty list says.
 * `onPick` is given a way to close the panel once its choice is written (else the picker opens
 * another level). `custom`: a value of one's own, typed and then used. */
export interface PickLevel {
  readonly key: string;
  readonly title: string;
  readonly list: PickList;
  readonly chosen: string | null;
  readonly kept?: string;
  readonly empty: string;
  readonly onPick: (id: string, close: () => void) => void;
  readonly custom?: {
    readonly label: string;
    readonly note?: string;
    readonly initial: string;
    readonly problem: (text: string) => string | null;
    readonly onUse: (text: string, close: () => void) => void;
  };
}

/** Lists this long show a search. */
const SEARCH_FROM = 8;
const GAP = 6;
const WIDE = 424;
const TALL = 414;
const TOUCH = 354;
const MARGIN = 16;

type Keyed = { readonly nativeEvent?: { readonly key?: string }; readonly key?: string; preventDefault?: () => void };

/** A host view, as far as focusing and measuring it go. */
type Host = { focus?: () => void; measureInWindow?: (done: (x: number, y: number, width: number, height: number) => void) => void } | null;

function keyOf(event: Keyed): string {
  return event.nativeEvent?.key ?? event.key ?? "";
}

/** An option's row: its name, its detail or why it is unavailable, checked when chosen. */
function OptionRow({ option, chosen, touch, onPress, onFocused, rowRef }: { readonly option: PickOption; readonly chosen: boolean; readonly touch: boolean; readonly onPress: () => void; readonly onFocused: () => void; readonly rowRef: (row: Host) => void }) {
  const p = useText().controls.picker;
  const { focused, hovered, handlers } = useInteraction();
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  const off = option.unavailable !== undefined;
  const detail = off ? `${p.unavailable} · ${option.unavailable}` : option.detail;
  const face = (pressed: boolean): ViewStyle | null => (off ? null : pressed ? { backgroundColor: opaque ? feedback.opaque.pressed : feedback.pressed } : hovered ? { backgroundColor: opaque ? feedback.opaque.hover : feedback.hover } : null);
  return (
    <Pressable
      ref={rowRef as never}
      {...handlers}
      onFocus={() => {
        handlers.onFocus();
        onFocused();
      }}
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen, disabled: off }}
      accessibilityLabel={detail === undefined ? option.label : `${option.label}, ${detail}`}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [styles.option, transition, touch && styles.optionTouch, face(pressed), focused && INSET_FOCUS_RING]}
    >
      <View style={styles.optionText}>
        <Text style={[styles.optionLabel, off && styles.off]}>{option.label}</Text>
        {detail !== undefined ? <Text style={styles.optionDetail}>{detail}</Text> : null}
      </View>
      {chosen ? <Icon name="check" style={styles.check} /> : <View style={styles.checkSpace} />}
    </Pressable>
  );
}

/** A value of one's own, typed, then used: never written as it is typed. */
function Custom({ custom, close }: { readonly custom: NonNullable<PickLevel["custom"]>; readonly close: () => void }) {
  const p = useText().controls.picker;
  const [text, setText] = useState(custom.initial);
  const problem = text.trim() === "" ? null : custom.problem(text);
  const use = () => (text.trim() === "" || problem !== null ? undefined : custom.onUse(text.trim(), close));
  return (
    <View style={styles.custom}>
      <Text style={styles.customLabel}>{custom.label}</Text>
      <TextInput
        accessibilityLabel={custom.label}
        accessibilityHint={custom.note}
        value={text}
        onChangeText={setText}
        onSubmitEditing={use}
        autoCapitalize="none"
        autoCorrect={false}
        style={styles.input}
      />
      {problem !== null ? <Text style={styles.note}>{problem}</Text> : custom.note !== undefined ? <Text style={styles.note}>{custom.note}</Text> : null}
      <View style={styles.customAction}>
        <Button label={p.use} onPress={use} disabled={text.trim() === "" || problem !== null} />
      </View>
    </View>
  );
}

/** The panel of `levels` (the last one shown), placed beside `at` (the field, in the window). */
function Panel({ levels, at, onBack, close }: { readonly levels: readonly PickLevel[]; readonly at: LayoutRectangle | null; readonly onBack: () => void; readonly close: () => void }) {
  const p = useText().controls.picker;
  const window = useWindowDimensions();
  const layout = useLayout();
  const reducedMotion = useReducedMotion();
  const opaque = useReducedTransparency();
  // A phone's touch panel; rows a touch target tall wherever touch is how it is pressed.
  const sheet = layout.compact;
  const touch = sheet || Platform.OS !== "web";
  const level = levels.at(-1)!;
  // The search, for the level it was typed in: another level opens with its own.
  const [typed, setQuery] = useState<{ readonly level: string; readonly text: string }>({ level: level.key, text: "" });
  const query = typed.level === level.key ? typed.text : "";
  const search = useRef<Host>(null);
  const rows = useRef<Host[]>([]);
  const [focus, setFocus] = useState(-1);
  const [shown] = useState(() => new Animated.Value(0));
  useEffect(() => {
    shown.setValue(0);
    Animated.timing(shown, { toValue: 1, duration: reducedMotion ? Math.min(motion.reducedFade, motion.enter) : motion.enter, easing: Easing.bezier(...motion.easing), useNativeDriver: false }).start();
  }, [shown, reducedMotion, level.key]);

  const options = level.list.state === "ready" ? level.list.options : [];
  const searching = options.length >= SEARCH_FROM;
  const needle = query.trim().toLowerCase();
  const matching = needle === "" ? options : options.filter((one) => `${one.label} ${one.detail ?? ""}`.toLowerCase().includes(needle));
  const kept: PickOption | null = level.kept === undefined ? null : { id: level.kept, label: p.kept(level.kept), detail: p.keptLine };
  const listed = kept === null || needle !== "" ? matching : [kept, ...matching];
  const choosable = listed.map((one, index) => (one.unavailable === undefined ? index : -1)).filter((index) => index >= 0);

  const move = (to: number) => {
    const index = choosable.length === 0 ? -1 : Math.max(choosable[0]!, Math.min(choosable.at(-1)!, to));
    setFocus(index);
    rows.current[index]?.focus?.();
  };
  const onKeyDown = (event: Keyed) => {
    const key = keyOf(event);
    const at = choosable.indexOf(focus);
    if (key === "Escape") return close();
    if (key === "ArrowDown") return (event.preventDefault?.(), move(choosable[Math.min(at + 1, choosable.length - 1)] ?? -1));
    if (key === "ArrowUp") return (event.preventDefault?.(), move(choosable[Math.max(at - 1, 0)] ?? -1));
    if (key === "Home") return (event.preventDefault?.(), move(choosable[0] ?? -1));
    if (key === "End") return (event.preventDefault?.(), move(choosable.at(-1) ?? -1));
    // A letter typed goes to the search, where there is one.
    if (searching && key.length === 1 && /\S/.test(key)) search.current?.focus?.();
  };

  // Placed beside the field where there is room (below, else above); a touch panel on a phone.
  const width = Math.min(sheet ? TOUCH : WIDE, window.width - 2 * MARGIN);
  const placement: ViewStyle = (() => {
    if (sheet || at === null) return { left: (window.width - width) / 2, bottom: MARGIN, maxHeight: window.height - 2 * MARGIN };
    const left = Math.max(MARGIN, Math.min(at.x, window.width - width - MARGIN));
    const below = window.height - (at.y + at.height + GAP) - MARGIN;
    const above = at.y - GAP - MARGIN;
    if (below >= Math.min(TALL, 240) || below >= above) return { left, top: at.y + at.height + GAP, maxHeight: Math.min(TALL, below) };
    return { left, bottom: window.height - at.y + GAP, maxHeight: Math.min(TALL, above) };
  })();
  const rise = reducedMotion ? 0 : shown.interpolate({ inputRange: [0, 1], outputRange: [motion.rise, 0] });

  const state: ReactNode = (() => {
    const list = level.list;
    if (list.state === "loading") return <Text style={styles.stateText}>{p.loading}</Text>;
    if (list.state === "failed") {
      return (
        <View style={styles.state}>
          <Text style={styles.stateText}>{p.failed}</Text>
          <Button label={p.readAgain} onPress={list.retry} />
        </View>
      );
    }
    if (options.length === 0 && kept === null) {
      return (
        <View style={styles.state}>
          <Text style={styles.stateText}>{level.empty}</Text>
          {levels.length > 1 ? <Button label={p.back} onPress={onBack} /> : null}
        </View>
      );
    }
    if (listed.length === 0) {
      return (
        <View style={styles.state}>
          <Text style={styles.stateText}>{p.noMatches(query.trim())}</Text>
          <Button label={p.clearSearch} onPress={() => setQuery({ level: level.key, text: "" })} />
        </View>
      );
    }
    return null;
  })();

  return (
    <Animated.View
      // A keyboard's keys, where the platform gives them (the Web).
      {...({ onKeyDown } as object)}
      accessibilityViewIsModal
      style={[styles.panel, material("overlay", opaque), placement, { width, opacity: shown, transform: [{ translateY: rise }] }]}
      testID="picker-panel"
    >
      <View style={styles.header}>
        {levels.length > 1 ? (
          <Pressable accessibilityRole="button" accessibilityLabel={p.back} onPress={onBack} style={styles.headerButton}>
            <Icon name="back" />
          </Pressable>
        ) : null}
        <Text accessibilityRole="header" style={styles.title} numberOfLines={2}>
          {level.title}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel={p.close} onPress={close} style={styles.headerButton}>
          <Icon name="close" />
        </Pressable>
      </View>
      {searching ? (
        <TextInput
          ref={search as never}
          accessibilityLabel={p.search}
          placeholder={p.search}
          placeholderTextColor={colors.textSecondary}
          value={query}
          onChangeText={(text) => setQuery({ level: level.key, text })}
          autoCapitalize="none"
          autoCorrect={false}
          style={[styles.input, styles.search]}
        />
      ) : null}
      <ScrollView style={styles.list} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
        {state ?? (
          <View accessibilityRole="radiogroup" accessibilityLabel={level.title}>
            {listed.map((option, index) => (
              <OptionRow
                key={option.id}
                option={option}
                chosen={option === kept || (kept === null && option.id === level.chosen)}
                touch={touch}
                rowRef={(row) => void (rows.current[index] = row)}
                onFocused={() => setFocus(index)}
                onPress={() => (option === kept ? close() : level.onPick(option.id, close))}
              />
            ))}
          </View>
        )}
        {level.custom !== undefined ? <Custom key={level.key} custom={level.custom} close={close} /> : null}
      </ScrollView>
    </Animated.View>
  );
}

/**
 * A field whose value is chosen in the panel: its name, its value as the draft holds it, and the
 * panel with `levels` (the last one shown) while open. `onBack` returns a level; `onClosed` is
 * told once it closes, however (what the picker's own levels hold is its owner's to drop then).
 */
export function PickerField({ label, value, levels, onBack, onClosed, disabled = false, testID }: { readonly label: string; readonly value: string; readonly levels: readonly PickLevel[]; readonly onBack?: () => void; readonly onClosed?: () => void; readonly disabled?: boolean; readonly testID?: string }) {
  const p = useText().controls.picker;
  const { focused, hovered, handlers } = useInteraction();
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  const field = useRef<Host>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<LayoutRectangle | null>(null);
  const close = useMemo(
    () => () => {
      setOpen(false);
      onClosed?.();
      // Focus back on the field, where the panel was opened from.
      field.current?.focus?.();
    },
    [onClosed],
  );
  const show = () => {
    setAt(null);
    setOpen(true);
    field.current?.measureInWindow?.((x, y, width, height) => setAt({ x, y, width, height }));
  };
  const face = (pressed: boolean): ViewStyle | null => (disabled ? null : pressed ? { backgroundColor: opaque ? feedback.opaque.pressed : feedback.pressed } : hovered ? { backgroundColor: opaque ? feedback.opaque.hover : feedback.hover } : null);
  return (
    <>
      <Pressable
        ref={field as never}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${value}`}
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={show}
        testID={testID}
        style={({ pressed }) => [styles.field, transition, face(pressed), focused && INSET_FOCUS_RING, disabled && styles.disabled]}
      >
        <View style={styles.optionText}>
          <Text style={styles.fieldLabel}>{label}</Text>
          <Text style={styles.fieldValue}>{value}</Text>
        </View>
        <Icon name="open-directory" />
      </Pressable>
      <Modal visible={open && levels.length > 0} transparent animationType="none" onRequestClose={() => (levels.length > 1 && onBack !== undefined ? onBack() : close())}>
        {/* Closes it by pointer and for a screen reader; from the keyboard Esc does, so it is no Tab stop. */}
        <Pressable focusable={false} accessibilityRole="button" accessibilityLabel={p.dismiss} style={StyleSheet.absoluteFill} onPress={close} testID="picker-outside" />
        {open && levels.length > 0 ? <Panel levels={levels} at={at} onBack={onBack ?? close} close={close} /> : null}
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  field: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.choice,
  },
  fieldLabel: { ...type.body, color: colors.textSecondary },
  fieldValue: { ...type.reading, color: colors.content },
  disabled: { opacity: size.disabledOpacity },
  panel: { position: "absolute", borderWidth: 1, borderRadius: radius.lg, overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", gap: space.xs, paddingLeft: space.md, paddingRight: space.xxs, minHeight: size.control },
  headerButton: { width: size.control, height: size.control, alignItems: "center", justifyContent: "center" },
  title: { ...type.groupTitle, color: colors.text, flex: 1 },
  search: { marginHorizontal: space.md, marginBottom: space.xs },
  list: { flexGrow: 0, flexShrink: 1 },
  listContent: { paddingBottom: space.xs },
  option: { minHeight: size.control, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.xs },
  optionTouch: { minHeight: 48 },
  optionText: { flex: 1, minWidth: 0, gap: 2 },
  optionLabel: { ...type.reading, color: colors.content },
  optionDetail: { ...type.body, color: colors.textSecondary },
  off: { color: colors.textSecondary },
  check: { tintColor: colors.accent },
  checkSpace: { width: size.icon },
  state: { gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, alignItems: "flex-start" },
  stateText: { ...type.body, color: colors.textSecondary, paddingHorizontal: space.md, paddingVertical: space.sm },
  custom: { gap: space.xs, paddingHorizontal: space.md, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  customLabel: { ...type.reading, color: colors.content },
  customAction: { flexDirection: "row" },
  input: { ...type.reading, color: colors.text, minHeight: size.control, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: space.sm },
  note: { ...type.body, color: colors.textSecondary },
});
