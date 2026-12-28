/**
 * Where this browser keeps the Host's credential, and moving it to the other save mode (Figma
 * O42–O47), a page of the Host's Connection: asked first (O42); the new copy written and read
 * back while the current one stays in use (O43); not moved, the current mode kept (O44); not
 * known, both copies kept until the saved record is read (O45); moved (O46), its earlier copy
 * perhaps left (O47). The move is the service's: leaving the page leaves it as it stands, and
 * coming back shows it. Nothing here is sent to the Host or asks it for anything. Figma places
 * these steps in Add Host; they stay a page of the Connection details, where the save mode is
 * shown. The actions follow the content (the shell's), the note is plain text.
 */
import { Body, FactCard, PageHeading, Panel } from "../../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../../components/controls/inputs";
import { useText } from "../../../../../../../i18n";
import type { HostEntry } from "../../../../../../../services/hosts/host-registry";
import type { SaveModeStep, SecretPersistence } from "../../../../../../../services/hosts/host/connection/save-mode/save-mode";
import { HostShell } from "../../../../../shells";

export interface SaveModeActions {
  readonly move: (to: SecretPersistence) => void;
  readonly check: () => void;
  readonly dismiss: () => void;
}

const OTHER: Readonly<Record<SecretPersistence, SecretPersistence>> = { session: "remembered", remembered: "session" };

export function SaveModeScreen({
  entry,
  step,
  twoWays,
  actions,
  problem,
  onRetry,
  onDone,
}: {
  readonly entry: HostEntry;
  readonly step: SaveModeStep;
  /** Whether this platform keeps secrets two ways (the Web): else there is nothing to change. */
  readonly twoWays: boolean;
  readonly actions: SaveModeActions;
  readonly problem: string | null;
  readonly onRetry: () => void;
  /** Back to the Connection (the page above), the move left as it stands. */
  readonly onDone: () => void;
}) {
  const t = useText().saveMode;
  const mode = (persistence: SecretPersistence) => t.modes[persistence];
  const current = entry.credential.persistence;
  const done = (): void => {
    actions.dismiss();
    onDone();
  };

  let shown: { title: string; lead: string; facts: { caption: string; title: string; lines?: string[]; tone?: "failed" | "waiting" | "healthy" }[]; actions: ButtonProps[]; status?: string };
  switch (step.step) {
    case "moving":
      shown = {
        title: t.moving.title,
        lead: t.moving.lead,
        facts: [
          { caption: t.moving.kept, title: current === null ? "" : mode(current), lines: [t.moving.keptLine], tone: "waiting" },
          { caption: t.moving.move, title: t.moving.moveLine(step.move, mode(OTHER[step.to]), mode(step.to)) },
        ],
        actions: [],
        status: t.moving.status,
      };
      break;
    case "failed":
      shown = {
        title: t.failed.title,
        lead: t.failed.lead,
        facts: [{ caption: t.failed.kept, title: current === null ? "" : mode(current), lines: [t.failed.reasons[step.reason], t.failed.keptLine], tone: "failed" }],
        actions: [
          { label: t.failed.retry, onPress: () => actions.move(step.to), primary: true },
          { label: t.failed.keep, onPress: done },
        ],
      };
      break;
    case "unknown":
    case "checking":
      shown = {
        title: t.unknown.title,
        lead: t.unknown.lead(step.move),
        facts: [{ caption: t.unknown.both, title: `${mode(OTHER[step.to])} → ${mode(step.to)}`, lines: [t.unknown.bothLine], tone: "waiting" }],
        actions: [{ label: t.unknown.check, onPress: actions.check, primary: true, busy: step.step === "checking" ? t.unknown.checking : null }],
      };
      break;
    case "missing":
      shown = {
        title: t.missing.title,
        lead: t.missing.lead,
        facts: [{ caption: t.missing.caption, title: t.missing.title, lines: [t.missing.line], tone: "failed" }],
        actions: [{ label: t.missing.done, onPress: done, primary: true }],
      };
      break;
    case "moved":
      shown =
        step.cleanup === "done"
          ? {
              title: t.moved.title(t.short[step.to]),
              lead: t.moved.lead,
              facts: [
                { caption: t.moved.active, title: mode(step.to), tone: "healthy" },
                { caption: t.moved.previous, title: t.moved.removed, lines: [t.moved.removedLine] },
              ],
              actions: [{ label: t.moved.done, onPress: done, primary: true }],
            }
          : {
              title: t.incomplete.title,
              lead: t.incomplete.lead(t.short[step.to]),
              facts: [{ caption: t.incomplete.kept, title: mode(step.to), lines: [t.incomplete.keptLine], tone: "healthy" }],
              actions: [
                { label: t.incomplete.done, onPress: done, primary: true },
                { label: t.incomplete.retry, onPress: actions.check },
              ],
            };
      break;
    case "idle": {
      const held = !entry.local && current !== null && (entry.credential.state === "held" || entry.credential.state === "pairing");
      shown =
        !twoWays || !held
          ? { title: t.title, lead: twoWays ? t.none : t.oneWay, facts: [], actions: [] }
          : {
              title: t.ask.title,
              lead: t.ask.lead,
              facts: [
                { caption: t.ask.from, title: mode(current), lines: [t.ask.fromLine] },
                { caption: t.ask.to, title: mode(OTHER[current]), lines: [t.ask.toLine] },
              ],
              actions: [
                { label: t.ask.move, onPress: () => actions.move(OTHER[current]), primary: true },
                { label: t.ask.keep, onPress: onDone },
              ],
            };
    }
  }

  return (
    <HostShell entry={entry} page="connection" inner={t.title} problem={problem} onRetry={onRetry} footer={{ status: shown.status, actions: shown.actions }}>
      <PageHeading title={shown.title} lead={shown.lead} />
      {shown.facts.length > 0 ? (
        <Panel>
          {shown.facts.map((fact) => (
            <FactCard key={fact.caption} fact={fact} />
          ))}
        </Panel>
      ) : null}
      {step.step !== "idle" ? <Body>{t.effects}</Body> : shown.facts.length > 0 ? <Body>{t.ask.note}</Body> : null}
    </HostShell>
  );
}
