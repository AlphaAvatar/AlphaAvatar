/**
 * The shared picker (Settings and Setup's choice panels): one field's value, chosen or typed in a
 * panel over the page. The field is a row showing its value as the draft holds it; pressing it
 * opens the panel beside it (6 points below, 424 wide and about 414 high at most, above it where
 * there is no room below; on a phone a touch panel at most 354 wide, over the keyboard while one
 * is shown), listing only that field's options, the one chosen checked, and Cancel at its foot.
 * Choosing confirms once and closes; Cancel, Esc, a press outside or the system's Back change
 * nothing and give focus back to the field.
 *
 * - **Levels.** A choice may open another list first (a provider, then the models it offers):
 *   nothing is written until the last one is chosen; the system's Back returns a level.
 * - **Whatever the list's state.** Being read (the field and its value kept), not read (only the
 *   options read again), read empty, a search matching nothing (the query kept, cleared on
 *   request), the value as held no longer offered (kept, to choose again), or a field above it
 *   not chosen yet: each said as such with its one way on, none changing the value. An option
 *   unavailable says why and cannot be chosen.
 * - **Typed, then used.** A value of one's own (a model's name, a server of one's own) is typed in
 *   an edit panel of its own, with Use this value and Cancel: typing, leaving a field or closing
 *   the panel never writes it; Use does (or Return in its last field), once what is required is
 *   there.
 * - **Keyboard.** Up and Down move the focus (scrolled into view), Home and End to the ends,
 *   Enter or Space choose the option focused; a letter typed goes to the search.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View, type LayoutRectangle, type ViewStyle } from "react-native";

import { useText } from "../../i18n";
import { colors, feedback, fonts, material, opaqueFaces, radius, size, space, type } from "../../theme";
import { useLayout, usePresence, useReducedTransparency } from "../shell/layout";
import { Icon } from "./icons";
import { KeyCommands } from "../../../modules/alphaavatar-keys";
import { Button, FOCUS_RING, INSET_FOCUS_RING, useFaceTransition, useInteraction } from "./inputs";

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

/** A value typed in an edit panel of its own: its fields (each checked as typed, `required` ones
 * needed before it is used) and what using them writes (`onUse`, given a way to close). */
export interface PickEditor {
  readonly key: string;
  /** Its row in the list that opens it (none: a field that is only typed). */
  readonly row?: string;
  readonly title: string;
  readonly fields: readonly {
    readonly key: string;
    readonly label: string;
    readonly initial: string;
    readonly note?: string;
    readonly required?: boolean;
    readonly secure?: boolean;
    readonly problem: (text: string) => string | null;
  }[];
  readonly onUse: (values: Readonly<Record<string, string>>, close: () => void) => void;
}

/** One list of a picker. `prompt`: what it asks (the field's short purpose); `details`: what
 * names it for one who needs that (its setting's path, what installs each option), shown only as
 * asked, in the identifiers' type; `chosen`: the option checked (null: none);
 * `kept`: the value as the draft holds it where no option is it (no longer offered); `empty`: what
 * an empty list says, `emptyAction` its way on; `upstream`: a field this one depends on not chosen
 * yet, said with its way there, in place of the list. `onPick` is given a way to close the panel
 * once its choice is written (else the picker opens another level). */
