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
import { StyleSheet, View } from "react-native";

import { FactCard, Notice, PageHeading, Stack } from "../../../../../../components/content/blocks";
import { Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import { basisOf, endedAs, useReconnect, writtenOf, type CredentialEdit, type CredentialNeed, type HostCredentialsState } from "../../../../../../services/react";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";
import { trackedActivity, type HostPageProps } from "../../page";
import { stoppedPage } from "../../stopped";

export interface CredentialsProps extends HostPageProps {
  readonly bundle: string;
  readonly state: HostCredentialsState;
  readonly onRead: () => void;
  /** Move on to `edit` (null: the list): kept with the Host's credentials, not on this page. */
  readonly onEdit: (edit: CredentialEdit | null) => void;
  readonly onWrite: (set: Readonly<Record<string, string>>, remove: readonly string[]) => void;
  readonly onCheck: () => void;
  readonly onDone: () => void;
  readonly onStop: () => void;
  /** The Host's connection checked again (a change refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  /** Keep the key as the Host holds it now, after a change stopped unknown. */
  readonly onKeep: () => void;
  /** Fill the keys a sign-in method fills by signing in to its service instead (its page). */
  readonly onSignIn: (method: string) => void;
  /** This bundle's settings checked, as the person asked ("Check settings"): what was shown let go
   * first, then its Setup, checked there. */
  readonly onCheckSettings: () => void;
  /** Opened from a Setup under way, going on with it ("Continue setup"): what was shown let go
   * first, then back to its credentials step, read again there, nothing checked. */
  readonly onContinueSetup: () => void;
  /** Opened from a Setup under way: going on returns to it. */
  readonly inSetup?: boolean;
  readonly onBack: () => void;
  /** What was shown let go first, then back (a removal's end). */
  readonly onDoneBack: () => void;
}

type Words = ReturnType<typeof useText>["keys"];

/** A need's state as the form read it: set (from where), missing, or optional. */
function stateOf(need: CredentialNeed, t: Words): string {
  if (need.state === "set") return need.stored ? t.set : t.setFrom(t.sources[need.source ?? ""] ?? need.source ?? "");
  return need.required ? t.missing : t.optional;
}

export function CredentialsScreen(props: CredentialsProps) {
  const text = useText();
  const t = text.keys;
  const { entry, bundle, state } = props;
  const host = entry.name;
  const read = state.read;
  // A change refused as the Host stopped or restarted: reconnecting to the same Host, then reviewed.
  const reconnect = useReconnect(props.connection, props.onReconnect, state.asked.step === "refused" && state.asked.code === "host_stopping" ? "write" : null);
  // What the person is doing, as the Host's credentials keep it: set aside for good once the key
  // is read again changed, the change stopped, the key kept, or a write asked.
  const view: CredentialEdit | { readonly kind: "list" } = state.edit ?? { kind: "list" };
  const setView = (edit: CredentialEdit) => props.onEdit(edit);
  const back: ButtonProps = { label: t.backToSetup, onPress: props.onBack };
  const toList = () => props.onEdit(null);

  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[], lead?: string) => (
    <HostShell entry={entry} page="setup" inner={t.title} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <Stack>
        <PageHeading title={title} lead={lead ?? t.context(host, bundle)} activity={trackedActivity(state.asked)} />
        {state.kept ? null : <Notice>{t.notKept}</Notice>}
        {body}
      </Stack>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[], caption = t.context(host, bundle)) => <FactCard outlined fact={{ caption, title, lines: [...lines] }} />;

  // What was asked of the Host, as it answers it, comes before anything new.
  const asked = state.asked;
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") {
    return shell(t.savingTitle, fact(t.savingTitle, [t.savingLine(host), t.oneAtATime(host)]), [back]);
  }
  if (asked.step === "unknown") {
    if (asked.final) return shell(t.endTitle, fact(t.previous, [t.endLine(host), t.oneAtATime(host)]), [{ label: t.stopTracking, primary: true, onPress: props.onStop }, { label: t.later, onPress: props.onBack }]);
    const lost = asked.why === "no_answer" || asked.why === "unreadable";
    return shell(lost ? t.lostTitle : t.pendingTitle, fact(t.previous, [lost ? t.lostLine(host) : t.pendingLine(host), t.oneAtATime(host)]), [{ label: lost ? t.reconnect : t.checkSame, primary: true, onPress: props.onCheck }, { label: t.later, onPress: props.onBack }]);
  }
  if (asked.step === "refused" && asked.code === "host_stopping") {
    // Nothing written, the keys as they were: reviewed here once the same Host is verified again.
    const shown = stoppedPage(reconnect.step, { host, request: t.requestWrite, kept: `${t.currentKey}: ${t.unchanged}`, next: t.nextWrite, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: props.onDone, onLater: props.onBack, t: text.stopping });
    return shell(shown.title, fact(shown.title, shown.lines), shown.actions);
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
      // Saved: on with a Setup under way (nothing checked), else checked only as asked.
      const onward: ButtonProps = ended !== "succeeded" ? { label: t.viewCredentials, primary: true, onPress: props.onDone } : props.inSetup === true ? { label: t.continueSetup, primary: true, onPress: props.onContinueSetup } : { label: t.checkSettings, primary: true, onPress: props.onCheckSettings };
      return shell(title, fact(title, [line, t.summaryOnly, ended === "succeeded" ? t.checkLine : t.finalLine]), [onward, done]);
    }
    if (ended !== "succeeded") {
      const reason = asked.operation.error?.code ?? "failed";
      return shell(t.failTitle, fact(t.failTitle, [`${t.reason}: ${t.failCodes[reason] ?? t.failOther(reason)}`, `${t.currentKey}: ${t.unchanged}`, t.failLine]), [{ label: t.viewCredentials, primary: true, onPress: props.onDone }]);
    }
    const written = writtenOf(asked);
    const removed = written !== null ? written.set.length === 0 && written.remove.length > 0 : state.wrote === "remove";
    const replaced = state.wrote === "replace";
    if (removed) return shell(t.removedTitle, fact(t.removedTitle, [t.removedLine]), [{ label: t.addKey, primary: true, onPress: props.onDone }, { label: t.backToSetup, onPress: props.onDoneBack }]);
    const title = replaced ? t.replacedTitle : t.doneTitle;
    return shell(title, fact(title, [t.doneLine(host), `${t.configuration}: ${t.notChecked}`, t.checkLine]), [props.inSetup === true ? { label: t.continueSetup, primary: true, onPress: props.onContinueSetup } : { label: t.checkSettings, primary: true, onPress: props.onCheckSettings }, done]);
  }

  if (read.state === "reading") return shell(t.reading, fact(t.reading, [t.readingLine]), [back]);
  if (read.state === "failed") return shell(t.readFailed, fact(t.readFailed, [t.readFailedLine, read.message]), [{ label: t.readAgain, primary: true, onPress: props.onRead }, back]);

  const needs = read.needs;
  const need = (name: string) => needs.find((one) => one.name === name);
  const basis = (name: string) => basisOf(need(name));
  const purpose = (name: string) => need(name)?.purpose ?? name;
  // Where the bundle reads the key from now, when not the saved copy (the system or a file): the
  // saved copy's use by it is then not what a change of it affects.
  const elsewhere = (name: string): string | null => {
    const found = need(name);
    if (found === undefined || found.state !== "set" || found.source === null || found.source === "stored") return null;
    return t.sources[found.source] ?? found.source;
  };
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
            <InfoRow label={t.usedBy} value={elsewhere(view.name) === null ? t.sharedUse(bundle) : t.readsFrom(bundle, elsewhere(view.name)!)} />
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
          <InfoRow label={t.affected} value={elsewhere(view.name) === null ? t.sharedLine(bundle) : t.readsFrom(bundle, elsewhere(view.name)!)} />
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
          <InfoRow label={t.affected} value={elsewhere(view.name) === null ? t.deleteAffected(bundle) : t.readsFrom(bundle, elsewhere(view.name)!)} />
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
          <InfoRow label={t.affected} value={elsewhere(view.name) === null ? t.sharedLine(bundle) : t.readsFrom(bundle, elsewhere(view.name)!)} />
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

  // K0, and after a stopped change (KStopped, KCurrent, KEmpty): the Host's current settings, each
  // edit begun over the key as read now.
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
  // The sign-ins the Host offers for these keys, each with its service's name and the keys it fills.
  const signIns = new Map<string, { readonly name: string; readonly names: string[] }>();
  for (const one of needs) if (one.sign_in) signIns.set(one.sign_in.method, { name: one.sign_in.name, names: [...(signIns.get(one.sign_in.method)?.names ?? []), one.name] });
  return shell(
    t.title,
    <View style={styles.stack}>
      {stopped !== null ? fact(t.stoppedTitle, [t.stoppedLine, `${t.previous}: ${stopped.names.join(", ")}`]) : null}
      {state.setAside ? <Notice>{t.invalidated}</Notice> : null}
      <SettingsGroup title={t.savedOn(host)}>
        <RowGroup>
          {needs.map((one) => (
            <SettingRow key={`${one.name}|${one.source ?? ""}|${one.state}`} label={one.name} detail={`${one.purpose} · ${stateOf(one, t)}`} onPress={() => open(one)} />
          ))}
        </RowGroup>
      </SettingsGroup>
      {signIns.size > 0 ? (
        <SettingsGroup title={t.signInGroup}>
          <RowGroup>
            {[...signIns].map(([method, { name, names }]) => (
              <SettingRow key={method} label={name} detail={t.signInDetail(names.join(", "))} onPress={() => props.onSignIn(method)} />
            ))}
          </RowGroup>
        </SettingsGroup>
      ) : null}
      <Notice>{t.lead}</Notice>
    </View>,
    [
      ...(first !== null ? [{ label: t.addMissing, primary: true, onPress: () => open(first) }] : []),
      ...(props.inSetup === true ? [{ label: t.continueSetup, primary: first === null, onPress: props.onContinueSetup }] : []),
      ...(saved !== null ? [{ label: t.manage, onPress: () => open(saved) }] : []),
      back,
    ],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
