/**
 * Pairing (Figma Setup C19–C26, D03, E03; Onboarding O12, O14 on the Host's own computer): open
 * an invitation or enter an address and code, or (in a browser the Host's local entry serves)
 * ask as this computer's first device without a code; see what the check found, confirm the Host
 * by its identity, wait for approval (comparing the request code the Host chose), and the
 * result. Each
 * failure says what it is, and an outcome not known is said to be unknown, never failed,
 * cancelled or not done: the same request is resumed or checked, never sent as a second one.
 * Stopping waiting (only on this device) and withdrawing (on the Host) are two actions. Nothing
 * here sends a request on its own, and leaving this page does not end a pairing under way.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../components/controls/inputs";
import { Dialog } from "../../../../../components/controls/dialog";
import { avatarFact, IDENTITY_PROBLEMS } from "../../../../../components/host/facts";
import { versionAdvice } from "../../../../../components/host/versions";
import { HostAddressError, InvitationError, parseInvitation, pinForPeople } from "../../../../../protocol";
import type { ConnectionState } from "../../../../../services/connection/connection-view";
import type { CredentialStage, PairingKind } from "../../../../../services/hosts/host-registry";
import type { PairingStep, PairingTarget } from "../../../../../services/pairing/pairing";
import type { ClientProfile } from "../../../../../services/runtime";
import { useText } from "../../../../../i18n";
import { AddHostShell } from "../AddHostShell";
import { PairingEntry } from "./components/PairingEntry";

/** This App's page in the system's Settings, as the route gives it (iOS). */
export interface PairingSettings {
  open(): Promise<void>;
  /** `listener` once the App is in use again after `open` sent the person there. */
  returned(listener: () => void): () => void;
}

export interface PairingActions {
  begin(target: Omit<PairingTarget, "kind"> & { readonly kind?: PairingKind }): Promise<void>;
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
  /** Whether this invitation was already taken where the page is shown (its route keeps that across
   * the page coming back); taking one says so. Without them, each link is taken once per page. */
  readonly taken?: (invitation: string) => boolean;
  readonly onTaken?: (invitation: string) => void;
  /** Open on the address and code, filled with this address (pairing a saved Host again). */
  readonly manual?: { readonly address: string };
  /** The Web keeps a credential for the session of the tab that paired (sessionStorage: a reload
   * keeps it; a new tab usually starts without it, a page that tab opens may be given a copy)
   * unless the user asks this browser to remember it. */
  readonly client: ClientProfile;
  readonly deviceName: string;
  readonly now: () => number;
  /** The managed Host's connection: shown on the result only when it is the Host just saved. */
  readonly connection: ConnectionState;
  /** The stage a saved pairing reached, by its saved Host: what an unknown outcome was of. */
  readonly stageOf: (entryId: string) => CredentialStage | null;
  /** This App's page in the system's Settings (iOS: its Local Network switch); none elsewhere.
   * Coming back from it, a check it was opened for is made again (nothing was sent before). */
  readonly settings?: PairingSettings | null;
  /** Scanning the computer's code with the camera (iOS); none where the App cannot. */
  readonly onScan?: () => void;
  readonly onClose: () => void;
  readonly onOpenHost: (entryId: string) => void;
  /** The saved Host's save mode (O24 → O42; the Web): none where there is nothing to change. */
  readonly onSaveMode?: (entryId: string) => void;
  readonly onDone: () => void;
}

const MANAGE = "Manage this Host";

const MANAGE_NOTE = "May change configuration, credentials and Avatar state. Does not approve other devices or join media sessions.";

const OWN = "Manage this Host and its devices";

const OWN_NOTE = "May change configuration, credentials and Avatar state, invite and approve other devices, and revoke them. Does not start the Avatar or join media sessions.";

/** A request code as both sides show it: `123 456`. */
function requestCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** A request's ID, for Details only: never in a page's own words. */
function requestDetails(requestId: string): FactModel[] {
  return [{ caption: "Request", title: "Request ID", code: requestId, lines: ["For support, or to find it among the Host's records."] }];
}

const STORAGE = {
  unavailable: "Secure storage is not available here",
  read_failed: "Secure storage could not be read",
  write_failed: "Secure storage could not be written",
  corrupt: "What secure storage holds cannot be read",
} as const;

const LEFT = {
  unchanged: "Nothing it was asked to change was changed.",
  partial: "Part of it was saved.",
  unknown: "What it left is unknown: it is read back before it is relied on.",
} as const;

