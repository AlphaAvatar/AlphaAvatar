/**
 * A Host's Overview (Figma C05: "28 / Management / C05", Laptop 4516:92898, Mobile 4516:97137):
 * its name, how it is reached and how its connection stands; Connection details, a page of its
 * own; and what is on this Host: the Avatar's state as read (it has no page here yet) and Devices &
 * access where this device may open it. A state that calls for attention (another identity, this
 * device's access refused or not there, versions apart) shows its fact, with the one step this
 * App can take: never pairing again for a 403. Read-only otherwise. Until the Avatar page takes
 * them, what the Avatar runs with, what is saved and a restart waited for are kept here, folded.
 */
import { useState } from "react";
import { Platform, StyleSheet, Text, View, type TextStyle } from "react-native";

import { ButtonRow, FactCard, StateDot, type FactModel } from "../../../../../components/content/blocks";
import { Button, type ButtonProps } from "../../../../../components/controls/inputs";
import { SettingRow, SettingsGroup } from "../../../../../components/controls/settings-rows";
import { ago, authorizationFact, avatarFact, compatibilityFact, connectionInUse, identityFact, linkFact, restartFact, runningConfigFact, savedConfigFact, type FactText } from "../../../../../components/host/facts";
import { useLayout } from "../../../../../components/shell/layout";
import { paths, useNavigate, type Navigate } from "../../../../../components/shell/navigation";
import { useText, type Messages } from "../../../../../i18n";
import type { ConnectionState } from "../../../../../services/connection/connection-view";
import type { HostEntry } from "../../../../../services/hosts/host-registry";
import { colors, radius, space, type } from "../../../../../theme";
import { HostShell } from "../../../shells";
import type { HostPageProps } from "../page";

/** A long name wraps between words; only a word wider than the line breaks (Web). */
const WRAP = (Platform.OS === "web" ? { overflowWrap: "break-word" } : {}) as TextStyle;

/** The heading of a Host's own pages (Figma C05): its name, how it is reached, and how its
 * connection stands, with when it was last checked. */
export function HostHeading({ entry, connection, now, client }: Pick<HostPageProps, "entry" | "connection" | "now" | "client">) {
  const h = useText().host;
  const { compact } = useLayout();
  const { title, tone } = linkFact(connection, client, h.facts);
  const { checkedAt } = connection.link;
  return (
    <View style={styles.heading}>
      <Text accessibilityRole="header" style={[compact ? type.headingMedium : type.headingLarge, styles.name, WRAP]}>
        {entry.name}
      </Text>
      <Text style={styles.kind}>{entry.local ? h.thisComputer : h.remote}</Text>
      <View style={styles.status}>
        {tone !== undefined ? <StateDot tone={tone} /> : null}
        <Text style={styles.state}>{title}</Text>
        {checkedAt !== null ? <Text style={styles.checked}>{h.facts.checked(ago(checkedAt, now, h.facts))}</Text> : null}
      </View>
    </View>
  );
}

/** The next step a fact calls for, when this App can take it: never pairing again for a 403. */
export function nextStep(entry: HostEntry, connection: ConnectionState, navigate: Pick<Navigate, "go" | "replace">, onContinuePairing: () => void, text: Messages["host"]["next"]): ButtonProps | null {
  const { link, identity, authorization } = connection;
  const review = { label: text.reviewIdentity, onPress: () => navigate.replace(paths.hostConnection(entry.id)), primary: true };
  const changed = identity.freshness === "current" && identity.value.state === "changed";
  // This computer's Host: no route, no pairing; only another identity calls for anything.
  if (entry.local) return changed ? review : null;
  if (entry.credential.state === "pairing") return { label: text.continuePairing, onPress: onContinuePairing, primary: true };
  if (link.state === "unreachable" && link.reason === "no_route") return { label: text.addRoute, onPress: () => navigate.replace(paths.hostConnection(entry.id)), primary: true };
  if (changed) return review;
  const pair = { label: text.pairAgain, onPress: () => navigate.go(paths.pair({ address: entry.address ?? undefined })), primary: true };
  if (authorization.freshness === "current" && authorization.value.state === "rejected") return authorization.value.cleanup === "cleared" ? pair : null;
  if (entry.credential.state === "none") return { ...pair, label: text.pair };
  return null;
}

/** The facts a state calls attention to: another identity answering (or none shown), this App and
 * the Host apart, this device's access refused, held back or unreadable, or not there at all. */
