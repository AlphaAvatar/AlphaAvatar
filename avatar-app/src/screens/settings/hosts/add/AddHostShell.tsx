/**
 * Adding a Host's frame: this device as its target, its three steps shown in the navigation column
 * (a tablet or a phone leaves them out): connecting (Connect, Verify & pair, Ready), or getting
 * AlphaAvatar (Prepare, Install, Check).
 *
 * Opened from Settings (Connect another device, Set up a Host, Hosts' Add Host), it is a page of
 * Settings (Figma "Settings / Laptop / Entry flows", D00 5520:6869, O10 5520:7023): its path up
 * through Settings and Hosts (each closes it to that page) and Back to app, which leaves Settings
 * for where it was opened from, as every Settings page does. Opened otherwise (the first use, a
 * link) it keeps the first use's frame and its Close: where Back and Close lead there is still
 * open in the design (5264:18209), so no page is guessed for them.
 */
import type { ReactNode } from "react";

import { paths, useNavigate } from "../../../../components/shell/navigation";
import { Shell, type ShellProps } from "../../../../components/shell/shell";
import { useText } from "../../../../i18n";
import { exitOf } from "../../shells";

type Footer = ShellProps["footer"];

/** Adding a Host: its three steps are shown, not opened (pairing moves through them). `title`:
 * a page under Add a Host (Get AlphaAvatar, an invitation), named in Settings' path after Add
 * Host, which goes up to Add a Host itself (its first page, D00); none: Add a Host itself. `up`:
 * a view of that page's own (how to allow Local Network, Figma KSet), the path going up to the page
 * it was opened from under its own label. */
export function AddHostShell({
  step,
  steps = "connect",
  title,
  onClose,
  up,
  footer,
  banner,
  children,
}: {
  readonly step: 0 | 1 | 2;
  readonly steps?: "connect" | "install";
  readonly title?: string;
  readonly up?: { readonly label: string; readonly onPress: () => void };
  readonly onClose: () => void;
  readonly footer?: Footer;
  readonly banner?: ReactNode;
  readonly children: ReactNode;
}) {
  const navigate = useNavigate();
  const t = useText();
  const a = t.add.shell;
  const own = a[steps];
  const items = own.steps.map((label, index) => ({ key: String(index), label, current: index === step, onPress: null }));
  const nav = { caption: a.caption, items, note: own.note };
  if (navigate.below("onboarding") === "settings") {
    return (
      <Shell
        section="settings"
        location={{ title: title ?? a.title, subtitle: a.subtitle }}
        trail={[
          { label: t.settings.title, onPress: () => navigate.up("onboarding", paths.settings) },
          { label: t.settings.pages.hosts, onPress: () => navigate.up("onboarding", paths.hosts) },
          ...(title === undefined ? [] : [{ label: a.addHost, onPress: () => navigate.replace(paths.welcome) }]),
          ...(up === undefined ? [] : [up]),
        ]}
        exit={exitOf(navigate, t)}
        nav={nav}
        footer={footer}
        banner={banner}
      >
        {children}
      </Shell>
    );
  }
  return (
    <Shell
      section="onboarding"
      location={{ title: a.subtitle, subtitle: a.firstUse }}
      leave={{ label: a.close, context: a.closeContext, icon: "close", onPress: onClose }}
      nav={nav}
      footer={footer}
      banner={banner}
    >
      {children}
    </Shell>
  );
}
