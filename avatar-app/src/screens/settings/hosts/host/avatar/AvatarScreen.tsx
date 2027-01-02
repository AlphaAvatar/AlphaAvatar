/**
 * A Host's Avatar (Batch 3): its state as the connection reads it, and starting or stopping it,
 * each reviewed on a page of its own before anything is sent (the start's review as designed; the
 * stop's after the same pattern, its own design still to come). What this App asked is said as
 * the Host answers it: under way while it runs, its end once it ends, not known while it is not,
 * with only a check of the same request offered then (never another start). Leaving cancels
 * nothing. Only a device holding manage access is offered either; this computer's Host is managed
 * in the application's own window.
 */
import { StyleSheet, View } from "react-native";

import { ButtonRow, FactCard, PageHeading, type FactModel, Stack } from "../../../../../components/content/blocks";
import { Button } from "../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../components/controls/settings-rows";
import { ago, avatarFact, savedDefault } from "../../../../../components/host/facts";
import { useLayout } from "../../../../../components/shell/layout";
import { useText, type Messages } from "../../../../../i18n";
import type { OperationView } from "../../../../../protocol";
import type { AvatarChange, AvatarControlState } from "../../../../../services/hosts/host/avatar/avatar-control";
import type { ConnectionState } from "../../../../../services/hosts/host/connection/connection-view";
import { useReconnect } from "../../../../../services/react";
import { space } from "../../../../../theme";
import { HostShell } from "../../../shells";
import { trackedActivity, type HostPageProps } from "../page";
import { StoppedCard, stoppedPage } from "../stopped";

type Text = Messages["avatar"];

/** Whether this device may start or stop the Avatar of `entry`: a device holding manage access;
 * this computer's Host is the application window's. */
export function canManage({ entry }: Pick<HostPageProps, "entry">): boolean {
  return !entry.local && entry.credential.state === "held" && entry.credential.scopes.includes("manage");
}

/** What a start would use: the saved default as read, with its revision (`ready`); else why there
 * is none to start: not read yet, the Host's settings unreadable (never "none set"), none set, or
 * a default naming no saved bundle. */
export type StartInput =
  | { readonly kind: "unread" }
  | { readonly kind: "unreadable"; readonly problem: string }
  | { readonly kind: "none" }
  | { readonly kind: "missing"; readonly name: string }
  | { readonly kind: "ready"; readonly name: string; readonly revision: string; readonly at: number };

export function startInput(connection: ConnectionState): StartInput {
  const saved = savedDefault(connection.configs);
  if (saved.state === "unread" || connection.configs.freshness === "unknown") return { kind: "unread" };
  if (saved.state === "unreadable") return { kind: "unreadable", problem: saved.problem };
  if (saved.name === null) return { kind: "none" };
  const bundle = connection.configs.value.bundles.find((one) => one.name === saved.name);
  return bundle === undefined ? { kind: "missing", name: saved.name } : { kind: "ready", name: bundle.name, revision: bundle.revision, at: saved.at };
}

// A revision as `sha256:<hex>`, shown by its digest's first and last four characters.
const short = (revision: string) => {
  const digest = revision.replace(/^sha256:/, "");
  return digest.length > 12 ? `${digest.slice(0, 4)}…${digest.slice(-4)}` : digest;
};

