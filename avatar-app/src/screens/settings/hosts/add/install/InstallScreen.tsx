/**
 * Getting AlphaAvatar (Figma O10 4485:10557, its final instance 4516:90844; O11 4485:10623 for a
 * phone): where to install it, the downloads (the quick start, which carries every command), and
 * what to do once it is installed. The App installs nothing, runs no command and starts nothing;
 * no command is shown here. On a computer: this computer (the desktop application includes the
 * Host; a browser this computer's Host serves authorizes itself here), or another device (its
 * download page shared, an invitation opened). On a phone: a computer is the Host.
 */
import { useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";

import { Body, PageHeading } from "../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../components/controls/inputs";
import { ChoiceGroup, ChoiceRow, SettingRow } from "../../../../../components/controls/settings-rows";
import { paths, useNavigate } from "../../../../../components/shell/navigation";
import { useText } from "../../../../../i18n";
import type { ClientProfile } from "../../../../../services/runtime";
import { colors, radius, space, type } from "../../../../../theme";
import { AddHostShell } from "../AddHostShell";

export const QUICK_START = "https://docs.alphaavatar.io/get-started/quickstart";

export interface InstallScreenProps {
  readonly client: ClientProfile["kind"];
  /** This page is served by a Host on this same computer (a browser): ask it as this computer's
   * first device, without a code (O10 "AlphaAvatar already installed" → O12). */
  readonly onAuthorizeHere?: () => void;
  /** The system's share sheet, where the platform has one: a sheet dismissed by the person is no
   * failure; one that could not open is said so, the link shown to copy by hand. */
  readonly share: ((text: string, title: string) => Promise<"shared" | "not_shared" | "failed">) | null;
}

export function InstallScreen({ client, onAuthorizeHere, share }: InstallScreenProps) {
  const navigate = useNavigate();
  const i = useText().add.install;
  const [where, setWhere] = useState<"here" | "other">("here");
  const [shareFailed, setShareFailed] = useState(false);
  const downloads = () => void Linking.openURL(QUICK_START).catch(() => undefined);
  const invitation: ButtonProps = { label: i.openInvitation, onPress: () => navigate.replace(paths.pair()), primary: true };
  const shared: ButtonProps[] = share === null ? [{ label: i.downloads, onPress: downloads }] : [{ label: i.shareLink, onPress: () => void share(QUICK_START, i.shareTitle).then((done) => setShareFailed(done === "failed")) }];
  const phone = client === "mobile";
  const here = !phone && where === "here";

  return (
    <AddHostShell
      step={0}
      steps="install"
      title={phone ? i.phone.title : i.title}
      onClose={() => navigate.close("onboarding", paths.interaction)}
      footer={{
        actions: here ? [{ label: i.downloads, onPress: downloads }, ...(onAuthorizeHere === undefined ? [] : [{ label: i.authorize, onPress: onAuthorizeHere, primary: true }])] : [...shared, invitation],
      }}
    >
      {phone ? <PageHeading eyebrow={i.phone.eyebrow} title={i.phone.title} lead={i.phone.lead} /> : <PageHeading title={i.title} lead={i.lead} />}
      {phone ? null : (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.heading}>
            {i.where}
          </Text>
          <ChoiceGroup label={i.where}>
            <ChoiceRow label={i.here} chosen={where === "here"} onPress={() => setWhere("here")} />
            <ChoiceRow label={i.other} chosen={where === "other"} onPress={() => setWhere("other")} />
          </ChoiceGroup>
          <Text style={styles.note}>{where === "here" ? i.hereLead : i.otherLead}</Text>
        </View>
      )}
      <View style={styles.rows}>
        {here ? (
          <>
            <SettingRow label={i.install} detail={i.installDetail} />
            <SettingRow label={i.installed} detail={onAuthorizeHere === undefined ? i.installedDetail : i.authorizeDetail} />
          </>
        ) : (
          <>
            <SettingRow label={i.send} detail={i.sendDetail} />
            <SettingRow label={i.available} detail={i.availableDetail} />
          </>
        )}
      </View>
      {phone ? null : <Text style={styles.note}>{i.note}</Text>}
      {shareFailed ? (
        <View style={styles.section} accessibilityLiveRegion="polite">
          <Text style={styles.note}>{i.shareFailed}</Text>
          <Body code>{QUICK_START}</Body>
        </View>
      ) : null}
    </AddHostShell>
  );
}

const styles = StyleSheet.create({
  section: { gap: space.xs, marginBottom: space.md },
  heading: { ...type.reading, color: colors.text },
  // Figma's grouped rows: one surface, the rows joined by their hairlines.
  rows: { backgroundColor: colors.choice, borderRadius: radius.md, overflow: "hidden" },
  note: { ...type.body, color: colors.textSecondary, marginVertical: space.md },
});