export interface PickLevel {
  readonly key: string;
  readonly title: string;
  readonly prompt?: string;
  readonly details?: readonly string[];
  readonly list: PickList;
  readonly chosen: string | null;
  readonly kept?: string;
  readonly empty: string;
  readonly emptyAction?: { readonly label: string; readonly onPress: () => void };
  readonly upstream?: { readonly message: string; readonly label: string; readonly onPress: () => void };
  readonly onPick: (id: string, close: () => void) => void;
  readonly editors?: readonly PickEditor[];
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

/** The keyboard's height while one is shown over the window (a phone's), else 0. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (Platform.OS === "web") return;
    const shown = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", (event) => setHeight(event.endCoordinates.height));
    const hidden = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}

/** A row of the panel (an option, a way on): its name and detail, checked when chosen; the
 * shared face when hovered or pressed, the focus ring inside. */
function Row({ label, detail, chosen = false, off = false, expanded, ringed = false, touch, role = "radio", onPress, onFocused, onPlaced, rowRef }: { readonly label: string; readonly detail?: string; readonly chosen?: boolean; readonly off?: boolean; readonly expanded?: boolean; readonly ringed?: boolean; readonly touch: boolean; readonly role?: "radio" | "button"; readonly onPress: () => void; readonly onFocused?: () => void; readonly onPlaced?: (at: { readonly y: number; readonly height: number }) => void; readonly rowRef?: (row: Host) => void }) {
  const { focused, hovered, handlers } = useInteraction();
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  const face = (pressed: boolean): ViewStyle | null => (off ? null : pressed ? { backgroundColor: opaque ? feedback.opaque.pressed : feedback.pressed } : hovered ? { backgroundColor: opaque ? feedback.opaque.hover : feedback.hover } : null);
  return (
    <Pressable
      ref={rowRef as never}
      {...handlers}
      onFocus={() => {
        handlers.onFocus();
        onFocused?.();
      }}
      accessibilityRole={role}
      accessibilityState={role === "radio" ? { checked: chosen, disabled: off } : { disabled: off, ...(expanded === undefined ? {} : { expanded }) }}
      accessibilityLabel={detail === undefined ? label : `${label}, ${detail}`}
      disabled={off}
      onPress={onPress}
      onLayout={onPlaced === undefined ? undefined : (event) => onPlaced(event.nativeEvent.layout)}
      // Ringed where a key moved to it that no focus of the platform's follows (iOS's keyboard).
      style={({ pressed }) => [styles.row, transition, touch && styles.rowTouch, face(pressed), (focused || ringed) && INSET_FOCUS_RING]}
    >
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, off && styles.off]}>{label}</Text>
        {detail !== undefined ? <Text style={styles.rowDetail}>{detail}</Text> : null}
      </View>
      {chosen ? <Icon name="check" style={styles.check} /> : null}
    </Pressable>
  );
}

/** The panel's Cancel, at its foot: a text action, always reachable. */
function CancelAction({ onPress, touch }: { readonly onPress: () => void; readonly touch: boolean }) {
  const p = useText().controls.picker;
  const { focused, hovered, handlers } = useInteraction();
  const opaque = useReducedTransparency();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="button"
      accessibilityLabel={p.cancel}
      onPress={onPress}
      style={({ pressed }) => [styles.cancel, touch && styles.rowTouch, pressed ? { backgroundColor: opaque ? feedback.opaque.pressed : feedback.pressed } : hovered ? { backgroundColor: opaque ? feedback.opaque.hover : feedback.hover } : null, focused && INSET_FOCUS_RING]}
    >
      <Text style={styles.cancelText}>{p.cancel}</Text>
    </Pressable>
  );
}

/** A text field of an edit panel, its focus ring drawn on it. */
function FieldInput({ label, note, value, secure, wrong, last, inputRef, onChange, onSubmit }: { readonly label: string; readonly note?: string; readonly value: string; readonly secure: boolean; readonly wrong: boolean; readonly last: boolean; readonly inputRef: (input: Host) => void; readonly onChange: (text: string) => void; readonly onSubmit: () => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      ref={inputRef as never}
      accessibilityLabel={label}
      accessibilityHint={note}
      value={value}
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
      returnKeyType={last ? "done" : "next"}
      submitBehavior={last ? "blurAndSubmit" : "submit"}
      secureTextEntry={secure}
      autoCapitalize="none"
      autoCorrect={false}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={[styles.input, wrong && styles.inputWrong, focused && FOCUS_RING]}
    />
  );
}

