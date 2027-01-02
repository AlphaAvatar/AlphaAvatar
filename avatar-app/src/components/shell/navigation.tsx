/**
 * Where the App's pages are, and where leaving a flow returns (Figma Navigation ownership,
 * 3401:4237: "Close returns to its entry context. Settings and Hosts return to their caller").
 *
 * Interaction and Workbench are the App's primary sections. Settings (this App's pages and the
 * Hosts it manages) and getting started (welcome, installing, pairing) are flows opened from a
 * page: each remembers the page it was opened from, as it was (a pairing's `mode` and `address`
 * kept), and closing it returns there, however many of its own pages were visited (moving within
 * a flow takes the place of the page shown, so a flow holds one place in the history). A flow
 * opened from another stays over it: Settings opened from getting started closes back to it, and
 * getting started opened from Settings closes back to that Settings page. Getting started ends
 * in Settings only when it finishes (`finish`: a Host just paired, opened): the Settings page
 * shown takes its place in the history, closing where the Settings it was opened from would
 * (its caller's), else where getting started would. Each open flow is tied to the place its pages
 * hold in the history: going back past it, by any number of entries at once, leaves it, and
 * going forward to those same entries again returns to it. A flow shown without being opened
 * here (a link, the first page) has no entry: closing it goes to where it belongs.
 */
import { useGlobalSearchParams, usePathname, useRootNavigationState, useRouter, useSegments } from "expo-router";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

