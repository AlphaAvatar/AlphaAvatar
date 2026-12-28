/**
 * Devices on this network (KD-63; Figma K1 5948:25261, K2 25262, K5 25265, KSet 5989:36621, K6
 * 5948:25266, KB 5989:36431): what this device's network announces, each a candidate to pair with
 * by hand. Looking, nothing found yet: the search goes on (it has no end of its own, so no "none
 * found" is said). Found: each by its saved name, otherwise by its address (the announced name
 * only while its address is being found); choosing one opens pairing with its address filled in,
 * where its code is entered and its identity checked, its owner approving. A Host whose address
 * could not be found says so, and Search again tries every one again without leaving the page.
 * Local Network access off says how to allow it, a view of the page's own (Check again looks
 * again; Open Settings where this App can open them); a search that could not run is tried again;
 * a browser, which cannot look, offers an invitation. The other ways in stay on every state.
 * Being found proves and grants nothing.
 */
import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { ButtonColumn, PageHeading } from "../../../../../components/content/blocks";
import { Button } from "../../../../../components/controls/inputs";
import { InfoRow, RowGroup, SettingRow, SettingsGroup } from "../../../../../components/controls/settings-rows";
import { useText } from "../../../../../i18n";
import type { NearbyState } from "../../../../../services/hosts/add/nearby/nearby";
import { space } from "../../../../../theme";
import { AddHostShell } from "../AddHostShell";

export interface NearbyScreenProps {
  readonly state: NearbyState;
  /** The name of a saved Host, by its entry. */
  readonly savedName: (entryId: string) => string | null;
  /** Pair with the Host found at `address`; `saved`, the saved Host whose ID it announced (a hint). */
  readonly onChoose: (address: string, saved: string | null) => void;
  /** Look again: the browse begun again, every address tried again. */
  readonly onRetry: () => void;
  /** The system's settings (its Local Network switch); null where there are none to open. */
  readonly onSettings: (() => void) | null;
  /** Where Local Network access is allowed: an iPhone's Settings, or a Mac's System Settings. */
  readonly system: "phone" | "mac";
  readonly onInvitation: () => void;
  readonly onManual: () => void;
  /** The saved Hosts; null with none saved. */
  readonly onSaved: (() => void) | null;
  readonly onClose: () => void;
}

export function NearbyScreen({ state, savedName, onChoose, onRetry, onSettings, system, onInvitation, onManual, onSaved, onClose }: NearbyScreenProps) {
  const n = useText().add.nearby;
  // How to allow Local Network access: a view of the blocked page's own.
  const [allowing, setAllowing] = useState(false);
  const found = state.step === "browsing" ? state.found : [];

  const manual = <SettingRow icon="server" label={n.manual} detail={n.manualDetail} onPress={onManual} />;
  const invitation = (detail: string) => <SettingRow icon="link" label={n.invitation} detail={detail} onPress={onInvitation} />;
  const saved = (detail: string) => (onSaved === null ? null : <SettingRow icon="inbox" label={n.saved} detail={detail} onPress={onSaved} />);
  const page = (title: string, lead: string, content: ReactNode, up?: { readonly label: string; readonly onPress: () => void }) => (
    <AddHostShell step={0} title={title} up={up} onClose={onClose}>
      <PageHeading title={title} lead={lead} />
      <View style={styles.blocks}>{content}</View>
    </AddHostShell>
  );

  if (state.step === "unsupported") {
    const b = n.browser;
    return page(
      b.title,
      b.lead,
      <>
        <ButtonColumn>
          <Button label={b.open} onPress={onInvitation} primary />
        </ButtonColumn>
        <RowGroup>
          {manual}
          {saved(b.savedDetail)}
        </RowGroup>
      </>,
    );
  }

  if (state.step === "blocked" && allowing) {
    const a = n.allow;
    return page(
      a.title,
      system === "phone" ? a.leadPhone : a.leadMac,
      <>
        <RowGroup>
          <InfoRow label={a.caption} value={a.value} lines={[a.line]} />
        </RowGroup>
        <ButtonColumn>
          <Button
            label={a.check}
            onPress={() => {
              setAllowing(false);
              onRetry();
            }}
            primary
          />
          {onSettings !== null ? <Button label={a.openSettings} onPress={onSettings} /> : null}
        </ButtonColumn>
      </>,
      { label: n.back, onPress: () => setAllowing(false) },
    );
  }

  if (state.step === "blocked") {
    const b = n.blocked;
    return page(
      b.title,
      b.lead,
      <>
        <ButtonColumn>
          <Button label={b.how} onPress={() => setAllowing(true)} primary />
        </ButtonColumn>
        <RowGroup>
          {invitation(b.invitationDetail)}
          {manual}
        </RowGroup>
      </>,
    );
  }

  if (state.step === "failed") {
    const f = n.failed;
    return page(
      f.title,
      f.lead(state.problem),
      <>
        <ButtonColumn>
          <Button label={f.retry} onPress={onRetry} primary />
        </ButtonColumn>
        <RowGroup>
          {saved(f.savedDetail)}
          {invitation(f.invitationDetail)}
          {manual}
        </RowGroup>
      </>,
    );
  }

  if (found.length === 0) {
    const l = n.looking;
    return page(
      l.title,
      l.lead,
      <>
        <ButtonColumn>
          <Button label={l.searching} busy={l.searching} onPress={() => undefined} />
        </ButtonColumn>
        <RowGroup>
          {invitation(l.invitationDetail)}
          {manual}
        </RowGroup>
      </>,
    );
  }

  const f = n.found;
  return page(
    f.title,
    f.lead,
    <>
      <SettingsGroup title={f.group}>
        <RowGroup>
          {found.map((host) => {
            const name = host.saved === null ? null : savedName(host.saved);
            const address = host.address;
            // Its saved name, otherwise its address; the announced name only while that is found.
            const label = name ?? address ?? host.name;
            const detail = address === null ? (host.resolution === "failed" ? f.unresolved : f.resolving) : name === null ? f.unchecked : f.saved(address);
            return <SettingRow key={`${host.name}:${address ?? ""}`} icon={name === null ? "local" : "server"} label={label} detail={detail} onPress={address === null ? undefined : () => onChoose(address, host.saved)} />;
          })}
        </RowGroup>
      </SettingsGroup>
      <SettingsGroup title={f.others}>
        <RowGroup>
          {invitation(f.invitationDetail)}
          {manual}
        </RowGroup>
      </SettingsGroup>
      <ButtonColumn>
        <Button label={f.again} onPress={onRetry} />
      </ButtonColumn>
    </>,
  );
}

const styles = StyleSheet.create({
  blocks: { gap: space.lg },
});
