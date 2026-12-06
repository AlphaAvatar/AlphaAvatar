/** A native App is no page: it has no origin, and no Host's local entry serves it. */
export function pageOrigin(): string | null {
  return null;
}
