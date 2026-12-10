/**
 * Scanning the computer's code (Figma Add Host C16; C17 and its Settings page; O20): the camera
 * reads a QR code, and an AlphaAvatar invitation in it is handed on (`onInvitation`) to be opened
 * as a link the system opens is: the same check, review, request and saving, the same dedup and
 * queue (whatever it says of the invitation, its expiry included, is that flow's). Nothing is sent
 * from here. A code that is no invitation, or one this App cannot read, is said so, and scanning
 * goes on. The camera runs only while the page is in use (`active`); its access is asked once,
 * refused it is changed in Settings, and the other ways in stay: the invitation opened or pasted,
 * the address and code entered. Scanning is one session at a time: a code is taken only from the
 * session it was read in, while that lasts, so nothing read before the page was hidden, the App
 * left, the camera's access lost or the page gone is, even once scanning starts again. Once one
 * invitation is taken (`onInvitation` says so), or the page is left by its own buttons, nothing
 * read later is; one refused leaves scanning as it was.
 */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { View } from "react-native";

import { Body, FactCard, Notice, PageHeading, Panel } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { InvitationError, parseInvitation } from "../../../../../../protocol";
import { colors, radius, space } from "../../../../../../theme";
import { AddHostShell } from "../../AddHostShell";

/** The camera's access, as the route reads it (`checking`: not known yet): granted, not asked
 * yet, refused (Settings only), or no camera here. */
export type ScanAccess = "granted" | "undetermined" | "denied" | "unavailable" | "checking";

/** The camera's view, as the route gives it: running and reading only while `active`. */
export interface ScanPreviewProps {
  readonly active: boolean;
  readonly onCode: (text: string) => void;
}

/** What a code read that is no invitation to hand on is, said to the person. */
function unusable(error: InvitationError): string {
  if (error.problem === "not_invitation") return "This code isn't an AlphaAvatar invitation. Scan the code Pair devices shows on the computer.";
  if (error.problem === "unsupported") return "This invitation is of a version this App can't read: update AlphaAvatar, or show a new invitation.";
  return "This invitation can't be read. Show a new one on the computer and scan it.";
}

export function ScanScreen({
  access,
  Preview,
  active,
  onAsk,
  onSettings,
  onInvitation,
  onOpenInvitation,
  onManual,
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
  /** An invitation read: opened as a link is (`text`, as read). Says whether it was taken:
   * refused (the page no longer shown, the App not active by then), scanning goes on as if it
   * had not been read. */
  readonly onInvitation: (text: string) => boolean;
  /** The invitation opened or pasted instead (C19). */
  readonly onOpenInvitation: () => void;
  /** The address and code entered instead. */
  readonly onManual: () => void;
  readonly onClose: () => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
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
      setProblem(unusable(error));
      return;
    }
    // Done once it is taken; refused, the next session reads it again.
    done.current = true;
    if (onInvitation(text.trim())) return;
    done.current = false;
    last.current = null;
  };

  const manual: ButtonProps = { label: "Enter address & code", onPress: leave(onManual) };
  const invitation: ButtonProps = { label: "Open invitation", onPress: leave(onOpenInvitation) };
  const shell = (title: string, lead: string, body: ReactNode, actions: readonly ButtonProps[]) => (
    <AddHostShell step={0} onClose={leave(onClose)} footer={{ actions }}>
      <PageHeading eyebrow="Connection" title={title} lead={lead} />
      {body}
    </AddHostShell>
  );

  switch (access) {
    case "checking":
      return shell("Scan the computer's code", "Opening the camera…", null, [manual, { label: "Cancel scan", onPress: leave(onOpenInvitation) }]);
    case "undetermined":
      return shell(
        "Scan the computer's code",
        "Open Pair devices on the computer, then point this camera at its QR code.",
        <Panel>
          <FactCard fact={{ caption: "Camera access", title: "Asked when you continue", lines: ["Used only to scan this code: not for a conversation."] }} />
        </Panel>,
        [manual, { label: "Allow camera", onPress: onAsk, primary: true }],
      );
    case "denied":
      return shell(
        "Allow camera access to scan",
        "Camera access is needed only for scanning. You can also open an invitation or use the backup code.",
        <Panel>
          <FactCard fact={{ caption: "Camera access", title: "Not allowed", lines: ["Settings → AlphaAvatar → Camera, then return here: scanning goes on by itself."] }} />
        </Panel>,
        [manual, ...(onSettings === null ? [] : [{ label: "Open Settings", onPress: onSettings }]), { ...invitation, primary: true }],
      );
    case "unavailable":
      return shell(
        "No camera to scan with",
        "This device can't scan here. Open the invitation link, or paste it; or enter the address and code.",
        null,
        [manual, { ...invitation, primary: true }],
      );
    case "granted":
      return shell(
        "Scan the computer's code",
        "Open Pair devices on the computer, then point this camera at its QR code.",
        <>
          {problem === null ? null : <Notice>{problem}</Notice>}
          <Panel>
            <View testID="scan-area" style={{ height: 320, borderRadius: radius.md, borderWidth: 1, borderColor: colors.accent, overflow: "hidden", justifyContent: "flex-end" }}>
              {Preview === null ? null : <Preview active={scanning} onCode={(text) => read(session, text)} />}
              <View style={{ padding: space.md, backgroundColor: "#000000a0" }}>
                <Body>Place the QR code inside this area</Body>
                <Body>Only scan a code from a computer you trust.</Body>
              </View>
            </View>
          </Panel>
        </>,
        [manual, { label: "Cancel scan", onPress: leave(onOpenInvitation), primary: true }],
      );
  }
}
