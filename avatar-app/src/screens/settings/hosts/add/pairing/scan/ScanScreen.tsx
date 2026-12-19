/**
 * Scanning the computer's code (Figma Add Host C16, C16a–c; C17 and its Settings page; O20): the camera
 * reads a QR code, and an AlphaAvatar invitation in it is handed on (`onInvitation`) to be opened
 * as a link the system opens is: the same check, review, request and saving, the same dedup and
 * queue (whatever it says of the invitation, its expiry included, is that flow's). Nothing is sent
 * from here. A code that is no invitation, or one this App cannot read, is said so, and scanning
 * goes on. The camera runs only while the page is in use (`active`); its access is asked once,
 * refused it is changed in Settings, and the other ways in stay: the invitation opened or pasted,
 * the address and code entered; cancelling returns to Add a Host (D00). Scanning is one session at a time: a code is taken only from the
 * session it was read in, while that lasts, so nothing read before the page was hidden, the App
 * left, the camera's access lost or the page gone is, even once scanning starts again. Once one
 * invitation is taken (`onInvitation` says so), or the page is left by its own buttons, nothing
 * read later is; one refused leaves scanning as it was.
 */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ButtonColumn, FactCard, PageHeading, Panel } from "../../../../../../components/content/blocks";
import { Button, type ButtonProps } from "../../../../../../components/controls/inputs";
import { RowGroup, SettingRow, SettingsGroup } from "../../../../../../components/controls/settings-rows";
import { useNavigate } from "../../../../../../components/shell/navigation";
import { useText } from "../../../../../../i18n";
import { InvitationError, parseInvitation, type InvitationProblem } from "../../../../../../protocol";
import { colors, radius, space, type } from "../../../../../../theme";
import { AddHostShell } from "../../AddHostShell";

/** The camera's access, as the route reads it (`checking`: not known yet): granted, not asked
 * yet, refused (Settings only), or no camera here. */
export type ScanAccess = "granted" | "undetermined" | "denied" | "unavailable" | "checking";

/** The camera's view, as the route gives it: running and reading only while `active`. */
export interface ScanPreviewProps {
  readonly active: boolean;
  readonly onCode: (text: string) => void;
}

