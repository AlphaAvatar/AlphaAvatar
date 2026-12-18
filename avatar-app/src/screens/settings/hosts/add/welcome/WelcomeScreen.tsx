/**
 * Add a Host (Figma K0 5948:25260; Laptop 5948:25232): the ways to find the other device, in three
 * groups. Nearby: devices on this network (a browser's own page says it cannot look). With an
 * invitation: its code scanned where this App has a code scanner, otherwise why not (Can't scan a
 * code?, the camera page), and the invitation opened or pasted. More options: an address and code
 * entered, the Hosts saved already (once there are some), and getting AlphaAvatar, which the design
 * has no row for and is kept as it works. In the desktop application this computer's Host is
 * connected instead (`../this-computer`). Nothing here acts on a Host.
 */
import { StyleSheet, View } from "react-native";

import { PageHeading } from "../../../../../components/content/blocks";
import { RowGroup, SettingRow, SettingsGroup } from "../../../../../components/controls/settings-rows";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { useText } from "../../../../../i18n";
import { space } from "../../../../../theme";
import { AddHostShell } from "../AddHostShell";

export interface WelcomeScreenProps {
  readonly hasHosts: boolean;
  /** This App has a code scanner here (iOS): scanning an invitation's code is offered; otherwise
   * the row says it cannot be scanned here and opens the camera page, which says why. */
  readonly scans: boolean;
}

export function WelcomeScreen({ hasHosts, scans }: WelcomeScreenProps) {
  const navigate = useNavigate();
  const w = useText().add.welcome;
  // Saved Hosts: up to them when Settings opened this page (closing it there), else Settings
  // opened over it (closing back here).
  const saved = () => (navigate.below("onboarding") === "settings" ? navigate.up("onboarding", paths.hosts) : navigate.go(paths.hosts));
  return (
    <AddHostShell step={0} onClose={() => navigate.close("onboarding", paths.interaction)}>
      <PageHeading title={w.title} lead={w.lead} />
      <View style={styles.groups}>
        <SettingsGroup title={w.nearbyGroup}>
          <RowGroup>
            <SettingRow icon="network" label={w.nearby} detail={w.nearbyDetail} onPress={() => navigate.replace(paths.nearby)} />
          </RowGroup>
        </SettingsGroup>
        <SettingsGroup title={w.invitationGroup}>
          <RowGroup>
            <SettingRow icon="qr-code" label={scans ? w.scan : w.noScan} detail={scans ? w.scanDetail : w.noScanDetail} onPress={() => navigate.replace(paths.scan)} />
            <SettingRow icon="link" label={w.invitation} detail={w.invitationDetail} onPress={() => navigate.replace(paths.pair())} />
          </RowGroup>
        </SettingsGroup>
        <SettingsGroup title={w.moreGroup}>
          <RowGroup>
            <SettingRow icon="server" label={w.manual} detail={w.manualDetail} onPress={() => navigate.replace(paths.pair({}))} />
            {hasHosts ? <SettingRow icon="inbox" label={w.saved} detail={w.savedDetail} onPress={saved} /> : null}
            <SettingRow icon="local" label={w.install} detail={w.installDetail} onPress={() => navigate.replace(paths.install)} />
          </RowGroup>
        </SettingsGroup>
      </View>
    </AddHostShell>
  );
}

const styles = StyleSheet.create({
  groups: { gap: space.lg },
});
