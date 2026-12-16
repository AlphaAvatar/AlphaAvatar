/**
 * Add a Host (Figma D00 2497:14891, its final instance 4516:90781; the phone 4516:95866): the
 * ways to add one, the same in the App on a device and in a browser. An invitation opened or
 * pasted, its code scanned (where this App has a code scanner), getting AlphaAvatar (where a
 * browser served by this computer's Host also authorizes itself), an address and code entered,
 * and the Hosts saved already (once there are some). In the desktop application this computer's
 * Host is connected instead (`../this-computer`). Nothing here acts on a Host.
 */
import { StyleSheet, Text } from "react-native";

import { PageHeading } from "../../../../../components/content/blocks";
import { RowGroup, SettingRow } from "../../../../../components/controls/settings-rows";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { useText } from "../../../../../i18n";
import { colors, space, type } from "../../../../../theme";
import { AddHostShell } from "../AddHostShell";

export interface WelcomeScreenProps {
  readonly hasHosts: boolean;
  /** This App has a code scanner here (iOS): scanning an invitation's code is offered. */
  readonly scans: boolean;
  /** This App can look for Hosts on its network (iOS): they are offered (KD-63). */
  readonly finds: boolean;
}

export function WelcomeScreen({ hasHosts, scans, finds }: WelcomeScreenProps) {
  const navigate = useNavigate();
  const w = useText().add.welcome;
  // Saved Hosts: up to them when Settings opened this page (closing it there), else Settings
  // opened over it (closing back here).
  const saved = () => (navigate.below("onboarding") === "settings" ? navigate.up("onboarding", paths.hosts) : navigate.go(paths.hosts));
  return (
    <AddHostShell step={0} onClose={() => navigate.close("onboarding", paths.interaction)}>
      <PageHeading eyebrow={w.eyebrow} title={w.title} lead={w.lead} />
      <RowGroup>
        <SettingRow label={w.invitation} detail={w.invitationDetail} onPress={() => navigate.replace(paths.pair())} />
        {scans ? <SettingRow label={w.scan} detail={w.scanDetail} onPress={() => navigate.replace(paths.scan)} /> : null}
        {finds ? <SettingRow label={w.nearby} detail={w.nearbyDetail} onPress={() => navigate.replace(paths.nearby)} /> : null}
        <SettingRow label={w.install} detail={w.installDetail} onPress={() => navigate.replace(paths.install)} />
        <SettingRow label={w.manual} detail={w.manualDetail} onPress={() => navigate.replace(paths.pair({}))} />
        {hasHosts ? <SettingRow label={w.saved} detail={w.savedDetail} onPress={saved} /> : null}
      </RowGroup>
      <Text style={styles.note}>{w.note}</Text>
    </AddHostShell>
  );
}

const styles = StyleSheet.create({
  // Figma's grouped rows: one surface, the rows joined by their hairlines.
  note: { ...type.body, color: colors.textSecondary, marginVertical: space.md },
});
