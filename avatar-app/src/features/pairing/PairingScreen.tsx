/**
 * Pairing, as the plan's step 5 needs it (Figma Setup C19–C26, D03, E03; their layout comes with
 * the design system, step 6): open an invitation or enter an address and code, see what the
 * check found, confirm the target, wait for approval, and the result. Each failure says what
 * it is: the address not reachable, its transport not trusted, the Host not the one expected,
 * or the request not made or not approved. Nothing here sends a request on its own.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { InvitationError, parseInvitation, pinForPeople } from "../../clients";
import { HostAddressError } from "../../clients/host-client";
import type { PairingStep, PairingTarget } from "../../services/pairing";
import { Actions, Button, Fact, Field, Heading, Screen, Toggle } from "../common/blocks";

export interface PairingActions {
  begin(target: PairingTarget): Promise<void>;
  trustKey(key: string): Promise<void>;
  request(): Promise<void>;
  stopWaiting(): void;
  resume(): Promise<void>;
  retrySave(): Promise<void>;
  cancel(): Promise<void>;
}

export interface PairingScreenProps {
  readonly step: PairingStep;
  /** A new invitation that waits for this pairing to end (the service decides). */
  readonly queued: boolean;
  readonly actions: PairingActions;
  /** An invitation the App was opened with (a scanned code, a link). */
  readonly invitation?: string;
  /** The Web keeps a token for the browser session unless the user asks to be remembered. */
  readonly web: boolean;
  readonly deviceName: string;
  readonly now: () => number;
  /** The Avatar as supervision reads it, once saved; null when not read yet. */
  readonly avatar: string | null;
  readonly onDone: () => void;
}

const MANAGE = "Manage this Host";

const MANAGE_NOTE = "May change configuration, credentials and Avatar state. Does not approve other devices or join media sessions.";