function hostOf(address: string): string {
  return address.replace(/^https?:\/\//, "");
}

function countdown(until: number | null, now: number): string {
  if (until === null) return "Until the Host decides or the code expires";
  const left = Math.max(0, Math.round((until - now) / 1000));
  return `Expires in ${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;
}

/** One step's page: the onboarding step it belongs to, what it says, and what may be done. */
interface Page {
  readonly stage: 0 | 1 | 2;
  readonly eyebrow: string;
  readonly title: string;
  readonly lead?: string;
  readonly facts?: readonly FactModel[];
  readonly notes?: readonly { readonly title: string; readonly text: string }[];
  readonly actions?: readonly ButtonProps[];
  readonly status?: string;
  /** Shown on asking (Details): identifiers a person rarely needs. */
  readonly details?: readonly FactModel[];
}

interface Context {
  readonly actions: PairingActions;
  readonly client: ClientProfile;
  readonly settings: PairingSettings | null;
  readonly now: number;
  readonly connection: ConnectionState;
  readonly stageOf: (entryId: string) => CredentialStage | null;
  readonly again: () => void;
  readonly leave: () => void;
  readonly close: () => void;
  readonly onOpenHost: (entryId: string) => void;
  readonly onSaveMode?: (entryId: string) => void;
  /** Its label, and the paused wait's note, in the language shown (this page's other text moves
   * to i18n later). */
  readonly changeSaveMode: string;
  readonly pairingPaused: string;
  readonly connectionCaption: string;
  readonly onDone: () => void;
}

function pageOf(step: Exclude<PairingStep, { step: "idle" }>, context: Context): Page {
  const { actions, client, now, again, close } = context;
  const back: ButtonProps = { label: "Back", onPress: again };

  switch (step.step) {
    case "checking":
      return {
        stage: 1,
        eyebrow: "Check the target",
        title: `Checking ${hostOf(step.target.address)}`,
        lead: "Checking the Host's version and identity. Nothing secret is sent yet.",
        facts: [
          { caption: "1 · Network", title: "Connecting", tone: "waiting", lines: ["An invitation is not a network path."] },
          { caption: "2 · Secure transport", title: "Pending", lines: ["A certificate this device trusts, or one the Host's identity signs for."] },
          { caption: "3 · Host identity", title: "Not checked yet", lines: ["A document the Host's identity key signs, checked on this device."] },
        ],
        status: "Checking…",
        actions: [{ label: "Stop checking", onPress: again }],
      };

    case "invitation_expired":
      return {
        stage: 0,
        eyebrow: "Connection",
        title: "Invitation expired",
        lead: "Show a new code on the computer (alphaavatar host pair), and open it here.",
        facts: [{ caption: "Pairing code", title: "Expired", lines: ["A new code, a rejection or a Host restart also ends a pending attempt."] }],
        actions: [{ label: "Open a new invitation", onPress: again, primary: true }],
      };

    case "unreachable": {
      const host = hostOf(step.target.address);
      const retry: ButtonProps = { label: "Try again", onPress: () => void actions.begin(step.target), primary: true };
      if (step.reason === "blocked") {
        // Not a network failure: this page's own policy allows no connection there.
        return {
          stage: 0,
          eyebrow: "Connection",
          title: `This page cannot connect to ${host}`,
          lead: "A browser page reaches a Host over https://, or on this computer at http://127.0.0.1 or http://localhost only. Nothing was sent.",
          facts: [{ caption: "Address given", title: "Beyond this page's policy", code: step.target.address, lines: ["Use an address the Host offers at 127.0.0.1, localhost or over HTTPS; or pair with the native App."] }],
          actions: [back],
        };
      }
      if (step.reason === "unsupported") {
        return {
          stage: 0,
          eyebrow: "Connection",
          title: "This App cannot pair here",
          lead:
            client.kind === "browser"
              ? "This page cannot check a Host's identity: open the App over https:// (or on the Host's own computer). Nothing was sent."
              : client.kind === "desktop"
                ? "This build of AlphaAvatar has no Host transport. Nothing was sent."
                : "This build has no Host transport: use one built with pnpm ios, not Expo Go. Nothing was sent.",
          actions: [back],
        };
      }
      // Where the platform has a Local Network setting (iOS) and a route is on this network.
      const openSettings: ButtonProps[] = context.settings === null || step.localNetwork === undefined ? [] : [{ label: "Open Settings", onPress: () => void context.settings?.open() }];
      if (step.localNetwork === "blocked") {
        // C18: iOS says the App may not reach it now; whether the person decided it cannot say
        // (its alert may still be up). Nothing was sent; allowed, the check goes on by itself.
        return {
          stage: 1,
          eyebrow: "Connection",
          title: "Allow local network access",
          lead: `AlphaAvatar needs permission to reach ${host} on your Wi-Fi. Nothing was sent.`,
          facts: [
            {
              caption: "iPhone local network permission",
              title: "Not allowed now",
              lines: ["If iPhone is asking, choose Allow: checking goes on by itself.", "Turned off before? Settings → AlphaAvatar → Local Network: turn it on, and come back."],
            },
          ],
          notes: [{ title: "A permission of its own", text: "This is separate from camera access and from the Host approving this device." }],
          actions: [back, ...openSettings, retry],
        };
      }
      if (step.reason === "server") {
        return {
          stage: 1,
          eyebrow: "Connection",
          title: `${host} answered with an error`,
          lead: "The connection is temporarily unavailable: the Host may be failing or restarting, or something in front of it refused. Nothing was sent, and no update is needed for this.",
          facts: [{ caption: "What to do", title: "Check that the Host runs", code: "alphaavatar host status", lines: ["Then try again."] }],
          actions: [back, retry],
        };
      }
      return {
        stage: 1,
        eyebrow: "Connection",
        title: `Cannot reach ${host}`,
        lead:
          step.reason === "offline"
            ? "This device has no network connection. Nothing was sent."
            : step.reason === "timeout"
              ? "No answer came in time over any of its addresses. Nothing was sent."
              : "Nothing answered at its addresses. Nothing was sent.",
        facts: [
          {
            caption: "Address not reachable",
            title: "Unknown cause",
            lines: [
              client.kind === "browser"
                ? "The network, the Host being stopped, or this browser blocking the request (its origin, a certificate it does not trust, mixed content). There is no bypass."
                : client.kind === "desktop"
                  ? "The network, the Host being stopped, or Local Network access not allowed for AlphaAvatar in System Settings."
                  : step.localNetwork === "unknown"
                    ? "The network, the Host being stopped, or Local Network access for AlphaAvatar: iOS could not say which. If iPhone asks, choose Allow: checking goes on by itself; or Settings → AlphaAvatar → Local Network."
                    : "The network, the Host being stopped, or Local Network access not allowed for AlphaAvatar in Settings.",
            ],
          },
        ],
        notes: [{ title: "Remote Hosts", text: "A Host outside this network needs a secure address its owner provides: an invitation is not a network path." }],
        actions: [back, ...openSettings, retry],
      };
    }

    case "redirected":
      return {
        stage: 1,
        eyebrow: "Connection",
        title: "This address redirects",
        lead: `It points to ${step.detail}. Not followed: nothing was sent there.`,
        notes: [{ title: "What to do", text: "Ask for the address that answers itself." }],
        actions: [back],
      };

    case "untrusted":
      return step.shown === null
        ? {
            stage: 1,
            eyebrow: "Connection",
            title: "This connection is not secure",
            lead: client.seesKeys
              ? "Over plain HTTP to another machine, a credential would cross the network readable. Nothing was sent."
              : "No certificate this browser trusts, or plain HTTP to another machine: a credential would cross the network unprotected. Nothing was sent.",
            notes: [{ title: "What to do", text: "Use the https:// address the computer shows." }],
            actions: [back],
          }
        : {
            stage: 1,
            eyebrow: "Connection",
            title: "Not a certificate the Host signs for",
            lead: "The address answered with a certificate key that no certificate authority vouches for and the Host's identity does not list. Nothing was sent.",
            facts: [{ caption: "Key the address showed", title: "Not trusted", code: pinForPeople(step.shown) }],
            notes: [{ title: "What to do", text: "Show a new invitation on the computer, and check the network you are on." }],
            actions: [back],
          };

    case "unverified": {
      const { target, entryId } = step;
      const retry: ButtonProps | null =
        entryId !== null
          ? { label: "Try again", onPress: () => void actions.resume(entryId), primary: true }
          : target !== null
            ? { label: "Try again", onPress: () => void actions.begin(target), primary: true }
            : null;
      return {
        stage: 1,
        eyebrow: "Connection",
        title: step.problem === "not_listed" ? "Connection key not authorized" : "Couldn't verify this Host",
        lead: `What answered is not shown to be the Host: ${IDENTITY_PROBLEMS[step.problem]}. Nothing secret was sent.`,
        notes: [
          {
            title: "What to do",
            text: `Check the address and this device's clock, then try again; or show a new invitation on the computer.${entryId !== null ? " The pairing is kept: trying again goes on with it." : ""}`,
          },
        ],
        actions: retry === null ? [back] : [back, retry],
      };
    }

    case "incompatible": {
      const advice = versionAdvice(step.compatibility);
      const { entryId } = step;
      return {
        stage: 1,
        eyebrow: "Connection · version",
        title: advice.title,
        lead: advice.text,
        facts: [
          entryId !== null
            ? { caption: "The pairing is kept", title: "With this device's credential, nothing more sent", lines: ["Once the versions match it is sent again as it was, or waited for."] }
            : { caption: "Sent to this Host", title: "Nothing but a version check", lines: ["No pairing code or credential was sent. Check again once the versions match."] },
        ],
        actions: entryId !== null ? [back, { label: "Check again", onPress: () => void actions.resume(entryId), primary: true }] : [back],
      };
    }

    case "not_this_host":
      return {
        stage: 1,
        eyebrow: "Connection",
        title: "Another Host answered",
        lead:
          step.target.expected !== null
            ? "Its identity key is not the one the invitation names, or not the saved Host's. Nothing was sent."
            : "Its identity key is not the saved Host's: it is another Host. Nothing was sent.",
        notes: [{ title: "What to do", text: "Check the address. A Host that was reinstalled is a new Host: forget the saved one, then pair again." }],
        actions: [back],
      };

    case "already_paired":
      return {
        stage: 1,
        eyebrow: "Connection",
        title: "Already paired with this Host",
        lead: "This device holds access to this Host already, or a pairing of it is still finishing. Nothing was sent.",
        notes: [{ title: "To pair again", text: "Leave the saved Host first (revoking this device on it), or forget it on this device." }],
        actions: [back, { label: "Go on with it", onPress: () => void actions.resume(step.entryId), primary: true }],
      };

    case "local_unavailable":
      // O13: its "Recover on Host computer" needs the Host's application (next stage), not here yet.
      return step.reason === "closed"
        ? {
            stage: 1,
            eyebrow: "This computer",
            title: "This Host already has an owner",
            lead: "Use an invitation from an authorized device. Nothing was sent.",
            notes: [{ title: "No device available?", text: "Lost devices keep access until they are revoked on the Host computer." }],
            actions: [{ label: "Open invitation", onPress: again, primary: true }],
          }
        : {
            stage: 1,
            eyebrow: "This computer",
            title: "Another request waits on this computer",
            lead: "One first-device request is decided at a time. Once it is decided or ends, ask again. Nothing was sent.",
            actions: [back, { label: "Check again", onPress: () => void actions.begin(step.target), primary: true }],
          };

    case "confirm": {
      if (step.target.kind === "local") {
        return {
          stage: 1,
          eyebrow: "This computer · 2 of 3",
          title: "Authorize this browser on this computer",
          lead: "Approve it in AlphaAvatar's Devices & access window on this computer: no pairing code or command.",
          facts: [
            { caption: "Host identity", title: `Fingerprint ${step.host.fingerprint} · version ${step.host.version}`, lines: ["Proved by the Host's identity key over this computer's own address, before anything is sent."] },
            { caption: "This client", title: "This browser, on this computer", lines: ["Its credential is saved here before the request is sent; the Host receives only its hash."] },
            { caption: "Requested access", title: OWN, lines: [OWN_NOTE] },
          ],
          notes: [{ title: "Saved before it is sent", text: "If this browser cannot save its credential and request, nothing is sent." }],
          actions: [
            { label: "Cancel", onPress: again },
            { label: "Open approval", onPress: () => void actions.request(), primary: true },
          ],
        };
      }
      const transport =
        step.transport.state === "pinned"
          ? "A certificate key the Host's identity signs for, held to for everything sent"
          : step.transport.state === "system_trusted"
            ? "A certificate this device trusts"
            : "Plain HTTP on this device only";
      return {
        stage: 1,
        eyebrow: "Check the target · 2 of 3",
        title: `Connect to ${hostOf(step.target.address)}?`,
        lead: "Confirm this is the computer showing the invitation before requesting access.",
        facts: [
          {
            caption: "Host identity",
            title: `Fingerprint ${step.host.fingerprint} · version ${step.host.version}`,
            lines: [
              step.compare
                ? "Compare the fingerprint with the computer's screen (alphaavatar host pair): this device trusts the Host it shows."
                : "Signed by the identity key the invitation names, checked on this device.",
            ],
          },
          { caption: "Requested access", title: MANAGE, lines: [MANAGE_NOTE] },
        ],
        notes: [{ title: "Connection checked", text: transport }],
        actions: [
          { label: "Choose another Host", onPress: again },
          { label: "Request access", onPress: () => void actions.request(), primary: true },
        ],
      };
    }

    case "requesting":
      return {
        stage: 1,
        eyebrow: "Pairing",
        title: "Sending saved request",
        lead: "This device made its own credential and saved the request before sending it; the Host receives only the credential's hash.",
        status: "Sending…",
      };

    case "not_requested": {
      const reasons = {
        wrong_code: ["That is not the Host's pairing code", "Check the code on the computer. Too many wrong codes end it."],
        no_code: ["No pairing code is active", "It expired, was used, or a new one replaced it. Show a new code on the computer."],
        conflict: ["The Host already has another request with this ID", "Nothing of this one was kept. Ask again: a new request gets a new ID."],
        refused: ["The Host refused the request", "Check the device name and try again."],
        storage: ["Couldn't prepare pairing", "Nothing was sent: this device could not keep what pairing needs. Check its storage and try again."],
        saved_changed: ["The saved Host was forgotten or changed", "Nothing was sent: it was forgotten, pointed at another address or answered as another Host after it was checked. Check it again to pair with it."],
        closed: ["This Host already has an owner", "The Host did not approve this browser, and a device manages it already. Use an invitation from an authorized device."],
        busy: ["Another request waits on this computer", "The Host did not approve this browser. Once the other request is decided or ends, ask again."],
        unknown: ["Request result unknown", "No answer came: it may have reached the Host. It is kept: resuming sends the same request again, never a second one; or withdraw it."],
      } as const;
      const [title, lead] = reasons[step.reason];
      const { entryId, target } = step;
      const actionsFor: ButtonProps[] =
        step.reason === "unknown" && entryId !== null
          ? [
              { label: "Withdraw request", onPress: () => void actions.withdraw(entryId) },
              { label: "Resume this request", onPress: () => void actions.resume(entryId), primary: true },
            ]
          : target !== null
            ? [back, { label: "Ask again", onPress: () => void actions.begin(target), primary: true }]
            : [back];
      return { stage: 1, eyebrow: "Pairing", title, lead, actions: actionsFor };
    }

    case "waiting": {
      const { request, compatibility, interrupted } = step;
      const facts: FactModel[] = [];
      if (step.disconnected === true) facts.push({ caption: context.connectionCaption, title: context.pairingPaused, tone: "inactive" });
      if (request.deviceName !== "") facts.push({ caption: "This device", title: request.deviceName, lines: [`Saved request ${request.requestId.slice(0, 8)}…`] });
      const here = request.kind === "local";
      facts.push(
        here
          ? {
              caption: "Comparison code",
              title: request.comparisonCode !== null ? requestCode(request.comparisonCode) : "Shown once the Host answers",
              lines: ["Generated by the Host. Compare both screens; you do not enter this code."],
            }
          : {
              caption: "Request code",
              title: request.comparisonCode !== null ? requestCode(request.comparisonCode) : "Shown once the Host answers",
              lines: ["It must match the screen of whoever approves it."],
            },
      );
      facts.push(here ? { caption: "Requested access", title: OWN, lines: [OWN_NOTE] } : { caption: "Requested access", title: MANAGE, lines: ["Does not grant pairing authority or media and session access."] });
      if (compatibility !== null) {
        const advice = versionAdvice(compatibility);
        facts.push({ caption: "Version", title: advice.title, lines: [advice.text, "The request is kept. Its credential is not sent until the versions match."] });
      }
      facts.push({
        caption: "Waiting",
        title: compatibility !== null ? "Paused for the version" : interrupted ? "The Host does not answer: still trying" : countdown(request.expiresAt, now),
        tone: compatibility !== null || interrupted ? "waiting" : "running",
        lines: ["The same request is resumed after an interruption. Approval is followed by this device's confirmation, then the connection."],
      });
      if (here && step.hostWindow === "closed") {
        // O34: the Host application's window was closed; the request is not decided by it.
        return {
          stage: 1,
          eyebrow: "This computer · waiting for approval",
          title: "The Host window was closed",
          lead: "Your local request is still waiting for a decision.",
          facts: [{ caption: "Request", title: "Pending", tone: "waiting", lines: ["Host status checked just now"] }, ...facts.filter((fact) => fact.caption === "Comparison code")],
          notes: [{ title: "Closing decides nothing", text: "Closing a window does not approve, reject or cancel. Open AlphaAvatar on this computer to review it in Devices & access, or keep checking the same request." }],
          details: requestDetails(request.requestId),
          actions: [
            { label: "Cancel request", onPress: context.leave },
            { label: "Continue checking", onPress: () => void actions.resume(request.entryId), primary: true },
          ],
        };
      }
      if (here) {
        return {
          stage: 1,
          eyebrow: "This computer · waiting for approval",
          title: "Approve in the Host window",
          lead: "On this computer, open the Host app and review this request. Closing this page does not cancel it; continuing to check reads the same request and sends nothing again.",
          facts,
          actions: [
            { label: "Cancel request", onPress: context.leave },
            { label: "Continue checking", onPress: () => void actions.resume(request.entryId), primary: true },
          ],
        };
      }
      return {
        stage: 1,
        eyebrow: "Pairing · waiting for approval",
        title: "Approve on the computer",
        lead: "The request and credential are saved on this device. Waiting for the Host's owner to approve.",
        facts,
        actions: [{ label: "Stop waiting", onPress: context.leave, primary: true }],
      };
    }

    case "stopped":
      return {
        stage: 1,
        eyebrow: "Pairing",
        title: "Waiting stopped",
        lead: "Only this device stopped checking: the request stays pending on the computer until it is decided, withdrawn or expires.",
        actions: [
          { label: "Withdraw request", onPress: () => void actions.withdraw(step.request.entryId) },
          { label: "Resume waiting", onPress: () => void actions.resume(), primary: true },
        ],
      };

    case "rejected":
    case "expired":
    case "invalidated":
    case "withdrawn":
    case "left": {
      const outcomes = {
        rejected: ["Request rejected", "The computer's owner rejected this device."],
        expired: ["Request expired", "No decision came before it expired. Show a new code on the computer."],
        invalidated: ["Request no longer valid", "A new code, a Host restart or a revocation ended it: the Host does not know this device's credential."],
        withdrawn: ["Request withdrawn", "The computer no longer lists it."],
        left: ["This device left the Host", "It was approved first; it has revoked itself on the Host."],
      } as const;
      const local = step.of?.kind === "local" ? step.of : null;
      if (local !== null && (step.step === "rejected" || step.step === "withdrawn" || step.step === "left")) {
        // O33, O39 (withdrawn, or access removed after approval): back to this Host's review
        // (O12), checked again; a new local request is made only by Open approval.
        const { address, deviceName } = local;
        const review =
          address === null
            ? close
            : () => void actions.begin({ kind: "local", address, routes: [address], code: "", generation: null, expected: null, deviceName, persistence: client.sessionSecrets ? "session" : "remembered" });
        const pages = {
          rejected: {
            title: "Local authorization was declined",
            lead: "The Host declined this device's access request.",
            fact: { caption: "Information", title: "No access was granted", lines: ["Review the requested permissions before choosing whether to start another request."] },
            note: "Review access does not send a new request. Only Open approval asks again.",
          },
          withdrawn: {
            title: "Request withdrawn",
            lead: "The Host confirmed that your waiting request was withdrawn.",
            fact: { caption: "This request", title: "Withdrawn before approval", lines: ["Host withdrawal response · Just checked"] },
            note: "You can review access to this Host without sending a new request.",
          },
          left: {
            title: "This device's access removed",
            lead: "The Host confirmed that this device's approved access has been removed.",
            fact: { caption: "Access to this Host", title: "Removed after approval", lines: ["Host response · Just checked"] },
            note: "Other devices keep their access. Review access does not send a new request.",
          },
        } as const;
        const shown = pages[step.step];
        return {
          stage: 1,
          eyebrow: "This computer",
          title: shown.title,
          lead: shown.lead,
          facts: [shown.fact],
          notes: [{ title: "No new request", text: shown.note }],
          details: requestDetails(local.requestId),
          actions: [
            { label: "Choose another Host", onPress: again },
            { label: "Review access", onPress: review, primary: true },
          ],
        };
      }
      const [title, lead] = outcomes[step.step];
      return { stage: 1, eyebrow: "Pairing", title, lead, actions: [{ label: "Pair again", onPress: again, primary: true }] };
    }

    case "recovering":
      // O73: a request that may have been sent, its credential confirmed before anything again.
      return {
        stage: 1,
        eyebrow: "Pairing",
        title: "Checking the original request",
        lead: "Its answer was not received: whether the Host approved it is checked with this device's saved credential first. Nothing is sent again unless the Host did not approve it.",
        status: "Checking…",
      };

    case "confirming":
      // O15, O22: approved by the Host; confirming, then saving, follow by themselves.
      return {
        stage: 1,
        eyebrow: "Pairing",
        title: "Finishing your connection",
        lead: "Access is approved. Finishing the connection and saving it on this device.",
        facts: [
          { caption: "Waiting", title: "Finishing automatically", tone: "waiting", lines: ["Confirming the connection, then saving access on this device."] },
          { caption: "Host approval", title: "Approved", lines: ["This device is told once everything is saved."] },
        ],
        status: "Confirming…",
      };

    case "leaving":
      if (step.interrupted && step.of?.kind === "local") {
        // O40: going on sends the same withdrawal again, by the request's ID (an idempotent write
        // to the Host, not a read only); never a new request, never a pairing again.
        return {
          stage: 1,
          eyebrow: "This computer",
          title: "Cancellation not confirmed",
          lead: "Whether the Host withdrew your request or removed this device's access is not confirmed yet.",
          facts: [{ caption: "Unknown", title: "Your progress is kept", tone: "waiting", lines: ["Continue checking this cancellation. You don't need to pair again."] }],
          details: requestDetails(step.of.requestId),
          actions: [
            { label: "Close", onPress: close },
            { label: "Continue checking", onPress: () => void actions.withdraw(step.entryId), primary: true },
          ],
        };
      }
      return step.interrupted
        ? {
            stage: 1,
            eyebrow: "Pairing",
            title: "Withdrawal result unknown",
            lead: "The Host did not answer: whether the request was withdrawn is unknown. This device keeps what it needs, and withdraws again when asked (or when the App starts).",
            actions: [
              { label: "Close", onPress: close },
              { label: "Withdraw again", onPress: () => void actions.withdraw(step.entryId), primary: true },
            ],
          }
        : {
            stage: 1,
            eyebrow: "Pairing",
            title: "Withdrawing",
            lead: "Asking the Host to end the request, or to revoke this device if it was approved first.",
            status: "Withdrawing…",
          };

    case "interrupted": {
      const stage = context.stageOf(step.entryId);
      if (stage === "confirmed" || step.confirmed === true) {
        // O24: the Host confirmed this device; only saving it here (its record still `approved`)
        // or choosing it is left to finish.
        return {
          stage: 1,
          eyebrow: "Saving access",
          title: "Couldn't finish saving",
          lead: "The connection was confirmed, but saving it on this device did not finish.",
          facts: [
            {
              caption: "Saving",
              title: "Needs attention",
              tone: "failed",
              lines: [step.storage === null ? "Not finished." : STORAGE[step.storage], step.outcome === null ? "What it left is unknown: trying again reads it back first." : LEFT[step.outcome]],
            },
            { caption: "Connection", title: "Confirmed", lines: ["The Host confirmed this device's access."] },
          ],
          notes: [{ title: "Nothing to ask again", text: "Only saving needs to finish. You don't need to ask for approval again." }],
          actions: [
            { label: "Close", onPress: close },
            ...(context.onSaveMode === undefined ? [] : [{ label: context.changeSaveMode, onPress: () => context.onSaveMode!(step.entryId) }]),
            { label: "Try saving again", onPress: () => void actions.resume(step.entryId), primary: true },
          ],
        };
      }
      const of =
        stage === "approved"
          ? "Confirmation result unknown"
          : stage === "sent"
            ? "Request result unknown"
            : stage === "leaving"
              ? "Withdrawal result unknown"
              : "Pairing result unknown";
      const facts: FactModel[] = [
        {
          caption: "The Host's answer",
          title: step.storage === null ? "None came" : "Not the problem",
          lines: [step.storage === null ? "Not a failure: the result is unknown, and what pairing needs is kept." : "The step stopped on this device."],
        },
      ];
      if (step.storage !== null) {
        facts.push({ caption: "This device's storage", title: STORAGE[step.storage], lines: [step.outcome === null ? "What it left is unknown." : LEFT[step.outcome]] });
      }
      return {
        stage: 1,
        eyebrow: "Pairing",
        title: step.storage === null ? of : "Couldn't save on this device",
        lead: step.storage === null ? "Resume checks that same request; nothing is sent as a second one." : "Go on once storage works again: the same request is resumed.",
        facts,
        actions: [
          { label: "Withdraw request", onPress: () => void actions.withdraw(step.entryId) },
          { label: "Resume", onPress: () => void actions.resume(step.entryId), primary: true },
        ],
      };
    }

    case "saved": {
      const same = context.connection.entryId === step.entryId;
      const avatar: FactModel = same
        ? avatarFact(context.connection, now)
        : { caption: "Avatar · Unknown", title: "Not read yet", lines: ["Read once this Host's connection is checked."] };
      return {
        stage: 2,
        eyebrow: "Ready",
        title: "The Host is saved",
        lead: "This device is authorized, and its connection is saved securely.",
        facts: [
          { caption: "Access granted", title: step.scopes.includes("manage") ? MANAGE : step.scopes.join(", ") },
          {
            caption: "Connection",
            title: step.persistence === "session" ? "Kept for this tab's session" : client.kind === "browser" ? "Remembered in this browser" : client.kind === "desktop" ? "Saved on this Mac" : "Saved on this device",
            lines: [
              ...(step.persistence === "session" ? ["A reload keeps it; a new tab usually starts without it."] : []),
              client.kind === "browser" ? "Forgetting it here does not revoke this device on the Host." : "The credential this device made is in the Keychain; the Host keeps only its hash.",
            ],
          },
          { ...avatar, lines: [...(avatar.lines ?? []), "Disconnecting never stops it."] },
        ],
        actions: [
          { label: "Done", onPress: () => { actions.cancel(); context.onDone(); } },
          { label: "Open Host overview", onPress: () => { actions.cancel(); context.onOpenHost(step.entryId); }, primary: true },
        ],
      };
    }
  }
}

