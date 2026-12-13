import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { paths, useNavigate } from "../components/shell/navigation";
import { codeScanner } from "../platform/camera";
import { appFocus, systemSettings } from "../platform/environment";
import { ScanScreen, type ScanAccess } from "../screens/settings/hosts/add/pairing/scan/ScanScreen";

/** Scanning the computer's code (iOS). An invitation read is opened as the system opens a link:
 * this page's place in the flow taken by the pairing page with it (`/pair?…`), only while this
 * page is still shown and the App in front (a late hand-off is dropped). The camera runs while the
 * page is shown and the App active (AppState `active`, `appFocus`: not `inactive`); its access is
 * read again on coming back (from Settings, from the system's own prompt). */
export default function Scan() {
  const navigate = useNavigate();
  const scanner = useMemo(() => codeScanner(), []);
  const settings = useMemo(() => systemSettings(), []);
  const activity = useMemo(() => appFocus(), []);
  const [access, setAccess] = useState<ScanAccess>(scanner === null ? "unavailable" : "checking");
  const [shown, setShown] = useState(false);
  const [inUse, setInUse] = useState(() => activity.active());
  // As they are now, for a hand-off arriving after either changed.
  const now = useRef({ shown: false, inUse: activity.active() });

  useFocusEffect(
    useCallback(() => {
      now.current.shown = true;
      setShown(true);
      return () => {
        now.current.shown = false;
        setShown(false);
      };
    }, []),
  );
  useEffect(
    () =>
      activity.subscribe((active) => {
        now.current.inUse = active;
        setInUse(active);
      }),
    [activity],
  );
  useEffect(
    () => () => {
      now.current.shown = false; // Gone
    },
    [],
  );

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
      onCheck={scanner === null ? null : read}
      onInvitation={(text) => {
        if (!now.current.shown || !now.current.inUse) return false;
        navigate.replace(`/pair?${text.slice(text.indexOf("?") + 1)}`);
        return true;
      }}
      onOpenInvitation={() => navigate.replace(paths.pair())}
      onManual={() => navigate.replace(paths.pair({}))}
      onCancel={() => navigate.replace(paths.welcome)}
      onClose={() => navigate.close("onboarding", paths.interaction)}
    />
  );
}
