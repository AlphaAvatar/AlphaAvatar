/**
 * Settings (Figma S00 3372:3502): this App's pages (its preferences, the Hosts saved here), apart
 * from any Host's, and getting started: connecting a Host (Add a Host) or setting one up (Get
 * AlphaAvatar), each a navigation row of its group. Updates, and the App's version with them,
 * come with the page that implements them.
 */
import { StyleSheet, View } from "react-native";

import { PageHeading } from "../../../components/content/blocks";
import {
  RowGroup,
  SettingRow,
  SettingsGroup,
} from "../../../components/controls/settings-rows";
import { paths, useNavigate } from "../../../components/shell/navigation";
import { useText } from "../../../i18n";
import { space } from "../../../theme";
import { AppSettingsShell } from "../shells";

export function SettingsScreen() {
  const navigate = useNavigate();
  const t = useText().settings;
  const o = t.overview;
  return (
    <AppSettingsShell page="overview">
      <PageHeading title={t.title} lead={o.lead} />
      <View style={styles.groups}>
        <SettingsGroup title={o.appAndHosts}>
          <RowGroup>
            <SettingRow
              label={t.pages.preferences}
              detail={o.preferencesDetail}
              onPress={() => navigate.replace(paths.preferences)}
            />
            <SettingRow
              label={t.pages.hosts}
              detail={o.hostsDetail}
              onPress={() => navigate.replace(paths.hosts)}
            />
          </RowGroup>
        </SettingsGroup>
        <SettingsGroup title={o.getStarted}>
          <RowGroup>
            <SettingRow
              label={o.connect}
              detail={o.connectDetail}
              onPress={() => navigate.go(paths.welcome)}
            />
            <SettingRow
              label={o.setUp}
              detail={o.setUpDetail}
              onPress={() => navigate.go(paths.install)}
            />
          </RowGroup>
        </SettingsGroup>
      </View>
    </AppSettingsShell>
  );
}

const styles = StyleSheet.create({
  // Its groups apart, as the design spaces them (S00).
  groups: { gap: space.md },
});