export function PairingScreen(props: PairingScreenProps) {
  const text = useText();
  const { step, actions, invitation, client, deviceName, now, queued } = props;
  // The invitation link last acted on: a new one (another code, a new key) is acted on too.
  const handled = useRef<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // The request a "leave?" question was asked about: it closes when the wait it was asked in ends.
  const [leaving, setLeaving] = useState<string | null>(null);
  // Details, opened for the step shown: closed again by any new step.
  const [detailsOf, setDetailsOf] = useState<PairingStep | null>(null);
  const detailsShown = detailsOf === step;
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
  const { taken, onTaken } = props;
  useEffect(() => {
    if (invitation === undefined || given?.read == null || handled.current === invitation) return;
    handled.current = invitation;
    if (taken?.(invitation)) return;
    // Each new one goes to the pairing service, which begins it, or queues it while the pairing
    // under way is sending or waiting.
    onTaken?.(invitation);
    const { url, routes, code, generation, identityKey, spki, expiresAt } = given.read;
    // Kept for the tab's session where a secret can be (a browser), else saved (the Keychain).
    void actions.begin({ kind: "invitation", address: url, routes, code, generation, expected: { identityKey, spki, expiresAt }, deviceName, persistence: client.sessionSecrets ? "session" : "remembered" });
  }, [actions, client.sessionSecrets, deviceName, given, invitation, onTaken, taken]);

  // Sent to Settings for the Local Network switch: back, the check is made again (it sends
  // nothing; a request is only ever made after it). The service also makes it again by itself
  // once iOS lets the App through (the alert answered): whichever comes first, once.
  const { settings = null } = props;
  useEffect(() => {
    if (settings === null || step.step !== "unreachable" || step.localNetwork === undefined) return undefined;
    const { target } = step;
    return settings.returned(() => void actions.begin(target));
  }, [actions, settings, step]);

  // The countdown while waiting.
  useEffect(() => {
    if (step.step !== "waiting") return undefined;
    const timer = setInterval(() => tick((count) => count + 1), 1000);
    return () => clearInterval(timer);
  }, [step.step]);

  const banner = queued ? <Notice>A new invitation is waiting: it is checked once this pairing ends.</Notice> : undefined;

  if (step.step === "idle") {
    const start = (target: Omit<PairingTarget, "persistence" | "deviceName" | "kind">, name: string, remember: boolean) => {
      try {
        void actions.begin({ ...target, deviceName: name.trim() || deviceName, persistence: remember || !client.sessionSecrets ? "remembered" : "session" });
      } catch (error) {
        if (error instanceof HostAddressError) setProblem(error.message);
        else throw error;
      }
    };
    return (
      <PairingEntry
        key={problem ?? given?.problem ?? "entry"}
        client={client}
        deviceName={deviceName}
        start={start}
        problem={problem ?? given?.problem ?? null}
        manual={props.manual !== undefined}
        address={props.manual?.address}
        onClose={props.onClose}
        banner={banner}
        onScan={props.onScan}
      />
    );
  }

  const page = pageOf(step, {
    actions,
    client,
    settings,
    now: now(),
    connection: props.connection,
    stageOf: props.stageOf,
    again: () => actions.cancel(),
    leave: () => setLeaving(step.step === "waiting" ? step.request.requestId : null),
    close: props.onClose,
    onOpenHost: props.onOpenHost,
    onSaveMode: props.onSaveMode,
    changeSaveMode: text.connection.changeSaveMode,
    pairingPaused: text.connection.pairingPaused,
    connectionCaption: text.settings.host.pages.connection,
    onDone: props.onDone,
  });
  const notes = page.notes ?? [];
  const facts = [...(page.facts ?? []), ...(detailsShown ? (page.details ?? []) : [])];
  const details: ButtonProps[] = page.details !== undefined ? [{ label: detailsShown ? "Hide details" : "Details", onPress: () => setDetailsOf(detailsShown ? null : step) }] : [];
  return (
    <AddHostShell step={page.stage} onClose={props.onClose} banner={banner} footer={{ status: page.status, actions: [...details, ...(page.actions ?? [])] }}>
      <PageHeading eyebrow={page.eyebrow} title={page.title} lead={page.lead} />
      {facts.length + notes.length > 0 ? (
        <Panel side={notes.length > 0 ? notes.map((note) => <Note key={note.title} title={note.title}>{note.text}</Note>) : undefined}>
          {facts.map((fact) => (
            <FactCard key={fact.caption} fact={fact} />
          ))}
        </Panel>
      ) : null}
      {step.step === "waiting" && step.request.kind === "local" ? (
        // O38: withdrawn while waiting; approved first, this device's access is removed instead.
        // Closing is a different action, which leaves the request as it is.
        <Dialog
          visible={leaving === step.request.requestId}
          title="Cancel connecting?"
          lead="Cancel connecting this device to the Host on this computer."
          onCancel={{ label: "Keep connecting", onPress: () => setLeaving(null) }}
          actions={[{ label: "Cancel connection", onPress: () => { setLeaving(null); void actions.withdraw(); }, primary: true }]}
        >
          <FactCard fact={{ caption: "Information", title: "If you cancel", lines: ["While waiting, your request is withdrawn. After approval, this device's access is removed."] }} />
          <FactCard fact={{ caption: "Closing is a different action", title: "Nothing withdrawn by closing", lines: ["Closing this page does not withdraw your request or remove access. If cancellation isn't confirmed, you can continue checking."] }} />
        </Dialog>
      ) : (
        <Dialog
          visible={step.step === "waiting" && leaving === step.request.requestId}
          title="Leave this pairing request?"
          lead="Stopping waiting pauses this device only: the request stays pending on the computer, to resume later. Withdrawing asks the Host to end it."
          onCancel={{ label: "Keep waiting", onPress: () => setLeaving(null) }}
          actions={[
            { label: "Withdraw request", onPress: () => { setLeaving(null); void actions.withdraw(); } },
            { label: "Stop waiting", onPress: () => { setLeaving(null); actions.stopWaiting(); }, primary: true },
          ]}
        >
          <FactCard fact={{ caption: "If the computer approved it first", title: "Withdrawing revokes this device again", lines: ["Until the Host answers, this device keeps what it needs to finish withdrawing."] }} />
        </Dialog>
      )}
    </AddHostShell>
  );
}
