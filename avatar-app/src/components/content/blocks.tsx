/**
 * What a page is made of (Figma App / Connection / Evidence): a heading, glass panels holding
 * fact cards and notes, side by side where there is room and in one column where there is not.
 * Text wraps, long addresses and keys break, and a state's color always stands beside its label.
 */
import { Children, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View, type TextStyle } from "react-native";

import { colors, fonts, materials, radius, space, stateColors, type, type StateTone } from "../../theme";
import { Button, type ButtonProps } from "../controls/inputs";
import { useLayout, useMaterial } from "../shell/layout";

/** One fact as a card shows it: what it is (and how fresh), what it says, and more lines. */
export interface FactModel {
  readonly caption: string;
  readonly title: string;
  readonly lines?: readonly string[];
  /** A runtime state, drawn as a dot beside the title (the title says it in words). */
  readonly tone?: StateTone;
  /** An identifier to compare or copy (a fingerprint, an address), in the code face. */
  readonly code?: string | null;
  readonly testID?: string;
}

/** A long address or key breaks anywhere rather than run off a narrow screen (Web). */
const BREAK = (Platform.OS === "web" ? { wordBreak: "break-word", overflowWrap: "anywhere" } : {}) as TextStyle;

/** The page's title and lead; `action`, the page's own action (Figma C04 Add Host), beside the
 * title while both fit and under it when they do not. */
export function PageHeading({ eyebrow, title, lead, action }: { readonly eyebrow?: string; readonly title: string; readonly lead?: string; readonly action?: ButtonProps }) {
  const { compact } = useLayout();
  return (
    <View style={styles.heading}>
      {eyebrow !== undefined ? <Text style={styles.eyebrow}>{eyebrow.toUpperCase()}</Text> : null}
      <View style={styles.headingRow}>
        {/* It grows with the system's text size as all text does (Figma's 200% specimens keep the
            size, 4987:24560): a long name wraps between words. */}
        <Text accessibilityRole="header" style={[compact ? type.headingMedium : type.headingLarge, styles.title, styles.titleText, BREAK]}>
          {title}
        </Text>
        {action !== undefined ? <Button {...action} /> : null}
      </View>
      {lead !== undefined ? <Text style={[styles.lead, BREAK]}>{lead}</Text> : null}
    </View>
  );
}

/** A glass panel: the evidence of one question, cards on one side and notes on the other; with
 * no card (a page that has only its note), the note takes the panel, never beside an empty half. */
export function Panel({ children, side }: { readonly children?: ReactNode; readonly side?: ReactNode }) {
  const { columns, compact } = useLayout();
  const surface = useMaterial("panel");
  if (Children.toArray(children).length === 0) {
    return side === undefined ? null : <View style={[styles.panel, surface, compact && styles.panelCompact]}>{side}</View>;
  }
  const wide = columns === 2 && side !== undefined;
  return (
    <View style={[styles.panel, surface, compact && styles.panelCompact, wide && styles.panelWide]}>
      <View style={[styles.stack, wide && styles.main]}>{children}</View>
      {side !== undefined ? <View style={[styles.stack, wide && styles.side]}>{side}</View> : null}
    </View>
  );
}

/** Cards two by two where there is room; a card marked `full` takes the whole row. */
export function Grid({ children }: { readonly children: ReactNode }) {
  return <View style={styles.grid}>{children}</View>;
}

export function GridCell({ children, full = false }: { readonly children: ReactNode; readonly full?: boolean }) {
  const { columns } = useLayout();
  return <View style={columns === 2 && !full ? styles.half : styles.whole}>{children}</View>;
}

export function StateDot({ tone }: { readonly tone: StateTone }) {
  return <View style={[styles.dot, { backgroundColor: stateColors[tone] }]} accessible={false} />;
}

/** How far work with a known total has come (Setup's check): a track filled to `completed` of
 * `total`, said as a progress bar with its value; only for a total that is known, never to show
 * time passing. */
export function ProgressBar({ completed, total, label }: { readonly completed: number; readonly total: number; readonly label: string }) {
  const share = total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: total, now: completed }} style={styles.progressTrack}>
      <View style={[styles.progressFill, { width: `${share * 100}%` }]} />
    </View>
  );
}

/** A runtime state: its color and its name, together. */
export function StateLabel({ tone, label }: { readonly tone: StateTone; readonly label: string }) {
  return (
    <View style={styles.stateLabel}>
      <StateDot tone={tone} />
      <Text style={styles.stateText}>{label}</Text>
    </View>
  );
}

export function FactCard({ fact, outlined = false }: { readonly fact: FactModel; readonly outlined?: boolean }) {
  return (
    <View testID={fact.testID} style={[styles.card, outlined && styles.outlined]}>
      <Text style={styles.caption}>{fact.caption}</Text>
      <View style={styles.titleRow}>
        {fact.tone !== undefined ? <StateDot tone={fact.tone} /> : null}
        <Text style={[styles.cardTitle, BREAK]}>{fact.title}</Text>
      </View>
      {fact.code ? (
        <Text selectable style={[styles.code, BREAK]}>
          {fact.code}
        </Text>
      ) : null}
      {(fact.lines ?? []).map((line, index) => (
        <Text key={index} style={[styles.body, BREAK]}>
          {line}
        </Text>
      ))}
    </View>
  );
}

/** A note beside the cards: advice or a boundary, never a fact read from the Host. */
export function Note({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <View style={styles.note}>
      <Text style={[type.readingMedium, styles.text, BREAK]}>{title}</Text>
      {typeof children === "string" ? <Text style={[styles.body, BREAK]}>{children}</Text> : children}
    </View>
  );
}