/** The start's input as one row: the bundle and revision, or why there is none to start. */
function InputRow({ input, label, read, t }: { readonly input: StartInput; readonly label: string | null; readonly read: string; readonly t: Text }) {
  switch (input.kind) {
    case "ready":
      return label === null ? (
        <InfoRow label={t.defaultBundle(input.name, short(input.revision))} value={t.defaultLine} lines={[t.inputLine(read)]} />
      ) : (
        <InfoRow label={label} value={t.defaultBundle(input.name, short(input.revision))} lines={[t.inputLine(read)]} />
      );
    case "unread":
      return <InfoRow label={label ?? t.notRead} value={label === null ? t.notReadLine : t.notRead} lines={label === null ? [] : [t.notReadLine]} />;
    case "unreadable":
      return <InfoRow label={label ?? t.settingsUnreadable} value={label === null ? input.problem : t.settingsUnreadable} lines={label === null ? [t.settingsUnreadableLine] : [input.problem, t.settingsUnreadableLine]} />;
    case "none":
      return <InfoRow label={label ?? t.noDefault} value={label === null ? t.noDefaultLine : t.noDefault} lines={label === null ? [] : [t.noDefaultLine]} />;
    case "missing":
      return <InfoRow label={label ?? t.missingDefault(input.name)} value={label === null ? t.missingLine : t.missingDefault(input.name)} lines={label === null ? [] : [t.missingLine]} />;
  }
}

/** What was asked, as the Host answers it (A09 under way, A10 not known, A11 failed, its end). */
function Asked({ state, host, t, onCheck, onDone, onReviewStart, stopped }: { readonly state: Exclude<AvatarControlState, { step: "idle" }>; readonly host: string; readonly t: Text; readonly onCheck: () => void; readonly onDone: () => void; readonly onReviewStart: () => void; readonly stopped: React.ReactNode }) {
  const { compact } = useLayout();
  if (state.step === "refused" && state.code === "host_stopping") return stopped;
  if (state.step === "storage") {
    // What this device keeps could not be read or written: kept, nothing new asked until read.
    return (
      <View style={styles.stack}>
        <FactCard outlined fact={{ caption: state.change === null ? t.requests : t.request(state.change), title: t.storageTitle, lines: [t.storageLine] }} />
        <ButtonRow>
          <Button label={t.checkAgain} primary wide={compact} onPress={onCheck} />
        </ButtonRow>
      </View>
    );
  }
  const { change } = state;
  const request = (operation: OperationView | null, line: string) => (
    <SettingsGroup title={t.request(change)}>
      <RowGroup>
        <InfoRow label={operation === null ? t.request(change) : t.operation(operation.id)} value={line} />
        {change === "start" && operation !== null ? <InfoRow label={String(operation.target["target"] ?? "")} value={t.recorded} /> : null}
      </RowGroup>
    </SettingsGroup>
  );
  switch (state.step) {
    case "reading":
    case "sending":
      return <FactCard fact={{ caption: t.request(change), title: t.readingTitle, lines: [t.readingLine] }} />;
    case "accepted":
      return (
        <Stack>
          <PageHeading title={t.pendingTitle(change)} lead={t.pendingLead(host)} activity={trackedActivity(state)} />
          <FactCard outlined fact={{ caption: t.request(change), title: t.waitingTitle, lines: [state.stale ? t.staleLine : t.waitingLine] }} />
          {/* Followed by itself: checked by hand only once its following was interrupted. */}
          {state.stale ? (
            <ButtonRow>
              <Button label={t.check(change)} wide={compact} onPress={onCheck} />
            </ButtonRow>
          ) : null}
          {request(state.operation, t.noFinal)}
        </Stack>
      );
    case "unknown":
      return (
        <Stack>
          <PageHeading title={t.unknownResult(change)} lead={t.unknownLead} activity={trackedActivity(state)} />
          <FactCard outlined fact={{ caption: t.request(change), title: t.doNotRepeat(change), lines: state.final ? [t.notKnown[state.why], t.letGo] : [t.notKnown[state.why]] }} />
          <ButtonRow>
            {/* For good: checking cannot tell, so it can be let go (not designed yet). */}
            {state.final ? <Button label={t.done} wide={compact} onPress={onDone} /> : null}
            <Button label={t.check(change)} primary wide={compact} onPress={onCheck} />
          </ButtonRow>
        </Stack>
      );
    case "refused":
      return (
        <View style={styles.stack}>
          <FactCard outlined fact={{ caption: t.request(change), title: t.endedTitle.failed, lines: [t.refused(state.code)] }} />
          <ButtonRow>
            <Button label={t.done} wide={compact} onPress={onDone} />
          </ButtonRow>
        </View>
      );
    case "ended": {
      const end = state.operation?.state ?? state.summary?.state ?? "failed";
      const failed = end === "failed";
      // Changed after it was reviewed: said so, as nothing ran; any other failure as reported.
      const changed = state.operation?.error?.code === "configuration_changed";
      const reported = changed ? [t.changedLine, state.operation?.error?.message ?? ""] : [state.operation?.error?.message ?? ""];
      const lines = state.summary !== null ? [t.endedLine.summary] : failed ? reported : end === "canceled" || end === "interrupted" ? [t.endedLine[end]] : [];
      return (
        <Stack>
          {failed ? <PageHeading title={t.failedTitle(change)} lead={t.failedLine(host)} /> : null}
          <FactCard outlined fact={{ caption: t.request(change), title: failed ? t.failedTitle(change) : t.endedTitle[end as "canceled" | "interrupted" | "succeeded"], lines: lines.filter(Boolean) }} />
          <ButtonRow>
            <Button label={t.done} wide={compact} onPress={onDone} />
            {failed && change === "start" ? <Button label={t.reviewAnother} primary wide={compact} onPress={onReviewStart} /> : null}
          </ButtonRow>
          {failed && change === "start" ? <FactCard fact={{ caption: t.request(change), title: t.failedOnly }} /> : null}
        </Stack>
      );
    }
  }
}

