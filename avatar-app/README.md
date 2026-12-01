# AlphaAvatar App

The client that connects to and manages AlphaAvatar Hosts, for the Web and iOS from one
TypeScript + React Native (Expo) code base. It is under development: today it holds the
App's framework, its client for the Host management API, the list of saved Hosts with the
secrets the App keeps for them, the supervision of the connection to the chosen Host, pairing
by invitation, and on iOS its own HTTP transport. Its screens are the few pairing needs; the App's
pages come next. No installable App is released yet.

## 📦 Package structure

```text
avatar-app/
├── app.config.ts        # Expo configuration; its version is package.json's
├── package.json         # Dependencies and scripts; "version" is written from VERSION
├── pnpm-lock.yaml
├── modules/
│   └── alphaavatar-transport/  # iOS: the Host transport over URLSession (Swift)
├── scripts/
│   └── protocol.mjs     # Generates src/protocol/generated.ts from the Host's contract
├── src/
│   ├── app/             # Routes (Expo Router), composing screens; the root layout gets the runtime
│   ├── screens/         # Screens by function (onboarding/, pairing/), each with its own components/
│   ├── components/      # Components more than one function shares
│   ├── theme/           # Colors, text, spacing
│   ├── services/        # The App's runtime (runtime.ts, app-runtime.ts); saved Hosts and the
│   │                    # management client (hosts/), supervision (connection/), pairing/;
│   │                    # react.tsx lends them to screens
│   ├── protocol/        # The Host's management protocol (generated.ts) and versions, invitations,
│   │                    # addresses, secret values: types, checks
│   └── platform/        # Platform boundaries: HTTP, storage, clock, activity, App information
└── tests/
    ├── unit/, screens/  # No network and no Host
    ├── http/            # Real HTTP on local servers: redirects, deadlines, cancellation
    ├── storage/         # The Web secret store over IndexedDB and WebCrypto
    ├── lint/            # The import rules between the layers, as ESLint applies them
    ├── protocol/        # The generator: current, stable, and failing on what it does not read
    ├── contract/        # Answers recorded from a real Host
    └── integration/     # Against a real Host started from this repository
```

Who may import whom is checked by ESLint (`eslint.config.js`, one complete rule per directory,
and `tests/lint`): routes compose freely; screens and shared components reach services only
through `services/react` (other service modules for their types only) and never the platform;
services, the platform and the protocol never reach a screen, a component, a route or the theme;
the platform never reaches the services; the protocol and the theme depend on nothing else of the
App.

## Development

Node.js 22.13 or later (22.x or 24.x) and pnpm 10, which `corepack enable` provides as
`package.json` names it.

```bash
cd avatar-app
pnpm install --frozen-lockfile
pnpm web                 # The Web version in a development server
pnpm typecheck && pnpm lint && pnpm test
pnpm build:web           # The Web version as static files in dist/
pnpm protocol            # src/protocol/generated.ts from the Host's contract; --check: is it current
```

The management protocol has one source: the Host's protocol models. Their contract
(`avatar-host/alphaavatar/host/service/management/api/contract.json`, written by
`python scripts/protocol/export.py` from the repository root) holds every endpoint and schema
and the protocol revision; `pnpm protocol` generates the App's zod validation, types and endpoint
table from it with no dependency, failing on any schema it does not read. Both are kept in the
repository and checked in CI: change the Host's models, export, then generate. Every request under
`/api/` carries this App's release version (package.json, from `VERSION`) and protocol revision;
an iOS build's number (`ALPHAAVATAR_IOS_BUILD_NUMBER`) and a build's own identity
(`ALPHAAVATAR_BUILD_ID`) are set where it is built, for diagnosis only.

The App never follows a redirect from a Host's address, so nothing meant for that Host reaches
another one. React Native's own `fetch` follows redirects before the App can refuse them, so on
iOS Host calls go through the App's own transport (`modules/alphaavatar-transport`, URLSession),
which refuses a redirect before it is followed; `fetchTransport()` refuses to be made there.

