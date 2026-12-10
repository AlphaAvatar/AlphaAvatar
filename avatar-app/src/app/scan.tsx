import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";

import { paths, useNavigate } from "../components/shell/navigation";
import { codeScanner } from "../platform/camera";
import { appActivity, systemSettings } from "../platform/environment";
import { ScanScreen, type ScanAccess } from "../screens/settings/hosts/add/pairing/scan/ScanScreen";

/** Scanning the computer's code (iOS). An invitation read is opened as the system opens a link:
 * this page's place in the flow taken by the pairing page with it (`/pair?…`). The camera runs
 * while the page is shown and the App in use; its access is read again on coming back (from
 * Settings, from the system's own prompt). */
export default function Scan() {
  const navigate = useNavigate();
  const scanner = useMemo(() => codeScanner(), []);
  const settings = useMemo(() => systemSettings(), []);
  const activity = useMemo(() => appActivity(), []);
  const [access, setAccess] = useState<ScanAccess>(scanner === null ? "unavailable" : "checking");
  const [shown, setShown] = useState(false);
  const [inUse, setInUse] = useState(() => activity.active());

  useFocusEffect(
    useCallback(() => {
      setShown(true);
      return () => setShown(false);
    }, []),
  );
  useEffect(() => activity.subscribe(setInUse), [activity]);

  const read = useCallback(() => {
    if (scanner !== null) void scanner.access().then(setAccess);
  }, [scanner]);
  // Read when shown, and again on coming back into use (Settings changed, a prompt answered).
  useEffect(() => {
    if (shown && inUse) read();
  }, [inUse, read, shown]);
  useEffect(() => settings?.returned(read), [read, settings]);

  return (
    <ScanScreen
      access={access}
      Preview={scanner?.Preview ?? null}
      active={shown && inUse}
      onAsk={() => {
        if (scanner !== null) void scanner.ask().then(setAccess);
      }}
      onSettings={settings === null ? null : () => void settings.open()}
      onInvitation={(text) => navigate.replace(`/pair?${text.slice(text.indexOf("?") + 1)}`)}
      onOpenInvitation={() => navigate.replace(paths.pair())}
      onManual={() => navigate.replace(paths.pair({}))}
      onClose={() => navigate.close("onboarding", paths.interaction)}
    />
  );
}
