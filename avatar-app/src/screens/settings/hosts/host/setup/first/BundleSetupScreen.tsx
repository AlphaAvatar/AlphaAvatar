/**
 * A configuration set up from the App (Setup · first use: B0, BName, BCheck, BUnknown, BDefault,
 * REnabled): created with its name and Avatar ID, installing and starting nothing; its features,
 * installation, models and credentials on their own pages; then checked as saved and, only once
 * the check passed, made the default, each step confirmed apart. A result not known is read from
 * the Host before anything is asked again; nothing is repeated on its own.
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { FactCard, PageHeading } from "../../../../../../components/content/blocks";
import { Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import type { BundleSetupState } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";

/** A bundle's name as the Host takes one. */
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

export interface BundleSetupProps extends HostPageProps {
  readonly state: BundleSetupState;
  /** Whether the Host reports a restart needed to use what was installed (null: not read). */
  readonly restartNeeded: boolean | null;
  readonly onCreate: (name: string, avatarId: string) => void;
  readonly onRecheck: () => void;
  readonly onEdit: (bundle: string) => void;
  readonly onCredentials: (bundle: string) => void;
  readonly onCheck: () => void;
  readonly onCheckAsked: () => void;
  readonly onEnable: () => void;
  readonly onRestart: () => void;
  readonly onAvatar: () => void;
  readonly onBack: () => void;
}

export function BundleSetupScreen(props: BundleSetupProps) {
  const t = useText().first;
  const { entry, state } = props;
  const host = entry.name;
  const [name, setName] = useState("");
  const [avatarId, setAvatarId] = useState<string | null>(null);
  const back: ButtonProps = { label: t.backToSetup, onPress: props.onBack };
  const later: ButtonProps = { label: t.leave, onPress: props.onBack };

  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[]) => (
    <HostShell entry={entry} page="setup" inner={t.title} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={styles.stack}>
        <PageHeading title={title} lead={t.context(host)} />
        {body}
      </View>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[]) => <FactCard outlined fact={{ caption: host, title, lines: [...lines] }} />;

  const creation = state.creation;
  if (creation.state === "creating") return shell(t.creating, fact(t.creating, [t.createLine]), [back]);
  if (creation.state === "taken") {
    return shell(t.takenTitle, fact(t.takenTitle, [t.taken(creation.name, creation.free), t.nameNote, t.takenLine]), [
      { label: t.createFree(creation.free), primary: true, onPress: () => props.onCreate(creation.free, avatarId === null || avatarId === creation.name ? creation.free : avatarId) },
      { label: t.openSaved, onPress: () => props.onEdit(creation.name) },
    ]);
  }
  if (creation.state === "refused") return shell(t.refusedTitle, fact(t.refusedTitle, [creation.message]), [back]);
  if (creation.state === "unknown") return shell(t.unknownTitle, fact(t.unknownTitle, [t.unknownLine]), [{ label: t.checkStatus, primary: true, onPress: props.onRecheck }, back]);
  if (creation.state === "none") {
    const id = avatarId ?? name;
    const valid = NAME.test(name) && id.trim() !== "";
    return shell(
      t.title,
      <View style={styles.stack}>
        <Field label={t.name} value={name} note={t.nameNote} problem={name === "" || NAME.test(name) ? null : t.nameNote} onChange={setName} />
        <Field label={t.avatarId} value={id} note={t.avatarIdNote} onChange={setAvatarId} />
        <RowGroup>
          <InfoRow label={t.next} value={t.nextLine} />
          <InfoRow label={t.createLine} value="" />
        </RowGroup>
      </View>,
      [{ label: t.create, primary: true, disabled: !valid, onPress: () => props.onCreate(name, id) }, { label: t.notNow, onPress: props.onBack }],
    );
  }

  // Created: its own pages for the rest, then checked and enabled.
  const bundle = creation.name;
  const asked = state.asked;
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") {
    return shell(t.checkingTitle, fact(t.checkingTitle, [t.checkingLine]), [{ label: t.checkResult, primary: true, onPress: props.onCheckAsked }, later]);
  }
  if (asked.step === "unknown") return shell(t.pendingTitle, fact(t.pendingTitle, [t.pendingLine]), [{ label: t.checkStatus, primary: true, onPress: props.onCheckAsked }, back]);
  const check = state.check;
  if (check !== null && check.state === "refused") return shell(t.failedTitle, fact(t.failedTitle, [t.failedLine, ...(check.detail === null ? [] : [check.detail])]), [{ label: t.editSettings, primary: true, onPress: () => props.onEdit(bundle) }, back]);
  if (check !== null && check.state === "untold") return shell(t.untoldTitle, fact(t.untoldTitle, [t.untoldLine(check.detail)]), [{ label: t.checkAndEnable, primary: true, onPress: props.onCheck }, back]);
  const enabling = state.enabling;
  if (enabling.state === "setting") return shell(t.enableTitle, fact(t.enableTitle, [t.checkingLine]), [later]);
  if (enabling.state === "failed" || enabling.state === "unknown") {
    return shell(t.defaultFailedTitle(bundle), fact(t.defaultFailedTitle(bundle), [enabling.state === "failed" ? t.defaultFailedLine : t.defaultUnknownLine]), [{ label: t.setDefault, primary: true, onPress: props.onEnable }, { label: t.keepDefault, onPress: props.onBack }]);
  }
  if (enabling.state === "enabled") {
    if (props.restartNeeded) return shell(t.enabledTitle(bundle), fact(t.enabledTitle(bundle), [t.enabledLine, t.restartFirst]), [{ label: t.reviewRestart, primary: true, onPress: props.onRestart }, back]);
    return shell(t.enabledTitle(bundle), fact(t.enabledTitle(bundle), [t.enabledLine]), [{ label: t.startAvatar, primary: true, onPress: props.onAvatar }, back]);
  }
  return shell(
    t.createdTitle,
    <View style={styles.stack}>
      {fact(t.createdTitle, [t.createdLine(bundle)])}
      {fact(t.enableTitle, [t.enableLine(bundle)])}
    </View>,
    [
      { label: t.checkAndEnable, primary: true, onPress: props.onCheck },
      { label: t.chooseFeatures, onPress: () => props.onEdit(bundle) },
      { label: t.credentials, onPress: () => props.onCredentials(bundle) },
    ],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
