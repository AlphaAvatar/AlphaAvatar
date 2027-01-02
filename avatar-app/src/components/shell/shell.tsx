/**
 * The frame every page sits in (Figma App / Shell): on a laptop or larger, a navigation column
 * (where the page is, back or close, and the section's numbered pages); a header naming the page
 * and what it manages, with Interaction, Workbench and Settings; the page itself, scrolling, its
 * actions after its content (Figma "Actions / After content": from the text's edge, the main one
 * last; on a phone one under another, the main one first). On a tablet or a phone the column's
 * functions are behind a menu. Safe areas are kept clear, and the order of focus is the order
 * read: navigation, header, page, its actions.
 *
 * Settings has a frame of its own (Figma S00 3390:53817, C05 4516:92898 and their sizes): Back to
 * app leaves Settings for the page it was opened from (the column's first row; without the
 * column, at the header's end, or its start on Settings itself, which has no page above), and the
 * header is the page's path, each page above it a link to it (on a phone, only the one just
 * above). Leaving Settings, going up to a page above, closing a flow and cancelling are four
 * things: no page has a back or close of its own besides.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type LayoutChangeEvent, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useText } from "../../i18n";
import { colors, feedback, liquidLayer, motion, opaqueFaces, radius, size, space, type } from "../../theme";
import { DestinationIcon, Icon, type Destination } from "../controls/icons";
import { Button, FOCUS_RING, IconButton, INSET_FOCUS_RING, LINK_FOCUS, TextLink, useFaceTransition, useInteraction, useNavigationFace, useScrollFocus, type ButtonProps } from "../controls/inputs";
import { useLayout, useMaterial, usePresence, useReducedMotion, useReducedTransparency } from "./layout";
import { paths, useNavigate } from "./navigation";

/** `host_window`: the Host's own local authorization window (Figma O30–O37, O50, O51), inside
 * the Host's application: none of the App's sections or navigation, a Close of its own. */
export type Section = "interaction" | "workbench" | "settings" | "onboarding" | "host_window";

export interface NavItem {
  readonly key: string;
  readonly label: string;
  /** What the destination is, drawn before its name (a function; steps have their number). */
  readonly icon?: Destination;
  /** Null: a step shown, not a page to open (pairing's steps). */
  readonly onPress: (() => void) | null;
  readonly current: boolean;
}

/** A page above the one shown, in Settings' path: going up returns to it. */
export interface Crumb {
  readonly label: string;
  readonly onPress: () => void;
}

export interface ShellProps {
  readonly section: Section;
  /** The page, and what it is about (the Host it manages, or this device). */
  readonly location: { readonly title: string; readonly subtitle?: string };
  /** Back or close: where leaving this page goes (`label`, spoken), and what the navigation
   * column names beside it (`context`, the section left: else the label). */
  readonly leave?: { readonly label: string; readonly context?: string; readonly icon: "back" | "close"; readonly onPress: () => void };
  /** The section's pages (functions: each opens; steps: shown only, `onPress` null). `scope`: what
   * they are of, as the section menu names it (a Host's name; else `caption`). `shown`: the page
   * shown, as the menu names it when no function listed is current (a function this device may
   * not use, reached by a link). `menu`: false where the page's own body lists the functions
   * (Settings itself), so no menu repeats them without the column. */
  readonly nav?: {
    readonly caption: string;
    readonly scope?: string;
    readonly shown?: string;
    readonly menu?: boolean;
    readonly items: readonly NavItem[];
    readonly note?: string;
  };
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  /** Settings only: the pages above this one, outermost first (none for Settings itself). */
  readonly trail?: readonly Crumb[];
  /** Settings only: Back to app, leaving Settings for where it was opened from. */
  readonly exit?: { readonly label: string; readonly onPress: () => void };
  /** The Host window's own Close, at the header's end (`host_window` only). */
  readonly close?: { readonly label: string; readonly onPress: () => void };
  /** A notice above the page. */
  readonly banner?: ReactNode;
  readonly children: ReactNode;
}

/** The width of the section menu (App / Settings / Section menu 5478:25713). */
const MENU_WIDTH = 288;

/**
 * The directory button's own size (Settings / Compact header 5620:136837): at least 120 wide on a
 * tablet, 16 inside at each side; 104 on a phone, 12 inside; 128 on a phone at twice the text size,
 * 10 inside; its label and arrow 8 apart, its height growing with the text. Its feedback, focus and
 * target are the button's own.
 */
function directorySize(phone: boolean, fontScale: number): { readonly minWidth: number; readonly paddingHorizontal: number } {
  if (!phone) return { minWidth: 120, paddingHorizontal: space.md };
  return fontScale >= 2 ? { minWidth: 128, paddingHorizontal: 10 } : { minWidth: 104, paddingHorizontal: space.sm };
}

/** The directory button's width besides its label: padding, gap, icon and edge. */
const directoryChrome = (padding: number) => 2 * padding + space.xs + 12 + 2;

/** The compact header's left at its shortest (Figma Compact / Previous, min 84). */
const LEFT_MIN = 84;

