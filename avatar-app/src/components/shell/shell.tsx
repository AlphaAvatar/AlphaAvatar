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
import { Fragment, useRef, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useText } from "../../i18n";
import { colors, radius, size, space, type } from "../../theme";
import { Icon } from "../controls/icons";
import { Button, IconButton, PressableCard, TextLink, type ButtonProps } from "../controls/inputs";
import { useLayout } from "./layout";
import { paths, useNavigate } from "./navigation";

/** `host_window`: the Host's own local authorization window (Figma O30–O37, O50, O51), inside
 * the Host's application: none of the App's sections or navigation, a Close of its own. */
export type Section = "interaction" | "workbench" | "settings" | "onboarding" | "host_window";

export interface NavItem {
  readonly key: string;
  readonly label: string;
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

function number(index: number): string {
  return String(index + 1).padStart(2, "0");
}

function Sidebar({ width, leave, exit, nav }: { readonly width: number } & Pick<ShellProps, "leave" | "exit" | "nav">) {
  const insets = useSafeAreaInsets();
  const t = useText();
  return (
    <View style={[styles.sidebar, { width, paddingTop: insets.top + space.md, paddingBottom: insets.bottom + space.md }]}>
      {exit !== undefined ? (
        <View style={styles.contextRow}>
          <TextLink label={exit.label} icon="back" strong onPress={exit.onPress} />
        </View>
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
          <Text style={styles.navCaption}>{nav.caption.toUpperCase()}</Text>
          {nav.items.map((item, index) => {
            // Steps are numbered (their order is the point); a section's functions are not.
            const content = (
              <>
                {item.onPress === null ? <Text style={styles.navNumber}>{number(index)}</Text> : null}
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
              <PressableCard
                key={item.key}
                label={item.label}
                hint={item.current ? t.shell.shownPage : undefined}
                onPress={item.onPress}
                style={[styles.navRow, item.current && styles.navCurrent]}
              >
                {content}
              </PressableCard>
            );
          })}
          {nav.note !== undefined ? <Text style={styles.navNote}>{nav.note}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * A section's functions without the column (Figma App / Settings / Section menu): the one shown,
 * as a button opening them all, the current one said; on a tablet a drawer at the window's edge,
 * on a phone a menu under the button. Choosing one goes there in this one's place (nothing
 * stacks, no flow is left); the current one, the scrim or Escape only closes it.
 */
function SectionMenu({ nav }: { readonly nav: NonNullable<ShellProps["nav"]> }) {
  const { compact } = useLayout();
  const insets = useSafeAreaInsets();
  const t = useText();
  const [open, setOpen] = useState(false);
  const [below, setBelow] = useState<number | null>(null);
  // A host view, as far as measuring it goes.
  const button = useRef<{ measureInWindow?: (done: (x: number, y: number, width: number, height: number) => void) => void } | null>(null);
  // The function shown; none listed (one this device may not use): the page as named, or the
  // menu's neutral name. Never another function's, which would say the wrong page is shown.
  const current = nav.items.find((item) => item.current);
  const label = current?.label ?? nav.shown ?? t.shell.pages;
  const show = (): void => {
    // A phone's menu opens under the button, wherever the page has scrolled it.
    button.current?.measureInWindow?.((_x, y, _width, height) => setBelow(y + height + space.xxs));
    setOpen(true);
  };
  const scope = nav.scope ?? nav.caption;
  return (
    <View style={styles.menuAnchor}>
      <Pressable
        ref={button as never}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t.shell.sectionMenu(scope)}
        aria-expanded={open}
        onPress={show}
        style={({ pressed }) => [styles.menuButton, pressed && styles.menuPressed]}
      >
        <Text style={styles.menuButtonText}>{label}</Text>
        <Icon name="back" style={styles.chevronDown} />
      </Pressable>
      <Modal visible={open} transparent animationType="none" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.scrim} accessibilityRole="button" accessibilityLabel={t.shell.closeMenu} onPress={() => setOpen(false)} />
        <View
          style={compact ? [styles.popover, { top: below ?? insets.top + 112 }] : [styles.drawer, { paddingTop: insets.top + space.md, paddingBottom: insets.bottom + space.md }]}
          accessibilityRole="menu"
          accessibilityLabel={scope}
        >
          <Text style={styles.menuCaption} numberOfLines={2}>
            {scope}
          </Text>
          {nav.items.map((item) => (
            <Pressable
              key={item.key}
              accessibilityRole="menuitem"
              accessibilityLabel={item.label}
              accessibilityHint={item.current ? t.shell.shownPage : undefined}
              accessibilityState={{ selected: item.current }}
              onPress={() => {
                setOpen(false);
                if (!item.current) item.onPress?.();
              }}
              style={({ pressed }) => [styles.menuItem, item.current && styles.navCurrent, pressed && styles.menuPressed]}
            >
              <Text style={styles.navLabel}>{item.label}</Text>
              {item.current ? <Text style={styles.menuCurrent}>{t.shell.current}</Text> : null}
            </Pressable>
          ))}
        </View>
      </Modal>
    </View>
  );
}

/** Settings' header: the page's path, its pages above as links; on a phone, the one just above.
 * Without the navigation column, Back to app at its end. */
function SettingsHeader({ location, trail, exit, showExit }: Pick<ShellProps, "location" | "exit"> & { readonly trail: readonly Crumb[]; readonly showExit: boolean }) {
  const { compact, gutter, sidebar } = useLayout();
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const t = useText();
  const parent = trail.at(-1);
  // Without the column, the path starts where the page does (Figma 3390:55299). On a phone,
  // Settings itself has no page above: Back to app stands first, and its title is the page's own
  // heading (Figma 3390:56845).
  if (compact && parent === undefined && exit !== undefined) {
    return (
      <View style={[styles.header, { paddingTop: insets.top + space.sm, paddingHorizontal: gutter }]}>
        <View style={styles.crumbs}>
          <TextLink label={exit.label} icon="back" strong pill onPress={exit.onPress} />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.header, { paddingTop: insets.top + space.sm, paddingHorizontal: sidebar === null ? gutter : space.md }, compact && styles.headerWrap]}>
      {compact ? (
        // The page above and Back to app side by side while the page above keeps room for a
        // word of its name at this text size (a long name wraps in its two lines); else Back to
        // app goes under it, whole: no label squeezed until a word breaks.
        <View style={[styles.locationCompact, { flexBasis: 140 * Math.max(1, fontScale) }]}>
          {parent !== undefined ? (
            <View style={styles.crumbs}>
              <TextLink label={parent.label} icon="back" strong pill hint={t.shell.up} onPress={parent.onPress} />
            </View>
          ) : (
            <Text accessibilityRole="header" style={styles.locationTitle} numberOfLines={2}>
              {location.title}
            </Text>
          )}
        </View>
      ) : (
        <View style={styles.location}>
          {/* One gap between every page and separator, the page shown included: no padding of
              their own, so the first starts where the subtitle does. */}
          <View style={styles.crumbs}>
            {trail.map((crumb, index) => (
              <Fragment key={index}>
                <TextLink label={crumb.label} hint={t.shell.up} flush onPress={crumb.onPress} />
                <Text style={styles.separator} accessibilityElementsHidden importantForAccessibility="no">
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
      )}
      {showExit && exit !== undefined ? <TextLink label={exit.label} strong pill={compact} onPress={exit.onPress} /> : null}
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

/** A page's actions, after its content (Figma "Actions / After content"): from the text's edge in
 * the order given (the main one last); on a phone one under another, each the column's width and
 * the main one first (P03 4516:96418, H00 4761:21111, S04 5093:10566), never squeezed side by side
 * until labels break inside words. Other paths a page offers in its body (Settings' two, S00)
 * are the page's own buttons, not these. */
function Actions({ footer }: { readonly footer: NonNullable<ShellProps["footer"]> }) {
  const { compact } = useLayout();
  const stacked = compact;
  const actions = stacked ? [...footer.actions.filter((action) => action.primary), ...footer.actions.filter((action) => !action.primary)] : footer.actions;
  return (
    <View style={styles.actions}>
      {footer.status !== undefined ? (
        <Text style={styles.actionsStatus} accessibilityLiveRegion="polite">
          {footer.status}
        </Text>
      ) : null}
      {actions.length > 0 ? (
        <View style={[styles.actionsRow, stacked && styles.actionsColumn]}>
          {actions.map((action) => (
            <Button key={action.label} {...action} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function Shell({ section, location, leave, trail, exit, nav, footer, close, banner, children }: ShellProps) {
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  // The Host window has no navigation column at any size.
  const sidebar = section === "host_window" ? null : layout.sidebar;
  return (
    <View style={styles.canvas}>
      {sidebar !== null ? <Sidebar width={sidebar} leave={leave} exit={exit} nav={nav} /> : null}
      <View style={[styles.mainColumn, { paddingLeft: sidebar === null ? insets.left : 0, paddingRight: insets.right }]}>
        {trail !== undefined ? (
          <SettingsHeader location={location} trail={trail} exit={exit} showExit={sidebar === null} />
        ) : (
          <Header section={section} location={location} leave={leave} close={close} showLeave={sidebar === null} />
        )}
        <ScrollView style={styles.scroll} contentContainerStyle={[styles.scrollContent, { padding: layout.gutter, paddingBottom: layout.gutter + insets.bottom }]} keyboardShouldPersistTaps="handled">
          <View style={styles.content}>
            {/* A phone shows a section's pages as a row; steps only shown (pairing's) it leaves out. */}
            {/* Without the column: a section's functions behind a menu (none on Settings itself,
                whose body lists them); a flow's steps, only shown, are left out (Figma D00's tablet). */}
            {sidebar === null && nav !== undefined && nav.menu !== false && nav.items.some((item) => item.onPress !== null) ? <SectionMenu nav={nav} /> : null}
            {banner}
            {children}
            {footer !== undefined && footer.actions.length + (footer.status === undefined ? 0 : 1) > 0 ? <Actions footer={footer} /> : null}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: { flex: 1, flexDirection: "row", backgroundColor: colors.canvas },
  sidebar: {
    backgroundColor: colors.navigation,
    borderRightWidth: 1,
    borderRightColor: colors.navigationEdge,
    paddingHorizontal: space.md,
    gap: space.lg,
  },
  contextRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  contextLabel: { ...type.labelMedium, color: colors.text, flex: 1 },
  navGroup: { gap: space.xxs },
  navCaption: { ...type.overline, color: colors.textSecondary, marginBottom: space.xs },
  navRow: {
    minHeight: size.control,
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
  },
  navCurrent: { backgroundColor: colors.selected },
  navNumber: { ...type.caption, color: colors.textSecondary },
  navLabel: { ...type.labelMedium, color: colors.text, flex: 1 },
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
  headerWrap: { flexWrap: "wrap", rowGap: space.xs, justifyContent: "space-between" },
  locationCompact: { flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 2 },
  locationTitle: { ...type.labelMedium, color: colors.text },
  crumbs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.xs },
  current: { flexShrink: 1 },
  separator: { ...type.labelMedium, color: colors.textSecondary },
  locationSubtitle: { ...type.caption, color: colors.textSecondary },
  headerActions: { flexDirection: "row", alignItems: "center", gap: space.xs },
  scroll: { flex: 1 },
  scrollContent: { alignItems: "center", flexGrow: 1 },
  content: { width: "100%", maxWidth: size.content },
  menuAnchor: { alignItems: "flex-start", marginBottom: space.lg },
  menuButton: {
    minHeight: size.control,
    flexDirection: "row",
    alignItems: "center",
    gap: space.xs,
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.action,
  },
  menuButtonText: { ...type.labelMedium, color: colors.text },
  menuPressed: { opacity: 0.8 },
  chevronDown: { transform: [{ rotate: "-90deg" }] },
  scrim: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.scrim },
  drawer: { position: "absolute", left: 0, top: 0, bottom: 0, width: 288, maxWidth: "85%", backgroundColor: colors.canvas, borderRightWidth: 1, borderRightColor: colors.navigationEdge, paddingHorizontal: space.md, gap: space.xxs },
  popover: { position: "absolute", left: space.md, width: 288, maxWidth: "90%", padding: space.xs, borderRadius: radius.md, borderWidth: 1, borderColor: colors.glassEdge, backgroundColor: colors.canvas, gap: space.xxs },
  menuCaption: { ...type.caption, color: colors.textSecondary, paddingHorizontal: space.sm, paddingVertical: space.xs },
  menuItem: { minHeight: size.control, flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.sm, borderRadius: radius.sm },
  menuCurrent: { ...type.caption, color: colors.textSecondary },
  actions: { gap: space.sm, marginTop: space.sm },
  actionsStatus: { ...type.caption, color: colors.textSecondary },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: space.xs, justifyContent: "flex-start" },
  // One column, each action its width (wrapping would size them all to the widest).
  actionsColumn: { flexDirection: "column", flexWrap: "nowrap", alignItems: "stretch" },
});
