# AlphaAvatar App

The client that connects to and manages AlphaAvatar Hosts, for macOS (a desktop application), iOS
and the Web from one TypeScript + React Native (Expo) code base. People use the App of each
device; the Web App is for Linux developers and demos. It is under development: today it holds the
App's framework, its client for the Host management API, the list of saved Hosts with the
secrets the App keeps for them, the supervision of every saved Host's connection at once, pairing
by invitation, on iOS and macOS its own HTTP transport, on macOS this computer's Host connected
without pairing, and its pages: first use, pairing, and Settings for this App and for the Hosts it
manages. Interaction and Workbench keep their places for later batches. No installable App is
released yet.

## 📦 Package structure

### Layout

```text
avatar-app/
├── app.config.ts        # Expo configuration; its version is package.json's
├── package.json         # Dependencies and scripts; "version" is written from VERSION
├── pnpm-lock.yaml
├── assets/
│   ├── fonts/           # Geist and Geist Mono (SIL OFL 1.1, OFL.txt)
│   └── icons/           # The design's App icons, drawn from their vectors (source/)
├── modules/
│   └── alphaavatar-transport/  # The native Host transport (Swift, URLSession); see CONTRIBUTING
│       ├── apple/       # Shared with the macOS desktop application: transport, pins, signatures
│       └── ios/         # iOS only: its Expo registration, the Local Network check
├── scripts/
│   ├── ios-smoke-screen.sh  # The iOS smoke test's screen check (.github/workflows/ios-app.yml)
│   └── protocol.mjs     # Generates src/protocol/generated.ts from the Host's contract
├── src/
│   ├── app/             # Routes (Expo Router), composing screens; the root layout gets the runtime
│   ├── screens/         # Pages nested by function: interaction/, workbench/, settings/ (overview/,
│   │                    # preferences/, hosts/: add/ (first use, install, this-computer/,
│   │                    # pairing/), and host/ for the Host Settings manages: overview/,
│   │                    # configuration/, connection/, access/ (request/, recovery/, home/: the
│   │                    # Devices & access window; devices/: invitations, requests, devices));
│   │                    # a page's own components beside it
│   ├── components/      # Shared, by function: shell/ (frame, navigation, layouts), controls/
│   │                    # (inputs, icons, dialog, Settings rows), content/ (panels, cards, a QR
│   │                    # code), host/ (a Host's facts and versions in words)
│   ├── i18n/            # The interface text (Simplified Chinese, English) and the language rules
│   ├── theme/           # The design's variables: colors, state colors, type, spacing
│   ├── services/        # The App's runtime (runtime.ts, app-runtime.ts); saved Hosts, the
│   │                    # management client and this computer's Host (hosts/), every Host's
│   │                    # supervision (connection/), pairing/, a Host's devices and access
│   │                    # (access/), this App's own preferences (preferences/); react.tsx lends
│   │                    # them to screens
│   ├── protocol/        # The Host's management protocol (generated.ts) and versions, invitations,
│   │                    # addresses, secret values: types, checks
│   └── platform/        # Platform boundaries, by function: http/, storage/, crypto/ (identity
│                        # checks, randomness), network/, environment/ (activity, clock, page,
│                        # App information, the system's languages), desktop/ (the desktop
│                        # application's bridges: app-window, local-host, host-window), share/
│                        # (copying, the share sheet); each lent through its index
└── tests/
    ├── unit/, screens/  # No network and no Host
    ├── http/            # Real HTTP on local servers: redirects, deadlines, cancellation
    ├── storage/         # The Web secret store over IndexedDB and WebCrypto
    ├── platform/        # The Web build's own: the desktop application's bridges, the system's languages
    ├── lint/            # The import rules between the layers, as ESLint applies them
    ├── protocol/        # The generator: current, stable, and failing on what it does not read
    ├── contract/        # Answers recorded from a real Host
    └── integration/     # Against a real Host started from this repository
```

### Layers

Who may import whom is checked by ESLint (`eslint.config.js`, one complete rule per directory,
and `tests/lint`): routes compose freely; screens and shared components reach services only
through `services/react` (other service modules for their types only) and never the platform;
services, the platform and the protocol never reach a screen, a component, a route or the theme;
the platform never reaches the services; the protocol, the theme and the interface text (`i18n`)
depend on nothing else of the App, and only screens and components use the text: services, the
platform and the protocol stay language-neutral.

## Development

### Commands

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

### The management protocol

The management protocol has one source: the Host's protocol models. Their contract
(`avatar-host/alphaavatar/host/service/management/api/contract.json`, written by
`python scripts/protocol/export.py` from the repository root) holds every endpoint and schema
and the protocol revision; `pnpm protocol` generates the App's zod validation, types and endpoint
table from it with no dependency, failing on any schema it does not read. Both are kept in the
repository and checked in CI: change the Host's models, export, then generate. Every request under
`/api/` carries this App's release version (package.json, from `VERSION`) and protocol revision;
an iOS build's number (`ALPHAAVATAR_IOS_BUILD_NUMBER`) and a build's own identity
(`ALPHAAVATAR_BUILD_ID`) are set where it is built, for diagnosis only.

### Redirects and the iOS transport

