/**
 * The frame every page sits in (Figma App / Shell): on a laptop or larger, a navigation column
 * (where the page is, back or close, and the section's numbered pages); a header naming the page
 * and what it manages, with Interaction, Workbench and Settings; the page itself, scrolling; and
 * a footer of actions that stays outside the scroll. On a tablet or a phone the column's pages
 * become a row under the header. Safe areas are kept clear, and the order of focus is the order
 * read: navigation, header, page, footer.
 *
 * Settings has a frame of its own (Figma Settings / Host overview, 3914:13841 and its sizes):
 * Back to app leaves Settings for the page it was opened from (the column's first row; at the
 * header's end without the column), and the header is the page's path, each page above it a link
 * to it (on a phone, only the one just above). Leaving Settings, going up to a page above, closing
 * a flow and cancelling are four things: no page has a back or close of its own besides.
 */
import { Fragment, type ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useText } from "../../i18n";
import { colors, radius, size, space, type } from "../../theme";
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
  readonly nav?: { readonly caption: string; readonly items: readonly NavItem[]; readonly note?: string };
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
            const content = (
              <>
                <Text style={styles.navNumber}>{number(index)}</Text>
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

/** The section's pages as a row (tablet, phone). */
function SectionRow({ nav }: { readonly nav: NonNullable<ShellProps["nav"]> }) {
  const t = useText();
  return (
    <View style={styles.sectionRow} accessibilityLabel={nav.caption}>
      {nav.items.map((item, index) =>
        item.onPress === null ? (
          <View key={item.key} style={[styles.chip, item.current && styles.navCurrent]} accessible accessibilityLabel={item.current ? t.shell.currentStep(item.label) : item.label}>
            <Text style={[styles.chipText, !item.current && styles.navDim]}>{`${number(index)} ${item.label}`}</Text>
          </View>
        ) : (
          <PressableCard key={item.key} label={item.label} hint={item.current ? t.shell.shownPage : undefined} onPress={item.onPress} style={[styles.chip, item.current && styles.navCurrent]}>
            <Text style={styles.chipText}>{`${number(index)} ${item.label}`}</Text>
          </PressableCard>
        ),
      )}
    </View>
  );
}

/** Settings' header: the page's path, its pages above as links; on a phone, the one just above.
 * Without the navigation column, Back to app at its end. */
function SettingsHeader({ location, trail, exit, showExit }: Pick<ShellProps, "location" | "exit"> & { readonly trail: readonly Crumb[]; readonly showExit: boolean }) {
  const { compact, gutter, sidebar } = useLayout();
  const insets = useSafeAreaInsets();
  const t = useText();
  const parent = trail.at(-1);
  // Without the column, the path starts where the page does (Figma 3914:14219).
  return (
    <View style={[styles.header, { paddingTop: insets.top + space.sm, paddingHorizontal: sidebar === null ? gutter : space.md }]}>
      {compact ? (
        <View style={styles.location}>
          {parent !== undefined ? (
            <View style={styles.crumbs}>
              <TextLink label={parent.label} icon="back" strong flush hint={t.shell.up} onPress={parent.onPress} />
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
      {showExit && exit !== undefined ? <TextLink label={exit.label} strong onPress={exit.onPress} /> : null}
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

function Footer({ footer }: { readonly footer: NonNullable<ShellProps["footer"]> }) {
  const { compact, gutter, sidebar } = useLayout();
  const insets = useSafeAreaInsets();
  // Without the column, its actions keep the page's edges.
  return (
    <View style={[styles.footer, { paddingBottom: insets.bottom + space.sm, paddingHorizontal: sidebar === null ? gutter : space.lg }, compact && styles.footerCompact]}>
      {footer.status !== undefined ? (
        <Text style={[styles.footerStatus, compact && styles.footerStatusCompact]} accessibilityLiveRegion="polite">
          {footer.status}
        </Text>
      ) : (
        <View style={compact ? undefined : styles.spacer} />
      )}
      <View style={[styles.footerActions, compact && styles.footerActionsCompact]}>
        {footer.actions.map((action) => (
          <Button key={action.label} {...action} wide={compact} />
        ))}
      </View>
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
        <ScrollView style={styles.scroll} contentContainerStyle={[styles.scrollContent, { padding: layout.gutter }]} keyboardShouldPersistTaps="handled">
          <View style={styles.content}>
            {/* A phone shows a section's pages as a row; steps only shown (pairing's) it leaves out. */}
            {sidebar === null && nav !== undefined && !(layout.compact && nav.items.every((item) => item.onPress === null)) ? <SectionRow nav={nav} /> : null}
            {banner}
            {children}
          </View>
        </ScrollView>
        {footer !== undefined && footer.actions.length + (footer.status === undefined ? 0 : 1) > 0 ? <Footer footer={footer} /> : null}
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
  locationTitle: { ...type.labelMedium, color: colors.text },
  crumbs: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.xs },
  current: { flexShrink: 1 },
  separator: { ...type.labelMedium, color: colors.textSecondary },
  locationSubtitle: { ...type.caption, color: colors.textSecondary },
  headerActions: { flexDirection: "row", alignItems: "center", gap: space.xs },
  scroll: { flex: 1 },
  scrollContent: { alignItems: "center", flexGrow: 1 },
  content: { width: "100%", maxWidth: size.content },
  sectionRow: { flexDirection: "row", flexWrap: "wrap", gap: space.xs, marginBottom: space.lg },
  chip: {
    minHeight: size.control,
    paddingHorizontal: space.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: "center",
  },
  chipText: { ...type.labelSmall, color: colors.text },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingTop: space.sm,
    borderTopWidth: 1,
    borderTopColor: colors.navigationEdge,
    backgroundColor: colors.navigation,
  },
  footerCompact: { flexDirection: "column", alignItems: "stretch" },
  footerStatus: { ...type.caption, color: colors.textSecondary, flex: 1 },
  footerStatusCompact: { flex: 0 },
  spacer: { flex: 1 },
  footerActions: { flexDirection: "row", flexWrap: "wrap", gap: space.xs, justifyContent: "flex-end" },
  footerActionsCompact: { justifyContent: "flex-start" },
});
