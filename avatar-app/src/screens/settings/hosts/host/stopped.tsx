/**
 * A request the Host refused as it stopped or restarted (`host_stopping`), said on the page it was
 * asked from, the same on every page (HStopping, reconnecting, HReturn): nothing of it started and
 * what the person chose is kept. Reconnecting waits for a check of the Host that ends after they
 * asked (`useReconnect`): an earlier result never stands for it. Only once that check verified the
 * same Host is the request reviewed again, on its own page (`onReview`), where the person confirms
 * it anew; nothing is ever sent again on its own.
 */
import { StyleSheet, View } from "react-native";

import { ButtonRow, FactCard } from "../../../../components/content/blocks";
import { Button, type ButtonProps } from "../../../../components/controls/inputs";
import { useLayout } from "../../../../components/shell/layout";
import type { Messages } from "../../../../i18n";
import type { Reconnected } from "../../../../services/react";
import { space } from "../../../../theme";

export interface StoppedPage {
  readonly title: string;
  readonly lines: readonly string[];
  readonly actions: readonly ButtonProps[];
}

/** What the page shows of the refused request, at `step` of reconnecting (HStopping, HConnecting,
 * HReconnectFail, HReturn). `request`: what was asked (“Check Studio”); `kept`: what stays as it
 * was; `next`: what reviewing it does; `review`: its button, back to where it is confirmed again;
 * `back`: the way out once reconnected (Back to setup on Setup's pages). */
export function stoppedPage(
  step: "idle" | Reconnected,
  {
    host,
    request,
    kept,
    next,
    review,
    back,
    onReconnect,
    onBack,
    onReview,
    onLater,
    t,
  }: {
    readonly host: string;
    readonly request: string;
    readonly kept: string;
    readonly next: string;
    readonly review?: string;
    readonly back?: string;
    readonly onReconnect: () => void;
    /** From waiting for the new check back to the refusal. */
    readonly onBack: () => void;
    readonly onReview: () => void;
    readonly onLater: () => void;
    readonly t: Messages["stopping"];
  },
): StoppedPage {
  const later: ButtonProps = { label: t.later, onPress: onLater };
  if (step === "waiting") return { title: t.waitingTitle(host), lines: t.waitingLines(request), actions: [{ label: t.back, onPress: onBack }, later] };
  if (step === "returned") return { title: t.returnedTitle(host), lines: t.returnedLines(host, request, next), actions: [{ label: review ?? t.reviewRequest, primary: true, onPress: onReview }, { label: back ?? t.later, onPress: onLater }] };
  if (step === "failed") return { title: t.failedTitle, lines: t.failedLines(host, request), actions: [{ label: t.reconnect, primary: true, onPress: onReconnect }, later] };
  return { title: t.title, lines: t.lines(request, kept), actions: [{ label: t.reconnect, primary: true, onPress: onReconnect }, later] };
}

/** The same, on a page that shows its actions under the card rather than in its footer. */
export function StoppedCard({ caption, shown }: { readonly caption: string; readonly shown: StoppedPage }) {
  const { compact } = useLayout();
  return (
    <View style={styles.stack}>
      <FactCard outlined fact={{ caption, title: shown.title, lines: [...shown.lines] }} />
      <ButtonRow>
        {shown.actions.map((action) => (
          <Button key={action.label} label={action.label} primary={action.primary} wide={compact} onPress={action.onPress} />
        ))}
      </ButtonRow>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.lg },
});
