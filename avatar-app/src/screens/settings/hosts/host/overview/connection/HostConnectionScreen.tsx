/**
 * A Host's Connection details (Figma "C05 / Connection details", Laptop 4987:24040, Mobile
 * 4987:24510), a page of its Overview's: reached whatever this device's access, so a Host not
 * paired, unreachable or of another identity is seen and repaired here. The connection in use, the
 * Host's identity, this device's access and compatibility, each checked apart; disconnecting (C40,
 * this computer's Host LC01) and forgetting (C41, LC03), each asked first. Disconnecting is this
 * device's connection only; forgetting removes this device's record and credential, and does not
 * revoke this device on the Host or stop the Avatar. A change whose result is not known is checked
 * by reading what storage holds (LC09), never made again; what a forget left is said as it is
 * (5519:30764), each with its own retry. Where to go once forgotten is the route's (`onForgotten`).
 *
 * Below what the design shows, what it has no place for yet is kept as it works: the routes
 * (entered here can be added or removed), the saved identity and access, the Host's version.
 *
 * Laid out as C06 (Laptop 3914:14093): one panel of the connection's evidence (the address in use
 * and its secure transport apart, each to copy), then the Host's related pages (only those
 * implemented: Setup), then what is saved on this device with its actions apart from it
 * (disconnecting Secondary, forgetting DangerQuiet, its confirmation Danger). An operation under
 * way says itself on its own button, the others waiting.
 *
 * This computer's Host (the desktop application's, `HostEntry.local`) is reached by the
 * application's link, as its owner: no route and no credential; forgetting it removes the local
 * record (and an earlier pairing's credential, kept unused), and AlphaAvatar finds it again.
 *
 * Connecting through the Host's relay (KD-63, log §117; pending the new design's review) is this
 * device's choice for this Host, apart from the Host offering one: allowed here, asked first (what
 * the relay sees), and withdrawn here, which changes nothing on the Host. A Host its direct routes
 * did not reach, offering a relay this device has not allowed, says so beside the connection.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { Body, ButtonRow, FactCard, PageHeading, type FactModel } from "../../../../../../components/content/blocks";
import { Dialog } from "../../../../../../components/controls/dialog";
import { Button, Field, type ButtonProps } from "../../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { paths, useNavigate } from "../../../../../../components/shell/navigation";
import { authorizationFact, compatibilityFact, dateTime, evidenceLine, hostFact, identityFact, routesFact, transportFact } from "../../../../../../components/host/facts";
import { useText, type Messages } from "../../../../../../i18n";
import type { HostEntry, HostRegistryError } from "../../../../../../services/hosts/host-registry";
import { relayRoute } from "../../../../../../protocol";
import { space } from "../../../../../../theme";
import { AppSettingsShell, HostShell } from "../../../../shells";
import { refreshAction, type HostPageProps } from "../../page";
import { HostHeading } from "../HostOverviewScreen";

type ConnectionPageProps = HostPageProps & {
  /** Check the Host again now. */
  readonly onRefresh: () => void;
  /** Disconnect this device from the Host, or connect it again (`connected`): this device's
   * connection only, kept across restarts. */
  readonly onConnected: (connected: boolean) => Promise<void>;
  /** Read the saved Hosts again, after a change whose result is not known: this Host as storage
   * holds it now (null: no longer saved). */
  readonly onReread: () => Promise<HostEntry | null>;
  /** The save mode's page (the Web, a credential kept): none where there is nothing to change. */
  readonly onSaveMode?: () => void;
  /** Forget it on this device; going on, once it is, is the route's. */
  readonly onForget: () => Promise<void>;
  /** It is no longer saved (found so by reading again): going on is the route's. */
  readonly onForgotten: () => void;
  readonly onAddRoute: (address: string) => Promise<void>;
  readonly onRemoveRoute: (address: string) => Promise<void>;
  /** Allow this device to connect through the Host's relay, or stop (`allowed`): this device's
   * choice for this Host only. */
  readonly onAllowRelay: (allowed: boolean) => Promise<void>;
};

