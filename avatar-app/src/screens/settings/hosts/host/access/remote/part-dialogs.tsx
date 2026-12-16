/**
 * What is asked before a way in is switched (KD-63; pending the new design's review): what the
 * Host then does, and, turning one off, what it closes. Shared by a remote Host's Remote access
 * page and this computer's Host in its application's own window.
 */
import { Body } from "../../../../../../components/content/blocks";
import { Dialog } from "../../../../../../components/controls/dialog";
import type { Messages } from "../../../../../../i18n";
import type { AccessPart } from "../../../../../../services/access/held-changes";
import type { PartDialog } from "./parts";

export function PartDialogs({
  r,
  host,
  asked,
  which,
  onCancel,
  onConfirm,
}: {
  readonly r: Messages["remote"];
  readonly host: string;
  /** The dialog shown, if any. */
  readonly asked: PartDialog | null;
  readonly which: readonly AccessPart[];
  readonly onCancel: () => void;
  readonly onConfirm: (what: AccessPart, on: boolean) => void;
}) {
  return (
    <>
      {which.flatMap((what) =>
        [true, false].map((on) => {
          const key: PartDialog = `${what}${on ? "On" : "Off"}`;
          const text = r.partDialog[key];
          return (
            <Dialog
              key={key}
              visible={asked === key}
              title={text.title}
              lead={text.lead(host)}
              onCancel={{ label: r.partDialog.cancel, onPress: onCancel }}
              actions={[{ label: text.confirm, onPress: () => onConfirm(what, on), ...(on ? { primary: true } : { danger: "confirm" as const }) }]}
            >
              <Body>{text.line}</Body>
            </Dialog>
          );
        }),
      )}
    </>
  );
}
