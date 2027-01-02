/**
 * Settings' frames (Figma Settings / Host overview 3914:13841 and its sizes): this App's Settings,
 * and the Host Settings manages. Back to app leaves Settings for where it was opened from; the
 * header's path goes up to each page above. A Host's functions are listed as far as they exist:
 * Overview (its Connection a page of its own), Access, Avatar, Setup. Doctor, and App updates,
 * come with the units that implement them.
 */
import type { ReactNode } from "react";

import { ButtonRow, FactCard, Panel } from "../../components/content/blocks";
import { Button } from "../../components/controls/inputs";
import { paths, useNavigate, type Navigate } from "../../components/shell/navigation";
import { Shell, type Crumb, type ShellProps } from "../../components/shell/shell";
import { useText, type Messages } from "../../i18n";
import type { HostEntry } from "../../services/hosts/host-registry";

type Footer = ShellProps["footer"];

/** Leaving Settings: back to the page it was opened from, as that page was; opened from nowhere
 * (a link), where the App opens. */
export function exitOf(navigate: Navigate, t: Messages): NonNullable<ShellProps["exit"]> {
  return { label: t.settings.backToApp, onPress: () => navigate.close("settings", paths.start) };
}

/** Settings itself, its first crumb. */
function root(navigate: Navigate, t: Messages): Crumb {
  return { label: t.settings.title, onPress: () => navigate.replace(paths.settings) };
}

/** This App's Settings: its pages, and a page inside one of them (`inner`, its title: the page
 * it is in is then a crumb). Shown on a page of getting started (this computer's Host, Figma
 * O74), the frame is Settings' but the flow is getting started's: its pages are reached by
 * closing getting started up to them, never by opening another Settings over it, and Back to app
 * leaves as getting started does (opened from Settings: Settings and it together; else closed
 * where it belongs, never to the App's start, which would show it again). */
