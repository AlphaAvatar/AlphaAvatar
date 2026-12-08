/**
 * This computer's Host, in the desktop application: found and connected by the application
 * itself, with no address, code or approval. This page says how far that went and what the user
 * can do where it stopped (start the management service, use the Host running now); it needs no
 * Host saved to show a first connection that failed. "Other Hosts" opens the saved Hosts (Add Host
 * there pairs others); "Manage this Host" hands over to the Host saved.
 */
import { useState } from "react";

import { FactCard, Note, PageHeading, Panel, type FactModel } from "../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../components/controls/inputs";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
import type { LocalIdentity } from "../../../../../services/hosts/host-registry";
import type { LocalHostStep } from "../../../../../services/hosts/local-host";
import { AddHostShell } from "../AddHostShell";

/** This computer's Host, in the desktop application. `name`: its saved name ("this computer"
 * until it is saved); `entryId`: its saved record, once it is. */
export interface ThisComputer {
  readonly step: Exclude<LocalHostStep, { step: "unsupported" }>;
  readonly name: string;
  readonly entryId: string | null;
  readonly onStart: () => void;
  readonly onRetry: () => void;
  /** Use the Host reviewed: its identity, as the review showed it. */
  readonly onUseRunning: (reviewed: LocalIdentity) => void;
  /** After an update whose result is not known: read again which Host is saved. */
  readonly onCheckReplacement: () => void;
  readonly onContinue: () => void;
}

interface ComputerPage {
  readonly title: string;
  readonly lead: string;
  readonly fact: FactModel;
  readonly note: string;
  readonly status?: string;
  readonly actions: readonly ButtonProps[];
}

/** As the design has them (Figma O74–O81). `reviewing`: the identity of another Host found here,
 * under review (O81) before it is used: only the one the page shows now. */