function attention(entry: HostEntry, connection: ConnectionState, now: number, text: FactText): FactModel[] {
  const { identity, compatibility, authorization } = connection;
  const facts: FactModel[] = [];
  if (identity.freshness === "current" && (identity.value.state === "changed" || identity.value.state === "unverified")) facts.push(identityFact(connection, entry, now, text));
  if (compatibility.freshness === "current" && compatibility.value.state !== "compatible") facts.push(compatibilityFact(connection, now, text));
  const refused = authorization.freshness === "current" && authorization.value.state !== "authorized" && authorization.value.state !== "owner";
  if (refused || (!entry.local && entry.credential.state === "none")) facts.push(authorizationFact(connection, entry, now, text));
  return facts;
}

export function HostOverviewScreen({ entry, connection, now, client, problem, onRetry, onContinuePairing, onDevicesAndAccess }: HostPageProps & { readonly onContinuePairing: () => void }) {
  const navigate = useNavigate();
  const h = useText().host;
  const { sidebar } = useLayout();
  const next = nextStep(entry, connection, navigate, onContinuePairing, h.next);
  const avatar = avatarFact(connection, now, h.facts);
  // What runs, what is saved, and a restart waited for: folded, its summary said (until the
  // Avatar page takes them; Figma C05 has no place for them yet).
  const [running, setRunning] = useState(false);
  const runs = runningConfigFact(connection, now, h.facts);
  const restart = restartFact(connection, now, h.facts);
  const required = connection.avatar.freshness !== "unknown" && connection.avatar.value.restart_required;
  // Devices & access: this computer's Host in the application's own window; a remote one once
  // this device is paired and confirmed with it (as the section's own list has it).
  const access = entry.local
    ? (onDevicesAndAccess ?? null)
    : entry.credential.state === "held" && entry.credential.stage === "confirmed"
      ? () => navigate.replace(paths.hostAccess(entry.id))
      : null;
  return (
    <HostShell entry={entry} page="overview" onDevicesAndAccess={onDevicesAndAccess} problem={problem} onRetry={onRetry} footer={next === null ? undefined : { actions: [next] }}>
      <HostHeading entry={entry} connection={connection} now={now} client={client} />
      {attention(entry, connection, now, h.facts).map((fact) => (
        <View key={fact.caption} style={styles.attention}>
          <FactCard outlined fact={fact} />
        </View>
      ))}
      <SettingsGroup title={h.connectionGroup}>
        <View style={styles.rows}>
          <SettingRow label={h.pages.connection} detail={connectionInUse(connection, entry, client, h.facts).join("\n")} onPress={() => navigate.replace(paths.hostConnection(entry.id))} />
        </View>
      </SettingsGroup>
      <View style={styles.gap} />
      <SettingsGroup title={h.onThisHost}>
        <View style={styles.rows}>
          {/* The Avatar has no page here yet: its state as read, and nothing to open. */}
          <SettingRow label={h.avatar} detail={[avatar.title, ...(avatar.lines ?? [])].join("\n")} />
          {access === null ? null : <SettingRow label={h.devicesAndAccess} detail={h.devicesAndAccessDetail} onPress={access} />}
        </View>
      </SettingsGroup>
      <View style={styles.gap} />
      <SettingsGroup title={h.running}>
        {running ? null : <Text style={styles.summary}>{[runs.title, ...(required ? [restart.title] : [])].join(" · ")}</Text>}
        <ButtonRow>
          <Button label={running ? h.runningHide : h.runningShow} expanded={running} onPress={() => setRunning(!running)} />
        </ButtonRow>
        {running ? (
          <View style={styles.folded}>
            <FactCard fact={runs} />
            <FactCard fact={savedConfigFact(connection, now, h.facts)} />
            <FactCard fact={restart} />
            <Text style={styles.summary}>{h.runningNote}</Text>
          </View>
        ) : null}
      </SettingsGroup>
      {sidebar === null ? (
        <>
          {/* Without the navigation column, the Host's other pages implemented here (C05 Mobile). */}
          <View style={styles.gap} />
          <SettingsGroup title={h.more}>
            <View style={styles.rows}>
              <SettingRow label={h.pages.setup} detail={h.setupDetail} onPress={() => navigate.replace(paths.hostSetup(entry.id))} />
            </View>
          </SettingsGroup>
        </>
      ) : null}
    </HostShell>
  );
}

const styles = StyleSheet.create({
  heading: { gap: space.xxs, marginBottom: space.lg },
  name: { color: colors.text },
  kind: { ...type.body, color: colors.textSecondary },
  status: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space.xs, marginTop: space.xxs },
  state: { ...type.labelMedium, color: colors.text },
  checked: { ...type.body, color: colors.textSecondary },
  attention: { marginBottom: space.md },
  summary: { ...type.body, color: colors.textSecondary, marginBottom: space.xs },
  folded: { gap: space.sm, marginTop: space.sm },
  gap: { height: space.md },
  // Figma's grouped rows: one surface, the rows joined by their hairlines (as the Hosts' list).
  rows: { backgroundColor: colors.choice, borderRadius: radius.md, overflow: "hidden" },
});
