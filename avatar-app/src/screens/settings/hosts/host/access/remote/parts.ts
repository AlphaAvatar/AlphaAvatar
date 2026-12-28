/**
 * The ways in as cards (KD-63, logs §116–§117; pending the new design's review): from outside the
 * Host's network, devices on it, the encrypted relay, each the Host's own word with the action
 * that switches it. Shared by a remote Host's Remote access page and this computer's Host in its
 * application's own window.
 *
 * A card says whether its word is current, as last read, or not known (K10, L4): read now, the
 * Host's own time for it (its clock) and when this device had it; read before and not since, said
 * so with when, never as running now; never read, not known. A part that is off says the same of
 * the setting it was read in, with that reading's time only: never another fact's. Being
 * announced, linked or publishing a route is never a connection a device made.
 */
import type { FactModel } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import type { Messages } from "../../../../../../i18n";
import type { RemoteSettingView, RemoteStatus } from "../../../../../../protocol";
import type { AccessPart } from "../../../../../../services/hosts/host/access/held-changes";
import type { Observed } from "../../../../../../services/hosts/host/connection/connection-view";

type Text = Messages["remote"];

/** A dialog asked before a part is switched. */
export type PartDialog = `${AccessPart}${"On" | "Off"}`;

/** A way in, as a card and the action that switches it; `summary`, the card in one line (how it
 * stands, then its reading's evidence), for a row that opens it. */
export interface PartModel {
  readonly key: AccessPart;
  readonly fact: FactModel;
  readonly summary: string;
  readonly action?: ButtonProps;
}

type Worded = Pick<FactModel, "title" | "tone"> & { readonly lines: string[]; readonly evidence: string };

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

/** The Host's report as evidence of the setting shown: one made for an earlier revision of it (the
 * Host applies a setting after saving it, and says so by the revision it reports) says nothing of
 * the service since: as last read, wherever it shows, never as running now. */
export function asOfSetting(setting: Observed<RemoteSettingView>, status: Observed<RemoteStatus>): Observed<RemoteStatus> {
  if (setting.freshness === "unknown" || status.freshness !== "current" || status.value.revision >= setting.value.revision) return status;
  return { freshness: "last_seen", value: status.value, at: status.at };
}

/** What a part that is on says, by how current the Host's word is: `title` and `good` as the
 * Host says it now, `at` its own time for it. */
function worded(input: PartsInput, title: string, good: boolean, at: string | null): Worded {
  const { r, host, status, when } = input;
  const p = r.parts;
  if (status.freshness === "unknown") return { title: p.notKnown, tone: "waiting", lines: [p.notRead(host)], evidence: p.notRead(host) };

  const since = hostTime(at);
  const hostLine = since === null ? [] : [p.since(when(since))];
  if (status.freshness === "last_seen") {
    const received = r.hostNetwork.received(host, when(status.at));
    return { title: p.lastRead(title), tone: "inactive", lines: [received, ...hostLine], evidence: received };
  }
  const read = p.readNow(when(status.at));
  return { title, tone: good ? "running" : "waiting", lines: [...hostLine, read], evidence: read };
}

/** What a part says when the setting does not have it on: off as read now (when this device
 * read it), off as last read (when this device last had it, not current), or the setting not
 * known at all. */
function offWorded(input: PartsInput): Worded {
  const { r, host, setting, when } = input;
  const p = r.parts;
  if (setting.freshness === "unknown") return { title: p.settingUnknown, tone: "waiting", lines: [p.notRead(host)], evidence: p.notRead(host) };
  if (setting.freshness === "last_seen") {
    const last = r.setting.lastConfirmed(host, when(setting.at));
    return { title: p.lastRead(p.off), tone: "inactive", lines: [last], evidence: last };
  }
  const confirmed = r.setting.confirmed(host, when(setting.at));
  return { title: p.off, tone: "inactive", lines: [confirmed], evidence: confirmed };
}

/** A part's card from what it says, its own lines around the reading's. */
function partOf(key: AccessPart, caption: string, said: Worded, before: readonly string[], after: readonly string[]): Omit<PartModel, "action"> {
  const fact: FactModel = { caption, title: said.title, tone: said.tone, lines: [...before, ...said.lines, ...after], testID: `remote-part-${key}` };
  return { key, fact, summary: `${said.title} · ${said.evidence}` };
}

