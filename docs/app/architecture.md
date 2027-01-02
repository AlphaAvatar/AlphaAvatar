# App architecture

How the App's code is laid out, which layer may use which, what its runtime owns, how it reaches each platform, and where its interface text and preferences live.
The package overview is the [App README](../../avatar-app/README.md); building and checking it is in [CONTRIBUTING](../../CONTRIBUTING.md#app-development).

## Layout

```text
avatar-app/
├── app.config.ts        # Expo configuration; its version is package.json's
├── package.json         # Dependencies and scripts; "version" is written from VERSION
├── assets/
│   ├── fonts/           # Geist and Geist Mono (SIL OFL 1.1, OFL.txt)
│   └── icons/           # The design's App icons, one folder each: its vector and its 1x, 2x, 3x
│       ├── controls/    # App / Icon, 16 points: what a control does (back/, check/, close/, …)
│       └── symbols/     # Settings / Symbol, 20 points: what a row is about (network/, setup/, …)
├── modules/
│   ├── alphaavatar-transport/  # The native Host transport (Swift, URLSession and Network.framework)
│   └── alphaavatar-keys/       # A hardware keyboard's keys on iOS, for what opens over a page (Swift, UIKeyCommand)
│       ├── apple/       # Shared with the macOS desktop application: transport, pins, signatures
│       └── ios/         # iOS only: its Expo registration, the Local Network check
├── scripts/
│   ├── ios-smoke-screen.sh  # The iOS smoke test's screen check
│   └── protocol.mjs     # Generates src/protocol/generated.ts from the Host's contract
├── src/
│   ├── app/             # Routes (Expo Router): each composes a screen with its services
│   │   ├── settings/    # This App's Settings, and host/[id]/ for the Host Settings manages
│   │   └── host-window/ # The desktop application's own window for this computer's Host
│   ├── screens/         # Pages, nested by function
│   │   ├── interaction/, workbench/
│   │   └── settings/
│   │       ├── overview/, preferences/ (Preferences, Language)
│   │       └── hosts/
│   │           ├── add/ # Adding a Host: welcome/, install/, this-computer/, pairing/ (scan/)
│   │           └── host/
│   │               ├── overview/  # The Host's overview, and connection/ beneath it
│   │               ├── access/    # devices/ (shared by Settings and the window), window/
│   │               │              # (the window's home/, request/, recovery/)
│   │               └── setup/     # The Host's Setup: edit/ (a saved bundle), file/ (a file's
│   │                              # text), repair/ (after an update)
│   ├── components/      # Shared, by function: shell/ (frame, navigation, layouts), controls/,
│   │                    # content/, host/ (a Host's facts and versions in words)
│   ├── i18n/            # The interface text (Simplified Chinese, English) and the language rules
│   ├── theme/           # The design's variables: colors, state colors, type, spacing, materials, motion
│   ├── services/        # The runtime (runtime.ts; react.tsx lends it to screens) and its
│   │   │                # services, nested by function as the pages are
│   │   ├── hosts/       # The saved Hosts
│   │   │   ├── add/     # pairing/, nearby/, this-computer/
│   │   │   └── host/    # connection/ (the Host's client, routes, identity; save-mode/),
│   │   │                # operations/, avatar/, setup/ (edit/, file/, repair/),
│   │   │                # access/ (remote/, window/ with home/ and recovery/)
│   │   └── preferences/ # This App's own preferences
│   ├── protocol/        # The Host's management protocol (generated.ts), invitations, addresses
│   └── platform/        # Platform boundaries: http/, storage/, crypto/, network/, environment/,
│                        # desktop/, share/; each lent through its index
└── tests/
    ├── unit/, screens/  # No network and no Host
    ├── http/            # Real HTTP on local servers: redirects, deadlines, cancellation
    ├── storage/         # The Web secret store over IndexedDB and WebCrypto
    ├── platform/        # The Web build's own platform modules
    ├── lint/            # The import rules between the layers
    ├── protocol/        # The generator
    ├── ci/              # The iOS smoke test's screen check, run as the workflow runs it
    ├── contract/        # Answers recorded from a real Host
    └── integration/     # Against a real Host started from this repository
```

A page's own components sit beside it.
The pages are nested by what they do for a person, not by where they are opened from: [App navigation](navigation.md#page-hierarchy) lists each page and its place.
Shared abilities keep their own boundary whatever page uses them: the connection to a Host is `services/hosts/host/connection/`, not a page's.

## Layers

ESLint checks who may import whom (`eslint.config.js`, one complete rule per directory), and `tests/lint` tests those rules.

| Layer | May use |
| --- | --- |
| `app/` (routes) | Anything: routes compose. |
| `screens/`, `components/` | Services only through `services/react` (other service modules for their types only); never the platform. Screens may use components; components never use screens. |
| `services/` | The platform and the protocol; never a screen, a component, a route, the theme or the interface text. |
| `platform/` | The protocol; never the services. |
| `protocol/`, `theme/`, `i18n/` | Nothing else of the App. |

Services, the platform and the protocol stay language-neutral: a state or a refusal is a value, and the page says it in the person's language.

## The runtime

### Ownership and order

One runtime per JS runtime (`services/runtime.ts`, made by the root layout through `services/app-runtime.ts`) owns the services and the platform resources they run on.
Its services are the saved Hosts, every saved Host's supervision, this computer's Host in the desktop application, pairing, Access changes held for each Host, save-mode moves of their credentials, and this App's preferences.
Its resources are the Host transport and the secret store.
Services borrow what is shared and cannot close it; screens borrow the services through `services/react.tsx`, so moving between pages creates and stops nothing.

Starting, the runtime first begins reading the App's preferences, then, while that read goes on, opens the transport, loads the saved Hosts, starts supervision and this computer's Host, and goes on with a pairing kept from an earlier run.
The start is done when all of them are, the preferences read included; a preferences read that fails does not fail the start.
The pages wait only for the preferences: the root layout shows nothing until they are read, so the App never opens in one language and turns to another.

Closing goes in reverse: pairing (what it runs is abandoned: everything a later run needs was kept before it was sent), this computer's Host, supervision, the saved Hosts (operations admitted are let end), the transport (its exchanges end) and the secret store.
A start that fails ends what began; a close while starting stops it at its next step; closing twice is one close; a part that fails to close does not keep the others open.
When Fast Refresh replaces the runtime in development, the next one starts only once the replaced ones have closed, so a pairing is never waited for twice.
Nothing the runtime does changes a Host: it never stops a Host or its Avatar.

### The iOS transport's owners

On iOS each transport instance is a native owner with an ID of its own, within its JS runtime: its exchange IDs are unique in the module, and only it cancels or closes its exchanges and URLSessions.
The first transport a reloaded JS runtime opens reclaims everything the previous runtime left natively, and the module reclaims its runtimes when it is destroyed; a second transport of the same runtime leaves the first alone.

## Platforms

### Redirects and the native transport

The App never follows a redirect from a Host's address, so nothing meant for that Host reaches another one.
React Native's own `fetch` follows redirects before the App can refuse them, so on iOS and in the desktop application Host calls go through the App's own transport (`modules/alphaavatar-transport`, URLSession and Network.framework), which refuses a redirect before it is followed; `fetchTransport()` refuses to be made there.
An iOS build made with `ALPHAAVATAR_DIAGNOSTICS=1` also notes each route attempt and native exchange in the system log (`platform/environment/diagnostics`); other builds note nothing.

### The desktop application's bridges

AlphaAvatar for macOS (`packaging/macos`) is this App in a desktop application of its own, with two windows and a bridge each:

- The App window (`alphaavatar-app://`, `platform/desktop/app-window.ts`) has the native transport, records in the application's Application Support and secrets in the Keychain (never a browser's storage), and the link to this computer's Host (`platform/desktop/local-host.ts`).
- The Host window (`alphaavatar-host://`, `platform/desktop/host-window.ts`) alone has Access decisions, the local pairing window and the system's authentication of whoever is at the Mac.

Each window registers only its own handler and answers only its own scheme's main frame, so a Host window page decides nothing anywhere else (a browser, the App window).
A link a page opens (a sign-in's approval page, Installation help) opens in the system's browser, HTTPS only; nothing else leaves a window.
What the App is (`services.client`: a browser, the desktop application, a device) comes from what its platform does, never from what it renders with: whether remembering a secret is a choice, the name it pairs under and what is said of a connection's transport follow it.

The desktop application is built by CI; it is not yet accepted on a real Mac, nor signed and notarized for installing.

### The management protocol

The Host's protocol models are the protocol's one source: the Host exports their contract, and `pnpm protocol` generates the App's zod validation, types and endpoint table from it ([CONTRIBUTING](../../CONTRIBUTING.md#app-development)).
Every request under `/api/` carries this App's release version (`package.json`, from `VERSION`) and protocol revision; an iOS build's number and a build's own identity are set where it is built, for diagnosis only.
The Host's side of the API is in [host](../cli/host.md#the-management-api).

## Interface text and preferences

### Interface text

`src/i18n/` holds the App's interface text and the rules for choosing its language; every page and shared component uses it, so it is not under Settings or the services.
Each language's text has the shape of the English text (`messages/en.ts`), so a key missing in Simplified Chinese (`messages/zh-Hans.ts`) does not compile.
The root layout's `TextProvider` gives the language shown; pages ask for the text (`useText`) and never decide between languages themselves.
A page rendered without a provider (a test of one page) is in English.

Host names, addresses, IDs and what a person typed are shown as they are.
Every page's text is here, each function's in its own folder (`messages/<function>/en.ts` and `zh-Hans.ts`: a Host's pages, Access, adding a Host, the Host window), the rest in `messages/en.ts` and `zh-Hans.ts`.
Services stay language-neutral: a failure with a kind, stage or storage code is worded by the page from that code. Text a service or the Host gives in its own words is shown as given, in English, until it has a code: what the Host reports (a run's failure, its service's problem, why an invitation names no reachable route) and a few reading failures (Access's, this computer's Host's).

### The language chosen

The choices are System, English and 简体中文; System is the default.
Following the system, the system's first preferred language decides: Chinese, in any script or region, gives Simplified Chinese, and any other language gives English.
The platform reads the system's preferred languages (`platform/environment/languages`) when the App starts, then again on iOS each time the App becomes active and on the Web on the browser's `languagechange`; nothing polls.
A language chosen in the App stands whatever the system's.

The interface language belongs to this App on this device only: it is not the Host's configuration, the Avatar's conversation language or a model setting, and it changes nothing on any Host or other device.

### Saving it

`services/preferences/app-preferences.ts` keeps the choices in the App's records (key `alphaavatar.preferences`): the language, and the App's own Reduce motion and Reduce transparency, in one record saved as a whole.
A choice is shown at once and saved apart; saves are written in order, so the last choice is the one that stands, and only its outcome is shown.
A save that fails is read back: the earlier choice still there is "not saved" (Save again), the new one there is saved, and a read that fails too is "not known" (Keep checking reads it again, choosing nothing again).
Each choice's own saving (`saves`) is told from the record's: a choice is saved only when the store is known to hold it, that is, it is the record last confirmed (read back, or written by a save that succeeded, whichever save was the latest) and no write since that is under way, failed or not known may have changed it; otherwise it stands where the record does. So a Reduce motion change that was not saved never makes the language "not saved", and a language chosen back to its saved value after another write is not called saved until that write is settled; the language row and the Language page say the language's, and Preferences names the changes a save not confirmed is about.
A record the App cannot read means following the system; storage it cannot read at start means following the system with nothing known saved, its saving said to be unknown.

A change of language renders the pages again in place: no runtime, service or connection is made again, no page is mounted anew, and text typed, a pairing under way and Access changes held stay as they were.

## Surfaces, motion and accessibility

The theme (`src/theme`) holds the Brand System's values; components draw with them and never invent their own.
Panels, the navigation column and what opens over a page (a menu, a dialog) are glass where the page behind them is sampled, on the Web: a translucent fill, a background blur, a soft shadow and a highlight along the top edge. The compact header's buttons (the page above, the functions' menu, Back to app) float over the page: 4.5% white, a 24-point blur, the panels' shadow and highlight. On iOS no view samples what is behind it safely, so every surface is opaque `#121620` there, as the materials degrade, its edge, shadow, text and focus kept; a control's face on it keeps its own values.
The moving chosen face, a secondary button and a text field's shell have a liquid layer behind them, never over their label or the typed text: on the Web its light from the top left and an inner top edge; the refraction it would add needs the page behind sampled and displaced, which neither the Web's styles nor iOS views here can do safely, so the surface stays neutral there, as the materials allow. None with reduced transparency.
A page's content starts 24 points below the header (16 on a phone), its sides as wide as the layout gives; the safe area is counted once, by the shell.
With Reduce Transparency, the system's (iOS, or a browser's `prefers-reduced-transparency`) or the App's own (Preferences → Accessibility), every surface is opaque `#121620`, with no blur, its edge and shadow kept. Where the system's own setting is on, the App's switch keeps its short note and says so after it: turning the App's off does not undo the system's.
Motion answers a change and never plays by itself: what opens over a page rises 12 points and fades in, in 240 ms, and a menu, a picker's panel or a dialog closing goes back the same way in 180 ms, from wherever it stands, turning back if opened again on its way (it takes no press, key or Back and is read no more meanwhile, still showing what it last asked; its end only takes it down); with Reduce Motion, the system's or the App's own, it only fades, in 100 ms at most, and nothing travels or scales. Going to another context (the path, the page above, Back to app) fades the new page's content in over 160 ms, nothing sliding; with Reduce Motion at most 100 ms. A control takes presses from its first frame, and closing never waits for a motion.

Every control is at least 44 by 44 points, says its role and name to assistive technology, and shows keyboard focus: a light blue ring around a button, the same ring inside a row or menu item where one outside would be cut off, a brand blue outline inside a navigation text link. A scrolling area (a page, a dialog's body) that the browser gives a Tab stop of its own, where nothing in it takes focus, shows the same ring inside its edge while it has that focus; its arrows and Page Down still scroll it.
A button whose press sends a request or asks for a reading is under way from the press until that request is answered: the task in words in its label's place (the page's words, else Working…), a moving bar under it, and no second press; the page's other ways on, such as leaving or cancelling, stay open.
Pressed, a button's face shrinks to 0.97 and comes back once released, its text and target staying where they are; never while it is disabled or under way, or with reduced motion.
A page of a long operation says what its work is doing with one mark at the end of its title's row: reading, running, waiting on a person, interrupted, not read, or not known; none beside a progress that counts (an installation's count, a checklist). While the App follows the operation itself, the page has no Check status button as its main action; checking by hand is for an interrupted following or an unknown result. With reduced motion the mark does not pulse.
Once a long operation's end is shown, this device's record of it is let go first (only leaving meanwhile), then the page returns where the operation was asked from; a record that cannot be let go is written again on its own, nothing read from the Host or sent again. How it ended is written into that record as the letting go begins (the Host's summary of its end and what the page goes on to, never its result or a credential), so a page shown again, or the App restarted, lets it go from there, with the Host reached or not.
A page's move once an action it began ends (going back where a sign-in was asked from, on to the next step) happens only while that page is still the one shown: left for now, closed, or replaced by another page or another Host's, it moves nothing, and what it began goes on.
The navigation column's destinations, the path, a parent link and Back to app share one feedback: a face when hovered, pressed and current, and a focus ring inside; opaque faces with reduced transparency. The column's chosen face is one face behind the destination shown, moving to the next one in 220 ms (260 ms where it is touched), stretched at most 3.5% on the way, from where it is drawn then: a destination chosen before the face reaches the last one turns it as it stands (its place, height, stretch and opacity), nothing queued and no earlier move finishing after; with reduced motion it neither travels nor stretches, and fades in at its place within 100 ms. On the Web a face's color changes in 120 ms, at once with reduced motion.
With reduced transparency every state of a secondary button and of the compact header's buttons (at rest, hovered, pressed, under way) has an opaque face with an opaque edge, stronger when pressed: a press changes the face, never its opacity, and nothing see-through is laid over it; a round button, a whole-row entry, a text field's shell and a switch's track are opaque too. Reduce Transparency and Reduce Motion are independent: with only the first, faces still change in 120 ms and a press still scales; with only the second, the materials stay and states change at once.
Every setting with options, and every value typed, goes through one shared picker. The field is a row showing its value; pressing it opens a panel beside it (about 424 wide and 414 high at most, 6 below it, above it where there is no room below; on a phone a touch panel at most 354 wide, over the keyboard while one is shown), with a title, what it asks, the options (the one chosen checked) and Cancel at its foot. Choosing confirms and closes; Cancel, Escape, a press outside or Back change nothing and give focus back to the field. A model is chosen by its provider first, written with it once one of that provider's models is chosen; where a page shows a task's provider and model as two fields, the model's lists the chosen provider's models, or says a provider is to be chosen first. A value of one's own (Custom input) and a server of one's own (its address, model and the variable holding its key, chosen among the providers, or in a server setting's own list) are typed in an edit panel with Use this value and Cancel: nothing is written as it is typed, as a field is left or as the panel closes, only by Use (or Return in its last field) once what is required is there; going back to a provider's service is a choice in the list like any other. A text setting is typed the same way. A long list has a search; a list being read, not read, empty or matching nothing says so, as does a value no longer offered (chosen again as asked) and an option unavailable (with why); while the form is read again, or could not be, its page stays as last read and each picker says so, nothing changed meanwhile. Up and Down move the focus, Home and End to the ends, Enter or Space choose; on iOS a hardware keyboard's keys reach the panel through the App's own view (`modules/alphaavatar-keys`, its row ringed and brought into view), giving way to a text field holding the keyboard (its typing, cursor and input method first), Escape closing it. A part's implementation is chosen in the same picker, named as its module names it, its short purpose the panel's prompt; a field's setting path, and what installs each option, are in the panel's details, shown as asked. The variable holding a server of one's own's key is asked for that server alone: a provider's variable is never offered for it, and going back to a provider's service takes the variable the form read for that service, else none (the provider's own). The form and an installation's plan are read again only by their newest request: an answer arriving after a newer one was asked for is never shown.
In the macOS desktop application the page's canvas runs under the title bar, whose height is taken into the top of the safe area: the column and the header start below it, the band above left empty to the system for dragging. The main window's content is at least 640 by 440 points, the local approval window's 416 by 360; the Web page sets no least width of its own.
Escape closes the menu or dialog open, which keeps focus inside while open and gives it back to what opened it; a status that changes is announced without taking focus.
Text grows with the system's size: the layout reflows by the width the text has, so 200% text on a laptop gives the tablet's or the phone's layout.

Each page a screen test leaves rendered is checked for controls without a role or a name, under 44 points or text fields without a label (`tests/support/accessibility.ts`), and the theme's colors are checked at WCAG AA on every surface, glass or opaque.

## Boundary

The Host, its configuration, lifecycle and management API belong to [Avatar Host](../../avatar-host/README.md); the App reaches a Host only through that API and never starts a second backend.
A Host runs without an App.
How the App connects, pairs and holds access is in [Hosts in the App](hosts.md); its pages and their navigation are in [App navigation](navigation.md).
