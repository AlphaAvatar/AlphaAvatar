/**
 * Links the system opens (iOS: an invitation opened, or scanned with the Camera app; the App
 * running, or started by it), before Expo Router reads them. One of the App's own scheme
 * (`alphaavatar://pair?…`, app.config.ts) is routed as the path after its scheme, its query
 * exactly as written: each value is then decoded once. Expo Router's own reading of such a link
 * decodes the query's values and joins them again unencoded, so they were decoded twice: an
 * invitation's expiry, `…+00:00`, came out `… 00:00`, and the invitation unreadable. Any other
 * link is left as it is.
 */
const OWN = /^alphaavatar:\/\/\/?(.*)$/is;

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  const own = OWN.exec(path);
  return own === null ? path : `/${own[1]}`;
}
