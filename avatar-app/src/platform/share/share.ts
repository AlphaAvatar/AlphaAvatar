/**
 * Handing text on from this page (a browser, the desktop application's App window): copied to the
 * clipboard where the page may write it (a secure context: an HTTPS page, the local entry, the
 * application's own scheme), shared where the browser offers its share sheet. Neither is offered
 * where it cannot be done.
 */
export interface TextOut {
  /** Copy `text`; false when this page may not write the clipboard. */
  readonly copy: ((text: string) => Promise<boolean>) | null;
  /** Offer `text` to the system's share sheet; false when the person dismissed it. */
  readonly share: ((text: string, title: string) => Promise<boolean>) | null;
}

interface PageNavigator {
  readonly clipboard?: { writeText(text: string): Promise<void> };
  share?(data: { readonly text?: string; readonly title?: string }): Promise<void>;
}

export function textOut(): TextOut {
  const page = (globalThis as { navigator?: PageNavigator }).navigator;
  const clipboard = page?.clipboard;
  return {
    copy:
      clipboard === undefined
        ? null
        : async (text) => {
            try {
              await clipboard.writeText(text);
              return true;
            } catch {
              return false;
            }
          },
    share:
      typeof page?.share !== "function"
        ? null
        : async (text, title) => {
            try {
              await page.share!({ text, title });
              return true;
            } catch {
              return false; // Dismissed, or refused: nothing was shared
            }
          },
  };
}
