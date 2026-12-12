/**
 * The Host application's own page (Figma D01, step 2: the Host app and its management service):
 * this computer's Host, whether its management service runs and who started it, and the ways
 * on: opening the App it serves, Devices & access, a request waiting. The management service is
 * not the Avatar: starting it starts no Avatar, and this page never says one runs.
 */
import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { Shell } from "../../../../../../../components/shell/shell";
import type { HostHomeStep, HostInfo, HostService } from "../../../../../../../services/pairing/host-home";

export interface HostHomeActions {
  load(): Promise<void>;
  service(action: "start" | "stop"): Promise<void>;
  openApp(): void;
}

const SERVICE: Readonly<Record<HostService["state"], string>> = {
  running: "Running",
  starting: "Starting",
  stopping: "Stopping",
  stopped: "Stopped",
  failed: "Not running",
  other_version: "Another version runs",
};

function serviceFact(service: HostService): FactModel {
  const lines =
    service.state === "running"
      ? [service.owned ? "Started by this app: quitting it stops the service." : "Started outside this app (a terminal or a service): quitting this app leaves it running."]
      : service.state === "other_version"
        ? ["A Host of another release runs for this home. Stop it, then start this one."]
        : service.state === "failed"
          ? [service.problem ?? "It stopped, or could not start."]
          : ["Clients find and pair with this Host only while it runs."];
  const tone = service.state === "running" ? "healthy" : service.state === "failed" || service.state === "other_version" ? "failed" : "waiting";
  return { caption: "Management service", title: SERVICE[service.state], tone, lines };
}

function identityFact(host: HostInfo): FactModel {
  return {
    caption: "This Host",
    title: host.name,
    code: host.fingerprint,
    lines: [host.hostId === null ? "Its identity is read once the management service runs." : `Host ${host.hostId.slice(0, 8)} · identity fingerprint below`],
  };
}

export function HostHomeScreen({
  step,
  actions,
  onRecovery,
  onReview,
  onClose,
}: {
  readonly step: HostHomeStep;
  readonly actions: HostHomeActions;
  readonly onRecovery: () => void;
  readonly onReview: () => void;
  readonly onClose: () => void;
}) {
  const location = { title: "AlphaAvatar Host", subtitle: "This computer · Host app" };
  if (step.step === "unavailable") {
    return (
      <Shell section="host_window" location={location}>
        <PageHeading eyebrow="This computer" title="Open AlphaAvatar on this computer" lead="This page belongs to the AlphaAvatar desktop app. In a browser it controls nothing." />
      </Shell>
    );
  }
  if (step.step !== "ready") {
    const unreadable = step.step === "unreadable";
    return (
      <Shell section="host_window" location={location} close={{ label: "Close", onPress: onClose }} footer={unreadable ? { actions: [{ label: "Try again", onPress: () => void actions.load(), primary: true }] } : { status: "Reading…", actions: [] }}>
        <PageHeading eyebrow="On this computer · AlphaAvatar Host" title={unreadable ? "Couldn't read the Host" : "Reading the Host"} />
      </Shell>
    );
  }

  const { host, waiting, busy } = step;
  const running = host.service.state === "running";
  const control: ButtonProps =
    running || host.service.state === "other_version"
      ? { label: "Stop management service", onPress: () => void actions.service("stop"), disabled: busy }
      : { label: "Start management service", onPress: () => void actions.service("start"), primary: true, disabled: busy || host.service.state !== "stopped" && host.service.state !== "failed" };
  const actionList: ButtonProps[] = [
    control,
    { label: "Devices & access", onPress: onRecovery, disabled: !running },
    { label: "Open AlphaAvatar", onPress: actions.openApp, primary: running && waiting === null },
  ];
  if (waiting !== null) actionList.push({ label: "Review request", onPress: onReview, primary: true });
  return (
    <Shell
      section="host_window"
      location={location}
      close={{ label: "Close", onPress: onClose }}
      banner={waiting !== null ? <Notice>{`“${waiting.device_name}” on this computer asks for access: review it.`}</Notice> : undefined}
      footer={{ status: busy ? "Working…" : undefined, actions: actionList }}
    >
      <PageHeading eyebrow="On this computer · AlphaAvatar Host" title={host.name} lead="Clients on this computer and your devices connect to this Host while its management service runs." />
      <Panel side={<Note title="Not the Avatar">The management service lets AlphaAvatar find, pair with and manage this Host. It does not start the Avatar.</Note>}>
        <FactCard fact={serviceFact(host.service)} />
        <FactCard fact={identityFact(host)} />
      </Panel>
    </Shell>
  );
}
