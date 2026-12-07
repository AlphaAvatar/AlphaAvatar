/**
 * This computer's Host, in the desktop application: found and connected by the application
 * itself, with no address, code or approval. This page says how far that went and what the user
 * can do where it stopped (start the management service, use the Host running now); it needs no
 * Host saved to show a first connection that failed. "Connect another Host" adds others.
 */
import { FactCard, Note, PageHeading, Panel, type FactModel } from "../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../components/controls/inputs";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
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
  readonly onUseRunning: () => void;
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

/** As the design has them (Figma O74–O79); another Host found here has no frame yet. */
function computerPage({ step, name, entryId, onStart, onRetry, onUseRunning, onContinue }: ThisComputer, navigate: ReturnType<typeof useNavigate>): ComputerPage {
  const others: ButtonProps = { label: "Other Hosts", onPress: () => navigate.replace(paths.hosts) };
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
        actions: [...(entryId === null ? [] : [{ label: "Manage this Host", onPress: () => navigate.replace(paths.host(entryId)) }]), { label: "Done", onPress: onContinue, primary: true }],
      };
    case "changed":
      return {
        title: "Another Host runs on this computer",
        lead: "It is not the Host AlphaAvatar saved for this computer, so nothing was read from it.",
        fact: { caption: "Not connected", title: "Another Host identity", tone: "failed", lines: ["Use it instead: the Host saved before is removed from this app. Nothing changes on either Host."] },
        note: "Your other connected Hosts remain available.",
        actions: [others, { label: "Use the Host running now", onPress: onUseRunning, primary: true }],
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
  const page = computerPage(thisComputer, navigate);
  return (
    <AddHostShell step={0} onClose={close} footer={{ status: page.status, actions: page.actions }}>
      <PageHeading eyebrow="This computer" title={page.title} lead={page.lead} />
      <Panel side={<Note title="Good to know">{page.note}</Note>}>
        <FactCard fact={page.fact} />
      </Panel>
    </AddHostShell>
  );
}
