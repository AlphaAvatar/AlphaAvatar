/** The origin this page was served from: what the Web's storage is kept under, and where a Host's
 * local entry may be (`http://127.0.0.1:<port>`); null where the page has none. */
export function pageOrigin(): string | null {
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
  return typeof origin === "string" && /^https?:\/\//.test(origin) ? origin : null;
}