/**
 * The compact header's labels at their widest, by role (Figma Settings / Compact header, Mobile
 * 5620:136846 and Tablet 5620:136838: text nodes, not the controls holding them): on a phone, the
 * page above 80 and the directory 104; on a tablet, each ancestor shown 96, the page above 180
 * and the directory 440. One line each, an ellipsis beyond; said whole.
 */
const LABEL_MAX = { phone: { previous: 80, directory: 104 }, tablet: { ancestor: 96, previous: 180, directory: 440 } } as const;

function number(index: number): string {
  return String(index + 1).padStart(2, "0");
}

/**
 * Another context: the path, the page above, the page just above (a phone's) or Back to app
 * pressed (handoff: 160 ms of the content's opacity alone, no travel; with reduced motion at most
 * 100). The press records it; the page it leads to fades its content in once, as it is shown. A
 * move that leads nowhere (refused, left unsaved) leaves it to lapse.
 */
const contextShift = { at: 0 };
const SHIFT_LAPSES = 2_000;

/** `onPress`, recorded as a change of context first. */
function shifting(onPress: () => void): () => void {
  return () => {
    contextShift.at = Date.now();
    onPress();
  };
}

/** The content's opacity on a page shown after a change of context: faded in from nothing, once;
 * else as it is. */
function useContextFade(): Animated.Value {
  const reduced = useReducedMotion();
  const [shifted] = useState(() => Date.now() - contextShift.at < SHIFT_LAPSES);
  const [opacity] = useState(() => new Animated.Value(shifted ? 0 : 1));
  useEffect(() => {
    if (!shifted) return;
    contextShift.at = 0;
    // Driven here: a short fade whose end is the page shown, never left to a driver that may not report it.
    const fade = Animated.timing(opacity, { toValue: 1, duration: reduced ? motion.reducedFade : motion.context, easing: Easing.bezier(...motion.easing), useNativeDriver: false });
    fade.start();
    return () => fade.stop();
  }, [opacity, reduced, shifted]);
  return opacity;
}

/** A destination of the column (Settings / Navigation row 2578:24343): its symbol and name on one
 * target, 12 inside at each side and 10 between, at least 44 high and taller with the text; the one
 * shown keeps a steady face (never a heavier weight), the others the shared feedback; keyboard
 * focus a ring inside it, apart from that face. */
/** The column's chosen face as it is drawn now, by group (each page draws its own column): its
 * place, height, stretch and opacity as they stand at this moment, and which face draws it (the one
 * shown last). The face shown next starts from there, where it is, never from where the last one
 * was going; a face no longer the last writes nothing more. */
interface FaceDrawn {
  readonly owner: number;
  readonly top: number;
  readonly height: number;
  readonly stretch: number;
  readonly shown: number;
}
const drawnFace = new Map<string, FaceDrawn>();
let faces = 0;

/** The column's chosen face (Settings / Selection): one face behind the destination shown, moving
 * to the next one as it is shown, in 220 ms (260 where it is touched), stretched at most 3.5% on
 * the way and back; from wherever it is drawn then, a destination chosen on the way turning it (as
 * it stands: place, height, stretch, opacity), nothing queued, no earlier move finishing after.
 * With reduced motion it neither travels nor stretches: at its place at once, faded in within 100
 * ms. Its liquid layer behind it; opaque with reduced transparency. Nothing waits on it. */
function SelectionFace({ group, at }: { readonly group: string; readonly at: { readonly top: number; readonly height: number } }) {
  const reduced = useReducedMotion();
  const opaque = useReducedTransparency();
  const [id] = useState(() => (faces += 1));
  const [from] = useState<Omit<FaceDrawn, "owner">>(() => {
    const drawn = drawnFace.get(group);
    return drawn === undefined ? { top: at.top, height: at.height, stretch: 0, shown: 1 } : { top: drawn.top, height: drawn.height, stretch: drawn.stretch, shown: drawn.shown };
  });
  const [top] = useState(() => new Animated.Value(from.top));
  const [height] = useState(() => new Animated.Value(from.height));
  const [stretch] = useState(() => new Animated.Value(from.stretch));
  const [shown] = useState(() => new Animated.Value(from.shown));
  // This face draws the group's now: each of its values written as it is drawn, while it is the
  // last face shown (an earlier one, still moving on a page going away, then writes nothing).
  useEffect(() => {
    drawnFace.set(group, { ...from, owner: id });
    const write = (key: keyof Omit<FaceDrawn, "owner">) => ({ value }: { readonly value: number }) => {
      const now = drawnFace.get(group);
      if (now?.owner === id) drawnFace.set(group, { ...now, [key]: value });
    };
    const values = { top, height, stretch, shown } as const;
    const listening = (Object.keys(values) as (keyof typeof values)[]).map((key) => [values[key], values[key].addListener(write(key))] as const);
    return () => listening.forEach(([value, listener]) => value.removeListener(listener));
  }, [group, id, from, top, height, stretch, shown]);
  useEffect(() => {
    // Where it is drawn now (this face's own, once it draws it), against where it goes.
    const now = drawnFace.get(group) ?? from;
    const moved = now.top !== at.top || now.height !== at.height;
    const easing = Easing.bezier(...motion.easing);
    const timing = (value: Animated.Value, toValue: number, duration: number) => Animated.timing(value, { toValue, duration, easing, useNativeDriver: false });
    if (reduced) {
      top.setValue(at.top);
      height.setValue(at.height);
      stretch.setValue(0);
      if (!moved) return shown.setValue(1);
      shown.setValue(0);
      const fade = timing(shown, 1, motion.reducedFade);
      fade.start();
      return () => fade.stop();
    }
    const duration = Platform.OS === "web" ? motion.select : motion.selectTouch;
    // From where it is drawn (its stretch too, rising to its most, then back), to this destination.
    const moving = Animated.parallel([timing(top, at.top, duration), timing(height, at.height, duration), timing(shown, 1, duration / 2), ...(moved ? [Animated.sequence([timing(stretch, 1, duration / 2), timing(stretch, 0, duration / 2)])] : [timing(stretch, 0, duration / 2)])]);
    moving.start();
    return () => moving.stop();
  }, [at, from, group, reduced, top, height, stretch, shown]);
  const scaleY = stretch.interpolate({ inputRange: [0, 1], outputRange: [1, 1 + motion.stretch] });
  const layer = liquidLayer("selection", opaque);
  return (
    <Animated.View pointerEvents="none" testID="selection-face" style={[styles.selectionFace, { top, height, opacity: shown, transform: [{ scaleY }], backgroundColor: opaque ? feedback.opaque.current : feedback.current }]}>
      {layer !== null ? <View style={layer} /> : null}
    </Animated.View>
  );
}

