import { useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ButtonColumn, FactCard, PageHeading, Panel } from "../../../../../../components/content/blocks";
import { Button, Field } from "../../../../../../components/controls/inputs";
import { ChoiceGroup, ChoiceRow, InfoRow, RowGroup, SettingRow } from "../../../../../../components/controls/settings-rows";
import { useNavigate } from "../../../../../../components/shell/navigation";
import { useText } from "../../../../../../i18n";
import { InvitationError, parseInvitation, type InvitationProblem } from "../../../../../../protocol";
import type { PairingTarget } from "../../../../../../services/hosts/add/pairing/pairing";
import { colors, space, type } from "../../../../../../theme";
import { AddHostShell } from "../../AddHostShell";

/** Where to start: an invitation pasted (C19), or an address and code entered by hand (C21). */
export type EntryMode = "invite" | "manual";

/** What could not be used: an invitation's problem, or an address this App cannot take. */
export type EntryProblem = InvitationProblem | "address";

/** A found device's address as K3 shows it: its host, without the scheme or the port. */
function hostOf(address: string): string {
  try {
    return new URL(address).hostname || address;
  } catch {
    return address;
  }
}

/** Where to start (Figma KL 5948:25196, KM 5948:25198; K3 5948:25263, a device found nearby; C20
 * when what was given is no invitation): the field, Review device (which checks the device the
 * details name, then shows it for review), and the other way in as a row. Add a Host is the page
 * above in Settings' path; in the first use, where no path shows it, an invitation's page keeps its
 * Previous step back to it. A device found nearby says what finding it means, offers scanning or
 * opening an invitation instead, and has Nearby as the page before. Scanning, getting AlphaAvatar
 * and the other ways in are Add a Host's own rows (K0). */
export function PairingEntry({
  deviceName,
  start,
  problem,
  mode,
  onMode,
  address: given = "",
  found,
  onClose,
  onAddHost,
  banner,
}: {
  readonly deviceName: string;
  /** Begin with what was entered: the name the Host's user sees (an invitation's: this device's). */
  readonly start: (target: Omit<PairingTarget, "persistence" | "deviceName" | "kind">, deviceName: string) => void;
  readonly problem: EntryProblem | null;
  readonly mode: EntryMode;
  readonly onMode: (mode: EntryMode) => void;
  /** The address already filled in (pairing a saved Host again, or a device found nearby). */
  readonly address?: string;
  /** The address is a device found nearby (Figma K3): what finding it means, the other ways in,
   * and Nearby as the page before. */
  readonly found?: {
    readonly scans: boolean;
    readonly onScan: () => void;
    readonly onNearby: () => void;
    /** The saved Host whose ID the device announced: a hint, checked only by Review device. */
    readonly savedName: string | null;
  };
  readonly onClose: () => void;
  /** Add a Host (D00): the previous step. */
  readonly onAddHost: () => void;
  readonly banner?: ReactNode;
}) {
  const words = useText().add;
  const x = words.entry;
  // The page above shows Add a Host where Settings opened this; in the first use, a step back does.
  const underSettings = useNavigate().below("onboarding") === "settings";
  const back = underSettings ? null : <Button label={x.previous} onPress={onAddHost} />;
  const [invitation, setInvitation] = useState("");
  const [address, setAddress] = useState(given);
  const [code, setCode] = useState("");
  const [name, setName] = useState(deviceName);
  const [invalid, setInvalid] = useState<EntryProblem | null>(problem);

  const openInvitation = () => {
    try {
      const { url, routes, code: shown, generation, identityKey, spki, expiresAt } = parseInvitation(invitation);
      start({ address: url, routes, code: shown, generation, expected: { identityKey, spki, expiresAt } }, deviceName);
    } catch (error) {
      if (!(error instanceof InvitationError)) throw error;
      setInvalid(error.problem);
    }
  };
  const again = (next: EntryMode) => () => {
    setInvalid(null);
    onMode(next);
  };

  if (invalid !== null) {
    // C20: nothing was read as an invitation, and nothing was sent.
    return (
      <AddHostShell
        step={0}
        title={x.invalid[invalid]}
        onClose={onClose}
        banner={banner}
        footer={{ actions: [{ label: x.openInvitation, onPress: again("invite"), primary: true }, { label: x.manual, onPress: again("manual") }] }}
      >
        <PageHeading title={x.invalid[invalid]} lead={invalid === "address" ? x.addressLead : x.invalidLead} />
        <Panel>
          <FactCard fact={{ caption: x.nothingSent, title: x.useInvitation, lines: [x.useInvitationLine] }} />
        </Panel>
      </AddHostShell>
    );
  }

  if (mode === "invite") {
    const empty = invitation.trim() === "";
    return (
      <AddHostShell step={0} title={x.invite.title} onClose={onClose} banner={banner}>
        <PageHeading title={x.invite.title} lead={x.invite.lead} />
        <View style={styles.blocks}>
          <Field label={x.invite.field} value={invitation} onChange={setInvitation} placeholder={x.invite.placeholder} multiline />
          <ButtonColumn>
            <Button label={x.review} onPress={openInvitation} primary disabled={empty} />
            {back}
          </ButtonColumn>
          <RowGroup>
            <SettingRow icon="server" label={x.invite.instead} detail={x.invite.insteadDetail} onPress={() => onMode("manual")} />
          </RowGroup>
        </View>
      </AddHostShell>
    );
  }

  // K3: the device found nearby, its address filled in; KM otherwise.
  const f = x.foundPage;
  const title = found === undefined ? x.manualPage.title : f.title;
  return (
    <AddHostShell step={0} title={title} up={found === undefined ? undefined : { label: f.nearby, onPress: found.onNearby }} onClose={onClose} banner={banner}>
      <PageHeading title={title} lead={found === undefined ? x.manualPage.lead : f.lead} />
      <View style={styles.blocks}>
        <Field label={x.manualPage.address} value={address} onChange={setAddress} placeholder="https://my-computer.local:8091" />
        <Field label={x.manualPage.code} value={code} onChange={setCode} placeholder="ABCD-EFGH" />
        <Field label={x.manualPage.name} value={name} onChange={setName} note={x.manualPage.nameNote} />
        <ButtonColumn>
          <Button
            label={x.review}
            onPress={() => start({ address, routes: [address], code, generation: null, expected: null }, name.trim() || deviceName)}
            primary
            disabled={address.trim() === "" || code.trim() === ""}
          />
          {/* K3's page before, Nearby: in Settings' path there; in the first use, a step back. */}
          {found !== undefined && !underSettings ? <Button label={x.previous} onPress={found.onNearby} /> : null}
        </ButtonColumn>
        {found !== undefined ? (
          <RowGroup>
            {/* Being found proves neither pairing nor identity: nothing here is checked yet. */}
            <InfoRow label={hostOf(given)} value={f.found} lines={[...(found.savedName === null ? [] : [f.savedHint(found.savedName)]), f.grants]} />
            {found.scans ? (
              <SettingRow icon="qr-code" label={f.scan} detail={f.scanDetail} onPress={found.onScan} />
            ) : (
              <SettingRow icon="qr-code" label={words.welcome.noScan} detail={words.welcome.noScanDetail} onPress={found.onScan} />
            )}
            <SettingRow icon="link" label={f.link} detail={f.linkDetail} onPress={() => onMode("invite")} />
          </RowGroup>
        ) : null}
      </View>
    </AddHostShell>
  );
}