export const paths = {
  /** Where the App opens: it decides (getting started while no Host is saved, else Interaction). */
  start: "/",
  interaction: "/interaction",
  workbench: "/workbench",
  settings: "/settings",
  preferences: "/settings/preferences",
  language: "/settings/preferences/language",
  hosts: "/settings/hosts",
  welcome: "/welcome",
  install: "/install",
  /** Scanning the computer's code (iOS): what it reads opens as a link does. */
  scan: "/scan",
  nearby: "/nearby",
  /** `nearby`: the address is a device found on this network (Figma K3), not a saved Host's;
   * `saved`, the saved Host whose ID it announced (its entry: a hint only). */
  pair: (manual?: { readonly address?: string; readonly nearby?: boolean; readonly saved?: string | null }) =>
    manual === undefined
      ? "/pair"
      : `/pair?mode=manual${manual.address ? `&address=${encodeURIComponent(manual.address)}` : ""}${manual.nearby === true ? "&nearby=1" : ""}${manual.saved ? `&saved=${encodeURIComponent(manual.saved)}` : ""}`,
  host: (id: string) => `/settings/host/${encodeURIComponent(id)}`,
  /** A Host's Connection: a page of its overview's. */
  hostConnection: (id: string) => `/settings/host/${encodeURIComponent(id)}/connection`,
  hostSetup: (id: string) => `/settings/host/${encodeURIComponent(id)}/setup`,
  /** A saved bundle's editor; `focus`, a setting to show first (a repair's location); `inSetup`,
   * opened from that bundle's Setup, returned to; `server`, the focus a service's address, edited
   * on a page of its own. */
  hostSetupEdit: (id: string, bundle: string, focus?: string, inSetup = false, server = false) =>
    `/settings/host/${encodeURIComponent(id)}/setup/edit?bundle=${encodeURIComponent(bundle)}${focus === undefined ? "" : `&focus=${encodeURIComponent(focus)}`}${inSetup ? "&setup=1" : ""}${server ? "&server=1" : ""}`,
  /** A configuration file's text (`profiles/…`, `bundles/…`); `line`, one a check located; `bundle`,
   * the form it was opened from; `setup`, from that bundle's Setup, returned to once saved. */
  hostSetupFile: (id: string, file: string, { line, bundle, setup = false }: { readonly line?: number | null; readonly bundle?: string; readonly setup?: boolean } = {}) =>
    `/settings/host/${encodeURIComponent(id)}/setup/file?file=${encodeURIComponent(file)}${line === undefined || line === null ? "" : `&line=${line}`}${bundle === undefined ? "" : `&bundle=${encodeURIComponent(bundle)}`}${setup ? "&setup=1" : ""}`,
  hostSetupRepair: (id: string) => `/settings/host/${encodeURIComponent(id)}/setup/repair`,
  hostSetupCredentials: (id: string, bundle: string, inSetup = false) => `/settings/host/${encodeURIComponent(id)}/setup/credentials?bundle=${encodeURIComponent(bundle)}${inSetup ? "&setup=1" : ""}`,
  /** Filling a bundle's credentials by signing in to their service (`method`) on the Host. */
  hostSetupSignIn: (id: string, bundle: string, method: string, inSetup = false, start = false) =>
    `/settings/host/${encodeURIComponent(id)}/setup/sign-in?bundle=${encodeURIComponent(bundle)}&method=${encodeURIComponent(method)}${inSetup ? "&setup=1" : ""}${start ? "&start=1" : ""}`,
  hostRestart: (id: string, bundle?: string) => `/settings/host/${encodeURIComponent(id)}/restart${bundle === undefined ? "" : `?bundle=${encodeURIComponent(bundle)}`}`,
  hostSetupNew: (id: string, bundle?: string, from?: "credentials") => `/settings/host/${encodeURIComponent(id)}/setup/new${bundle === undefined ? "" : `?bundle=${encodeURIComponent(bundle)}${from === undefined ? "" : `&from=${from}`}`}`,
  /** A Host's Avatar, and the pages that review starting or stopping it before anything is sent. */
  hostAvatar: (id: string) => `/settings/host/${encodeURIComponent(id)}/avatar`,
  hostAvatarStart: (id: string) => `/settings/host/${encodeURIComponent(id)}/avatar/start`,
  hostAvatarStop: (id: string) => `/settings/host/${encodeURIComponent(id)}/avatar/stop`,
  /** Where the Host's credential is kept on this device (the Web): a page of its Connection's. */
  hostSaveMode: (id: string) => `/settings/host/${encodeURIComponent(id)}/save-mode`,
  /** A Host's Devices & access. `from`: the page it was opened from (`Navigate.here`), which this
   * computer's Host's page, asking the application to open it, goes back to (`backTo`). */
  hostAccess: (id: string, from?: string) => `/settings/host/${encodeURIComponent(id)}/access${from === undefined ? "" : `?from=${encodeURIComponent(from)}`}`,
  /** A Host's Remote access; `view`: one of its own views opened first (the Host's relay service).
   * `from`: as for `hostAccess`. */
  hostRemote: (id: string, view?: "relay" | "other", from?: string) => {
    const query = new URLSearchParams([...(view === undefined ? [] : [["view", view]]), ...(from === undefined ? [] : [["from", from]])]).toString();
    return `/settings/host/${encodeURIComponent(id)}/remote${query === "" ? "" : `?${query}`}`;
  },
  /** This device's relay use for the Host (KD-63): its own choice, kept here. `from`: the page it
   * was opened from, which Back returns to (Connection details, or Remote access, the default). */
  hostRelay: (id: string, from?: "connection" | "remote") => `/settings/host/${encodeURIComponent(id)}/relay${from === undefined ? "" : `?from=${from}`}`,
  // The Host application's own pages (its window only).
  hostApp: "/host-window",
  hostRequest: "/host-window/request",
  /** The window's request page for request `id` (one Devices & access lists). */
  hostRequestOf: (id: string) => `/host-window/request?request=${encodeURIComponent(id)}`,
  hostRecovery: "/host-window/recovery",
  /** The recovery page, back to the window's Remote access once verified. */
  hostRecoveryForRemote: "/host-window/recovery?next=remote",
  hostDevices: "/host-window/access",
  /** Access in the Host window, opened on its paired devices (Review devices). */
  hostDevicesList: "/host-window/access?view=devices",
  hostRemoteAccess: "/host-window/remote",
  hostInvite: "/host-window/access?view=invite",
} as const;

/** Where a page of Host `id` opened from `from` goes back to: that page as it was opened (its
 * bundle, its Setup's stage, its view), when it is one of this Host's own other than its Devices &
 * access and Remote access; else the Host's Overview. Going back asks nothing of the page itself:
 * its drafts, requests and records are as it left them. */
export function backTo(id: string, from: string | undefined): string {
  const host = paths.host(id);
  const path = from?.split("?")[0] ?? "";
  const own = path === host || path.startsWith(`${host}/`);
  const self = path === `${host}/access` || path === `${host}/remote`;
  return from !== undefined && own && !self ? from : host;
}

export type Flow = "settings" | "onboarding";

