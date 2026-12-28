/**
 * A bundle's credentials on Setup's page (Setup · Credentials: K0, KAdd, KTyped, KEdit, KKeep,
 * KReplace, KDelete, KDone, KReplaced, KRemoved, KFail, KUnknown, KPending, KEnd, KStopped,
 * KRead, KReadFail, KCurrent, KEmpty, KConfirm and the summaries): each variable its parts read,
 * set or not and where from, never a value; a key added, replaced or removed on the chosen Host
 * only once the person confirms it, the shared use said first; a change whose result is not
 * known checked by its original request, never sent again, and, once no reading can tell, its
 * tracking stopped only as the person asks, the Host's current settings read before anything new.
 * Every way in comes here, so the earlier change is checked before any edit and again as one is
 * sent (nothing new is asked over it). A confirmation holds only for the key as it was read: read
 * again with another source or state, it is set aside, to be made again.
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { FactCard, Notice, PageHeading } from "../../../../../../components/content/blocks";
import { Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import { endedAs, writtenOf, type CredentialNeed, type HostCredentialsState } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import type { HostPageProps } from "../../page";

export interface CredentialsProps extends HostPageProps {
  readonly bundle: string;
  readonly state: HostCredentialsState;
  readonly onRead: () => void;
  readonly onWrite: (set: Readonly<Record<string, string>>, remove: readonly string[]) => void;
  readonly onCheck: () => void;
  readonly onDone: () => void;
  readonly onStop: () => void;
  /** Keep the key as the Host holds it now, after a change stopped unknown. */
  readonly onKeep: () => void;
  /** Go on with Setup: check the configuration, or back to Setup's page. */
  readonly onCheckSettings: () => void;
  readonly onBack: () => void;
}

/** What the person is doing on the page, before anything is sent: each over the key as it was
 * read then (`basis`, its source and state), the confirmation holding for that alone. */
type Step =
  | { readonly kind: "list" }
  | { readonly kind: "add" | "typed" | "manage" | "replace"; readonly name: string; readonly value: string; readonly basis: string }
  | { readonly kind: "kept" | "delete" | "confirm" | "current" | "empty"; readonly name: string; readonly basis: string };

/** A need's source and state as read: what a confirmation holds for. */
function basisOf(need: CredentialNeed | undefined): string {
  return need === undefined ? "gone" : `${need.source ?? ""}|${need.state}|${need.stored}`;
}

type Words = ReturnType<typeof useText>["keys"];

/** A need's state as the form read it: set (from where), missing, or optional. */
function stateOf(need: CredentialNeed, t: Words): string {
  if (need.state === "set") return need.stored ? t.set : t.setFrom(t.sources[need.source ?? ""] ?? need.source ?? "");
  return need.required ? t.missing : t.optional;
}