export function AppSettingsShell({
  page,
  inner,
  footer,
  children,
}: {
  readonly page: "overview" | "preferences" | "hosts";
  readonly inner?: string;
  readonly footer?: Footer;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const t = useText();
  const items = [
    { key: "overview", path: paths.settings, icon: "overview" },
    { key: "preferences", path: paths.preferences, icon: "preferences" },
    { key: "hosts", path: paths.hosts, icon: "hosts" },
  ] as const;
  const move = (path: string) => (navigate.flow === "onboarding" ? navigate.up("onboarding", path) : navigate.replace(path));
  const own = items.find((item) => item.key === page)!;
  const trail = page === "overview" ? [] : [{ label: t.settings.title, onPress: () => move(paths.settings) }, ...(inner === undefined ? [] : [{ label: t.settings.pages[page], onPress: () => move(own.path) }])];
  const title = inner ?? (page === "overview" ? t.settings.title : t.settings.pages[page]);
  return (
    <Shell
      section="settings"
      location={{ title, subtitle: page === "hosts" ? t.settings.savedConnections : t.settings.thisDevice }}
      trail={trail}
      exit={navigate.flow === "onboarding" && navigate.below("onboarding") !== "settings" ? { label: t.settings.backToApp, onPress: () => navigate.close("onboarding", paths.interaction) } : exitOf(navigate, t)}
      nav={{
        caption: t.settings.thisApp,
        scope: t.settings.thisApp,
        // Without the column no menu (Figma S00, S01, C04 on a tablet and a phone): Settings itself
        // lists these pages, and each of its pages goes up to it.
        menu: false,
        items: items.map((item) => ({ key: item.key, label: t.settings.pages[item.key], icon: item.icon, current: item.key === page, onPress: () => move(item.path) })),
      }}
      footer={footer}
    >
      {children}
    </Shell>
  );
}

/**
 * A managed Host's frame. Every one of its pages shows, first, that the Host could not be made the
 * one Settings manages (`problem`), with a way to choose it again: its facts are none of its own
 * until it is. Connection is Overview's: Overview stays the one chosen there, and the path goes up
 * to it.
 */
export function HostShell({
  entry,
  page,
  inner,
  up,
  parent,
  home,
  problem,
  onRetry,
  onDevicesAndAccess,
  footer,
  children,
}: {
  readonly entry: HostEntry;
  readonly page: "overview" | "connection" | "access" | "avatar" | "setup";
  /** A page inside `page` (its title: `page` is then a crumb), as the save mode is Connection's,
   * or a view of a page's own (a request on Access). `up`: what that crumb does, for a view kept by
   * the page itself (back to its list); else it goes to `page`'s route. */
  readonly inner?: string;
  readonly up?: () => void;
  /** The view `up` returns to, when one of the page's own (its name in the path, after `page`),
   * and `page`'s own first view (what `page` in the path then goes to; else its route). */
  readonly parent?: string;
  readonly home?: () => void;
  readonly problem: string | null;
  readonly onRetry: () => void;
  /** On this computer's Host's own Devices & access page: what its item does there (asks the
   * application again). Elsewhere the item opens that page, back to the page it was opened from. */
  readonly onDevicesAndAccess?: () => void;
  readonly footer?: Footer;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const t = useText();
  const h = t.host;
  const { id, name } = entry;
  // Access: this computer's Host in the application's own window (the system verifies whoever is
  // at it there), asked on its own page, back to this one; a remote one this device holds access
  // to on its own page (which says so when this device may not manage access); none before it is
  // paired. Connection has no such gate: it is how a Host not paired, unreachable or of another
  // identity is seen and repaired.
  const access = entry.local
    ? (onDevicesAndAccess ?? (() => navigate.replace(paths.hostAccess(id, navigate.here))))
    : entry.credential.state === "held" && entry.credential.stage === "confirmed"
      ? () => navigate.replace(paths.hostAccess(id))
      : null;
  const items = [
    { key: "overview", label: h.pages.overview, icon: "overview" as const, onPress: () => navigate.replace(paths.host(id)) },
    ...(access === null ? [] : [{ key: "access", label: h.pages.access, icon: "access" as const, onPress: access }]),
    { key: "avatar", label: h.pages.avatar, icon: "avatar" as const, onPress: () => navigate.replace(paths.hostAvatar(id)) },
    { key: "setup", label: h.pages.setup, icon: "setup" as const, onPress: () => navigate.replace(paths.hostSetup(id)) },
  ];
  const chosen = page === "connection" ? "overview" : page;
  const own = { overview: paths.host(id), connection: paths.hostConnection(id), access: paths.hostAccess(id), avatar: paths.hostAvatar(id), setup: paths.hostSetup(id) }[page];
  const trail = [
    root(navigate, t),
    { label: t.settings.pages.hosts, onPress: () => navigate.replace(paths.hosts) },
    ...(page === "overview" && inner === undefined ? [] : [{ label: name, onPress: () => navigate.replace(paths.host(id)) }]),
    ...(inner === undefined || page === "overview" ? [] : [{ label: h.pages[page], onPress: parent === undefined ? (up ?? (() => navigate.replace(own))) : (home ?? (() => navigate.replace(own))) }]),
    // The view above this one, when it is one of the page's own: named for it, Back going there.
    ...(inner === undefined || parent === undefined ? [] : [{ label: parent, onPress: up ?? (() => navigate.replace(own)) }]),
  ];
  return (
    <Shell
      section="settings"
      location={{ title: inner ?? (page === "overview" ? name : h.pages[page]), subtitle: h.subtitle }}
      trail={trail}
      exit={exitOf(navigate, t)}
      nav={{
        caption: h.caption,
        scope: name,
        shown: h.pages[page],
        items: items.map((item) => ({ ...item, current: item.key === chosen })),
      }}
      footer={footer}
      banner={
        problem === null ? undefined : (
          <Panel>
            <FactCard fact={{ caption: h.problemCaption, title: h.problemTitle(name), lines: [problem, h.problemNothing], tone: "failed" }} />
            <ButtonRow>
              <Button label={h.tryAgain} onPress={onRetry} primary />
            </ButtonRow>
          </Panel>
        )
      }
    >
      {children}
    </Shell>
  );
}
