/**
 * The ways in as cards (KD-63, logs §116–§117; pending the new design's review): from outside the
 * Host's network, devices on it, the encrypted relay, each the Host's own word with the action
 * that switches it. Shared by a remote Host's Remote access page and this computer's Host in its
 * application's own window.
 *
 * A card says whether its word is current, as last read, or not known (K10): read now, the Host's
 * own time for it (its clock) and when this device had it; read before and not since, said so
 * with when, never as running now; never read, not known. Being announced, linked or publishing
 * a route is never a connection a device made.
 */
import type { FactModel } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import type { Messages } from "../../../../../../i18n";
import type { RemoteSettingView, RemoteStatus } from "../../../../../../protocol";
import type { AccessPart } from "../../../../../../services/access/held-changes";
import type { Observed } from "../../../../../../services/connection/connection-view";

type Text = Messages["remote"];

/** A dialog asked before a part is switched. */
export type PartDialog = `${AccessPart}${"On" | "Off"}`;

/** A way in, as a card and the action that switches it. */
export interface PartModel {
  readonly key: AccessPart;
  readonly fact: FactModel;
  readonly action?: ButtonProps;
}

export interface PartsInput {
  readonly r: Text;
  readonly host: string;
  readonly setting: Observed<RemoteSettingView>;
  readonly status: Observed<RemoteStatus>;
  /** Whether this side may change it, and may now (the setting current, no change under way). */
  readonly may: boolean;
  readonly free: boolean;
  /** A time, as the page says it. */
  readonly when: (at: number) => string;
  readonly ask: (dialog: PartDialog) => void;
}

/** A time the Host gave (its own clock), or none. */
function hostTime(at: string | null): number | null {
  if (at === null) return null;
  const time = Date.parse(at);
  return Number.isNaN(time) ? null : time;
}

/** What a part that is on says, by how current the Host's word is: `title` and `good` as the
 * Host says it now, `at` its own time for it. */
function worded(input: PartsInput, title: string, good: boolean, at: string | null): Pick<FactModel, "title" | "tone"> & { readonly lines: string[] } {
  const { r, host, status, when } = input;
  const p = r.parts;
  if (status.freshness === "unknown") return { title: p.notKnown, tone: "waiting", lines: [p.notRead(host)] };

  const since = hostTime(at);
  const hostLine = since === null ? [] : [p.since(when(since))];
  if (status.freshness === "last_seen") return { title: p.lastRead(title), tone: "inactive", lines: [r.hostNetwork.received(host, when(status.at)), ...hostLine] };
  return { title, tone: good ? "running" : "waiting", lines: [...hostLine, p.readNow(when(status.at))] };
}

function outsidePart(input: PartsInput): Omit<PartModel, "action"> {
  const { r, setting, status } = input;
  const p = r.parts;
  const on = setting.freshness !== "unknown" && setting.value.outside;
  if (!on) return { key: "outside", fact: { caption: p.outside.label, title: p.off, tone: "inactive", lines: [p.outside.note], testID: "remote-part-outside" } };

  const value = status.freshness === "unknown" ? null : status.value;
  const reason = value?.reason ?? null;
  const routes = value === null ? [] : value.routes.map((route) => p.outside.route(route));
  const said = worded(input, value === null ? p.on : r.hostNetwork.states[value.state], value?.state === "candidate", value?.checked_at ?? null);
  const lines = [...(reason === null ? [] : [r.hostNetwork.reasons[reason]]), ...routes, ...said.lines, p.outside.note];
  return { key: "outside", fact: { caption: p.outside.label, title: said.title, tone: said.tone, lines, testID: "remote-part-outside" } };
}

function nearbyPart(input: PartsInput): Omit<PartModel, "action"> {
  const { r, setting, status } = input;
  const p = r.parts;
  const on = setting.freshness !== "unknown" && setting.value.nearby;
  if (!on) return { key: "nearby", fact: { caption: p.nearby.label, title: p.off, tone: "inactive", lines: [p.nearby.note], testID: "remote-part-nearby" } };

  const nearby = status.freshness === "unknown" ? null : status.value.nearby;
  const title =
    nearby === null ? p.on : nearby.state === "announced" && nearby.name !== null ? p.nearby.announced(nearby.name) : nearby.state === "unavailable" ? p.nearby.unavailable : p.nearby.unannounced;
  const said = worded(input, title, nearby?.state === "announced", nearby?.at ?? null);
  const reason = nearby?.reason ?? null;
  const lines = [...(reason === null ? [] : [p.nearby.reasons[reason]]), ...said.lines, p.nearby.note];
  return { key: "nearby", fact: { caption: p.nearby.label, title: said.title, tone: said.tone, lines, testID: "remote-part-nearby" } };
}

function relayPart(input: PartsInput): Omit<PartModel, "action"> {
  const { r, setting, status, when } = input;
  const p = r.parts;
  const on = setting.freshness !== "unknown" && setting.value.relay;
  if (!on) return { key: "relay", fact: { caption: p.relay.label, title: p.off, tone: "inactive", lines: [p.relay.note], testID: "remote-part-relay" } };

  const relay = status.freshness === "unknown" ? null : status.value.relay;
  const said = worded(input, relay === null ? p.on : p.relay.states[relay.state], relay?.state === "linked", relay?.at ?? null);
  // Its signed document with the relay, while linked: what lets a device find new routes there.
  const published = hostTime(relay?.published_at ?? null);
  const document =
    relay?.state !== "linked" ? [] : relay.publish_problem !== null ? [p.relay.publishProblem(relay.publish_problem)] : published !== null ? [p.relay.published(when(published))] : [p.relay.publishing];
  const lines = [
    ...(relay?.service ? [p.relay.service(relay.service)] : []),
    ...(relay?.problem ? [p.relay.problem(relay.problem)] : []),
    ...document,
    ...said.lines,
    p.relay.note,
    ...(relay?.state === "unconfigured" ? [p.relay.setup] : []),
  ];
  return { key: "relay", fact: { caption: p.relay.label, title: said.title, tone: said.tone, lines, testID: "remote-part-relay" } };
}

/** The cards of `which`, each with the action that switches it for a side that may change it
 * (asked first; disabled while the setting is not current or a change is under way). None while
 * the setting was never read. */
export function partModels(input: PartsInput, which: readonly AccessPart[]): PartModel[] {
  if (input.setting.freshness === "unknown") return [];
  const { r, setting, may, free, ask } = input;
  const p = r.parts;
  const made = { outside: outsidePart, nearby: nearbyPart, relay: relayPart };
  return which.map((key) => {
    const on = setting.value[key];
    const action: ButtonProps | undefined = may ? { label: on ? p.turnOff : p.turnOn, onPress: () => ask(`${key}${on ? "Off" : "On"}`), danger: on ? "quiet" : undefined, disabled: !free } : undefined;
    return { ...made[key](input), action };
  });
}
