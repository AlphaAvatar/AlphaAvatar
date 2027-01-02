/**
 * This computer's Host's Devices & access, as the App's window reaches it: managed in the
 * desktop application's own window (where the system verifies whoever is at this computer), so
 * this page asks the application to open it and says what the application answered: opening
 * (asked, not answered yet), open, not opened (nothing changed: asked again as the person asks),
 * or no application here to ask (a browser, iOS: said plainly, nothing to change from here).
 * Nothing moves on before the application answers, nor by itself once it has. In every state the
 * Host's pages stay as they are, Devices & access the one shown (its item asks again), and Back
 * returns to the page it was opened from (`backTo`), as it was. An answer arriving after the page
 * is left is said nowhere and moves nothing. Its remote access (`remote`) is read and changed in
 * that same window, by whoever is verified there.
 */
import { useCallback, useEffect, useState } from "react";

import { Body, PageHeading, Stack } from "../../../../../../components/content/blocks";
import type { ButtonProps } from "../../../../../../components/controls/inputs";
import { backTo, useNavigate } from "../../../../../../components/shell/navigation";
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
  /** Back to the page it was opened from. */
  readonly onBack: () => void;
  /** Opened for its remote access (said so), else for Devices & access. */
  readonly remote?: boolean;
}

export function LocalAccessScreen({ entry, problem, onRetry, ask, onBack, remote = false }: LocalAccessProps) {
  const l = useText().access.local;
  const host = entry.name;
  const [step, setStep] = useState<LocalAccessOpened | "opening">("opening");
  // Asked as the page is shown, once: answered, said as answered (a page left says nothing more,
  // and no answer moves anything).
  useEffect(() => {
    let shown = true;
    void ask().then((answered) => shown && setStep(answered));
    return () => {
      shown = false;
    };
  }, [ask]);
  const again = (): Promise<void> => {
    if (step === "opening") return Promise.resolve(); // Asked already, not answered yet
    setStep("opening");
    return ask().then(setStep);
  };
  const back: ButtonProps = { label: l.back, onPress: onBack };
  const shown = (() => {
    switch (step) {
      case "opening":
        return { title: l.title, lead: l.opening(host), activity: "run" as const, footer: { status: l.openingStatus, actions: [back] } };
      case "opened":
        return { title: l.openedTitle, lead: l.openedLead(host), footer: { actions: [{ label: l.openAgain, onPress: again }, back] } };
      case "failed":
        return { title: l.failedTitle, lead: l.failedLead(host), activity: "failed" as const, footer: { actions: [{ label: l.tryAgain, onPress: again, primary: true }, back] } };
      case "unavailable":
        return { title: l.unavailableTitle, lead: l.unavailableLead(host), footer: { actions: [back] } };
    }
  })();
  return (
    <HostShell entry={entry} page="access" problem={problem} onRetry={onRetry} onDevicesAndAccess={() => void again()} footer={shown.footer}>
      <Stack>
        <PageHeading title={shown.title} lead={shown.lead} activity={"activity" in shown ? shown.activity : undefined} />
        {remote && step !== "unavailable" ? <Body>{l.remoteNote}</Body> : null}
      </Stack>
    </HostShell>
  );
}

/** The page over the App's services: the application asked through this computer's Host link,
 * Back to the page it was opened from (`from`; else the Host's Overview), as it was (`remote`:
 * opened for its remote access). */
export function LocalAccess({ entry, problem, onRetry, from, remote = false }: { readonly entry: HostEntry; readonly problem: string | null; readonly onRetry: () => void; readonly from?: string; readonly remote?: boolean }) {
  const { localHost } = useServices();
  const navigate = useNavigate();
  const ask = useCallback(() => localHost.devicesAndAccess(), [localHost]);
  return <LocalAccessScreen entry={entry} problem={problem} onRetry={onRetry} ask={ask} onBack={() => navigate.replace(backTo(entry.id, from))} remote={remote} />;
}
