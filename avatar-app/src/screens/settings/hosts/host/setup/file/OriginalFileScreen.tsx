/**
 * A configuration file's own text (Setup · Original file): as the Host shows it, credentials
 * masked, the lines a check located shown apart; edited and saved over the revision read, only
 * where the Host says the text shown is the file's (`editable`). One holding a credential's value
 * is said so, with where to repair it (the form, the credential stored, or the file on the Host),
 * never saved from what was shown, nor said to keep the configuration from starting.
 */
import { StyleSheet, Text, View } from "react-native";

import { Body, FactCard, Notice, PageHeading } from "../../../../../../components/content/blocks";
import { Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { useText } from "../../../../../../i18n";
import type { OriginalFileState } from "../../../../../../services/hosts/host/setup/file/original-file";
import { colors, space, type } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";

export interface OriginalFileProps extends HostPageProps {
  /** The file, as the API names it (`profiles/…`, `bundles/…`). */
  readonly name: string;
  /** The line a check located (null: none). */
  readonly line: number | null;
  readonly state: OriginalFileState;
  readonly onEdit: (text: string) => void;
  readonly onSave: () => void;
  readonly onRead: () => void;
  readonly onCheckAsked: () => void;
  readonly onDone: () => void;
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
  const t = useText().editing;
  const { state, name, line } = props;
  const asked = state.asked;
  const read = state.read;
  const shell = (content: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={props.entry} page="setup" inner={name} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={styles.stack}>
        <PageHeading title={t.originalTitle} lead={t.originalLead} />
        {content}
      </View>
    </HostShell>
  );

  if (asked.step !== "idle") {
    const lines =
      asked.step === "unknown"
        ? [t.notKnown[asked.why], asked.final ? t.stopTrackingLine : t.unclearLine]
        : asked.step === "ended"
          ? [asked.operation?.state === "succeeded" ? t.writtenTitle : (asked.operation?.error?.message ?? asked.summary?.error?.message ?? asked.operation?.state ?? "")]
          : asked.step === "refused"
            ? [asked.code === "unsaved" ? t.unsaved : t.refusedAsked(asked.code)]
            : asked.step === "storage"
              ? [t.storage]
              : [t.readLine];
    const title = asked.step === "ended" && asked.operation?.state === "succeeded" ? t.writtenTitle : asked.step === "accepted" || asked.step === "sending" ? t.savingTitle : asked.step === "unknown" ? t.unclearTitle : asked.step === "ended" || asked.step === "refused" ? t.failedTitle : t.readTitle;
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
  const text = state.edited ?? file.text;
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
  return shell(
    <View style={styles.stack}>
      <Text style={styles.note}>{t.fileRevision(file.revision)}</Text>
      {located}
      <Field label={t.originalText} value={text} multiline onChange={props.onEdit} />
    </View>,
    [{ label: t.saveText, primary: true, disabled: state.edited === null, onPress: props.onSave }, { label: t.backToEditing, onPress: props.onBack }],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  note: { ...type.body, color: colors.textSecondary },
});
