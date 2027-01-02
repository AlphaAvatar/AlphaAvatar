/**
 * Pairing (Figma Add Host C18–C26, D03, E03, P10; O12–O16, O21–O29, O33–O41 on the Host's own
 * computer and after an interruption): open an invitation or enter an address and code, or (in
 * a browser the Host's local entry serves) ask as this computer's first device without a code;
 * see what the check found, confirm the Host by its identity, wait for approval (comparing the
 * code the Host chose), and the result. A browser chooses where it keeps the access first (C21B).
 * Each failure says what it is, and an outcome not known is said to be unknown, never failed,
 * cancelled or not done: the same request is checked again, never sent as a second one. Pausing
 * the wait (only on this device) and withdrawing (on the Host, asked first) are two actions.
 * Nothing here sends a request on its own, and leaving this page does not end a pairing under way.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { ButtonColumn, ComparisonCode, FactCard, Note, Notice, PageHeading, Panel, type Activity, type FactModel } from "../../../../../components/content/blocks";
import { Dialog } from "../../../../../components/controls/dialog";
import type { IconName } from "../../../../../components/controls/icons";
import { Button, type ButtonProps } from "../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../components/controls/settings-rows";
import { avatarFact } from "../../../../../components/host/facts";
import { versionAdvice } from "../../../../../components/host/versions";
import { useText, type Messages } from "../../../../../i18n";
import { HostAddressError, InvitationError, parseInvitation, pinForPeople, type Invitation } from "../../../../../protocol";
import type { ConnectionState } from "../../../../../services/hosts/host/connection/connection-view";
import type { CredentialStage, PairingKind } from "../../../../../services/hosts/host-registry";
import type { PairingStep, PairingTarget } from "../../../../../services/hosts/add/pairing/pairing";
import type { ClientProfile } from "../../../../../services/runtime";
import { colors, space, type } from "../../../../../theme";
import { AddHostShell } from "../AddHostShell";
import { PairingEntry, SaveChoice, type EntryMode, type EntryProblem } from "./components/PairingEntry";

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
  /** `requestId`: the request asked about; withdrawn only while the pairing kept is still it. */
  withdraw(entryId?: string, requestId?: string | null): Promise<void>;
  cancel(): void;
  /** Check the Host shown unreachable again through its relay: the person's choice, asked first. */
  connectThroughRelay(): Promise<void>;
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
  /** Open on the address and code, filled with this address: a saved Host's (pairing it again),
   * or a device found nearby (`nearby`, Figma K3), with the saved Host whose ID it announced
   * (`saved`, its entry: a hint, never a check). */
  readonly manual?: { readonly address: string; readonly nearby?: boolean; readonly saved?: string | null };
  /** This App has a code scanner here (iOS). */
  readonly scans?: boolean;
  /** Back to the devices found nearby (K3's previous page). */
  readonly onNearby?: () => void;
  /** The Web keeps a credential for the session of the tab that paired (sessionStorage: a reload
   * keeps it; a new tab usually starts without it, a page that tab opens may be given a copy)
   * unless the user chooses to remember it in this browser (C21B). */
  readonly client: ClientProfile;
  readonly deviceName: string;
  readonly now: () => number;
  /** The managed Host's connection: shown on the result only when it is the Host just saved. */
  readonly connection: ConnectionState;
  /** The stage a saved pairing reached, by its saved Host: what an unknown outcome was of. */
  readonly stageOf: (entryId: string) => CredentialStage | null;
  /** The request a saved pairing is of, by its saved Host (null: none kept). */
  readonly requestOf: (entryId: string) => string | null;
  /** A saved Host's name (null: not saved here). */
  readonly hostName?: (entryId: string) => string | null;
  /** This App's page in the system's Settings (iOS: its Local Network switch); none elsewhere.
   * Coming back from it, a check it was opened for is made again (nothing was sent before). */
  readonly settings?: PairingSettings | null;
  readonly onClose: () => void;
  /** Add a Host (D00): choosing another Host, the entry's previous step, stopping a check. */
  readonly onAddHost: () => void;
  /** Scan a new invitation (an expired one's page, Figma KE). */
  readonly onScan?: () => void;
  readonly onOpenHost: (entryId: string) => void;
  /** The saved Host's save mode (O24 → O42; the Web): none where there is nothing to change. */
  readonly onSaveMode?: (entryId: string) => void;
  readonly onDone: () => void;
}

type Words = Messages["add"]["pairing"];