/** An edit panel: its fields, then Use this value and Cancel. Nothing is written but by Use (or
 * Return in its last field), once every required field holds a value its check allows. */
function EditPanel({ editor, close, touch }: { readonly editor: PickEditor; readonly close: () => void; readonly touch: boolean }) {
  const p = useText().controls.picker;
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() => Object.fromEntries(editor.fields.map((field) => [field.key, field.initial])));
  const [tried, setTried] = useState(false);
  const inputs = useRef<Host[]>([]);
  const problems = editor.fields.map((field) => {
    const text = (values[field.key] ?? "").trim();
    if (text === "") return field.required === true ? p.required : null;
    return field.problem(text);
  });
  const ready = problems.every((problem) => problem === null);
  const use = () => {
    setTried(true);
    if (!ready) return;
    editor.onUse(Object.fromEntries(editor.fields.map((field) => [field.key, (values[field.key] ?? "").trim()])), close);
  };
  return (
    <>
      <ScrollView style={styles.body} contentContainerStyle={styles.editBody} keyboardShouldPersistTaps="handled">
        {editor.fields.map((field, index) => {
          const problem = problems[index] ?? null;
          const said = problem !== null && (tried || (values[field.key] ?? "").trim() !== "") ? problem : null;
          return (
            <View key={field.key} style={styles.field}>
              <Text style={styles.fieldLabel}>{field.label}</Text>
              <FieldInput
                label={field.label}
                note={field.note}
                value={values[field.key] ?? ""}
                secure={field.secure === true}
                wrong={said !== null}
                inputRef={(input) => void (inputs.current[index] = input)}
                last={index === editor.fields.length - 1}
                onChange={(text) => setValues((before) => ({ ...before, [field.key]: text }))}
                onSubmit={() => (index === editor.fields.length - 1 ? use() : inputs.current[index + 1]?.focus?.())}
              />
              {said !== null ? <Text style={styles.problem}>{said}</Text> : field.note !== undefined ? <Text style={styles.note}>{field.note}</Text> : null}
            </View>
          );
        })}
      </ScrollView>
      <View style={[styles.editActions, touch && styles.editActionsColumn]}>
        <View style={styles.editAction}>
          <Button label={p.use} primary wide onPress={use} />
        </View>
        <View style={styles.editAction}>
          <Button label={p.cancel} wide onPress={close} />
        </View>
      </View>
    </>
  );
}

type Shown = { readonly kind: "list" } | { readonly kind: "reselect" } | { readonly kind: "editor"; readonly key: string };

/** The panel of `levels` (the last one shown), placed beside `at` (the field, in the window), or
 * of `direct`, a field only typed. */
