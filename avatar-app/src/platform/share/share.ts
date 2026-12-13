/**
 * Handing text on from this page (a browser, the desktop application's App window): copied to the
 * clipboard where the page may write it (a secure context: an HTTPS page, the local entry, the
 * application's own scheme), shared where the browser offers its share sheet. Neither is offered
 * where it cannot be done.
 */
/** Whether the text reached the clipboard: an API offered may still refuse (no permission, the
 * page not focused). */
export type Copied = "copied" | "failed";
/** Whether it was shared, the sheet dismissed by the person (nothing to say), or sharing failed. */
export type Shared = "shared" | "dismissed" | "failed";

export interface TextOut {
  readonly copy: ((text: string) => Promise<Copied>) | null;
  readonly share: ((text: string, title: string) => Promise<Shared>) | null;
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
              return "copied";
            } catch {
              return "failed";
            }
          },
    share:
      typeof page?.share !== "function"
        ? null
        : async (text, title) => {
            try {
              await page.share!({ text, title });
              return "shared";
            } catch (error) {
              // Dismissed by the person (AbortError) is no failure; anything else is.
              return (error as { name?: string } | null)?.name === "AbortError" ? "dismissed" : "failed";
            }
          },
  };
}