## The App's runtime

One runtime per JS runtime (`services/runtime.ts`, made by the root layout through
`services/app-runtime.ts`) owns the services (the saved Hosts, the chosen Host's supervision,
pairing) and the platform resources they run on (the Host transport, the secret store). The
services borrow what is shared and cannot close it; screens borrow the services through
`services/react.tsx`, so moving between screens creates and stops nothing. It starts in order
(transport opened, saved Hosts loaded, supervision, a kept pairing request waited for) and
closes in reverse: pairing (a poll that may bring the one-time token, or a token being kept, is
let end), supervision, the saved Hosts (operations admitted are let end), the transport (its
exchanges end) and the secret store. A token not kept yet gets one more try while closing; one that
still cannot be kept fails the close, with no retry offered. When its save's outcome is unknown it
may be kept after all: the device's storage is checked for that token (by the device ID the Host
gave) then, or on the next start before the user is asked to pair again; the Host saying the token
was given does not mean it is lost. A start that fails ends what began; a close while starting stops it; closing twice is one
close; a part that fails to close does not keep the others open. When Fast Refresh replaces the
runtime in development, the next starts only once the replaced ones have closed, so a pairing is
never waited for twice. Nothing the runtime does changes a Host: it never stops a Host or its
Avatar.

On iOS each transport instance is a native owner with an ID of its own, within its JS runtime's
code: its exchange IDs are unique in the module, and only it cancels or closes its exchanges and
URLSessions. The first transport a reloaded JS runtime opens reclaims everything the previous
runtime left natively, and the module reclaims its runtimes when it is destroyed; a second
transport of the same runtime leaves the first alone.

## Saved Hosts and their secrets

A saved Host's name, address, confirmed identity and transport trust are ordinary records
(AsyncStorage). Its device token and pairing key are secrets, each bound to the Host identity
and address it was given for, and kept only in the platform's secret store:

- **iOS:** the Keychain, readable after first unlock and on this device only, never
  synchronized through iCloud.
- **Web:** sealed with AES-GCM under one non-extractable WebCrypto key kept in IndexedDB. A
  token lasts the browser session by default; the user can choose to have this browser
  remember it. A page without IndexedDB or WebCrypto keeps no secret, rather than a weaker copy.

Every change to the saved Hosts runs under one exclusive lock (Web Locks across the browser's
tabs) and starts from what storage holds, so a tab that still shows a forgotten Host cannot
bring it back. A browser without Web Locks keeps no saved Hosts, rather than ones another tab
could overwrite. A token is replaced together with its details, never mixed with the old ones.
A failed change says whether it changed nothing, part of it, or an unknown amount until the
next load.

Changing a Host's address withholds its token until the same Host identity is confirmed at
the new one. Forgetting a Host removes its record and secrets from this device only: the device
stays paired on the Host until revoked there, and the Avatar keeps running.

## Connection to the chosen Host

The connection supervisor follows the Host chosen in the list. Each check asks the Host's version
and who answers, without a token, then reads the Host's status and configurations with it:

1. Is the address reachable, and are the Host's release version and protocol revision this
   App's (`GET /hello`, with nothing secret).
2. Is its transport trusted: HTTPS the system or browser trusts, or plain HTTP on this machine
   only; and is it the recorded Host (`host_id`, a public identifier: matching it is not shown
   as "verified").
3. Only then is the device token read and sent.

A Host of another release says which to upgrade (the Host, or the App); the same release of
another protocol revision is a mismatch of development builds, to rebuild with the matching
version and protocol; a Host whose version cannot be read (no `/hello`, or one the App cannot
read) cannot be confirmed compatible, and nothing older is tried. In each case the token is kept,
never sent, and not taken as refused; only `/hello` is asked again, so an upgraded Host is found
by itself. A server error answering `/hello` (the Host failing or restarting, a proxy before it)
says nothing of its version: it is a failure like any other, retried with backoff, and nothing
secret is sent until the Host answers.

