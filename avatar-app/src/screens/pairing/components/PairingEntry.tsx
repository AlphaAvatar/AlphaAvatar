import { useState } from "react";

import { Actions, Button, Fact, Field, Heading, Screen, Toggle } from "../../../components/blocks";
import { InvitationError, parseInvitation } from "../../../protocol";
import type { PairingTarget } from "../../../services/pairing/pairing";

/** Where to start: an invitation, or an address and code entered by hand. */
export function PairingEntry({
  web,
  deviceName,
  start,
  problem,
}: {
  readonly web: boolean;
  readonly deviceName: string;
  readonly start: (target: Omit<PairingTarget, "persistence" | "deviceName">, deviceName: string, remember: boolean) => void;
  readonly problem: string | null;
}) {
  const [mode, setMode] = useState<"invite" | "manual">("invite");
  const [invitation, setInvitation] = useState("");
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState(deviceName);
  const [remember, setRemember] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(problem);

  const openInvitation = () => {
    try {
      const read = parseInvitation(invitation);
      const { url, routes, code: given, identityKey, spki, expiresAt } = read;
      start({ address: url, routes, code: given, expected: { identityKey, spki, expiresAt } }, name, remember);
    } catch (error) {
      if (!(error instanceof InvitationError)) throw error;
      setInvalid(error.problem === "not_invitation" ? "This is not a connection invitation" : error.message);
    }
  };

  const remembering = web ? (
    <Toggle
      label="Remember this browser"
      value={remember}
      onChange={setRemember}
      note="Off: this browser keeps the connection for this session only. Browser storage does not defend against a compromised page."
    />
  ) : null;

  if (invalid !== null) {
    return (
      <Screen>
        <Heading eyebrow="Connection" title={invalid} lead="The code or link could not be read as a supported AlphaAvatar invitation." />
        <Fact label="Nothing was sent" value="Scan the code shown by alphaavatar host pair" note="Do not take arbitrary links as trusted Host addresses." />
        <Actions>
          <Button primary title="Try again" onPress={() => setInvalid(null)} />
          <Button title="Enter address & code" onPress={() => { setInvalid(null); setMode("manual"); }} />
        </Actions>
      </Screen>
    );
  }

  return mode === "invite" ? (
    <Screen>
      <Heading eyebrow="Connection" title="Open a connection invitation" lead="Paste the invitation the computer shows, or scan its code with the camera. Treat it as temporary private information." />
      <Field label="Invitation" value={invitation} onChange={setInvitation} placeholder="alphaavatar://pair?…" multiline />
      <Field label="This device name" value={name} onChange={setName} note="Shown to the person approving the request." />
      {remembering}
      <Fact label="Check before connecting" value="An invitation supplies connection details." note="It does not make the address reachable or trusted: both are checked next." />
      <Actions>
        <Button primary title="Check invitation" onPress={openInvitation} disabled={invitation.trim() === ""} />
        <Button title="Enter address & code" onPress={() => setMode("manual")} />
      </Actions>
    </Screen>
  ) : (
    <Screen>
      <Heading eyebrow="Connection" title="Enter connection details" lead="Use this when you cannot scan or open the invitation." />
      <Field label="Host address" value={address} onChange={setAddress} placeholder="https://my-mac.local:8091" note="The exact reachable HTTPS address shown on the computer." />
      <Field label="Pairing code" value={code} onChange={setCode} placeholder="ABCD-EFGH" note="Temporary code from alphaavatar host pair." />
      <Field label="This device name" value={name} onChange={setName} note="Shown to the person approving the request." />
      {remembering}
      <Fact label="No provider credentials" value="A device connection never asks for a model API key." note="A remote Host needs a secure address its owner provides." />
      <Actions>
        <Button primary title="Check connection" onPress={() => start({ address, routes: [address], code, expected: null }, name, remember)} disabled={address.trim() === "" || code.trim() === ""} />
        <Button title="Open invitation" onPress={() => setMode("invite")} />
      </Actions>
    </Screen>
  );
}