/** The flow a path belongs to; null for the primary sections. */
export function flowOf(path: string): Flow | null {
  const page = path.split("?")[0]!;
  if (page === "/settings" || page.startsWith("/settings/")) return "settings";
  if (page === "/welcome" || page === "/install" || page === "/pair" || page === "/scan" || page === "/nearby") return "onboarding";
  return null;
}

/** An open flow: the page it was opened from (null: not opened from a page here), whether that
 * page is the history's entry just before it (it was opened over it), the place its pages hold
 * in the history and the key of the entry there (null until its first page is shown). */
interface OpenFlow {
  readonly flow: Flow;
  readonly entry: string | null;
  readonly over: boolean;
  at: number | null;
  key: string | null;
}

/**
 * The flows open, outermost first, each tied to its place in the history. The same flow may be
 * open twice (Settings over getting started over Settings): the innermost is the one shown and
 * closed. One per App: the root layout holds it.
 */
export class OpenFlows {
  #open: OpenFlow[] = [];
  // Flows left by going back, later in the history, each on the entry it was left on: the
  // history's Forward to those very entries returns to them; a new entry in their place (a link,
  // a navigation) or any move made here ends them.
  #ahead: OpenFlow[] = [];

  /** Where the innermost `flow` is, or -1. */
  #innermost(flow: Flow): number {
    for (let at = this.#open.length - 1; at >= 0; at -= 1) if (this.#open[at]!.flow === flow) return at;
    return -1;
  }

  /** A move here from `from` to `to`: moving within the flow shown, or opening one over it. */
  moved(from: string, to: string): void {
    const flow = flowOf(to);
    this.#ahead = [];
    if (flow === null) {
      this.#open = [];
      return;
    }
    if (this.#open.at(-1)?.flow === flow) return;
    this.#open = [...this.#open, { flow, entry: flowOf(from) === flow ? null : from, over: true, at: null, key: null }];
  }

  /**
   * `flow` finished, going on to `to` in its place: it closes, and `to`'s flow opens in its place
   * in the history. That flow returns where the flow it was opened over would have, when it is the
   * same (getting started opened from Settings: Settings' own caller); else where the finished one
   * would have.
   */
  finished(flow: Flow, to: string): void {
    this.#ahead = [];
    const index = this.#innermost(flow);
    const finished = index < 0 ? null : this.#open[index]!;
    if (index >= 0) this.#open = this.#open.slice(0, index);
    const next = flowOf(to);
    if (next === null) {
      this.#open = [];
      return;
    }
    const under = this.#open.at(-1);
    const continued = under?.flow === next ? under : null;
    this.#open = [
      ...this.#open,
      {
        flow: next,
        entry: continued !== null ? continued.entry : (finished?.entry ?? null),
        // Its entry is the history's previous entry only when the finished flow's was it.
        over: continued === null && (finished?.over ?? false),
        at: finished?.at ?? null,
        key: null,
      },
    ];
  }