/** The card of a part that is off, or whose setting is not known. */
function offPart(input: PartsInput, key: AccessPart, caption: string, note: string): Omit<PartModel, "action"> {
  return partOf(key, caption, offWorded(input), [], [note]);
}

function outsidePart(input: PartsInput): Omit<PartModel, "action"> {
  const { r, setting, status } = input;
  const p = r.parts;
  const on = setting.freshness !== "unknown" && setting.value.outside;
  if (!on) return offPart(input, "outside", p.outside.label, p.outside.note);

  const value = status.freshness === "unknown" ? null : status.value;
  const reason = value?.reason ?? null;
  const routes = value === null ? [] : value.routes.map((route) => p.outside.route(route));
  const said = worded(input, value === null ? p.on : r.hostNetwork.states[value.state], value?.state === "candidate", value?.checked_at ?? null);
  return partOf("outside", p.outside.label, said, [...(reason === null ? [] : [r.hostNetwork.reasons[reason]]), ...routes], [p.outside.note]);
}

function nearbyPart(input: PartsInput): Omit<PartModel, "action"> {
  const { r, setting, status } = input;
  const p = r.parts;
  const on = setting.freshness !== "unknown" && setting.value.nearby;
  if (!on) return offPart(input, "nearby", p.nearby.label, p.nearby.note);

  const nearby = status.freshness === "unknown" ? null : status.value.nearby;
  const title =
    nearby === null ? p.on : nearby.state === "announced" && nearby.name !== null ? p.nearby.announced(nearby.name) : nearby.state === "unavailable" ? p.nearby.unavailable : p.nearby.unannounced;
  const said = worded(input, title, nearby?.state === "announced", nearby?.at ?? null);
  const reason = nearby?.reason ?? null;
  return partOf("nearby", p.nearby.label, said, reason === null ? [] : [p.nearby.reasons[reason]], [p.nearby.note]);
}

function relayPart(input: PartsInput): Omit<PartModel, "action"> {
  const { r, setting, status, when } = input;
  const p = r.parts;
  const on = setting.freshness !== "unknown" && setting.value.relay;
  if (!on) return offPart(input, "relay", p.relay.label, p.relay.note);

  const relay = status.freshness === "unknown" ? null : status.value.relay;
  const said = worded(input, relay === null ? p.on : p.relay.states[relay.state], relay?.state === "linked", relay?.at ?? null);
  // Its signed document with the relay, while linked: what lets a device find new routes there.
  const published = hostTime(relay?.published_at ?? null);
  const document =
    relay?.state !== "linked" ? [] : relay.publish_problem !== null ? [p.relay.publishProblem(relay.publish_problem)] : published !== null ? [p.relay.published(when(published))] : [p.relay.publishing];
  const before = [...(relay?.service ? [p.relay.service(relay.service)] : []), ...(relay?.problem ? [p.relay.problem(relay.problem)] : []), ...document];
  return partOf("relay", p.relay.label, said, before, [p.relay.note, ...(relay?.state === "unconfigured" ? [p.relay.setup] : [])]);
}

/** The cards of `which`, each with the action that switches it for a side that may change it
 * (asked first; disabled while the setting is not current or a change is under way). The setting
 * never read, each says so, with nothing to switch. */
export function partModels(input: PartsInput, which: readonly AccessPart[]): PartModel[] {
  const { r, setting, may, free, ask } = input;
  const p = r.parts;
  const made = { outside: outsidePart, nearby: nearbyPart, relay: relayPart };
  return which.map((key) => {
    if (setting.freshness === "unknown") return made[key](input); // Not known: nothing to switch
    const on = setting.value[key];
    const action: ButtonProps | undefined = may ? { label: on ? p.turnOff : p.turnOn, onPress: () => ask(`${key}${on ? "Off" : "On"}`), danger: on ? "quiet" : undefined, disabled: !free } : undefined;
    return { ...made[key](input), action };
  });
}
