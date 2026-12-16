/**
 * Relay use on this device (KD-63 K4, log §118; Figma Connection CP, CYes, COff, CAllow, CStop):
 * whether this device may connect to this Host through its relay service, its own choice for that
 * one Host, kept on this device. Allowed, the relay is used only when the direct routes fail, the
 * Host's identity checked first; off, only direct routes are tried. Allowing asks first (what the
 * relay sees); turning it off asks too, and changes nothing on the Host: its relay service stays
 * as its owner set it, for other devices. Each fact says its own source and time, and none is
 * borrowed: when this choice was saved here, the connection as this device last checked it, the
 * relay service as the Host's signed document lists it.
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { Body, FactCard, PageHeading } from "../../../../../../components/content/blocks";
import { Dialog } from "../../../../../../components/controls/dialog";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup } from "../../../../../../components/controls/settings-rows";
import { ago, routesFact } from "../../../../../../components/host/facts";
import { useText } from "../../../../../../i18n";
import { relayRoute } from "../../../../../../protocol";
import type { ConnectionState } from "../../../../../../services/connection/connection-view";
import type { HostEntry } from "../../../../../../services/hosts/host-registry";
import type { ClientProfile } from "../../../../../../services/runtime";
import { space } from "../../../../../../theme";
import { HostShell } from "../../../../shells";

export function RelayPermissionScreen({
  entry,
  connection,
  now,
  client,
  problem,
  onRetry,
  onAllow,
  onUp,
}: {
  readonly entry: HostEntry;
  readonly connection: ConnectionState;
  readonly now: number;
  readonly client: ClientProfile;
  readonly problem: string | null;
  readonly onRetry: () => void;
  /** Save this device's choice for this Host (nothing is sent to it). */
  readonly onAllow: (allowed: boolean) => Promise<void>;
  /** Back to where the page was opened from. */
  readonly onUp: () => void;
}) {
  const t = useText();
  const h = t.host;
  const r = t.connection.relay;
  const p = r.permission;
  const { name } = entry;
  const [asked, setAsked] = useState<"allow" | "stop" | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const allowed = entry.relayAllowed;
  const chosenAt = entry.relayChangedAt === null ? null : Date.parse(entry.relayChangedAt);
  // Never chosen here: asked before its first use (CP); chosen off: off (COff).
  const first = !allowed && chosenAt === null;
  const offered = entry.routes.some((route) => relayRoute(route.address) !== null);
  const title = allowed ? p.allowedTitle : first ? p.askTitle(name) : p.offTitle;
  const lead = allowed ? p.allowedLead(name) : first ? p.askLead : p.offLead(name);
  const saved = chosenAt === null || Number.isNaN(chosenAt) ? p.savedHere(name) : p.saved(ago(chosenAt, now, h.facts));
  const current = routesFact(connection, entry, now, client, h.facts);

  const save = async (next: boolean) => {
    setSaving(true);
    setFailed(false);
    try {
      await onAllow(next);
      setAsked(null);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const busy = saving ? p.saving : null;
  const actions: ButtonProps[] = allowed
    ? [{ label: p.turnOff, onPress: () => setAsked("stop"), disabled: saving }]
    : [{ label: p.allow, onPress: () => setAsked("allow"), primary: true, disabled: saving }, ...(first ? [{ label: p.keepOff, onPress: onUp }] : [])];

  return (
    <HostShell entry={entry} page="access" inner={p.entry} up={onUp} problem={problem} onRetry={onRetry} footer={{ actions }}>
      <PageHeading title={title} lead={lead} />
      <View style={styles.blocks}>
        <RowGroup>
          <InfoRow label={p.scope(name)} value={allowed ? p.allowedValue : first ? p.askValue : p.offValue} lines={[saved]} />
          {allowed ? <InfoRow label={p.current} value={current.title} lines={[...(current.lines ?? [])]} /> : null}
          <InfoRow label={p.service(name)} value={offered ? p.serviceOffered : p.serviceNone} lines={[p.serviceSource(name), p.serviceLine]} />
        </RowGroup>
        {allowed ? null : <Body>{p.privacy}</Body>}
        {client.kind === "browser" ? <Body>{p.browser}</Body> : null}
        {failed && asked === null ? <Body>{r.failed}</Body> : null}
      </View>

      <Dialog
        visible={asked === "allow"}
        title={r.dialog.title(name)}
        lead={r.dialog.lead}
        onCancel={{ label: r.dialog.keep, onPress: () => setAsked(null) }}
        actions={[{ label: p.allow, primary: true, disabled: saving, busy, onPress: () => void save(true) }]}
      >
        <FactCard fact={{ caption: r.dialog.seesCaption, title: r.dialog.seesTitle, lines: [r.dialog.seesLine] }} />
        {failed ? <Body>{r.failed}</Body> : null}
      </Dialog>
      <Dialog
        visible={asked === "stop"}
        title={p.stopTitle}
        lead={p.stopLead(name)}
        onCancel={{ label: p.keep, onPress: () => setAsked(null) }}
        actions={[{ label: p.turnOff, danger: "confirm", disabled: saving, busy, onPress: () => void save(false) }]}
      >
        <Body>{r.withdrawNote}</Body>
        {failed ? <Body>{r.failed}</Body> : null}
      </Dialog>
    </HostShell>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: space.md },
});