function NavRow({ item, hint, children, faced, onLayout }: { readonly item: NavItem; readonly hint?: string; readonly children: ReactNode; readonly faced: boolean; readonly onLayout: (event: LayoutChangeEvent) => void }) {
  const { focused, hovered, handlers } = useInteraction();
  const face = useNavigationFace();
  return (
    <Pressable
      {...handlers}
      onLayout={onLayout}
      onPress={item.onPress ?? undefined}
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityHint={hint}
      accessibilityState={{ selected: item.current }}
      // The chosen face drawn behind it once placed (`faced`); until then, its own.
      style={({ pressed }) => [styles.navRow, face({ hovered, pressed, current: item.current && !faced }), focused && LINK_FOCUS]}
    >
      {children}
    </Pressable>
  );
}

/** Back to app at the top of the column: a row as wide as its destinations, the same feedback,
 * never kept chosen (Settings / Fixed exit 5309:18272). */
function ExitRow({ label, onPress }: { readonly label: string; readonly onPress: () => void }) {
  const { focused, hovered, handlers } = useInteraction();
  const face = useNavigationFace();
  return (
    <Pressable {...handlers} onPress={onPress} accessibilityRole="link" accessibilityLabel={label} style={({ pressed }) => [styles.navRow, face({ hovered, pressed }), focused && LINK_FOCUS]}>
      <Icon name="back" />
      <Text style={styles.exitLabel} numberOfLines={2}>
        {label}
      </Text>
    </Pressable>
  );
}

