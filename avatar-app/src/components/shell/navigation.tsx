/**
 * Where the App's pages are, and where leaving a flow returns (Figma Navigation ownership,
 * 3401:4237: "Close returns to its entry context. Settings and Hosts return to their caller").
 *
 * Interaction and Workbench are the App's primary sections. Settings (this App's pages and the
 * Hosts it manages) and getting started (welcome, installing, pairing) are flows opened from a
 * page: each remembers the page it was opened from, and closing it returns there, however many
 * of its own pages were visited (moving within a flow takes the place of the page shown, so a
 * flow holds one place in the history). Getting started opened from Settings returns to that
 * Settings page; getting started ending on a Host's page hands its entry to Settings. A flow shown
 * without being opened here (a link, the first page, the browser's Back) has no entry: closing it
 * goes to where it belongs.
 */
import { usePathname, useRouter } from "expo-router";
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
 * page here). One per App: the root layout holds it.
 */
export class OpenFlows {
  #open: { readonly flow: Flow; readonly entry: string | null }[] = [];

  /** A move here from `from` to `to`: a flow entered remembers `from`. */
  moved(from: string, to: string): void {
    const flow = flowOf(to);
    if (flow === null) {
      this.#open = [];
      return;
    }
    const top = this.#open.at(-1);
    const at = this.#open.findIndex((open) => open.flow === flow);
    if (at >= 0) {
      this.#open = this.#open.slice(0, at + 1);
    } else if (top?.flow === "onboarding" && flow === "settings") {
      // Getting started ending in Settings (a Host just paired, opened): Settings returns where
      // getting started would have.
      this.#open = [...this.#open.slice(0, -1), { flow, entry: top.entry }];
    } else {
      this.#open = [...this.#open, { flow, entry: flowOf(from) === flow ? null : from }];
    }
  }

  /** A page of `flow` (null: a primary section) shown, however it was reached. */
  shown(flow: Flow | null): void {
    if (flow === null) {
      this.#open = [];
      return;
    }
    const at = this.#open.findIndex((open) => open.flow === flow);
    this.#open = at >= 0 ? this.#open.slice(0, at + 1) : [...this.#open, { flow, entry: null }];
  }

  /** Close `flow`, and any opened from it: the page it was opened from, if any. */
  close(flow: Flow): string | null {
    const at = this.#open.findIndex((open) => open.flow === flow);
    if (at < 0) return null;
    const { entry } = this.#open[at]!;
    this.#open = this.#open.slice(0, at);
    return entry;
  }
}

const FlowsContext = createContext<OpenFlows | null>(null);

/** The App's open flows, for the pages below (the root layout). */
export function NavigationFlows({ children }: { readonly children: ReactNode }) {
  const [flows] = useState(() => new OpenFlows());
  return <FlowsContext.Provider value={flows}>{children}</FlowsContext.Provider>;
}

// Without the root layout (a page rendered alone): flows of its own, which nothing else shares.
const ALONE = new OpenFlows();

function useFlows(): OpenFlows {
  return useContext(FlowsContext) ?? ALONE;
}

/** Tell the open flows a page of `flow` is shown (the shell does, for every page). */
export function useShownFlow(flow: Flow | null): void {
  const flows = useFlows();
  useEffect(() => flows.shown(flow), [flow, flows]);
}

export interface Navigate {
  /** Open a page over this one: entering a flow, or within a primary section. */
  readonly go: (path: string) => void;
  /** Show a page in this one's place: moving within a flow, or to a primary section. */
  readonly replace: (path: string) => void;
  /** Close `flow`: back to the page it was opened from, else to `fallback`. */
  readonly close: (flow: Flow, fallback: string) => void;
}

export function useNavigate(): Navigate {
  const router = useRouter();
  const pathname = usePathname();
  const flows = useFlows();
  return useMemo(
    () => ({
      go: (path: string) => {
        flows.moved(pathname, path);
        router.push(path);
      },
      replace: (path: string) => {
        flows.moved(pathname, path);
        router.replace(path);
      },
      close: (flow: Flow, fallback: string) => {
        const entry = flows.close(flow);
        router.replace(entry ?? fallback);
      },
    }),
    [flows, pathname, router],
  );
}
