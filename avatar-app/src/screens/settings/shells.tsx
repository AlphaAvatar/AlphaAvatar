/**
 * Settings' frames (Figma Settings / Host overview 3914:13841 and its sizes): this App's Settings,
 * and the Host Settings manages. Back to app leaves Settings for where it was opened from; the
 * header's path goes up to each page above. A Host's functions are listed as far as they exist:
 * Overview (its Connection a page of its own), Access, Setup. Avatar and Doctor, and App updates,
 * come with the batches that implement them.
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
function exitOf(navigate: Navigate, t: Messages): NonNullable<ShellProps["exit"]> {
  return { label: t.settings.backToApp, onPress: () => navigate.close("settings", paths.start) };
}

/** Settings itself, its first crumb. */
function root(navigate: Navigate, t: Messages): Crumb {
  return { label: t.settings.title, onPress: () => navigate.replace(paths.settings) };
}

/** This App's Settings: its pages, and a page inside one of them (`inner`, its title: the page
 * it is in is then a crumb). */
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
    { key: "overview", path: paths.settings },
    { key: "preferences", path: paths.preferences },
    { key: "hosts", path: paths.hosts },
  ] as const;
  const own = items.find((item) => item.key === page)!;
  const trail = page === "overview" ? [] : [root(navigate, t), ...(inner === undefined ? [] : [{ label: t.settings.pages[page], onPress: () => navigate.replace(own.path) }])];
  const title = inner ?? (page === "overview" ? t.settings.title : t.settings.pages[page]);
  return (
    <Shell
      section="settings"
      location={{ title, subtitle: page === "hosts" ? t.settings.savedConnections : t.settings.thisDevice }}
      trail={trail}
      exit={exitOf(navigate, t)}
      nav={{
        caption: t.settings.thisApp,
        scope: t.settings.thisApp,
        items: items.map((item) => ({ key: item.key, label: t.settings.pages[item.key], current: item.key === page, onPress: () => navigate.replace(item.path) })),
        note: t.settings.navNote,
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
  problem,
  onRetry,
  onDevicesAndAccess,
  footer,
  children,
}: {
  readonly entry: HostEntry;
  readonly page: "overview" | "connection" | "access" | "setup";
  /** A page inside `page` (its title: `page` is then a crumb), as the save mode is Connection's. */
  readonly inner?: string;
  readonly problem: string | null;
  readonly onRetry: () => void;
  /** This computer's Host's Access, in the application's own window. */
  readonly onDevicesAndAccess?: () => void;
  readonly footer?: Footer;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const t = useText();
  const h = t.settings.host;
  const { id, name } = entry;
  // Access: this computer's Host in the application's own window (the system verifies whoever is
  // at it there); a remote one this device holds access to on its own page (which says so when
  // this device may not manage access); none before it is paired. Connection has no such gate:
  // it is how a Host not paired, unreachable or of another identity is seen and repaired.
  const access = entry.local
    ? (onDevicesAndAccess ?? null)
    : entry.credential.state === "held" && entry.credential.stage === "confirmed"
      ? () => navigate.replace(paths.hostAccess(id))
      : null;
  const items = [
    { key: "overview", label: h.pages.overview, onPress: () => navigate.replace(paths.host(id)) },
    ...(access === null ? [] : [{ key: "access", label: h.pages.access, onPress: access }]),
    { key: "setup", label: h.pages.setup, onPress: () => navigate.replace(paths.hostSetup(id)) },
  ];
  const chosen = page === "connection" ? "overview" : page;
  const own = { overview: paths.host(id), connection: paths.hostConnection(id), access: paths.hostAccess(id), setup: paths.hostSetup(id) }[page];
  const trail = [
    root(navigate, t),
    { label: t.settings.pages.hosts, onPress: () => navigate.replace(paths.hosts) },
    ...(page === "overview" && inner === undefined ? [] : [{ label: name, onPress: () => navigate.replace(paths.host(id)) }]),
    ...(inner === undefined || page === "overview" ? [] : [{ label: h.pages[page], onPress: () => navigate.replace(own) }]),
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
        items: items.map((item) => ({ ...item, current: item.key === chosen })),
        note: h.note,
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
