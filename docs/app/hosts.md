# Hosts in the App

How the App keeps the Hosts saved on a device, connects to all of them, trusts them, pairs with them, holds access to them and recovers what it did not see finish.
The Host's side (its commands, identity, pairing and management API) is in [host](../cli/host.md); the pages that show all of this are in [App navigation](navigation.md).

## Saved Hosts and their secrets

### Records and secrets

A saved Host is a Host identity (its identity key, `host_id`, fingerprint and the highest document sequence seen) reached by one or more routes that can change.
Each route keeps the transport trust its latest connection was checked by (for a pinned connection, the TLS key it is held to, which the signed document lists), and the route last taken on each kind of network is kept.
These are ordinary records (AsyncStorage on iOS, the application's Application Support in the desktop application, the browser's storage on the Web).

The device's credential, made by the device when it pairs, is a secret.
It is bound to the Host identity it was made for (never to a route) and kept, with what its pairing request is made of, only in the platform's secret store:

- **iOS and the desktop application:** the Keychain, readable after first unlock and on this device only, never synchronized through iCloud.
- **Web:** sealed with AES-GCM under one non-extractable WebCrypto key kept in IndexedDB. By default a credential is kept for the session of the tab that paired (sessionStorage: a reload keeps it, a new tab usually starts without it, and a page that tab opens may be given a copy); the person can choose to have this browser remember it. A page without IndexedDB or WebCrypto keeps no secret, rather than a weaker copy.

### Save mode

On the Web a credential is kept for this tab's session or remembered in this browser, and the person can move it from one to the other from the Host's Connection details (its Save mode row), or from the pairing page when saving did not finish.
A move stays in this website's own store: nothing goes through a URL, the clipboard or another origin, nothing is sent to the Host, no new pairing is made and the Host's grant does not change.

1. The credential, with its pairing request, is written under a new name kept the new way, and read back: there, as written and kept the way asked.
2. The Host's record then names the new copy (its write is the commit, marked by the record's revision).
3. Only then is the copy kept the earlier way removed.

Until the commit the earlier copy is the one used: a write or read-back that fails changes nothing, and the new copy is taken back.
A commit whose outcome cannot be told keeps both copies; Check local save reads the record and keeps the copy it names, removing the other, without moving again.
Only a record read whose named copy is confirmed there decides: storage that cannot say whether that copy is there keeps the move not known, to check again, and a copy found missing (the Host refused the credential and it was removed, say) is said to be missing, never moved.
An earlier copy that could not be removed leaves the move standing: checking again removes it, and so does the next start, which removes every copy no record names.
So whatever fails or restarts, the record always names a copy that is there, and the only usable credential is never lost.
Every move runs under the saved Hosts' lock, ordered against every other change of any tab; the move's state is the service's (`services/hosts/host/connection/save-mode/save-mode.ts`), so leaving the page keeps it.
Copies another tab holds of its own are outside a tab's cleanup.

### Changes under one lock