export function Body({ children, code = false }: { readonly children: ReactNode; readonly code?: boolean }) {
  return (
    <Text selectable={code} style={[code ? styles.code : styles.body, BREAK]}>
      {children}
    </Text>
  );
}

/** A heading between groups of cards. */
export function SectionCaption({ children }: { readonly children: string }) {
  return (
    <Text accessibilityRole="header" style={styles.eyebrow}>
      {children.toUpperCase()}
    </Text>
  );
}

/** A notice above the page: something under way elsewhere that this page does not show. */
export function Notice({ children }: { readonly children: string }) {
  return (
    <View style={styles.notice} accessibilityRole="alert">
      <Text style={[styles.body, styles.text, BREAK]}>{children}</Text>
    </View>
  );
}

/** Buttons in a row, wrapping onto more rows where there is no room. */
export function ButtonRow({ children }: { readonly children: ReactNode }) {
  return <View style={styles.buttons}>{children}</View>;
}

/** A six-digit comparison code (Figma Verification / code, KW and P3): the code alone, large and
 * centred on its own opaque panel, said with what it is; `pending` in its place while it is not
 * known yet. Compared on both devices, never typed. */
export function ComparisonCode({ caption, code, pending = "" }: { readonly caption: string; readonly code: string | null; readonly pending?: string }) {
  const shown = code === null ? pending : `${code.slice(0, 3)} ${code.slice(3)}`;
  return (
    <View style={styles.comparison} accessible accessibilityLabel={`${caption}, ${shown}`}>
      <Text selectable style={code === null ? styles.comparisonPending : styles.comparisonCode}>
        {shown}
      </Text>
    </View>
  );
}

/** A group's own actions, under its rows (Setup's credentials step): on a phone one under
 * another, each the whole width; wider, in a row, the main action at least 160 wide and the others
 * 128, each growing with its label, wrapping, 12 apart. In the order given. */
export function GroupActions({ actions }: { readonly actions: readonly ButtonProps[] }) {
  const { compact } = useLayout();
  return (
    <View testID="group-actions" style={compact ? styles.groupColumn : styles.groupRow}>
      {actions.map((action) =>
        compact ? (
          <Button key={action.label} {...action} />
        ) : (
          <View key={action.label} style={action.primary === true ? styles.groupMain : styles.groupOther}>
            <Button {...action} />
          </View>
        ),
      )}
    </View>
  );
}

/** Buttons one above another (Figma Actions): each the column's width, at most 360, 12 apart. */
export function ButtonColumn({ children }: { readonly children: ReactNode }) {
  return <View style={styles.column}>{children}</View>;
}

const styles = StyleSheet.create({
  progressTrack: { height: 6, borderRadius: radius.full, backgroundColor: colors.border, overflow: "hidden" },
  progressFill: { height: 6, borderRadius: radius.full, backgroundColor: colors.progress },
  heading: { gap: space.sm, marginBottom: space.lg },
  // Figma Verification / code: its own opaque panel, rounded 16, 20 above and below, centred.
  comparison: { backgroundColor: materials.opaque, borderRadius: radius.lg, paddingVertical: 20, paddingHorizontal: space.md, alignItems: "center" },
  comparisonCode: { fontFamily: fonts.semibold, fontSize: 32, lineHeight: 40, letterSpacing: 0.96, color: colors.text, textAlign: "center" },
  comparisonPending: { ...type.reading, color: colors.text, textAlign: "center" },
  eyebrow: { ...type.overline, color: colors.textSecondary },
  title: { color: colors.text },
  headingRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: space.md, rowGap: space.sm },
  titleText: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 },
  lead: { ...type.reading, color: colors.textSecondary },
  text: { color: colors.text },
  panel: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.lg,
    gap: space.lg,
    marginBottom: space.md,
  },
  panelCompact: { padding: space.md },
  panelWide: { flexDirection: "row", alignItems: "flex-start" },
  stack: { gap: space.sm },
  main: { flex: 3, minWidth: 0 },
  side: { flex: 2, minWidth: 0, gap: space.lg },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -space.xs },
  half: { width: "50%", paddingHorizontal: space.xs, paddingBottom: space.md },
  whole: { width: "100%", paddingHorizontal: space.xs, paddingBottom: space.md },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.xs,
    flexGrow: 1,
  },
  outlined: { borderWidth: 1, borderColor: colors.glassEdge },
  caption: { ...type.caption, color: colors.textSecondary },
  titleRow: { flexDirection: "row", alignItems: "center", gap: space.xs },
  cardTitle: { ...type.reading, color: colors.text, flexShrink: 1 },
  body: { ...type.body, color: colors.textSecondary },
  code: { ...type.codeSmall, color: colors.text },
  note: { gap: space.xs },
  dot: { width: 8, height: 8, borderRadius: radius.full },
  stateLabel: { flexDirection: "row", alignItems: "center", gap: space.xs },
  stateText: { ...type.labelSmall, color: colors.text },
  notice: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accent,
    padding: space.md,
    marginBottom: space.md,
  },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: space.xs },
  column: { width: "100%", maxWidth: 360, gap: space.sm },
  groupColumn: { flexDirection: "column", alignItems: "stretch", gap: space.sm },
  groupRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap: space.sm },
  groupMain: { minWidth: 160, flexShrink: 0, maxWidth: "100%" },
  groupOther: { minWidth: 128, flexShrink: 0, maxWidth: "100%" },
});
