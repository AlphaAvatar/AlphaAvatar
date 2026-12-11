/**
 * Getting started's frame (Figma Settings sidebar scope "Get started"): this device as its target,
 * its three steps shown in the navigation column.
 */
import type { ReactNode } from "react";

import { Shell, type ShellProps } from "../../../../components/shell/shell";

type Footer = ShellProps["footer"];

/** Getting started: its three steps are shown, not opened (pairing moves through them). */
export function AddHostShell({
  step,
  onClose,
  footer,
  banner,
  children,
}: {
  readonly step: 0 | 1 | 2;
  readonly onClose: () => void;
  readonly footer?: Footer;
  readonly banner?: ReactNode;
  readonly children: ReactNode;
}) {
  const items = ["Connect", "Verify & pair", "Ready"].map((label, index) => ({ key: label, label, current: index === step, onPress: null }));
  return (
    <Shell
      section="onboarding"
      location={{ title: "This device", subtitle: "Install, connect and pair" }}
      leave={{ label: "Close Onboarding", context: "Onboarding", icon: "close", onPress: onClose }}
      nav={{ caption: "Get started", items, note: "Connect this App to a Host." }}
      footer={footer}
      banner={banner}
    >
      {children}
    </Shell>
  );
}