function computerPage(
  { step, name, entryId, onStart, onRetry, onUseRunning, onCheckReplacement, onContinue }: ThisComputer,
  navigate: ReturnType<typeof useNavigate>,
  reviewing: LocalIdentity | null,
  review: (reviewing: LocalIdentity | null) => void,
): ComputerPage {
  // Settings opened over this page (closing it returns here); this Host, once saved, is where
  // getting started hands over (`finish`: closing it returns where getting started would).
  const others: ButtonProps = { label: "Other Hosts", onPress: () => navigate.go(paths.hosts) };
  switch (step.step) {
    case "finding":
      return {
        title: "Connecting to this computer",
        lead: "AlphaAvatar is finding your local Host and starting its management service if needed.",
        fact: { caption: "Connecting", title: "Local connection", tone: "waiting", lines: ["Checking now"] },
        note: "No pairing is needed. Starting the management service does not start Avatar.",
        status: "Connecting…",
        actions: [others],
      };
    case "saved":
      return {
        title: `Connected to ${name}`,
        lead: "Your local Host is ready to manage inside AlphaAvatar.",
        fact: { caption: "Connected", title: "Local owner access", tone: "healthy", lines: ["Local Host response"] },
        note: "Avatar has not been started by this connection. Your other connected Hosts remain available.",
        actions: [...(entryId === null ? [] : [{ label: "Manage this Host", onPress: () => navigate.finish("onboarding", paths.host(entryId)) }]), { label: "Done", onPress: onContinue, primary: true }],
      };
    case "changed":
      // O80, then O81: never used before the user reviews it and chooses to; what is used is the
      // identity reviewed, never one found since (shown for review in its place).
      return reviewing !== null
        ? {
            title: "Review this computer's Host",
            lead: "AlphaAvatar checked the identity of the current user's Host on this computer.",
            fact: { caption: "Current local Host", title: "Local owner access verified", code: reviewing.fingerprint || undefined, lines: [`Host ID ${reviewing.hostId}`, "Local owner channel · Not used until you choose it"] },
            note: "Use this Host to update the local record: the Host saved before for this computer is replaced in this app, and kept until then. Access paired over the network stays separate; it is not transferred. Nothing changes on either Host.",
            actions: [{ label: "Back", onPress: () => review(null) }, { label: "Use this Host", onPress: () => onUseRunning(reviewing), primary: true }],
          }
        : {
            title: "The local Host has changed",
            lead: "The Host found on this computer is different from the one saved in AlphaAvatar.",
            fact: { caption: "Local Host identity", title: "A different Host was found", tone: "failed", lines: ["Local identity check · Nothing was read from it"] },
            note: "Review the Host before updating this local record. Other saved Hosts and their access remain unchanged.",
            actions: [others, { label: "Review Host", onPress: () => review(step.candidate), primary: true }],
          };
    case "replacing":
      return {
        title: "Review this computer's Host",
        lead: "AlphaAvatar is updating the local record to this Host.",
        fact: { caption: "Current local Host", title: "Local owner access verified", code: step.candidate.fingerprint || undefined, lines: [`Host ID ${step.candidate.hostId}`] },
        note: "The Host saved before is kept until the update is written. Nothing changes on either Host.",
        status: "Updating…",
        actions: [],
      };
    case "replace_unknown":
      return {
        title: "Couldn't confirm the update",
        lead: "AlphaAvatar couldn't confirm whether this computer's record was updated.",
        fact: { caption: "Update result", title: "Not confirmed", tone: "waiting", lines: [`Host ID ${step.candidate.hostId}`] },
        note: "Nothing else was changed. Check again to see which Host is saved for this computer.",
        actions: [others, { label: "Check again", onPress: onCheckReplacement, primary: true }],
      };
    case "unreadable":
      return {
        title: "Couldn't read Host status",
        lead: `${name === "this computer" ? "This computer" : name}'s latest status could not be read.`,
        fact: { caption: "Connection and status", title: "Current status unknown", tone: "failed", lines: [step.problem] },
        note: "Avatar's last known status remains historical. A failed read does not mean it stopped.",
        actions: [others, { label: "Try reading again", onPress: onRetry, primary: true }],
      };
    case "service":
      switch (step.service.state) {
        case "stopped":
          return {
            title: "Management service is stopped",
            lead: `Start the management service to reconnect to ${name}.`,
            fact: { caption: "Service stopped", title: "Local service controller", tone: "inactive", lines: ["Confirmed just now"] },
            note: "Starting this service does not start Avatar. Other Hosts remain available.",
            actions: [others, { label: "Start management service", onPress: onStart, primary: true }],
          };
        case "failed":
          return {
            title: "Couldn't start the service",
            lead: `AlphaAvatar could not start ${name}'s management service.`,
            fact: { caption: "Startup result", title: "Failed · Service could not start", tone: "failed", lines: [step.service.problem ?? "It stopped, or could not start."] },
            note: "Check the startup details, then try again. This does not describe the state of Avatar or other Hosts.",
            actions: [others, { label: "Try again", onPress: onStart, primary: true }],
          };
        case "other_version":
          return {
            title: "An update is needed",
            lead: `This App and ${name}'s management service can't work together yet.`,
            fact: { caption: "Compatibility", title: "Not compatible", tone: "failed", lines: ["Local Host version check"] },
            note: "Another release of the Host runs for this computer's user. Other compatible Hosts can stay connected.",
            actions: [others, { label: "Try again", onPress: onRetry, primary: true }],
          };
        case "starting":
        case "stopping":
          return {
            title: step.service.state === "starting" ? "Starting the management service" : "The management service is stopping",
            lead: "This takes a moment.",
            fact: { caption: step.service.state === "starting" ? "Starting" : "Stopping", title: "Local service controller", tone: "waiting" },
            note: "Starting the management service does not start Avatar.",
            status: "Working…",
            actions: [others],
          };
        case "running":
          return { title: "Connecting to this computer", lead: "", fact: { caption: "Connecting", title: "Local connection", tone: "waiting" }, note: "No pairing is needed.", actions: [others] };
      }
  }
}

export function ThisComputerScreen(thisComputer: ThisComputer) {
  const navigate = useNavigate();
  const close = () => navigate.close("onboarding", paths.interaction);
  const [reviewing, review] = useState<LocalIdentity | null>(null);
  // A review holds only while the Host the page shows is the one reviewed.
  const { step } = thisComputer;
  const shown = reviewing !== null && step.step === "changed" && step.candidate.identityKey === reviewing.identityKey ? reviewing : null;
  const page = computerPage(thisComputer, navigate, shown, review);
  return (
    <AddHostShell step={0} onClose={close} footer={{ status: page.status, actions: page.actions }}>
      <PageHeading eyebrow="This computer" title={page.title} lead={page.lead} />
      <Panel side={<Note title="Good to know">{page.note}</Note>}>
        <FactCard fact={page.fact} />
      </Panel>
    </AddHostShell>
  );
}