function Panel({ levels, direct, at, close, appear, keys }: { readonly levels: readonly PickLevel[]; readonly direct: PickEditor | null; readonly at: LayoutRectangle | null; readonly close: () => void; readonly appear: ViewStyle; readonly keys: boolean }) {
  const p = useText().controls.picker;
  const window = useWindowDimensions();
  const layout = useLayout();
  const opaque = useReducedTransparency();
  const keyboard = useKeyboardHeight();
  // A phone's touch panel, and over the keyboard wherever one is shown; rows a touch target tall
  // wherever touch is how they are pressed.
  const sheet = layout.compact || keyboard > 0;
  const touch = layout.compact || Platform.OS !== "web";
  const level = levels.at(-1) ?? null;
  const levelKey = level?.key ?? direct?.key ?? "";
  // What the panel shows of its level: its list, or one of its edit panels; the value no longer
  // offered said first, until chosen again.
  // The value as held no longer offered is said first on the field's own list; a list reached on
  // purpose (a provider chosen again from a model's field) is shown as it is.
  const first: Shown = direct !== null ? { kind: "editor", key: direct.key } : level?.kept !== undefined && levels.length === 1 ? { kind: "reselect" } : { kind: "list" };
  const [shownView, setView] = useState<{ readonly level: string; readonly view: Shown }>({ level: levelKey, view: first });
  const view = shownView.level === levelKey ? shownView.view : first;
  const show = (next: Shown) => setView({ level: levelKey, view: next });
  const [typed, setQuery] = useState<{ readonly level: string; readonly text: string }>({ level: levelKey, text: "" });
  const query = typed.level === levelKey ? typed.text : "";
  const search = useRef<Host>(null);
  const rows = useRef<Host[]>([]);
  const [focus, setFocus] = useState(-1);
  // The level's details shown, as asked (folded again on another level).
  const [details, setDetails] = useState<string | null>(null);
  const detailed = details === levelKey;
  const setDetailed = (shown: boolean) => setDetails(shown ? levelKey : null);
  // A hardware keyboard's keys where the platform gives no focus to follow (iOS, `KeyCommands`):
  // the row they moved to ringed, brought into the list's view.
  const [keyed, setKeyed] = useState(false);
  const list = useRef<{ scrollTo?: (to: { readonly y: number; readonly animated: boolean }) => void } | null>(null);
  const placed = useRef<{ top: number; viewport: number; offset: number; rows: Record<number, { readonly y: number; readonly height: number }> }>({ top: 0, viewport: 0, offset: 0, rows: {} });

  const editor = view.kind === "editor" ? (direct?.key === view.key ? direct : (level?.editors?.find((one) => one.key === view.key) ?? null)) : null;
  const options = level !== null && level.list.state === "ready" ? level.list.options : [];
  const searching = editor === null && view.kind === "list" && options.length >= SEARCH_FROM;
  const needle = query.trim().toLowerCase();
  const matching = needle === "" ? options : options.filter((one) => `${one.label} ${one.detail ?? ""}`.toLowerCase().includes(needle));
  const choosable = matching.map((one, index) => (one.unavailable === undefined ? index : -1)).filter((index) => index >= 0);

  const move = (to: number) => {
    const index = choosable.length === 0 ? -1 : Math.max(choosable[0]!, Math.min(choosable.at(-1)!, to));
    setFocus(index);
    rows.current[index]?.focus?.();
    // Into the list's view, where the platform's focus does not bring it there.
    const row = placed.current.rows[index];
    if (row === undefined) return;
    const { top, viewport, offset } = placed.current;
    const y = top + row.y;
    if (y < offset) list.current?.scrollTo?.({ y, animated: false });
    else if (viewport > 0 && y + row.height > offset + viewport) list.current?.scrollTo?.({ y: y + row.height - viewport, animated: false });
  };
  const onKeyDown = (event: Keyed) => {
    const key = keyOf(event);
    if (key === "Escape") return close();
    if (editor !== null) return;
    const at = choosable.indexOf(focus);
    if (key === "ArrowDown") return (event.preventDefault?.(), move(choosable[Math.min(at + 1, choosable.length - 1)] ?? -1));
    if (key === "ArrowUp") return (event.preventDefault?.(), move(choosable[Math.max(at - 1, 0)] ?? -1));
    if (key === "Home") return (event.preventDefault?.(), move(choosable[0] ?? -1));
    if (key === "End") return (event.preventDefault?.(), move(choosable.at(-1) ?? -1));
    // A letter typed goes to the search, where there is one.
    if (searching && key.length === 1 && /\S/.test(key)) search.current?.focus?.();
  };
  // A key `KeyCommands` answered (iOS's hardware keyboard, never a field's typing): as the Web's,
  // and Return or Space choosing the row moved to (the Web's focused row takes them itself).
  const command = (key: string) => {
    if (key === "Escape") return close();
    if (editor !== null) return; // An edit panel's fields keep their keys; Return uses it there
    setKeyed(true);
    if (key === "Enter" || key === " ") {
      const option = matching[focus];
      if (option !== undefined && option.unavailable === undefined && level !== null) level.onPick(option.id, close);
      return;
    }
    onKeyDown({ key });
  };

  // Placed beside the field where there is room (below, else above); a touch panel on a phone,
  // or over the keyboard, whose height the panel leaves free.
  const width = Math.min(sheet ? TOUCH : WIDE, window.width - 2 * MARGIN);
  const placement: ViewStyle = (() => {
    if (sheet || at === null) return { left: (window.width - width) / 2, bottom: MARGIN + keyboard, maxHeight: Math.max(160, window.height - 2 * MARGIN - keyboard) };
    const left = Math.max(MARGIN, Math.min(at.x, window.width - width - MARGIN));
    const below = window.height - (at.y + at.height + GAP) - MARGIN;
    const above = at.y - GAP - MARGIN;
    if (below >= Math.min(TALL, 240) || below >= above) return { left, top: at.y + at.height + GAP, maxHeight: Math.min(TALL, below) };
    return { left, bottom: window.height - at.y + GAP, maxHeight: Math.min(TALL, above) };
  })();

  // A message with its one way on, in place of the list.
  const said = (message: string, action?: { readonly label: string; readonly onPress: () => void }): ReactNode => (
    <>
      <Text style={styles.prompt}>{message}</Text>
      {action !== undefined ? <Row label={action.label} touch={touch} role="button" onPress={action.onPress} /> : null}
    </>
  );
  const content: ReactNode = (() => {
    if (level === null) return null;
    if (level.upstream !== undefined) return said(level.upstream.message, { label: level.upstream.label, onPress: level.upstream.onPress });
    const list = level.list;
    if (list.state === "loading") return said(p.loading);
    if (list.state === "failed") return said(p.failed, { label: p.readAgain, onPress: list.retry });
    if (view.kind === "reselect") return said(p.unavailable(level.kept ?? ""), { label: p.chooseAgain, onPress: () => show({ kind: "list" }) });
    const editors = (level.editors ?? []).filter((one) => one.row !== undefined);
    return (
      <>
        {options.length === 0 ? said(level.empty, level.emptyAction) : level.prompt !== undefined ? <Text style={styles.prompt}>{level.prompt}</Text> : null}
        {matching.length === 0 && needle !== "" ? said(p.noMatches(query.trim()), { label: p.clearSearch, onPress: () => setQuery({ level: levelKey, text: "" }) }) : null}
        <View accessibilityRole="radiogroup" accessibilityLabel={level.title} onLayout={(event) => void (placed.current.top = event.nativeEvent.layout.y)}>
          {matching.map((option, index) => (
            <Row
              key={option.id}
              label={option.label}
              detail={option.unavailable !== undefined ? `${p.unavailableOption} · ${option.unavailable}` : option.detail}
              chosen={option.id === level.chosen}
              off={option.unavailable !== undefined}
              ringed={keyed && index === focus}
              touch={touch}
              rowRef={(row) => void (rows.current[index] = row)}
              onFocused={() => setFocus(index)}
              onPlaced={(at) => void (placed.current.rows[index] = at)}
              onPress={() => level.onPick(option.id, close)}
            />
          ))}
        </View>
        {needle === "" ? editors.map((one) => <Row key={one.key} label={one.row!} touch={touch} role="button" onPress={() => show({ kind: "editor", key: one.key })} />) : null}
        {needle === "" && level.details !== undefined && level.details.length > 0 ? (
          <>
            <Row label={detailed ? p.hideDetails : p.details} touch={touch} role="button" expanded={detailed} onPress={() => setDetailed(!detailed)} />
            {detailed ? level.details.map((line) => <Text key={line} selectable style={styles.details}>{line}</Text>) : null}
          </>
        ) : null}
      </>
    );
  })();

  return (
    // A hardware keyboard's keys where the platform gives none to a view (iOS), while open.
    <KeyCommands active={keys} onKey={command} style={StyleSheet.absoluteFill} pointerEvents="box-none" testID="picker-keys">
      <Animated.View
        // A keyboard's keys, where the platform gives them (the Web).
        {...({ onKeyDown } as object)}
        accessibilityViewIsModal
        style={[styles.panel, material("overlay", opaque), placement, { width }, appear]}
        testID="picker-panel"
      >
      <Text accessibilityRole="header" style={styles.title}>
        {editor?.title ?? level?.title ?? ""}
      </Text>
      {editor !== null ? (
        <EditPanel key={editor.key} editor={editor} close={close} touch={touch} />
      ) : (
        <>
          {searching ? (
            <TextInput
              ref={search as never}
              accessibilityLabel={p.search}
              placeholder={p.search}
              placeholderTextColor={colors.textSecondary}
              value={query}
              onChangeText={(text) => setQuery({ level: levelKey, text })}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, styles.search]}
            />
          ) : null}
          <ScrollView
            ref={list as never}
            style={styles.body}
            contentContainerStyle={styles.listBody}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={16}
            onLayout={(event) => void (placed.current.viewport = event.nativeEvent.layout.height)}
            onScroll={(event) => void (placed.current.offset = event.nativeEvent.contentOffset.y)}
          >
            {content}
          </ScrollView>
          <CancelAction onPress={close} touch={touch} />
        </>
      )}
      </Animated.View>
    </KeyCommands>
  );
}