export function CredentialsScreen(props: CredentialsProps) {
  const t = useText().keys;
  const { entry, bundle, state } = props;
  const [chosen, setView] = useState<Step>({ kind: "list" });
  const host = entry.name;
  // Read again with the key's source or state changed: what was being confirmed is set aside.
  const read = state.read;
  const invalidated = chosen.kind !== "list" && read.state === "read" && basisOf(read.needs.find((one) => one.name === chosen.name)) !== chosen.basis;
  const view: Step = invalidated ? { kind: "list" } : chosen;
  const back: ButtonProps = { label: t.backToSetup, onPress: props.onBack };
  const toList = () => setView({ kind: "list" });

  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[], lead?: string) => (
    <HostShell entry={entry} page="setup" inner={t.title} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <View style={styles.stack}>
        <PageHeading title={title} lead={lead ?? t.context(host, bundle)} />
        {state.kept ? null : <Notice>{t.notKept}</Notice>}
        {body}
      </View>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[], caption = t.context(host, bundle)) => <FactCard outlined fact={{ caption, title, lines: [...lines] }} />;

  // What was asked of the Host, as it answers it, comes before anything new.
  const asked = state.asked;
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") {
    return shell(t.savingTitle, fact(t.savingTitle, [t.savingLine(host)]), [back]);
  }
  if (asked.step === "unknown") {
    if (asked.final) return shell(t.endTitle, fact(t.previous, [t.endLine(host)]), [{ label: t.stopTracking, primary: true, onPress: props.onStop }, { label: t.later, onPress: props.onBack }]);
    const lost = asked.why === "no_answer" || asked.why === "unreadable";
    return shell(lost ? t.lostTitle : t.pendingTitle, fact(t.previous, [lost ? t.lostLine(host) : t.pendingLine(host)]), [{ label: lost ? t.reconnect : t.checkSame, primary: true, onPress: props.onCheck }, { label: t.later, onPress: props.onBack }]);
  }
  if (asked.step === "refused") {
    const reason = t.failCodes[asked.code] ?? t.failOther(asked.code);
    return shell(t.failTitle, fact(t.failTitle, [`${t.reason}: ${reason}`, `${t.currentKey}: ${t.unchanged}`, t.failLine]), [{ label: t.backToSetup, primary: true, onPress: props.onDone }]);
  }
  if (asked.step === "ended") {
    const ended = endedAs(asked);
    const done: ButtonProps = { label: t.manageCredentials, onPress: props.onDone };
    if (asked.operation === null) {
      // Only its summary kept: as it ended, nothing more.
      const [title, line] =
        ended === "succeeded" ? [t.doneTitle, t.summarySaved] : ended === "canceled" ? [t.summaryCanceledTitle, t.summaryCanceled] : ended === "interrupted" ? [t.summaryInterruptedTitle, t.summaryInterrupted] : [t.summaryFailedTitle, t.summaryFailed];
      return shell(title, fact(title, [line, t.summaryOnly, ended === "succeeded" ? t.checkLine : t.finalLine]), [{ label: ended === "succeeded" ? t.checkSettings : t.viewCredentials, primary: true, onPress: ended === "succeeded" ? props.onCheckSettings : props.onDone }, done]);
    }
    if (ended !== "succeeded") {
      const reason = asked.operation.error?.code ?? "failed";
      return shell(t.failTitle, fact(t.failTitle, [`${t.reason}: ${t.failCodes[reason] ?? t.failOther(reason)}`, `${t.currentKey}: ${t.unchanged}`, t.failLine]), [{ label: t.backToSetup, primary: true, onPress: props.onDone }]);
    }
    const written = writtenOf(asked);
    const removed = written !== null && written.set.length === 0 && written.remove.length > 0;
    const replaced = view.kind === "replace";
    if (removed) return shell(t.removedTitle, fact(t.removedTitle, [t.removedLine]), [{ label: t.addKey, primary: true, onPress: props.onDone }, { label: t.backToSetup, onPress: props.onBack }]);
    const title = replaced ? t.replacedTitle : t.doneTitle;
    return shell(title, fact(title, [t.doneLine(host), `${t.configuration}: ${t.notChecked}`, t.checkLine]), [{ label: t.checkSettings, primary: true, onPress: props.onCheckSettings }, done]);
  }

  if (read.state === "reading") return shell(t.reading, fact(t.reading, [t.readingLine]), [back]);
  if (read.state === "failed") return shell(t.readFailed, fact(t.readFailed, [t.readFailedLine, read.message]), [{ label: t.readAgain, primary: true, onPress: props.onRead }, back]);

  const needs = read.needs;
  const need = (name: string) => needs.find((one) => one.name === name);
  const basis = (name: string) => basisOf(need(name));
  const purpose = (name: string) => need(name)?.purpose ?? name;
  const stopped = state.stopped;
  const previous = stopped === null ? null : <InfoRow label={t.previous} value={t.previousUnknown} />;

  switch (view.kind) {
    case "add":
    case "typed": {
      const secret = need(view.name)?.secret ?? true;
      if (view.kind === "typed") {
        return shell(
          t.typedTitle,
          <RowGroup>
            <InfoRow label={view.name} value={secret ? t.entered : view.value} />
            <InfoRow label={t.saveOn} value={host} />
            <InfoRow label={t.usedBy} value={`${bundle} · ${purpose(view.name)}`} />
            <InfoRow label={t.typedLine} value="" />
          </RowGroup>,
          [{ label: t.saveKey, primary: true, onPress: () => props.onWrite({ [view.name]: view.value }, []) }, { label: t.editKey, onPress: () => setView({ kind: "add", name: view.name, value: view.value , basis: view.basis }) }],
        );
      }
      return shell(
        t.addTitle,
        <View style={styles.stack}>
          <RowGroup>
            <InfoRow label={t.usedBy} value={`${bundle} · ${purpose(view.name)}`} />
            <InfoRow label={t.saveOn} value={t.saveOnLine(host)} />
          </RowGroup>
          <Field label={view.name} value={view.value} secure={secret} placeholder={t.valueHint} note={secret ? t.secretHint : undefined} onChange={(value) => setView({ kind: "add", name: view.name, value , basis: view.basis })} />
        </View>,
        [{ label: t.enterKey, primary: true, disabled: view.value.trim() === "", onPress: () => setView({ kind: "typed", name: view.name, value: view.value , basis: view.basis }) }, { label: t.cancel, onPress: toList }],
      );
    }
    case "manage": {
      const secret = need(view.name)?.secret ?? true;
      return shell(
        t.manageTitle,
        <View style={styles.stack}>
          {previous}
          <RowGroup>
            <SettingRow label={t.removeSaved} detail={t.valueHidden(host)} onPress={() => setView({ kind: "delete", name: view.name , basis: view.basis })} />
            <InfoRow label={t.usedBy} value={t.sharedUse(bundle)} />
          </RowGroup>
          <Field label={t.newKey} value={view.value} secure={secret} placeholder={t.newKeyHint} note={t.manageLine} onChange={(value) => setView({ kind: "manage", name: view.name, value , basis: view.basis })} />
        </View>,
        [{ label: t.keepCurrent, onPress: () => setView({ kind: "kept", name: view.name , basis: view.basis }) }, { label: t.enterNew, primary: true, disabled: view.value.trim() === "", onPress: () => setView({ kind: "replace", name: view.name, value: view.value , basis: view.basis }) }],
      );
    }
    case "kept":
      return shell(t.keptTitle, fact(t.keptTitle, [t.keptLine]), [{ label: t.continueSetup, primary: true, onPress: toList }, { label: t.removeStored, onPress: () => setView({ kind: "delete", name: view.name , basis: view.basis }) }]);
    case "replace":
      return shell(
        t.replaceTitle,
        <RowGroup>
          <InfoRow label={t.newKey} value={t.entered} />
          <InfoRow label={t.affected} value={t.sharedLine(bundle)} />
          <InfoRow label={t.currentKey} value={t.currentKeyLine} />
          <InfoRow label={t.replaceLine} value="" />
        </RowGroup>,
        // The safe action first, as in every dangerous confirmation.
        [{ label: t.keepCurrent, onPress: toList }, { label: t.replaceKey, primary: true, onPress: () => props.onWrite({ [view.name]: view.value }, []) }],
      );
    case "delete":
      return shell(
        t.deleteTitle,
        <RowGroup>
          <InfoRow label={t.affected} value={t.deleteAffected(bundle)} />
          <InfoRow label={t.otherUses} value={t.otherUsesLine} />
          <InfoRow label={t.whatStays} value={t.whatStaysLine} />
          <InfoRow label={t.deleteLine(host)} value="" />
        </RowGroup>,
        [{ label: t.keepKey, onPress: toList }, { label: t.removeKey, danger: "confirm", onPress: () => props.onWrite({}, [view.name]) }],
      );
    case "confirm":
      return shell(
        t.confirmTitle,
        <RowGroup>
          <InfoRow label={t.currentKey} value={t.valueHidden(host)} />
          <InfoRow label={t.affected} value={t.sharedLine(bundle)} />
          {previous}
          <InfoRow label={t.confirmLine} value="" />
        </RowGroup>,
        [{ label: t.manageCurrent, primary: true, onPress: () => setView({ kind: "manage", name: view.name, value: "" , basis: view.basis }) }, { label: t.back, onPress: toList }],
      );
    case "current":
      // KCurrent: a key there now says nothing of the earlier change; kept, that change is let go.
      return shell(
        t.currentTitle,
        <RowGroup>
          <InfoRow label={view.name} value={t.currentSaved} />
          <InfoRow label={t.usedBy} value={`${bundle} · ${purpose(view.name)}`} />
          {previous}
          <InfoRow label={t.currentLine} value="" />
        </RowGroup>,
        [
          {
            label: t.keepCurrent,
            primary: true,
            onPress: () => {
              props.onKeep();
              toList();
            },
          },
          { label: t.manageKey, onPress: () => setView({ kind: "confirm", name: view.name, basis: view.basis }) },
        ],
      );
    case "empty":
      return shell(
        t.emptyTitle,
        <RowGroup>
          <InfoRow label={view.name} value={t.emptyNone} />
          {previous}
          <InfoRow label={t.emptyLine} value="" />
        </RowGroup>,
        [{ label: t.addKey, primary: true, onPress: () => setView({ kind: "add", name: view.name, value: "", basis: view.basis }) }, { label: t.backToSetup, onPress: props.onBack }],
      );
    case "list":
      break;
  }

  // K0, and after a stopped change (KStopped, KCurrent, KEmpty): the Host's current settings.
  const missing = needs.filter((one) => one.required && one.state !== "set");
  // After a change stopped unknown, a key of it is shown as the Host holds it now first.
  const earlier = (one: CredentialNeed) => stopped !== null && (stopped.names.length === 0 || stopped.names.includes(one.name));
  const open = (one: CredentialNeed) => {
    const at = basis(one.name);
    if (earlier(one)) setView(one.stored ? { kind: "current", name: one.name, basis: at } : { kind: "empty", name: one.name, basis: at });
    else if (one.stored) setView({ kind: "manage", name: one.name, value: "", basis: at });
    else setView({ kind: "add", name: one.name, value: "", basis: at });
  };
  const first = missing[0] ?? null;
  const saved = needs.find((one) => one.stored) ?? null;
  return shell(
    t.title,
    <View style={styles.stack}>
      {stopped !== null ? fact(t.stoppedTitle, [t.stoppedLine, `${t.previous}: ${stopped.names.join(", ")}`]) : null}
      {invalidated ? <Notice>{t.invalidated}</Notice> : null}
      <SettingsGroup title={t.savedOn(host)}>
        <RowGroup>
          {needs.map((one) => (
            <SettingRow key={`${one.name}|${one.source ?? ""}|${one.state}`} label={one.name} detail={`${one.purpose} · ${stateOf(one, t)}`} onPress={() => open(one)} />
          ))}
        </RowGroup>
      </SettingsGroup>
      <Notice>{t.lead}</Notice>
    </View>,
    [
      ...(first !== null ? [{ label: t.addMissing, primary: true, onPress: () => open(first) }] : []),
      ...(saved !== null ? [{ label: t.manage, onPress: () => open(saved) }] : []),
      back,
    ],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
