/**
 * This computer's Host's Devices & access, as the App's window reaches it: managed in the
 * desktop application's own window (where the system verifies whoever is at this computer), so
 * this page asks the application to open it and says what the application answered: opening
 * (asked, not answered yet), open, not opened (nothing changed: asked again as the person asks,
 * or back to the Host's Overview), or no application here to ask (a browser, iOS: said plainly,
 * nothing to change from here). Nothing moves on before the application answers. Its remote access
 * (`remote`) is read and changed in that same window, by whoever is verified there.
 */
import { useCallback, useEffect, useState } from "react";

import { Body, PageHeading, Stack } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { paths, useNavigate } from "../../../../../../components/shell/navigation";
import { useText } from "../../../../../../i18n";
import type { LocalAccessOpened } from "../../../../../../services/hosts/add/this-computer/local-host";
import type { HostEntry } from "../../../../../../services/hosts/host-registry";
import { useServices } from "../../../../../../services/react";
import { HostShell } from "../../../../shells";

export interface LocalAccessProps {
  readonly entry: HostEntry;
  readonly problem: string | null;
  readonly onRetry: () => void;
  /** Ask the application to open Devices & access, answered as it did. */
  readonly ask: () => Promise<LocalAccessOpened>;
  /** The Host's Overview. */
  readonly onOverview: () => void;
  /** Opened for its remote access (said so), else for Devices & access. */
  readonly remote?: boolean;
}

export function LocalAccessScreen({ entry, problem, onRetry, ask, onOverview, remote = false }: LocalAccessProps) {
  const l = useText().access.local;
  const host = entry.name;
  const [step, setStep] = useState<LocalAccessOpened | "opening">("opening");
  // Asked as the page is shown, once: answered, said as answered (a page left says nothing more).
  useEffect(() => {
    let shown = true;
    void ask().then((answered) => shown && setStep(answered));
    return () => {
      shown = false;
    };
  }, [ask]);
  const again = (): Promise<void> => {
    setStep("opening");
    return ask().then(setStep);
  };
  const overview: ButtonProps = { label: l.overview, onPress: onOverview };
  const shown = (() => {
    switch (step) {
      case "opening":
        return { title: l.title, lead: l.opening(host), activity: "run" as const, footer: { status: l.openingStatus, actions: [] } };
      case "opened":
        return { title: l.openedTitle, lead: l.openedLead(host), footer: { actions: [{ label: l.openAgain, onPress: again }] } };
      case "failed":
        return { title: l.failedTitle, lead: l.failedLead(host), activity: "failed" as const, footer: { actions: [{ label: l.tryAgain, onPress: again, primary: true }, overview] } };
      case "unavailable":
        return { title: l.unavailableTitle, lead: l.unavailableLead(host), footer: { actions: [overview] } };
    }
  })();
  return (
    <HostShell entry={entry} page="access" problem={problem} onRetry={onRetry} footer={shown.footer}>
      <Stack>
        <PageHeading title={shown.title} lead={shown.lead} activity={"activity" in shown ? shown.activity : undefined} />
        {remote && step !== "unavailable" ? <Body>{l.remoteNote}</Body> : null}
      </Stack>
    </HostShell>
  );
}

/** The page over the App's services: the application asked through this computer's Host link, the
 * way back the Host's Overview (`remote`: opened for its remote access). */
export function LocalAccess({ entry, problem, onRetry, remote = false }: { readonly entry: HostEntry; readonly problem: string | null; readonly onRetry: () => void; readonly remote?: boolean }) {
  const { localHost } = useServices();
  const navigate = useNavigate();
  const ask = useCallback(() => localHost.devicesAndAccess(), [localHost]);
  return <LocalAccessScreen entry={entry} problem={problem} onRetry={onRetry} ask={ask} onOverview={() => navigate.replace(paths.host(entry.id))} remote={remote} />;
}