function Sidebar({ width, leave, exit, nav }: { readonly width: number } & Pick<ShellProps, "leave" | "exit" | "nav">) {
  const insets = useSafeAreaInsets();
  const t = useText();
  const surface = useMaterial("navigation");
  // Where each destination stands in its group, for the chosen face behind the one shown.
  const [placed, setPlaced] = useState<Readonly<Record<string, { readonly top: number; readonly height: number }>>>({});
  const shownKey = nav?.items.find((item) => item.current && item.onPress !== null)?.key;
  const faceAt = shownKey === undefined ? undefined : placed[shownKey];
  const place = (key: string) => (event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    setPlaced((before) => (before[key]?.top === y && before[key]?.height === height ? before : { ...before, [key]: { top: y, height } }));
  };
  return (
    <View style={[styles.sidebar, surface, { width, paddingTop: insets.top + space.md, paddingBottom: insets.bottom + space.md }]}>
      {exit !== undefined ? (
        <ExitRow label={exit.label} onPress={shifting(exit.onPress)} />
      ) : leave !== undefined ? (
        <View style={styles.contextRow}>
          <IconButton icon={leave.icon} label={leave.label} onPress={leave.onPress} />
          <Text style={styles.contextLabel} numberOfLines={1}>
            {leave.context ?? leave.label}
          </Text>
        </View>
      ) : null}
      {nav !== undefined ? (
        <View style={styles.navGroup} accessibilityRole="menu" accessibilityLabel={nav.caption}>
          {faceAt !== undefined ? <SelectionFace group={nav.caption} at={faceAt} /> : null}
          <Text style={styles.navCaption}>{nav.caption}</Text>
          {nav.items.map((item, index) => {
            // Steps are numbered (their order is the point); a section's functions are not.
            const content = (
              <>
                {item.onPress === null ? <Text style={styles.navNumber}>{number(index)}</Text> : item.icon !== undefined ? <DestinationIcon name={item.icon} /> : null}
                <Text style={[styles.navLabel, !item.current && item.onPress === null && styles.navDim]} numberOfLines={2}>
                  {item.label}
                </Text>
              </>
            );
            return item.onPress === null ? (
              <View
                key={item.key}
                style={[styles.navRow, item.current && styles.navCurrent]}
                accessible
                accessibilityLabel={item.current ? t.shell.currentStep(item.label) : item.label}
              >
                {content}
              </View>
            ) : (
              <NavRow key={item.key} item={item} hint={item.current ? t.shell.shownPage : undefined} faced={faceAt !== undefined} onLayout={place(item.key)}>
                {content}
              </NavRow>
            );
          })}
          {nav.note !== undefined ? <Text style={styles.navNote}>{nav.note}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/** The section menu's surface: overlay glass, coming in and going out as what opens over a page
 * does (`usePresence`); while it goes, nothing of it is pressed or read. */
function MenuSurface({ style, label, shown, closing, children }: { readonly style: StyleProp<ViewStyle>; readonly label: string; readonly shown: ReturnType<typeof usePresence>["style"]; readonly closing: boolean; readonly children: ReactNode }) {
  const surface = useMaterial("overlay");
  return (
    <Animated.View
      style={[style, surface, shown]}
      accessibilityRole="menu"
      accessibilityLabel={label}
      pointerEvents={closing ? "none" : "auto"}
      accessibilityElementsHidden={closing}
      importantForAccessibility={closing ? "no-hide-descendants" : "auto"}
    >
      {children}
    </Animated.View>
  );
}

/** The compact header's floating buttons' faces (Directory, Previous, Back to app): hovered the
 * lighter face, pressed the stronger edge, never a dimmed press; where transparency is reduced,
 * opaque faces and their opaque edge in every state (`opaqueFaces`). */
function useChromeFace() {
  const opaque = useReducedTransparency();
  const transition = useFaceTransition();
  return ({ hovered, pressed }: { readonly hovered: boolean; readonly pressed: boolean }): ViewStyle => {
    if (opaque) return { ...transition, backgroundColor: pressed ? opaqueFaces.pressed : hovered ? opaqueFaces.hover : opaqueFaces.rest, borderColor: pressed ? opaqueFaces.pressedEdge : opaqueFaces.edge };
    return { ...transition, ...(pressed ? styles.menuPressed : hovered ? styles.menuHovered : null) };
  };
}

/** One of the menu's functions: the one shown is marked Current. */
function MenuItem({ label, current, onPress }: { readonly label: string; readonly current: boolean; readonly onPress: () => void }) {
  const t = useText();
  const face = useNavigationFace();
  const { focused, hovered, handlers } = useInteraction();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="menuitem"
      accessibilityLabel={label}
      accessibilityHint={current ? t.shell.shownPage : undefined}
      accessibilityState={{ selected: current }}
      onPress={onPress}
      style={({ pressed }) => [styles.menuItem, face({ hovered, pressed, current }), focused && INSET_FOCUS_RING]}
    >
      <Text style={styles.navLabel}>{label}</Text>
      {current ? <Text style={styles.menuCurrent}>{t.shell.current}</Text> : null}
    </Pressable>
  );
}

/** The function shown, as the section menu names it: none listed (one this device may not use),
 * the page as named, or the menu's neutral name; never another function's, which would say the
 * wrong page is shown. */
function shownFunction(nav: NonNullable<ShellProps["nav"]>, pages: string): string {
  return nav.items.find((item) => item.current)?.label ?? nav.shown ?? pages;
}

/**
 * A section's functions without the column (Figma Settings / Compact header 5620:136846, its
 * Compact / Directory; App / Settings / Section menu 5478:25713): the one shown, as the header's
 * button in the middle, opening them all in a menu under it, the current one said. Choosing one
 * goes there in this one's place (nothing stacks, no flow is left); the current one, the scrim or
 * Escape only closes it. Its label on one line, ending in an ellipsis where the header has no room
 * for it (a large text on a narrow phone), never over its neighbours; spoken whole.
 */
function SectionMenu({ nav }: { readonly nav: NonNullable<ShellProps["nav"]> }) {
  const { compact } = useLayout();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const sized = directorySize(compact, fontScale);
  const t = useText();
  const surface = useMaterial("floating");
  const chrome = useChromeFace();
  const menu = usePresence();
  const open = menu.open;
  const [at, setAt] = useState<{ readonly top: number; readonly left: number } | null>(null);
  // A host view, as far as measuring it goes.
  const button = useRef<{ measureInWindow?: (done: (x: number, y: number, width: number, height: number) => void) => void } | null>(null);
  const label = shownFunction(nav, t.shell.pages);
  const show = (): void => {
    // The menu opens under the button, centered on it, kept inside the window.
    button.current?.measureInWindow?.((x, y, width, height) =>
      setAt({ top: y + height + space.xxs, left: Math.max(space.md, Math.min(x + width / 2 - MENU_WIDTH / 2, windowWidth - MENU_WIDTH - space.md)) }),
    );
    menu.show();
  };
  const scope = nav.scope ?? nav.caption;
  const { focused, hovered, handlers } = useInteraction();
  return (
    <>
      <Pressable
        {...handlers}
        ref={button as never}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t.shell.sectionMenu(scope)}
        aria-expanded={open}
        onPress={show}
        style={({ pressed }) => [styles.directory, sized, surface, chrome({ hovered, pressed }), focused && FOCUS_RING]}
      >
        <Text numberOfLines={1} style={[styles.directoryText, { maxWidth: compact ? LABEL_MAX.phone.directory : LABEL_MAX.tablet.directory }]}>
          {label}
        </Text>
        <Icon name="open-directory" />
      </Pressable>
      <Modal visible={menu.mounted} transparent animationType="none" onRequestClose={menu.hide}>
        {/* Closes the menu by pointer and for a screen reader; from the keyboard, Escape does,
            so it is no Tab stop. */}
        {open ? <Pressable style={styles.scrim} focusable={false} accessibilityRole="button" accessibilityLabel={t.shell.closeMenu} onPress={menu.hide} /> : null}
        <MenuSurface style={[styles.popover, at ?? { top: insets.top + 80, left: space.md }]} label={scope} shown={menu.style} closing={!open}>
          <Text style={styles.menuCaption} numberOfLines={2}>
            {scope}
          </Text>
          {nav.items.map((item) => (
            <MenuItem
              key={item.key}
              label={item.label}
              current={item.current === true}
              onPress={() => {
                // Gone at once as far as anything goes: the move does not wait for it to fade.
                menu.hide();
                if (!item.current) item.onPress?.();
              }}
            />
          ))}
        </MenuSurface>
      </Modal>
    </>
  );
}

/** The page just above, on a phone (Compact / Previous): its name on one line, said whole. A
 * navigation link, its focus a link's outline inside it (as Back to app's). */
function Previous({ crumb }: { readonly crumb: Crumb }) {
  const t = useText();
  const surface = useMaterial("floating");
  const chrome = useChromeFace();
  const { focused, hovered, handlers } = useInteraction();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="link"
      accessibilityLabel={crumb.label}
      accessibilityHint={t.shell.up}
      onPress={shifting(crumb.onPress)}
      style={({ pressed }) => [styles.previous, surface, chrome({ hovered, pressed }), focused && LINK_FOCUS]}
    >
      <Icon name="previous" />
      <Text style={styles.previousText} numberOfLines={1}>
        {crumb.label}
      </Text>
    </Pressable>
  );
}

/** Back to app without the column (Compact / Back to app): a round button at the header's end,
 * its icon said as Back to app. Leaving cancels nothing under way. */
function ExitButton({ exit }: { readonly exit: NonNullable<ShellProps["exit"]> }) {
  const surface = useMaterial("floating");
  const chrome = useChromeFace();
  const { focused, hovered, handlers } = useInteraction();
  return (
    <Pressable
      {...handlers}
      accessibilityRole="link"
      accessibilityLabel={exit.label}
      onPress={shifting(exit.onPress)}
      style={({ pressed }) => [styles.exit, surface, chrome({ hovered, pressed }), focused && LINK_FOCUS]}
    >
      <Icon name="exit" />
    </Pressable>
  );
}

/**
 * Without the navigation column (Figma Settings / Compact header, Tablet 5620:136838 and Mobile
 * 5620:136846): where the page is on the left (a tablet's path to the page above, the page under
 * it; a phone's page just above, none on Settings itself), the section's functions in the middle
 * where it has some to choose between, Back to app on the right. The middle stays centered while
 * the left leaves it room, and moves right of a long left, at least 12 points from each side. Short
 * even then, the left shortens its name first, to its shortest; only then does the middle's label
 * end in an ellipsis, on one line, never over its neighbours.
 */
function CompactHeader({ location, trail, exit, nav }: Pick<ShellProps, "location" | "exit" | "nav"> & { readonly trail: readonly Crumb[] }) {
  const { compact } = useLayout();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const t = useText();
  // Measured: the header's width inside its padding, the left's, and the directory's on one line.
  const [row, setRow] = useState(0);
  const [left, setLeft] = useState(0);
  const [middle, setMiddle] = useState(0);
  const parent = trail.at(-1);
  const directory = nav !== undefined && nav.menu !== false && nav.items.some((item) => item.onPress !== null);
  const sides = compact ? space.sm + space.md : 2 * space.lg;
  // The right balances the left (the middle centered) with the room the middle leaves; with none
  // left, it is its button alone and the middle moves right. Short even then, the left shortens
  // its name and the middle wraps its words.
  const balance = Math.max(0, Math.min(left - size.control, row - left - (directory ? middle : 0) - 2 * space.sm - size.control));
  // The middle keeps its whole label while the left can still shorten: as wide as it would like,
  // up to what the left at its shortest, the gaps and the right's button leave.
  const keep = directory ? Math.max(0, Math.min(middle, row - LEFT_MIN - 2 * space.sm - size.control)) : 0;
  return (
    <View
      testID="compact-header"
      style={[styles.compactHeader, compact ? styles.compactHeaderPhone : styles.compactHeaderTablet, { paddingTop: insets.top + space.sm }]}
      onLayout={(event) => setRow(event.nativeEvent.layout.width - sides)}
    >
      <View style={compact ? styles.compactLeftPhone : styles.compactLeftTablet} onLayout={(event) => setLeft(event.nativeEvent.layout.width)}>
        {compact ? (
          parent !== undefined ? (
            <Previous crumb={parent} />
          ) : null
        ) : parent !== undefined ? (
          <View style={styles.location}>
            <View style={[styles.crumbs, trail.length > 0 && styles.crumbsSetBack]}>
              {trail.map((crumb, index) => (
                <Fragment key={index}>
                  {index > 0 ? (
                    <Text style={styles.separator} aria-hidden accessibilityElementsHidden importantForAccessibility="no">
                      ›
                    </Text>
                  ) : null}
                  <TextLink label={crumb.label} hint={t.shell.up} flush maxWidth={index === trail.length - 1 ? LABEL_MAX.tablet.previous : LABEL_MAX.tablet.ancestor} onPress={shifting(crumb.onPress)} />
                </Fragment>
              ))}
            </View>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.compactTitle}>
              {location.title}
            </Text>
          </View>
        ) : (
          <Text accessibilityRole="header" style={styles.locationTitle}>
            {location.title}
          </Text>
        )}
      </View>
      <View testID="compact-middle" style={[styles.compactMiddle, { minWidth: keep }]}>
        {directory ? <SectionMenu nav={nav} /> : null}
      </View>
      <View testID="compact-right" style={[styles.compactRight, { width: size.control + balance }]}>
        {exit !== undefined ? <ExitButton exit={exit} /> : null}
      </View>
      {directory ? (
        // The directory's label on one line, unseen and unread: the width it would like. Laid out in a
        // room wide enough for one line (in a box with no width, a browser would measure its narrowest
        // wrap: one character of Chinese, the longest word of several), the room clipped to nothing.
        // Hidden from screen readers on every platform (`aria-hidden`: the Web has no other way).
        <View testID="compact-measure-box" style={styles.measure} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View testID="compact-measure-room" style={styles.measureRoom}>
            <Text testID="compact-measure" style={styles.directoryText} onLayout={(event) => setMiddle(Math.max(directorySize(compact, fontScale).minWidth, Math.min(event.nativeEvent.layout.width, compact ? LABEL_MAX.phone.directory : LABEL_MAX.tablet.directory) + directoryChrome(directorySize(compact, fontScale).paddingHorizontal)))}>
              {shownFunction(nav, t.shell.pages)}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Settings' header beside the navigation column: the page's path, its pages above as links, and
 * what the page is about. */
function SettingsHeader({ location, trail }: Pick<ShellProps, "location"> & { readonly trail: readonly Crumb[] }) {
  const t = useText();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + space.sm, paddingHorizontal: space.md }]}>
      <View style={styles.location}>
        {/* One gap between every page and separator, the page shown included; each page above its
            own target, the path set back by its padding so the first word starts where the
            subtitle does. */}
        <View style={[styles.crumbs, trail.length > 0 && styles.crumbsSetBack]}>
          {trail.map((crumb, index) => (
            <Fragment key={index}>
              <TextLink label={crumb.label} hint={t.shell.up} flush onPress={shifting(crumb.onPress)} />
              <Text style={styles.separator} aria-hidden accessibilityElementsHidden importantForAccessibility="no">
                ›
              </Text>
            </Fragment>
          ))}
          <Text accessibilityRole="header" style={[styles.locationTitle, styles.current]}>
            {location.title}
          </Text>
        </View>
        {location.subtitle !== undefined ? (
          <Text style={styles.locationSubtitle} numberOfLines={2}>
            {location.subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function Header({ section, location, leave, close, showLeave }: Pick<ShellProps, "section" | "location" | "leave" | "close"> & { readonly showLeave: boolean }) {
  const { compact } = useLayout();
  const navigate = useNavigate();
  const insets = useSafeAreaInsets();
  const t = useText();
  const window = section === "host_window";
  const primary = window ? [] : (["interaction", "workbench"] as const).filter((target) => !compact || (section !== target && section !== "settings" && section !== "onboarding"));
  return (
    <View style={[styles.header, { paddingTop: insets.top + space.sm }, compact && styles.headerCompact]}>
      {showLeave && leave !== undefined ? <IconButton icon={leave.icon} label={leave.label} onPress={leave.onPress} /> : null}
      <View style={styles.location}>
        <Text accessibilityRole="header" style={styles.locationTitle} numberOfLines={2}>
          {location.title}
        </Text>
        {location.subtitle !== undefined ? (
          <Text style={styles.locationSubtitle} numberOfLines={2}>
            {location.subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.headerActions}>
        {primary.map((target) => (
          <Button
            key={target}
            label={target === "interaction" ? t.shell.interaction : t.shell.workbench}
            current={section === target}
            onPress={() => navigate.replace(paths[target])}
          />
        ))}
        {window ? (
          close !== undefined ? <Button label={close.label} onPress={close.onPress} /> : null
        ) : (
          <IconButton icon="settings" label={t.shell.settings} round current={section === "settings"} onPress={() => section !== "settings" && navigate.go(paths.settings)} />
        )}
      </View>
    </View>
  );
}

/** A page's actions, after its content (the Brand System's Settings · Actions): on a phone one
 * under another, each the whole width; wider, one row from the start of the reading column, a
 * hairline above it and 16 above the buttons, the main action at least 160 wide and the others
 * 128, each growing with its label, wrapping, never shrinking; 12 apart, 44 high at least. In the
 * order the page gives, never by emphasis: a task's main action first; the final step of opening
 * a way in, stopping a service, withdrawing or revoking after its Cancel. Other paths a page
 * offers in its body (Settings' two, S00) are the page's own buttons, not these. */
function Actions({ footer }: { readonly footer: NonNullable<ShellProps["footer"]> }) {
  const { compact } = useLayout();
  // What is shown is the order keyboard focus follows.
  const actions = footer.actions;
  return (
    <View style={styles.actions}>
      {footer.status !== undefined ? (
        <Text style={styles.actionsStatus} accessibilityLiveRegion="polite">
          {footer.status}
        </Text>
      ) : null}
      {actions.length > 0 ? (
        <View testID="page-actions" style={compact ? styles.actionsColumn : styles.actionsRow}>
          {actions.map((action) =>
            compact ? (
              <Button key={action.label} {...action} />
            ) : (
              <View key={action.label} style={action.primary === true ? styles.actionMain : styles.actionOther}>
                <Button {...action} />
              </View>
            ),
          )}
        </View>
      ) : null}
    </View>
  );
}

export function Shell({ section, location, leave, trail, exit, nav, footer, close, banner, children }: ShellProps) {
  const t = useText();
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  // The page's scrolling area: a Tab stop of its own where nothing in it takes focus, ringed.
  const scroll = useScrollFocus();
  // Shown after a change of context: its content fades in, nothing travels.
  const faded = useContextFade();
  // The content's start (handoff: vertical rhythm): 24 wide, 16 on a phone, apart from the
  // layout's sides; the bottom the same, above the safe area's bottom (counted once, here).
  const start = layout.compact ? space.md : space.lg;
  // The Host window has no navigation column at any size.
  const sidebar = section === "host_window" ? null : layout.sidebar;
  // Large and Laptop (the column shown): the page above as a link over the content, "← Access"
  // (Figma P7 5948:79184, MA 6009:257454, K frames), on a page below a function of the column
  // (one the column lists is its own root, none above it there).
  const root = nav?.items.some((item) => item.current && item.label === location.title) ?? false;
  const parent = sidebar !== null && trail !== undefined && !root ? (trail.at(-1) ?? null) : null;
  return (
    <View style={styles.canvas}>
      {sidebar !== null ? <Sidebar width={sidebar} leave={leave} exit={exit} nav={nav} /> : null}
      <View style={[styles.mainColumn, { paddingLeft: sidebar === null ? insets.left : 0, paddingRight: insets.right }]}>
        {trail !== undefined ? (
          sidebar === null ? (
            <CompactHeader location={location} trail={trail} exit={exit} nav={nav} />
          ) : (
            <SettingsHeader location={location} trail={trail} />
          )
        ) : (
          <Header section={section} location={location} leave={leave} close={close} showLeave={sidebar === null} />
        )}
        <ScrollView testID="page-scroll" style={[styles.scroll, scroll.style]} {...scroll.handlers} contentContainerStyle={[styles.scrollContent, { paddingHorizontal: layout.gutter, paddingTop: start, paddingBottom: start + insets.bottom }]} keyboardShouldPersistTaps="handled">
          <Animated.View testID="page-content" style={[styles.content, layout.content !== null && { maxWidth: layout.content }, { opacity: faded }]}>
            {/* Without the column a section's functions are the header's middle (CompactHeader);
                a flow's steps, only shown, are left out (Figma D00's tablet). */}
            {parent !== null ? (
              <View style={styles.parent}>
                <TextLink label={parent.label} icon="back" hint={t.shell.up} onPress={shifting(parent.onPress)} />
              </View>
            ) : null}
            {banner}
            {children}
            {footer !== undefined && footer.actions.length + (footer.status === undefined ? 0 : 1) > 0 ? <Actions footer={footer} /> : null}
          </Animated.View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  parent: { alignSelf: "flex-start", marginBottom: space.sm },
  canvas: { flex: 1, flexDirection: "row", backgroundColor: colors.canvas },
  // Edge to edge, 24 inside at each side: its rows (Back to app among them) the column's width
  // less 48 (Settings 240 → 192).
  sidebar: {
    borderRightWidth: 1,
    paddingHorizontal: space.lg,
    gap: space.lg,
  },
  contextRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  contextLabel: { ...type.body, color: colors.content, flex: 1 },
  // Its destinations 8 apart; its caption as text, Regular 14/20. The chosen face as a row's.
  selectionFace: { position: "absolute", left: 0, right: 0, borderRadius: radius.sm },
  navGroup: { gap: space.xs },
  navCaption: { ...type.body, color: colors.textSecondary },
  navRow: {
    minHeight: size.control,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "transparent",
  },
  navCurrent: { backgroundColor: colors.selected },
  navNumber: { ...type.caption, color: colors.textSecondary },
  navLabel: { ...type.reading, color: colors.content, flex: 1 },
  exitLabel: { ...type.body, color: colors.content, flex: 1 },
  navDim: { color: colors.textSecondary },
  navNote: { ...type.caption, color: colors.textSecondary, marginTop: space.xs },
  mainColumn: { flex: 1, minWidth: 0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingBottom: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.navigationEdge,
  },
  headerCompact: { paddingHorizontal: space.sm },
  location: { flex: 1, minWidth: 0, gap: 2 },
  // Figma Settings / Compact header: a phone 80 high (12 and 16 at the sides), a tablet 72 (24).
  compactHeader: { flexDirection: "row", alignItems: "center", columnGap: space.sm, paddingBottom: space.sm },
  compactHeaderPhone: { minHeight: 80, paddingLeft: space.sm, paddingRight: space.md },
  compactHeaderTablet: { minHeight: 72, paddingHorizontal: space.lg },
  // The right's width is worked out (CompactHeader); short of room for all three, the left gives
  // way, down to its pill's least width (a long name shortened on its line, said whole), and the
  // middle wraps its words.
  compactLeftPhone: { flexShrink: 3, minWidth: LEFT_MIN, alignItems: "flex-start" },
  compactLeftTablet: { flexShrink: 3, maxWidth: 412, minWidth: 0 },
  compactMiddle: { flexGrow: 1, flexShrink: 1, minWidth: 0, alignItems: "center" },
  compactRight: { flexShrink: 0, alignItems: "flex-end" },
  measure: { position: "absolute", top: 0, left: 0, width: 0, height: 0, overflow: "hidden", opacity: 0 },
  measureRoom: { position: "absolute", top: 0, left: 0, width: 10_000, alignItems: "flex-start" },
  compactTitle: { ...type.body, color: colors.textSecondary },
  locationTitle: { ...type.body, color: colors.content },
  // Each page above a target of its own, 8 inside at each side (Hierarchy crumb): the path set back
  // by as much, so that its first word starts where the subtitle does.
  crumbs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.xxs },
  crumbsSetBack: { marginLeft: -space.xs },
  current: { flexShrink: 1 },
  separator: { ...type.body, color: colors.textSecondary },
  locationSubtitle: { ...type.caption, color: colors.textSecondary },
  headerActions: { flexDirection: "row", alignItems: "center", gap: space.xs },
  scroll: { flex: 1 },
  scrollContent: { alignItems: "center", flexGrow: 1 },
  // As wide as the layout lets it (`Layout.content`), centred.
  content: { width: "100%" },
  // Compact / Directory, Previous and Back to app: overlay glass, 44 high, round ends.
  directory: { minHeight: size.control, maxWidth: "100%", flexShrink: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: space.xs, paddingVertical: space.xxs, borderRadius: 22, borderWidth: 1 },
  directoryText: { ...type.groupTitle, color: colors.text, textAlign: "center", flexShrink: 1 },
  previous: { minHeight: size.control, minWidth: 84, maxWidth: "100%", flexShrink: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingHorizontal: space.xs, borderRadius: 22, borderWidth: 1 },
  previousText: { ...type.labelMedium, color: colors.text, maxWidth: LABEL_MAX.phone.previous, flexShrink: 1 },
  exit: { width: size.control, height: size.control, alignItems: "center", justifyContent: "center", borderRadius: 22, borderWidth: 1 },
  // Hovered, the lighter face; pressed, the same face with the stronger edge (never dimmed).
  menuHovered: { backgroundColor: colors.actionHover },
  menuPressed: { backgroundColor: colors.actionHover, borderColor: feedback.pressedEdge },
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.scrim },
  popover: { position: "absolute", width: MENU_WIDTH, maxWidth: "90%", padding: space.xs, borderRadius: radius.lg, borderWidth: 1, gap: space.xxs },
  menuCaption: { ...type.caption, color: colors.textSecondary, paddingHorizontal: space.sm, paddingVertical: space.xs },
  menuItem: { minHeight: size.control, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.sm, borderRadius: radius.sm },
  menuCurrent: { ...type.caption, color: colors.textSecondary },
  actions: { gap: space.sm, marginTop: space.sm },
  actionsStatus: { ...type.caption, color: colors.textSecondary },
  // A phone's: one column, each action the column's width, 12 apart.
  actionsColumn: { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch", gap: space.sm },
  // Wider: one row from the start, a hairline above and 16 above the buttons, wrapping, 12 apart.
  actionsRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "flex-start", gap: space.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.md },
  actionMain: { minWidth: 160, flexShrink: 0, maxWidth: "100%" },
  actionOther: { minWidth: 128, flexShrink: 0, maxWidth: "100%" },
});
