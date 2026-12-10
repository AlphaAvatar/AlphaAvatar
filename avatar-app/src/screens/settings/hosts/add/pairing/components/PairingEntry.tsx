import { useState, type ReactNode } from "react";

import { FactCard, Note, PageHeading, Panel } from "../../../../../../components/content/blocks";
import { Field, Toggle } from "../../../../../../components/controls/inputs";
import { InvitationError, parseInvitation } from "../../../../../../protocol";
import type { PairingTarget } from "../../../../../../services/pairing/pairing";
import type { ClientProfile } from "../../../../../../services/runtime";
import { AddHostShell } from "../../AddHostShell";

/** Where to start (Figma C21, C16): an invitation, or an address and code entered by hand. */
export function PairingEntry({
  client,
  deviceName,
  start,
  problem,
  manual = false,
  address: given = "",
  onClose,
  banner,
  onScan,
}: {
  /** What this App is: whether a secret can be kept for the tab's session only (a browser),
   * the one place where remembering it is a choice. */
  readonly client: ClientProfile;
  readonly deviceName: string;
  readonly start: (target: Omit<PairingTarget, "persistence" | "deviceName" | "kind">, deviceName: string, remember: boolean) => void;
  readonly problem: string | null;
  /** Open on the address and code, with an address already filled in (pairing a saved Host again). */
  readonly manual?: boolean;
  readonly address?: string;
  readonly onClose: () => void;
  readonly banner?: ReactNode;
  /** Scanning the computer's code with the camera (iOS); none where the App cannot. */
  readonly onScan?: () => void;
}) {
  const [mode, setMode] = useState<"invite" | "manual">(manual ? "manual" : "invite");
  const [invitation, setInvitation] = useState("");
  const [address, setAddress] = useState(given);
  const [code, setCode] = useState("");
  const [name, setName] = useState(deviceName);
  const [remember, setRemember] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(problem);

  const openInvitation = () => {
    try {
      const read = parseInvitation(invitation);
      const { url, routes, code: shown, generation, identityKey, spki, expiresAt } = read;
      start({ address: url, routes, code: shown, generation, expected: { identityKey, spki, expiresAt } }, name, remember);
    } catch (error) {
      if (!(error instanceof InvitationError)) throw error;
      setInvalid(error.problem === "not_invitation" ? "This is not a connection invitation" : error.message);
    }
  };

  const remembering = client.sessionSecrets ? (
    <Toggle
      label="Remember this browser"
      value={remember}
      onChange={setRemember}
      note="Off: kept for this tab's session: a reload keeps it, a new tab usually starts without it. Browser storage does not defend against a compromised page."
    />
  ) : null;

  if (invalid !== null) {
    return (
      <AddHostShell
        step={0}
        onClose={onClose}
        banner={banner}
        footer={{
          actions: [
            { label: "Try again", onPress: () => setInvalid(null), primary: true },
            { label: "Enter address & code", onPress: () => { setInvalid(null); setMode("manual"); } },
          ],
        }}
      >
        <PageHeading eyebrow="Connection" title={invalid} lead="The code or link could not be read as an AlphaAvatar invitation." />
        <Panel>
          <FactCard fact={{ caption: "Nothing was sent", title: "Use the code alphaavatar host pair shows", lines: ["Do not take other links as trusted Host addresses."] }} />
        </Panel>
      </AddHostShell>
    );
  }

  if (mode === "invite") {
    return (
      <AddHostShell
        step={0}
        onClose={onClose}
        banner={banner}
        footer={{
          actions: [
            { label: "Enter address & code", onPress: () => setMode("manual") },
            ...(onScan === undefined ? [] : [{ label: "Scan code", onPress: onScan, primary: invitation.trim() === "" }]),
            { label: "Check invitation", onPress: openInvitation, primary: onScan === undefined || invitation.trim() !== "", disabled: invitation.trim() === "" },
          ],
        }}
      >
        <PageHeading
          eyebrow="Connection"
          title="Open a connection invitation"
          lead={onScan === undefined ? "Paste the invitation link the computer shows. Scanning its code with the Camera app opens this page with it." : "Scan the code the computer shows, or paste its invitation link."}
        />
        <Panel side={<Note title="Check before connecting">An invitation supplies connection details. It does not make the address reachable or trusted: both are checked next, and nothing secret is sent before.</Note>}>
          <Field label="Invitation" value={invitation} onChange={setInvitation} placeholder="alphaavatar://pair?…" multiline note="Treat it as temporary private information." />
          <Field label="This device name" value={name} onChange={setName} note="Shown to the person approving the request." />
          {remembering}
        </Panel>
      </AddHostShell>
    );
  }

  return (
    <AddHostShell
      step={0}
      onClose={onClose}
      banner={banner}
      footer={{
        actions: [
          { label: "Open invitation", onPress: () => setMode("invite") },
          {
            label: "Check connection",
            onPress: () => start({ address, routes: [address], code, generation: null, expected: null }, name, remember),
            primary: true,
            disabled: address.trim() === "" || code.trim() === "",
          },
        ],
      }}
    >
      <PageHeading eyebrow="Connection" title="Enter connection details" lead="Use this when you cannot scan or open the invitation." />
      <Panel
        side={
          <>
            <Note title="No provider credentials">A device connection never asks for a model API key.</Note>
            <Note title="Remote Hosts">A Host outside this network needs a secure address its owner provides: an invitation is not a network path.</Note>
          </>
        }
      >
        <Field label="Host address" value={address} onChange={setAddress} placeholder="https://my-computer.local:8092" note="The exact reachable HTTPS address shown on the computer (or http://127.0.0.1:8091 on the Host's own computer)." />
        <Field label="Pairing code" value={code} onChange={setCode} placeholder="ABCD-EFGH" note="The temporary code alphaavatar host pair shows." />
        <Field label="This device name" value={name} onChange={setName} note="Shown to the person approving the request." />
        {remembering}
      </Panel>
    </AddHostShell>
  );
}