Every change to the saved Hosts runs under one exclusive lock (Web Locks across a browser's tabs) and starts from what storage holds, so a tab that still shows a forgotten Host cannot bring it back.
A browser without Web Locks keeps no saved Hosts, rather than ones another tab could overwrite.
A credential is written under a new name each time, and the record names the one in use with how far its pairing went (`unsent`, `sent`, `approved`, `confirmed`, `leaving`), so the two change together.
A failed change says whether it changed nothing, part of it, or an unknown amount until the next load.
Saved Hosts that cannot be read leave whether a Host is saved unknown, never "not saved".

### Routes

A Host's routes are its management URLs.
Those given on this device (entered, or the invitation route a pairing went over) are kept until changed here.
Those its latest signed document lists follow the Host: one a newer document no longer lists is dropped at once (its last one too: the Host is then reached again once a route is given here, or it is paired again), and a TLS key it no longer lists is held to on no route any more.

A new route or an address that changed keeps the Host's identity and credential: the credential goes over a route once the same identity proves itself there, on that very connection.
Another identity key at an address is another Host, and never gets it; a route only a document lists never names a Host by itself.

Forgetting a Host removes its record and secrets from this device only.
The device stays paired on the Host until it is revoked there (or until it leaves, withdrawing or revoking itself), and the Avatar keeps running: forgetting here and revoking on the Host are different actions.
Forgetting goes in two stages, the credential first and then the record (`HostRegistryError.stage`), and the page says which did not finish: a credential not removed (Try local removal again), one whose removal cannot be told, a record not removed once the credential was (Retry local cleanup), or a record whose removal cannot be told (Reload saved Hosts, which reads the records again and goes on as forgotten if it is gone); each retry forgets again, never pairs or revokes.

## Connections

### Every Host at once

Every saved Host is connected at once (`services/hosts/host/connection/connection-pool.ts`): one supervisor per Host, with its own identity, credential, routes, checks, retries and cancellation, so one Host refused, restarted or unreachable leaves the others as they are.
Choosing a Host in Settings only chooses the one Settings shows (`services.supervisor` is the chosen Host's connection, `services.connections.of(id)` each Host's own): choosing another disconnects nothing, and a late answer of the Host left stays that Host's.
The routes of one Host are that Host's: no Host is another's route.
A connection never starts or stops an Avatar.

### A check

Each Host's supervisor checks its own Host.
A check asks the Host's version and identity with nothing secret, then proves the identity over the connection and reads the Host's status and configurations with the credential:

1. Is the route reachable, and are the Host's release version and protocol revision this App's (`GET /hello`).
2. Is it the recorded Host: a document its identity key signed (`GET /api/host/identity`), valid, and no older than one seen. Its transport must be trusted: HTTPS the system or browser trusts, a key the identity lists, or plain HTTP on this machine only. On iOS, which sees each connection's TLS key, the document must list that key, whoever vouches for the certificate, and the connection is then held to it (pinned). A newer document's sequence and keys are recorded.
3. Only then is the credential read, and only a confirmed one sent: right after a fresh challenge the identity signed, bound to this connection (on iOS, the TLS key it is held to; in a browser, which sees no key, the origin reached, which the Host signs only as one of its routes), every request with it held to the same key.

### Probing the routes

A check goes over the route taken.
With none taken (at start, back in the foreground, after the network changed, or once the route taken failed), every route is probed, each over its own connection, steps 1 and 2 checked on each:

- A route of a local network goes at once, given 1.5 s; the others 250 ms later, or at once when a local network's route already failed on this network, or for the route taken last time on this kind of network. At most four go at once, one place always kept for routes of no local network. The first to prove the identity is taken and the others ended; one whose time is up has failed there and then, whatever it still gets.
- A route that proved the identity and then failed (its challenge or a read, not the Host's own refusal) is tried after every other on this network, and with others to try the next check comes at the backoff, so it never keeps another route from being tried. When every route has failed so, each is tried alone in turn, the one that failed longest ago first. Reads a route answered as no Host of this protocol does are withheld over that route only.
- On iOS the network's kind is known (`NWPathMonitor`): on cellular no local network's route is tried, and offline only a route of this device. A browser cannot tell Wi‑Fi from cellular, so there every route is tried, a local network's first.
- A change of network ends the generation's probes and reads (their late answers dropped) and probes again; it changes nothing on the Host, and the Avatar runs on.

### Versions

A Host of another release says which to upgrade (the Host, or the App).
The same release of another protocol revision is a mismatch of development builds, to rebuild with the matching version and protocol.
A Host whose version cannot be read (no `/hello`, or one the App cannot read) cannot be confirmed compatible, and nothing older is tried.
In each case the credential is kept, never sent, and not taken as refused; only `/hello` is asked again, so an upgraded Host is found by itself.
A server error answering `/hello` (the Host failing or restarting, a proxy before it) says nothing of its version: it is a failure like any other, retried with backoff, and nothing secret is sent until the Host answers.

### What is shown, and refusals

The App shows each of these apart: the Host's Overview gives its status and one Connection details row. Connection details opens with its title and the connection in one line ("My Mac · Connected directly over Wi-Fi"; "Identity check failed" as the title when another Host answered). Then one panel of the connection's evidence, each fact its value and one line of what observed it and when (this device, the identity check or the Host; today, yesterday or its date, to the second for the key and the fingerprint): the connection in use, the address and where it came from, the transport, the identity, compatibility, this device's access, the TLS public key and the Host identity fingerprint, a value read before and not since said to be out of date. Check now is a quiet action under the title while the connection stands as it should, and Check again the step under the facts when it does not. The panel's last row, Technical details, opens the key and the fingerprint in full, each in its own panel with its observation and its own copy button, and the Host behind them (version, build, start, restarts); what was copied is a page of its own. Then what this device keeps for it, in one row (with the save mode and the relay row where they apply), and its actions in a column: Disconnect or Reconnect, and Forget, which asks first.
Another saved route taken is said as the route taken, nothing more: it may have answered first or be this network's preferred one, and no check shows the usual one failed.
Setup shows, read-only and directly below the saved bundles and default, a Running configuration card: one summary of what runs, or ran last, and its restart status, with Show details. The details set it beside what is saved (the bundle by name or the default at startup, or a file, named without its directory; one starting with no source reported says so; the saved default compared only while read now, a matching name being no proof of the same contents), the restart the Host reports (required; none reported, which does not mean every saved setting is active; not applicable with no run; unknown when the report is out of date), the files it names as changed, and when the Avatar status and the saved settings were each read. Showing and hiding the details saves, restarts and reads nothing. The Overview's Avatar row says the Avatar's state and last failure, and opens the Avatar page; its Setup row, "View running and saved configuration", opens Setup: in the Host's list beside the navigation column, under More for this Host without it.
Setup shows the saved bundles and the saved default as read from the Host, each with its source and time; one not read is said so, never shown as an empty configuration, and management access is named only when this device lacks it. A saved default the Host could not read (it reports a settings problem with the bundles listed) is said to be unreadable, with that problem and when the check failed, never "Not set": on the Saved default card and in the Running configuration's details alike.
What was never read is unknown; what was read before the connection was lost is marked as last seen.

A 401 stops authenticated reads and removes the refused credential; a 403 means the credential lacks a scope, and it is kept.
Another identity at the address, a document expired or replayed, a challenge not bound to the connection, or plain HTTP to another machine holds the credential back (plain HTTP is trusted only to `localhost` or a loopback IP address, never to a name that merely begins like one).
Checks slow down while nothing changes, back off when the Host does not answer, and pause while the App is in the background.
The App only reads (and asks the identity to sign its challenges): reconnecting, over the same route or another, never repeats a start, stop or save, and disconnecting stops nothing on the Host.

## Disconnect, Forget and Revoke

Three actions end something of a Host, each its own, none of them the others':

| Action | Where | What it changes | What it keeps |
| --- | --- | --- | --- |
| Disconnect | The Host's Connection details | This device's connection to that Host: no check or operation goes to it, on its own or otherwise, until Reconnect. | Its record, credential and save mode; the Host's grant; the Avatar as it is. |
| Forget | The Host's Connection details | This device's record and credential of the Host, removed; nothing is sent. | The Host's grant: the device stays listed there until revoked; the Avatar as it is. |
| Revoke | Access, on the Host | The device's authorization, on the Host. | This device's records until it finds itself refused (a 401 removes the credential then). |

A disconnection whose saving cannot be told is shown as Checking your change, and Continue checking reads the records again, never disconnecting or connecting again. The registry keeps it unsettled for that Host (`HostEntry.unsettled`), so leaving the page and opening it again still shows it, with no Disconnect or Reconnect, until storage is read; a forget whose record's removal cannot be told is kept the same way, the page offering only to read the saved Hosts again.
A Host disconnected stays so across the foreground coming back, a change of network and a restart: the record keeps it (`disconnected`), and supervision connects it only once the person connects it again, the Host's identity and this device's access checked first.
What was read before stays shown as last seen; disconnecting sends no stop and says nothing of the Avatar, whose state is read again only once connected.
An answer still on its way when disconnecting is dropped.
An Access change not sent yet is never sent: the Host is checked again after each wait, the last check right before the change goes, and the change ends as refused (`disconnected`); one already sent keeps its own outcome, checked as any not known.
A change held for Access (a decision, an invitation, a revocation) stays held while disconnected and is checked once connected, never sent again by itself.
A pairing waiting for approval pauses (no poll, no confirmation, its page closed or not) and goes on with the same request once connected: never withdrawn or asked again by this.
A pairing being left sends nothing more once disconnected, not even the challenge before a withdrawal or a revocation (one whose withdrawal comes back approved does not revoke itself): leaving stays kept, with its credential, and goes on with the same intent once connected. Every pairing step checks the Host is still connected after reaching it and before each challenge and change.
This computer's Host disconnected here is not probed on its own (at start, when its service changes) until it is connected again, and a finding under way ends: nothing more is asked, and its late answer saves nothing.
Pairing the Host again connects it again.
Each Host's connection is its own: disconnecting, forgetting or a refusal of one leaves the others as they are.

Stopping the Avatar, closing a page and leaving Settings are none of these: they change nothing of a Host's connection, record or grant.

## This computer's Host

Opened, the desktop application connects the Host on the same Mac by itself: no browser, no command and no pairing, no address, code, approval or prompt.
It runs the Host's management service (or uses the one running for this user) and links its App window to it through the Host's local socket, as the Host's own user: only the reads a managing App makes pass, with no credential.

`services/hosts/add/this-computer/local-host.ts` finds that Host, checks its signed identity as any Host's, and saves it as this computer's (`HostEntry.local`: its connection uses no network route and no credential).
A record converted from an earlier pairing may still keep that pairing's routes and credential, unused here; its Connection page says so, and forgetting removes them.
It finds the Host again whenever its service changes, another Host in the same place included, and never takes another Host found on this computer for the one saved: the person reviews it (its identity shown) and chooses to use it, and only the identity reviewed is used.
Confirming reads the Host running again, and another identity goes back to review; the replacement is one write, the record saved kept until then and whenever nothing was written, and a write whose outcome is not known is read back, never made again.
It never changes the Host Settings shows: remote Hosts stay connected at the same time, each its own connection.

Until it is connected, first use shows how far it went (connecting, the management service stopped and started from there, a start that failed with its reason, an update needed, another Host found), with no Host saved needed.
What it starts there is the management service, never the Avatar.

## Pairing

Another Host (a remote one, or one on another computer) is added by pairing (`screens/settings/hosts/add/pairing`, at `/pair`): from first use, from an invitation link the system opens, from a code scanned in the App, or from Add Host in Settings → Hosts, the same flow each way.

### Invitations

The Host's user runs `alphaavatar host pair`: it shows a QR code and its invitation link, which a phone's camera opens in the App (or which is pasted; an address and code can also be entered by hand).
An invitation holds the Host's identity key, the pairing code and when it ends, the routes to reach the Host (the one asked for first, then the others it knows) and the key of the certificate the Host serves itself; never a credential.
It is no network path: the device must reach one of those routes, on the same network or through a secure remote address the Host's owner provides.
The App probes them all, as supervision does, and pairs over the first that proves the identity.

On iPhone the App scans the code itself (`pairing/scan`, route `/scan`).
The camera runs only while that page is shown and the App is active; its access is asked once, refused it is turned on in iOS Settings (coming back, scanning goes on by itself), and with no camera (a simulator) the page offers the link and the address and code.
Scanning is one session at a time: a code is taken only from the session it was read in while that lasts, and an invitation is handed on only while the page is shown and the App active.
A code that is no invitation, or one of a version this App cannot read, is said so and scanning goes on; an invitation read is opened as the system opens a link (`/pair?…`), so nothing is sent by scanning.

A link the system opens starts the App on it or, the App running, opens over the page shown; each of an invitation's routes (`r`, given more than once) is kept.
On iOS the link's query is routed as written (`app/+native-intent.ts`): Expo Router's own reading of a deep link decodes it twice, which would turn the Host's expiry (`+00:00`) into a space.

### Checking, then asking

The App checks before it asks, and says which check failed: the address not reachable or answering with an error; the Host's version not this App's (nothing but `/hello` is sent); its identity not shown (a document not signed by the invitation's identity key, expired, or older than one seen); its transport not trusted; or another Host than the invitation's.
For an address entered by hand, the person compares the identity fingerprint the App found with the computer's screen.

A relay is never used to pair unless the person chooses it (KD-63): a check that ends unreachable, the invitation listing a relay's route, says the Host offers a relay and offers to connect through it, asked first (what the relay sees: who connects, when and how much, never the content; encrypted end to end with the Host's own key). Chosen, the check runs again for that attempt with the relay allowed, direct routes first, nothing secret before the identity is verified; once the request is sent, the new saved Host keeps the choice (`relayAllowed`, withdrawn in Connection details). Leaving before the request keeps nothing. Three cases are told apart: this device has no network (offline); online, the invitation lists only relay routes this device has not allowed (reached through its relay: the offer, never "offline"); a platform that cannot use the relay (a browser says so instead of offering it; iOS before 17 or macOS before 14 says the system version needed, nothing sent). A saved Host paired again uses its own choice. Relay use turned off on this device before the request went: the request is not sent, said so (never "result unknown"), kept as it is, so sending it later sends the same request.

On iPhone, a route on this network not reached is said with what iOS tells of its Local Network setting (`platform/network/local-network`, a TCP connection there that sends nothing; Apple's TN3179).
iOS has no API that reads the setting, and the first time, while its alert is up, it may refuse the connection before the person answers, so the App never says the person refused.
While a pairing page shows that step, a connection there is left waiting (no deadline, nothing polled, nothing sent): once iOS lets it through, the same check is made again by itself, once.
Another invitation, a cancel, the page's service closing or the last pairing page leaving ends it first, natively too; leaving keeps the step and whatever was sent or kept.

In a browser, where a credential can be kept for this tab or remembered, the person chooses first, for an invitation opened by a link as for one pasted or an address entered; nothing is begun or noted before.
Then the App makes a request ID and a credential and keeps them (with the code, name and scopes) before anything carries them, has the identity sign a fresh challenge, and asks for `manage` under its own request ID with the credential's hash.
The page says which it is doing at its real points: saving the request on this device until it is kept, then sending it; no read-back is shown, since pairing makes none.
A request that could not be saved here was never sent: the page says what storage reported, what it left, and in which save mode, and in a browser offers to choose another.
An answer lost leaves the request kept.
Going on, its credential is confirmed first (it may have been approved, and the Host restarted since): confirmed, it is saved, never asked for again; refused by the Host as unknown, the request is sent again as it was, and the Host finds the same request; no answer keeps everything.
A credential a device holds already is refused as a new request (`already_paired`) and confirmed instead.
An invitation names its code's generation (`g`): a request sent again once that code ended is told so, never counted as a wrong code against the current one.
Only the Host's refusal of the request itself drops it (a wrong code, no code, a conflicting ID, an invalid request).

The App shows the request code to compare on both screens (six digits the Host chose; the request's ID stays a detail) and waits while it is open, a challenge before every poll; whether the request expired is the Host's answer, never this device's clock.
Approved, the device confirms with its credential and saves the Host by itself; approved by the Host, confirmed by this device and saved here are three facts, each said as it is.
A Host restarted meanwhile knows no request: an approved device confirms by its credential alone, and one the Host knows no device for is told so, which says nothing of whether it was approved before.

### Leaving and resuming

Leaving or closing the pairing page withdraws nothing: coming back resumes the same request, never a second one.
Stopping the wait stops it on this device only; withdrawing asks the Host: a pending request is withdrawn, and one approved first stays approved while the device revokes itself. The result says only what the Host's answers showed: approved and then revoked here when the revocation went through; otherwise (the request gone with a restart, the credential refused) only that the Host no longer accepts this device's credential, whether it had been approved, and when it was revoked, not confirmed. Nothing is paired again or asked by showing it.
Without an answer, what leaving needs is kept, and it goes on later.

A pairing the Host approved or confirmed whose saving here fails is interrupted, never requested again: going on confirms it by its credential and saves it.
Once the Host has confirmed this device, the page offers saving again or changing the save mode, whether the record says `confirmed` or still `approved` because writing the confirmation failed.
Before a request, a credential that cannot be kept sends nothing.

Each step is kept before it is taken, so a restart goes on from where it was (sent again, waited for, confirmed or left), and only for the identity the credential was made for.
Each step first reaches the Host as it is now, as supervision does (`services/hosts/host/connection/reach.ts`, over its routes, probed again), following a TLS key it changed meanwhile once its identity lists it.
A change (the request, confirming, leaving) goes once, over the route taken: it is never sent again over another route by itself, and going on sends the same request ID, which the Host finds as the same request.
A new invitation that comes while a request is being sent or waited for waits until that ends; the App says so.

### Transport trust on iOS and in a browser

On iOS, a Host is trusted by a TLS public key (SPKI) its identity signs, whoever vouches for its certificate: at first contact by the key the connection presented, once the document lists it, then pinned.
That covers a certificate an authority issued, the Host's own, or (an advanced setting, off by default) a TLS proxy's the Host's user trusts and names in `management.proxy_certificate`.
Renewed with the same key, it keeps connecting; another key is refused in the handshake, before anything is sent, even in a certificate the system trusts.
The App then observes the Host's identity over an ephemeral connection that accepts any certificate only to read its key (`GET /hello` or `/api/host/identity` only, no credential, no cookie, no redirect): a key the signed document lists is pinned instead, without pairing again; a key it does not list gets nothing.

A Host reached directly, whatever its address (an IP address, a local name, a DNS name such as `management.url` or a dynamic DNS name), is reached over Network.framework, which App Transport Security does not govern (iOS and macOS alike; KD-64, KD-68): under ATS a pinned key cannot be relied on to stand in for the system's trust, neither at a qualified name nor at a public IP address. The TLS handshake goes on only when the certificate's key is the one pinned (TLS 1.2 or later, ATS's cipher suites, a name sent as SNI but never an address, no proxy), so nothing is sent to another key; observing reads the key with no credential. One connection per exchange, its answer read by length, chunks or close, no redirect followed, the same deadlines and results as elsewhere. A relay route stays on URLSession, under the App's one ATS exception, the relay's `relay.invalid` names (that domain alone, its TLS version and forward secrecy as ATS requires; see KD-63): it is sent only through its relay, over HTTPS, the name exactly `<host_id>.relay.invalid`, the relay's own certificate the system's to judge, with no failover to anything else. Plain HTTP and an exchange the system's trust judges stay on URLSession too, under ATS (the App allows local networking, `NSAllowsLocalNetworking`).

A browser sees no certificate key and cannot observe: there a connection is bound only to the origin reached, as far as a certificate the browser trusts goes (a weaker binding than a key's).
A Host's own certificate is unreachable there, a remote Host needs a certificate the browser trusts, and a page that is not a secure context cannot check a Host's identity, so it pairs with nothing.
A browser page reaches a Host over HTTPS, or on this computer at `http://127.0.0.1` or `http://localhost` only; another loopback address is said to be out of the page's reach, nothing sent.

## Access

Access is who may use a Host: inviting devices, deciding their requests, reviewing and revoking them.
In Settings it is a Host's Access page; in the desktop application, this computer's Host has it in its own window, which calls it Devices & access.
Both show the same Access view (`screens/settings/hosts/host/access/devices`); the window adds its own pages (`access/window`: its home, a request's page and recovery).
Its home lists what is not settled first (a decision, an invitation or a removal whose result is not known, each opening its own check, nothing done again from the list), then the requests waiting (one opens directly, several their own list), the invitation (the current one once the Host confirmed it, otherwise Invite a device), this computer in the owner's window (Access on this Mac) and the paired devices, a page of their own (this device among them, never revoked from there; each device its own page, its record matched before revoking, revoking asked on a page of its own). In Settings the Host's remote connections follow: Remote access and the Host's relay service, each as this device last read it. The list itself has no actions; it offers Try again only once what it shows is as last confirmed. Recovering access for other devices stays on the Host window's home.

### This computer's Host: the owner's window

On macOS the Host's own user decides who else gets access, in the AlphaAvatar application's Host window, opened from this computer's Host's pages in Settings, from the menu, or when a browser on this computer asks.
From Settings, this computer's Host's Access (and its remote access, or a link to its relay use) is a page of its own in the App's window: it asks the application to open that window and says what the application answered. While it is asked it says so; opened, it says the window is open and where the change is made, with Open again; not opened, it says nothing was changed and offers to try again or go back to the Host's Overview; with no application to ask (a browser, iOS), it says these are managed in the application on that computer and nothing can be changed from here. Nothing moves on before the application answers. Its relay use, which this computer's Host never needs (it is reached by the application's link), returns to the page it was opened from.
The application's native side verifies whoever is at the Mac (the system's authentication) and carries out each decision: it reads the request itself, has the system authenticate, reads it again, and approves it only as shown (its comparison code, credential hash and scopes); cancelled or failed, nothing is decided.

Recovery is the owner's on this computer and depends on no browser authorized before: verified, the owner opens a window for one request, which a browser on this computer can ask in.
While the first authorization is still open (no device has been granted `pair` yet), the first device's window is open already and cannot be closed there (the Host's rule); it closes once a device is granted `pair`, and revoking the last device holding `pair` later never opens it again.

The device list is a protected review: the native side reads it only while the system's verification lasts and sends nothing otherwise, and the page shows it locked until verified there.
An invitation or a revocation goes only while the verification lasts too.
Every call names the Host the page shows; another Host answering this computer is said, nothing of it shown, until the owner asks to see it.
This computer's connection to its own Host needs no verification.

Access on this Mac is the owner's here too (`/host-window/remote`, opened from Access): nearby access, automatic remote access and the relay service, each a row saying how it stands with its evidence (current, as last read, or not known) and opening its own page: what it is now, and turning it on or off, whoever is at this computer verified by the system first unless a verification lasts already. The whole access is written down, sent once through the window's bridge, and read back by its request when its answer was lost, never sent again; no pairing with itself, no second device, no command line. A change applied is history: until a reading begun after it answers, what is shown was read before it, said so (as last read, not confirmed since, reading again), with nothing offered to change over it; then the setting as that reading found it (another change since said as what that reading found, with its time, never as how it stands now), or, no answer, as last read. A reading's answer never takes the place of a newer reading's, a failure's or an ended verification's included, and a change read back is a reading in that order too: read back late, it still says the change applied, the setting not current until a new reading answers; read back failing, the change stays not known (its record kept, never sent again) and an older reading answering after it is not current either. A reading refused because whoever is at this computer is no longer verified says the Host can't be read now and that verifying reads it again, never that nothing was sent. A public address set in the Host's settings is said apart, managed separately.
It is read and changed only while the system's verification lasts: not verified, it says so, sends nothing and verifies through the window's recovery page, which comes back to it.
While it is first read it says so. Once a reading failed, every part is shown as last read and now unknown, and nothing is changed until it is read again. A change refused because the verification ended or was cancelled says no setting is assumed changed, and offers to review the change again. Each part's page names the system verification it asks for before the change.
Checking a route from outside is another device's to do: this computer is the Host.

### A remote Host

A remote Host's Access (`/settings/host/<id>/access`) works over this device's own connection to it (`services/hosts/host/access`: the pool's supervisor for that Host, its identity proved right before the credential goes); choosing it to manage disconnects no other Host.
It is offered only once this device is paired and confirmed with that Host, and the Host checks the device's access again on every call.
On the page, Invite a device only opens the form, and only its Create invitation makes one; Share and Copy sit beside the invitation's code (what is said is the last attempt's: a clipboard that refuses, or sharing that fails, is said so and the whole link shown to copy by hand; a share sheet closed without sharing, whether dismissed or with nothing to share to, is no failure and is not called the person's choice; Show invitation link always gives the whole link); deciding a request shows the access it asks for and the access approving grants (the same scopes, said with whether managing other devices is included), its details an entry of the page apart from Reject and Approve; revoking is shown as a removal, never as the page's main action.
Only a device granted `pair` invites, approves and revokes; one with `manage` alone is told it lacks the permission, and the Host refuses it too, whatever a page shows.
What the page offers is what the Host's reading says now, never what this device saved of its own access: until the Host answers it says it is reading, and a reading refused as not this device's is the page saying it lacks the permission.
A change is sent only from the Host as read now: after a reading that failed (what is shown being as last confirmed), once this device's access was revoked, or for a request expired or no longer listed, nothing is sent and nothing is written down, a form or a confirmation already open included; one confirmed more than a few seconds after the last reading reads the Host first. Trying again shows the reading until the Host answers. Why a reading failed is said in the page's language, and times in the App's own form, whatever the Host's or this device's locale.
A device never revokes itself from there.

### Who decides a request

This computer's App connects to its own Host by itself: no request is made and nothing is approved, and the system's verification is for protected management only.
On the Host's computer, the owner's window decides both kinds of request: one made at the Host's local entry (a browser on that computer) and one made with an invitation.
A paired client holding `pair` decides requests made with an invitation only: one made at the Host's local entry is shown there, never decided, and the service sends nothing for it (`HostAccess.mayDecide`).
A request's kind and the name its device gives are what the request says, not a proven person or application.
An approval is history: whether its device still has access now is read from the Host apart.

### Changes held until settled

A change is written down before it is sent and kept apart from any page (`services/hosts/host/access/held-changes.ts`, per saved Host, or the owner's window), until what the Host says settles it.
Leaving the page or restarting the App keeps it, and the page shown again checks it.

- **A decision** whose answer was lost is read by its request (`GET /api/pairing/requests/{id}/decision`), never made again; meanwhile no other request is decided. After a Host restart only the device holding its credential is known, which is said as unknown, never as rejected.
- **An invitation** is sent as an operation the page names, replacing the invitation the page read: the Host makes it only while that is still its current one, so a creation arriving late never ends a newer invitation. One whose answer was lost is asked about by that operation, never made again, and is shown not confirmed (not offered for sharing) until a reading begun after the asking says it is current. Another invitation is made only when the person asks for it and confirms; it ends the current one and its waiting requests, and devices already allowed keep their access.
- **A revocation** whose answer was lost is settled by the device gone from the list; still listed proves nothing, and revoking again, only when asked, is the same revocation.
- **A change of remote access** whose answer was lost is read back by its request ID over the revision it was made on, never sent again: applied, not applied, or no longer to be told (see Remote access below).

An invitation is offered only when it names a route another device can use: one on this computer's loopback only, or none, is said to need the Host on the network, never shown as a link or a QR code.
A recovery that could not be made (another Host answered, the verification ended, no Host answered), or a revocation sent again and refused, says nothing of the original change: it stays held, with its way back.
What a page shows is as the Host last said, and said to be: after a reading that failed it stays marked as last confirmed, never as current.

### Remote access

A remote Host's Remote access (`services/hosts/host/access/remote/`), opened from Access, over this device's own connection to it.
Any paired device reads it, view only whatever it holds: only the Host's own user changes it, on the Host's computer (Access on this Mac, above), as the Host enforces; the page says where it is changed, and offers nothing to change it.
The Host's side is in the [Host guide](../cli/host.md#remote-access).

- **Four facts, each with its source and time:** the setting, as the Host confirmed it; the Host's status (routes published from outside, or why none: CGNAT, double NAT, a router answering no mapping protocol); this device's verification from outside; and the connection in use (its route kind and network). None stands for another: on, a route published, or a mapping held, is never said to be reachable.
- **Checking the connection** tries each route from outside, each over its own connection, the Host's identity proved by its signed document and a fresh challenge over that connection, nothing secret sent: an address entered on this device (a public IP, an EIP), the routes the Host's latest document lists (the saved Host as it is now, not as the page found it), and those its status names while that status is current. What each found is kept on this device: the route, the network, this device, reached or not (a failure with its network too), and when. A check whose page was left keeps nothing, and one during which the device's network changed (there and back to the same kind included) keeps nothing.
- **Which ways in it controls:** the Host's status names each route with its source and whether remote access opens and closes it. A route the Host's settings keep open (a public IP or EIP set as its address) is said on the off page and when turning it off: off is never said of every way in.
- **Only a check over cellular verifies from outside.** On Wi-Fi or a wired network the device may share the Host's network (a router can loop an outside address back), so a route reached there proves nothing of the Internet, and the page says so. A verification is current for a day and for a route the Host still publishes or one entered here; then it is history. The latest success and the latest failure from outside are two facts, shown apart: a failure is never shown as access once verified.
- **Facts read before and not since** (the Host not answering now) are said so wherever they show: the setting, while a check runs, the Host's network, each part. Each time is named for its source: when the Host read its network (its own time), and when this device last had its answer. A check whose network changed meanwhile keeps nothing. A browser cannot check: it trusts no Host's own certificate.
- **Its pages:** the page itself says where it stands, with two ways on: Connection facts, and Other ways to connect (devices on this network, the Host's relay service, this device's own relay use), each a row as read, opening its own page; a part's page offers Refresh status wherever what it says is not current.
- **Answers in any order:** a reading a page left began may answer after the next page's. Each fact shown is the newest evidence of it: the Host's revisions only grow, so one at a lower revision than shown is older whenever it came; at the same revision, the one read later. How reading stands (read, failed, no access) is the newest answer's by when each began: an older answer never makes a fact current again over a newer failure. A credential gone altogether is no access.
- **The other ways in** (KD-63): devices on this network, and the encrypted relay, parts of the same setting. A part's page says its setting and the Host's report on the service apart, each with its own source and time: the setting confirmed (off said so), as last read with when, or not read yet; the report current, as last read with its own time and what it said then, or not confirmed yet. Only when both are current does the page say how the service runs (listed, not listed or unable to announce; linked, linking, unable to listen, or no relay service set) and take it for its title; otherwise its name. Where either is not current, it offers to read again. The Host saves a setting first and applies it after, and its report says the revision it has fully applied, the services as they run. With the setting off, its last report stays a fact of its own (its result, source and time), and whether it says how the service runs since: from before the setting, not confirmed; for it, stopped, or still running unlike the setting (read again), never taken for its being applied. With the setting on, a report from before it is said so wherever it shows, never as running now. Each shows the Host's word: announced (under its name) or why not (no announcement service on the system, the announcement stopped), and the relay's state (no relay service set on this Host, linking, linked, its last problem), and whether the relay has the Host's current route document. Being announced or linked is never said to be a connection a device made.
- **Each card says how current it is:** read now, with the Host's own time for it (its clock) and when this device had it; read before and not since (the Host not answering now), "as last read" with when, never as running now; never read, not known.
- **Not here yet:** a check that uses cellular while Wi-Fi is on (Network.framework's required interface) is not implemented, so the person turns Wi-Fi off to check from outside.

### Devices on this network, from Access

When an invitation names no route another device can use (the Host reached on its own computer only), Access in the owner's window offers to allow devices on this network (on a paired device, the page says the setting as read, with its time, and offers nothing to change it): asked first (what the Host then does, and that being found grants nothing), then the switch changed as on the Remote access page (written down first, sent once, read back when its answer was lost), and then the invitation made again (the No address to share yet page and its states: Allow nearby devices?, Allowing, Ready to invite, Change not confirmed and Checking your change, Change not applied, Original result unavailable, No local address yet; the setting with the time this device read it, never a time it does not keep; a reading failing since says the last value, its time and that it is not confirmed now, offering only to read again; a change applied is history, the setting as read since saying how it stands (a reading begun after the change, one begun for it once a reading under way ends; a reading begun before, its answer late, says nothing of since), so turned off by another device is said so; read back, the setting takes that reading's own time). An invitation made with no address another device can use is settled once read, as a shown one is: making a new one goes through the form, never taken for an invitation not confirmed; one whose creation is not known is still read back by its operation. It goes through the window's bridge, the owner verified, as the window's other changes.

### Devices on this network, and the relay's routes

- **Add a Host → Find nearby devices** (`/nearby`; iOS and the desktop application: Network.framework's NWBrowser for `_alphaavatar._tcp`): each Host announced is a candidate, listed once by address, with the saved Host whose host_id it claims as a hint only. Choosing one opens pairing with its address filled in (its code entered, its identity compared, its owner's approval): being found proves and grants nothing (neither paired nor not, nor its identity), and its page (Pair with this Host) says so: nothing checked yet, and a saved Host whose host_id it announced named as what it may be, a hint only, with nothing connected or checked by itself. It offers scanning or an invitation instead, and has Nearby as the page before (a saved Host paired again keeps the plain address-and-code page). An address not found is said so for that Host, its finding tried again on its own a few times (5, 15, 45 s), and Search again browses anew without leaving the page. Looking goes on with no end of its own, so no "none found" is said; each Host found is named by its saved name, otherwise its address; Local Network turned off, how to allow it, and a search that could not run are each a page of their own. iOS asks for Local Network access (`NSBonjourServices`); refused, the page says how to allow it, with Open Settings where it can. A browser cannot browse DNS-SD: it says so and offers an invitation, the details and the saved Hosts.
- **The relay is this device's choice for each Host:** the Host offering one (its document lists a relay's route) is not this device allowing it. Relay use on this device (`/settings/host/<id>/relay`, opened from Remote access and from Connection details, and Back to the page it came from; Remote access when opened directly) says its scope (this device → that Host), when the choice was saved here, the connection as this device last checked it, the relay service as the Host's own status says it (read over this device's connection: current, as last read, or not known, with the Host's time and this device's), and the relay addresses saved here, each with two facts apart: how it was saved (entered here or from an invitation, or taken from a signed document) and whether the latest signed document verified here lists it, with its number and when it was verified, or that none was verified here yet (a record saved before this evidence gets it the next time its document is verified, kept from then on and not rewritten while the document is the same); neither is taken as the service being on, and none is dropped for it; allowing asks first (what the relay sees), turning it off asks too and changes nothing on the Host (its relay stays on for other devices). Not allowed, a relay route is never tried and the relay's document copy never read; a Host whose direct routes did not reach it, offering a relay, says so beside the connection with a way to this page. Turned off while anything waits (a direct probe, a challenge), nothing not yet sent goes through the relay, probes included: the permission is read as saved right before each request over a relay route (`relay_not_allowed`); what was sent keeps its result, never sent again. Direct routes are never held back by it: a pairing request made through the relay is withdrawn over a direct route once one answers, relay turned off or not.
- **A relay's route** (`https://<relay>/v1/hosts/<host_id>`, listed by the Host's signed document while it is linked), where this device allows it: tried only after the direct routes (it waits 2 s for them, or until they all failed), even when it was the route taken last, so a direct route that answers is taken over it. A request over it goes to the relay as an HTTPS proxy (HTTP CONNECT to `<host_id>.relay.invalid:443`, the relay's certificate as the system trusts it), then end to end to the Host, pinned as on any route; the challenge stays bound to that pinned key. iOS 17 and macOS 14 are needed (`ProxyConfiguration`): before them, and in a browser, the route is not taken (`unsupported`), nothing sent. The connection details name it as through the encrypted relay. A route the Host no longer lists (the relay unlinked, or turned off) is deleted with its next document, as any other.
- **Back to a direct route** (wrap-up 1 of the f1bcea33 review): while connected through the relay, the direct routes are tried again, 30 s at first and then later each time (up to 10 min), each proving the Host's identity, nothing secret sent; one that answers is taken at the start of the next check, requests already under way finishing over the relay, never sent again. Taken back and failing within 2 min, the wait doubles, so the connection does not flap; a network change starts the waits again.
- **A Host whose address changed:** when every saved route fails, connection supervision watches this network for a while (120 s after each failure, not on cellular or offline) for a Host announcing the saved host_id, and, where this device allows the relay, reads the Host's document from its relay (at most every 5 minutes, the relay's certificate as the system trusts it). Candidates are kept per Host, network and address: another identity answering there is final on that network; a transient failure (no answer, the document not read) is tried again on its own timer (5 s, doubling to 60 s), whatever the ordinary checks' wait; a check canceled, or whose network changed meanwhile, records nothing; Check now verifies again from scratch. Either is a candidate only: an announced address is verified (its `/hello`, the document signed by the saved identity and no older than the one saved, a fresh challenge over that connection), and a document read from the relay by its signature and sequence, before its routes become the saved Host's; then the next check reconnects. Nothing is paired again; a forged or unverified candidate changes nothing.

### The Host window's own rules

- **Each request names its Host.** The native side reaches whichever Host answers this computer's socket at each call, so decisions, the local window's opens and closes and the readings of them carry the Host they are meant for (`AlphaAvatar-Host`); another Host refuses before doing anything (`other_host`), and its "no record" is never taken as the first Host's.
- **A request is decided on the Host it was read from.** The pairing list names its Host in the same answer as its requests (`host_id`), and a decision held keeps its Host's ID (`HeldDecision.hostId`) across the window opened again and the application restarted.
- **The local window, by operation.** Opening or closing it is an operation of an ID the page made (`POST /api/pairing/local/open` or `close`); what became of it is read by that ID (`GET /api/pairing/local/operations/{operation}`), and a Host restarted keeps no operation, which is said as unknown.
- **A window kept while hidden** keeps its page, so it follows a request by its ID: a new request shows itself once the one shown has ended, a result not known first.

## Long operations

Starting or stopping an Avatar, a configuration check, Doctor, a file's text saved and a form's
save run on the Host as long operations (see the
[management API](../cli/host.md#the-management-api)); the App asks for them
and finds what became of them (`services/hosts/host/operations/`). The Avatar page uses them (below); the
other pages come with theirs.

- **Written down first.** A request is kept per saved Host (`held-operations.ts`) under a request
  ID made for it, with the Host's record of operations as last read, before it is sent; it is
  sent once. What is kept and what is sent are one snapshot (what it asks for, what its path names,
  such as the file or bundle, its body and reading), taken when it is asked; a request kept before
  any path was named reads as it was. Answered, the operation is followed to its end; refused, nothing ran
  and it is let go; unanswered, it is kept, its outcome not known.
- **A copy says what became of itself.** Each copy sent is counted first. A refused copy (or one
  that never left) lets the request go only while it is its one copy and no answer named its
  operation; a copy sent again that is refused, or a first copy refused after another was
  answered, leaves it held, not known. An operation the Host says ended (`operation_ended`) is the
  request's end.
- **Its body is a secret.** What a request asks may hold credentials (a configuration's
  overrides): the App's records keep only what it is and the SHA-256 of its body, and the body is
  kept as a secret, as the Host's own credential is (for the session alone when that is), removed
  with the request. Sent again, a body is used only if it hashes to the request's; gone with a
  session, nothing is sent.
- **Read back first.** A request held is read back by its ID: its operation (followed
  from there), ended without its result, or no trace. No trace means "never accepted" only when
  the reading taken before the request proves it (the same record, nothing forgotten since); only
  then, and only while its body is still kept here, is it recovered: the same request sent
  again, with its request ID, what its path names, its body and reading, which the Host answers with one operation however
  many copies arrive. Never another request in its place. Every copy carries the reading it was asked against, and the Host refuses a copy
  found nowhere once its record moved past that reading: a copy sent again then stays not known. Otherwise it is not known: what it acts on is read as it is now, and asking
  again is the person's choice. A Host that was stopped under it says `interrupted`, never that it
  did not run.
- **Leaving cancels nothing.** Leaving a page, a lost connection or the App restarting stops only
  the waiting; the work is the Host's. Canceling is asked for explicitly, and the operation may
  still end otherwise.
- **Let go on this device alone.** Once its end is shown, how it ended is written into its record
  here (the Host's summary of the end, with what the page goes on to and what it keeps of the
  result to do so, never a credential's value), then the record is let go. One whose letting go
  could not be written is shown as such and written again on its own, also once the page is shown
  again or the App restarted: taken up from that record, nothing is read from the Host, asked of
  it or sent to it again. Where nothing could be written at all, it is read back as any request held.

### The Avatar page

The Avatar page (`screens/settings/hosts/host/avatar/`, `services/hosts/host/avatar/avatar-control.ts`)
shows the Avatar as the connection reads it, and starts or stops it; the Overview's Avatar row and
the Host's navigation open it.

- **Reviewed first.** A start is reviewed on a page of its own: the saved default with its
  revision as read, the target and this device's permission. The request names the bundle and is
  bound to that revision (`reviewed`): a default changed meanwhile is not what starts, and the
  bundle saved again before the Host loads it, even once the start was accepted, fails the start
  before anything runs, said so with a new review offered. The profiles a bundle names are not
  shown, so not bound. A stop names the run shown, so a run started meanwhile is never stopped by
  it. Both are offered only to a device holding `manage`; this computer's Host is managed in the
  application's own window.
- **What a start would use, as read.** The saved default and its revision; else why there is
  none to start: not read yet, the Host's saved settings unreadable (its problem shown, never
  "no default"), no default set, or a default naming no saved bundle.
- **One at a time.** While a start or stop asked from here is held, nothing else is asked from
  this Host's Avatar pages: they show that request, and asking reads it back instead. When this
  device cannot read or write what it keeps, the request stays kept, the page says so and offers
  only Check again, and nothing new is asked until it is read.
- **As the Host answers.** Accepted, it is followed; a reading that failed says so. Ended, its end
  is shown as the Host reports it (a failure with its message), and only a failure leads to
  another start being reviewed. Refused, it is said where it was asked: nothing ran. Not known,
  it is never taken for one that did not run, and only Check is offered: the same request read
  back, never another. An operation the Host keeps only by its end is read back by its request
  ID, never asked for by its ID again. What the Host answered stands though this device fails to
  write it down. Reading back sends nothing, so it is also done each time the connection
  reaches the Host again. Where no reading can tell (the Host's record began again, or no longer
  keeps requests as old), Done lets it go, whether it ran staying unknown.
- **Shown again, read back.** Shown again, or the App restarted, the page takes up the newest start
  or stop this App asked of the Host and has not let go: followed when its operation is known,
  read back by its request ID otherwise. Leaving stops only the waiting. Once a review page has
  sent its request it offers Back to Avatar instead of Keep stopped or Keep running: leaving then
  cancels nothing, the request may still run, and returning goes on checking what became of this
  request. It is read back by its request ID; only when the Host's record proves it was never
  accepted and its body is still kept here is it recovered, with the same request ID, body and
  reading. When that cannot be proved it stays not known, and no other request is made.

### Setup: editing a saved bundle

A saved bundle is edited from Setup (`screens/settings/hosts/host/setup/`,
`services/hosts/host/setup/`): each saved bundle opens its editor (`setup/edit`), a file's text its
own page (`setup/file`), and the repair after an upgrade its page (`setup/repair`). Only a device
holding `manage` edits; this computer's Host is managed in the application's own window.

- **As the Host declares it.** The form is the Host's answer (`GET /api/setup/bundles/{name}`):
  every setting as its module's schema types it (the Host's, the Avatar's, each selected
  implementation's own), the models, servers and capabilities Setup asks, each implementation a
  part can select and whether it is installed, each section's profiles. A value written outside
  the options offered is shown as written and kept; any other may be typed where the schema allows
  it. A mapping whose entries one schema types (MCP's servers) shows each entry written as
  settings of its own, by its key, a credential among them masked and never a field. Adding or
  removing an entry, a list or a mapping of texts no schema types here, and the settings of a part
  no installed package serves are edited in the file's text. Nothing of a plugin, provider, field
  or dependency is listed by the App.
- **Profiles by their full path.** A section's choices are the profiles the Host offers for it,
  each by its whole name with where it fits and how, who else reads it and its revision; choosing
  one sends that revision with the save, so a profile changed since refuses it. Changing a file
  others read says which bundles it affects before the check. A section's source is switched on
  its own: a section with unsaved changes is not switched, and a section switched is not edited
  until the switch is saved and the form read again, its settings then written in the file now
  chosen. A choice a newer reading leaves to decide keeps the section locked, nor is another
  chosen for it, until the person decides it; it is let go only as they decide it. Where the
  bundle writes the section itself, choosing a profile removes those settings from the bundle,
  their lines and comments with them: the check shows the lines they span, the names of the
  section's settings and that the comments among them go too, and the save waits until the
  person confirms it. Choosing none, the bundle writes the section, its
  defaults read where it writes nothing; a profile's file is never changed by a switch.
- **Credentials, never merged by name.** What the parts read is listed once for each source and
  state the Host reports, a variable read two ways shown twice; no value is shown. A setting that
  holds a credential takes only its name (`${oc.env:NAME}`, `<NAME>`, `Bearer <NAME>`); the value
  is stored on the Host. A server of one's own, and the variable holding its key, are written
  where the module declares them (the form's `server_path` and `key_path`). That variable goes
  where its key is sent: it is named for the server (never prefilled with the variable a
  provider's service reads, nor left empty, which would send the provider's own key to the
  server), and going back to a provider's service, or to another provider, writes the variable
  the form read for that same service, else none (the provider's own); the address, the model and
  the variable change together, nothing else of the draft, and no stored key is touched.
- **The draft is the person's.** Only what the person set is in the draft, each over the value the
  form read where it was set, and the profiles chosen, over the revisions the form read. It is kept
  on this device as a secret (as the Host's credential is), per saved Host and bundle, across a page
  left, a tab closed or the App restarted, until it is saved or discarded. One this device
  cannot read is said so and never taken for none: no draft is shown or made over it, and
  nothing is written in its place until it is read. A save that succeeded lets go of what it
  sent alone (the request kept on this device says what that was, whichever page takes its end
  up), every other change kept, merged over the file it wrote and never taken for saved; it is
  finished here, the draft read and what is left of it written, before its request is let go.
  Not read or not written, the save is still shown as saved, its request kept, and trying again
  only updates the draft here, never sending the save again. Leaving with one asks to keep
  editing, keep it and leave, or discard it. A masked value is never part of it. Its writes
  to this device, its removal and its reading run one at a time in the order asked, whichever
  page asks: a later change is never overwritten by an earlier write ending late, and a draft
  discarded or saved is never written back. While a save asked from here is under way or not
  known, the draft is not changed. Where the Host left out a value it refuses and shows the
  default, setting that default is a change: the file still holds the refused value.
- **Checked, then saved.** A draft is checked first (`.../review`, nothing saved): a setting at
  fault is located, one a field types shown there, any other in its file's text; a change a file
  cannot take safely (`config_uneditable`) leads to its text. Checked, the page says what would be
  written (each file, its revision before and after), which bundles it reaches, the credentials
  required and not set, the packages missing, and when it takes effect. The save is then asked
  through Long operations (`setup.save`) with the bundles the check showed: comments, fields
  outside the form and every untouched line stay as they are.
- **The latest file decides.** A file saved since the draft was made refuses the check or the
  save; the form is read again and the draft merged over it: a change whose setting is unchanged is
  kept, one the file now holds already is dropped, and every overlap, a chosen profile changed
  since included, is the person's to decide (keep theirs or the draft's, or decide later), then
  checked again. What was left to decide is checked again on every reading, so it is shown and
  decided at what the files hold now, the save bound to that reading's revisions. Nothing
  undecided is sent, and an old draft never overwrites the latest file.
- **Packages on demand.** When the check says the draft needs packages this Host lacks, they are
  listed by what needs them, apart from model weights, which are fetched at the first start or by
  Doctor. Installing them is asked only when the person confirms (`setup.install`), never saving
  the draft; its progress, the package at hand and Cancel show as the Host reports them. The Host
  uses what it installed once it starts again, which the page says. A Host whose Setup installs
  nothing says so, with `alphaavatar setup` to run on it.
- **Saved is not running.** A save never restarts the Avatar: the page says what was saved, and
  whether the running Avatar read a file saved since (its next start uses it) or does not run.
- **A file's text.** Read as the Host shows it, credentials masked, the lines a check located
  shown apart; saved over its revision (`config.write`) only where the Host answers `editable`.
  The text edited keeps the file it was made over and is saved over that revision alone. Saved
  meanwhile elsewhere, the save is refused, and the file read again is merged with the edit line
  by line over the text both began from: what only one side changed is taken, beside whatever the
  other changed next to it, and shown to check before saving; only the lines both changed
  otherwise (lines added at the same place, or inside lines the other side replaced, among them)
  are each the person's to decide, nothing saved until every one is. Every reading sets what the
  edit is compared with: the same revision keeps what was decided, the edit's own revision back
  again leaves nothing to compare, the edit kept. A write's end is said as the Host says it, whole or kept without its result:
  saved lets the edit go, any other end keeps it. A
  text holding a credential's value, an `api_key: ${a.b}` among them (an interpolation reading
  no variable is masked as a value there), is answered not editable: the page says why and offers
  the repair (the setting changed in the form to a variable or a placeholder, the credential stored
  on the Host, or the file edited on the Host), never says the configuration cannot start, and
  never saves the masked text or one built from it.
- **What was asked, kept.** A save, an installation, a file's text and a check are each written
  down before they are sent (request ID, what the path names and the body, the body kept as a
  secret) and taken up again when the page is shown again or the App restarted: followed, read back
  by request ID, sent again only when the Host's record proves it was never accepted and the body
  is still kept here. Not known is said; Stop tracking, offered only where no reading can tell,
  cancels nothing and is no failure: the files are read again before anything new.
- **Repair after an upgrade.** As the Host keeps its last upgrade (`GET /api/setup/upgrade`):
  updated with bundles to repair, pending (the previous installation retained, the same upgrade
  command run again on the Host once repaired), failed or stopped, each with the builds. Each
  setting at fault is located (bundle, section and part, file, line) and opened in the form, the
  setting the form reads it from shown first, or in its file's text, the value kept. A bundle is
  checked again as start would load it (`config check`); it passes only when that check says so.
  Nothing is migrated, overwritten or guessed.

### Setup: a new configuration, credentials and restarting the Host

Setup's other pages complete what `alphaavatar setup` does on the Host, each step confirmed on its
own:

- **A new configuration** (`setup/new`) is created with its name and Avatar ID, created only:
  installing, enabling and starting nothing, never made the default even where none is set. A
  name taken says so and offers a free one; a creation whose answer was lost is read from the
  Host's configurations, never asked again.
- **A Setup under way** goes through its five steps, each a page of its own ("Step n of 5"): its
  parts (where each layer's sections are written, by profile), their installation (what it needs
  read first, then installed as the Host reports it, cancelable; nothing downloaded where the
  Host has it), its capabilities (each switch as its module names it, the packages their local
  inference needs recalculated as they change, then installed, each counted as the Host installs
  it), its models (those of the parts selected and the capabilities on, each named as its module
  names it, else by its role; the choices checked, reviewed and saved on going on) and its
  credentials (below). A source chosen on the parts step is checked, reviewed and saved before the
  installation, then read again, so the later steps change it where it is now read from: its
  review shows each source's change (from where to where, what that does, who else reads that
  profile) and the lines its save removes or replaces in the file as written, comments among
  them, credentials masked; what it removes from the configuration itself is confirmed for that
  draft alone (a draft changed since is checked again and confirmed again), as the editor does.
  A part whose settings this Setup changed takes no other source until those changes are saved
  or undone (undone on the part's own page, as asked), and a source a newer reading left to
  decide is kept or given up there; a part whose new source is not saved yet is shown as it
  stands on the later steps, its switches and models not changed, said so. Then the check that enables it, each
  item as the Host reports it, the Host's restart where what was installed needs one, and the
  Avatar's start, confirmed once here. Names and short purposes come from the Host's form, as the
  modules give them in each language; raw setting paths are never the names shown. Where it
  stands is kept on this device for each Host and configuration: leaving a page, the App or the
  Host restarting, it goes on at the same step, an installation or save under way taken up again,
  and goes on from a step only once what it asked there ended, was let go on this device and the
  form read again: a request this device could not let go stays on its step, said so, read back
  from there, and one let go whose form was not read goes on once it is, never before. Setup's
  home lists each one under way on this device (going on with one on another device is
  separate work). The credentials page and the sign-in opened from it, and a restart asked from
  it, return to it: the sign-in back at the credentials step (its Continue setup),
  its credentials read again there and the rest it needs handled there, nothing checked or moved
  on by itself; the credentials page's own Check the settings checks at once, as asked there; a
  restart from a Setup goes back to its step with Continue setup.
  An installation from the editor goes on to its Setup. What this device keeps comes first: a
  record it cannot read is said so and read again, never replaced by a new Setup (its check
  stays its own); a save it cannot make stops the step that needed it (no check is asked under
  an ID not kept, no enable sent before its asking is kept). **Stopping this setup**, asked
  from its steps and confirmed first, only ends its guidance on this device: its saved
  configuration, its keys and the Host's default stay as they are, nothing asked is canceled, and
  other devices' setups do not change. It is offered only with nothing of its own held or
  tracked (a check or an enable not known is settled or stopped first); a stop this device could
  not keep is said, the setup still there to go on with or stop again.
- **Enabled only as chosen, by its own check.** Its check (`config check`, an operation) is
  written down as that Setup's: no other check, another configuration's, Repair's or an earlier
  Setup's, is taken up or enables it. Passed, it is kept with each file's revision as the check
  read them, and the person chooses to enable it or keep the current default, both as it
  finishes and as it is taken up again (keeping the default keeps the setup, checked, to enable
  later). Enabling sends those revisions: the Host makes the
  configuration the default only while they are unchanged, comparing them under the lock its
  writes take, so a file another client saved since refuses it and it is checked again. A check
  that failed, ended with its summary alone or was refused is checked again only as a new
  request; one no reading can tell is stopped only as the person asks, its unknown result kept
  on this device before the request is let go; its saved settings are then read again from the
  same Host, and a new check is started only as the person confirms, with nothing of it still
  held. An enable is written down before it is sent; one whose answer was lost stays unknown
  across pages and App restarts: shown again, the Host's default is read first and nothing set,
  this configuration said enabled; another default, none or a reading that fails keeps it
  unknown (none of them proves it failed), read again as the person asks, never sent again.
  Tracking it can be stopped, as the person confirms: nothing is canceled or sent, the unknown
  result is kept on this device first (a stop that could not be kept says so, saved again as
  asked), and stays unknown. The Host's default is then read before anything else: this
  configuration being the default is said (it does not tell how the earlier request ended) and
  the setup goes on as chosen; another default can be kept, the setup kept to enable later, or
  the configuration enabled with a new request the person reviews and confirms, the Host comparing
  the check's revisions like any enable. A default that could not change is retried alone,
  nothing saved again, said so where none was set. Once the Host made it the default, a next
  step this device could not keep stays enabled: it is saved again, or the Host is read again
  only; a default another client chose since is said and kept as it is, never set back, and
  enabling is not offered again. Enabled, whether the Host must restart first is read; until it
  reads not needed, the start is not offered.
- **Refused as the Host stops or restarts** (`host_stopping`), on whichever page asked (a check,
  an enable or a creation in a Setup, a save in the editor or a file, a key change, Repair's
  check, the Avatar's start or stop, a restart): nothing of it started, and what the person chose
  is kept. Reconnecting waits for a check of the Host that ends after they asked: an earlier
  result, or one of a check already under way, does not count, and a check that does not reach
  the Host or verify it as the saved one says so, to reconnect again. Once it did, the request is
  reviewed on its own page, where it is confirmed anew (a check on the Setup's steps, an enable at
  its choice, a key at the keys, an installation with its choices restored and the latest plan
  read again before it can be confirmed, a restart at its confirmation, a start once the
  environment is read again); nothing is sent again on its own.
- **Installing, planned first.** Before installing, the editor reads what it would do
  (`setup.plan`): the packages and download of each stage and the room needed and free; it is not
  asked while the room, the machine or a build published nowhere refuses it. A part selected in
  the saved settings (a file edited by hand included) and not installed is installed from the
  editor's overview with no change to make. What an installation added is read at once: the form
  and its checks run with the packages `current` holds.
- **Credentials** (`setup/credentials?bundle=<name>`) lists what the bundle's parts read, set or
  not and where from, never a value. A key is added, replaced or removed on the chosen Host only
  once confirmed, the configurations sharing it said first, the safe action first; each is a
  `credentials.write` operation, written down first. One not known is read back by its request ID
  and never sent again; once no reading can tell, its tracking is stopped only as the person asks,
  its result kept as unknown on this device until the Host's current credentials were read again
  and a new change confirmed, or the key kept as it now is (a key there proves nothing of the
  earlier write); while they cannot be read, nothing is written. Every way into a key, from Setup,
  the editor or a new configuration, leads to this page, so the earlier change is checked before
  any edit and again as one is sent. What the person is adding, replacing or removing is kept with
  the Host's credentials, over the key as it was read: read again with another source or state,
  it is set aside for good, as it is once a change is stopped, the key kept or a write asked;
  nothing typed or confirmed before comes back. The shared use is said only as far as it is known:
  the configuration's own reference, other uses possibly unknown; a key the configuration reads
  from the Host's environment or a file is said not to be the saved copy's use. A saved key says
  nothing of whether its service works.
- **Signing in instead** (`setup/sign-in?bundle=<name>&method=<method>`) is offered on the
  credentials page for the keys a sign-in the Host offers fills, named as the Host names its
  service. Nothing is asked until this device's record of an earlier sign-in whose result stayed
  unknown is read; one that cannot be read is said, and read again as asked. What it does is said
  first: the Host gets a sign-in link, which this device opens at a tap of its own (a browser
  that does not open is said, the link kept to try again or share with another device the person
  controls); a project is chosen here, and its credentials are saved on the chosen Host. Asked,
  the Host signs in (an operation, written down first, read back by its request ID and never sent
  again). The projects are listed with their servers; the one chosen is confirmed with the kind of
  key made (a personal key: what it can do, and that it ends as the account leaves the project)
  and where its credentials go, and replacing credentials already there is confirmed apart, or
  they are kept and the sign-in ended. Every end says how it ended and, apart from that, what the
  Host kept and left as it says it: saved, the temporary sign-in ended or not; a key made whose
  saving is not confirmed, checked by a cleanup, never made again; declined, expired, no project
  or no access (connect again or type the details: that sign-in is over), or failed; canceled. A
  cleanup is retried as a request of its own, once the end shown is let go here; it is said
  finished only where its result says each item settled, never where it failed, was interrupted
  or its result is not kept. One whose result no reading can tell is tracked until the person
  stops, kept as unknown here until the Host's current credentials were read and a new action
  confirmed. What earlier sign-ins left is listed whole, each by its project and the end of its
  record's ID, and checked again; or their follow-up is stopped all together, the confirmation
  showing every record it lets go. A result that lets some go keeps their unknown on this device
  (with the records) before it is let go, retried or left, merged only into this device's record
  as read to its end (one still being read is waited for; one that cannot be read is never written
  over, the result kept and its request held until it can), every other record and the
  credentials it names kept; a later result that settles the others still says them unknown; the Host's current credentials are then read, in one press,
  before a new action. A check answered with no record says only that none is pending now.
  Typing them by hand stays offered throughout.
- **Its check** shows each item as the Host reports it (the configuration, its storage, each
  part, the models and packages, the credentials it needs, and each service its parts reach),
  each said for what it is, a configuration check or a network connection; how many have
  ended with a bar only once the Host gives their total, else the stage it is at; nothing
  advances with time, and a press elsewhere changes nothing it shows. Asked again after one
  ended, the parts' checks the last one passed are kept where nothing they read changed
  (unchanged, said so) and the scope said: the checks the change affects run again, or why every
  item runs again. An item that needs attention, a package missing included, is repaired where
  it is changed: at the step that holds it (its installation, its credentials, the switch or the
  model it is); else, for a setting it names, where that setting is edited, the editor's field
  typing it, or its file's text at the line writing it when no field does, each opened for this
  Setup and back to it once saved and read again, its check then asked again as the person
  chooses; else, the part itself at fault, at the parts. One that ended without saying whether it
  passed offers checking again or going back to the credentials step. A service not reached needs
  attention as a part does: its repair at the credentials where its address is one; at the field
  typing the setting its module says the address is written at where it is a server of one's own
  (Edit server address: that address alone on a page of its own, with the server's name and the
  file it is saved to, checked and saved alone: every other change of the draft is kept as it is,
  never sent or taken for saved, and a credential written in the same file is kept and never
  shown. Its review shows the address as the form last read it and as typed, the
  configurations its save reaches, and that the service's saved credentials may be sent to the
  new address; changed after its check, or the files read again since, it is checked again
  before it can be saved. The address's change, what is left to decide of it and the value it
  is over are one state: where the file's address changed since it was typed, the two are
  compared, the person's checked again over the latest, the latest kept (the earlier input let
  go, nothing of it left to save), or decided later; typing again decides it too. Cancel puts
  back the input the draft held when the page opened, merged over what the file holds now as
  any change after a newer reading is: kept, dropped where the file holds it, or left to
  decide. Saved, the page says how many other changes are still a draft. An MCP server's URL is
  among them, by its server's entry);
  else, a provider's own address or a server no field types, only checking again once the Host's
  network is seen to, never its file's text. One whose reaching cannot be told here (the proxy the
  Host reaches it by is one the check does not go through) says so, never that it is not reached,
  with the proxy's reason: Can't verify the connection, try another network and check again, or
  back to setup, no address to edit; it passes no more than one not reached, and no check passes
  with either. What the parts reach not read is said apart (couldn't read), never as not reached.
  Ended, what needs attention is listed first, Show all results listing every item and Show
  issues only listing those again. Every result shown, its settings' row (Settings · Details)
  opens Check details with its configuration, the parts it needs and the credentials they
  need, each as that check reported it. On the page of a check that passed, its settings and
  models' row (Settings & models · Details) opens its configuration and its models and
  packages, as that check reported them (kept with the Setup; a record kept before they were
  says they are not known), and its network as reached then. Back to results returns to the
  results as they were shown, Back to setup to the Host's Setup. Passing is said for what it is: the
  configuration as written, installed and stored, and each service's server taking a connection,
  nothing asked of it, which says nothing of a key, a model call or a call; whether the Avatar
  runs and whether a call goes through are a start's and a call's to say.
- **Its start**: once enabled, the Host's environment and the Avatar's state are read from the
  same Host; a restart needed comes first; the start is then confirmed once, bound to each file
  its check read, and followed as the Host answers it. An answer lost is read back, never sent
  again; where no reading can tell, tracking stops only as the person confirms, the unknown result
  kept on this device first (not kept, it stays tracked, to save again); the Host is then read
  again, and a new start is offered only with the Avatar read not running and the environment
  ready, the earlier result still said unknown (no longer once a new start is asked). Found
  running, the Avatar is shown as it runs. A start failed because a file was saved after its
  check goes back to the check; the Avatar page leaves a Setup's own start to that Setup, reading
  the Avatar from the Host as it runs. A start that succeeded is kept on this device first, before
  its request is let go and then the Setup's record: a finish this device could not do (leaving,
  the App restarting or a write failing included) leaves the Setup finished, its success kept,
  only its record left to let go, again as asked: its request not read back (opened again with
  no Host to read it from), finishing reads it back first by its operation, else its request ID,
  then lets it go; nothing new is asked of the Host. It never offers a start again, the Avatar stopped since or not.
  Started, its page says each fact apart: the configuration as checked, the network connection
  then (how many services were reachable), the Avatar as it started, and its calls: not verified,
  since nothing the Host reports shows a call (an execution reserved, starting, running or ended
  is none); only a real call from a client does. Network connection · Details opens Check
  details: what each fact covers (the settings check; the network tests, DNS, TCP and TLS only,
  a connection and nothing more; the Avatar as read now), the call not yet verified, with Back to
  results, to those facts as they were, and Back to setup.
- **A first Setup's credentials step** (`setup/new?bundle=<name>`) reads the sign-in that fills
  the bundle's credentials, as the sign-in page does, its service first, in a group of its own
  with its own actions, then the model services the parts read, each by its service and the
  parts reading it: nothing set up, it offers connecting
  (opening the sign-in page at what connecting does) beside entering the details; credentials saved,
  each value said configured and never shown, using them, managing them, or changing the project
  (its replacing confirmed apart; nothing cleared before); a required model service missing comes
  first; a Host not reached or not verified, too;
  while that is read, or a result is unknown, a request held, a record unread or something an
  earlier sign-in left, only looking at it first. Saved credentials are never said signed in. The
  sign-in or the typed details done, the same Setup goes on to its check with its Host, bundle,
  features and models as they were.
- **Restarting the Host** (`/settings/host/<id>/restart`) is offered once the Host reports a
  restart needed to use what was installed, from Setup, an enabled configuration and the Avatar's
  start, which goes there first while one is needed and waits while that is being read or could
  not be (the Host refuses a start then too, `restart_required`). It says what stops (a running
  Avatar and its sessions), the safe action first, then asks `host.restart`; the Host takes no new
  work from any client until it ends. The Host is back once its connection reads it started after
  that operation ended, and ready only once it runs what `current` holds; asked from a Setup, it
  returns to that Setup. Not back within two minutes, it is said not recovered and still watched;
  nothing is asked again while its result is not known.
  Until it is confirmed back, the Host's overview says it is restarting, or checking after the
  restart, and its Avatar not confirmed while it restarts: never the connection or the Avatar as
  read before it, said as now; the connection and the Avatar's run are each read again. Its row
  there leads to the restart page, whose Check again (back but not ready, or not back) verifies
  the same Host again, reads the original restart back where its result is not known and reads
  again what the Host runs: never a restart asked anew.
- **A file's text edited and not saved** is kept on this device (as a secret, as a draft is) and
  found again after the App restarts, merged with the file as read then.

## The Web App: developers and demos

On Linux, and for demos, the App runs in a browser, a client authorized of its own.
On the Host's computer, at the Host's local entry (`http://127.0.0.1:<port>`, which serves this App's Web export), Get AlphaAvatar offers "Authorize this browser" under AlphaAvatar already installed (`services/hosts/add/pairing`, `beginLocal`): the same pairing, asking for `manage` and `pair`, decided by the user of the Host's computer.
On macOS that is the desktop application's Host window; on Linux, in a terminal on that computer, `alphaavatar host pair` shows the requests waiting with their comparison codes and approves one once checked ([pairing devices](../cli/host.md#pairing-devices)).
Once the first authorization has closed, Linux has no command to open the local window again yet; other devices pair by the invitation `alphaavatar host pair` shows.

The browser's credential is its own, kept for the tab's session unless remembered, and its device on the Host is its own; nothing it holds is the desktop application's, nor the other way round.
When the Host takes no first device, the page says why and sends nothing.
The Web export checks the Host's version and identity as anywhere: a page left open across an upgrade meets the version check.
