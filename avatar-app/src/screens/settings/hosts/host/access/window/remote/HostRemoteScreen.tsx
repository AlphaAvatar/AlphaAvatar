/**
 * Remote access of this computer's Host, in its application's own window (KD-63 K5, log §117;
 * pending the new design's review): every way in, from outside its network, devices on it and the
 * encrypted relay, seen and switched by its owner, verified on this computer as for the window's
 * other changes: no pairing with itself, no second device, no command line. Each change is asked
 * first, written down, sent once, and read back by its request when its answer was lost (never
 * sent again). Checking a route from outside is another device's to do: this computer is the Host.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, Notice, PageHeading, SectionCaption } from "../../../../../../../components/content/blocks";
import { Button, type ButtonProps } from "../../../../../../../components/controls/inputs";
import { ago } from "../../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../../i18n";
import type { RemoteSettingView, RemoteStatus } from "../../../../../../../protocol";
import type { AccessPart } from "../../../../../../../services/access/held-changes";
import type { SwitchState } from "../../../../../../../services/access/remote/access-switch";
import type { Observed } from "../../../../../../../services/connection/connection-view";
import { space } from "../../../../../../../theme";
import { PartDialogs } from "../../remote/part-dialogs";
import { partModels, type PartDialog } from "../../remote/parts";

export interface HostRemoteActions {
  load(): Promise<void>;
  set(what: AccessPart, on: boolean): Promise<void>;
  checkOriginal(): Promise<void>;
}

/** What the page puts in its window's frame. */
export interface HostRemoteFrame {
  readonly footer?: { readonly status?: string; readonly actions: readonly ButtonProps[] };
  readonly children: ReactNode;
}

const PARTS: readonly AccessPart[] = ["outside", "nearby", "relay"];

/** A value as this side last read it: current, or (a reading failed since) as last read. */
function observed<T>(value: T | null, at: number | null, stale: boolean): Observed<T> {
  if (value === null || at === null) return { freshness: "unknown" };
  return { freshness: stale ? "last_seen" : "current", value, at };
}

/** What the change under way, or the last one, says: a notice, and what may be done about it. */
function changeShown(state: SwitchState, r: Messages["remote"], host: string, actions: HostRemoteActions): { readonly notice?: string; readonly status?: string; readonly action?: ButtonProps } {
  const { change } = state;
  const o = r.owner;
  const named = (what: AccessPart) => r.parts.names[what];
  switch (change.step) {
    case "sending":
      return { status: o.sending(named(change.what), change.on) };
    case "done":
      return { notice: o.done(host, named(change.what), change.on) };
    case "unknown": {
      const u = r.unknown;
      const { held } = change;
      const notice = `${u.value(named(held.what), held.access[held.what])}. ${change.unread ? u.unread(host) : u.reading(host)}`;
      return { notice, action: { label: u.action, onPress: () => void actions.checkOriginal(), primary: true, busy: change.checking ? u.busy : null } };
    }
    case "not_applied":
      return { notice: r.unknown.notApplied(host) };
    case "untold":
      return { notice: r.unknown.untold(host) };
    case "refused": {
      const f = r.refusal;
      const code = change.code;
      const notice =
        code === "not_verified"
          ? f.notVerified
          : code === "held"
            ? f.held(host)
            : code === "storage"
              ? f.storage
              : code === "not_read"
                ? f.notRead(host)
                : code === "revision_conflict"
                  ? f.conflict(host)
                  : f.other(host, code);
      return { notice };
    }
    default:
      return {};
  }
}

export function HostRemoteScreen({
  state,
  actions,
  host,
  now,
  onVerify,
  frame,
}: {
  readonly state: SwitchState;
  readonly actions: HostRemoteActions;
  readonly host: string;
  readonly now: number;
  /** Verify whoever is at this computer (the window's recovery page), then come back here. */
  readonly onVerify: () => void;
  readonly frame: (props: HostRemoteFrame) => ReactNode;
}) {
  const t = useText();
  const r = t.remote;
  const o = r.owner;
  const [asked, setAsked] = useState<PartDialog | null>(null);
  const when = (at: number) => ago(at, now, t.host.facts);
  const verify: ButtonProps = { label: o.verify, onPress: onVerify, primary: true };

  // Never read: not verified, no answer, or reading.
  if (state.setting === null) {
    const title = state.read === "not_verified" ? o.notVerified : state.read === "failed" ? o.unreadable(host) : o.reading;
    const lead = state.read === "not_verified" ? o.notVerifiedLead : o.lead(host);
    const footer = state.read === "not_verified" ? { actions: [verify] } : state.read === "failed" ? { actions: [{ label: o.tryAgain, onPress: () => void actions.load(), primary: true }] } : undefined;
    return frame({ footer, children: <PageHeading title={title} lead={lead} /> });
  }

  const setting: Observed<RemoteSettingView> = observed(state.setting, state.readAt, state.stale);
  const status: Observed<RemoteStatus> = observed(state.status, state.readAt, state.stale);
  const busy = state.change.step === "sending" || state.change.step === "unknown";
  const free = !busy && !state.stale && state.read === "ready";
  const models = partModels({ r, host, setting, status, may: true, free, when, ask: setAsked }, PARTS);
  const change = changeShown(state, r, host, actions);
  // As last read: a reading failed since (no answer, or the verification ended).
  const stale = state.stale && state.readAt !== null ? (state.read === "not_verified" ? r.refusal.notVerified : o.stale(host, when(state.readAt))) : undefined;
  const footerActions = [...(change.action === undefined ? [] : [change.action]), ...(state.read === "not_verified" ? [verify] : [])];
  const confirm = (what: AccessPart, on: boolean) => {
    setAsked(null);
    void actions.set(what, on);
  };
  return (
    <>
      {frame({
        footer: footerActions.length === 0 && change.status === undefined ? undefined : { status: change.status, actions: footerActions },
        children: (
          <>
            {stale !== undefined ? <Notice>{stale}</Notice> : null}
            {change.notice !== undefined ? <Notice>{change.notice}</Notice> : null}
            <PageHeading title={o.title} lead={o.lead(host)} />
            <View style={styles.blocks}>
              <SectionCaption>{o.caption}</SectionCaption>
              {models.map((part) => (
                <View key={part.key} style={styles.part}>
                  <FactCard fact={part.fact} />
                  {part.action !== undefined ? <Button {...part.action} /> : null}
                </View>
              ))}
              <Body>{r.parts.outside.note}</Body>
            </View>
          </>
        ),
      })}
      <PartDialogs r={r} host={host} asked={asked} which={PARTS} onCancel={() => setAsked(null)} onConfirm={confirm} />
    </>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: space.md },
  part: { gap: space.sm },
});
