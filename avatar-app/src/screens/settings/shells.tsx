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
      leave={{ label: "Close Settings", icon: "back", onPress: () => navigate.close("settings", paths.interaction) }}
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

/**
 * A managed Host's frame. Every one of its pages shows, first, that the Host could not be made the
 * one Settings manages (`problem`), with a way to choose it again: its facts are none of its own
 * until it is.
 */
export function HostShell({
  id,
  name,
  page,
  problem,
  onRetry,
  footer,
  children,
}: {
  readonly id: string;
  readonly name: string;
  readonly page: "overview" | "configuration" | "connection";
  readonly problem: string | null;
  readonly onRetry: () => void;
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
      location={{ title: `Settings / Hosts / ${name}${page === "overview" ? "" : ` / ${items.find((item) => item.key === page)!.label}`}`, subtitle: `${name} · Host management` }}
      leave={{ label: "Back to Hosts", icon: "back", onPress: () => navigate.replace(paths.hosts) }}
      nav={{
        caption: "Selected Host",
        items: items.map((item) => ({ key: item.key, label: item.label, current: item.key === page, onPress: () => navigate.replace(item.path) })),
        note: "These pages manage this Host only.",
      }}
      footer={footer}
      banner={
        problem === null ? undefined : (
          <Panel>
            <FactCard fact={{ caption: "Management target", title: `Couldn't manage ${name} from Settings`, lines: [problem, "Nothing below is read from it until it is chosen."], tone: "failed" }} />
            <ButtonRow>
              <Button label="Try again" onPress={onRetry} primary />
            </ButtonRow>
          </Panel>
        )
      }
    >
      {children}
    </Shell>
  );
}
