# `alphaavatar host`

Run the Host management service, and manage the Host that runs for an application home.

```bash
alphaavatar host start [--local-port PORT] [--bind ADDRESS] [--port PORT] [--url URL]
alphaavatar host status [--json]
alphaavatar host stop
alphaavatar host restart [--stop-avatar]
alphaavatar host locate
alphaavatar host pair [--url URL] [--approve REQUEST | --reject REQUEST]
alphaavatar host devices [--revoke DEVICE]
alphaavatar host relay --config FILE
alphaavatar stop
```

The management service is the Host's outermost layer. It runs without any Avatar configuration,
and stays while Avatars start, fail and stop: an App, and these commands, reach configuration,
credentials, Doctor and the Avatar through it. The Avatar itself runs inside the same Host
process, as [`alphaavatar start`](start.md) has always run it: one at a time, with its sessions,
execution processes and shared inference.

## Who starts what, and what stops it

| Command | Starts | Ctrl+C or SIGTERM stops |
| --- | --- | --- |
| `alphaavatar host start` | The Host, no Avatar until one is asked for | The Host, and its Avatar first |
| `alphaavatar start <config>`, a Host running | That Host's Avatar | That Avatar; the Host keeps running |
| `alphaavatar start <config>`, none running | A Host of its own, then its Avatar | Both; that Host also ends when its Avatar stops or fails |
| `alphaavatar stop` | — | The running Host's Avatar; the Host keeps running |
| `alphaavatar host stop` | — | The running Host, and its Avatar first |
| `alphaavatar host restart` | The running Host again, as it was started | — |

- One Host runs per application home. A second `host start` refuses, naming the one running.
- A Host that `start` began behaves as `start` always has: it runs in the foreground, ends with its
  Avatar and answers with start's exit codes. To keep a Host for an App to configure and restart
  Avatars, run `alphaavatar host start` (for instance as the service unit) and start Avatars on
  it.
- Stopping an Avatar releases what its run owns: its sessions, execution processes and shared
  inference. The application home, saved configuration and Avatar workspaces stay as they are.
- [`alphaavatar dev`](dev.md) runs the runtime alone, without the management service.

## `host start`

Runs the management service in the foreground. It listens in three places, all of them one
service with one lifecycle:

- **A local socket**, in a private directory that `run/host/host.json` in the application home
  names.
  Whoever reaches it is the Host's own user: the CLI commands below use it.
