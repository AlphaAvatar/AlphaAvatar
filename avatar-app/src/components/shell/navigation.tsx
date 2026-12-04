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
 * in Settings only when it finishes (`finish`: a Host just paired, opened), handing over its
 * entry. A flow shown without being opened here (a link, the first page, the history's Back)
 * has no entry: closing it goes to where it belongs.
 */
import { useGlobalSearchParams, usePathname, useRouter, useSegments } from "expo-router";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export const paths = {
  interaction: "/interaction",
  workbench: "/workbench",
  settings: "/settings",
  preferences: "/settings/preferences",
  hosts: "/settings/hosts",
  welcome: "/welcome",
  install: "/install",
  pair: (manual?: { readonly address?: string }) =>
    manual === undefined ? "/pair" : `/pair?mode=manual${manual.address ? `&address=${encodeURIComponent(manual.address)}` : ""}`,
  host: (id: string) => `/settings/host/${encodeURIComponent(id)}`,
  hostConfiguration: (id: string) => `/settings/host/${encodeURIComponent(id)}/configuration`,
  hostConnection: (id: string) => `/settings/host/${encodeURIComponent(id)}/connection`,
} as const;

export type Flow = "settings" | "onboarding";

/** The flow a path belongs to; null for the primary sections. */
export function flowOf(path: string): Flow | null {
  const page = path.split("?")[0]!;
  if (page === "/settings" || page.startsWith("/settings/")) return "settings";
  if (page === "/welcome" || page === "/install" || page === "/pair") return "onboarding";
  return null;
}

/**
 * The flows open, outermost first, each with the page it was opened from (null: not opened from a
 * page here). The same flow may be open twice (Settings over getting started over Settings): the
 * innermost is the one shown and closed. One per App: the root layout holds it.
 */
export class OpenFlows {
  #open: { readonly flow: Flow; readonly entry: string | null }[] = [];

  /** Where the innermost `flow` is, or -1. */
  #innermost(flow: Flow): number {
    for (let at = this.#open.length - 1; at >= 0; at -= 1) if (this.#open[at]!.flow === flow) return at;
    return -1;
  }

  /** A move here from `from` to `to`: moving within the flow shown, or opening one over it. */
  moved(from: string, to: string): void {
    const flow = flowOf(to);
    if (flow === null) {
      this.#open = [];
      return;
    }
    if (this.#open.at(-1)?.flow === flow) return;
    this.#open = [...this.#open, { flow, entry: flowOf(from) === flow ? null : from }];
  }

  /**
   * `flow` finished, going on to `to`: it closes, and the page it was opened from becomes the
   * entry of `to`'s flow, unless that flow is the one it was opened over.
   */
  finished(flow: Flow, to: string): void {
    const at = this.#innermost(flow);
    const entry = at < 0 ? null : this.#open[at]!.entry;
    if (at >= 0) this.#open = this.#open.slice(0, at);
    const next = flowOf(to);
    if (next === null) this.#open = [];
    else if (this.#open.at(-1)?.flow !== next) this.#open = [...this.#open, { flow: next, entry }];
  }

  /** A page of `flow` (null: a primary section) shown, however it was reached. */
  shown(flow: Flow | null): void {
    if (flow === null) {
      this.#open = [];
      return;
    }
    if (this.#open.at(-1)?.flow === flow) return;
    const at = this.#innermost(flow);
    this.#open = at >= 0 ? this.#open.slice(0, at + 1) : [...this.#open, { flow, entry: null }];
  }

  /** Close the innermost `flow`, and any opened over it: the page it was opened from, if any. */
  close(flow: Flow): string | null {
    const at = this.#innermost(flow);
    if (at < 0) return null;
    const { entry } = this.#open[at]!;
    this.#open = this.#open.slice(0, at);
    return entry;
  }
}

const FlowsContext = createContext<OpenFlows | null>(null);

/**
 * The App's open flows, for the pages below (the root layout). What is shown is taken from the
 * router's current path, here only: a page still on its way out (re-rendered as it leaves) never
 * reports a flow it no longer shows.
 */
export function NavigationFlows({ children }: { readonly children: ReactNode }) {
  const [flows] = useState(() => new OpenFlows());
  const pathname = usePathname();
  useEffect(() => flows.shown(flowOf(pathname)), [flows, pathname]);
  return <FlowsContext.Provider value={flows}>{children}</FlowsContext.Provider>;
}

/** The App's open flows; without the root layout (a page rendered alone), flows of the page's own,
 * which nothing opened. */
function useFlows(): OpenFlows {
  const shared = useContext(FlowsContext);
  const [own] = useState(() => new OpenFlows());
  return shared ?? own;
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
  /** Show a page in this one's place: moving within a flow, or to a primary section. */
  readonly replace: (path: string) => void;
  /** Close `flow`: back to the page it was opened from, else to `fallback`. */
  readonly close: (flow: Flow, fallback: string) => void;
  /** `flow` finished: go on to `path`, which returns where `flow` would have. */
  readonly finish: (flow: Flow, path: string) => void;
}

export function useNavigate(): Navigate {
  const router = useRouter();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const segments = useSegments();
  const flows = useFlows();
  const from = here(pathname, params, segments);
  return useMemo(
    () => ({
      go: (path: string) => {
        flows.moved(from, path);
        router.push(path);
      },
      replace: (path: string) => {
        flows.moved(from, path);
        router.replace(path);
      },
      close: (flow: Flow, fallback: string) => {
        const entry = flows.close(flow);
        router.replace(entry ?? fallback);
      },
      finish: (flow: Flow, path: string) => {
        flows.finished(flow, path);
        router.replace(path);
      },
    }),
    [flows, from, router],
  );
}
