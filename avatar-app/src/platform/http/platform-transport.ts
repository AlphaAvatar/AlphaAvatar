import { fetchTransport } from "./fetch";
import type { OwnedTransport } from "./types";

/** The Web's Host transport: the browser's fetch, which never follows a redirect. */
export function platformTransport(): OwnedTransport | null {
  return fetchTransport();
}