- **The local entry**, `http://127.0.0.1:8091` by default (`local_port`), for this computer's
  browser. It serves the App's Web export (the package's own, found beside its Python), and takes a
  [first device's](#the-first-device-on-the-hosts-computer) request without a code; otherwise it
  answers as the network entry does. Its pages run only their own scripts, in no frame, and
  connect to their own origin and to the Hosts a person adds there: HTTPS, or plain HTTP on this
  computer at `127.0.0.1` or `localhost`. Other loopback addresses (`127.0.0.2`, `[::1]`, which a
  policy cannot name) are beyond such a page: the App says so before sending anything.
- **A network entry**, once `bind` names an address (none by default; port 8092), or, with none
  set, while [remote access](#remote-access) is on: then one of its own on every IPv4 and IPv6
  address at `port`, over the Host's own certificate. Anyone reaching it learns only who the Host
  is, [as its identity signs it](#the-hosts-identity), and how to pair; everything else needs a
  [paired](#pairing-devices) device's credential.

`--local-port`, `--bind`, `--port` and `--url` override the settings below for this run; port `0`
takes a free one.

| Exit code | Meaning |
| --- | --- |
| 0 | Stopped normally |
| 1 | Failed while running |
| 2 | Its settings are invalid, or it could not listen |
| 3 | A Host already runs for this application home |

### Settings

The `management` section of the Host's own settings, `settings/host/settings.yaml` in the
application home (apart from your settings; an earlier layout's, in `settings/settings.yaml`, is
moved there once), read before any
Avatar configuration:

```yaml
management:
  local_port: 8091       # The local entry: http://127.0.0.1:<local_port>; 0: a free port
  app: /path/to/app      # The Web export the local entry serves; unset: the package's
  bind: 0.0.0.0          # The network entry's address; unset: no network entry
  port: 8092             # Its port, apart from local_port; 0: a free port
  url: https://host.example:8092  # Where clients reach it, if not its listening address
  tls:                   # PEM files, for clients that reach the Host over a network
    certificate: /path/to/host.crt
    key: /path/to/host.key
  proxy_certificate: /path/to/fullchain.pem  # Advanced, off by default: a TLS proxy you trust
  origins: []            # Web App origins a browser may call the network entry from
```

The local entry is one origin, `http://127.0.0.1:<local_port>`: a browser keeps what it holds
(its device's credential) under that origin only, so the network entry being turned on, moved or
off changes nothing for it. Changing `local_port` changes the origin: what a browser kept under
the old one is not read under the new, and that browser pairs again (its old device stays
authorized until revoked); no credential is ever carried over in a URL. It answers its own name
only: a page asked for as `localhost:<port>` is sent to `127.0.0.1:<port>` first, any other name
is refused (421, `misdirected`). A change through it comes from its own page: its `Origin` and,
when given, `Sec-Fetch-Site: same-origin`; any other is refused before it is read (403,
`origin_refused`), and no other origin is allowed (no CORS). Who calls is the connection, never a
forwarding header (`Forwarded`, `X-Forwarded-For`). The Web export it serves still checks the
Host's version and identity as from anywhere: a page left open across an upgrade, or
`management.app` naming another build, meets the version check like any client.

Off loopback, the network entry always speaks TLS: device and provider credentials cross that
network. Without `tls`, the Host serves a certificate of its own: it makes a key on first use, kept
in `settings/host/management.key` (readable only by you), and a certificate for it,
`settings/host/management.crt`, made again for the same key before it ends. No certificate authority
vouches for it, so devices trust it by its public key, which `host pair` shows as `tls key` and
puts in its invitations, and which the Host's identity signs: a renewed certificate keeps the key,
and a new key is followed by the App on a phone once the Host's identity signs it, without
pairing again. With `tls`, its certificate is served as it is (a `fullchain.pem` is read by its first
certificate, the one served). A TLS proxy in front of a loopback bind serves as well; its
certificate is the one devices see, and the App on a phone uses a Host only over a TLS key the
Host's identity signs. `proxy_certificate` is an advanced setting, off by default, for a proxy
you trust: it names the PEM file the proxy serves (its first certificate, read each time the
Host signs, so a renewal is followed), and the Host signs that key as its own. That brings the
proxy into what devices trust: it decrypts the management traffic passing through it, and the
signature says the Host authorized the proxy's key, not that the traffic reaches the Host
end-to-end. `url` is the address `host pair` and
the Host's signed routes give clients, such as a proxy's or this machine's name; unset, it is the listening address, and
unknown when the Host listens on every address (`0.0.0.0`, `::`), which no client can connect to. A `start` whose Host cannot open its local entry or
network entry (the port in use) runs without it, the local socket still there; `host start` stops
instead.

For diagnosis, `ALPHAAVATAR_HOST_ACCESS_LOG=1` in the Host's environment has its network entry log
one line per request: when it began (`at=`, ms since the epoch), its method and path (never the
query), status, duration and the caller's address. Off by default; the iOS App workflow turns it
on.

## `host status`, `host stop`, `host restart` and `stop`

- `host status` shows the running Host: its version, protocol revision, build, home, network URL,
  identity fingerprint, its Avatar's state and, after a failure, the failure's stage and reason. `--json`
  prints what the API's `/api/host/status` answers.
- `stop` stops the Avatar and waits until its run has released what it owns. With no Avatar
  running it says so and exits 1.
- `host stop` stops the Host and waits until it has released the application home.
- `host restart` starts the running Host again as it was started, with the packages `current`
  holds: what Setup installed since it began, which its Avatar uses only once it starts again. It
  first checks that those packages start, stopping nothing otherwise; then it stops the Avatar, its
  sessions ending, closes the Host whole and starts it again in the same process, its arguments
  and environment as before. A running or starting Avatar is stopped only with `--stop-avatar`;
  without it the command says so and stops nothing. Once a restart is accepted, the Host takes no
  new work from anyone (an Avatar start, an installation, a credential write: `host_stopping`,
  503) until it ends; one that fails takes new work again. It waits until the Host answers again,
  a new start. A Host that `start` or `dev` began, bound to its Avatar, ends with it and is not
  restarted. An App asks the same (`POST /api/host/restart`).

These exit 1 when no Host runs for the home. They exit 1 too when the running Host is of another
release version or protocol revision than the CLI, as one still running from before an upgrade
is: the CLI says which is older and to stop the Host and start it again from this version (or,
when the Host is the newer, to use its CLI). `host stop` still stops such a Host: its API refuses
this CLI, so the CLI sends its process SIGTERM, which stops a Host of any version. A Host
receives SIGINT and SIGTERM whatever signal mask its launcher left it (an application's thread
can start it with them blocked).

`host locate` prints JSON for a tool that manages the Host, as the macOS desktop application does:
the application home, chosen as `host start` chooses it; this CLI's release version and protocol
revision, which its requests to a Host carry; and the Host running for that home, as its run file
names it (its socket, local entry, process, version), or null. It asks the Host nothing.
Whenever it can tell whether a Host runs for the home, it exits 0 with that JSON. While a Host
holds the home's lock but its run file cannot be read, as when the Host is starting or stopping,
it prints no JSON, says so on stderr and exits 1: that does not mean no Host runs, and a tool
asks again a moment later.

## The Host's identity

A Host is its identity key: a P-256 key it makes on its first start, kept in
`settings/host/identity.key` (readable only by you) and never replaced. Its ID (`host_id`) and its
fingerprint, which `host pair` and `host status` show as `identity`, follow from the key. A key
that cannot be read stops the Host (invalid settings) rather than making it another Host;
removing the file makes it a new Host, which every device must pair with again.

- **Its document.** `GET /api/host/identity` answers a document the key signed: the Host's ID and
  key, the TLS keys its clients see (its network entry's certificate's, or its proxy's), its routes (`url`, or its network entry's address, and on every address
  this machine's address on its local network; never the local entry, which only its own page uses), its release version and protocol revision, a
  sequence number and its validity (24 hours, issued again every 12). The sequence grows whenever
  the keys, routes or versions change; it is kept in `settings/host/identity.json`. A device refuses a
  document that has expired, one older than one it has seen, and, over a pinned connection, one
  that does not list the TLS key that connection presented.
- **Its challenges.** Before every request that carries a device's credential, the device sends a
  fresh nonce to `POST /api/host/challenge`, with the origin it reached and, where it sees it,
  the TLS key the connection presented. The Host's identity signs the nonce with that key only
  when it is one of the keys it signs as its own (on the network entry; the local socket and the
  local entry present none), and with the origin only when it is one of its routes, or, through
  the local entry, that entry's own origin: a proxy presenting a key of its own gets neither. A device sends its credential only over a connection whose
  binding it checked, never on the strength of the public `host_id` alone.
- **On a device that sees TLS keys** (the App on a phone), every connection is bound to its key,
  whoever vouches for its certificate (an authority, or none): the document must list the key
  the connection presented, the challenge must be signed for it, and every request after it,
  the credential's included, is held to that key, any other refused before anything is sent.
- **Moving without pairing again.** A new address, or a new TLS key, is followed by a paired
  device once the identity signs them; a new identity key is another Host. A browser sees no TLS
  key: there, a certificate the browser trusts, and the origin the identity signs, are what a
  connection is checked by (a weaker binding than a key's), and a page that is not a secure
  context cannot check a Host at all, so it sends nothing.

## Pairing devices

A device, such as the App on a phone, pairs once and then holds a credential of its own making;
the Host keeps only its hash:

1. On the Host's machine, `alphaavatar host pair` creates a one-time code and shows it with the
   Host's network address, identity fingerprint and TLS key, and as an invitation: a QR code and
   the link it holds (`alphaavatar://pair?...`). The code lasts 10 minutes; a new one replaces it.
2. The device scans the code with its camera or opens the link (or has its address and code
   entered by hand, and compares the identity fingerprint it found with the one shown), checks the
   Host's signed identity, makes a request ID and a credential and keeps them, then sends the code
   with a name and the credential's hash under its own request ID. The terminal shows the
   request: the device's name, its request code and the scopes it asks for. The request code is
   six digits the Host chose at random for it, none another waiting request's; the device shows
   the same. It is no secret and never typed; the request's ID stays a detail.
3. Compare the request code with the one the device shows, then approve or reject. Without a
   terminal, `host pair` prints the code and exits; decide with `--approve REQUEST` or
   `--reject REQUEST`, which show the request first. An approval names the request as shown: its
   request code, the hash of its credential and its scopes; the Host refuses one that differs
   (`pairing_mismatch`).
4. Approved, the device confirms with its credential that it holds it; `host devices` marks a
   device not confirmed yet as `(unconfirmed)`.

An invitation (version 2) holds the Host's identity key, the code, which of the Host's codes it
is (`g`, its generation) and when it ends, the routes to
reach it, and its TLS key when it serves its own certificate; never a credential. It is no
network path: an address must be reachable from the device, so `--url` names another one, such
as the HTTPS address of a proxy or a private network the device reaches the Host by. An address
is HTTPS, or plain HTTP on the Host's own machine only. A Host listening on every address names
this machine's address on its local network, of the family it listens on (`::`: IPv6); when there
is none a device can reach, it makes no invitation and says so. After that address come the
Host's other routes an invitation may name (`url`, and its local network address): the App tries
them all, a local network's first, and takes the first over which the Host proves its identity;
it keeps the routes the Host's signed document lists, so a changed local address is followed
without pairing again.

A request is the device's: the same request ID with the same content, sent again after an answer
was lost, finds the same request (a wrong code is not counted twice); the same ID with other
content is refused (`request_conflict`) and gets nothing. A request naming its invitation's code
generation after that code ended (a new code made, the Host restarted) is told so
(`pairing_unavailable`) and never counted as a wrong code against the current one. A credential a
paired device holds already is refused as a new request (`already_paired`): that device confirms
instead, as after an answer lost and a restart. Only the request's own credential reads
its state or withdraws it, and whether it expired is the Host's to say. Approving, rejecting, the
device withdrawing and the code ending are decided one at a time, and the first decision stands:
withdrawn first, the request cannot be approved; approved first, withdrawing is refused
(`already_approved`) and the device revokes itself instead. An approval is decided as it begins,
and storing the device is its commit: it neither lapses nor is undone by wrong codes meanwhile,
and once its write begins it is finished, approved and stored alike, even if its caller is
interrupted; a write that fails approves nothing, and the request then ends as it would have
meanwhile: expired if its time is up, invalidated if its code was lost (wrong codes), else
still pending. The code is used up by the approval. Rejecting invalidates the code, as do ten
wrong codes. Codes and undecided requests end with the Host: after a restart a device that was
approved confirms by its credential alone, and one the Host knows no device for is told it is
unknown, which says nothing of whether it was approved before (it may have been, and revoked
since). Paired
devices are kept in `settings/host/management.json` (format 3, with the first authorization's
state), each with its credential's hash only, until `alphaavatar host devices --revoke DEVICE` or
the device revokes itself. Format 2 is read with its devices kept, the state found once from them
and stored; devices of an earlier development build's format are dropped when the Host starts, and
pair again; a store the Host cannot read, or of a newer format, stops it rather than being taken
for one without devices.

| Scope | Allows |
| --- | --- |
| `manage` | Configuration, credentials, Doctor, the Avatar, operations; the default |
| `pair` | Pairing codes, pairing decisions and the paired devices |

The Host's own lifecycle (`host stop`) stays with its local user.

### The first device, on the Host's computer

A browser on the Host's own computer, opened at the local entry, asks as the first device without
a code: the same request as above (its own ID and credential, kept before it is sent, its request
code compared), made at `PUT /api/pairing/local/{id}` and decided by the Host's own user alone:
on Linux in a terminal (`alphaavatar host pair` shows it waiting; or `--approve REQUEST`,
`--reject REQUEST`), on macOS in the AlphaAvatar application's Devices & access, with the
operating system verifying whoever decides (built, not yet accepted on a real Mac). It asks for
`manage` and `pair`.

- **Open until a device holds `pair`.** The approval granting `pair` closes the first authorization
  in the same write as its device, and only then are other local requests still waiting
  invalidated: that approval, and no later one. Revoking devices, even the last, never opens it
  again.
- **Closed refuses new requests only.** A request made before is still found, repeated under its ID
  and confirmed: after a Host restart its device confirms by its credential alone, as any approved
  device does.
- **One waiting at a time** (`local_request_pending` for another); a closed one refuses with
  `bootstrap_closed`.
- **Reopened by the Host's own user:** `POST /api/pairing/local/open` (its local socket only) opens a
  window for one request, for 10 minutes, after which it ends; a Host restart ends it too. Opening
  again (a second click, a retry after an answer lost, two at once) answers the window open as it
  is while it has no request or its request still waits; a new one opens only once that request
  was decided or ended, so no request is left waiting where nothing can approve it. Approving any
  other request (an invitation's, granting `pair` or not) leaves it and its request as they are.
- **Closed again before its time:** `POST /api/pairing/local/close` (the local socket only) closes a
  window the Host's own user reopened, while no request waits in it: no request comes in it any
  more. A request already received stays to be decided, and the first authorization's window is
  not closed by anyone.
- **Each open or close is an operation** of an ID its caller made (`{"operation": ...}`, 22
  base64url characters): the same ID again answers what it did, never a second window, and
  another kind of operation under it is refused (`request_conflict`). What became of one is read
  by that ID (`GET /api/pairing/local/operations/{operation}`, the local socket only): `pending`
  while it waits for the decision lock (a reading of the window then shows none, which proves
  nothing), `done` or `failed`; the window it opened or left, with how it ended since (`ended`:
  `expired`, `closed`, or `taken` by an approved request); and the one request made in it, with
  its state. Operations live in memory: after a restart the Host answers `not_found`, which says
  it does not know, never that nothing was done.
- **Answers name their Host:** the pairing list (`GET /api/pairing`), an operation's record and a
  request's decision each carry the `host_id` of the Host that answered, so that a caller reaching whichever Host answers a socket
  never combines two Hosts' answers (another Host's devices say nothing of this one's approvals).
- **The Host application's window:** that application says whether its window is shown
  (`PUT /api/pairing/local/window`, the local socket only); a first device waiting on this
  computer reads it (`host_window` in `GET /api/pairing/local`), so it can say the window was
  closed. Closing it decides nothing. Null until an application says so after the Host started.
- **What became of a request:** `GET /api/pairing/requests/{id}/decision?credential_sha256=`
  (whoever decides requests) answers two facts. The request, while the Host keeps its record
  under that ID and hash (until the Host restarts): its state is the decision's history, so an
  approval stays recorded even after its device was revoked. The device holding that credential
  now: its current access. After a restart only the device is known, and neither tells whether
  it was approved before. It reads; it never decides again.
- An approval rechecks all of it under the one decision lock every approval takes.

## Remote access

How paired devices reach the Host from elsewhere: three ways, each its own switch of one setting.
Any paired device reads it; only the Host's own user changes it, through the local socket (the CLI,
the desktop application's window, its verification first): a device, whatever scopes it holds, is
refused (`forbidden`).

- **Devices on this network** (`nearby`): the Host listens on its network entry and announces it
  there (DNS-SD, `_alphaavatar._tcp`, its `id` the Host's host_id) through the system's own
  responder: `dns-sd` on macOS, `avahi-publish` on Linux (none: not announced, said so; devices
  can still use an invitation). Being announced makes the Host a candidate only: a device that
  finds it proves its identity and pairs as at any address (the code, the owner's approval).
- **From outside its network** (`outside`): the gateway is asked for mappings, below.
- **Through a relay** (`relay`): the Host links to the relay service its settings name
  (`management.relay`; [`host relay`](#host-relay) runs one, deployed by whoever operates it) and publishes the relay's route (`https://<relay>/v1/hosts/<host_id>`) while
  linked. A device takes it only once its direct routes failed, through the relay by HTTP
  CONNECT, the TLS still ending at the Host's own key: the relay sees who connects and how much,
  never the content, and is no source of identity. With no relay named, the switch is on and
  `unconfigured`.

The Host publishes the routes each way opened in its [signed document](#the-hosts-identity), and
a device tries them as it tries any other route, proving the Host's identity over each before
anything secret is sent. Whether any network lets a connection in cannot be promised: a router
behind the carrier's NAT (CGNAT), one that answers no mapping protocol, a provider that blocks
incoming connections, or a phone network that reaches no IPv6 address all keep the direct ways
from working; the relay then is the way left.

- **The setting** (`settings/host/remote.json`) is declarative and versioned: a client writes
  the whole access it allows (`nearby`, `outside`, `relay`) over the revision it read, under a request ID of its own (22
  base64url characters); the Host writes it once, its revision one higher. A request whose answer
  was lost is read back by that ID (`GET /api/remote/setting?request_id=…&base_revision=…`):
  `applied` (at which revision), `not_applied` (every change after its base is kept, and it is
  none), or `unknown` (older than the 16 changes kept), with the setting as it is after that
  answer. Reading back waits for a change being written, and is the Host's own user's, as changing
  it is, since it may write: `not_applied` is final. A request whose base revision is
  still the setting's is sealed first, by a change of no effect at the next revision, so that,
  arriving late, it meets `revision_conflict`, however many requests are read back and however
  often the Host restarts; one whose base is gone already never needs it. Sent again, the same
  request changes nothing; another change under its ID is refused (`request_conflict`), one
  over a revision no longer held too (`revision_conflict`). A setting that cannot be read, or
  whose store is of another version or has a field of another type or range (the text `"false"`
  for a boolean, a time in milliseconds), leaves remote access off and its setting unknown,
  never written over; the Host still starts. One exception: a store of version 3, written before
  devices on this network and the relay, its one switch `enabled`, is read as from outside alone
  (its request IDs and revisions as they were, so a change it holds is read back as before) and
  written as version 4 with the next change.
- **What each way opens.** An entry set (`bind`, and the `url` with it) is the Host's settings'
  and is open whatever remote access is. With none set, remote access opens one of its own: on
  every address at `port` (IPv4, and IPv6 where this machine has it) while devices on this
  network or from outside are allowed, and only then are its direct routes published (this
  machine's address on its network, `management.url`); for the relay alone, on loopback only,
  reached by the relay link and published by the relay's route alone; with the relay alone and
  no relay service set, nothing at all: a relay that cannot be used never opens direct ways
  instead. A switch that changes how wide it listens closes the entry (its connections end) and
  opens it again. A `bind` on loopback is a TLS proxy's to expose: remote access then has no
  entry of its own (`listener_unavailable`). After each change the relay's copy of the Host's
  document is refreshed. From outside, it asks the gateway to let connections in, by PCP (RFC 6887),
  then NAT-PMP (RFC 6886), then UPnP-IGD, the protocol that held the last mapping first. It renews
  each mapping halfway through its lifetime (two hours asked), reads the network again every five
  minutes to follow a new address or prefix (removing a mapping that leads nowhere and mapping
  again), and tries again later and later (30 seconds up to 15 minutes) when nothing could be
  published. Disabled, or the Host stopping, it removes its mappings (each given a few seconds; one
  not removed ends with its lifetime) and closes the entry it opened. The setting stays: a Host
  started again keeps remote access as it says.
- **Its routes**: the outside IPv4 address and port a gateway mapped, published only when that
  address is public (a carrier's, 100.64.0.0/10, or a private one beyond another router reach
  nothing from outside, and their mapping is removed again); and this machine's global IPv6
  address, published as it is, with its router asked to let connections in (PCP, or UPnP IGDv2's
  firewall control). A mapping is the Host's to remove from before anything is awaited for it
  (asking for it, renewing it or removing it: canceled meanwhile, it stays owed), kept by the
  network it is on, its gateway and what removing it needs, until proof clears it: never made
  (a request never sent, sent where nothing listens, or refused when nothing was owed there
  before); held (a grant, PCP's by its nonce, NAT-PMP's by this machine's port; for UPnP only
  when nothing was owed there before, as AddAnyPortMapping may have made another, a renewal's
  too); or removed (an answer removing it, which PCP and NAT-PMP also give for one they do not
  hold, or two passes in a row through the UPnP gateway's whole list reading the same entries in
  the same order with nothing of the Host's in them beside the one held: a gateway keeps its
  list contiguous, not in order, and may fill a removed entry's place with any other). A refusal
  proves nothing, "not authorized" included (it may be the gateway's policy or a static mapping,
  RFC 6887 §7.4), and neither does a gateway's own failure, an unanswered or canceled request, or
  passes that differ or stop at a step's bound: what is owed is kept and removed at the next
  reading of that gateway or the next close there. A network is told by its gateway's address
  and link-layer address (one address is many networks' gateway: 192.168.1.1), else by readings
  that found nothing changed; another network's gateway is never asked about what is owed on
  the first (it would answer "removed" of a mapping it never held), and a gateway is asked only
  from the address a mapping is for (an address no longer the machine's: nothing is sent). Back
  on a network, its gateway is asked by what it is owed (PCP by the same nonce, renewing the
  mapping it holds). UPnP mappings are removed only where the gateway lists them as this Host's
  (TCP to this machine's address and port, under the Host's description), never by the port
  asked for alone, which another device may hold; this Host's mappings an earlier run left
  there are owed passes the first time the gateway is asked. The Host's document lists every
  route with its others (a set: its sequence rising when they change), and so does
  every invitation.
- **Which ways in it opens and closes**: those it published (its own entry, a mapping, the IPv6
  address), and, with no `bind`, `management.url` with its own entry. A network entry the Host's
  settings set (`bind`, and `url` with it) stays open whatever remote access is, and so does the
  local socket and the local entry: turning remote access off never closes them, nor says every
  way in is closed. The status and every invitation name each route with its source
  (`configured`, `automatic`, or `asked` for an invitation's own address), what its address
  reaches (`public`, `private`, `cgnat`, `loopback`, or `named`), and whether remote access opens
  and closes it (`switched`).
- **A server at a public IP or EIP** (a cloud machine, say, whose own address is private and
  whose gateway answers no mapping protocol): its public address is `management.url`, with the
  network entry set or remote access's own (`alphaavatar host start --bind 0.0.0.0 --url
  https://203.0.113.10:8092`, or the same in the settings; the provider's firewall or security
  group lets that port in). It is then a candidate route from outside, in the document, the
  invitation and the status, whether or not a gateway maps anything; the owner makes an
  invitation (`alphaavatar host pair`), a phone scans it, proves the Host's identity and pairs, and
  connects by it from then on. A name, a dynamic DNS name or a forwarder in front is the same
  `url`.
- **Its status** (`GET /api/remote/status`) is the Host's word, read apart from the setting.
  A setting is saved first and applied after (devices on this network announced or withdrawn,
  the relay linked or closed, the network read): the status's `revision` is the setting's revision
  fully applied when it was read, kept at the one before while applying and if applying fails
  partway, and `nearby` and `relay` say how those services run (a relay still closing is still
  linked), never what the setting asks. Its state:
  `off`, `checking`, `candidate` (routes published), `unavailable` with why (`cgnat`,
  `double_nat`, `gateway_unsupported`, `mapping_refused`, `no_network`, `listener_unavailable`,
  `address_unknown`), or `unknown` (a reading failed); what it read of the network, each fact with
  its own time; the mappings it holds on its network now; `nearby` (announced or not, why, and
  since when, `at`); and `relay` (its state, service, route, last problem, since when; while
  linked, when the relay last took the document the Host publishes now, `published_at`, null
  until it has, and why the current one is not there, `publish_problem`: cleared once the relay
  holds the document the Host makes now, a failure since recovered never kept as current, a
  document not yet confirmed never counted as published). Each time is the Host's
  own clock. It never says a route is reachable: a mapping granted, an
  address found or the Host's own reading are candidates only. Only a device that reached a route
  from another network can verify it, and the App keeps that evidence on the device (its network,
  the route, the result and the time).
- **What anyone may ask the network entry is limited**, per peer (an IPv4 address, or an IPv6
  /64): cheap reads (`/hello`, the identity, a challenge, a pairing request's progress) 200 at
  once then 10 a second; a pairing code submitted, or a credential refused, costs 20 of them. Past
  that, `429` (`rate_limited`) with `Retry-After`. Such a request's body is at most 16 KiB (`413`,
  `too_large`). The local socket and the local entry are never counted, and the first device's
  request without a code is never taken over the network entry.
- **Your own domain** (a dynamic DNS name, a certificate an authority signs, a proxy in front) is
  advanced, through `url`, `tls` and `proxy_certificate`; the ordinary path needs none of it.

## `host relay`

A relay is where a device reaches its Host when no direct route does (the Host behind a
carrier's NAT, say): both connect out to the relay, and the relay splices their connections. It
also keeps each linked Host's latest signed document, so that a device whose saved routes all
stopped working can read where the Host is now.

The relay is trusted with neither identity nor content. A device's connection to the Host is
the same TLS as on any route, ending at the Host and pinned to its key: the relay passes
ciphertext. A document read from the relay counts only once the device verified it with the
Host identity it saved. What the relay does see: which Host is linked, which addresses tunnel to
it, when, and how much passes.

### Who runs it, and what it takes

The relay is a separate deployment, made once by whoever operates it: not a step for the people
who pair a device with a Host. It is not deployed by the Host, and nothing configures a cloud
server, a DNS record or a security group for it. Its operator:

1. Runs it on a server both the devices and the Host reach: a public address (an EIP, say), and
   a name in DNS for it.
2. Gets a certificate for that name that a system certificate authority signs (Let's Encrypt,
   say): devices check the relay's certificate as the system does.
3. Opens the relay's port (443 by default) to the internet in the server's firewall and the
   cloud provider's security group.
4. Writes its settings file (below) and runs `alphaavatar host relay --config FILE`, under a
   service manager of their choice (none is packaged for it yet).
5. Gives each Host's owner the relay's URL and, when the relay asks for one, a token. The Host's
   settings name them:

   ```yaml
   management:
     relay:
       url: https://relay.example.org   # https, its host and port only
       token: …                         # When the relay links only Hosts with a token
       ca: /path/to/ca.pem              # Only for a relay whose certificate no system CA signs
   ```

   Then remote access's relay switch, in the AlphaAvatar application on the Host's computer (its
   owner's), lets the Host link to it.

### Settings

```yaml
url: https://relay.example.org     # Where Hosts and devices reach it (what Hosts sign)
listen: 0.0.0.0                    # The address it listens on (default 0.0.0.0)
port: 443                          # Its port (default 443)
tls:                               # PEM files: a certificate a system CA signs for url
  certificate: /etc/alphaavatar-relay/fullchain.pem
  key: /etc/alphaavatar-relay/privkey.pem
tokens: []                         # Operator tokens a Host links with; empty: any Host
keep_days: 30                      # How long a Host's document is kept after its link ends
limits:
  hosts: 1000                      # Hosts linked at once
  streams_per_host: 16             # Tunnels to one Host at once
  connections_per_address: 32      # A device address's tunnels and reads at once
  connections: 4096                # Connections of any kind at once
```

Without `tls` it speaks plain HTTP, for a TLS proxy in front of it on the same machine: then it
listens on a loopback address only, unless `plain: true` says the proxy is elsewhere on a
private network. Settings it cannot take stop it before it listens, saying which (exit code 2);
an address it cannot listen on, exit code 1; SIGINT or SIGTERM end it (0).

### How it works

- **A Host links** with `GET /v1/hosts/<host_id>/link` and `Upgrade: alphaavatar-relay-link/1`,
  then one JSON object per line. The relay sends a challenge; the Host answers with its identity
  key and its signature over the challenge, its host_id and the relay's URL (a signature made
  for one relay links at no other), and the token when the relay asks for one. The relay checks
  that the key's hash is the host_id and the signature is the key's: anyone else's link for that
  host_id is refused. A newer link of the same Host replaces an older one.
- **A device tunnels** with `CONNECT <host_id>.relay.invalid:443 HTTP/1.1`, the standard HTTPS
  proxy request. The relay tells the Host over its link; the Host opens a stream for it
  (`GET /v1/hosts/<host_id>/streams/<id>`), which the relay splices to the device's tunnel. The
  Host splices its stream to its own network entry, so the device's TLS ends at the Host.
- **A device reads a document** with `GET /v1/hosts/<host_id>/document`: the document the Host
  last published and its signature, or `404`, both with `Access-Control-Allow-Origin: *` (public
  signed data, no credentials), so that a page in a browser can read it too. The Host publishes
  it when it links, when its routes change, whenever it differs from the one the relay last took
  (checked every 5 minutes), and every 6 hours; the relay answers each publication in order
  (`published`, or `refused` and why), and keeps the highest sequence the Host signed of itself.
  A document the Host could not make, or one refused, is tried again later (1 s to 60 s); a
  publication that could not be sent ends the link, which is made again and publishes first.
- **The Host links again** after its link fails, later each time (1 s to 60 s, jittered, however
  many times it failed), the count started again once linked, and publishes its relay route
  (`https://relay.example.org/v1/hosts/<host_id>`) only while linked.

Answers: `404` for a Host not linked, `429` past a device address's or a Host's tunnels, `503`
when the Host's link ended or no more Hosts can link, `504` when the Host did not open a stream
within 10 s. Timeouts: 10 s for a head, a TLS handshake or a Host's answer to its challenge;
a link with nothing from its Host for 90 s (the relay pings every 30 s), a tunnel with nothing
either way for 300 s (a tunnel carrying data one way only is never idle), a write its reader
does not take for 60 s. The Host's side of each stream keeps the same limits.

### Not done yet

- Documents are kept in memory: a restarted relay has none until each Host links again.
- No service unit, package or container image is provided for it, and nothing makes its
  certificate: its operator sets up the server, the name, the certificate and the port.
- Its limits count connections, not bandwidth: no rate or quota per Host.
- There is no zero-configuration path: neither the relay nor a cloud server for it is set up by
  the App or the Host.

## The macOS desktop application

AlphaAvatar for Macs with Apple silicon (`packaging/macos`) is the App in a desktop application of
its own: it holds its runtime (a Python, the Host and its base packages) and the App's Web export,
so a person needs no terminal, Python, Node or browser. It is the first release's platform for an
ordinary person's Host, not a lasting limit; Linux keeps this CLI path for servers, and the Web
App is for Linux developers and demos.

- **This computer's Host, with no pairing:** opened, the application uses the management service
  running for this user's application home (`host locate`), else starts its own (`host start`),
  and links the App's window to it through the Host's local socket, the channel of the Host's own
  user. Only the reads a managing App makes pass the link (`/hello`, the identity document, status,
  Avatar, configurations, operations); nothing that decides access does. No address, port, code,
  approval or prompt; no credential is made. The App checks the Host's signed identity as any
  Host's, saves it as this computer's Host, and finds it again after a restart or an upgrade. A
  socket that is not this user's is not used; another Host found on this computer than the one
  saved is not connected to, and the App says so. Other Hosts stay connected at the same time,
  and the Host the user chose to manage is never changed.
- **Its management service:** quitting the application stops only a service it started; Stop
  management service (its menu) stops the Host whoever started it. Closing a window stops nothing.
  The management service is not the Avatar: starting it starts no Avatar. A port in use stops its
  start, said so: never another port.
- **Devices & access, its own window:** opened from the App, from the menu, or when a browser on
  this computer asks for access. Reviewing a request: the comparison code, the client's name (its
  own, not an identity the Host checked) and the access asked for; approving, the application
  reads the request itself, has macOS authenticate whoever uses the Mac, reads it again, and
  approves it only as shown (`comparison_code`, `credential_sha256`, `scopes`). Cancelled or
  failed, nothing is decided. A decision is written down before it is sent, found again after the
  window closes or the application restarts, and a result not known is read from the Host
  (`decision`), never decided again. Verified, it can open the local window for one browser
  request for 10 minutes (and close it again), review the devices (`GET /api/devices`: read only
  while the verification lasts, which the window tells its page without asking the Host), create
  an invitation (`POST /api/pairing/codes`, named by an operation; one whose answer was lost is
  asked about, never made again) and revoke a device (`DELETE /api/devices/{id}`), each naming its
  Host; a request made
  with that invitation is reviewed and approved the same way. A request page names the Host its
  request came from, and the application's name for it only when they are the same Host. An invitation naming only this computer's
  loopback is not offered: another device needs the Host on the network. Its bridge answers that
  window only; the App's window has none of it. A device granted `pair` does the same from its own
  App, in the Host's Settings; one with `manage` alone is refused by the Host.
- **Its data:** the App's records in `~/Library/Application Support/AlphaAvatar`, its secrets in
  the Keychain (this device only), never a browser's storage. The Host's home is the same
  application home the CLI uses, outside the bundle: replacing the application (an upgrade) keeps
  the Host's identity, its devices, their keys and its data. A release checks it on the release
  Mac: a build of the same source with a build number one higher put in the installed one's
  place opens as that build, the same Host, the App's record of it kept and nothing paired again;
  and the upgrade from the latest earlier release that carries a macOS build, checked the same
  way once a release carries one (none does yet).

A build is installable for a person only once signed with a Developer ID and notarized
(`build.sh --identity`, `notarize.sh`), as a release's are, on the release Mac; the daily check
builds a development bundle signed ad hoc, never delivered.

## The management API

JSON over HTTP, the same on the local socket, the local entry and the network entry. Its contract is exported
from the Host's protocol models
(`avatar-host/alphaavatar/host/service/management/api/contract.json`): every endpoint, who may call
it, what it reads and answers, its refusals, and for an operation how repeating and canceling it
behave. The App's types and validation are generated from it, and its protocol revision is the
hash of all of it.

- **The bootstrap first.** `GET /hello` needs nothing and carries no secret: `{product, version,
  protocol, build}`, the release version and protocol revision a client compares with its own,
  and the Linux package build, for diagnosis only.
- **Every request under `/api/`** carries `AlphaAvatar-Version` and `AlphaAvatar-Protocol`, and is
  answered only when both are the Host's: without them it is refused with 400
  (`version_required`); with others, with 426 (`version_mismatch`, its `details` naming both sides'
  version and protocol), before anything runs. The CLI's requests on the local socket are checked
  too. A different release is refused whichever is older: there is no compatibility layer, and no
  `/v1/` path.
- **A request may name its Host:** `AlphaAvatar-Host` with a `host_id`. Another Host refuses it with
  421 (`other_host`) before anything runs, so that a caller reaching whichever Host answers a
  socket (the desktop application, after this computer's Host was replaced) never changes or
  reads another one than it means. A request naming none is answered as before.
- **Every change is JSON:** a `POST`, `PUT`, `PATCH` or `DELETE` carries `Content-Type:
  application/json` and an object, `{}` for one of no fields; anything else is refused before it
  is read (415, `invalid_media_type`), on every channel.
- Over the network, a paired device sends `Authorization: Bearer <credential>`, the credential it
  made when it paired, after a [challenge](#the-hosts-identity) on the same connection. A refusal
  answers
  `{"error": {"code", "message", "details"}}`, with 400, 401, 403, 404, 409, 413, 422, 426 or 429
  as its code says: `avatar_running`, `revision_conflict` and `operation_in_progress` are 409, for
  instance; `rate_limited` is 429, with `Retry-After` and its `details` saying the seconds.

| Route | Scope | Does |
| --- | --- | --- |
| `GET /hello` | anyone, no version | The product, its release version and protocol revision, and its build |
| `GET /api/host/identity` | anyone | The Host's document, signed by its identity key: ID, key, TLS keys, routes, versions, sequence, validity |
| `POST /api/host/challenge` | anyone | A device's nonce (and the origin it reached), signed by the identity, bound to the connection |
| `GET /api/host/status` | manage | The Host, its protocol revision and build, its Avatar and the operations running |
| `POST /api/host/restart` | manage | Restart the Host as an operation (`host.restart`): `stop_avatar` for a running Avatar (`host restart`, above) |
| `GET /api/avatar` | manage | The Avatar's state, its run (what it loaded, the revision of each file read, its failure), the runtime's status while it runs, and `restart_required` when a file it read has been saved since |
| `POST /api/avatar/start`, `/api/avatar/stop` | manage | Start (`target`, `overrides`) or stop the Avatar, as an operation; a start's operation names its `run`, and a stop given `run` stops that run only. A start given `reviewed` (each file's revision as its caller reviewed it, by the name it is chosen by, such as `{"bundles/home": "sha256:…"}`; a bundle reached through a link inside the home keeps its own name) checks the bytes it loads against them: one saved since, even after the start was accepted, fails it (`configuration_changed`) before anything runs. While an installation has switched `current` since the Host began, a start is refused (`restart_required`, 409, with what it runs and what `current` holds) until the Host restarts |
| `GET /api/configs` | manage | Bundles and profiles with their revisions (one a link leads outside its directory is not one), and the default bundle |
| `GET`, `PUT /api/configs/{bundles\|profiles}/{name}` | manage | A file as written, or its text saved over the `base_revision` it was read at, as an operation; a profile's `{name}` is its whole path, such as `my-avatar/plugins/foundation/voice/main` |
| `POST /api/configs/bundles` | manage | Create a bundle and its profiles, as `config init` does: the default where none is set; with `create_only`, never the default (`default_bundle` null where none is set), enabling it asked apart |
| `PUT /api/configs/default` | manage | Choose the default bundle. Given `reviewed` (each file's revision as a check read it: its result's `files`), only while the files the bundle reads now are those: compared under the configuration lock every write takes, so none lands between; a name no bundle may have is refused first (`invalid_name`, 400); a file changed or added since refuses it (`configuration_changed`, 409, `details.files`), the default as it was. Without it, chosen as `config` chooses one |
| `POST /api/configs/check` | manage | `config check` of a configuration, as an operation, item by item (`config check --report`): while it runs, its operation's `checks` hold each check as it stands (`items`, by a stable `id`, in the order first reported, each with its `sequence`), their `total` once the configuration loaded and its parts are known, and the count of changes (`sequence`); ended, they are its result's (`check.checks`) and `checks` is null. Given `credentials`, the credentials the configuration needs are checked too, as start reads them (`--credentials`); given `reach`, each service its parts declare they reach as they run is reached, its server answering a connection, nothing asked of it and no credential sent (checks of kind `reachability`, an address that is a credential never shown; `--reach`); given `keep` (`files`, `environment` and `checks`, as an earlier check's result answered them), a part's check that earlier passed is not run again where the files it reads and the environment installed are unchanged (`unchanged`; `--keep`). Its result answers the environment installed as it ran (`environment`). An answer is never valid with a check failed or not run: a service not reached (`unreachable`), whose reaching cannot be told here (`unverifiable`: the proxy for it asks for credentials, is not an HTTP proxy, or says neither way), or the parts' declarations not read fail as a part's check does; reachable means a connection was taken, never that a key, a model or a call works. Lists and the Host's status leave `checks` out |
| `GET /api/setup/parts` | manage | Each setting that selects an implementation, with what it can select here: each implementation, whether it is installed and the package that installs it; and the environment the Host runs, with a restart pending to use another |
| `GET /api/setup/upgrade` | manage | How the last upgrade of the Host's installation ended (Repair after an upgrade, below) |
| `GET /api/setup/bundles/{name}` | manage | A bundle as Setup's form shows it (Setup's form, below) |
| `POST /api/setup/bundles/{name}/review`, `.../save` | manage | A form's changes checked, or saved as an operation (Saving a form, below) |
| `POST /api/setup/bundles/{name}/plan` | manage | What installing for a form's changes would do, before it is asked (Installing what a form needs, below) |
| `POST /api/setup/bundles/{name}/install` | manage | What a form's changes need installed, installed as an operation (Installing what a form needs, below) |
| `GET`, `PATCH /api/credentials` | manage | Where each credential comes from; store (`set`) or remove (`remove`) stored ones in one commit, as an operation (`credentials.write`) |
| `GET /api/credentials/sign-in`, `POST /api/credentials/sign-in` | manage | The services credentials can be filled from by signing in, with what an earlier sign-in left; sign in to one as an operation (`credentials.sign_in`, below) |
| `GET /api/credentials/sign-in/{operation}`, `POST .../choice` | manage, who asked | A sign-in's current step (the page to approve, the account, the projects, what is saved now); the project chosen, once |
| `POST /api/credentials/sign-in/cleanup` | manage | Clean up again what earlier sign-ins left, those named in `forget` let go, as an operation (`credentials.sign_in_cleanup`) |
| `GET /api/doctor/checks`, `POST /api/doctor` | manage | Doctor's checks; run Doctor (`metrics`, `rounds`, `authorize`), as an operation |
| `GET /api/operations`, `GET /api/operations/{id}`, `POST .../cancel` | manage | Long operations: list (with where the Host's record of them stands), read (`?wait=` seconds for the next change), cancel |
| `GET /api/operations/requests/{key}` | manage | What became of the request named `key`: its operation, ended without its result, or none, with where the record stands; never starts anything |
| `POST /api/pairing/codes`, `GET /api/pairing` | pair | A new code and its invitation (at `url`, if given, then every route of the Host's document, each answered with its source in `routes`), named by `operation` (22 base64url characters): sent again while the Host keeps it, the code it made, never a second one. With `replaces` (the generation the caller last saw, or null), made only while that is still the current code; else `pairing_code_changed`, nothing made, so a creation arriving late never ends a newer code or its waiting requests. The current one and its requests |
| `GET /api/pairing/codes/operations/{operation}` | pair | What became of the code asked for as `operation` (`pending`, `done` with the code as it is now, `failed`); never makes one. `not_found`: no record of it now, which says neither that it ended nor that it was never made (it may not have arrived yet); the current code is left as it is |
| `PUT /api/pairing/requests/{id}` | anyone | A device's request under its own ID: the code, a name, the scopes and its credential's hash; the same again finds the same request |
| `GET`, `DELETE /api/pairing/requests/{id}` | the request's credential | Its state and, once approved, the device's ID; withdraw it |
| `GET /api/pairing/requests/{id}/decision` | pair | What became of a request, named by its credential's hash: itself while the Host has it, and the device holding that credential |
| `POST /api/pairing/requests/{id}/approve`, `.../reject` | pair | Decide a request; an approval names it as shown (`comparison_code`, `credential_sha256`, `scopes`); a local request is the Host's own user's to decide |
| `GET /api/pairing/local` | a visitor of the local entry | Whether a first device may ask now, and whether one request waits |
| `PUT /api/pairing/local/{id}` | a visitor of the local entry | A first device's request without a code; the same again finds it, closed or not |
| `POST /api/pairing/local/open` | the local user | Reopen the first authorization's window for one request |
| `POST /api/pairing/local/close` | the local user | Close a reopened window no request waits in |
| `GET /api/pairing/local/operations/{operation}` | the local user | What became of an open or a close, its window and its request |
| `PUT /api/pairing/local/window` | the local user | Whether the Host application's window is shown |
| `GET /api/devices`, `DELETE /api/devices/{id}` | pair | The paired devices; revoke one (asked again: revoked, or `not_found` once gone) |
| `POST /api/devices/self/confirm`, `DELETE /api/devices/self` | a paired device | Confirm it holds its credential; revoke itself |
| `GET /api/remote/setting` | anyone paired | [Remote access](#remote-access)'s setting (`nearby`, `outside`, `relay`, `revision`, the request that wrote it); with `request_id` and `base_revision` (the local user only), what became of that change (`access` the one it set) |
| `PUT /api/remote/setting` | the local user | The access allowed, whole (`nearby`, `outside`, `relay`, `base_revision`, `request_id`), written once |
| `GET /api/remote/status` | anyone paired | How remote access stands as the Host can tell it: from outside its state and why, the routes it publishes, what it read and the mappings it holds on its network now; `nearby` (announced or not, why, since when); `relay` (its state, service, route, last problem, since when, and whether the relay has its current document) |
| `POST /api/host/stop` | the local user | Stop the Host |

- **Operations.** Starting or stopping the Avatar, a check and Doctor answer `202` with an
  operation: `queued`, `running`, then `succeeded`, `failed` or `canceled`. Canceling marks
  `cancel_requested` until the work settles. Its `phase` says where it is; its `result` holds the
  run, the check's answer or Doctor's report with the revision of each configuration file it read.
  A canceled Doctor keeps the report of what finished. One Avatar start or stop, and one Doctor,
  at a time.
- **A request ID** (`Idempotency-Key`, 22 base64url characters the caller makes) names one
  request of one caller. Sent again, the same request from the same caller (the same endpoint, what its path names and
  body, as parsed) answers the operation it started, whatever its state, and nothing runs again;
  from another caller, or for another request, it is refused with `request_conflict` (409, the
  operation in `details`). The operation is recorded before the Host answers and before its work
  begins (`settings/host/operations`, see the
  [application home](../layouts/application-home.md)), so a request whose answer was lost is read
  back by its ID (`GET /api/operations/requests/{key}`), also after the Host restarted. An
  operation the Host was stopped under without settling it (killed, a power loss) is
  `interrupted`: whether its work changed anything is not known, so what it acts on is to be read
  as it is now. A Host stopping as usual cancels what runs, as before.
- **What is kept.** Running operations, and the last 64 ended whole; then up to 1,024 more ended
  without their result (a repeat of one is refused with `operation_ended`, how it ended in
  `details`); older ones are forgotten. Every list and read-back gives where the record stands
  (`journal`: `epoch`, `sequence`, `forgotten_through`; the `sequence` is only ever one the record
  holds, so within an epoch it never goes back, a restart included): a request ID found nowhere was never
  accepted only if a reading taken before the request has the same `epoch` and a `sequence` at or
  above `forgotten_through`; otherwise what became of it is not known. A request sent with that
  reading (`AlphaAvatar-Journal: <epoch>:<sequence>`, the same on every copy, and part of the
  request) is refused when its ID is found nowhere and the record has moved past the reading
  (`request_expired`, 409): a copy arriving late, after an earlier one ran and was forgotten, never
  runs the request a second time. Leaving or losing a connection never cancels an operation: only
  `POST .../cancel` does.
- **A configuration** is a bundle by its name or a file by its absolute path: a relative one is
  refused, as the Host would read it from its own directory. `alphaavatar start` makes a relative
  path absolute before it asks.
- **Revisions** are the SHA-256 of a file's bytes, line endings and all. An Avatar's run records
  the files its load read, as it read them; a check's and Doctor's result records them as they were
  before and after the command, `files` null and `files_changed` true when they changed
  meanwhile, as the command may have read either. A bundle or a profile named in the home is read,
  for its revision too, only where it really is in its own directory, as loading reads one: one a
  link leads outside it is never opened, and has no revision. The configurations listed leave it
  out; a check's and Doctor's result say `outside` in its place, as they say `missing` for a file
  gone or not readable, and hold nothing for a bundle so refused, past which loading reads
  nothing; a running Avatar counts it as changed (`restart_required`). Neither is a revision a
  start can be bound to (`reviewed`). A file given by its path is read where it is, a link out of
  the home too.
- **Saved is not running.** Saving a file's text checks only that it reads as loading reads a
  file (YAML, or JSON by its suffix, every value one its type can hold) and is a mapping: one that
  does not is refused with its line (`invalid_config_text`, 422), never its text; whether it is
  valid is the check's answer. A text is saved as an operation (`config.write`): checked, then
  recorded with the revision it is written over and the one it writes before it writes, under
  the caller's request ID when given, as every operation. No save starts or restarts the Avatar:
  a running one keeps what it loaded until it starts again, its `restart_required` and
  `changed_files` saying what it read has changed.
- **Setup's form** reads a bundle as start reads it, in a process of its own with this Host's
  packages, for a form to fill in and edit (saving it is below); reading saves nothing. In this Host's application home, the
  .env file and the credentials stored there are read first, then the bundle is chosen as start
  chooses it: one that is not there is refused as `not_found` (404), one that cannot be read as
  `unreadable` (500), and one whose file, through a link, is outside the home's bundles as
  `invalid_name` (400). What it asks and how is what the modules declare: the implementation each
  setting selects (`parts`, the value written, offered or not; each implementation installed or
  not, with the package that installs it where this Host's Setup installs packages, `installs`),
  each setting a selected part's implementation reads itself, as it declares it (its `init_config`;
  a mapping whose entries it reads, such as MCP's servers, each by its server schema), the Host's
  session backend's among them, with its JSON Schema (`settings`), and the Host's and the Avatar's
  (`schemas`), the capabilities, models and servers Setup asks (`switches`, `models`; a provider
  task's server of one's own and the variable of its key, `server_path` and `key_path`, and a
  server setting's key variable, `key_path`, where their modules declare them), the credentials the parts read and those their settings name, such as an MCP server's
  headers, by `${oc.env:NAME}` or `<NAME>` whatever each header is called, each as start reads it, by the rule it is read by (`needs`: `source`, where the value read
  comes from, and `state`, whether that holds one: `set`, `blank` or `unset`; a credential's
  empty or blank value gives way to the next source, while an ordinary variable's, such as one
  a header other than `Authorization` interpolates, as the [configuration guide](config.md#credentials)
  says, is read as it is, `blank` from the `environment`; a value none of the sources holds has
  no `source`; a variable whose reads find different values, such as one an ordinary
  interpolation reads empty while a placeholder, filled, reads the .env file's, is listed once
  for each source and state, its `purpose` naming the reads that found it), and what the
  selections need installed, with what this environment misses of it
  (`dependencies`). Sections, parts, switches and models are named to a person as their modules
  name them (`shown`: a `title`, a short `purpose` and, for a part, its `use`, each by language,
  such as `{"en": "Memory", "zh": "记忆"}`; empty where the module gives none, for an interface to
  name it by its schema's title or its role); a model is named as the nearest setting holding it
  is, such as the processor whose task it is. Each credential also names the one service its parts
  read it for (`service`, null where none or several) and those parts, by the setting selecting
  each (`readers`). A selection no installed package serves, an Avatar part's or the session transport's, such as
  one edited by hand to an implementation not installed yet, does not refuse the form, though start refuses it: it is named
  (`unavailable`: the setting, the capability type and implementation, the package that would
  serve it, and whether this Host's Setup installs that package), and its own settings are listed
  without a schema (`available` false), shown untyped. `values` is the configuration as loaded,
  credentials masked (a value under a key such as `api_key`, every text of a setting its schema
  marks as one, such as a server's headers, and a URL's credentials and query); each key written in
  the files is listed with its line, and marked where it is an interpolation, which loading
  resolves (`written`): a setting no key is written for holds its schema's default. Where each
  section is written (`sections`), and each file's revision as read (`files`), say what a change
  affects: every bundle reading the file a name leads to is listed with it, whatever name each
  gives it, through links too, and a change of that file reaches them all; a name that is itself
  a link also says what it leads to and which bundles read through it (`link`), as a save by that
  name replaces the link and reaches those alone. For a bundle that cannot be read
  (`unread_bundles`), whether it reads a profile is not known. Every profile of the home is
  listed (`profiles`), by its name in the home, at the revision read (null: one that cannot be
  read), with who shares it as `files` says (`bundles`, `link`), as the choice of the section
  whose directory holds it (`<group>/<layer>/<section>/<name>`, the layer the section's schema
  declares, as the [configuration guide](config.md#bundles-and-profiles) says), and of no other,
  whatever its settings would also suit. It is checked as a new start would load this bundle with
  it in that section's place, whether the bundle writes the section itself or names another
  profile, from the environment start has before it loads a bundle, so that nothing the bundle's
  own load or another profile's check filled is there: `fits` names the section where it loads
  (`loads`), loads but for a selection no installed package serves (`not_installed`, with
  `unavailable`; its own settings unchecked) or could not be checked (`unchecked`), with what it
  selects there (`selects`) and what that needs installed (`dependencies`); otherwise the section
  refuses it, with the settings at fault located as `config check` locates them (`refused`). A
  profile no section's directory holds, never checked, one not read as a profile (not YAML, not a
  mapping, naming profiles itself, not readable) and one leading out of its own directory by
  a link are listed with why (`problem`: `undetermined`, `unreadable` with its line where known,
  `outside`: never read, by the Host's check of revisions either, its revision null), and the
  others are read all the same. Reading changes no file and answers no
  value; the bundle's own profiles are listed as any other, `sections` keeping where each
  section is written, whether or not its profile is in that section's directory. A file saved meanwhile, any
  profile of the home included, refuses the form (`config_changed`, 409, the revisions now in
  `details`), as either could have been read; a bundle that does not load is refused with its
  settings at fault located (`config_refused`, 422, as `config check --json` gives them), unless what it
  refuses is only values written: a setting this version does not have, or a value it does not
  take, is then left out, its default in its place, and the form is answered with each named where
  it is written (`refused`: its location, what is wrong, its file and line, never its value), for
  the form or the file's text to repair; a refusal of anything else, such as a setting required
  and not written, still refuses the form, naming those left out too.
- **Saving a form** writes its changes alone, each where its key is written: a setting by its path
  in the configuration (`changes`: `path`, from the section down, as `written` and `values` name
  it, and a `value` or `remove`), in the file holding its section, the bundle or the profile its
  `profiles` places there; and a section's profile chosen (`profiles`: by its name in the home,
  one in that section's directory, as the form offers it, written as the bundle's reference; null
  for none), never with changes to that section's settings in the same save; choosing one for a
  section the bundle writes itself takes the section's removal with it. Every other character of
  each file is kept: comments, blank lines, quoting, keys the form does not show and their order.
  A value set as it is already written writes nothing; a mapping set over a mapping is written key
  by key; a value of one line is replaced in place, its line's comment kept; one of several lines,
  or becoming several, has its entry written again from its key's line, only where it holds no
  comment; a key added goes after its mapping's last entry at its column; a key removed by itself
  takes its lines. Refused, nothing written (`config_uneditable`, 422, naming the file, the line
  and the change's path), its text to be edited instead: a value holding comments a change of it
  as a whole would drop, or a commented key a mapping's change drops; a mapping on the path
  written inline; an anchor or alias the change would reach, and a file holding an alias inside
  what its anchor names, at once; a key written twice; a file with other hard links; two of the
  save's files that are one file; a profile leading out of its own directory; and a text that
  would not read back as the file with exactly these changes. It is made over the revision of
  each file as the form read it (`revisions`, by the form's `files` names; the bundle's always,
  and each file it writes), and of each profile it chooses as the form offered it (its
  `profiles` entry's `revision`, by its `name`): a file or a profile chosen changed since
  refuses it (`revision_conflict`, 409, `details` naming the files changed and every file as it
  is now, a revision or `missing`, `outside`), for the form to be read again and the changes made
  anew where they overlap; a profile chosen with no revision given refuses it too
  (`invalid_change`, 422). A profile named
  through a link within its directory is written in the file the link leads to, by that file's
  name (`file`), so that what shares it goes on sharing it. `.../review` checks a save without
  making it, as a new start would load the bundle with the files as the save would write them
  (`config_refused`, 422, its settings at fault located in those texts): the files it writes,
  with the revision each is written over and the one written (none where every change is already
  written), the lines it removes or replaces in each as written (`removed`: each by its `line`
  and `text`, a section a profile replaces with the comments among it; credentials masked as a
  file's text is shown, and every value the modules declare a credential's, or cannot say is
  not one, whatever its key is called, each text read as the configuration was and as it is
  saved; empty in a save's own result), every bundle reading one (`reaches`), the
  bundles that cannot be read
  (`unread_bundles`, whether it reaches them not known), each selection no installed package
  serves and what the selections need installed. `.../save` checks it again and refuses it where
  it reaches a bundle its caller did not show (`reaches`, as the review answered it;
  `impact_changed`, 409, with whom it reaches); then it is an operation (`setup.save`) that records,
  before it writes anything, each file with the revision it is written over and the one it writes
  (`target.files`). It writes only while what decided it holds, checked again under the home's
  configuration lock: every file it read for that (the bundle, each file it writes, each profile
  it chooses) at its revision and where its name led (`revision_conflict`), and the bundles
  reaching what it writes those it was checked with (`impact_changed`); nothing is written
  otherwise. Then each file is replaced and flushed to the disk, the bundle last; a file that
  cannot be written ends it (`config_unwritable`, with the files written before it). A write
  begun runs to its end however the Host stops as usual, the operation ending as what it did; a
  save the Host was killed under is `interrupted`, and its target tells file by file what it did:
  a file whose revision now is the one it writes was written, one still at the revision it was
  written over was not, and one at another was changed since. What a text may be is what the
  modules declare of its setting, as the form masks it: under a setting marked as holding
  credentials (an MCP server's headers, whatever each header is called) only a text naming a
  credential as loading reads it is written: one holding an interpolation that reads a variable
  (`${oc.env:NAME}`; an escaped `\${` is text, which reads none), or a `<NAME>` placeholder alone
  or after its scheme (`Bearer <NAME>`), and any other is refused
  (`credential_value`, 422); a text in a mapping no model types, or in the settings of a part no
  installed package serves, which say nothing of their texts, is refused (`invalid_change`) unless
  it names one. A value the form showed masked, sent back as shown, is refused (`invalid_change`),
  and so is a credential this Host stores or reads, or one under a key named as a credential's
  (`credential_value`). A credential is stored as one (`PATCH /api/credentials`), its own commit,
  never joined to a file's save, and named in the file. That write is an operation
  (`credentials.write`), recorded before it is made: its target the names it sets and removes, its
  result the credentials as they then are, never a value; a repeat of the same request ID is
  compared by those names, so a write whose answer was lost is read back by its request ID and
  never made twice. A value that cannot be stored (a blank one, a line break) is refused before
  (`invalid_credentials`, 422); removing one not stored fails the operation with that code. A save asks nothing of the request beyond
  its hash (the operations' record keeps no body), and its target holds no text.
- **A text naming a credential** is, wherever the modules mark a setting as holding credentials
  or its key is a credential's, one that reads a variable as loading reads it: an interpolation
  reading one (`${oc.env:NAME}`, with a default or not), or a `<NAME>` placeholder, alone or after
  its scheme (`Bearer <NAME>`, `Basic ${oc.env:NAME}`); a form saves these there. Any other
  interpolation, such as `${a.b}` reading another setting, is still a valid interpolation, which
  loading resolves as it always has, so a configuration holding one starts as before; it is just
  not a credential's name. Written under a credential's key (`api_key: ${a.b}`), it is masked as a
  value wherever a file's text is answered (`GET /api/configs/{kind}/{name}`), and the whole text
  is answered `editable` false with its `problem`, so that nothing is saved over it from what was
  shown; a form's save of such a text there is refused (`credential_value`). A client keeps to the
  `editable` it is answered: it says why the text cannot be saved from here and offers the repair
  (the setting changed in the form to a variable or a placeholder, its credential stored as one, or
  the file edited on the Host), never says that the configuration cannot start, and never saves the
  masked text, or a text built from it, over the file. The settings not changed and the rest of the
  file's own text are kept.
- **A file's text as answered** (`GET /api/configs/{kind}/{name}`) masks, besides a text under a
  credential's key and any value this Host holds as a credential, every value the modules
  installed declare a credential's, or cannot say is not one (as a form hides them), whatever its
  key is called (an MCP server's header among them), by the configurations reading the file: a
  bundle by itself, a profile by every bundle reading it. Where that cannot be told (no bundle
  reads it, one of the home's bundles cannot be read, or one reading it does not load), every
  text is masked but a credential's name alone (`${oc.env:NAME}` with no default, a `<NAME>`
  placeholder). A null, a number or a flag is never one. Anything masked, the text is `editable`
  false with its `problem`, as above.
- **Installing what a form needs** (`POST /api/setup/bundles/{name}/install`) asks, for a form's
  changes as a save would write them (its body is a save's, `reaches` not considered; nothing is
  saved), what their selections need that this installation lacks, and installs it as
  `alphaavatar setup` installs a bundle: the parts first, then the packages for the local inference
  of the capabilities on, in an environment beside the one running, checked as the save would load
  the bundle, then `current` switched to it. Nothing is enabled, stored or written in the
  configuration; model weights are no package, fetched by each runner as it starts or by Doctor.
  It is checked first as `.../review` checks the save, then runs as an operation (`setup.install`)
  in a process of its own, its phase and, in its progress, the bytes of each package fetched,
  then the packages installed (`unit`: `bytes` or `packages`; `item`, the package at hand), until
  current switches: cancelable until then, whatever it made removed and
  current as it was; a cancellation arriving as it switches leaves the switch, the operation ending
  with its result. Only one runs at a time (`operation_in_progress`, 409), and it shares the lock
  `alphaavatar setup`, `upgrade` and install.sh take, failing (`install_failed`) while one of them
  runs. The Host goes on running what it began with until it starts again: the result says so
  (`restart_required`, with the `environment` installed and the `packages` and bytes it added), as
  `GET /api/setup/parts`' `environment` does (`runs`, `current`). A Host that runs from no
  installed package with its catalog refuses it (`install_unavailable`, 422); one built as no
  release finds its own wheels where `alphaavatar host start --artifacts` says. Its body may name
  a stage (`stage`): `parts`, the parts alone, checked for each selection served, what the
  capabilities' local inference needs left to the next; `whole` (the default), as above. Its
  operation's target names the stage. Before asking,
  `.../plan` (the same body) reads what it would do, nothing installed: whether the current
  environment holds what the stage installs already (`holds`), the parts' `packages` and
  `download_bytes`, then what the capabilities' local inference adds: for `whole`, exactly for
  the capabilities as chosen where the current environment holds the parts
  (`local_inference_exact`), else the most it may add (`local_inference_packages`,
  `local_inference_up_to_bytes`), the room the installation needs and
  has (`needs_bytes`, 0 where its environment is there; `room_bytes`), what this machine lacks
  (`machine`), and whether this build's own packages are published nowhere (`unpublished`).
  What an installation switched to is read at once: Setup's forms, their checks, `config check`
  and Doctor run in processes of their own with the packages `current` holds, where it runs over
  the same base (`GET /api/setup/parts` reads what is installed so too); the Avatar runs in the
  Host's own process, so it uses them once the Host restarts (`POST /api/host/restart`).
- **Repair after an upgrade** (`GET /api/setup/upgrade`) reads how the last upgrade of the
  installation the Host runs from ended, as [`alphaavatar upgrade`](upgrade.md) keeps it in
  `<prefix>/.upgrade.json`: `upgraded` (current switched to the target; its bundles checked once
  installed, each to repair with its settings at fault located, by part, file and line, and each
  whose check did not tell; `checked` false where a recovery finished it), `pending` (nothing
  changed, the target ready, unable to tell what to install from the bundle named to repair, until
  the same command runs again), `failed` or `stopped` (current as it was, with what failed), the
  builds before and after and the target. `upgrade` null: none kept, or the Host runs from no
  installed package; `problem`: what is kept is not an outcome (a link, not its JSON, another
  format), never shown. A bundle's configuration is checked again as start would load it now with
  `POST /api/configs/check`.
- **Credentials** are never answered: a name, where its value comes from (`environment`,
  `env_file` or `stored`, in that order, as loading reads them), and when the stored ones changed.
  A file that holds a credential's value (written in it under a key such as `api_key`, or one this
  Host stores or reads from its environment) is shown with it masked and cannot be saved through
  the API. A file that is not valid YAML is not shown, as where its credentials are cannot be told:
  reading it answers `config_not_yaml` (422) with where it fails and its revision, over which a
  replacement can still be saved. Doctor's consent to call services (`authorize`) is the person's, given in the App; no
  terminal asks.
- **A failure** says its stage, as start prints it, and for a configuration that did not load, the
  settings at fault and the next step, as `config check --json` does.

### Credentials by signing in

A session backend may offer to fill its credentials by signing in to its service instead of
typing them; LiveKit's does, for LiveKit Cloud (`livekit_cloud`), filling `LIVEKIT_URL`,
`LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. Setup's form names the sign-in on each credential it
fills (`sign_in`: its method, role and service). It runs on the Host, wherever the Host is, and
the person approves it on their own device: nothing opens on the Host's computer, no terminal asks,
and no code is typed.

- **Asked** (`POST /api/credentials/sign-in`, `{"method": ...}`, with a request ID), the Host
  records the sign-in before it signs in, then runs it in a temporary directory of its own
  (`settings/host/sign-in/<operation>/`, see the [application home](../layouts/application-home.md)),
  never in the account's own settings. Its LiveKit CLI is the release this Host was verified
  with, downloaded into the cache and checked against its published hash as it arrives; a computer
  with no build of it is offered no sign-in (`available` false, with why).
- **Its steps** are read by who asked alone (`GET .../sign-in/{operation}`, kept in memory, never
  written): `signing_in` gives the page to approve at; `choosing`, the account and its projects
  with their servers, and what the Host holds now under each variable it fills (where it comes
  from, never a value); then `creating`, `writing` and `signing_out`. The person chooses one
  project (`POST .../choice`, `{"project": id}`), once (`sign_in_chosen` for another,
  `sign_in_not_choosing` before the list or after); 15 minutes without an approval or a choice
  ends it (`sign_in_expired`).
- **The key** made in that project is of the kind the sign-in says (`key_kind`): LiveKit's is a
  personal key of the signed-in account (the CLI's default, not a service account), which can do
  in the project what any of its keys can, and which LiveKit Cloud revokes as that account is
  removed from the project. It is described `AlphaAvatar Host · <operation>`; the project and
  that description are recorded before the key is asked. Its server, key and secret are written
  to the stored credentials in one commit, as `credentials.write` writes them, replacing what was
  stored under those names; a value the environment or an `.env` file gives still comes first.
  The secret is never answered, recorded or logged. Credentials change one at a time: a write or
  a sign-in waits for none, it is refused while another runs (`operation_in_progress`).
- **However it ends**, a key it made is settled first. One the stored credentials hold is kept
  (even where its write reported a failure after its commit; a cancel arriving during the write
  lets it end first). Another is deleted only when it is its own (described with its operation)
  and confirmed unsaved: the stored credentials read, and not holding it. Where they cannot be
  read, or a deletion is not confirmed, or whether a key was made is not known (its answer lost,
  or canceled while it was asked: ending the request or its CLI does not prove nothing was made),
  the key is not known: never deleted on a guess, looked for again by its description, and the
  record kept. A key whose answer was lost that no list shows stays not known, however often it is
  looked for (at once, as asked again, as the Host starts again): none listed proves nothing of
  it, until it is found or the person lets it go; a key whose ID its answer gave and that is
  listed no longer is gone, as a deletion is confirmed. It never makes a second key, and never
  deletes one it did not make.
- **Its temporary sign-in** is then signed out and its directory removed. While its key is not
  known, the sign-in is held instead (`held`), as only it can look for and delete that key, even
  where its session file cannot be read for the moment; it is signed out once the key is
  settled, or the person lets the key go. A session file that
  cannot be read is never taken for one signed out: its sign-out is still tried, and confirmed
  only once the directory holds no session; otherwise it is `unreadable`, and kept.
- **The result** says what it kept and what it left (`cleanup`: `key`, `session`, `home`, each
  `not_needed`, `confirmed`, `kept`, `held`, `unreadable`, `unknown` or `forgotten`), and the
  project, once one was chosen. A cancel is said as such; what it left is in `cleanup`, apart from
  it. Its errors: `sign_in_denied`, `sign_in_expired`, `sign_in_failed`, `no_projects`,
  `permission_denied`, `cli_unavailable`, `key_unknown`, `credentials_unsaved`,
  `credentials_unknown` (the key made, whether it was saved not known: kept, checked again),
  `recovery_unsaved` (it could not record what it would have to clean up, so it did not go on),
  `canceled`.
- **What is left** (a key not known, a sign-out not confirmed, the Host stopped under it) is
  listed (`pending`, with the project and what is left, or that its record cannot be read) and
  cleaned up again as the Host starts or as asked (`POST .../cleanup`, each result naming its
  project). A record is let go only when the person names it in `forget`, each one on its own:
  then the Host signs its session out where it can, and what is still left is said `forgotten`
  (not confirmed), theirs to look at in the service.