/** What a failed registry change left, as its error says (outcome, and for a forget its stage). */
function leftBy(error: unknown): Pick<HostRegistryError, "kind" | "outcome" | "stage"> | null {
  return typeof error === "object" && error !== null && "outcome" in error && "stage" in error && "kind" in error ? (error as HostRegistryError) : null;
}

/** What a forget left (Figma 5519:30764): the credential not removed, or not known to be; the
 * record not removed, or not known to be (the credential removed, or none held). */
type ForgetLeft = "credential_left" | "credential_unknown" | "record_left" | "record_unknown" | "only_record" | "only_record_unknown" | "failed";

function forgetLeft(error: unknown, held: boolean): ForgetLeft {
  const left = leftBy(error);
  if (left === null || left.stage === null) return "failed";
  if (left.stage === "credential") return left.outcome === "unknown" ? "credential_unknown" : "credential_left";
  if (left.outcome === "partial") return "record_left";
  if (left.outcome === "unknown") return held ? "record_unknown" : "only_record_unknown";
  return "only_record";
}

/** A fact as a panel's row (Figma Fact): its name, what it says, what else it says (`more`
 * after it), and its own evidence (C06's Source line: the check that read it, and how fresh
 * that reading is, its time its own). */
function info(label: string, fact: FactModel, text: Messages["host"]["facts"], more: readonly string[] = []) {
  return { label, value: fact.title, code: fact.code, lines: [...(fact.lines ?? []), ...more, ...(fact.evidence === undefined ? [] : [evidenceLine(fact.evidence, text)])] };
}

/** What runs, one at a time: its own button says it, the others wait. */
type Working = "reconnect" | "disconnect" | "forget" | "reload" | "check" | "route" | "allow" | "withdraw";

function savedAccess(entry: HostEntry, c: Messages["connection"]): string[] {
  const { credential } = entry;
  const l = c.savedAccessLines;
  const lines = [
    credential.state === "none" ? l.none : credential.state === "pairing" ? l.pairing(credential.stage) : credential.state === "unknown" ? l.unknown : credential.persistence === null ? l.held : l[credential.persistence],
  ];
  if (credential.scopes.length > 0) lines.push(c.scopes(credential.scopes.join(", ")));
  if (credential.deviceId !== null) lines.push(c.deviceId(credential.deviceId));
  return lines;
}

/** This computer's Host: how it is reached, and what this device holds for it. */
function localAccess(entry: HostEntry, c: Messages["connection"]): string[] {
  const l = c.localAccessLines;
  const lines = [l.reached];
  if (entry.routes.length > 0) lines.push(l.routes);
  if (entry.credential.state === "held" || entry.credential.state === "unknown") {
    lines.push(entry.credential.deviceId === null ? l.credential : `${l.credential} ${l.listed(entry.credential.deviceId)}`);
  }
  return lines;
}

