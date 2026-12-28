/**
 * The Host application's own page (Figma D01, step 2: the Host app and its management service):
 * this computer's Host, whether its management service runs and who started it, and the ways
 * on: opening the App it serves, Access, a request waiting. The management service is not the
 * Avatar: starting it starts no Avatar, and this page never says one runs.
 */
import { FactCard, Note, Notice, PageHeading, Panel, type FactModel } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { Shell } from "../../../../../../../components/shell/shell";
import { useText, type Messages } from "../../../../../../../i18n";
import type { HostHomeStep, HostInfo, HostService } from "../../../../../../../services/hosts/host/access/window/home/host-home";

export interface HostHomeActions {
  load(): Promise<void>;
  service(action: "start" | "stop"): Promise<void>;
  openApp(): void;
}

type Text = Messages["hostWindow"]["home"];

function serviceFact(service: HostService, h: Text): FactModel {
  const lines =
    service.state === "running"
      ? [service.owned ? h.ownedLine : h.outsideLine]
      : service.state === "other_version"
        ? [h.otherVersionLine]
        : service.state === "failed"
          ? [service.problem ?? h.failedLine]
          : [h.stoppedLine];
  const tone = service.state === "running" ? "healthy" : service.state === "failed" || service.state === "other_version" ? "failed" : "waiting";
  return { caption: h.service, title: h.states[service.state], tone, lines };
}

function identityFact(host: HostInfo, h: Text): FactModel {
  return { caption: h.thisHost, title: host.name, code: host.fingerprint, lines: [host.hostId === null ? h.identityLater : h.identity(host.hostId.slice(0, 8))] };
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
  const w = useText().hostWindow;
  const h = w.home;
  const location = { title: w.hostApp, subtitle: h.subtitle };
  const close = { label: w.close, onPress: onClose };
  if (step.step === "unavailable") {
    return (
      <Shell section="host_window" location={location}>
        <PageHeading eyebrow={w.thisComputer} title={w.openHere} lead={h.unavailable} />
      </Shell>
    );
  }
  if (step.step !== "ready") {
    const unreadable = step.step === "unreadable";
    return (
      <Shell section="host_window" location={location} close={close} footer={unreadable ? { actions: [{ label: w.tryAgain, onPress: () => void actions.load(), primary: true }] } : { status: w.reading, actions: [] }}>
        <PageHeading eyebrow={w.eyebrow} title={unreadable ? w.unreadable : h.reading} />
      </Shell>
    );
  }

  const { host, waiting, busy } = step;
  const running = host.service.state === "running";
  const control: ButtonProps =
    running || host.service.state === "other_version"
      ? { label: h.stop, onPress: () => void actions.service("stop"), disabled: busy, busy: busy ? h.stopping : null }
      : { label: h.start, onPress: () => void actions.service("start"), primary: true, disabled: busy || (host.service.state !== "stopped" && host.service.state !== "failed"), busy: busy ? h.starting : null };
  // The main task first: starting the Host while it is stopped, then a request waiting, else
  // opening the App while it runs; then the others in their order.
  const openApp: ButtonProps = { label: h.openApp, onPress: actions.openApp, primary: running && waiting === null };
  const access: ButtonProps = { label: h.access, onPress: onRecovery, disabled: !running };
  const review: readonly ButtonProps[] = waiting === null ? [] : [{ label: h.review, onPress: onReview, primary: true }];
  const actionList: ButtonProps[] = running ? (waiting === null ? [openApp, control, access] : [...review, control, access, openApp]) : [control, ...review, access, openApp];
  return (
    <Shell
      section="host_window"
      location={location}
      close={close}
      banner={waiting !== null ? <Notice>{h.waiting(waiting.device_name)}</Notice> : undefined}
      footer={{ actions: actionList }}
    >
      <PageHeading eyebrow={w.eyebrow} title={host.name} lead={h.lead} />
      <Panel side={<Note title={h.notAvatar}>{h.notAvatarLine}</Note>}>
        <FactCard fact={serviceFact(host.service, h)} />
        <FactCard fact={identityFact(host, h)} />
      </Panel>
    </Shell>
  );
}
