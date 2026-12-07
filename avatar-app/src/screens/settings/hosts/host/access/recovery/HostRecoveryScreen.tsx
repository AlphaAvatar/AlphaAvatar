/**
 * Devices & access in the Host application (Figma Host Access O60–O68, O72, O73): verify the person at
 * this computer, then allow one browser request here. Inviting a phone and reviewing lost
 * devices come with stage 2: no button for them until they work.
 */
import { useEffect, useState } from "react";

import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { Shell } from "../../../../../../components/shell/shell";
import type { PairingRequest } from "../../../../../../protocol";
import type { RecoveryStep } from "../../../../../../services/pairing/host-recovery";

export interface HostRecoveryActions {
  verify(): Promise<void>;
  cancelVerification(): void;
  allowBrowser(): Promise<void>;
  closeWindow(): Promise<void>;
  check(): Promise<void>;
  back(): void;
}

interface Page {
  readonly title: string;
  readonly lead: string;
  readonly facts?: readonly FactModel[];
  readonly note?: string;
  readonly notice?: string;
  readonly status?: string;
  readonly actions?: readonly ButtonProps[];
}

function remaining(expiresAt: string | null, now: number): string {
  if (expiresAt === null) return "One request";
  const seconds = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000));
  return `One request · ${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")} remaining`;
}

function pageOf(step: Exclude<RecoveryStep, { step: "unavailable" }>, actions: HostRecoveryActions, host: string, now: number, onReview: () => void, onHome: () => void): Page {
  const verify: ButtonProps = { label: "Verify it's you", onPress: () => void actions.verify(), primary: true };
  switch (step.step) {
    case "entry":
      return {
        title: "Recover access for other devices",
        lead: "Use this computer if you lost access on your other devices. Your desktop App is already connected.",
        facts: [{ caption: "Owner recovery", title: "Local owner connection", lines: ["Connected now"] }],
        note: "Verify for protected recovery only. Your desktop App needs no pairing or routine verification to connect.",
        actions: [{ label: "Back", onPress: onHome }, verify],
      };
    case "verifying":
      return {
        title: "Verify it's you",
        lead: "Complete the secure system prompt on this computer.",
        facts: [{ caption: "Waiting for system verification", title: `Verify the person using ${host}`, tone: "waiting", lines: ["AlphaAvatar never receives your system password"] }],
        note: "System verification does not grant another device access. You still choose what to allow.",
        status: "Waiting for system authentication…",
        actions: [{ label: "Cancel authentication", onPress: actions.cancelVerification }],
      };
    case "canceled":
      return {
        title: "Verification canceled",
        lead: "You canceled the system prompt.",
        facts: [{ caption: "Verification canceled", title: "Device management is still locked", lines: ["Existing devices keep their access"] }],
        note: "Your local App connection is unchanged. Return and verify when you're ready.",
        actions: [{ label: "Back to devices", onPress: () => actions.back(), primary: true }],
      };
    case "not_verified":
      return {
        title: "Could not verify it's you",
        lead: "We couldn't verify you. Devices & access is still locked.",
        facts: [{ caption: "Verification failed", title: "Device management is locked", tone: "failed", lines: ["Your local App connection is unchanged"] }],
        note: "Follow the message on your computer or return to Devices & access.",
        actions: [{ label: "Back to devices", onPress: () => actions.back() }, { label: "Try again", onPress: () => void actions.verify(), primary: true }],
      };
    case "verified":
      return {
        title: "Access recovery",
        lead: "Restore access on another device or review devices that may be lost.",
        facts: [{ caption: "You're verified", title: "Verified for access recovery", tone: "healthy", lines: ["Verified on this computer"] }],
        note: "Adding a new device does not remove a lost device's access. Lost devices keep their access until you remove them.",
        actions: [{ label: "Done", onPress: onHome }, { label: "Browser access (advanced)", onPress: () => void actions.allowBrowser(), primary: true }],
      };
    case "opening":
      return {
        title: "Opening browser access",
        lead: `${host} is allowing one browser on this computer to request access for a short time.`,
        facts: [{ caption: "Checking the result", title: `Waiting for ${host}`, tone: "waiting", lines: ["You don't need to start again"] }],
        note: "Opening the waiting window does not approve a browser. You will review its request separately.",
        status: "Opening…",
      };
    case "open":
      return {
        title: step.waiting === null ? "Ready for a browser request" : "A request arrived",
        lead: step.waiting === null ? "In AlphaAvatar Web on this computer, choose Request access." : `“${step.waiting.device_name}” on this computer asks for access.`,
        facts: [{ caption: "Browser request window is open", title: remaining(step.window.expires_at, now), tone: "running", lines: ["Closes when time runs out or one request arrives"] }],
        note: "When a request arrives, compare the code in both windows and review permissions. Your desktop App does not use this step.",
        actions:
          step.waiting === null
            ? [{ label: "Close request window", onPress: () => void actions.closeWindow() }, { label: "Check for a request", onPress: () => void actions.check(), primary: true }]
            : [{ label: "Review request", onPress: onReview, primary: true }],
      };
    case "closing":
      return { title: "Closing the browser request window", lead: `${host} is closing the window.`, status: "Closing…" };
    case "closed":
      return {
        title: "Browser request window closed",
        lead: `${host} confirmed that the waiting window is closed.`,
        facts: [{ caption: "Closed · Confirmed", title: "No new request can enter this window", lines: [`Window status confirmed by ${host}`] }],
        note: "A received request may be waiting or already decided. Closing this window does not cancel it or remove access.",
        actions: [{ label: "Back to devices", onPress: () => actions.back() }, step.waiting === null ? { label: "Check request result", onPress: () => void actions.check(), primary: true } : { label: "Review request", onPress: onReview, primary: true }],
      };
    case "expired":
      return {
        title: "The waiting time ended",
        lead: "The browser request window has expired. This only ends the wait for a new request.",
        facts: [{ caption: "Window expired", title: "No more requests can enter this window", lines: [`Window status confirmed by ${host}`] }],
        note: "An earlier request may already have been received or decided. Check its result before opening another window.",
        actions: [{ label: "Back to devices", onPress: () => actions.back() }, { label: "Check request result", onPress: () => void actions.check(), primary: true }],
      };
    case "unknown":
      return {
        title: "Still checking the result",
        lead: step.pending ? `${host} has your change and is still making it: keep checking.` : `We're still checking whether ${host} completed your change.`,
        notice: step.unread ? "The Host did not answer this check either: the result is still unknown." : undefined,
        facts: [{ caption: "Result unknown", title: "Waiting for confirmation", tone: "waiting", lines: ["Your saved progress is kept"] }],
        note: "A closed window does not tell us whether the change completed. Continue checking in AlphaAvatar.",
        actions: [{ label: "Continue checking", onPress: () => void actions.check(), primary: true }],
      };
    case "refused":
      return {
        title: "The Host did not make this change",
        lead: "Nothing was opened or closed.",
        actions: [{ label: "Back to devices", onPress: () => actions.back(), primary: true }],
      };
    case "decided":
      return decidedPage(step.request, host, actions);
    case "untold":
      return {
        title: "Earlier result unavailable",
        lead: `${host} restarted and could not provide the earlier decision record, or never received this change.`,
        facts: [{ caption: "Result unknown", title: "Earlier decision not confirmed", tone: "waiting", lines: ["Earlier history unavailable"] }],
        note: "A closed window does not mean access was denied or removed. Whether a client was approved meanwhile can't be told; existing devices keep their access.",
        actions: [{ label: "Review devices", onPress: () => actions.back() }, { label: "Verify again", onPress: () => void actions.verify(), primary: true }],
      };
  }
}

