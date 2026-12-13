import { useState, type ReactNode } from "react";
import { StyleSheet, Text } from "react-native";

import { FactCard, Note, PageHeading, Panel } from "../../../../../../components/content/blocks";
import { Field } from "../../../../../../components/controls/inputs";
import { ChoiceGroup, ChoiceRow } from "../../../../../../components/controls/settings-rows";
import { useText } from "../../../../../../i18n";
import { InvitationError, parseInvitation, type InvitationProblem } from "../../../../../../protocol";
import type { PairingTarget } from "../../../../../../services/pairing/pairing";
import { colors, space, type } from "../../../../../../theme";
import { AddHostShell } from "../../AddHostShell";

/** Where to start: an invitation pasted (C19), or an address and code entered by hand (C21). */
export type EntryMode = "invite" | "manual";

/** What could not be used: an invitation's problem, or an address this App cannot take. */
export type EntryProblem = InvitationProblem | "address";

/** Where to start (Figma C19, C21; C20 when what was given is no invitation). Scanning, getting
 * AlphaAvatar and the other ways in are Add a Host's own rows (D00). */
export function PairingEntry({
  deviceName,
  start,
  problem,
  mode,
  onMode,
  address: given = "",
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
  /** The address already filled in (pairing a saved Host again). */
  readonly address?: string;
  readonly onClose: () => void;
  /** Add a Host (D00): the previous step. */
  readonly onAddHost: () => void;
  readonly banner?: ReactNode;
}) {
  const x = useText().add.entry;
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
        footer={{ actions: [{ label: x.manual, onPress: again("manual") }, { label: x.openInvitation, onPress: again("invite"), primary: true }] }}
      >
        <PageHeading eyebrow={x.eyebrow} title={x.invalid[invalid]} lead={invalid === "address" ? x.addressLead : x.invalidLead} />
        <Panel>
          <FactCard fact={{ caption: x.nothingSent, title: x.useInvitation, lines: [x.useInvitationLine] }} />
        </Panel>
      </AddHostShell>
    );
  }

  if (mode === "invite") {
    const empty = invitation.trim() === "";
    return (
      <AddHostShell
        step={0}
        title={x.invite.title}
        onClose={onClose}
        banner={banner}
        footer={{ actions: [{ label: x.previous, onPress: onAddHost }, { label: x.continueChecking, onPress: openInvitation, primary: true, disabled: empty }] }}
      >
        <PageHeading eyebrow={x.eyebrow} title={x.invite.title} lead={x.invite.lead} />
        <Panel side={<Note title={x.invite.checkTitle}>{x.invite.check}</Note>}>
          <Field label={x.invite.field} value={invitation} onChange={setInvitation} placeholder={x.invite.placeholder} multiline note={empty ? x.invite.note : x.invite.entered} />
        </Panel>
      </AddHostShell>
    );
  }

  return (
    <AddHostShell
      step={0}
      title={x.manualPage.title}
      onClose={onClose}
      banner={banner}
      footer={{
        actions: [
          {
            label: x.manualPage.check,
            onPress: () => start({ address, routes: [address], code, generation: null, expected: null }, name.trim() || deviceName),
            primary: true,
            disabled: address.trim() === "" || code.trim() === "",
          },
        ],
      }}
    >
      <PageHeading eyebrow={x.eyebrow} title={x.manualPage.title} lead={x.manualPage.lead} />
      <Panel
        side={
          <>
            <Note title={x.manualPage.credentialsTitle}>{x.manualPage.credentials}</Note>
            <Note title={x.manualPage.advancedTitle}>{x.manualPage.advanced}</Note>
          </>
        }
      >
        <Field label={x.manualPage.address} value={address} onChange={setAddress} placeholder="https://my-computer.local:8091" note={x.manualPage.addressNote} />
        <Field label={x.manualPage.code} value={code} onChange={setCode} placeholder="ABCD-EFGH" note={x.manualPage.codeNote} />
        <Field label={x.manualPage.name} value={name} onChange={setName} note={x.manualPage.nameNote} />
      </Panel>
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
  heading: { ...type.reading, color: colors.text, marginTop: space.md, marginBottom: space.xs },
  note: { ...type.body, color: colors.textSecondary, marginTop: space.sm },
});