export function ScanScreen({
  access,
  Preview,
  active,
  onAsk,
  onSettings,
  onCheck = null,
  onInvitation,
  onOpenInvitation,
  onManual,
  onCancel,
  onClose,
}: {
  readonly access: ScanAccess;
  /** The camera's view (where the platform has one). */
  readonly Preview: ComponentType<ScanPreviewProps> | null;
  /** Whether the page is in use (shown, the App in the foreground): the camera runs only then. */
  readonly active: boolean;
  readonly onAsk: () => void;
  /** This App's page in the system's Settings; none where there is no such page. */
  readonly onSettings: (() => void) | null;
  /** Read the camera's access again (no camera found: one connected since); none where this App
   * has no camera to look for. */
  readonly onCheck?: (() => void) | null;
  /** An invitation read: opened as a link is (`text`, as read). Says whether it was taken:
   * refused (the page no longer shown, the App not active by then), scanning goes on as if it
   * had not been read. */
  readonly onInvitation: (text: string) => boolean;
  /** The invitation opened or pasted instead (C19). */
  readonly onOpenInvitation: () => void;
  /** The address and code entered instead. */
  readonly onManual: () => void;
  /** Scanning cancelled: back to Add a Host (D00). */
  readonly onCancel: () => void;
  readonly onClose: () => void;
}) {
  const s = useText().add.scan;
  const [problem, setProblem] = useState<InvitationProblem | null>(null);
  // Handed on, or the page left: nothing read since is. The same code read again and again (the
  // camera reads it many times a second) is read once in a session.
  const done = useRef(false);
  const last = useRef<string | null>(null);
  // The session scanning now (null: none), and the one the camera's view is given.
  const scanning = access === "granted" && active;
  const sessions = useRef(0);
  const live = useRef<number | null>(null);
  const [session, setSession] = useState(0);
  useEffect(() => {
    if (!scanning) return undefined;
    sessions.current += 1;
    const own = sessions.current;
    live.current = own;
    last.current = null;
    setSession(own);
    // Not scanning any more (hidden, left, access lost, gone): what this session reads is not.
    return () => {
      if (live.current === own) live.current = null;
    };
  }, [scanning]);
  const leave = (go: () => void) => () => {
    done.current = true;
    go();
  };

  const read = (own: number, text: string) => {
    if (done.current || live.current !== own || text === last.current) return;
    last.current = text;
    try {
      parseInvitation(text);
    } catch (error) {
      if (!(error instanceof InvitationError)) throw error;
      setProblem(error.problem);
      return;
    }
    // Done once it is taken; refused, the next session reads it again.
    done.current = true;
    if (onInvitation(text.trim())) return;
    done.current = false;
    last.current = null;
  };

  const invitation: ButtonProps = { label: s.openInvitation, onPress: leave(onOpenInvitation) };
  // Cancelling goes back to Add a Host: the path above does that where Settings opened this; in
  // the first use, where none shows it, Cancel scan does.
  const cancel: ButtonProps[] = useNavigate().below("onboarding") === "settings" ? [] : [{ label: s.cancel, onPress: leave(onCancel) }];
  // Scanning's other way in (Figma KS): a link instead.
  const instead = (
    <RowGroup>
      <SettingRow icon="link" label={s.instead} detail={s.insteadDetail} onPress={leave(onOpenInvitation)} />
    </RowGroup>
  );
  // No camera here (Figma KN): an invitation, or the details.
  const both = (
    <RowGroup>
      <SettingRow icon="link" label={s.openInvitation} detail={s.invitationDetail} onPress={leave(onOpenInvitation)} />
      <SettingRow icon="server" label={s.manual} detail={s.manualDetail} onPress={leave(onManual)} />
    </RowGroup>
  );
  const another = (
    <SettingsGroup title={s.others}>
      <RowGroup>
        <SettingRow label={s.manual} detail={s.denied.other} onPress={leave(onManual)} />
      </RowGroup>
    </SettingsGroup>
  );
  const shell = (title: string, lead: string, body: ReactNode, actions: readonly ButtonProps[]) => (
    <AddHostShell step={0} title={title} onClose={leave(onClose)} footer={actions.length === 0 ? undefined : { actions }}>
      <PageHeading title={title} lead={lead} />
      {body}
    </AddHostShell>
  );

  switch (access) {
    case "checking":
      return shell(s.title, s.opening, instead, cancel);
    case "undetermined":
      // O20: the system asks once Enable camera is chosen.
      return shell(
        s.ask.title,
        s.ask.lead,
        <Panel>
          <FactCard fact={{ caption: s.information, title: s.ask.fact, lines: [s.ask.line] }} />
        </Panel>,
        [{ label: s.ask.enable, onPress: onAsk, primary: true }, { label: s.ask.paste, onPress: leave(onOpenInvitation) }],
      );
    case "denied":
      return shell(
        s.denied.title,
        s.denied.lead,
        <>
          <Panel>
            <FactCard fact={{ caption: s.denied.caption, title: s.denied.fact, lines: [s.denied.line] }} />
          </Panel>
          {another}
        </>,
        onSettings === null ? [{ ...invitation, primary: true }] : [{ label: s.denied.settings, onPress: onSettings, primary: true }, invitation],
      );
    case "unavailable":
      // Figma KN: the two other ways in; looking for a camera again where this App can.
      return shell(
        s.none.title,
        s.none.lead,
        <>
          {both}
          {onCheck === null ? null : (
            <ButtonColumn>
              <Button label={s.none.check} onPress={onCheck} />
            </ButtonColumn>
          )}
        </>,
        [],
      );
    case "granted":
      return shell(
        s.title,
        s.lead,
        <>
          <View testID="scan-area" style={styles.area}>
            {Preview === null ? null : <Preview active={scanning} onCode={(text) => read(session, text)} />}
            <View style={styles.hint}>
              <Text style={styles.place}>{s.place}</Text>
              {/* A code read that is no invitation to hand on: said here, and scanning goes on. */}
              <Text style={styles.trust} accessibilityRole={problem === null ? undefined : "alert"}>
                {problem === null ? s.trust : s.unusable[problem]}
              </Text>
            </View>
          </View>
          {instead}
        </>,
        cancel,
      );
  }
}

const styles = StyleSheet.create({
  // Figma KS's camera viewport: 252 high, a 2-point blue edge, rounded 16.
  area: { height: 252, borderRadius: radius.lg, borderWidth: 2, borderColor: colors.progress, overflow: "hidden", justifyContent: "flex-end", marginBottom: space.md },
  hint: { padding: space.md, backgroundColor: "#000000a0", gap: space.xxs },
  place: { ...type.reading, color: colors.text },
  trust: { ...type.body, color: colors.textSecondary },
  // Figma's grouped rows: one surface, the rows joined by their hairlines.
});
