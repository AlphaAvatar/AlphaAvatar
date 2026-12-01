/** A Host address that cannot be used: not http(s), with a user name or password, a query or a
 * fragment. */
export class HostAddressError extends Error {
  override readonly name = "HostAddressError";
}

// scheme://authority[/path], the authority without user information.
const BASE_URL = /^(https?):\/\/([^/?#@\s]+)(\/[^?#\s]*)?$/i;

/** A Host address as the App keeps and calls it: lowercase scheme, no trailing slash. Refuses
 * what `HostAddressError` describes. */
export function normalizeHostAddress(value: string): string {
  const found = BASE_URL.exec(value.trim());
  if (found === null) {
    throw new HostAddressError(
      "A Host address is an http:// or https:// URL without a user name, query or fragment",
    );
  }

  const [, scheme = "", authority = "", path = ""] = found;
  return `${scheme.toLowerCase()}://${authority}${path.replace(/\/+$/, "")}`;
}
