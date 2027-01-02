/**
 * Restarting a Host from the App (Setup · Restart: RLater, RConfirm, RRun, RConnect, RFail,
 * RStale, RNo, ROk): needed once an installation switched what the Host runs; confirmed with what
 * it stops (the running Avatar and its sessions), the safe action first; asked once, then the
 * same Host followed as it closes and comes back, ready only once it runs what was installed.
 * A restart not known is checked by its original request, never asked again; starting the
 * Avatar is its own step after. Opened from a Setup under way (`setup`), it returns to that Setup
 * at its step, not to the Avatar's start.
 */
import { StyleSheet, View } from "react-native";

import { FactCard, PageHeading, Stack, type Activity } from "../../../../components/content/blocks";
import type { ButtonProps } from "../../../../components/controls/inputs";
import { InfoRow, RowGroup } from "../../../../components/controls/settings-rows";
import { useText } from "../../../../i18n";
import { endedAs, useReconnect, type HostRestartState } from "../../../../services/react";
import { space } from "../../../../theme";
import { HostShell } from "../../shells";
import type { HostPageProps } from "./page";
import { stoppedPage } from "./stopped";

export interface RestartProps extends HostPageProps {
  readonly state: HostRestartState;
  /** Whether the Host reports a restart needed to use what was installed (null: not read). */
  readonly needed: boolean | null;
  /** Whether its Avatar runs or starts: it stops with the restart. */
  readonly avatarActive: boolean;
  readonly onRestart: () => void;
  readonly onCheck: () => void;
  readonly onRecheck: () => void;
  readonly onDone: () => void;
  /** A restart refused as the Host was already stopping or restarting, once reconnected: let go,
   * whether one is still needed read again here. */
  readonly onReview: () => void;
  /** The Host's connection checked again (a restart refused as it stopped or restarted). */
  readonly onReconnect: () => void;
  readonly onStart: () => void;
  readonly onBack: () => void;
  /** The bundle of the Setup under way it was opened from (null: none): ready, it goes on there. */
  readonly setup?: string | null;
}

export function RestartScreen(props: RestartProps) {
  const text = useText();
  const t = text.restart;
  const { entry, state } = props;
  const host = entry.name;
  const later: ButtonProps = { label: t.leave, onPress: props.onBack };
  // Refused as the Host was already stopping or restarting: reconnecting to it, then reviewed.
  const stopping = props.state.asked.step === "refused" && props.state.asked.code === "host_stopping";
  const reconnect = useReconnect(props.connection, props.onReconnect, stopping ? "restart" : null);

  // `activity`: what its work is doing, beside the title (App / Settings / Activity).
  const shell = (title: string, body: React.ReactNode, actions: readonly ButtonProps[], activity?: Activity) => (
    <HostShell entry={entry} page="setup" inner={t.title} up={props.onBack} problem={props.problem} onRetry={props.onRetry} onDevicesAndAccess={props.onDevicesAndAccess} footer={{ actions }}>
      <Stack>
        <PageHeading title={title} lead={t.context(host)} activity={activity} />
        {body}
      </Stack>
    </HostShell>
  );
  const fact = (title: string, lines: readonly string[]) => <FactCard outlined fact={{ caption: host, title, lines: [...lines] }} />;

  const asked = state.asked;
  const returned = state.back;
  if (returned !== null) {
    if (returned.state === "waiting") return shell(t.connectTitle, fact(t.connectTitle, [t.connectLine]), [{ label: t.checkConnection, primary: true, onPress: props.onCheck }, later], "read");
    if (returned.state === "late") return shell(t.failTitle, fact(t.failTitle, [t.failLine(host)]), [{ label: t.reconnect, primary: true, onPress: props.onCheck }, { label: t.checkLater, onPress: props.onBack }], "failed");
    if (returned.ready === "ready") {
      const onward = props.setup === undefined || props.setup === null ? t.reviewStart : t.continueSetup;
      return shell(t.okTitle, fact(t.okTitle, [t.okLine]), [{ label: onward, primary: true, onPress: props.onStart }, { label: t.backToSetup, onPress: props.onDone }]);
    }
    if (returned.ready === "stale" || returned.ready === "unread") {
      return shell(t.staleTitle, fact(t.staleTitle, [returned.ready === "stale" ? t.staleLine(host) : t.unreadLine]), [{ label: t.checkAgain, primary: true, onPress: props.onRecheck }, { label: t.checkLater, onPress: props.onBack }], "failed");
    }
    return shell(t.checkingTitle, fact(t.checkingTitle, [t.checkingLine]), [later], "read");
  }
  // Followed as it goes (nothing to press to see it move); read back by the person only once its
  // following was interrupted.
  if (asked.step === "accepted" && asked.stale) return shell(t.runTitle, fact(t.runTitle, [t.runLine]), [{ label: t.checkProgress, primary: true, onPress: props.onCheck }, later], "interrupted");
  if (asked.step === "sending" || asked.step === "reading" || asked.step === "accepted") {
    return shell(t.runTitle, fact(t.runTitle, [t.runLine]), [{ ...later, primary: true }], "run");
  }
  if (asked.step === "unknown") {
    if (asked.final) return shell(t.endTitle, fact(t.endTitle, [t.endLine]), [{ label: t.stopTracking, primary: true, onPress: props.onDone }, later], "unknown");
    return shell(t.unknownTitle, fact(t.unknownTitle, [t.unknownLine]), [{ label: t.checkAgain, primary: true, onPress: props.onCheck }, later], asked.why === "unreadable" ? "failed" : "unknown");
  }
  if (stopping) {
    const shown = stoppedPage(reconnect.step, { host, request: t.requestRestart(host), kept: t.keptRestart, next: t.nextRestart, onReconnect: reconnect.reconnect, onBack: reconnect.back, onReview: props.onReview, onLater: props.onBack, t: text.stopping });
    return shell(shown.title, fact(shown.title, shown.lines), shown.actions);
  }
  if (asked.step === "refused") {
    const unavailable = asked.code === "restart_unavailable";
    return shell(unavailable ? t.noTitle : t.failedTitle, fact(unavailable ? t.noTitle : t.failedTitle, [unavailable ? t.noLine : t.failedLine(asked.code)]), [{ label: t.backToSetup, primary: true, onPress: props.onDone }]);
  }
  if (asked.step === "ended" && endedAs(asked) !== "succeeded") {
    const error = asked.operation?.error;
    const unavailable = error?.code === "restart_unavailable";
    return shell(unavailable ? t.noTitle : t.failedTitle, fact(unavailable ? t.noTitle : t.failedTitle, [unavailable ? t.noLine : t.failedLine(error?.message ?? endedAs(asked) ?? "")]), [{ label: t.backToSetup, primary: true, onPress: props.onDone }]);
  }

  // Nothing asked yet: what a restart stops, said before it is asked; the safe action first.
  return shell(
    props.needed === false ? t.confirmTitle : t.neededTitle,
    <View style={styles.stack}>
      {props.needed ? fact(t.neededTitle, [t.neededLine]) : null}
      <RowGroup>
        <InfoRow label={props.avatarActive ? t.avatarStops : t.avatarIdle} value={props.avatarActive ? t.avatarStopsLine : t.avatarIdleLine} />
        <InfoRow label={t.onlyHost(host)} value="" />
        <InfoRow label={t.afterRestart} value={t.afterRestartLine} />
        <InfoRow label={t.confirmLine} value="" />
      </RowGroup>
    </View>,
    [{ label: t.notNow, onPress: props.onBack }, { label: t.restartHost, primary: true, onPress: props.onRestart }],
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
