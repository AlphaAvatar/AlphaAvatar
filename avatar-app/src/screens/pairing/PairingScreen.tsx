/**
 * Pairing, as the plan's step 5 needs it (Figma Setup C19–C26, D03, E03; their layout comes with
 * the design system, step 6): open an invitation or enter an address and code, see what the
 * check found, confirm the Host by its identity's fingerprint, wait for approval, and the
 * result. Each failure says what it is: the address not reachable or answering with an error,
 * its transport not trusted, its identity not shown, another Host, or the request not made or
 * not approved. Nothing here sends a request on its own.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { Actions, Button, Fact, Heading, Screen } from "../../components/blocks";
import { versionAdvice } from "../../components/versions";
import { IDENTITY_PROBLEMS } from "../../components/connection-lines";
import { HostAddressError, InvitationError, parseInvitation, pinForPeople } from "../../protocol";
import type { PairingStep, PairingTarget } from "../../services/pairing/pairing";
import { colors, radius, space } from "../../theme";
import { PairingEntry } from "./components/PairingEntry";

export interface PairingActions {
  begin(target: PairingTarget): Promise<void>;
  request(): Promise<void>;
  stopWaiting(): void;
  resume(entryId?: string): Promise<void>;
  withdraw(entryId?: string): Promise<void>;
  cancel(): void;
}

export interface PairingScreenProps {
  readonly step: PairingStep;
  /** A new invitation that waits for this pairing to end (the service decides). */
  readonly queued: boolean;
  readonly actions: PairingActions;
  /** An invitation the App was opened with (a scanned code, a link). */
  readonly invitation?: string;
  /** The Web keeps a credential for the browser session unless the user asks to be remembered. */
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
    // under way is sending or waiting.
    handled.current = invitation;
    const { url, routes, code, identityKey, spki, expiresAt } = given.read;
    void actions.begin({ address: url, routes, code, expected: { identityKey, spki, expiresAt }, deviceName, persistence: "session" });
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
        <PairingEntry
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
          <Heading eyebrow="Connection" title={`Checking ${hostOf(step.target.address)}`} lead="Checking the Host's version and identity. Nothing secret is sent yet." />
          <Fact label="1 · Network" value="Connecting" note="An invitation is not a network tunnel." />
          <Fact label="2 · Secure transport" value="Pending" note="A certificate this device trusts, or one the Host's identity signs for." />
          <Fact label="3 · Host identity" value="Not checked yet" note="A document the Host's identity key signs, checked on this device." />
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

    case "unreachable": {
      const host = hostOf(step.target.address);
      if (step.reason === "unsupported") {
        return (
          <Screen>
            <Heading
              eyebrow="Connection"
              title="This App cannot pair here"
              lead={
                web
                  ? "This page cannot check a Host's identity: open the App over https:// (or on this computer). Nothing was sent."
                  : "This build has no Host transport: use one built with pnpm ios, not Expo Go. Nothing was sent."
              }
            />
            <Actions>
              <Button title="Back" onPress={again} />
            </Actions>
          </Screen>
        );
      }
      if (step.reason === "server") {
        return (
          <Screen>
            <Heading eyebrow="Connection" title={`${host} answered with an error`} lead="The address is reachable: the Host may be failing or restarting, or something in front of it refused. Nothing was sent." />
            <Fact label="What to do" value="Check that the Host runs (alphaavatar host status) and try again." />
            <Actions>
              <Button primary title="Try again" onPress={() => void actions.begin(step.target)} />
              <Button title="Back" onPress={again} />
            </Actions>
          </Screen>
        );
      }
      return (
        <Screen>
          <Heading
            eyebrow="Connection"
            title={`Cannot reach ${host}`}
            lead={
              step.reason === "offline"
                ? "This device has no network connection. Nothing was sent."
                : step.reason === "timeout"
                  ? "No answer came in time over any of its addresses."
                  : "Nothing answered at its addresses."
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
    }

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
      if (step.shown === null) {
        return (
          <Screen>
            <Heading
              eyebrow="Connection"
              title="This connection is not secure"
              lead={
                web
                  ? "No certificate this browser trusts, or plain HTTP to another machine: a credential would cross the network unprotected. Nothing was sent."
                  : "Over plain HTTP to another machine, a credential would cross the network readable. Nothing was sent."
              }
            />
            <Fact label="What to do" value="Use the https:// address the computer shows." />
            <Actions>
              <Button title="Back" onPress={again} />
            </Actions>
          </Screen>
        );
      }
      return (
        <Screen>
          <Heading eyebrow="Connection" title="Not a certificate the Host signs for" lead="The address answered with a certificate key that no certificate authority vouches for and the Host's identity does not list. Nothing was sent." />
          <Fact label="Key the address showed" value={pinForPeople(step.shown)} />
          <Fact label="What to do" value="Create a new invitation on the computer, and check the network you are on." />
          <Actions>
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "unverified": {
      const { target, entryId } = step;
      return (
        <Screen>
          <Heading eyebrow="Connection" title="The Host's identity was not shown" lead={`What answered is not shown to be the Host: ${IDENTITY_PROBLEMS[step.problem]}. Nothing secret was sent.`} />
          <Fact
            label="What to do"
            value="Check the address and this device's clock, then try again; or create a new invitation on the computer."
            note={entryId !== null ? "The pairing is kept: trying again goes on with it." : undefined}
          />
          <Actions>
            {entryId !== null ? (
              <Button primary title="Try again" onPress={() => void actions.resume(entryId)} />
            ) : target !== null ? (
              <Button primary title="Try again" onPress={() => void actions.begin(target)} />
            ) : null}
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );
    }

    case "incompatible": {
      const advice = versionAdvice(step.compatibility);
      const { entryId } = step;
      return (
        <Screen>
          <Heading eyebrow="Connection · version" title={advice.title} lead={advice.text} />
          {entryId !== null ? (
            <Fact label="The pairing is kept" value="With this device's credential, nothing more sent" note="Go on once the versions match: it is sent again as it was, or waited for." />
          ) : (
            <Fact label="Sent to this Host" value="Nothing but a version check" note="No pairing code or credential was sent. Check again once the versions match." />
          )}
          <Actions>
            {entryId !== null ? <Button primary title="Check again" onPress={() => void actions.resume(entryId)} /> : null}
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );
    }

    case "not_this_host":
      return (
        <Screen>
          <Heading
            eyebrow="Connection"
            title="Another Host answers here"
            lead={step.target.expected !== null ? "Its identity key is not the one the invitation names, or not the saved Host's. Nothing was sent." : "Its identity key is not the saved Host's: it is another Host. Nothing was sent."}
          />
          <Fact label="What to do" value="Check the address. A Host that was reinstalled is a new Host: forget the saved one, then pair again." />
          <Actions>
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "already_paired":
      return (
        <Screen>
          <Heading eyebrow="Connection" title="Already paired with this Host" lead="This device holds access to this Host already, or a pairing of it is still finishing. Nothing was sent." />
          <Fact label="To pair again" value="Leave the saved Host first (revoking this device on it), or forget it on this device." />
          <Actions>
            <Button primary title="Go on with it" onPress={() => void actions.resume(step.entryId)} />
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );

    case "confirm": {
      const transport =
        step.transport.state === "pinned"
          ? "A certificate key the Host's identity signs for, held to for everything sent"
          : step.transport.state === "system_trusted"
            ? "A certificate this device trusts"
            : "Plain HTTP on this device only";
      return (
        <Screen>
          <Heading eyebrow="Check the target" title={`Connect to ${hostOf(step.target.address)}?`} lead="Confirm this is the computer showing the invitation before requesting access." />
          <Fact label="Connection checked" value={transport} />
          <Fact
            label="Host identity"
            value={`Fingerprint ${step.host.fingerprint} · version ${step.host.version}`}
            note={step.compare ? "Compare the fingerprint with the computer's screen (alphaavatar host pair): this device trusts the Host it shows." : "Signed by the identity key the invitation names, checked on this device."}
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
          <Heading eyebrow="Pairing" title="Requesting access" lead="This device made its own credential and kept it; the Host receives only its hash." />
        </Screen>
      );

    case "not_requested": {
      const reasons = {
        wrong_code: ["That is not the Host's pairing code", "Check the code on the computer. Too many wrong codes end it."],
        no_code: ["No pairing code is active", "It expired, was used, or a new one replaced it. Create a new code on the computer."],
        conflict: ["The Host already has another request with this ID", "Nothing of this one was kept. Ask again: a new request gets a new ID."],
        refused: ["The Host refused the request", "Check the device name and try again."],
        storage: ["This device could not keep what pairing needs", "Nothing was sent. Check the device's storage and try again."],
        saved_changed: ["The saved Host was forgotten or changed", "Nothing was sent: it was forgotten, pointed at another address or answered as another Host after it was checked. Check it again to pair with it."],
        unknown: ["No answer came to the request", "It may have reached the Host. It is kept: sending it again finds the same request, never a second one."],
      } as const;
      const [title, lead] = reasons[step.reason];
      const entryId = step.entryId;
      const target = step.target;
      return (
        <Screen>
          <Heading eyebrow="Pairing" title={title} lead={lead} />
          <Actions>
            {step.reason === "unknown" && entryId !== null ? (
              <>
                <Button primary title="Send it again" onPress={() => void actions.resume(entryId)} />
                <Button title="Withdraw it" onPress={() => void actions.withdraw(entryId)} />
              </>
            ) : target !== null ? (
              <Button primary title="Ask again" onPress={() => void actions.begin(target)} />
            ) : null}
            <Button title="Back" onPress={again} />
          </Actions>
        </Screen>
      );
    }

    case "waiting":
      if (stopping) {
        return (
          <Screen>
            <Heading eyebrow="Pairing" title="Stop waiting for approval?" lead="Stopping only stops checking on this device: the request stays pending on the computer. Withdrawing cancels it there." />
            <Fact label="If the computer approved it first" value="Withdrawing revokes this device again" note="Until the Host answers, this device keeps what it needs to finish withdrawing." />
            <Actions>
              <Button primary title="Withdraw the request" onPress={() => { setStopping(false); void actions.withdraw(); }} />
              <Button title="Only stop waiting" onPress={() => { setStopping(false); actions.stopWaiting(); }} />
              <Button title="Keep waiting" onPress={() => setStopping(false)} />
            </Actions>
          </Screen>
        );
      }
      return (
        <Screen>
          <Heading eyebrow="Pairing · waiting for approval" title="Approve on the computer" lead="Keep this screen open while the computer's owner checks and approves this request." />
          {step.request.deviceName !== "" ? <Fact label="This device" value={step.request.deviceName} /> : null}
          {step.request.fingerprint !== null ? <Fact label="Request fingerprint" value={step.request.fingerprint} note="It must match the computer's screen." /> : null}
          <Fact label="Requested access" value={MANAGE} note="Does not grant pairing authority or media and session access." />
          {step.compatibility !== null ? (
            <Fact label={versionAdvice(step.compatibility).title} value={versionAdvice(step.compatibility).text} note="The request is kept. Its credential is not sent until the versions match." />
          ) : null}
          <Fact
            label="Waiting"
            value={step.compatibility !== null ? "Paused for the version" : step.interrupted ? "The Host does not answer: still trying" : countdown(step.request.expiresAt, now())}
            note="Checked while this App is open, each time after the Host's identity signs a fresh challenge."
          />
          <Actions>
            <Button title="Stop waiting" onPress={() => setStopping(true)} />
          </Actions>
        </Screen>
      );

    case "stopped":
      return (
        <Screen>
          <Heading eyebrow="Pairing" title="Waiting stopped" lead="The request stays pending on the computer until it is decided, withdrawn or expires." />
          <Actions>
            <Button primary title="Wait again" onPress={() => void actions.resume()} />
            <Button title="Withdraw the request" onPress={() => void actions.withdraw(step.request.entryId)} />
            <Button title="Leave" onPress={again} />
          </Actions>
        </Screen>
      );

    case "rejected":
    case "expired":
    case "invalidated":
    case "withdrawn":
    case "left": {
      const outcomes = {
        rejected: ["Request rejected", "The computer's owner rejected this device."],
        expired: ["Request expired", "No decision came before it expired. Create a new code on the computer."],
        invalidated: ["Request no longer valid", "A new code, a Host restart or a revocation ended it: the Host does not know this device's credential."],
        withdrawn: ["Request withdrawn", "The computer no longer lists it."],
        left: ["This device left the Host", "It was approved first; it has revoked itself on the Host."],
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

    case "confirming":
      return (
        <Screen>
          <Heading eyebrow="Pairing" title="Approved: finishing" lead="Telling the Host this device holds its credential." />
        </Screen>
      );

    case "leaving":
      return (
        <Screen>
          <Heading
            eyebrow="Pairing"
            title={step.interrupted ? "Withdrawing did not finish" : "Withdrawing"}
            lead={step.interrupted ? "The Host did not answer. This device keeps what it needs, and withdraws again when you ask (or when the App starts)." : "Asking the Host to cancel the request, or to revoke this device if it was approved first."}
          />
          {step.interrupted ? (
            <Actions>
              <Button primary title="Try again" onPress={() => void actions.withdraw(step.entryId)} />
              <Button title="Back" onPress={again} />
            </Actions>
          ) : null}
        </Screen>
      );

    case "interrupted":
      return (
        <Screen>
          <Heading
            eyebrow="Pairing"
            title="Pairing did not finish"
            lead={step.storage !== null ? "This device's storage failed. What pairing needs is still kept: go on when it works again." : "The Host did not answer. What pairing needs is kept: go on now, or when the App starts again."}
          />
          <Actions>
            <Button primary title="Go on" onPress={() => void actions.resume(step.entryId)} />
            <Button title="Withdraw" onPress={() => void actions.withdraw(step.entryId)} />
            <Button title="Back" onPress={again} />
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
            note={web ? "Forgetting it here does not revoke this device on the Host." : "The credential this device made is in the Keychain; the Host keeps only its hash."}
          />
          <Fact label="Avatar" value={avatar ?? "Not read yet"} note="Disconnecting never stops it." />
          <Actions>
            <Button primary title="Done" onPress={() => { actions.cancel(); onDone(); }} />
          </Actions>
        </Screen>
      );
  }
}

const styles = StyleSheet.create({
  queued: {
    padding: space.lg,
    marginHorizontal: space.xxl,
    marginTop: space.xl,
    borderRadius: radius.field,
    borderWidth: 1,
    borderColor: colors.border,
  },
});
