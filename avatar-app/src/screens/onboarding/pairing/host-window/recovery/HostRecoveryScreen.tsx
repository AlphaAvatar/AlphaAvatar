/**
 * Devices & access in the Host application (Figma Onboarding O60–O68, O72): verify the person at
 * this computer, then allow one browser request here. Inviting a phone and reviewing lost
 * devices come with stage 2: no button for them until they work.
 */
import { useEffect, useState } from "react";

import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../components/controls/inputs";
import { Shell } from "../../../../../components/shell/shell";
import type { RecoveryStep } from "../../../../../services/pairing/host-recovery";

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
        title: `Recover access on ${host}`,
        lead: "You can recover access on this computer even if every paired device is lost.",
        facts: [{ caption: "Owner verification required", title: host, lines: ["Confirm this is your Host before continuing."] }],
        note: "Your Host and its data stay the same. Lost devices keep access until you remove them.",
        actions: [{ label: "Back", onPress: onHome }, verify],
      };
    case "verifying":
      return {
        title: "Verify it's you",
        lead: "Complete the secure system prompt on this computer.",
        facts: [{ caption: "Waiting for system authentication", title: `The person operating ${host} is being verified`, tone: "waiting", lines: ["AlphaAvatar never receives the system password."] }],
        note: "After you verify, choose which device to allow. No new device has access yet.",
        status: "Waiting for system authentication…",
        actions: [{ label: "Cancel authentication", onPress: actions.cancelVerification }],
      };
    case "canceled":
      return {
        title: "Verification canceled",
        lead: "You canceled the system prompt.",
        facts: [{ caption: "Authentication canceled", title: "No recovery window was opened", lines: ["Existing devices keep their access."] }],
        note: "Devices & access is still locked. You can return and verify when you're ready.",
        actions: [{ label: "Back", onPress: () => actions.back() }, verify],
      };
    case "not_verified":
      return {
        title: "Could not verify it's you",
        lead: "We couldn't verify you. Devices & access is still locked.",
        facts: [{ caption: "Authentication failed", title: "Devices & access is locked", tone: "failed", lines: ["Verify again to continue."] }],
        note: "Follow the message on your computer, or return to Devices & access.",
        actions: [{ label: "Back", onPress: () => actions.back() }, { label: "Try authentication again", onPress: () => void actions.verify(), primary: true }],
      };
    case "verified":
      return {
        title: "Devices & access",
        lead: "Choose how to restore your access.",
        facts: [{ caption: "You're verified", title: `${host} · Access recovery`, tone: "healthy", lines: ["Verified on this computer"] }],
        note: "AlphaAvatar on this computer reaches this Host directly: it has no access to restore. Lost devices keep their access until you remove them.",
        actions: [{ label: "Done", onPress: onHome }, { label: "Allow a browser request", onPress: () => void actions.allowBrowser(), primary: true }],
      };
    case "opening":
      return {
        title: "Opening local approval",
        lead: `${host} is opening a short window for one client on this computer to ask for access.`,
        facts: [{ caption: "Checking the result", title: "Do not open another window yet", tone: "waiting", lines: [`We're waiting for ${host}. You don't need to start again.`] }],
        note: "A window is open only after the Host confirms it. No client is approved by this action.",
        status: "Opening…",
      };
    case "open":
      return {
        title: step.waiting === null ? "Ready for one request" : "A request arrived",
        lead: step.waiting === null ? "Open AlphaAvatar in a browser on this computer and choose Request access." : `“${step.waiting.device_name}” on this computer asks for access.`,
        facts: [{ caption: "Local approval is open", title: remaining(step.window.expires_at, now), tone: "running", lines: ["This closes when the time runs out or a request arrives."] }],
        note: "After a request arrives, compare its six-digit code in both windows, review permissions and decide. Closing this page does not close the window.",
        actions:
          step.waiting === null
            ? [{ label: "Close approval window", onPress: () => void actions.closeWindow() }, { label: "Check for a request", onPress: () => void actions.check(), primary: true }]
            : [{ label: "Review request", onPress: onReview, primary: true }],
      };
    case "closing":
      return { title: "Closing local approval", lead: `${host} is closing the window.`, status: "Closing…" };
    case "closed":
      return {
        title: "Local approval is closed",
        lead: `${host} confirmed that the waiting window is closed.`,
        facts: [{ caption: "Closed · Confirmed", title: "No new client request can enter this window", lines: [`Confirmed by ${host}`] }],
        note: "A request already received still needs your decision. Existing devices keep their access.",
        actions: step.waiting === null ? [{ label: "Back to devices", onPress: () => actions.back() }] : [{ label: "Back to devices", onPress: () => actions.back() }, { label: "Review request", onPress: onReview, primary: true }],
      };
    case "expired":
      return {
        title: "The waiting time ended",
        lead: "No request was accepted before the local window expired.",
        facts: [{ caption: "Window expired", title: "No client was authorized", lines: [`Confirmed by ${host}`] }],
        note: "Verify locally again to open a new window.",
        actions: [{ label: "Back to devices", onPress: () => actions.back() }, { label: "Verify again", onPress: () => void actions.verify(), primary: true }],
      };
    case "unknown":
      return {
        title: "Still checking the result",
        lead: `We're still checking whether ${host} accepted your change.`,
        notice: step.unread ? "The Host did not answer this check either: the result is still unknown." : undefined,
        facts: [{ caption: "Result unknown", title: "Your request is still being checked", tone: "waiting", lines: ["You don't need to start again. Keep checking for a reply."] }],
        note: "An interrupted connection is not a rejection.",
        actions: [{ label: "Continue checking", onPress: () => void actions.check(), primary: true }],
      };
    case "refused":
      return {
        title: "The Host did not make this change",
        lead: "Nothing was opened or closed.",
        actions: [{ label: "Back to devices", onPress: () => actions.back(), primary: true }],
      };
  }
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