/**
 * A field whose value is chosen in the panel (or, with `editor`, only typed in an edit panel): a
 * row with its name, its value as the draft holds it (and `note`, what to know of it: not
 * installed, edited) and the selector's mark, the panel with
 * `levels` (the last one shown) while open. The system's Back returns a level (`onBack`);
 * `onClosed` is told once it closes, however (what the picker's own levels hold is its owner's
 * to drop then).
 */
export function PickerField({ label, value, note, levels = [], editor = null, onBack, onClosed, disabled = false, testID }: { readonly label: string; readonly value: string; readonly note?: string; readonly levels?: readonly PickLevel[]; readonly editor?: PickEditor | null; readonly onBack?: () => void; readonly onClosed?: () => void; readonly disabled?: boolean; readonly testID?: string }) {
  const p = useText().controls.picker;
  const { focused, hovered, handlers } = useInteraction();
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  const field = useRef<Host>(null);
  // Comes in as what opens over a page does, and goes out in 180 ms (opacity alone with reduced
  // motion); closed, it takes no press and is read no more while it fades.
  const presence = usePresence();
  const open = presence.open;
  const [at, setAt] = useState<LayoutRectangle | null>(null);
  // Each opening its own panel: one opened again while the last still fades starts afresh.
  const [opening, setOpening] = useState(0);
  const close = useMemo(
    () => () => {
      presence.hide();
      onClosed?.();
      // Focus back on the field, where the panel was opened from.
      field.current?.focus?.();
    },
    [onClosed, presence],
  );
  const show = () => {
    setAt(null);
    setOpening((count) => count + 1);
    presence.show();
    field.current?.measureInWindow?.((x, y, width, height) => setAt({ x, y, width, height }));
  };
  const has = levels.length > 0 || editor !== null;
  const face = (pressed: boolean): ViewStyle | null => (disabled ? null : pressed ? { backgroundColor: opaque ? feedback.opaque.pressed : feedback.pressed } : hovered ? { backgroundColor: opaque ? feedback.opaque.hover : feedback.hover } : null);
  return (
    <>
      <Pressable
        ref={field as never}
        {...handlers}
        accessibilityRole="button"
        accessibilityLabel={note === undefined ? `${label}, ${value}` : `${label}, ${value}, ${note}`}
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={show}
        testID={testID}
        style={({ pressed }) => [styles.fieldRow, transition, face(pressed), focused && INSET_FOCUS_RING, disabled && styles.disabled]}
      >
        <View style={styles.rowText}>
          <Text style={styles.rowLabel}>{label}</Text>
          <Text style={styles.rowDetail}>{value}</Text>
          {note !== undefined ? <Text style={styles.rowDetail}>{note}</Text> : null}
        </View>
        <Icon name="open-directory" />
      </Pressable>
      <Modal visible={presence.mounted && has} transparent animationType="none" onRequestClose={() => (levels.length > 1 && onBack !== undefined ? onBack() : close())}>
        {/* Closes it by pointer and for a screen reader; from the keyboard Esc does, so it is no Tab stop. */}
        {open ? <Pressable focusable={false} accessibilityRole="button" accessibilityLabel={p.dismiss} style={StyleSheet.absoluteFill} onPress={close} testID="picker-outside" /> : null}
        {presence.mounted && has ? (
          <View style={StyleSheet.absoluteFill} pointerEvents={open ? "box-none" : "none"} accessibilityElementsHidden={!open} importantForAccessibility={open ? "auto" : "no-hide-descendants"}>
            <Panel key={opening} levels={levels} direct={editor} at={at} close={close} appear={presence.style as unknown as ViewStyle} keys={open} />
          </View>
        ) : null}
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  // The field: a row of its group (Settings / Row), its value under its name, the selector's mark.
  fieldRow: { minHeight: 56, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm },
  disabled: { opacity: size.disabledOpacity },
  panel: { position: "absolute", borderWidth: 1, borderRadius: radius.lg, overflow: "hidden", paddingTop: space.md },
  title: { ...type.groupTitle, color: colors.text, paddingHorizontal: space.md, marginBottom: space.xs },
  prompt: { ...type.body, color: colors.textSecondary, paddingHorizontal: space.sm, paddingBottom: space.xs },
  search: { marginHorizontal: space.md, marginBottom: space.xs },
  body: { flexGrow: 0, flexShrink: 1 },
  listBody: { paddingHorizontal: space.xs, paddingBottom: space.xxs },
  editBody: { paddingHorizontal: space.md, paddingBottom: space.xs, gap: space.sm },
  row: { minHeight: size.control, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.sm, paddingVertical: space.xs, borderRadius: radius.sm },
  rowTouch: { minHeight: 48 },
  rowText: { flex: 1, minWidth: 0, gap: space.xxs },
  rowLabel: { ...type.reading, color: colors.content },
  rowDetail: { ...type.body, color: colors.textSecondary },
  // A field's identifiers in its details: the detail body's size, in Geist Mono.
  details: { ...type.body, fontFamily: fonts.mono, color: colors.textSecondary, paddingHorizontal: space.sm, paddingBottom: space.xxs },
  off: { color: colors.textSecondary },
  check: { tintColor: colors.accent },
  cancel: { minHeight: size.control, alignItems: "center", justifyContent: "center", marginHorizontal: space.xs, marginBottom: space.xs, borderRadius: radius.sm },
  cancelText: { ...type.labelMedium, color: colors.accent },
  field: { gap: space.xs },
  fieldLabel: { ...type.reading, color: colors.content },
  // An input's shell (Field input / value): darker than the panel, its edge; 48 high.
  input: { ...type.reading, color: colors.text, minHeight: 48, borderWidth: 1, borderColor: opaqueFaces.inputEdge, backgroundColor: opaqueFaces.input, borderRadius: 10, paddingHorizontal: 11 },
  inputWrong: { borderColor: colors.textSecondary },
  problem: { ...type.body, color: colors.text },
  note: { ...type.body, color: colors.textSecondary },
  editActions: { flexDirection: "row", gap: space.sm, paddingHorizontal: space.md, paddingTop: space.sm, paddingBottom: space.md },
  editActionsColumn: { flexDirection: "column" },
  editAction: { flexGrow: 1, flexBasis: 0 },
});