  #shown(flow: Flow | null, at: number, keys: readonly string[]): void {
    const left = this.#open.findIndex((open) => open.at !== null && open.at > at);
    if (left >= 0) {
      this.#ahead = [...this.#open.slice(left), ...this.#ahead];
      this.#open = this.#open.slice(0, left);
    }
    // Another entry where a flow was left (a link, a navigation there): the history branched, and
    // what was left there and after it is gone.
    const branched = this.#ahead.findIndex((open) => open.at === null || open.key === null || (open.at < keys.length && keys[open.at] !== open.key));
    if (branched >= 0) this.#ahead = this.#ahead.slice(0, branched);
    // Forward again to the very entries flows were left on (all that remain): they return, as they were.
    const later = this.#ahead.findIndex((open) => open.at !== null && open.at > at);
    const returning = later < 0 ? this.#ahead : this.#ahead.slice(0, later);
    const last = returning.at(-1);
    if (last !== undefined && last.at === at && last.flow === flow) {
      this.#open = [...this.#open, ...returning];
      this.#ahead = later < 0 ? [] : this.#ahead.slice(later);
      return;
    }
    if (flow === null) {
      this.#open = [];
      return;
    }
    const top = this.#open.at(-1);
    if (top?.flow === flow && (top.at === null || top.at === at)) {
      top.at = at;
      top.key = keys[at] ?? null;
      return;
    }
    // Reached another way (a link, the history): this flow's innermost open at this place or before
    // (its own place kept: closing it then takes this page's place), or one opened from nowhere.
    const index = this.#innermost(flow);
    if (index < 0) {
      this.#open = [...this.#open, { flow, entry: null, over: false, at, key: keys[at] ?? null }];
      return;
    }
    this.#open = this.#open.slice(0, index + 1);
    const found = this.#open[index]!;
    if (found.at === null) {
      found.at = at;
      found.key = keys[at] ?? null;
    }
  }

  /**
   * A page of `flow` (null: a primary section) shown at place `at` in the history, whose entries
   * have `keys`, however it was reached: flows whose pages are later in the history were left
   * (going back past them).
   */
  shown(flow: Flow | null, at: number, keys: readonly string[]): void {
    this.#shown(flow, at, keys);
    this.#listeners.forEach((listener) => listener());
  }

  #listeners = new Set<() => void>();

  /** The flows open, outermost first: what a page's frame may depend on (`below`). */
  get open(): string {
    return this.#open.map((open) => open.flow).join(" ");
  }

  /** Told after a page is shown (the flows open may have changed). */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The flow the innermost `flow` was opened over (getting started over Settings), or null. */
  below(flow: Flow): Flow | null {
    const index = this.#innermost(flow);
    return index > 0 ? this.#open[index - 1]!.flow : null;
  }

  /** Close the innermost `flow`, and any opened over it: the page it was opened from, if any, and
   * whether that page is the history's previous entry (it was opened from it here). */
  close(flow: Flow, at: number): { readonly entry: string | null; readonly previous: boolean } {
    this.#ahead = [];
    const index = this.#innermost(flow);
    if (index < 0) return { entry: null, previous: false };
    const { entry, over, at: own } = this.#open[index]!;
    this.#open = this.#open.slice(0, index);
    return { entry, previous: entry !== null && over && own === at };
  }
}

/** Where the page shown is in the history: the innermost navigator's index, its entry's key, and
 * the keys of that navigator's entries. */
function placeOf(state: unknown): { readonly at: number; readonly key: string | null; readonly keys: readonly string[] } {
  let place: { at: number; key: string | null; keys: readonly string[] } = { at: 0, key: null, keys: [] };
  let level = state as { index?: number; routes?: { key: string; state?: unknown }[] } | undefined;
  while (level?.routes !== undefined && level.routes.length > 0) {
    const index = level.index ?? level.routes.length - 1;
    const route = level.routes[index]!;
    if (route.state === undefined) place = { at: index, key: route.key, keys: level.routes.map((entry) => entry.key) };
    level = route.state as typeof level;
  }
  return place;
}

/** The App's open flows, and what a page noted for a history entry (the invitation it took there).
 * Both are this JS runtime's: a reload starts without them. */
interface Navigation {
  readonly flows: OpenFlows;
  readonly notes: Map<string, string>;
  /** The flows open as last shown (its change shows the pages again); none for a page alone. */
  readonly open?: string;
}

const NavigationContext = createContext<Navigation | null>(null);

/**
 * The App's open flows, for the pages below (the root layout). What is shown, and where in the
 * history, is taken from the router's state, here only: a page still on its way out (re-rendered
 * as it leaves) never reports a flow it no longer shows.
 */
export function NavigationFlows({ children }: { readonly children: ReactNode }) {
  const [{ flows, notes }] = useState<Navigation>(() => ({ flows: new OpenFlows(), notes: new Map() }));
  // The flows open, as last shown: a page's frame depends on them (adding a Host over Settings is
  // a page of Settings), so the history leaving or returning to a flow shows its pages again.
  const open = useSyncExternalStore(
    (listener) => flows.subscribe(listener),
    () => flows.open,
  );
  const pathname = usePathname();
  const { at, keys } = placeOf(useRootNavigationState());
  const entries = keys.join("\n");
  useEffect(() => flows.shown(flowOf(pathname), at, entries === "" ? [] : entries.split("\n")), [flows, pathname, at, entries]);
  const navigation = useMemo<Navigation>(() => ({ flows, notes, open }), [flows, notes, open]);
  return <NavigationContext.Provider value={navigation}>{children}</NavigationContext.Provider>;
}

/** The App's navigation; without the root layout (a page rendered alone), the page's own, which
 * nothing opened. */
function useNavigation(): Navigation {
  const shared = useContext(NavigationContext);
  const [own] = useState<Navigation>(() => ({ flows: new OpenFlows(), notes: new Map() }));
  return shared ?? own;
}