The App never follows a redirect from a Host's address, so nothing meant for that Host reaches
another one. React Native's own `fetch` follows redirects before the App can refuse them, so on
iOS Host calls go through the App's own transport (`modules/alphaavatar-transport`, URLSession),
which refuses a redirect before it is followed; `fetchTransport()` refuses to be made there.
An iOS build made with `ALPHAAVATAR_DIAGNOSTICS=1` (the iOS App workflow's) also notes each route
attempt and native exchange in the system log (`platform/environment/diagnostics`; CONTRIBUTING,
App development); other builds note nothing.

### Integration tests

`pnpm test:integration` runs the management client, the connection's supervision and pairing
against real Hosts: `alphaavatar host start` in temporary application homes, using the repository's
`.venv` (or `ALPHAAVATAR_BIN`). It also renders the pages, as their routes compose them, over the
App's real runtime against those Hosts (in React Native's test environment, which keeps Node's own
`fetch` for them).
It needs no Avatar configuration, model or paid service. With
`ALPHAAVATAR_RECORD_FIXTURES=1` it records the Host's answers again for the contract tests.

### iOS builds

The iOS version builds on a Mac with Xcode: `pnpm ios` generates the native project from
`app.config.ts`, with the App's own transport module, and runs a development build. Simulator, device and distribution steps are
in [CONTRIBUTING](../CONTRIBUTING.md#app-development).

## The App's runtime

### Ownership and order

One runtime per JS runtime (`services/runtime.ts`, made by the root layout through
`services/app-runtime.ts`) owns the services (the saved Hosts, every saved Host's supervision,
this computer's Host in the desktop application, pairing) and the platform resources they run on
(the Host transport, the secret store). The
services borrow what is shared and cannot close it; screens borrow the services through
`services/react.tsx`, so moving between screens creates and stops nothing. It starts in order
(transport opened, saved Hosts loaded, supervision, a kept pairing gone on with) and closes in
reverse: pairing (what it runs is abandoned: everything a later run needs was kept before it was
sent), supervision, the saved Hosts (operations admitted are let end), the transport (its
exchanges end) and the secret store. A start that fails ends what began; a close while starting
stops it; closing twice is one close; a part that fails to close does not keep the others open. When Fast Refresh replaces the
runtime in development, the next starts only once the replaced ones have closed, so a pairing is
never waited for twice. Nothing the runtime does changes a Host: it never stops a Host or its
Avatar.

### The iOS transport's owners

On iOS each transport instance is a native owner with an ID of its own, within its JS runtime's
code: its exchange IDs are unique in the module, and only it cancels or closes its exchanges and
URLSessions. The first transport a reloaded JS runtime opens reclaims everything the previous
runtime left natively, and the module reclaims its runtimes when it is destroyed; a second
transport of the same runtime leaves the first alone.

## Saved Hosts and their secrets

### Records and secrets

A saved Host is a Host identity (its identity key, `host_id`, fingerprint, the highest document
sequence seen) reached by one or more routes that can change, each with the transport trust its
latest connection was checked by (for a pinned connection, the TLS key it is held to, which the
signed document lists), and the route last taken on each kind of network. These are ordinary
records (AsyncStorage). The device's credential, made by the device when it pairs, is a secret,
bound to the Host identity it was made for (never to a route) and kept, with what its pairing
request is made of, only in the platform's secret store:

- **iOS:** the Keychain, readable after first unlock and on this device only, never
  synchronized through iCloud.
- **Web:** sealed with AES-GCM under one non-extractable WebCrypto key kept in IndexedDB. By
  default a credential is kept for the session of the tab that paired (sessionStorage: a reload
  keeps it, a new tab usually starts without it, and a page that tab opens may be given a copy);
  the user can choose to have this browser remember it. A page without IndexedDB or WebCrypto keeps no secret, rather than a weaker copy.

### Changes under one lock

Every change to the saved Hosts runs under one exclusive lock (Web Locks across the browser's
tabs) and starts from what storage holds, so a tab that still shows a forgotten Host cannot
bring it back. A browser without Web Locks keeps no saved Hosts, rather than ones another tab
could overwrite. A credential is written under a new name each time, and the record names the one
in use with how far its pairing went (`unsent`, `sent`, `approved`, `confirmed`, `leaving`), so the
two change together. A failed change says whether it changed nothing, part of it, or an unknown
amount until the next load. Saved Hosts of an earlier development build (tokens a Host gave) read
as none, and their secrets are removed; those saved before routes (one address each) read as that
address, a route given here, their pairing kept.

### Routes

A Host's routes are its management URLs: those given on this device (entered, or the invitation
route a pairing went over), kept until changed here, and those its latest signed document lists,
which follow the Host: one a newer document no longer lists is dropped at once (its last one too:
the Host is then reached again once a route is given here, or it is paired again), and a TLS key
it no longer lists is held to on no route any more. A new route or an address that changed keeps the
Host's identity and credential: the credential goes over a route once the same identity proves
itself there, on that very connection. Another identity key at an address is another Host, and
never gets it; a route only a document lists never names a Host by itself. Forgetting a Host removes its record and secrets from this device only:
the device stays paired on the Host until revoked there (or until it leaves, withdrawing or
revoking itself), and the Avatar keeps running.

## Connections to the Hosts

### Every Host at once

Every saved Host is connected at once (`services/connection/connection-pool.ts`): one supervisor
per Host, its identity, credential, routes, checks, retries and cancellation its own, so one Host
refused, restarted or unreachable leaves the others as they are. Choosing a Host in the list only
chooses the one Settings shows (`services.supervisor` is the chosen Host's connection,
`services.connections.of(id)` each Host's own): choosing another disconnects nothing, and a late
answer of the Host left stays that Host's. The routes of one Host are that Host's: no Host is
another's route. A connection never starts or stops an Avatar.

### A check

Each Host's supervisor checks its own Host. Each check asks the Host's version and identity with
nothing secret, then proves the identity over the connection and reads the Host's status and
configurations with the credential:

1. Is the route reachable, and are the Host's release version and protocol revision this
   App's (`GET /hello`).
2. Is it the recorded Host: a document its identity key signed (`GET /api/host/identity`), valid,
   and no older than one seen. Its transport must be trusted: HTTPS the system or browser trusts,
   a key the identity lists, or plain HTTP on this machine only. On iOS, which sees each
   connection's TLS key, the document must list that key, whoever vouches for the certificate,
   and the connection is then held to it (pinned). A newer document's sequence and keys are
   recorded.
3. Only then is the credential read, and only a confirmed one sent: right after a fresh challenge
   the identity signed, bound to this connection (on iOS, the TLS key it is held to; in a
   browser, which sees no key, the origin reached, which the Host signs only as one of its
   routes), every request with it held to the same key.

### Probing the routes

A check goes over the route taken; with none taken (at start, back in the foreground, after the
network changed, or once the route taken failed), every route is probed, each over its own
connection, steps 1 and 2 above checked on each:

- a route of a local network at once, given 1.5 s; the others 250 ms later, or at once when a
  local network's route already failed on this network, or for the route taken last time on this
  kind of network; at most four at once, one place always kept for the routes of no local
  network; the first to prove the identity is taken and the others ended, and one whose time is
  up has failed there and then, whatever it still gets;
- a route that proved the identity and then failed (its challenge, a read, not the Host's own
  refusal) is tried after every other on this network, and with others to try the next check
  comes at the backoff, so it never keeps another route from being tried; when every route has
  failed so, each is tried alone in turn, the one that failed longest ago first; reads a route
  answered as no Host of this protocol does are withheld over that route only, which is given up
  again whenever it is taken, so that another route reads;
- on iOS the network's kind is known (`NWPathMonitor`): on cellular no local network's route is
  tried, and offline only a route of this device; a browser cannot tell Wi‑Fi from cellular, so
  there every route is tried, a local network's first;
- a change of network ends the generation's probes and reads (their late answers dropped) and
  probes again; it changes nothing on the Host, and the Avatar runs on.

### Versions

A Host of another release says which to upgrade (the Host, or the App); the same release of
another protocol revision is a mismatch of development builds, to rebuild with the matching
version and protocol; a Host whose version cannot be read (no `/hello`, or one the App cannot
read) cannot be confirmed compatible, and nothing older is tried. In each case the credential is
kept, never sent, and not taken as refused; only `/hello` is asked again, so an upgraded Host is
found by itself. A server error answering `/hello` (the Host failing or restarting, a proxy before
it) says nothing of its version: it is a failure like any other, retried with backoff, and
nothing secret is sent until the Host answers.

### What is shown, and refusals

The App shows each of these apart, with the Avatar's state and the configuration as facts (a
running configuration's source, the bundles, the default bundle, the last failure, a needed
restart). What was never read is unknown; what was read before the connection was lost is
marked as last seen.

A 401 stops authenticated reads and removes the refused credential; a 403 means it lacks a scope,
and it is kept. Another identity at the address, a document expired or replayed, a challenge not
bound to the connection, or plain HTTP to another machine holds the credential back (plain HTTP
is trusted only to `localhost` or a loopback IP address, never to a name that merely begins like
one). Checks slow
down while nothing changes, back off when the Host does not answer, and pause while the App is in
the background. The App only reads (and asks the identity to sign its challenges): reconnecting,
over the same route or another, never repeats a start, stop or save, and disconnecting stops
nothing on the Host.

## Connecting Hosts

### The desktop application and this computer's Host

AlphaAvatar for macOS (`packaging/macos`) is this App in a desktop application of its own.
Opened, it connects the Host on the same Mac by itself: no browser, no command and no pairing of
itself, no address, code, approval or prompt. The application runs the Host's management service
(or uses the one running for this user) and links its App window to it through the Host's local
socket, as the Host's own user: only the reads a managing App makes pass, with no credential
(`platform/desktop/local-host.ts`). `services/hosts/local-host.ts` finds that Host, checks its
signed identity as any Host's, saves it as this computer's (`HostEntry.local`: its connection
uses no network route and no credential; a record converted from an earlier pairing may still
keep that pairing's routes and credential, unused here, which its connection details say and
forgetting removes) and finds it again whenever its service changes, another Host in the same
place included. It never takes another Host found on this computer for the one saved: the user
reviews it (its identity shown) and chooses to use it, and only the identity reviewed is used.
Confirming reads the Host running again, and another identity goes back to review; the
replacement is one write, the record saved kept until then and whenever nothing was written; the
same confirmation tapped again waits for the one under way; a write whose outcome is not known
is never said to have kept the record saved, nor made again: storage is read back to say which
is saved. It never changes
the Host Settings shows: remote Hosts stay connected at the same time, each its own connection.
Until it is connected, first use shows how far it went
(`screens/settings/hosts/add/this-computer`: connecting, the management service stopped and
started from there, a start that failed with its reason, an update needed, another Host found),
with no Host saved needed. What it starts there is the management service, never the Avatar.

The App window's bridge (`platform/desktop/app-window.ts`) gives it what a browser page cannot, as
the iOS App has it natively: the native transport (the iOS module's contract and Swift code),
records in the application's Application Support and secrets in the Keychain, never a browser's
storage. What the App is (`services.client`: a browser, the desktop application, a device) comes
from what its platform actually does, never from what it renders with: whether remembering a
secret is a choice, the name it pairs under, and what is said of a connection's transport follow
it.

Built by CI; not yet accepted on a real Mac, nor signed and notarized for installing.

### Adding a Host

Another Host (a remote one, or one on another computer) is added by pairing
(`screens/settings/hosts/add/pairing`, at `/pair`): from first use, from an invitation link the
system opens (a QR code the camera read), or from Add Host in the Hosts list, the same flow each
way. Its request is kept before it is sent, its Host's identity checked first, and leaving the
page withdraws nothing: [pairing in detail](#pairing-in-detail). Where no Host is installed yet,
first use points to the installation help (`screens/settings/hosts/add/install`).

### A Host's devices and access

On macOS, the Host's own user decides who else gets access, in the same AlphaAvatar application: its
Devices & access (`screens/settings/hosts/host/access`), opened from this computer's Host's page
in Settings, from the menu, or when a browser on this computer asks. The application's native
side verifies whoever is at the Mac (the system's authentication) and carries out each decision:
it reads the request itself, has the system authenticate, reads it again, and approves it only as
shown (its comparison code, credential hash and scopes); cancelled or failed, nothing is decided.
A decision is written down before it is sent, and one whose result is not known is read from the
Host, never decided again.

Recovery is the owner's on this computer and depends on no browser authorized before: verified,
the owner opens a window for one request here, which a browser on this computer can ask in (the
developers' path, below). While the first authorization is still open (no device has been
granted `pair` yet), the first device's window is open already: the page shows it as it is, and it
cannot be closed there (the Host's established rule). The first authorization closes once a device
is granted `pair`; revoking the last device holding `pair` later never opens it again.
An approval is history: whether its device still has access now is read from the Host apart (not
said once it was revoked or the client removed its own access, nor when it cannot be read).

Verified, the owner can also invite a device and review the devices (`access/devices`, route
`/host-window/access`): the Host's pending requests, its devices, and an invitation made there,
read as the Host's own user and every call naming the Host the page shows (another Host answering
this computer is said, nothing of it shown, until the owner asks to see it). The device list is a
protected review: the native side reads it only while the system's verification lasts, and sends
nothing otherwise; the page shows it locked (never verified, cancelled, failed, or ended since) and
verifies there. An invitation or a revocation goes only while the verification lasts too. A request
is reviewed on the window's request page, the same approval as above; that page names the Host the
request came from (its own answer's `host_id`), and the application's name for it only when both
are the same Host. This computer's connection to its own Host needs no verification.

A remote Host's Devices & access (`/settings/host/<id>/access`, in its Settings) works over this
device's own connection to it (`services/access`: the pool's supervisor for that Host, its
identity proved right before the credential goes); choosing it to manage disconnects no other
Host. Only a device granted `pair` invites, approves and revokes; one with `manage` alone is told
it lacks the permission, and the Host refuses it too, whatever a page shows. A device never
revokes itself from there.

Who decides a request depends on the Host and on the way the decision goes. This computer's App
connects to its own Host by itself: no request is made and nothing is approved, and the system's
verification is for protected management only, never for that connection. On the Host's computer,
the owner's window (after the system's verification) decides both kinds of request: one made at the
Host's local entry (a browser on that computer, the developers' and demo path) and one made with an
invitation. A paired client holding `pair` decides requests made with an invitation only: one made
at the Host's local entry is shown there, never decided (the Host keeps it for its own user, on its
computer, and refuses it from anywhere else), and the service sends nothing for it either
(`HostAccess.mayDecide`, from the way's `decides.kinds`). A request's kind and the name its device
gives are what the request says, not a proven user or application. A change the Host refuses as not
this device's (`forbidden`) is said of that change and ends it, as any refusal; the page then reads
the Host again, and only a reading it refuses too says this device lacks the permission. What else
is held (a decision, an invitation or a revocation not known) stays as it was.

An invitation is offered only when it names a route another device can use: one on this
computer's loopback only (`127.0.0.1`, `localhost`, `::1`), or none, is said to need the Host on
the network, never shown as a link or a QR code. Its link is copied or shared only where the
platform can (`platform/share`), and the device receiving it opens it in Add Host, which pairs,
confirms and saves by itself.

A change is written down before it is sent and kept apart from any page
(`services/access/held-changes.ts`, per saved Host, or the owner's window), until what the Host
says settles it; leaving the page, or restarting the App, keeps it, and the page shown again checks
it. A decision whose answer was lost is read by its request (`decision`), never made again, and
meanwhile no other request is decided (they can be seen). An invitation is sent as an operation the
page names, replacing the invitation the page read: the Host makes it only while that is still its
current one, so a creation arriving late never ends a newer invitation or its waiting requests. One
whose answer was lost is recovered by asking the Host about that operation, never by making it
again; the current invitation is read first and the operation asked about after, so one made in
between is found. No record of it proves nothing by itself (it may not have arrived yet): it stays
held while the invitation it replaces was still current when read, and once another was read in its
place, the Host can never make it; one that replaced none stays held all the same (a restarted Host
has none again, and may still make it). Another invitation is made only when the person asks for it
and confirms; it ends the current one and its waiting requests (devices already allowed keep their
access). An invitation known made lets go only the held ones that replaced the same invitation (the
Host made it in their place); any other, such as one made after it, is kept and asked about by
itself, whatever runtime or page sent it. One that replaced none proves nothing of the others that
replaced none: a restarted Host has none again, and each of them may be made. With several held, the
page takes up the one asked for last, and each check asks the Host about every one, each by its
operation: the Host's code is then read again, and of those made, the one that code is, is current;
the others have ended (a code is never current again), and their records are let go. Which one is
current is never taken from a code read before asking, from the Host's clock or from the order they
were asked for: until a reading after the asking says, a made invitation is shown as not confirmed
yet (not offered for sharing) and every record stays held. Those still not known stay held and
counted, the page offering to continue checking them (an earlier invitation's result is not
confirmed yet); none is taken for failed, nothing is made by checking, and no other invitation is
made meanwhile unless the person asks for one and confirms. An invitation is said current or ended
only by the Host's code as of after it was had: the Host's own answer making it, or a reading begun
since. The code a page shows gives way only to a newer fact: each reading and each answer is placed
in the page's own order of events, from when it was asked to when it was answered; one that ended
before another was asked is older, and two that overlap are told apart by the codes (a code is never
current again): reading the made invitation, in any state, is from after it was made, so its late
answer never makes it active again; reading the one it replaced is from before it, unless that is
none, which a restarted Host has again, so nothing tells and the invitation is shown not confirmed.
A made invitation's record is kept until a reading begun after its answer says what became of it,
and after a change the Host is read by such a reading, never by one already under way. Requests made
with an invitation since replaced are never shown as waiting (the Host ended them), whatever reading
listed them; this computer's own requests stay. Reading the Host again (Try again) refreshes what
the page shows; continuing to check asks about what is still held, reading the Host first. When
asking about another cannot be done, the page says so as it does a failed reading (shown as last
confirmed; another Host answering; locked when the verification ended), and what was found stays
shown. A revocation whose answer was lost is settled by the device gone from the list; still listed
proves nothing (it may still be applied), and revoking again, only when asked, is the same
revocation. A recovery that could not be made (another Host answered, the verification ended, no
Host answered), or a revocation sent again and refused, says nothing of the original change: it
stays held, with its way back. On the window's request page, Try again reads everything the page
decides by again: a decision held first, then the request and the Host it is from, and the
application's name for this computer's Host; nothing is decided by it. A result the Host made known
whose record could not be let go here is said so and let go again at each reading or when asked,
never sent again. What a page shows is as the Host last said, and said to be: after a read that
failed, it stays marked as last confirmed, never as current. The owner's device list follows the
verification itself, told by the window without asking the Host: hidden when it ends, even while no
Host answers, and a reading that arrives after that shows nothing. Scanning a code in the App and
the Local Network setting are under [Invitations](#invitations) and
[Checking, then asking](#checking-then-asking).

### The Web App: developers and demos

On Linux, and for demos, the App runs in a browser. A browser is a client authorized of its own:
on the Host's computer, at the Host's local entry (`http://127.0.0.1:<port>`, which serves this
App's Web export), getting started offers "Authorize this browser" (`services/pairing`,
`beginLocal`): the same pairing, asking for `manage` and `pair`, decided by the user of the Host's
computer. On macOS, in the desktop application's Devices & access (above). On Linux there is no
desktop application: in a terminal on that computer, `alphaavatar host pair` shows the requests
waiting (this browser's included) with their comparison codes and approves one once checked, or
`alphaavatar host pair --approve REQUEST` or `--reject REQUEST` decides one ([host](../docs/cli/host.md)).
Once the first authorization has closed (a device was granted `pair`; revoking the last device
holding `pair` later never opens it again), Linux has no command to open the local window again
yet: a developer calls `POST /api/pairing/local/open` on the local socket;
other devices pair by the invitation `alphaavatar host pair` shows. Its credential is the
browser's own, kept for the tab's session unless remembered, in the browser's storage; its
device on the Host is its own. Nothing it holds is the desktop application's, nor the other way
round. When the Host takes no first device (the first authorization closed and no window
reopened for one request, or another local request waits), the page says so and sends nothing;
while its request waits, it says when the desktop application's Devices & access window was
closed (closing it decides nothing). The Web export checks the Host's version and identity as
anywhere: a page left open across an upgrade meets the
version check.

### For developers: bridges, authentication, isolation, results not known

- **Two windows, two bridges.** The App window (`alphaavatar-app://`,
  `platform/desktop/app-window.ts`) has storage, the transport and the link to this computer's
  Host. Devices & access (`alphaavatar-host://`, `platform/desktop/host-window.ts`) alone has
  decisions, the local window and the system's authentication. Each window registers only its own
  handler and answers only its own scheme's main frame; a page placed under
  `screens/settings/hosts/host/access` decides nothing anywhere else (a browser, the App window).
- **A decision whose result is not known** is read by
  `GET /api/pairing/requests/{id}/decision`: the request's record while the Host keeps it, and the
  device holding its credential now. After a Host restart only the device is known, and neither
  proves the request was never approved: that is said as unknown.
- **The window as the Host returns it; an approval apart from current access.** A close done
  whose window the Host returns still open (the first device's window: `reopened` false, no end,
  closed with the first authorization once a device is granted `pair`, never opened again by
  revoking devices; or one whose request still waits) is shown open, with
  the Host having kept it said. For a request approved (`approved`, `completed`), the page reads
  the device holding its credential now by `decision`: a device, and it has access; none, and its
  access was removed; not read, and that is not confirmed, to be checked again.
- **Each request names its Host.** The native side reaches whichever Host answers this
  computer's socket at each call, so decisions, the local window's opens and closes, and the
  readings of them carry the Host they are meant for (`AlphaAvatar-Host`, its ID). Another Host
  refuses before doing anything (`other_host`): nothing changes there, and its "no record" or
  "no device" is never given as the first Host's. Devices & access reads the Host shown once
  the operator is verified and binds each operation before it is sent (an open to the Host
  shown, a close to the Host of the window it closes); another Host answering keeps the
  operation ("A different Host answered"), checked again once its own Host answers, and only
  that Host saying it has no record is history lost. An approval's device read asks that Host
  only.
- **A request is decided on the Host it was read from.** The pairing list names its Host in the
  same answer as its requests (`host_id`): the request window takes both from that one answer,
  never a Host read apart. A decision another Host refused (it answers here now) decides nothing
  and is read again, whichever Host answers then: from Check the request, the application saying a
  request waits (the same one too), the service changing, or the window shown again (its page
  kept, told `shown`). A decision held whose result is not known is still read first, by its own
  Host.
- **A decision held keeps its Host.** A decision whose result is not known is written down with
  its Host's ID (`HeldDecision.hostId`) and checked with it after the window is opened again and
  the application restarts; another Host's answer never ends it or clears it (`settled` names
  the Host too). One written down before this, with no Host ID, ends only by its request's own
  records (the request, or a device holding its credential); an empty answer keeps it.
- **The local window, by operation.** Opening or closing it is an operation of an ID the page
  made (`POST /api/pairing/local/open` or `close`, `{operation}`); what became of it is read by
  that ID (`GET /api/pairing/local/operations/{operation}`): still waiting for the Host's
  decision lock, the window it opened or left with how it ended since (expired, closed, taken by
  an approved request), and its one request's state. One reading of the window as it is now is
  never taken for what an operation did; a Host restarted keeps no operation, which is said as
  unknown, never as closed or as nobody approved.
- **A window kept while hidden.** Its page is kept with it, so it follows a request by its ID
  (`waiting` on the bridge): a new request shows itself once the one shown has ended, a result
  not known first.

## Pairing in detail

### Invitations

The Host's user runs `alphaavatar host pair`: it shows a QR code and its invitation link, which the
phone's camera opens in the App (or which is pasted; an address and code can also be entered by
hand). On iPhone the App scans the code itself (`screens/settings/hosts/add/pairing/scan`, route
`/scan`, Figma C16–C17, O20): Scan code from the pairing page. The camera runs only while that page
is shown and the App is active (`active`; not `inactive`, as under Control Center or a call
coming in), reading QR codes; its access is asked once, refused it is turned on in Settings
(coming back, scanning goes on by itself), and with no camera (a simulator) the page offers the
link and the address and code. Scanning is one session at a time: a code is taken only from the
session it was read in while that lasts, so nothing read before the page was hidden, the App left,
the camera's access lost or the page gone is taken, even once scanning starts again; and an
invitation is handed on only while the page is shown and the App active (one refused then leaves
scanning going on, as if it had not been read). A code read that is no
invitation, or one of a version this App cannot read, is said so and scanning goes on; an
invitation read is opened as the system opens a link (`/pair?…`), so its check, review, request,
saving, dedup and queue are that flow's (its expiry included): nothing is sent by scanning, and
once one is handed on, or the page is left, nothing read later is. A link the system opens starts the App on it or, the App running, opens over
the page shown; each of an invitation's routes (`r`, given more than once) is kept as it rebuilds
the link. On iOS the link's query is routed as written (`app/+native-intent.ts`): Expo Router's
own reading of a deep link decodes it twice, which turned the Host's expiry (`+00:00`) into a
space and the invitation unreadable. An invitation holds the Host's identity key, the pairing code and when it ends, the routes
to reach the Host (the one asked for first, then the others it knows), and the key of the
certificate the Host serves itself; never a credential. It is no network path: the device must reach
one of those routes, on the same network or through a secure remote address the Host's owner
provides. The App probes them all, as supervision does, and pairs over the first that proves the
identity.

### Checking, then asking

The App checks before it asks, and says which check failed: the address not reachable, or
answering with an error; the Host's version not this App's (nothing but `/hello` is sent: no code,
no credential); its identity not shown (a document not signed by the invitation's identity key,
expired, or older than one seen); its transport not trusted; or another Host than the
invitation's. On iPhone, a route on this network not reached is said with what iOS tells of its
Local Network setting (`platform/network/local-network`, a TCP connection there that sends nothing;
Apple's TN3179). iOS has no API that reads the setting, and the first time, while its alert is up,
it may refuse the connection before the person answers: so the App never says the person refused.
Not allowed now (C18) when iOS refuses it for that setting (its alert may be up: choose Allow; or
it was turned off: Settings); when iOS cannot say, the setting is one possible cause among others;
when it let the connection through, nothing of it. Either way, while a pairing page shows that
step, a connection there is left waiting (no deadline, nothing polled, nothing sent): once iOS
lets it through (Allow in the alert, or the switch turned on in Settings) the same check is made
again by itself, once, while that step is still the one shown. Another invitation, a cancel, the
page's service closing or the last pairing page leaving (Close, another page) ends it first,
natively too; leaving keeps the step and whatever was sent or kept, and a page back on that step
waits again.
Settings is offered too, and coming back from there the check is made again. For an address entered by hand,
the user compares the identity fingerprint the App found with the computer's screen. Then the App
makes a request ID and a credential and keeps them (with the code, name and scopes) before anything
carries them, has the identity sign a fresh challenge, and asks for `manage` under its own request
ID with the credential's hash. An answer lost leaves the request kept. Going on, its credential is
confirmed first (it may have been approved, and the Host restarted since): confirmed, it is saved,
never asked for again; refused by the Host as unknown, the request is sent again as it was, and the
Host finds the same request; no answer keeps everything. A credential a device holds already is
refused as a new request (`already_paired`) and confirmed instead. An invitation names its code's
generation (`g`): a request sent again once that code ended (a new code made, the Host restarted) is
told so, never counted as a wrong code against the current one. Only the Host's refusal of the
request itself drops it (a wrong code, no code, a conflicting ID, an invalid request); a refusal of
the identity or challenge request before it does not, nor a version not this App's, which is said
and waited out. The App shows the request code to compare on both screens (six digits the Host chose
for the request; its ID stays a detail) and waits while it is open, a challenge before every poll;
whether the request expired is the Host's answer, never this device's clock. Approved, the device
confirms with its credential, and the Host is chosen and supervised. A Host restarted meanwhile
knows no request: an approved device confirms by its credential alone; one the Host knows no device
for is told so, which says nothing of whether it was approved before (it may have been, and revoked
since).

### Leaving and resuming

Stopping the wait stops it on this device only; withdrawing asks the Host: a pending request is
withdrawn, and one approved first stays approved while the device revokes itself. Without an
answer, what leaving needs is kept, and it goes on later. Each step is kept before it is taken,
so a restart goes on from where it was (sent again, waited for, confirmed or left), and only for
the identity the credential was made for. Each step first reaches the Host as it is now, as
supervision does (`services/hosts/reach.ts`, over its routes, probed again): its signed
document, and a TLS key it changed meanwhile followed once its identity lists it, so a pairing
finishes without starting again. A change (the request, confirming, leaving) goes once, over the
route taken: whatever became of it, it is never sent again over another route by itself; an
answer lost leaves it kept, and going on sends the same request ID, which the Host finds as the
same request. A change of network ends a check or a poll under way, which begins again over the
new network. A new invitation that comes while a request is being sent or waited for waits until
that ends; the App says so.

### Transport trust on iOS and in a browser

On iOS, a Host is trusted by a TLS public key (SPKI) its identity signs, whoever vouches for its
certificate: at first contact by the key the connection presented, once the document lists it
(a certificate an authority issued, the Host's own, or, an advanced setting off by default, a
TLS proxy's the Host's user trusts and names in `management.proxy_certificate`), then pinned. Renewed with the same key, it
keeps connecting; another key is refused in the handshake, before anything is sent, even in a
certificate the system trusts. The App then observes the Host's identity over an ephemeral
connection that accepts any certificate only to read its key (`GET /hello` or
`/api/host/identity` only, no credential, no cookie, no redirect): when the identity's signed
document lists that key, it is pinned instead, without pairing again; a key it does not list (a
TLS proxy in between) gets nothing. A browser sees no certificate key and cannot observe: there a connection is bound only to the
origin reached, as far as a certificate the browser trusts goes (a weaker binding than a key's);
a Host's own certificate is unreachable there, a remote Host needs a certificate the browser
trusts, and a page that is not a secure context cannot check a Host's identity, so it pairs with
nothing.

## Pages

### Sections and navigation

The App has three sections: Interaction, Workbench and Settings. Settings holds this App's pages
(its preferences, the Hosts saved here) apart from the Hosts it manages: a Host's pages
(overview, configuration, connection) name it in their path, and opening one makes it the
registry's chosen Host, the Host Settings manages and supervision checks. That choice is the page's
only while it shows that Host (leaving before it is written abandons it), and a management target
only: Interaction and Workbench do not follow it. Saved Hosts that cannot be read leave whether a
Host is saved unknown, never "not saved". First use explains how to
connect and where installing is explained; pairing shows each step of the pairing service. Closing
Settings or getting started returns to the page that opened it, however many of its pages were
visited (opened directly, to where it belongs); Settings opened from getting started closes back
to it, and getting started hands over to Settings only when it finishes on the Host just paired; a
Host's pages go back to the Hosts. Each open flow is tied to its place in the history, so going
back past it, by any number of entries, leaves it, and going forward to its very entries again
returns to it (a link opened there instead makes new entries, and leaves it gone). The
pairing page remembers which invitation each history entry took: coming back to the entry does
not begin it again, while another invitation, even one the system opens on the page shown, is
taken.

### Adding a Host: its entries

Adding a Host (`screens/settings/hosts/add`: first use, the installation help, this computer's
Host in the desktop application, pairing) has several entries, and each shows only the steps its
entry, the platform and the current state need: nobody walks through every page. Its addresses
are unchanged (`/welcome`, `/install`, `/pair`).

| Entry | What it opens |
| --- | --- |
| First use (the App on a phone) | The welcome page (no Host saved yet): the installation guide, or connecting by invitation or by address and code. |
| First use (the desktop application) | This computer's Host's connection page: the application connects it by itself, with no welcome page. |
| First use (the Web App in a browser) | The welcome page: a Host's address or the installation guide; served by this computer's Host, see the last row. |
| Settings → Hosts → Add Host | Connecting and pairing directly, without the welcome page or the installation guide. |
| An invitation link | Pairing with the Host it names: scanned in the App (iPhone), opened by the system (a code the Camera app read, a link shared), pasted, or its address and code entered. |
| A page served by this computer's Host | "Authorize this browser" for this client, on this Host's review page. When the Host takes no local request now, the page says why: another local request is waiting, or local approval is closed (the first authorization has closed, and its owner has not reopened a window for one request, or that window ended). |

- Opened from the Hosts, Close returns to the Hosts; any other entry returns as the flow
  records it (above).
- Leaving or closing the pairing page does not withdraw the request under way: coming back
  resumes the same request, never a second one. Only Cancel request (or Withdraw request)
  withdraws it; if the Host approved it first, this device's access is removed instead (it
  revokes itself; other devices keep theirs). Declined, withdrawn, or its access removed, Review
  access returns to this Host's review page, where nothing is asked until Open approval.
- A browser page reaches a Host over HTTPS, or on this computer at `http://127.0.0.1` or
  `http://localhost` only (the policy of the page a Host serves). Another loopback address
  (`127.0.0.2`, `[::1]`) is said to be out of the page's reach, nothing sent; the native App has
  no such limit.
- Choosing the paired Host as the one this App manages belongs to the pairing page: left before
  that choice is written, it is not written (one already written stays), and it finishes when the
  page is shown again, asking the Host nothing again.
- Once the Host approves, the App confirms its access and saves it by itself: no further tap.
  "Saved" is shown only when all three are done, with Open Host overview. Approved by the Host,
  confirmed by this device and saved here are three separate facts, each said as it is.
- Devices & access (`/host-window`, `screens/settings/hosts/host/access`) decides only inside the
  desktop application, in its own window; in any browser, and in the App window, it decides
  nothing and says so.
- In the desktop application, first use is this computer's Host: found and connected by itself
  (no address, code, approval or prompt) and the App goes on; where the management service is not
  running, the page says so and starts it; another Host found on this computer than the one saved
  is not connected to until the user chooses to use it. Other Hosts opens the saved Hosts over
  this page (closing back to it), where Add Host pairs others; once connected, Manage this Host
  hands getting started over to this Host's page in Settings (closing Settings returns where
  getting started was opened from).
- Adding a Host connects and authorizes this App. Configuring a Host (its capabilities,
  `alphaavatar setup`, the Host's Setup pages) is separate and not part of it.

### A Host's facts

A Host's facts are shown axis by axis (`components/host/facts.ts`): what was never read is
unknown, what was read before the connection was lost is "last seen" with its time, and only a
state about the Host a page names reaches it (a late state of the Host managed before does not).
A page offers only what this App can do: checking again, pairing where the device is not paired
or its refused credential was removed (never for a 403), routes entered here, and forgetting a
Host on this device; there is no install, update or diagnosis button, and no button starting or
stopping the Avatar. Starting and stopping the management service is another thing: only in the
desktop application, for this computer's management service, never the Avatar (this computer's
Host's connection page starts it where it is stopped; the Devices & access home and the
application's menu start or stop it). Outcomes not known are said to be unknown, never failed:
until this computer's Host is first read, and while its service is stopped or failed to start,
its authorization is "Owner access not confirmed yet", never not paired.

### Layout and accessibility

The layouts follow the design's Large, Laptop, Tablet and Mobile frames, chosen by the width the
text has (text at 200% reflows a laptop's page into one column). Controls are at least 44 points,
the one with keyboard focus has a 2-point blue ring, dialogs keep focus while open, close on
Escape and return focus, and a state's color always stands beside its name.

## Boundary

The Host, its configuration, lifecycle and management API belong to
[Avatar Host](../avatar-host/README.md); the App reaches a Host only through that API
([host](../docs/cli/host.md)) and never starts a second backend. A Host runs without an App.
The App's version is the repository's `VERSION`, written into `package.json` by
`scripts/maintenance/version.py`.
