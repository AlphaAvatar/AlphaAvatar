import type { CodeScanner } from "./types";

/** No scanning in the App here (a browser): an invitation is opened, pasted or entered. */
export function codeScanner(): CodeScanner | null {
  return null;
}
