/**
 * A configuration file's own text (Setup · Original file): as the Host shows it, credentials
 * masked, the lines a check located shown apart; edited and saved over the revision read, only
 * where the Host says the text shown is the file's (`editable`). One holding a credential's value
 * is said so, with where to repair it (the form, the credential stored, or the file on the Host),
 * never saved from what was shown, nor said to keep the configuration from starting. A file saved
 * meanwhile is merged with the edit: what only one side changed is shown to check before saving,
 * each overlap the person's to decide; a write's end is said as the Host says it, whole or kept
 * without its result.
 */
import { StyleSheet, Text, View } from "react-native";

import { Body, ButtonRow, FactCard, Notice, PageHeading, Stack } from "../../../../../../components/content/blocks";
import { Button, Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { useText } from "../../../../../../i18n";
import { endedAs, useReconnect } from "../../../../../../services/react";
import type { OriginalFileState } from "../../../../../../services/hosts/host/setup/file/original-file";
import { colors, space, type } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import { trackedActivity, type HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";

export interface OriginalFileProps extends HostPageProps {
  /** The file, as the API names it (`profiles/…`, `bundles/…`). */
  readonly name: string;
  /** The line a check located (null: none). */
  readonly line: number | null;
  readonly state: OriginalFileState;
  readonly onEdit: (text: string) => void;
  /** Decide the overlap `index` with the text saved meanwhile. */
  readonly onDecide: (index: number, keep: "mine" | "theirs") => void;
  /** Let the edit go. */
  readonly onDiscard: () => void;
  readonly onSave: () => void;
  readonly onRead: () => void;
  readonly onCheckAsked: () => void;
  readonly onDone: () => void;
  /** The Host's connection checked again (a save refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  readonly onBack: () => void;
  /** The form of the bundle this file was opened from, to repair a setting there (none: opened
   * from no bundle). */
  readonly onForm: (() => void) | null;
}

/** Lines `line`±2 of `text`, numbered. */
function excerpt(text: string, line: number): string {
  const lines = text.split("\n");
  const from = Math.max(1, line - 2);
  const to = Math.min(lines.length, line + 2);
  return lines
    .slice(from - 1, to)
    .map((one, index) => `${String(from + index).padStart(4)}${from + index === line ? " ▶ " : "   "}${one}`)
    .join("\n");
}

export function OriginalFileScreen(props: OriginalFileProps) {
  const words = useText();
  const t = words.editing;
  const { state, name, line } = props;
  const asked = state.asked;
  const read = state.read;
  const end = endedAs(asked);
  // A save refused as the Host stopped or restarted: reconnecting to the same Host, then reviewed.
  const stopped = asked.step === "refused" && asked.code === "host_stopping";
  const reconnect = useReconnect(props.connection, props.onReconnect, stopped ? "write" : null);
  const shell = (content: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={props.entry} page="setup" inner={name} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <Stack>
        <PageHeading title={t.originalTitle} lead={t.originalLead} activity={trackedActivity(asked)} />
        {content}
      </Stack>
    </HostShell>
  );

  if (stopped) {
    // Nothing of it started, the text kept: reviewed here once the same Host is verified again.
    const shown = stoppedPage(reconnect.step, { host: props.entry.name, request: t.requestWrite(name), kept: t.keptText, next: t.nextWrite, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: props.onDone, onLater: props.onBack, t: words.stopping });
    return shell(<FactCard outlined fact={{ caption: name, title: shown.title, lines: [...shown.lines] }} />, shown.actions);
  }
  if (asked.step !== "idle") {
    const lines =
      asked.step === "unknown"
        ? [t.notKnown[asked.why], asked.final ? t.stopTrackingLine : t.unclearLine]
        : asked.step === "ended"
          ? [end === "succeeded" ? t.writtenLine : (asked.operation?.error?.code ?? asked.summary?.error?.code) === "revision_conflict" ? t.textConflictLine : end !== null && end in t.endedOther ? t.endedOther[end]! : t.failedLine(asked.operation?.error?.message ?? asked.summary?.error?.message ?? end ?? "")]
          : asked.step === "refused"
            ? [asked.code === "unsaved" ? t.unsaved : asked.code === "revision_conflict" ? t.textConflictLine : t.refusedAsked(asked.code)]
            : asked.step === "storage"
              ? [t.storage]
              : [t.readLine];
    const title = end === "succeeded" ? t.writtenTitle : end === "canceled" ? t.canceledTitle : end === "interrupted" ? t.interruptedTitle : asked.step === "accepted" || asked.step === "sending" ? t.savingTitle : asked.step === "unknown" ? t.unclearTitle : asked.step === "ended" || asked.step === "refused" ? t.failedTitle : t.readTitle;
    const actions: ButtonProps[] = [
      ...(asked.step === "unknown" || asked.step === "storage" || (asked.step === "accepted" && asked.stale) ? [{ label: t.checkStatus, primary: true, onPress: props.onCheckAsked }] : []),
      ...(asked.step === "unknown" && asked.final ? [{ label: t.stopTracking, onPress: props.onDone }] : []),
      ...(asked.step === "ended" || asked.step === "refused" ? [{ label: t.done, primary: true, onPress: props.onDone }] : []),
      { label: t.backToEditing, onPress: props.onBack },
    ];
    return shell(<FactCard outlined fact={{ caption: name, title, lines }} />, actions);
  }

  if (read.state !== "read") {
    const failed = read.state === "failed" ? read : null;
    const notYaml = failed?.code === "config_not_yaml";
    const at = (failed?.details as { readonly line?: number } | null)?.line ?? null;
    const lines = failed === null ? [t.readingLine] : notYaml ? [t.notYaml(at)] : [failed.message];
    return shell(<FactCard outlined fact={{ caption: name, title: failed === null ? t.reading : notYaml ? t.notEditable : failed.code, lines }} />, [
      ...(failed !== null ? [{ label: t.checkAgain, primary: true, onPress: props.onRead }] : []),
      { label: t.backToEditing, onPress: props.onBack },
    ]);
  }

  const file = read.file;
  const text = state.edited?.text ?? file.text;
  const merge = state.merge;
  if (merge !== null) {
    const overlaps = merge.chunks.flatMap((chunk, at) => (chunk.kind === "conflict" ? [{ chunk, at }] : []));
    return shell(
      <View style={styles.stack}>
        <Notice>{t.mergeTitle}</Notice>
        <Text style={styles.note}>{t.mergeLine}</Text>
        {overlaps.map(({ chunk, at }, which) => {
          const choice = merge.choices[which] ?? null;
          return (
            <View key={at} style={styles.stack}>
              <Text style={styles.label}>{t.overlap(which + 1, merge.choices.length)}</Text>
              <Text style={styles.note}>{choice === "mine" ? `${t.yours} · ${t.chosen}` : t.yours}</Text>
              <Body code>{chunk.mine.join("\n") || t.noLines}</Body>
              <Text style={styles.note}>{choice === "theirs" ? `${t.savedMeanwhile} · ${t.chosen}` : t.savedMeanwhile}</Text>
              <Body code>{chunk.theirs.join("\n") || t.noLines}</Body>
              <ButtonRow>
                <Button label={t.keepYours} onPress={() => props.onDecide(which, "mine")} />
                <Button label={t.keepSaved} onPress={() => props.onDecide(which, "theirs")} />
              </ButtonRow>
            </View>
          );
        })}
      </View>,
      [{ label: t.discardEdit, onPress: props.onDiscard }, { label: t.backToEditing, onPress: props.onBack }],
    );
  }
  const located = line !== null ? (
    <View style={styles.stack}>
      <Text style={styles.note}>{t.affected(String(line))}</Text>
      <Body code>{excerpt(text, line)}</Body>
    </View>
  ) : null;
  if (!file.editable) {
    // Shown masked: never saved from here; the repair is the form's, the credential's or the Host's.
    return shell(
      <View style={styles.stack}>
        <Notice>{`${t.notEditable} · ${file.problem ?? ""}`}</Notice>
        <Text style={styles.note}>{t.notEditableLine}</Text>
        {located}
        <Body code>{file.text}</Body>
      </View>,
      [...(props.onForm !== null ? [{ label: t.fixInForm, primary: true, onPress: props.onForm }] : []), { label: t.backToEditing, onPress: props.onBack }],
    );
  }
  const behind = state.edited !== null && state.edited.base.revision !== file.revision;
  return shell(
    <View style={styles.stack}>
      {state.kept === "unreadable" ? <Notice>{t.editUnreadable}</Notice> : null}
      {state.kept === "unwritable" ? <Notice>{t.editUnwritable}</Notice> : null}
      {state.merged ? <Notice>{t.mergedLine}</Notice> : null}
      {behind ? <Notice>{t.behindLine}</Notice> : null}
      <Text style={styles.note}>{t.fileRevision(state.edited?.base.revision ?? file.revision)}</Text>
      {located}
      <Field label={t.originalText} value={text} multiline onChange={props.onEdit} />
    </View>,
    [
      { label: t.saveText, primary: true, disabled: state.edited === null || behind, onPress: props.onSave },
      ...(state.edited !== null ? [{ label: t.discardEdit, onPress: props.onDiscard }] : []),
      { label: t.backToEditing, onPress: props.onBack },
    ],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  note: { ...type.body, color: colors.textSecondary },
  label: { ...type.labelMedium, color: colors.text },
});
