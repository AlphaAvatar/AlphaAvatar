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

/** A relay service's route to a Host (`https://<service>/v1/hosts/<host_id>`, as the Host's
 * signed document lists it while linked to that service): the service, the Host's host_id, and
 * how the route is reached. A request over it goes to the service as an HTTPS proxy, by HTTP
 * CONNECT to `tunnel` (`<host_id>.relay.invalid:443`), and from there end to end over TLS to the
 * Host's own key, as on any route: the service sees no content, and is no source of identity. */
export interface RelayRoute {
  readonly service: string;
  readonly hostId: string;
  readonly host: string;
  readonly port: number;
  readonly tunnel: string;
}

const RELAY_PATH = /^\/v1\/hosts\/([a-z2-7]{32})$/;

/** `address` as a relay route, or null when it is none (any other route, or not HTTPS). */
export function relayRoute(address: string): RelayRoute | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const match = RELAY_PATH.exec(url.pathname);
  if (url.protocol !== "https:" || match === null || url.search !== "" || url.hash !== "") return null;
  const hostId = match[1]!;
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  return { service: url.origin, hostId, host, port: url.port === "" ? 443 : Number(url.port), tunnel: `https://${hostId}.relay.invalid` };
}