The App shows each of these apart, with the Avatar's state and the configuration as facts (a
running configuration's source, the bundles, the default bundle, the last failure, a needed
restart). What was never read is unknown; what was read before the connection was lost is
marked as last seen.

A 401 stops authenticated reads and removes the refused token; a 403 means the token lacks a
scope, and it is kept. Another Host at the address, an address the Host has not been confirmed
at, or plain HTTP to another machine withholds the token. Checks slow down while nothing
changes, back off when the Host does not answer, and pause while the App is in the background.
The App only reads: reconnecting never repeats a start, stop or save, and disconnecting stops
nothing on the Host.

## Pairing

The Host's user runs `alphaavatar host pair`: it shows a QR code and its invitation link, which
the phone's camera opens in the App (or which is pasted; an address and code can also be entered
by hand). An invitation holds where to reach the Host, the pairing code and when it ends, the
Host's ID and fingerprint, and the key of the certificate the Host serves itself; never a token.
It is no network path: the device must reach that address, on the same network or through a
secure remote address the Host's owner provides.

The App checks before it asks, and says which check failed: the address not reachable; the
Host's version not this App's (nothing but `/hello` is sent: no code, no key); its transport not
trusted (a certificate neither the system trusts nor with the invitation's key;
for an address entered by hand, a key the user compares with the computer's screen); another Host
than the invitation's; or the request refused or not approved. It then asks once for `manage`,
shows the fingerprint to compare on both screens, and waits while the App is open. Stopping the
wait stops it on this device only: the request stays on the Host until it expires or is decided.
The token, given once, goes to the secret store, and only for the Host the request was made to:
if the saved Host's address, identity or certificate key changed meanwhile, it is not kept. If
the store fails, saving is tried again while the token is still in memory. The Host is then chosen
and supervised. A request waited for keeps, across a restart, what it was made to and whether its
token is to be remembered, and is waited for only there: once the saved Host is another address,
identity or certificate key, it is dropped, its key sent nowhere. A new invitation that comes while
a request or a token is still in hand (an answer on its way included) waits until that ends; the
App says so.

On iOS, a Host with a pinned key (the invitation's, or one the user confirmed) is trusted by that
public key (SPKI) only, whoever vouches for its certificate: renewed with the same key, or now in a
certificate an authority issued, it keeps connecting; another key is refused in the handshake,
before anything is sent, even in a certificate the system trusts, and the token is held back
until the user confirms it. A Host with no pinned key is checked as the system checks it (chain
and host name). The certificate's key and the Host's ID are shown apart: matching the public
`host_id` is no cryptographic proof. A browser trusts what it trusts: a Host's own certificate is
unreachable there, and a remote Host needs a certificate the browser trusts.

`pnpm test:integration` runs the management client, the connection's supervision and pairing
against real Hosts: `alphaavatar host start` in temporary application homes, using the repository's
`.venv` (or `ALPHAAVATAR_BIN`).
It needs no Avatar configuration, model or paid service. With
`ALPHAAVATAR_RECORD_FIXTURES=1` it records the Host's answers again for the contract tests.

The iOS version builds on a Mac with Xcode: `pnpm ios` generates the native project from
`app.config.ts`, with the App's own transport module, and runs a development build. Simulator, device and distribution steps are
in [CONTRIBUTING](../CONTRIBUTING.md#app-development).

## Boundary

The Host, its configuration, lifecycle and management API belong to
[Avatar Host](../avatar-host/README.md); the App reaches a Host only through that API
([host](../docs/cli/host.md)) and never starts a second backend. A Host runs without an App.
The App's version is the repository's `VERSION`, written into `package.json` by
`scripts/maintenance/version.py`.
