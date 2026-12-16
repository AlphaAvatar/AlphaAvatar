/**
 * Hosts on this network (KD-63, log §116; pending the new design's review): what this device's
 * network announces, each a candidate to pair with by hand. Choosing one opens pairing with its
 * address filled in: its code is entered and its identity compared there, its owner approves.
 * Being found here proves and grants nothing. A Host whose address could not be found (the
 * platform's bounded tries gave up) says so, and Find again tries every one again without
 * leaving the page. Laid out as Add a Host's other pages are, with the shared rows and notices.
 */
import { StyleSheet, View } from "react-native";

import { Body, Notice, PageHeading } from "../../../../../components/content/blocks";
import { Button } from "../../../../../components/controls/inputs";
import { RowGroup, SettingRow } from "../../../../../components/controls/settings-rows";
import { useText } from "../../../../../i18n";
import type { NearbyState } from "../../../../../services/hosts/nearby";
import { space } from "../../../../../theme";
import { AddHostShell } from "../AddHostShell";

export interface NearbyScreenProps {
  readonly state: NearbyState;
  /** The name of a saved Host, by its entry. */
  readonly savedName: (entryId: string) => string | null;
  /** Pair with the Host found at `address`. */
  readonly onChoose: (address: string) => void;
  /** Look again: the browse begun again, every address tried again. */
  readonly onRetry: () => void;
  /** The system's settings (its Local Network switch); null where there are none to open. */
  readonly onSettings: (() => void) | null;
  readonly onInvitation: () => void;
  readonly onManual: () => void;
  readonly onClose: () => void;
}

export function NearbyScreen({ state, savedName, onChoose, onRetry, onSettings, onInvitation, onManual, onClose }: NearbyScreenProps) {
  const n = useText().add.nearby;
  const found = state.step === "browsing" ? state.found : [];
  const unresolved = found.some((host) => host.resolution === "failed");
  return (
    <AddHostShell step={0} onClose={onClose}>
      <PageHeading eyebrow={n.eyebrow} title={n.title} lead={n.lead} />
      <View style={styles.blocks}>
        {state.step === "unsupported" ? <Notice>{n.unsupported}</Notice> : null}
        {state.step === "blocked" ? <Notice>{n.blocked}</Notice> : null}
        {state.step === "blocked" && onSettings !== null ? <Button label={n.openSettings} onPress={onSettings} primary /> : null}
        {state.step === "failed" ? <Notice>{n.failed(state.problem)}</Notice> : null}
        {state.step === "failed" ? <Button label={n.retry} onPress={onRetry} primary /> : null}
        {state.step === "browsing" && found.length === 0 ? <Body>{`${n.looking} ${n.noneHint}`}</Body> : null}
        {found.length > 0 ? (
          <RowGroup>
            {found.map((host) => {
              const saved = host.saved === null ? null : savedName(host.saved);
              const where = host.address ?? (host.resolution === "failed" ? n.unresolved : n.resolving);
              const detail = [where, ...(saved === null ? [] : [n.saved(saved)])].join(" · ");
              const address = host.address;
              return <SettingRow key={`${host.name}:${address ?? ""}`} label={host.name} detail={detail} onPress={address === null ? undefined : () => onChoose(address)} />;
            })}
          </RowGroup>
        ) : null}
        {unresolved ? <Notice>{n.unresolvedHint}</Notice> : null}
        {unresolved ? <Button label={n.retry} onPress={onRetry} /> : null}
        {found.length > 0 ? <Body>{n.candidate}</Body> : null}
        <RowGroup>
          <SettingRow label={n.invitation} onPress={onInvitation} />
          <SettingRow label={n.manual} onPress={onManual} />
        </RowGroup>
      </View>
    </AddHostShell>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: space.md },
});
