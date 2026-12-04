import { useRouter } from "expo-router";
import { useMemo } from "react";

/**
 * Where the App's pages are. Interaction, Workbench and Settings are its three sections; Hosts,
 * a Host's overview, configuration and connection are Settings' pages, each naming the Host it
 * manages in its path.
 */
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

export interface Navigate {
  /** Open a page over this one (Back returns). */
  readonly go: (path: string) => void;
  /** Show a page in this one's place. */
  readonly replace: (path: string) => void;
  /**
   * Leave this page for the one that opened it (Figma Navigation ownership: Close returns to its
   * entry context, Settings and Hosts to their caller); `fallback` when nothing opened it here (a
   * link opened directly, the App's first page).
   */
  readonly back: (fallback: string) => void;
}

export function useNavigate(): Navigate {
  const router = useRouter();
  return useMemo(
    () => ({
      go: (path: string) => router.push(path),
      replace: (path: string) => router.replace(path),
      back: (fallback: string) => (router.canGoBack() ? router.back() : router.replace(fallback)),
    }),
    [router],
  );
}