function hostOf(address: string): string {
  return address.replace(/^https?:\/\//, "");
}

function countdown(until: number | null, now: number): string {
  if (until === null) return "until the Host decides or it expires";
  const left = Math.max(0, Math.round((until - now) / 1000));
  return `Expires in ${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
}

/** Where to start: an invitation, or an address and code entered by hand. */
function Entry({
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
      const { url, code: given, ...expected } = read;
      start({ address: url, code: given, expected }, name, remember);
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
        <Button primary title="Check connection" onPress={() => start({ address, code, expected: null }, name, remember)} disabled={address.trim() === "" || code.trim() === ""} />
        <Button title="Open invitation" onPress={() => setMode("invite")} />
      </Actions>
    </Screen>
  );
}

export function PairingScreen(props: PairingScreenProps) {
  const notice = props.queued ? (
    <View style={styles.queued}>
      <Text>A new invitation is waiting: it is checked once this pairing ends.</Text>
    </View>
  ) : null;
  return (
    <>
      {notice}
      <Steps {...props} />
    </>
  );
}

function Steps({ step, actions, invitation, web, deviceName, now, avatar, onDone }: PairingScreenProps) {
  // The invitation link last acted on: a new one (another code, a new key) is acted on too.
  const handled = useRef<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [, tick] = useState(0);

  // An invitation the App was opened with, read once; checked at once, as checking sends
  // nothing secret.
  const given = useMemo(() => {
    if (invitation === undefined) return null;
    try {
      return { read: parseInvitation(invitation), problem: null };
    } catch (error) {
      if (error instanceof InvitationError) return { read: null, problem: "This is not a connection invitation" };
      throw error;
    }
  }, [invitation]);
  useEffect(() => {
    if (invitation === undefined || given?.read == null || handled.current === invitation) return;
    // Each new one goes to the pairing service, which begins it, or queues it while the pairing
    // under way still holds a request or a token.
    handled.current = invitation;
    const { url, code, ...expected } = given.read;
    void actions.begin({ address: url, code, expected, deviceName, persistence: "session" });
  }, [actions, deviceName, given, invitation]);

  // The countdown while waiting.
  useEffect(() => {
    if (step.step !== "waiting") return undefined;
    const timer = setInterval(() => tick((count) => count + 1), 1000);
    return () => clearInterval(timer);
  }, [step.step]);

  const start = (target: Omit<PairingTarget, "persistence" | "deviceName">, name: string, remember: boolean) => {
    try {
      void actions.begin({ ...target, deviceName: name.trim() || deviceName, persistence: remember ? "remembered" : "session" });
    } catch (error) {
      if (error instanceof HostAddressError) setProblem(error.message);
      else throw error;
    }
  };
  const again = () => void actions.cancel();

  switch (step.step) {
    case "idle":
      return (
        <Entry
          key={problem ?? given?.problem ?? "entry"}
          web={web}
          deviceName={deviceName}
          start={start}
          problem={problem ?? given?.problem ?? null}
        />
      );

    case "checking":
      return (
        <Screen>
          <Heading eyebrow="Connection" title={`Checking ${hostOf(step.target.address)}`} lead="Checking reachability and TLS before identifying the Host. Nothing secret is sent yet." />
          <Fact label="1 · Network" value="Connecting" note="An invitation is not a network tunnel." />
          <Fact label="2 · Secure transport" value="Pending" note="A certificate this device trusts, or the key the invitation names." />
          <Fact label="3 · Host identity" value="Not checked yet" note="Checked only once the transport is trusted." />
          <Actions>
            <Button title="Stop checking" onPress={again} />
          </Actions>
        </Screen>
      );

    case "invitation_expired":
      return (
        <Screen>
          <Heading eyebrow="Connection" title="Invitation expired" lead="Ask the owner to create a fresh invitation on the computer." />
          <Fact label="Pairing code" value="Expired" note="A new code, a rejection or a Host restart can also invalidate a pending attempt." />
          <Actions>
            <Button primary title="Open a new invitation" onPress={again} />
          </Actions>
        </Screen>
      );

    case "unreachable":
      return (
        <Screen>
          <Heading
            eyebrow="Connection"
            title={step.reason === "unsupported" ? "This App cannot reach Hosts" : `Cannot reach ${hostOf(step.target.address)}`}
            lead={
              step.reason === "unsupported"
                ? "This build has no Host transport: use one built with pnpm ios, not Expo Go. Nothing was sent."
                : step.reason === "timeout"
                  ? "No answer came in time."
                  : "Nothing answered at this address."
            }
          />
          <Fact
            label="Address not reachable"
            value={web ? "The network, the Host being stopped, or this browser blocking the request (its origin, a certificate it does not trust, mixed content)" : "The network, the Host being stopped, or Local Network access not allowed for AlphaAvatar"}
            note="A Host outside this network needs a secure address its owner provides: an invitation is not a network path."
          />
          <Actions>
            <Button primary title="Try again" onPress={() => void actions.begin(step.target)} />
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "redirected":
      return (
        <Screen>
          <Heading eyebrow="Connection" title="This address redirects" lead={step.detail} />
          <Fact label="Nothing was sent there" value="Ask for the address that answers itself." />
          <Actions>
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "untrusted":
      if (step.expected !== null) {
        return (
          <Screen>
            <Heading eyebrow="Connection" title="Not the certificate the invitation names" lead="The address answered with another certificate key. Nothing was sent." />
            <Fact label="Key in the invitation" value={pinForPeople(step.expected)} />
            {step.shown !== null ? <Fact label="Key the address showed" value={pinForPeople(step.shown)} /> : null}
            <Fact label="What to do" value="Create a new invitation on the computer, and check the network you are on." />
            <Actions>
              <Button title="Back" onPress={again} />
            </Actions>
          </Screen>
        );
      }
      if (step.shown === null) {
        return (
          <Screen>
            <Heading eyebrow="Connection" title="This connection is not secure" lead="Over plain HTTP to another machine, a token would cross the network readable. Nothing was sent." />
            <Fact label="What to do" value="Use the https:// address the computer shows." />
            <Actions>
              <Button title="Back" onPress={again} />
            </Actions>
          </Screen>
        );
      }
      return (
        <Screen>
          <Heading eyebrow="Connection" title="Compare the certificate key" lead="No certificate authority vouches for this address. Trust it only if the key matches the one the computer shows (alphaavatar host pair, tls key)." />
          <Fact label="Key the address showed" value={pinForPeople(step.shown)} note="The SHA-256 of its public key. The same key in a renewed certificate keeps matching." />
          <Actions>
            <Button primary title="The keys match: trust this key" onPress={() => void actions.trustKey(step.shown!)} />
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "incompatible":
      return (
        <Screen>
          <Heading eyebrow="Connection" title="This Host speaks another version" lead={step.api === null ? "Its answer is not one this App can read." : `It speaks management API ${step.api}; this App speaks 1.`} />
          <Actions>
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "not_this_host":
      return (
        <Screen>
          <Heading eyebrow="Connection" title="Another Host answers here" lead="The Host at this address is not the one the invitation names. Nothing was sent." />
          <Fact label="Host ID in the invitation" value={step.expected} />
          <Fact label="Host ID that answered" value={step.found} />
          <Actions>
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "confirm": {
      const fromInvitation = step.target.expected !== null;
      const transport =
        step.transport.state === "pinned"
          ? `Its certificate key matches the ${fromInvitation ? "invitation" : "key you confirmed"}${step.transport.hostCertificate ? " (the Host's own certificate)" : ""}`
          : step.transport.state === "system_trusted"
            ? "Its certificate is one this device trusts"
            : "Plain HTTP on this device only";
      return (
        <Screen>
          <Heading eyebrow="Check the target" title={`Connect to ${hostOf(step.target.address)}?`} lead="Confirm this is the computer showing the invitation before requesting access." />
          <Fact label="Connection checked" value={transport} />
          <Fact
            label="Application identity"
            value={`Host ID ${step.host.hostId} · fingerprint ${step.host.fingerprint} · version ${step.host.version}`}
            note={fromInvitation ? "Host ID matches the invitation. This check is not an independent cryptographic proof of the Host." : "Compare the fingerprint with the computer's screen. This is not an independent cryptographic proof of the Host."}
          />
          <Fact label="Requested access" value={MANAGE} note={MANAGE_NOTE} />
          <Actions>
            <Button primary title="Request access" onPress={() => void actions.request()} />
            <Button title="Choose another Host" onPress={again} />
          </Actions>
        </Screen>
      );
    }

    case "requesting":
      return (
        <Screen>
          <Heading eyebrow="Pairing" title="Requesting access" lead="Sending this device's request once." />
        </Screen>
      );

    case "not_requested": {
      const reasons = {
        wrong_code: ["That is not the Host's pairing code", "Check the code on the computer. Too many wrong codes end it."],
        no_code: ["No pairing code is active", "It expired, was used, or a new one replaced it. Create a new code on the computer."],
        refused: ["The Host refused the request", "Check the device name and try again."],
        storage: ["This device could not keep what pairing needs", "Nothing was sent. Check the device's storage and try again."],
        unknown: ["No answer came to the request", "It may have reached the Host: if so it stays pending until it expires. Ask again only if you mean to."],
      } as const;
      const [title, lead] = reasons[step.reason];
      return (
        <Screen>
          <Heading eyebrow="Pairing" title={title} lead={lead} />
          <Actions>
            <Button primary title="Ask again" onPress={() => void actions.begin(step.target)} />
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );
    }

    case "waiting":
      if (stopping) {
        return (
          <Screen>
            <Heading eyebrow="Pairing" title="Stop waiting for approval?" lead="This stops checking on this device. It does not cancel the pending request on the computer." />
            <Fact label="The request can remain pending" value="Until it expires, is rejected or is invalidated" note="The Host has no way for a device to withdraw a request. You can wait for it again later." />
            <Actions>
              <Button primary title="Stop waiting" onPress={() => { setStopping(false); actions.stopWaiting(); }} />
              <Button title="Keep waiting" onPress={() => setStopping(false)} />
            </Actions>
          </Screen>
        );
      }
      return (
        <Screen>
          <Heading eyebrow="Pairing · waiting for approval" title="Approve on the computer" lead="Keep this screen open while the computer's owner checks and approves this request." />
          {step.request.deviceName !== "" ? <Fact label="This device" value={step.request.deviceName} /> : null}
          {step.request.fingerprint !== null ? <Fact label="Request fingerprint" value={step.request.fingerprint} note="It must match on both screens." /> : null}
          <Fact label="Requested access" value={MANAGE} note="Does not grant pairing authority or media and session access." />
          <Fact
            label="Waiting"
            value={step.interrupted ? "The Host does not answer: still trying" : countdown(step.request.expiresAt, now())}
            note="Checked while this App is open. Approval does not verify the Host's identity."
          />
          <Actions>
            <Button title="Stop waiting" onPress={() => setStopping(true)} />
          </Actions>
        </Screen>
      );

    case "stopped":
      return (
        <Screen>
          <Heading eyebrow="Pairing" title="Waiting stopped" lead="The request can remain pending on the computer until it expires, is rejected or is invalidated." />
          <Actions>
            <Button primary title="Wait again" onPress={() => void actions.resume()} />
            <Button title="Leave" onPress={again} />
          </Actions>
        </Screen>
      );

    case "rejected":
    case "expired":
    case "invalidated":
    case "token_lost": {
      const outcomes = {
        rejected: ["Request rejected", "The computer's owner rejected this device."],
        expired: ["Request expired", "No decision came before it expired. Create a new code on the computer."],
        invalidated: ["Request no longer valid", "A new code, another device's approval or a Host restart ended it."],
        token_lost: ["Pair again", "The request was approved, but its one-time token was already delivered and not kept here."],
      } as const;
      const [title, lead] = outcomes[step.step];
      return (
        <Screen>
          <Heading eyebrow="Pairing" title={title} lead={lead} />
          <Actions>
            <Button primary title="Pair again" onPress={again} />
          </Actions>
        </Screen>
      );
    }

    case "target_changed":
      return (
        <Screen>
          <Heading
            eyebrow="Pairing"
            title="The saved Host changed while waiting"
            lead="Its address, identity or certificate key is no longer the one this request was made to, so the token was not kept for it."
          />
          <Fact label="On the Host that approved" value="This device may be listed as paired" note="Revoke it there if it should not be: alphaavatar host devices --revoke." />
          <Actions>
            <Button primary title="Pair again" onPress={again} />
          </Actions>
        </Screen>
      );

    case "saving":
      return (
        <Screen>
          <Heading eyebrow="Pairing" title="Saving the connection" lead="Keeping this device's token in secure storage." />
        </Screen>
      );

    case "save_failed":
      return (
        <Screen>
          <Heading eyebrow="Connection" title="Connection was not saved" lead="Approval succeeded, but secure local storage failed." />
          <Fact label="Device token" value="One-time delivery" note="Saving is tried again while the token is still in memory. If it is lost, pair again: the connection is not saved." />
          <Actions>
            <Button primary title="Retry saving" onPress={() => void actions.retrySave()} />
            <Button title="Pair again" onPress={again} />
          </Actions>
        </Screen>
      );

    case "saved":
      return (
        <Screen>
          <Heading eyebrow="Connection" title="The Host is saved" lead="This device is authorized and its connection has been saved securely." />
          <Fact label="Access granted" value={step.scopes.includes("manage") ? MANAGE : step.scopes.join(", ")} />
          <Fact
            label="Connection"
            value={step.persistence === "session" ? "For this browser session" : web ? "Remembered in this browser" : "Saved on this device"}
            note={web ? "Forgetting it here does not revoke this device on the Host." : "The device token is in the Keychain, never in an invitation or a provider configuration."}
          />
          <Fact label="Avatar" value={avatar ?? "Not read yet"} note="Disconnecting never stops it." />
          <Actions>
            <Button primary title="Done" onPress={() => { void actions.cancel(); onDone(); }} />
          </Actions>
        </Screen>
      );
  }
}

const styles = StyleSheet.create({
  queued: { padding: 12, marginHorizontal: 24, marginTop: 16, borderRadius: 10, borderWidth: 1, borderColor: "#94a3b8" },
});