/**
 * Where a browser keeps this device's access (Figma C21B 4310:10470, its final instance
 * 4516:91422): this tab (the default) or remembered, chosen before anything is checked or kept,
 * for an invitation opened as a link, pasted, or an address and code. `failed`: a request this
 * device could not keep in that save mode (O29): nothing was sent.
 */
export function SaveChoice({ failed, onContinue, onClose, banner }: { readonly failed?: "session" | "remembered"; readonly onContinue: (persistence: "session" | "remembered") => void; readonly onClose: () => void; readonly banner?: ReactNode }) {
  const s = useText().add.save;
  const [chosen, choose] = useState<"session" | "remembered">("session");
  const title = failed === undefined ? s.title : s.failedTitle;
  return (
    <AddHostShell step={0} title={title} onClose={onClose} banner={banner} footer={{ actions: [{ label: s.continue, onPress: () => onContinue(chosen), primary: true }] }}>
      <PageHeading title={title} lead={failed === undefined ? s.lead : s.failedLead(s.modes[failed])} />
      <FactCard fact={{ caption: s.caption, title: s.tabTitle, lines: [s.tab] }} />
      <Text accessibilityRole="header" style={styles.heading}>
        {s.group}
      </Text>
      <ChoiceGroup label={s.group}>
        <ChoiceRow label={s.modes.session} chosen={chosen === "session"} onPress={() => choose("session")} />
        <ChoiceRow label={s.modes.remembered} chosen={chosen === "remembered"} onPress={() => choose("remembered")} />
      </ChoiceGroup>
      <Text style={styles.note}>{s.note}</Text>
      <Text style={styles.note}>{s.storage}</Text>
    </AddHostShell>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: space.lg },
  heading: { ...type.reading, color: colors.text, marginTop: space.md, marginBottom: space.xs },
  note: { ...type.body, color: colors.textSecondary, marginTop: space.sm },
});