export interface AvatarScreenProps extends HostPageProps {
  readonly control: AvatarControlState;
  readonly onCheck: () => void;
  readonly onDone: () => void;
  readonly onReviewStart: () => void;
  readonly onReviewStop: () => void;
  readonly onSetup: () => void;
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
}

export function AvatarScreen(props: AvatarScreenProps) {
  const { entry, connection, now, control, problem, onRetry, onDevicesAndAccess, onCheck, onDone, onReviewStart, onReviewStop, onSetup } = props;
  const text = useText();
  const t = text.avatar;
  const { compact } = useLayout();
  const allowed = canManage(props);
  const fact: FactModel = avatarFact(connection, now, text.host.facts);
  const avatar = connection.avatar.freshness === "unknown" ? null : connection.avatar.value;
  const input = startInput(connection);
  // A start or stop refused as the Host stopped or restarted: reconnecting to the same Host, then
  // reviewed again on its own page, where it is confirmed anew.
  const stopping = control.step === "refused" && control.code === "host_stopping";
  const reconnect = useReconnect(connection, props.onReconnect, stopping ? control.change : null);
  const stoppedCard = stopping ? (
    <StoppedCard
      caption={t.request(control.change)}
      shown={stoppedPage(reconnect.step, {
        host: entry.name,
        request: t.requestOf(control.change),
        kept: t.keptAvatar,
        next: t.nextOf(control.change),
        onReconnect: reconnect.reconnect, onBack: reconnect.back,
        onReview: () => {
          onDone();
          (control.change === "start" ? onReviewStart : onReviewStop)();
        },
        onLater: onDone,
        t: text.stopping,
      })}
    />
  ) : null;

  const body = (() => {
    if (control.step !== "idle") return <Asked state={control} host={entry.name} t={t} onCheck={onCheck} onDone={onDone} onReviewStart={onReviewStart} stopped={stoppedCard} />;
    if (!allowed) return <FactCard outlined fact={{ caption: t.permission, title: t.unavailableTitle, lines: [entry.local ? t.windowLine : t.unavailableLine] }} />;
    if (avatar === null || connection.avatar.freshness !== "current") {
      return <FactCard outlined fact={{ caption: t.unknownTitle, title: t.unknownCard, lines: [t.unknownLine] }} />;
    }
    if (avatar.state === "running") {
      const run = avatar.run;
      const source = run?.source;
      const name = source?.bundle ?? source?.file ?? run?.target ?? "";
      return (
        <View style={styles.stack}>
          {avatar.restart_required ? <FactCard outlined fact={{ caption: t.runningConfig, title: t.restartTitle, lines: [t.restartLine(avatar.changed_files.join(", "))] }} /> : null}
          <SettingsGroup title={t.runDetails}>
            <RowGroup>
              <InfoRow label={t.runningConfig} value={t.source(name, source?.default === true)} lines={run === null ? [] : [t.runId(run.id)]} />
            </RowGroup>
          </SettingsGroup>
          <ButtonRow>
            <Button label={t.reviewStop} danger="quiet" wide={compact} onPress={onReviewStop} />
          </ButtonRow>
        </View>
      );
    }
    if (avatar.state === "starting" || avatar.state === "stopping") {
      return <FactCard outlined fact={{ caption: t.state[avatar.state], title: t.inProgress(t.state[avatar.state]), lines: [t.inProgressLine] }} />;
    }
    // Stopped, or its last start failed: what a start would use, reviewed before it is sent.
    const read = connection.configs.freshness === "unknown" ? "" : ago(connection.configs.at, now, text.host.facts);
    return (
      <View style={styles.stack}>
        <SettingsGroup title={t.startConfig}>
          <RowGroup>
            <InputRow input={input} label={null} read={read} t={t} />
          </RowGroup>
        </SettingsGroup>
        <FactCard fact={{ caption: t.startConfig, title: t.startNote }} />
        <ButtonRow>
          <Button label={avatar.state === "failed" ? t.reviewAnother : t.reviewStart} primary disabled={input.kind !== "ready"} wide={compact} onPress={onReviewStart} />
        </ButtonRow>
      </View>
    );
  })();

  return (
    <HostShell entry={entry} page="avatar" problem={problem} onRetry={onRetry} onDevicesAndAccess={onDevicesAndAccess}>
      <PageHeading title={text.host.pages.avatar} lead={entry.name} />
      <FactCard outlined fact={fact} />
      <View style={styles.gap} />
      {body}
      <View style={styles.gap} />
      <SettingsGroup title={t.related}>
        <RowGroup>
          <SettingRow icon="settings" label={t.editConfig} detail={t.setup} onPress={onSetup} />
        </RowGroup>
      </SettingsGroup>
    </HostShell>
  );
}