/** The window's one request, decided or ended, as the Host's record of it says. */
function decidedPage(request: PairingRequest, host: string, actions: HostRecoveryActions): Page {
  const back: ButtonProps = { label: "Back to devices", onPress: () => actions.back(), primary: true };
  if (request.state === "approved" || request.state === "completed") {
    return {
      title: "A request was approved",
      lead: `${host} approved “${request.device_name}” on this computer.`,
      facts: [{ caption: "Approved", title: `“${request.device_name}” has access`, tone: "healthy", lines: ["It finishes connecting and saves its access by itself."] }],
      note: "The window it was opened for is closed: it took this one request.",
      actions: [back],
    };
  }
  if (request.state === "rejected") {
    return {
      title: "The request was rejected",
      lead: `${host} recorded a rejection for “${request.device_name}”.`,
      facts: [{ caption: "Rejected", title: "No client was authorized by it", lines: ["The window took this one request."] }],
      actions: [back],
    };
  }
  return {
    title: "The request ended without approval",
    lead: `“${request.device_name}” is no longer waiting.`,
    facts: [{ caption: "Ended", title: "No client was authorized by it", lines: [request.state === "withdrawn" ? "The client withdrew it." : "Its time ran out, or the window ended."] }],
    actions: [back],
  };
}

export function HostRecoveryScreen({
  step,
  actions,
  host,
  onReview,
  onHome,
  onClose,
}: {
  readonly step: RecoveryStep;
  readonly actions: HostRecoveryActions;
  /** This computer's name, as its Host application says it. */
  readonly host: string;
  readonly onReview: () => void;
  readonly onHome: () => void;
  readonly onClose: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const open = step.step === "open" ? step : null;
  // The countdown, while a window is open; at its end the Host is asked what became of it.
  useEffect(() => {
    if (open === null || open.window.expires_at === null) return undefined;
    const ends = Date.parse(open.window.expires_at);
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= ends) void actions.check();
    }, 1000);
    return () => clearInterval(timer);
  }, [open, actions]);

  const location = { title: "AlphaAvatar Host / Devices & access", subtitle: `${host} · On this computer` };
  if (step.step === "unavailable") {
    return (
      <Shell section="host_window" location={location}>
        <PageHeading eyebrow="This computer" title="Open AlphaAvatar on this computer" lead="Devices & access works only in the AlphaAvatar desktop app, which has the operating system verify whoever uses this computer. Nothing can be opened here." />
      </Shell>
    );
  }
  const page = pageOf(step, actions, host, now, onReview, onHome);
  return (
    <Shell
      section="host_window"
      location={location}
      close={{ label: "Close", onPress: onClose }}
      banner={page.notice !== undefined ? <Notice>{page.notice}</Notice> : undefined}
      footer={{ status: page.status, actions: page.actions ?? [] }}
    >
      <PageHeading eyebrow="On this computer · AlphaAvatar Host" title={page.title} lead={page.lead} />
      {(page.facts ?? []).length > 0 || page.note !== undefined ? (
        <Panel side={page.note !== undefined ? <Note title="Good to know">{page.note}</Note> : undefined}>
          {(page.facts ?? []).map((fact, index) => (
            <FactCard key={`${fact.caption}-${index}`} fact={fact} />
          ))}
        </Panel>
      ) : null}
    </Shell>
  );
}
