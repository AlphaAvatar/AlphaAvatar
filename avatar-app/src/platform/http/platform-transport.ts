import { fetchTransport } from "./fetch";
import type { HttpTransport } from "./types";

/** The Web's Host transport: the browser's fetch, which never follows a redirect. */
export function platformTransport(): HttpTransport | null {
  return fetchTransport();
}