function ConnectionPage({
  entry,
  connection,
  now,
  client,
  problem,
  onRetry,
  onDevicesAndAccess,
  onRefresh,
  onConnected,
  onReread,
  onSaveMode,
  onForget,
  onForgotten,
  onAddRoute,
  onRemoveRoute,
  onAllowRelay,
}: ConnectionPageProps) {
  const t = useText();
  const h = t.host;
  const c = t.connection;
  const f = c.forgetDialog;
  const { name, local } = entry;
  const navigate = useNavigate();
  const [working, setWorking] = useState<{ readonly kind: Working; readonly address?: string } | null>(null);
  const busy = working !== null;
  const w = c.working;
  const runningOf = (kind: Working, label: string, address?: string) => (working?.kind === kind && working.address === address ? label : null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [dialogProblem, setDialogProblem] = useState<string | null>(null);
  // Said once, beside the button it is about.
  const [connectProblem, setConnectProblem] = useState<string | null>(null);
  // A change whose result is not known is the registry's to keep, for this Host wherever it is
  // shown (the page left and opened again too): checked by reading storage again, never made
  // again. Here only whether a check runs, and whether storage could not be read by it.
  const change = entry.unsettled === "connect" || entry.unsettled === "disconnect" ? { connected: entry.unsettled === "connect" } : null;
  const [unreadable, setUnreadable] = useState(false);
  // The forget dialog: asking (`ask`), or what a forget left; `held`: a credential was there.
  const [forget, setForget] = useState<{ readonly step: "ask" | ForgetLeft; readonly held: boolean; readonly unreadable: boolean } | null>(null);
  const [address, setAddress] = useState("");
  const [routeProblem, setRouteProblem] = useState<string | null>(null);
  // The relay: asking before it is allowed, and a choice that was not saved (said once).
  const [allowing, setAllowing] = useState(false);
  const [relayProblem, setRelayProblem] = useState<string | null>(null);

  // One change at a time.
  const run = async (kind: Working, work: () => Promise<void>, address?: string): Promise<void> => {
    setWorking({ kind, address });
    try {
      await work();
    } finally {
      setWorking(null);
    }
  };

  const connect = (connected: boolean) =>
    run(connected ? "reconnect" : "disconnect", async () => {
      setConnectProblem(null);
      setDialogProblem(null);
      try {
        await onConnected(connected);
        setDisconnecting(false);
      } catch (error) {
        if (leftBy(error)?.outcome === "unknown") {
          setDisconnecting(false);
          setUnreadable(false);
        } else if (connected) setConnectProblem(c.notChanged(true));
        else setDialogProblem(c.notChanged(false));
      }
    });

  const check = (pending: { readonly connected: boolean }) =>
    run("check", async () => {
      setUnreadable(false);
      try {
        const found = await onReread();
        // What storage holds decides: the change made, or not (then said once).
        if (found !== null && found.disconnected === pending.connected) setConnectProblem(c.notSaved(pending.connected));
      } catch {
        setUnreadable(true);
      }
    });

  const forgetNow = (held: boolean) =>
    run("forget", async () => {
      try {
        await onForget();
        setForget(null);
      } catch (error) {
        setForget({ step: forgetLeft(error, held), held, unreadable: false });
      }
    });

  // Not known whether the record went: read the saved Hosts again; gone, it is forgotten.
  const reload = (held: boolean, step: ForgetLeft) =>
    run("reload", async () => {
      try {
        const found = await onReread();
        if (found === null) {
          setForget(null);
          onForgotten();
        } else setForget({ step: held ? "record_left" : "only_record", held, unreadable: false });
      } catch {
        setForget({ step, held, unreadable: true });
      }
    });

  // A forget whose record's removal could not be told, the page left and opened again: read the
  // saved Hosts again; gone, it is forgotten; there still, it is as storage holds it.
  const forgetUnsettled = entry.unsettled === "forget" && forget === null;
  const recheck = () =>
    run("reload", async () => {
      setUnreadable(false);
      try {
        if ((await onReread()) === null) onForgotten();
      } catch {
        setUnreadable(true);
      }
    });

  const allowRelay = (allowed: boolean) =>
    run(allowed ? "allow" : "withdraw", async () => {
      setRelayProblem(null);
      try {
        await onAllowRelay(allowed);
        setAllowing(false);
      } catch {
        setRelayProblem(c.relay.failed);
      }
    });

  const routeFailed = (error: unknown) => {
    const kind = leftBy(error)?.kind;
    setRouteProblem(kind === "exists" ? c.routeExists : kind === "invalid" ? c.routeInvalid : c.routeFailed);
  };
  const changeRoute = (work: () => Promise<void>, after?: () => void, address?: string) =>
    run(
      "route",
      async () => {
        setRouteProblem(null);
        try {
          await work();
          after?.();
        } catch (error) {
          routeFailed(error);
        }
      },
      address,
    );

  const forgetDialog = (): { title: string; lead: string; body: ReactNode; action: ButtonProps; cancel: { label: string; onPress: () => void } } | null => {
    if (forget === null) return null;
    const { step, held } = forget;
    const back = { label: f.back, onPress: () => setForget({ step: "ask", held: entry.credential.state !== "none", unreadable: false }) };
    const forgetting = runningOf("forget", local ? w.removing : w.forgetting);
    const retry = (label: string): ButtonProps => ({ label, primary: true, disabled: busy, busy: forgetting, onPress: () => void forgetNow(held) });
    const confirm = (label: string): ButtonProps => ({ label, danger: "confirm", disabled: busy, busy: forgetting, onPress: () => void forgetNow(held) });
    const again = (label: string, left: ForgetLeft): ButtonProps => ({ label, primary: true, disabled: busy, busy: runningOf("reload", w.checking), onPress: () => void reload(held, left) });
    const unreadable = forget.unreadable ? <Body>{f.unreadable}</Body> : null;
    switch (step) {
      case "ask":
        return local
          ? {
              title: f.localTitle,
              lead: f.localLead(name),
              body: (
                <>
                  <FactCard fact={{ caption: f.localOnly, title: f.localOnlyTitle, lines: f.localOnlyLines }} />
                  {entry.credential.state === "none" ? null : <FactCard fact={{ caption: f.earlier, title: f.grantTitle, lines: [f.earlierLine] }} />}
                </>
              ),
              action: confirm(f.localConfirm),
              cancel: { label: f.localKeep, onPress: () => setForget(null) },
            }
          : {
              title: f.title(name),
              lead: f.lead(name),
              body: (
                <>
                  <FactCard fact={{ caption: f.avatar(name), title: f.avatarTitle, lines: [f.avatarLine] }} />
                  <FactCard fact={{ caption: f.grant, title: f.grantTitle, lines: [f.grantLine] }} />
                  <Body>{f.again}</Body>
                </>
              ),
              action: confirm(f.confirm),
              cancel: { label: f.keep, onPress: () => setForget(null) },
            };
      case "credential_left":
        return { title: f.credentialLeft.title(name), lead: f.credentialLeft.lead, body: null, action: retry(f.credentialLeft.action), cancel: back };
      case "credential_unknown":
        return { title: f.credentialUnknown.title, lead: f.credentialUnknown.lead, body: null, action: retry(f.credentialUnknown.action), cancel: back };
      case "record_left":
        return { title: f.recordLeft.title(name), lead: f.recordLeft.lead, body: unreadable, action: retry(f.recordLeft.action), cancel: back };
      case "record_unknown":
        return { title: f.recordUnknown.title, lead: f.recordUnknown.lead, body: unreadable, action: again(f.recordUnknown.action, step), cancel: back };
      case "only_record":
        return { title: f.onlyRecord.title, lead: f.onlyRecord.lead, body: null, action: retry(f.onlyRecord.action), cancel: back };
      case "only_record_unknown":
        return { title: f.onlyRecord.title, lead: f.onlyRecord.lead, body: <><Body>{f.onlyRecord.unknown}</Body>{unreadable}</>, action: again(f.onlyRecord.reload, step), cancel: back };
      case "failed":
        return { title: f.failed.title(name), lead: f.failed.lead, body: null, action: retry(f.failed.action), cancel: back };
    }
  };
  const asked = forgetDialog();

  const manual = entry.routes.filter((route) => route.source === "manual").length;
  const r = c.relay;
  // The Host offers a relay (its document lists a relay's route); its direct routes did not reach
  // it from here and this device has not allowed the relay: said beside the connection.
  const offered = !local && entry.routes.some((route) => relayRoute(route.address) !== null);
  const unused = offered && !entry.relayAllowed && !entry.disconnected && connection.link.state === "unreachable";
  const transport = transportFact(connection, now, client, h.facts);
  const taken = connection.route?.address ?? entry.address;

  return (
    <HostShell entry={entry} page="connection" problem={problem} onRetry={onRetry} onDevicesAndAccess={onDevicesAndAccess} >
      <HostHeading entry={entry} connection={connection} now={now} client={client} />

      {forgetUnsettled ? (
        <View style={styles.block} accessibilityLiveRegion="polite">
          <SettingsGroup title={f.recordUnknown.title}>
            <Body>{f.recordUnknown.lead}</Body>
            {unreadable ? <Body>{f.unreadable}</Body> : null}
          </SettingsGroup>
          <ButtonRow>
            <Button label={f.recordUnknown.action} primary disabled={busy} busy={runningOf("reload", w.checking)} onPress={() => void recheck()} />
          </ButtonRow>
        </View>
      ) : null}

      {change !== null ? (
        <View style={styles.block} accessibilityLiveRegion="polite">
          <SettingsGroup title={c.checking.title}>
            <Body>{c.checking.lead}</Body>
            <FactCard fact={{ caption: local ? c.checking.captionLocal : c.checking.caption, title: c.checking.value, lines: [c.checking.line], tone: "waiting" }} />
            <Body>{local ? c.checking.noteLocal : c.checking.note}</Body>
            {unreadable ? <Body>{c.checking.unreadable}</Body> : null}
          </SettingsGroup>
          <ButtonRow>
            <Button label={c.checking.action} primary disabled={busy} busy={runningOf("check", c.checking.busy)} onPress={() => void check(change)} />
          </ButtonRow>
        </View>
      ) : null}

      {/* The connection's evidence (C06): one panel, each fact as its own check says it. */}
      <View style={styles.block}>
        {/* Checking again sits by what it checks (Figma C04's Refresh). */}
        <SettingsGroup title={h.pages.connection} action={refreshAction(connection, onRefresh, h)}>
          <RowGroup>
            <InfoRow {...info(c.inUse, routesFact(connection, entry, now, client, h.facts), h.facts)} />
            {local ? (
              <InfoRow label={c.address} value={c.localReach} lines={[c.localReachLine, c.separate]} />
            ) : (
              <>
                {/* The address to copy as it is, then what secures it: the TLS key in use (pinned,
                    listed or not, or not trusted) to compare or copy, never the identity's key. */}
                <InfoRow label={c.address} value={taken ?? c.noAddress} technical={taken !== null} lines={[c.separate]} />
                <InfoRow {...info(h.facts.transport.caption, transport, h.facts, client.kind === "browser" ? [c.browser] : [])} />
              </>
            )}
            <InfoRow {...info(c.identity, identityFact(connection, entry, now, h.facts), h.facts)} />
            <InfoRow {...info(c.compatibility, compatibilityFact(connection, now, h.facts), h.facts)} />
            <InfoRow {...info(c.access, authorizationFact(connection, entry, now, h.facts), h.facts)} />
            <InfoRow {...info(h.facts.host.caption, hostFact(connection, now, h.facts), h.facts)} />
          </RowGroup>
        </SettingsGroup>
        {unused ? (
          <>
            <FactCard fact={{ caption: r.offered, title: r.unused, lines: r.offeredLines, tone: "waiting" }} />
            <ButtonRow>
              <Button label={r.allow} primary disabled={busy} onPress={() => setAllowing(true)} />
            </ButtonRow>
          </>
        ) : null}
      </View>

      {/* This Host's pages implemented here (C06 Related pages); Avatar and Doctor come with theirs. */}
      <View style={styles.block}>
        <SettingsGroup title={c.related}>
          <RowGroup>
            <SettingRow label={h.pages.setup} detail={h.setupDetail} onPress={() => navigate.replace(paths.hostSetup(entry.id))} />
          </RowGroup>
        </SettingsGroup>
      </View>

      {/* What this device keeps for it, then its actions, apart from the facts (C06 Saved on this
          device): disconnecting is Secondary, forgetting DangerQuiet. */}
      <View style={styles.block}>
        <SettingsGroup title={c.saved}>
          {entry.disconnected ? <FactCard fact={{ caption: h.pages.connection, title: c.disconnected, lines: local ? c.disconnectedLocal : c.disconnectedLines, tone: "inactive" }} /> : null}
          <RowGroup>
            {onSaveMode !== undefined && entry.credential.persistence !== null ? (
              <SettingRow label={c.saveMode} value={t.saveMode.modes[entry.credential.persistence]} detail={c.saveModeLine} onPress={onSaveMode} />
            ) : null}
            <InfoRow
              label={c.savedIdentity}
              value={entry.identity.state === "confirmed" ? c.confirmed : c.notConfirmed}
              code={entry.identity.fingerprint}
              lines={[c.hostId(entry.identity.hostId), ...(entry.identity.confirmedAt === null ? [] : [c.confirmedAt(dateTime(entry.identity.confirmedAt))])]}
            />
            {local ? (
              <InfoRow label={c.localAccess} value={h.facts.authorization.owner} lines={localAccess(entry, c)} />
            ) : (
              <InfoRow label={c.savedAccess} value={c.savedAccessStates[entry.credential.state]} lines={savedAccess(entry, c)} />
            )}
            {offered || entry.relayAllowed ? (
              <InfoRow label={r.label} value={entry.relayAllowed ? r.allowed : r.notAllowed} lines={entry.relayAllowed ? [...r.allowedLines, r.withdrawNote] : r.notAllowedLines} />
            ) : null}
          </RowGroup>
          {entry.disconnected ? null : <Body>{local ? c.disconnectNoteLocal : c.disconnectNote}</Body>}
          <Body>{local ? c.savedLineLocal : c.savedLine}</Body>
        </SettingsGroup>
        <ButtonRow>
          {change !== null ? null : entry.disconnected ? (
            <Button label={c.reconnect} primary disabled={busy} busy={runningOf("reconnect", w.reconnecting)} onPress={() => void connect(true)} />
          ) : (
            <Button
              label={c.disconnect}
              disabled={busy}
              onPress={() => {
                setDialogProblem(null);
                setConnectProblem(null);
                setDisconnecting(true);
              }}
            />
          )}
          {entry.relayAllowed ? <Button label={r.withdraw} disabled={busy} busy={runningOf("withdraw", w.withdrawing)} onPress={() => void allowRelay(false)} /> : null}
          {offered && !entry.relayAllowed && !unused ? <Button label={r.allow} disabled={busy} onPress={() => setAllowing(true)} /> : null}
          {forgetUnsettled ? null : <Button label={local ? c.removeLocal : c.forget} danger="quiet" disabled={busy} onPress={() => setForget({ step: "ask", held: entry.credential.state !== "none", unreadable: false })} />}
        </ButtonRow>
        {connectProblem !== null ? <Body>{connectProblem}</Body> : null}
        {relayProblem !== null && !allowing ? <Body>{relayProblem}</Body> : null}
      </View>

      {/* What the design has no place for yet, kept as it works. */}
      {local ? null : (
        <View style={styles.block}>
          <SettingsGroup title={c.routes}>
            <Body>{c.routesNote}</Body>
            {entry.routes.length === 0 ? <FactCard fact={{ caption: c.routes, title: c.noRoutes, lines: [c.noRoutesLine] }} /> : null}
            <RowGroup>
              {entry.routes.map((route) => {
                const preferred = Object.entries(entry.preferred)
                  .filter(([, chosen]) => chosen === route.address)
                  .map(([network]) => network);
                const source = route.source === "manual" ? c.enteredHere : c.listed;
                return (
                  <InfoRow
                    key={route.address}
                    label={connection.route?.address === route.address ? c.takenLast(source) : source}
                    value={route.address}
                    lines={[route.trust === null ? c.notReached : c.trustedBy[route.trust.kind], ...(preferred.length > 0 ? [c.triedFirst(preferred.join(", "))] : [])]}
                  />
                );
              })}
            </RowGroup>
          </SettingsGroup>
          <ButtonRow>
            {entry.routes
              .filter((route) => route.source === "manual" && (manual > 1 || entry.routes.length > 1))
              .map((route) => (
                <Button
                  key={route.address}
                  label={c.remove(route.address)}
                  disabled={busy}
                  busy={runningOf("route", w.saving, route.address)}
                  onPress={() => void changeRoute(() => onRemoveRoute(route.address), undefined, route.address)}
                />
              ))}
          </ButtonRow>
          <Field label={c.addRoute} value={address} onChange={setAddress} placeholder="https://my-computer.local:8092" note={c.addRouteNote} problem={routeProblem} />
          <ButtonRow>
            <Button label={c.addRouteButton} disabled={busy || address.trim() === ""} busy={runningOf("route", w.saving)} onPress={() => void changeRoute(() => onAddRoute(address.trim()), () => setAddress(""))} />
          </ButtonRow>
        </View>
      )}

      <Dialog
        visible={disconnecting}
        title={local ? c.dialog.localTitle : c.dialog.title(name)}
        lead={local ? c.dialog.localLead(name) : c.dialog.lead}
        onCancel={{ label: local ? c.dialog.localKeep : c.dialog.keep, onPress: () => setDisconnecting(false) }}
        actions={[{ label: c.dialog.confirm, disabled: busy, busy: runningOf("disconnect", w.disconnecting), onPress: () => void connect(false) }]}
      >
        {local ? (
          <>
            <FactCard fact={{ caption: c.dialog.localStays, title: c.dialog.localStaysTitle }} />
            <FactCard fact={{ caption: c.dialog.localOnly, title: c.dialog.localOnlyTitle, lines: [c.dialog.localOnlyLine] }} />
          </>
        ) : (
          <>
            <FactCard fact={{ caption: c.dialog.avatar(name), title: c.dialog.avatarTitle, lines: [c.dialog.avatarLine] }} />
            <FactCard fact={{ caption: c.dialog.saved, title: c.dialog.savedTitle, lines: [c.dialog.savedLine] }} />
          </>
        )}
        {dialogProblem !== null ? <Body>{dialogProblem}</Body> : null}
      </Dialog>

      <Dialog
        visible={allowing}
        title={r.dialog.title(name)}
        lead={r.dialog.lead}
        onCancel={{ label: r.dialog.keep, onPress: () => setAllowing(false) }}
        actions={[{ label: r.dialog.confirm, disabled: busy, busy: runningOf("allow", w.allowing), onPress: () => void allowRelay(true) }]}
      >
        <FactCard fact={{ caption: r.dialog.seesCaption, title: r.dialog.seesTitle, lines: [r.dialog.seesLine] }} />
        {relayProblem !== null ? <Body>{relayProblem}</Body> : null}
      </Dialog>

      <Dialog visible={asked !== null} title={asked?.title ?? ""} lead={asked?.lead} onCancel={asked?.cancel ?? { label: f.keep, onPress: () => setForget(null) }} actions={asked === null ? [] : [asked.action]}>
        {asked?.body}
      </Dialog>
    </HostShell>
  );
}

/**
 * The page is one Host's: its dialogs, the route being typed, what is under way and what failed
 * are that Host's. Another Host shown in its place (the same route, another ID) is a page of its
 * own: an operation still under way for the first ends as it does, and reports to no page.
 */
export function HostConnectionScreen(props: ConnectionPageProps) {
  return <ConnectionPage key={props.entry.id} {...props} />;
}

/** This computer's Host's local record removed from its own page (Figma LC04): the Host and its
 * management service are as they were; AlphaAvatar can find it again. */
export function LocalRecordRemoved({ onHosts, onFind }: { readonly onHosts: () => void; readonly onFind: () => void }) {
  const r = useText().connection.forgetDialog.removed;
  return (
    <AppSettingsShell page="hosts" inner={r.title} footer={{ actions: [{ label: r.hosts, onPress: onHosts }, { label: r.find, onPress: onFind, primary: true }] }}>
      <PageHeading title={r.title} lead={r.lead} />
      <FactCard outlined fact={{ caption: r.caption, title: r.value, tone: "inactive" }} />
      <View style={styles.block}>
        <Body>{r.line}</Body>
      </View>
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  block: { gap: space.sm, marginTop: space.lg },
});