function hostOf(address: string): string {
  return address.replace(/^https?:\/\//, "");
}

function countdown(until: number | null, now: number, x: Words): string {
  if (until === null) return x.untilDecided;
  const left = Math.max(0, Math.round((until - now) / 1000));
  return x.expiresIn(String(Math.floor(left / 60)).padStart(2, "0"), String(left % 60).padStart(2, "0"));
}

/** One step's page: the step it belongs to, what it says, and what may be done. */
interface Page {
  readonly stage: 0 | 1 | 2;
  readonly eyebrow?: string;
  readonly title: string;
  readonly lead?: string;
  /** A request's comparison code, large: whoever approves sees the same. */
  readonly comparison?: { readonly caption: string; readonly code: string | null; readonly line: string };
  readonly facts?: readonly FactModel[];
  readonly notes?: readonly { readonly title: string; readonly text: string }[];
  /** A line under the cards. */
  readonly note?: string;
  /** Other ways on, as rows (under their heading, where they have one). */
  readonly rows?: { readonly title?: string; readonly items: readonly { readonly label: string; readonly detail?: string; readonly icon?: IconName; readonly onPress: () => void }[] };
  /** What runs by itself, as the design's Loading action (Figma KF): its verb, busy, no Cancel. */
  readonly progress?: string;
  readonly actions?: readonly ButtonProps[];
  readonly status?: string;
  /** Shown on asking (Details): identifiers a person rarely needs. */
  readonly details?: readonly FactModel[];
  /** D03's Connection & identity details, over the page. */
  readonly identity?: readonly FactModel[];
}

interface Context {
  readonly x: Words;
  readonly actions: PairingActions;
  readonly client: ClientProfile;
  readonly settings: PairingSettings | null;
  readonly now: number;
  readonly deviceName: string;
  readonly connection: ConnectionState;
  readonly stageOf: (entryId: string) => CredentialStage | null;
  readonly requestOf: (entryId: string) => string | null;
  readonly hostName: (entryId: string) => string;
  /** The entry again, as this mode: nothing under way ends (a check is abandoned). */
  readonly entry: (mode: EntryMode) => void;
  readonly addHost: () => void;
  /** Scan a new invitation (its page says why where this App has no code scanner); null where
   * the route offers no scanning. */
  readonly scan: (() => void) | null;
  /** Ask before withdrawing the pairing kept for `entryId` (O25; a local one O38). */
  readonly askWithdraw: (entryId: string) => void;
  /** Ask before connecting through the Host's relay (what the relay sees). */
  readonly askRelay: () => void;
  readonly showIdentity: () => void;
  /** The browser's save choice again, for a request this device could not keep (O29). */
  readonly chooseSaveMode: (target: PairingTarget) => void;
  readonly close: () => void;
  readonly onOpenHost: (entryId: string) => void;
  readonly onSaveMode?: (entryId: string) => void;
  readonly onDone: () => void;
  /** Their words, from the Host's own pages' text. */
  readonly changeSaveMode: string;
  readonly pairingPaused: string;
  readonly connectionCaption: string;
  /** A Host's facts, in this page's language. */
  readonly facts: Messages["host"]["facts"];
}

/** A request's ID, for Details only: never in a page's own words. */
function requestDetails(requestId: string, x: Words): FactModel[] {
  return [{ caption: x.request.caption, title: x.request.title, code: requestId, lines: [x.request.line] }];
}

/** The way back to an entry from a failure: the one it began with (an invitation names its Host). */
/** How a leaving is told, by what the Host's answers showed: revoked here (after an approval), or
 * the credential no longer accepted with its approval known, or not. */
function leftAs(step: Extract<PairingStep, { step: "left" }>): "left" | "leftNotAccepted" | "leftUnknown" {
  return step.ended === "revoked" ? "left" : step.approved === true ? "leftNotAccepted" : "leftUnknown";
}

function restart(target: PairingTarget | null, context: Context): ButtonProps {
  const { x, entry } = context;
  return target !== null && target.expected === null ? { label: x.manual, onPress: () => entry("manual") } : { label: x.openInvitation, onPress: () => entry("invite") };
}

/** Both entries (E03, P10, C20): an address and code, or an invitation. */
function entries(context: Context): ButtonProps[] {
  const { x, entry } = context;
  return [
    { label: x.openInvitation, onPress: () => entry("invite"), primary: true },
    { label: x.manual, onPress: () => entry("manual") },
  ];
}

/** What the heading's status mark says of a pairing step (the shared status mark): reading the
 * Host, sending or letting go, waiting for someone's approval, interrupted, not reached. */
function activityOf(step: Exclude<PairingStep, { step: "idle" }>): Activity | undefined {
  switch (step.step) {
    case "checking":
    case "recovering":
      return "read";
    case "requesting":
    case "confirming":
    case "leaving":
      return "run";
    case "waiting":
      return "wait";
    case "interrupted":
    case "stopped":
      return "interrupted";
    case "unreachable":
      return "failed";
    default:
      return undefined;
  }
}

function pageOf(step: Exclude<PairingStep, { step: "idle" }>, context: Context): Page {
  const { x, actions, client, now } = context;
  // Offered for a request this device still holds only: with none (its credential gone), there is
  // nothing of its own to withdraw, and no asking could name what it is about.
  const withdraw = (entryId: string, requestId: string | null): ButtonProps[] => (requestId === null ? [] : [{ label: x.askWithdraw, onPress: () => context.askWithdraw(entryId) }]);

  switch (step.step) {
    case "checking":
      // C22, in the check's own order: the version (`/hello`), the identity, then the connection
      // it is bound to. One step is shown while it runs, not each part's progress.
      return {
        stage: 1,
        eyebrow: x.connection(hostOf(step.target.address)),
        title: x.checking.title(hostOf(step.target.address)),
        lead: x.checking.lead,
        facts: [
          { caption: x.checking.compatibility, title: x.checking.compatibilityTitle, tone: "waiting", lines: [x.checking.compatibilityLine] },
          { caption: x.checking.identity, title: x.checking.identityTitle, lines: [x.checking.identityLine] },
          { caption: x.checking.proof, title: x.checking.proofTitle, lines: [client.seesKeys ? x.checking.proofKeys : x.checking.proofOrigin] },
        ],
        status: x.checking.status,
        actions: [{ label: x.checking.stop, onPress: context.addHost }],
      };

    case "invitation_expired":
      // Figma KE: a new invitation, scanned or opened; the old one is never tried again.
      return {
        stage: 0,
        title: x.expired.title,
        lead: x.expired.lead,
        rows: {
          items: [
            ...(context.scan === null ? [] : [{ label: x.expired.scanNew, detail: x.expired.scanNewDetail, icon: "qr-code" as const, onPress: context.scan }]),
            { label: x.expired.openNew, detail: x.expired.openNewDetail, icon: "link", onPress: () => context.entry("invite") },
          ],
        },
      };

    case "unreachable": {
      const host = hostOf(step.target.address);
      const retry = (label: string): ButtonProps => ({ label, onPress: () => actions.begin(step.target), primary: true });
      if (step.reason === "blocked") {
        // Not a network failure: this page's own policy allows no connection there.
        return {
          stage: 0,
          eyebrow: x.connection(host),
          title: x.blocked.title(host),
          lead: x.blocked.lead,
          facts: [{ caption: x.blocked.caption, title: x.blocked.fact, code: step.target.address, lines: [x.blocked.line] }],
          actions: [restart(step.target, context)],
        };
      }
      if (step.reason === "unsupported") {
        return { stage: 0, eyebrow: x.connection(host), title: x.unsupported.title, lead: x.unsupported[client.kind] };
      }
      // Where the platform has a Local Network setting (iOS) and a route is on this network.
      const openSettings: ButtonProps[] = context.settings === null || step.localNetwork === undefined ? [] : [{ label: x.openSettings, onPress: () => context.settings?.open() }];
      const others = { title: x.otherMethods, items: [{ label: x.openInvitation, detail: x.otherInvitation, onPress: () => context.entry("invite") }] };
      if (step.localNetwork === "blocked") {
        // C18: iOS says the App may not reach it now; whether the person decided it cannot say
        // (its alert may still be up). Nothing was sent; allowed, the check goes on by itself.
        return {
          stage: 1,
          eyebrow: x.addHost,
          title: x.localNetwork.title,
          lead: x.localNetwork.lead(host),
          facts: [{ caption: x.localNetwork.caption, title: x.localNetwork.fact, lines: x.localNetwork.lines }],
          notes: [{ title: x.localNetwork.ownTitle, text: x.localNetwork.own }],
          rows: others,
          actions: [retry(x.continueChecking), ...openSettings],
        };
      }
      if (step.localNetwork === "unknown") {
        // C18b: not reached, and iOS cannot say whether the setting is why: never said denied.
        return {
          stage: 1,
          eyebrow: x.addHost,
          title: x.unconfirmed.title,
          lead: x.unconfirmed.lead(host),
          facts: [{ caption: x.unconfirmed.caption, title: x.unconfirmed.fact, lines: x.unconfirmed.lines }],
          rows: others,
          actions: [retry(x.continueChecking), ...openSettings],
        };
      }
      if (step.reason === "server") {
        return {
          stage: 1,
          eyebrow: x.connection(host),
          title: x.server.title(host),
          lead: x.server.lead,
          facts: [{ caption: x.server.caption, title: x.server.fact, lines: [x.server.line] }],
          // A task: trying again first, entering the details instead after it.
          actions: [retry(x.tryAgain), restart(step.target, context)],
        };
      }
      // Its routes list a relay's this attempt did not take: offered, never taken unasked; or
      // said unavailable where this platform has none.
      const relay: FactModel[] =
        step.relay === "offered"
          ? [{ caption: x.relay.caption, title: x.relay.offered, lines: [x.relay.offeredLine] }]
          : step.relay === "unsupported"
            ? [{ caption: x.relay.caption, title: x.relay.unsupported, lines: [x.relay.unsupportedLine[client.kind]] }]
            : [];
      const through: ButtonProps[] = step.relay === "offered" ? [{ label: x.relay.connect, onPress: context.askRelay, primary: true }] : [];
      if (step.reason === "relay_only") {
        // Online, its only routes a relay's: nothing tried, waiting for the person's choice (or
        // said unavailable on this platform); never "offline".
        return {
          stage: 1,
          eyebrow: x.connection(host),
          title: x.relay.onlyTitle(host),
          lead: x.relay.onlyLead,
          facts: step.relay === "offered" ? [{ caption: x.relay.caption, title: x.relay.offered, lines: [x.relay.onlyOffered] }] : relay,
          actions: [...through, restart(step.target, context)],
        };
      }
      return {
        stage: 1,
        eyebrow: x.connection(host),
        title: x.unreachable.title(host),
        lead: x.unreachable[step.reason],
        facts: [{ caption: x.unreachable.caption, title: x.unreachable.fact, lines: [x.unreachable.causes[client.kind]] }, ...relay],
        notes: [{ title: x.remoteTitle, text: x.remote }],
        actions: [...through, retry(x.tryAgain), restart(step.target, context), ...openSettings],
      };
    }

    case "redirected":
      return {
        stage: 1,
        eyebrow: x.connection(hostOf(step.target.address)),
        title: x.redirected.title,
        lead: x.redirected.lead(step.detail),
        notes: [{ title: x.whatToDo, text: x.redirected.note }],
        actions: [restart(step.target, context)],
      };

    case "untrusted":
      return step.shown === null
        ? {
            stage: 1,
            eyebrow: x.connection(hostOf(step.target.address)),
            title: x.untrusted.title,
            lead: client.seesKeys ? x.untrusted.leadKeys : x.untrusted.leadBrowser,
            notes: [{ title: x.whatToDo, text: x.untrusted.note }],
            actions: [restart(step.target, context)],
          }
        : {
            stage: 1,
            eyebrow: x.connection(hostOf(step.target.address)),
            title: x.unsigned.title,
            lead: x.unsigned.lead,
            facts: [{ caption: x.unsigned.caption, title: x.unsigned.fact, code: pinForPeople(step.shown) }],
            notes: [{ title: x.whatToDo, text: x.unsigned.note }],
            actions: [restart(step.target, context)],
          };

    case "unverified": {
      const { target, entryId } = step;
      const retry: ButtonProps | null =
        entryId !== null
          ? { label: x.tryAgain, onPress: () => actions.resume(entryId), primary: true }
          : target !== null
            ? { label: x.tryAgain, onPress: () => actions.begin(target), primary: true }
            : null;
      return {
        stage: 1,
        title: step.problem === "not_listed" ? x.unverified.notListed : x.unverified.title,
        lead: x.unverified.lead(x.identityProblems[step.problem]),
        notes: [{ title: x.whatToDo, text: entryId !== null ? `${x.unverified.note} ${x.unverified.kept}` : x.unverified.note }],
        // A task: trying again first (when there is something to try), the details after it.
        actions: [...(retry === null ? [] : [retry]), restart(target, context)],
      };
    }

    case "incompatible": {
      const advice = versionAdvice(step.compatibility, context.facts.versions);
      const { entryId } = step;
      return {
        stage: 1,
        title: advice.title,
        lead: advice.text,
        facts: [entryId !== null ? { caption: x.incompatible.keptCaption, title: x.incompatible.kept, lines: [x.incompatible.keptLine] } : { caption: x.incompatible.sentCaption, title: x.incompatible.sent, lines: [x.incompatible.sentLine] }],
        actions: entryId !== null ? [{ label: x.checkAgain, onPress: () => actions.resume(entryId), primary: true }] : [restart(step.target, context)],
      };
    }

    case "not_this_host":
      return {
        stage: 1,
        eyebrow: x.connection(hostOf(step.target.address)),
        title: x.otherHost.title,
        lead: step.target.expected !== null ? x.otherHost.leadInvitation : x.otherHost.leadSaved,
        notes: [{ title: x.whatToDo, text: x.otherHost.note }],
        actions: [restart(step.target, context)],
      };

    case "already_paired":
      return {
        stage: 1,
        title: x.paired.title,
        lead: x.paired.lead,
        notes: [{ title: x.paired.againTitle, text: x.paired.again }],
        actions: [{ label: x.paired.goOn, onPress: () => actions.resume(step.entryId), primary: true }],
      };

    case "local_unavailable":
      // O13: its "Recover on Host computer" needs the Host's application (next stage), not here yet.
      return step.reason === "closed"
        ? {
            stage: 1,
            title: x.owned.title,
            lead: x.owned.lead,
            facts: [{ caption: x.information, title: x.owned.fact, lines: [x.owned.line] }],
            actions: [{ label: x.openInvitation, onPress: () => context.entry("invite"), primary: true }],
          }
        : {
            stage: 1,
            title: x.busy.title,
            lead: x.busy.lead,
            actions: [{ label: x.checkAgain, onPress: () => actions.begin(step.target), primary: true }],
          };

    case "confirm": {
      const host = hostOf(step.target.address);
      if (step.target.kind === "local") {
        // O12: one way on, opening the approval; leaving is the page's path or Close.
        return {
          stage: 1,
          title: x.local.title,
          lead: x.local.lead,
          facts: [
            { caption: x.local.identity, title: x.hostId(step.host.hostId), code: step.host.fingerprint || undefined, lines: [x.local.identityLine] },
            { caption: x.local.client, title: x.local.clientTitle, lines: [x.local.clientLine] },
            { caption: x.requested, title: x.local.access, lines: [x.local.accessLine] },
          ],
          note: x.local.note,
          actions: [{ label: x.local.open, onPress: () => actions.request(), primary: true }],
        };
      }
      // Figma KV: the device by its address, what is asked, the identity a row away (KI: the Host
      // ID, the fingerprint, and the connection and version checked); Request access, then Cancel
      // (back to Add a Host, as Choose another Host was).
      return {
        stage: 1,
        title: x.confirm.title(host),
        lead: x.confirm.lead,
        facts: [
          { caption: x.confirm.device, title: host, lines: [step.compare ? x.confirm.compare : x.confirm.checked] },
          { caption: x.requested, title: x.manage, lines: [x.confirm.starts] },
        ],
        rows: { items: [{ label: x.confirm.identityRow, detail: x.confirm.identityRowDetail, onPress: context.showIdentity }] },
        identity: [
          { caption: x.confirm.hostIdLabel, title: step.host.hostId, lines: [step.target.expected === null ? x.confirm.fromAnswer : x.confirm.fromInvitation] },
          { caption: x.confirm.fingerprint, title: step.host.fingerprint, lines: [x.confirm.fingerprintSource] },
          { caption: x.confirm.transport, title: x.confirm.transports[step.transport.state] },
          { caption: x.confirm.version, title: step.host.version, lines: [x.confirm.nothingSent] },
        ],
        actions: [
          { label: x.confirm.request, onPress: () => actions.request(), primary: true },
          { label: x.confirm.cancel, onPress: context.addHost },
        ],
      };
    }

    case "requesting":
      return step.phase === "saving"
        ? { stage: 1, title: x.requesting.savingTitle, lead: x.requesting.savingLead, status: x.requesting.saving }
        : { stage: 1, title: x.requesting.sendingTitle, lead: x.requesting.sendingLead, status: x.requesting.sending };

    case "not_requested": {
      const { entryId, target } = step;
      if (step.reason === "unknown" && entryId !== null) {
        // O21: no answer came: the same request is checked again, never a second one.
        return {
          stage: 1,
          title: x.unknownRequest.title,
          lead: x.unknownRequest.lead,
          facts: [{ caption: x.unknownRequest.caption, title: x.unknownRequest.fact, tone: "waiting", lines: [x.unknownRequest.line] }],
          note: x.unknownRequest.note,
          actions: [{ label: x.continueChecking, onPress: () => actions.resume(entryId), primary: true }, ...withdraw(entryId, context.requestOf(entryId))],
        };
      }
      if (step.reason === "relay_off") {
        // Certainly not sent: the relay was turned off on this device before it went. Kept, so a
        // later send is this same request: allowed again on the Host's own pages, or tried over
        // its direct routes now.
        const host = target === null ? x.theHost : hostOf(target.address);
        return {
          stage: 1,
          title: x.relayOff.title,
          lead: x.relayOff.lead(host),
          facts: [{ caption: x.relayOff.caption, title: x.relayOff.fact, tone: "inactive", lines: [x.relayOff.line] }],
          note: x.relayOff.note,
          actions:
            entryId === null
              ? [restart(target, context)]
              : [{ label: x.relayOff.direct, onPress: () => actions.resume(entryId), primary: true }, { label: x.relayOff.allowAgain, onPress: () => context.onOpenHost(entryId) }],
        };
      }
      if (step.reason === "storage") {
        // O41: kept here before anything is sent, so nothing was: no request exists on the Host.
        const failure = step.storage ?? null;
        const outcome = step.outcome ?? null;
        const again: ButtonProps | null =
          target === null
            ? null
            : client.sessionSecrets
              ? { label: x.storage.choose, onPress: () => context.chooseSaveMode(target), primary: true }
              : { label: x.tryAgain, onPress: () => actions.begin(target), primary: true };
        return {
          stage: 1,
          title: x.storage.title,
          lead: x.storage.lead,
          facts: [
            { caption: x.storage.failed, title: x.storage.nothing, tone: "failed", lines: [x.storage.nothingLine] },
            { caption: x.storage.request, title: x.storage.notCreated, lines: [x.storage.notCreatedLine] },
            { caption: x.storage.local, title: x.storage.incomplete, lines: [failure === null ? x.storage.notKept : x.storageFailures[failure], outcome === null ? x.left.unknown : x.left[outcome]] },
          ],
          actions: again === null ? [] : [again],
        };
      }
      const { title, lead } = x.refusals[step.reason === "unknown" ? "lost" : step.reason];
      return { stage: 1, title, lead, actions: target !== null ? [{ label: x.askAgain, onPress: () => actions.begin(target), primary: true }, restart(target, context)] : [restart(null, context)] };
    }

    case "waiting": {
      const { request, compatibility, interrupted } = step;
      const here = request.kind === "local";
      const facts: FactModel[] = [];
      if (step.disconnected === true) facts.push({ caption: context.connectionCaption, title: context.pairingPaused, tone: "inactive" });
      const left = compatibility !== null ? x.waiting.forVersion : interrupted ? x.waiting.interrupted : countdown(request.expiresAt, now, x);
      const tone = compatibility !== null || interrupted ? "waiting" : "running";
      if (compatibility !== null) {
        const advice = versionAdvice(compatibility, context.facts.versions);
        facts.push({ caption: x.waiting.version, title: advice.title, lines: [advice.text, x.waiting.versionKept] });
      }
      // The lead says to compare the codes (Figma KW); a local request's page says how, under it.
      const comparison = { caption: x.waiting.comparison, code: request.comparisonCode, line: here ? x.waiting.generated : "" };
      const details = requestDetails(request.requestId, x);
      if (here && step.hostWindow === "closed") {
        // O34: the Host application's window was closed; the request is not decided by it.
        return {
          stage: 1,
          title: x.closedWindow.title,
          lead: x.closedWindow.lead,
          comparison,
          facts: [{ caption: x.closedWindow.caption, title: x.closedWindow.fact, tone: "waiting", lines: [x.closedWindow.line] }, ...facts],
          note: x.closedWindow.note,
          details,
          actions: [{ label: x.continueChecking, onPress: () => actions.resume(request.entryId), primary: true }, { label: x.local.cancel, onPress: () => context.askWithdraw(request.entryId) }],
        };
      }
      if (here) {
        // O14: decided in AlphaAvatar on this computer; checking reads the same request.
        return {
          stage: 1,
          title: x.local.waitingTitle,
          lead: x.local.waitingLead,
          comparison,
          facts: [{ caption: x.waiting.caption, title: x.local.decision, tone, lines: [x.local.decisionLine, left] }, ...facts],
          note: x.local.leave,
          details,
          actions: [{ label: x.continueChecking, onPress: () => actions.resume(request.entryId), primary: true }, { label: x.local.cancel, onPress: () => context.askWithdraw(request.entryId) }],
        };
      }
      // Figma KW (C23): pausing stops checks here only; withdrawing asks the Host, asked first
      // (O25); the request is kept when the page closes. When it expires stays said.
      return {
        stage: 1,
        title: x.waiting.title,
        lead: x.waiting.lead,
        comparison,
        facts: [...facts, { caption: context.hostName(request.entryId), title: x.waiting.sent, tone, lines: [left, x.waiting.keeps] }],
        details,
        actions: [{ label: x.waiting.pause, onPress: () => actions.stopWaiting() }, ...withdraw(request.entryId, request.requestId)],
      };
    }

    case "stopped": {
      // O27, Figma KQ: waiting paused on this device only. Its checks to come stopped, so what the
      // Host has done since (approved, declined) is not known here: nothing says it has not
      // replied. A check already under way may still finish, an approval it brings completing this
      // same pairing (the service's contract), so the page says so rather than "nothing more is
      // sent". The request stays its Host's; resuming checks that same request.
      const host = context.hostName(step.request.entryId);
      return {
        stage: 1,
        title: x.stopped.title,
        lead: x.stopped.lead(host),
        facts: [{ caption: host, title: x.stopped.fact, lines: [x.stopped.underWay, x.stopped.line] }],
        details: requestDetails(step.request.requestId, x),
        actions: [{ label: x.stopped.resume, onPress: () => actions.resume(), primary: true }, ...withdraw(step.request.entryId, step.request.requestId)],
      };
    }

    case "rejected":
    case "expired":
    case "invalidated":
    case "withdrawn":
    case "left": {
      const local = step.of?.kind === "local" ? step.of : null;
      if (local !== null && (step.step === "rejected" || step.step === "withdrawn" || step.step === "left")) {
        // O33, O39 (withdrawn, or access removed after approval): back to this Host's review
        // (O12), checked again; a new local request is made only by Open approval.
        const { address, deviceName } = local;
        const review =
          address === null
            ? context.close
            : () => void actions.begin({ kind: "local", address, routes: [address], code: "", generation: null, expected: null, deviceName, persistence: client.sessionSecrets ? "session" : "remembered" });
        // Left: said as the Host's answers showed it (revoked here after an approval; else only that
        // the credential is no longer accepted, its approval known or not), nothing more.
        const shown = step.step === "left" ? x.localEnded[leftAs(step)] : x.localEnded[step.step];
        return {
          stage: 1,
          title: shown.title,
          lead: shown.lead,
          facts: [{ caption: shown.caption, title: shown.fact, lines: [shown.line] }],
          note: shown.note,
          details: requestDetails(local.requestId, x),
          actions: [
            { label: x.localEnded.review, onPress: review, primary: true },
            { label: x.chooseAnother, onPress: context.addHost },
          ],
        };
      }
      if (step.step === "expired" || step.step === "invalidated") {
        // P10: the Host has it no longer; a new request starts from an entry.
        return {
          stage: 1,
          title: x.gone.title,
          lead: x.gone.lead,
          facts: [{ caption: x.gone.caption, title: x.gone.fact, lines: [step.step === "expired" ? x.gone.expired : x.gone.invalidated, x.gone.line] }],
          actions: entries(context),
        };
      }
      const { title, lead } = step.step === "left" ? x.ended[leftAs(step)] : x.ended[step.step];
      // Figma KR, KY: back to Add a Host, its ways in all there; leaving the Host says how to again.
      return { stage: 1, title, lead, actions: step.step === "left" ? entries(context) : [{ label: x.backToAdd, onPress: context.addHost, primary: true }] };
    }

    case "recovering":
      // O73: a request that may have been sent, its credential confirmed before anything again.
      return { stage: 1, title: x.recovering.title, lead: x.recovering.lead, status: x.checkingStatus };

    case "confirming":
      // O15, O22: approved by the Host; confirming, then saving, follow by themselves.
      // Figma KF: one busy action, no Cancel.
      return { stage: 1, title: x.confirming.title, lead: x.confirming.lead, progress: x.confirming.status };

    case "leaving":
      if (step.interrupted && step.of?.kind === "local") {
        // O40: going on sends the same withdrawal again, by the request's ID (an idempotent write
        // to the Host, not a read only); never a new request, never a pairing again.
        return {
          stage: 1,
          title: x.cancelUnknown.title,
          lead: x.cancelUnknown.lead,
          facts: [{ caption: x.unknown, title: x.cancelUnknown.fact, tone: "waiting", lines: [x.cancelUnknown.line] }],
          details: requestDetails(step.of.requestId, x),
          actions: [{ label: x.continueChecking, onPress: () => actions.withdraw(step.entryId), primary: true }],
        };
      }
      return step.interrupted
        ? {
            // O26: the same withdrawal again, never a new request.
            stage: 1,
            title: x.withdrawUnknown.title,
            lead: x.withdrawUnknown.lead,
            facts: [{ caption: x.unknown, title: x.withdrawUnknown.fact, tone: "waiting", lines: [x.withdrawUnknown.line] }],
            actions: [{ label: x.withdrawUnknown.check, onPress: () => actions.withdraw(step.entryId), primary: true }],
          }
        : { stage: 1, title: x.withdrawing.title, lead: x.withdrawing.lead, status: x.withdrawing.status };

    case "interrupted": {
      const stage = context.stageOf(step.entryId);
      if (stage === "confirmed" || step.confirmed === true) {
        // O24: the Host confirmed this device; only saving it here (its record still `approved`)
        // or choosing it is left to finish.
        return {
          stage: 1,
          title: x.saving.title,
          lead: x.saving.lead,
          facts: [
            {
              caption: x.saving.caption,
              title: x.saving.fact,
              tone: "failed",
              lines: [step.storage === null ? x.saving.notFinished : x.storageFailures[step.storage], step.outcome === null ? x.saving.unknown : x.left[step.outcome]],
            },
            { caption: x.saving.connection, title: x.saving.confirmed, lines: [x.saving.confirmedLine] },
            // What was saved before stays as it was only when storage says nothing changed.
            ...(step.outcome === "unchanged" ? [{ caption: x.saving.saved, title: x.saving.retained, lines: [x.saving.retainedLine] }] : []),
          ],
          note: x.saving.note,
          actions: [
            { label: x.saving.retry, onPress: () => actions.resume(step.entryId), primary: true },
            ...(context.onSaveMode === undefined ? [] : [{ label: context.changeSaveMode, onPress: () => context.onSaveMode!(step.entryId) }]),
          ],
        };
      }
      if (step.storage !== null) {
        return {
          stage: 1,
          title: x.interrupted.storageTitle,
          lead: x.interrupted.storageLead,
          facts: [
            { caption: x.interrupted.answer, title: x.interrupted.notProblem, lines: [x.interrupted.stopped] },
            { caption: x.interrupted.storage, title: x.storageFailures[step.storage], lines: [step.outcome === null ? x.left.unknown : x.left[step.outcome]] },
          ],
          actions: [{ label: x.tryAgain, onPress: () => actions.resume(step.entryId), primary: true }, ...withdraw(step.entryId, context.requestOf(step.entryId))],
        };
      }
      // O23, O21, O26: what is not known yet is checked again; nothing is asked a second time.
      const of = stage === "approved" ? x.interrupted.approved : stage === "sent" ? x.interrupted.sent : stage === "leaving" ? x.interrupted.leaving : x.interrupted.pairing;
      return {
        stage: 1,
        title: of.title,
        lead: of.lead,
        facts: [{ caption: x.unknown, title: x.interrupted.kept, tone: "waiting", lines: [x.interrupted.keptLine] }],
        actions: [{ label: x.continueChecking, onPress: () => actions.resume(step.entryId), primary: true }, ...withdraw(step.entryId, context.requestOf(step.entryId))],
      };
    }

    case "saved": {
      // O28.
      const same = context.connection.entryId === step.entryId;
      const avatar: FactModel = same ? avatarFact(context.connection, now, context.facts) : { caption: x.saved.avatarCaption, title: x.saved.avatarUnread, lines: [x.saved.avatarLine] };
      return {
        stage: 2,
        title: x.saved.title(context.hostName(step.entryId)),
        lead: x.saved.lead,
        facts: [
          // When it was saved is not said: no time is kept for it (Figma KD's "Just now" is an
          // example). Where it is kept is the connection's fact, below.
          { caption: x.saved.pairing, title: x.saved.approvedSaved, tone: "healthy" },
          { caption: x.saved.granted, title: step.scopes.includes("manage") ? x.manage : step.scopes.join(", ") },
          {
            caption: x.saved.connection,
            title: step.persistence === "session" ? x.saved.session : x.saved.kept[client.kind],
            lines: [...(step.persistence === "session" ? [x.saved.sessionLine] : []), client.kind === "browser" ? x.saved.forget : x.saved.keychain],
          },
          { ...avatar, lines: [...(avatar.lines ?? []), x.saved.disconnect] },
        ],
        actions: [
          {
            label: x.saved.finish,
            onPress: () => {
              actions.cancel();
              context.onDone();
            },
            primary: true,
          },
          {
            label: x.saved.open,
            onPress: () => {
              actions.cancel();
              context.onOpenHost(step.entryId);
            },
          },
        ],
      };
    }
  }
}

/** The request a page offers to withdraw: its saved Host and the request itself (one ended and
 * another made for the same Host is another request, never withdrawn by an earlier asking). */
interface Withdrawable {
  readonly entryId: string;
  readonly requestId: string;
}

function withdrawable(step: PairingStep, requestOf: (entryId: string) => string | null): Withdrawable | null {
  switch (step.step) {
    case "waiting":
    case "stopped":
      return { entryId: step.request.entryId, requestId: step.request.requestId };
    case "not_requested":
    case "interrupted": {
      // Its request as this device holds it; none held (its credential gone), nothing to ask about.
      const entryId = step.step === "interrupted" ? step.entryId : step.reason === "unknown" ? step.entryId : null;
      const requestId = entryId === null ? null : requestOf(entryId);
      return entryId === null || requestId === null ? null : { entryId, requestId };
    }
    default:
      return null;
  }
}

const same = (one: Withdrawable | null, other: Withdrawable | null): boolean => one !== null && other !== null && one.entryId === other.entryId && one.requestId === other.requestId;

/** A comparison code, large, as both screens show it. */
/** A request's comparison code (Figma KW): the code alone, large and centred on its own panel,
 * said with what it is; a line under it where the page has one (a local request's). */
function Comparison({ caption, code, line, pending }: { readonly caption: string; readonly code: string | null; readonly line: string; readonly pending: string }) {
  return (
    <View style={styles.comparisonBlock}>
      <ComparisonCode caption={caption} code={code} pending={pending} />
      {line === "" ? null : <Text style={styles.line}>{line}</Text>}
    </View>
  );
}

/** What an invitation names, to check, from this device (`deviceName`). */
function invitationTarget(read: Invitation, deviceName: string): Omit<PairingTarget, "persistence"> {
  const { url, routes, code, generation, identityKey, spki, expiresAt } = read;
  return { kind: "invitation", address: url, routes, code, generation, expected: { identityKey, spki, expiresAt }, deviceName };
}

/** A browser's pending choice of where to keep what is asked (C21B, O29): the target to begin,
 * the link it came from (noted as taken once begun), and the save mode that failed. */
interface Choosing {
  readonly target: Omit<PairingTarget, "persistence">;
  readonly link?: string;
  readonly failed?: "session" | "remembered";
}

export function PairingScreen(props: PairingScreenProps) {
  const text = useText();
  const x = text.add.pairing;
  const { step, actions, invitation, client, deviceName, now, queued } = props;
  // The invitation link last acted on: a new one (another code, a new key) is acted on too.
  const handled = useRef<string | null>(null);
  const [problem, setProblem] = useState<EntryProblem | null>(null);
  const [mode, setMode] = useState<EntryMode>(props.manual !== undefined ? "manual" : "invite");
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  // The request a withdrawal was asked about: asking ends once that request is shown no more
  // (ended, or another made for the same Host), or another way in is chosen.
  const [asked, setAsked] = useState<Withdrawable | null>(null);
  // Details and D03's identity details, opened for the step shown: closed again by any new step.
  const [detailsOf, setDetailsOf] = useState<PairingStep | null>(null);
  const [identityOf, setIdentityOf] = useState<PairingStep | null>(null);
  // Asking before the relay: for the step shown when asked, only while it is still shown.
  const [relayOf, setRelayOf] = useState<PairingStep | null>(null);
  const detailsShown = detailsOf === step;
  const [, tick] = useState(0);

  // An invitation the App was opened with, read once; checked at once, as checking sends
  // nothing secret (a browser first chooses where it will keep the access).
  const given = useMemo(() => {
    if (invitation === undefined) return null;
    try {
      return { read: parseInvitation(invitation), problem: null };
    } catch (error) {
      if (error instanceof InvitationError) return { read: null, problem: error.problem };
      throw error;
    }
  }, [invitation]);
  const { taken, onTaken } = props;
  useEffect(() => {
    // A browser asks where to keep it first (below): it is taken once that is chosen.
    if (invitation === undefined || given?.read == null || handled.current === invitation || client.sessionSecrets) return;
    handled.current = invitation;
    if (taken?.(invitation)) return;
    // Each new one goes to the pairing service, which begins it, or queues it while the pairing
    // under way is sending or waiting. Saved where a secret can be (the Keychain).
    onTaken?.(invitation);
    void actions.begin({ ...invitationTarget(given.read, deviceName), persistence: "remembered" });
  }, [actions, client.sessionSecrets, deviceName, given, invitation, onTaken, taken]);
  // A browser's link not taken yet here: where to keep it is asked before it is begun (C21B).
  const [chosenFor, setChosenFor] = useState<string | null>(null);
  const link = client.sessionSecrets && invitation !== undefined && given?.read != null && chosenFor !== invitation && !(taken?.(invitation) ?? false) ? { invitation, read: given.read } : null;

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

  const banner = queued ? <Notice>{x.queued}</Notice> : undefined;
  const begin = (target: Omit<PairingTarget, "persistence">, persistence: "session" | "remembered") => {
    try {
      return actions.begin({ ...target, persistence });
    } catch (error) {
      if (error instanceof HostAddressError) setProblem("address");
      else throw error;
    }
  };

  const pending: Choosing | null = choosing ?? (link === null ? null : { target: invitationTarget(link.read, deviceName), link: link.invitation });
  if (pending !== null) {
    return (
      <SaveChoice
        failed={pending.failed}
        banner={banner}
        onClose={props.onClose}
        onContinue={(persistence) => {
          setChoosing(null);
          if (pending.link !== undefined) {
            setChosenFor(pending.link);
            onTaken?.(pending.link);
          }
          begin(pending.target, persistence);
        }}
      />
    );
  }

  if (step.step === "idle") {
    const start = (target: Omit<PairingTarget, "persistence" | "deviceName" | "kind">, name: string) => {
      const entered = { ...target, kind: "invitation" as const, deviceName: name };
      // A browser chooses where to keep it first (C21B); elsewhere it is saved (the Keychain).
      if (client.sessionSecrets) setChoosing({ target: entered });
      else begin(entered, "remembered");
    };
    return (
      <PairingEntry
        key={problem ?? given?.problem ?? "entry"}
        deviceName={deviceName}
        start={start}
        problem={problem ?? given?.problem ?? null}
        mode={mode}
        onMode={setMode}
        address={props.manual?.address}
        found={
          props.manual?.nearby === true && props.onNearby !== undefined && props.onScan !== undefined
            ? { scans: props.scans === true, onScan: props.onScan, onNearby: props.onNearby, savedName: props.manual.saved ? (props.hostName?.(props.manual.saved) ?? null) : null }
            : undefined
        }
        onClose={props.onClose}
        onAddHost={props.onAddHost}
        banner={banner}
      />
    );
  }

  const hostName = (entryId: string) => props.hostName?.(entryId) ?? x.theHost;
  const page = pageOf(step, {
    x,
    actions,
    client,
    settings,
    now: now(),
    deviceName,
    connection: props.connection,
    stageOf: props.stageOf,
    requestOf: props.requestOf,
    hostName,
    entry: (next) => {
      setProblem(null);
      setMode(next);
      setAsked(null);
      actions.cancel();
    },
    addHost: () => {
      actions.cancel();
      props.onAddHost();
    },
    scan:
      props.onScan === undefined
        ? null
        : () => {
            actions.cancel();
            props.onScan!();
          },
    askWithdraw: (entryId) => {
      const target = withdrawable(step, props.requestOf);
      if (target !== null && target.entryId === entryId) setAsked(target);
    },
    showIdentity: () => setIdentityOf(step),
    askRelay: () => setRelayOf(step),
    chooseSaveMode: (target) => {
      const { persistence, ...rest } = target;
      setChoosing({ target: rest, failed: persistence });
    },
    close: props.onClose,
    onOpenHost: props.onOpenHost,
    onSaveMode: props.onSaveMode,
    onDone: props.onDone,
    changeSaveMode: text.connection.changeSaveMode,
    pairingPaused: text.connection.pairingPaused,
    connectionCaption: text.host.pages.connection,
    facts: text.host.facts,
  });
  const notes = page.notes ?? [];
  const facts = [...(page.facts ?? []), ...(detailsShown ? (page.details ?? []) : [])];
  const details: ButtonProps[] = page.details !== undefined ? [{ label: detailsShown ? x.hideDetails : x.details, onPress: () => setDetailsOf(detailsShown ? null : step) }] : [];
  // The page's own actions in its order; showing details after its main action (the task this
  // step is for), before the others.
  const own = page.actions ?? [];
  const lead = own.length > 0 && own[0]!.primary === true ? 1 : 0;
  const target = withdrawable(step, props.requestOf);
  const withdrawing = same(asked, target);
  if (asked !== null && !withdrawing) setAsked(null); // Its request ended, or another is shown
  const local = step.step === "waiting" && step.request.kind === "local";
  const confirmWithdraw = () => {
    // Checked again as confirmed: the request asked about, still the one shown.
    const confirmed = same(asked, withdrawable(step, props.requestOf)) ? asked : null;
    setAsked(null);
    if (confirmed !== null) return actions.withdraw(confirmed.entryId, confirmed.requestId);
  };
  const rowOf = (row: NonNullable<Page["rows"]>["items"][number]) => <SettingRow key={row.label} icon={row.icon} label={row.label} detail={row.detail} onPress={row.onPress} />;
  // The design's Rows / Information card: each fact a row (its name, what it says, its evidence),
  // and the page's rows without a heading of their own in the same card (KV's Identity details).
  const joined = page.rows !== undefined && page.rows.title === undefined ? page.rows.items : [];

  // KI (Figma 5948:25140, 5948:25200): the Host's identity, a page of its own over KV; Back to
  // review (or the path's Review) returns to KV, nothing sent. Every fact KV checked is kept.
  if (page.identity !== undefined && identityOf === step) {
    const back = () => setIdentityOf(null);
    return (
      <AddHostShell step={page.stage} title={x.confirm.identityTitle} up={{ label: x.confirm.crumb, onPress: back }} onClose={props.onClose} footer={{ actions: [{ label: x.confirm.back, onPress: back }] }}>
        <PageHeading title={x.confirm.identityTitle} lead={x.confirm.identityLead} />
        <RowGroup>
          {page.identity.map((fact) => (
            <InfoRow key={fact.caption} label={fact.caption} value={fact.title} code={fact.code} lines={fact.lines} technical />
          ))}
        </RowGroup>
      </AddHostShell>
    );
  }
  // KX (Figma 5948:25143, 5948:25203; O25), or this computer's O38: withdrawing asked first, a page
  // of its own over the page it was asked from (KW waiting, KQ paused). Cancel, or the path back
  // to that page, withdraws nothing; closing, going back or pausing never withdraws.
  if (withdrawing) {
    const keep = () => setAsked(null);
    const up = { label: page.title, onPress: keep };
    if (local) {
      return (
        <AddHostShell step={page.stage} title={x.cancelAsk.title} up={up} onClose={props.onClose} footer={{ actions: [{ label: x.cancelAsk.keep, onPress: keep }, { label: x.cancelAsk.confirm, onPress: confirmWithdraw, danger: "confirm" }] }}>
          <PageHeading title={x.cancelAsk.title} lead={x.cancelAsk.lead} />
          <RowGroup>
            <InfoRow label={x.information} value={x.cancelAsk.ifTitle} lines={[x.cancelAsk.if]} />
            <InfoRow label={x.cancelAsk.closingCaption} value={x.cancelAsk.closingTitle} lines={[x.cancelAsk.closing]} />
          </RowGroup>
        </AddHostShell>
      );
    }
    const title = x.withdrawAsk.title;
    return (
      <AddHostShell step={page.stage} title={title} up={up} onClose={props.onClose} footer={{ actions: [{ label: x.withdrawAsk.cancel, onPress: keep }, { label: x.withdraw, onPress: confirmWithdraw, danger: "confirm" }] }}>
        <PageHeading title={title} lead={x.withdrawAsk.lead(asked === null ? x.theHost : hostName(asked.entryId))} />
      </AddHostShell>
    );
  }
  return (
    <AddHostShell step={page.stage} title={page.title} onClose={props.onClose} banner={banner} footer={{ status: page.status, actions: [...own.slice(0, lead), ...details, ...own.slice(lead)] }}>
      <PageHeading eyebrow={page.eyebrow} title={page.title} lead={page.lead} activity={activityOf(step)} />
      {page.comparison !== undefined ? <Comparison {...page.comparison} pending={x.waiting.pending} /> : null}
      {facts.length + joined.length > 0 ? (
        <View style={styles.facts}>
          <RowGroup>
            {facts.map((fact, index) => (
              <InfoRow key={`${index}:${fact.caption}`} label={fact.caption} value={fact.title} code={fact.code} lines={fact.lines} />
            ))}
            {joined.map(rowOf)}
          </RowGroup>
        </View>
      ) : null}
      {notes.length > 0 ? <Panel side={notes.map((note) => <Note key={note.title} title={note.title}>{note.text}</Note>)} /> : null}
      {page.note !== undefined ? <Text style={styles.note}>{page.note}</Text> : null}
      {page.rows?.title !== undefined ? (
        <View style={styles.rows}>
          <SettingsGroup title={page.rows.title}>
            <RowGroup>{page.rows.items.map(rowOf)}</RowGroup>
          </SettingsGroup>
        </View>
      ) : null}
      {page.progress !== undefined ? (
        <View style={styles.rows}>
          <ButtonColumn>
            <Button label={page.progress} busy={page.progress} onPress={() => undefined} />
          </ButtonColumn>
        </View>
      ) : null}
      <Dialog
        visible={relayOf === step && step.step === "unreachable" && step.relay === "offered"}
        title={x.relay.ask.title}
        lead={x.relay.ask.lead(step.step === "unreachable" ? hostOf(step.target.address) : x.theHost)}
        onCancel={{ label: x.relay.ask.keep, onPress: () => setRelayOf(null) }}
        actions={[
          {
            label: x.relay.ask.confirm,
            primary: true,
            onPress: () => {
              setRelayOf(null);
              return actions.connectThroughRelay();
            },
          },
        ]}
      >
        <FactCard fact={{ caption: x.relay.ask.seesCaption, title: x.relay.ask.seesTitle, lines: [x.relay.ask.seesLine] }} />
      </Dialog>
    </AddHostShell>
  );
}

const styles = StyleSheet.create({
  comparisonBlock: { gap: space.xs, marginBottom: space.md },
  line: { ...type.body, color: colors.textSecondary },
  note: { ...type.body, color: colors.textSecondary, marginVertical: space.md },
  facts: { marginBottom: space.md },
  rows: { marginTop: space.md },
  // Figma's grouped rows: one surface, the rows joined by their hairlines.
});
