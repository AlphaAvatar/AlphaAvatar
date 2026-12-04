/**
 * Settings' frames (Figma Settings sidebar scopes): Settings for this App, and for the Host it
 * manages. Each names its target: "This device" for the App, the Host's name for the Host. Only
 * pages that exist are listed: App updates, a Host's diagnostics and updates come with the batches
 * that implement them.
 */
import type { ReactNode } from "react";

import { paths, useNavigate } from "../../components/shell/navigation";
import { Shell, type ShellProps } from "../../components/shell/shell";

type Footer = ShellProps["footer"];

export function AppSettingsShell({
  page,
  title,
  footer,
  children,
}: {
  readonly page: "overview" | "preferences" | "hosts";
  readonly title: string;
  readonly footer?: Footer;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const items = [
    { key: "overview", label: "Overview", path: paths.settings },
    { key: "preferences", label: "App preferences", path: paths.preferences },
    { key: "hosts", label: "Hosts", path: paths.hosts },
  ] as const;
  return (
    <Shell
      section="settings"
      location={{ title, subtitle: page === "hosts" ? "Settings · Saved connections" : "This device · AlphaAvatar App" }}
      leave={{ label: "Close Settings", icon: "back", onPress: () => navigate.replace(paths.interaction) }}
      nav={{
        caption: "This App",
        items: items.map((item) => ({ key: item.key, label: item.label, current: item.key === page, onPress: () => navigate.replace(item.path) })),
        note: "App settings apply to this device.",
      }}
      footer={footer}
    >
      {children}
    </Shell>
  );
}

export function HostShell({
  id,
  name,
  page,
  footer,
  children,
}: {
  readonly id: string;
  readonly name: string;
  readonly page: "overview" | "configuration" | "connection";
  readonly footer?: Footer;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const items = [
    { key: "overview", label: "Overview", path: paths.host(id) },
    { key: "configuration", label: "Configuration", path: paths.hostConfiguration(id) },
    { key: "connection", label: "Connection", path: paths.hostConnection(id) },
  ] as const;
  return (
    <Shell
      section="settings"
      location={{ title: `Settings / Hosts / ${name}`, subtitle: `${name} · Host management` }}
      leave={{ label: "Back to Hosts", icon: "back", onPress: () => navigate.replace(paths.hosts) }}
      nav={{
        caption: "Selected Host",
        items: items.map((item) => ({ key: item.key, label: item.label, current: item.key === page, onPress: () => navigate.replace(item.path) })),
        note: "These pages manage this Host only.",
      }}
      footer={footer}
    >
      {children}
    </Shell>
  );
}
