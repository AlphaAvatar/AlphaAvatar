/**
 * Settings' frames (Figma Settings sidebar scopes): Settings for this App, and for the Host it
 * manages. Each names its target: "This device" for the App, the Host's name for the Host. Only
 * pages that exist are listed: App updates, a Host's diagnostics and updates come with the batches
 * that implement them.
 */
import type { ReactNode } from "react";

import { ButtonRow, FactCard, Panel } from "../../components/content/blocks";
import { Button } from "../../components/controls/inputs";
import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell, type ShellProps } from "../../components/shell/shell";
import { useText } from "../../i18n";
import type { HostEntry } from "../../services/hosts/host-registry";

type Footer = ShellProps["footer"];

/** This App's Settings: its pages; leaving closes Settings, or, from a page inside one of them
 * (`back`), returns to it. */
export function AppSettingsShell({
  page,
  back,
  footer,
  children,
}: {
  readonly page: "overview" | "preferences" | "hosts";
  readonly back?: { readonly label: string; readonly context: string; readonly onPress: () => void };
  readonly footer?: Footer;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const t = useText().settings;
  const items = [
    { key: "overview", path: paths.settings },
    { key: "preferences", path: paths.preferences },
    { key: "hosts", path: paths.hosts },
  ] as const;
  return (
    <Shell
      section="settings"
      location={{ title: t.paths[page], subtitle: page === "hosts" ? t.savedConnections : t.thisDevice }}
      leave={back !== undefined ? { ...back, icon: "back" } : { label: t.close, context: t.title, icon: "back", onPress: () => navigate.close("settings", paths.interaction) }}
      nav={{
        caption: t.thisApp,
        items: items.map((item) => ({ key: item.key, label: t.pages[item.key], current: item.key === page, onPress: () => navigate.replace(item.path) })),
        note: t.navNote,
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
 * until it is.
 */
export function HostShell({
  entry,
  page,
  problem,
  onRetry,
  onDevicesAndAccess,
  footer,
  children,
}: {
  readonly entry: HostEntry;
  readonly page: "overview" | "configuration" | "connection" | "access";
  readonly problem: string | null;
  readonly onRetry: () => void;
  /** This computer's Host's Devices & access, in the application's own window. */
  readonly onDevicesAndAccess?: () => void;
  readonly footer?: Footer;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const t = useText().settings.host;
  const { id, name } = entry;
  // Devices & access: this computer's Host in the application's own window (the system verifies
  // whoever is at it there); a remote one this device holds access to on its own page (which says
  // so when this device may not manage access); none before it is paired.
  const access = entry.local
    ? (onDevicesAndAccess ?? null)
    : entry.credential.state === "held" && entry.credential.stage === "confirmed"
      ? () => navigate.replace(paths.hostAccess(id))
      : null;
  const items = [
    { key: "overview", label: t.pages.overview, onPress: () => navigate.replace(paths.host(id)) },
    { key: "configuration", label: t.pages.configuration, onPress: () => navigate.replace(paths.hostConfiguration(id)) },
    { key: "connection", label: t.pages.connection, onPress: () => navigate.replace(paths.hostConnection(id)) },
    ...(access === null ? [] : [{ key: "access", label: t.pages.access, onPress: access }]),
  ];
  return (
    <Shell
      section="settings"
      location={{ title: t.path(name, page === "overview" ? null : t.pages[page]), subtitle: t.subtitle(name) }}
      leave={{ label: t.back, context: t.context, icon: "back", onPress: () => navigate.replace(paths.hosts) }}
      nav={{
        caption: t.caption,
        items: items.map((item) => ({ ...item, current: item.key === page })),
        note: t.note,
      }}
      footer={footer}
      banner={
        problem === null ? undefined : (
          <Panel>
            <FactCard fact={{ caption: t.problemCaption, title: t.problemTitle(name), lines: [problem, t.problemNothing], tone: "failed" }} />
            <ButtonRow>
              <Button label={t.tryAgain} onPress={onRetry} primary />
            </ButtonRow>
          </Panel>
        )
      }
    >
      {children}
    </Shell>
  );
}