/**
 * What the page noted for the history entry it is shown in, read when asked, and noting it. Coming
 * back to the same entry (the history's Back, a Close returning to it) finds the note; the same
 * entry given new parameters (a link the system opens on the page shown) is told apart by
 * comparing them with it.
 */
export function useEntryNote(): { readonly noted: () => string | undefined; readonly note: (value: string) => void } {
  const { notes } = useNavigation();
  const { key } = placeOf(useRootNavigationState());
  return useMemo(
    () => ({
      noted: () => (key === null ? undefined : notes.get(key)),
      note: (value: string) => {
        if (key !== null) notes.set(key, value);
      },
    }),
    [key, notes],
  );
}

/** Pairing's own parameters: an invitation's are its pairing's, which the service holds; going
 * back to the page needs none of them. */
const PAIRING_KEPT = new Set(["mode", "address"]);

/** The page shown, as an address to return to: its path and its query, without the route's own
 * parameters (in the path already), and for pairing only what the page opens with. */
function here(pathname: string, params: Record<string, string | string[] | undefined>, segments: readonly string[]): string {
  const inPath = new Set(segments.filter((segment) => segment.startsWith("[")).map((segment) => segment.replace(/^\[\.{0,3}|\]$/g, "")));
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (inPath.has(key) || (pathname === "/pair" && !PAIRING_KEPT.has(key))) continue;
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
  }
  const search = query.toString();
  return search === "" ? pathname : `${pathname}?${search}`;
}

export interface Navigate {
  /** Open a page over this one: entering a flow, or within a primary section. */
  readonly go: (path: string) => void;
  /** Show a page in this one's place: moving within a flow, or to a primary section (a flow is
   * opened with `go`, over the page it is opened from). */
  readonly replace: (path: string) => void;
  /** Close `flow`: back to the page it was opened from, else to `fallback`. */
  readonly close: (flow: Flow, fallback: string) => void;
  /** `flow` finished: go on to `path`, which returns where `flow` would have. */
  readonly finish: (flow: Flow, path: string) => void;
  /** Close `flow` to a page of the flow under it (`path`): back to it when it is the page `flow`
   * was opened from, else in this one's place (getting started over Settings, up to Hosts). */
  readonly up: (flow: Flow, path: string) => void;
  /** The flow `flow` was opened over, or null (opened from a primary section, or from nowhere). */
  readonly below: (flow: Flow) => Flow | null;
  /** The flow of the page shown (null: a primary section). */
  readonly flow: Flow | null;
  /** The page shown, as an address to return to (its path and query). */
  readonly here: string;
}

export function useNavigate(): Navigate {
  const router = useRouter();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const segments = useSegments();
  const { at } = placeOf(useRootNavigationState());
  const { flows } = useNavigation();
  const from = here(pathname, params, segments);
  // The page as shown now: a move asked by one no longer shown (closed, or another page, or
  // another Host's, in its place), as an action it began ends, moves nothing.
  const shown = useRef<{ path: string | null }>({ path: null });
  useLayoutEffect(() => {
    const now = shown.current;
    now.path = pathname;
    return () => void (now.path = null);
  }, [pathname]);
  return useMemo(() => {
    const still = (): boolean => shown.current.path === pathname;
    return {
      go: (path: string) => {
        if (!still()) return;
        flows.moved(from, path);
        router.push(path);
      },
      replace: (path: string) => {
        if (!still()) return;
        flows.moved(from, path);
        router.replace(path);
      },
      close: (flow: Flow, fallback: string) => {
        if (!still()) return;
        const { entry, previous } = flows.close(flow, at);
        // Opened from the history's previous entry: back to it, as it was; else in this one's place.
        if (previous && router.canGoBack()) router.back();
        else router.replace(entry ?? fallback);
      },
      finish: (flow: Flow, path: string) => {
        if (!still()) return;
        flows.finished(flow, path);
        router.replace(path);
      },
      up: (flow: Flow, path: string) => {
        if (!still()) return;
        const { entry, previous } = flows.close(flow, at);
        if (previous && entry === path && router.canGoBack()) router.back();
        else {
          flows.moved(from, path);
          router.replace(path);
        }
      },
      below: (flow: Flow) => flows.below(flow),
      flow: flowOf(from),
      here: from,
    };
  }, [at, flows, from, pathname, router]);
}