export interface AvatarReviewProps extends HostPageProps {
  readonly change: AvatarChange;
  readonly control: AvatarControlState;
  readonly onConfirm: () => void;
  readonly onKeep: () => void;
  /** A start held back until the Host's installation is confirmed not to need a restart: being
   * read, or not read (`onRead` reads it again); null: nothing holds it. */
  readonly held?: { readonly state: "reading" } | { readonly state: "failed"; readonly onRead: () => void } | null;
  /** A refusal shown: back to the Avatar page. */
  readonly onDone: () => void;
  /** A refusal as the Host stopped or restarted, once reconnected: let go, reviewed here again. */
  readonly onReview: () => void;
  /** The Host's connection checked again (a request refused as it stopped or restarted). */
  readonly onReconnect: () => void;
}

/** Reviewing a start (Figma A08) or a stop before anything is sent: what it acts on, its target,
 * this device's permission, what it does. Once sent, what the Host answers is followed on the
 * Avatar page (its route goes there), but a refusal is said here; anything asked before and not
 * let go takes the page: nothing else is asked meanwhile. */
export function AvatarReviewScreen(props: AvatarReviewProps) {
  const { entry, connection, now, change, control, onConfirm, onKeep, onDone, problem, onRetry, onDevicesAndAccess } = props;
  const text = useText();
  const t = text.avatar;
  const { compact } = useLayout();
  const input = startInput(connection);
  const run = connection.avatar.freshness === "unknown" ? null : connection.avatar.value.run;
  const held = props.held ?? null;
  const ready = canManage(props) && held === null && (change === "start" ? input.kind === "ready" : run !== null) && (control.step === "idle" || control.step === "sending");
  const read = connection.configs.freshness === "unknown" ? "" : ago(connection.configs.at, now, text.host.facts);
  const stopping = control.step === "refused" && control.code === "host_stopping";
  const reconnect = useReconnect(connection, props.onReconnect, stopping ? change : null);
  return (
    <HostShell entry={entry} page="avatar" inner={change === "start" ? t.startTitle(entry.name) : t.stopTitle(entry.name)} problem={problem} onRetry={onRetry} onDevicesAndAccess={onDevicesAndAccess}>
      {control.step === "sending" ? (
        // Sent: leaving stops only the waiting, and the request may still run; returning goes on
        // checking what became of this request (read back, never asked anew).
        <PageHeading title={t.sendingTitle(change)} lead={t.sendingLead} activity="run" />
      ) : (
        <PageHeading title={change === "start" ? t.startTitle(entry.name) : t.stopTitle(entry.name)} lead={change === "start" ? t.startLead : t.stopLead} />
      )}
      {stopping ? (
        // Refused as the Host stopped or restarted: nothing ran; reviewed here once reconnected.
        <StoppedCard
          caption={t.request(change)}
          shown={stoppedPage(reconnect.step, { host: entry.name, request: t.requestOf(change), kept: t.keptAvatar, next: t.nextOf(change), onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: props.onReview, onLater: onDone, t: text.stopping })}
        />
      ) : control.step === "refused" ? (
        // Refused, nothing ran: said here, where it was asked; anything else asked goes on on the Avatar page.
        <View style={styles.stack}>
          <FactCard outlined fact={{ caption: t.request(control.change), title: t.endedTitle.failed, lines: [t.refused(control.code)] }} />
          <ButtonRow>
            <Button label={t.done} wide={compact} onPress={onDone} />
          </ButtonRow>
        </View>
      ) : control.step !== "idle" && control.step !== "sending" ? (
        // Anything else asked is followed on the Avatar page, where this page's route goes.
        <FactCard outlined fact={{ caption: t.request(change), title: t.readingTitle, lines: [t.doNotRepeat(change)] }} />
      ) : (
        <View style={styles.stack}>
          <RowGroup>
            {change === "start" ? (
              <InputRow input={input} label={t.input} read={read} t={t} />
            ) : (
              <InfoRow label={t.run} value={run === null ? t.state.stopped : t.source(run.source?.bundle ?? run.source?.file ?? run.target ?? "", run.source?.default === true)} lines={run === null ? [] : [t.runId(run.id)]} />
            )}
            <InfoRow label={t.target} value={t.targetValue(entry.name)} lines={[t.targetLine]} />
          </RowGroup>
          <RowGroup>
            <InfoRow label={t.permission} value={canManage(props) ? t.allowed(change) : t.unavailableTitle} lines={[canManage(props) ? t.allowedLine : t.unavailableLine]} />
            {held === null ? null : <InfoRow label={t.environment} value={held.state === "reading" ? t.environmentReading : t.environmentUnread} />}
          </RowGroup>
          {held !== null && held.state === "failed" ? (
            <ButtonRow>
              <Button label={t.readAgain} wide={compact} onPress={held.onRead} />
            </ButtonRow>
          ) : null}
          <FactCard fact={{ caption: t.permission, title: change === "start" ? t.quota : t.stopNote }} />
          <ButtonRow>
            <Button label={control.step === "sending" ? t.backToAvatar : change === "start" ? t.keepStopped : t.keepRunning} wide={compact} onPress={onKeep} />
            <Button
              label={change === "start" ? t.startAvatar : t.stopAvatar}
              primary={change === "start"}
              danger={change === "stop" ? "confirm" : undefined}
              disabled={!ready}
              busy={control.step === "sending" ? t.sending : null}
              wide={compact}
              onPress={onConfirm}
            />
          </ButtonRow>
        </View>
      )}
    </HostShell>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.sm },
  gap: { height: space.md },
});
