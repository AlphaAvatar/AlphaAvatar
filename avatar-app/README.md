# AlphaAvatar App

The client that connects to and manages AlphaAvatar Hosts: one TypeScript + React Native (Expo) code base for iOS, macOS (a desktop application) and the Web.
People use the App on their own device; the Web App is for Linux developers and demos.

It is under development, and no installable App is released yet.
It has its framework, a client for the Host management API, saved Hosts with the secrets kept for them, every saved Host connected at once, pairing by invitation, a Host's Access, this computer's Host in the desktop application, and its pages: getting started, pairing, and Settings for this App and for the Hosts it manages, in English and Simplified Chinese where their text has moved so far.
Interaction and Workbench keep their places for later batches.

## 📦 Package structure

```text
avatar-app/
├── src/
│   ├── app/          # Routes: each composes a page with the services it uses
│   ├── screens/      # Pages, nested by function (Settings, a Host's Overview, Access, Setup)
│   ├── components/   # Shared pieces: the frame and navigation, controls, content
│   ├── i18n/         # The interface text and the language rules, for every page
│   ├── theme/        # The design's colors, type and spacing
│   ├── services/     # The runtime and its services, by function: hosts/ (add/, host/), preferences/
│   ├── protocol/     # The Host's management protocol, generated from its contract
│   └── platform/     # iOS, desktop and Web boundaries: transport, storage, crypto, network
├── modules/          # The native Host transport (Swift), shared with the macOS application
├── assets/           # Fonts and icons
└── tests/            # From unit tests to a real Host started from this repository
```

Pages use services only through `services/react` and never the platform; services, the platform and the protocol never use pages or the interface text.

## What it does

- **Saved Hosts.** Each Host is saved by its identity, reached by one or more routes that can change. The credential this device made when it paired stays in the platform's secret store: the Keychain on iOS and macOS, sealed in the browser's storage on the Web.
- **Every Host connected at once.** Each saved Host has its own connection: it checks the Host's version, proves the Host's identity over that connection, and only then sends the credential. One Host refused or unreachable leaves the others as they are, and a connection never starts or stops an Avatar.
- **Pairing.** A device pairs by an invitation the Host shows (`alphaavatar host pair`): a QR code, a link, a code scanned in the App on iPhone, or an address and code. The request is kept before it is sent, and leaving the page withdraws nothing; once the Host approves, the App confirms and saves the Host by itself.
- **Access.** A device allowed to may invite devices, decide their requests and revoke them. A remote Host's Access is in its Settings; this computer's Host has it in the desktop application's own window, where the system verifies whoever is at the Mac. A change whose answer was lost is asked about, never made again.
- **This computer's Host.** The macOS desktop application connects the Host on the same Mac by itself: no pairing, address or code.
- **Interface language.** System, English or 简体中文, saved on this device only; a change shows at once and keeps everything under way.

## Pages and navigation

The App has three sections: Interaction, Workbench and Settings.
Settings holds this App's pages (Overview, Preferences, Hosts) and the pages of the Host it manages: its Overview (with its Connection details beneath it), Access and Setup; adding a Host opened from Settings is a page of Settings too.
Back to app leaves Settings for the page it was opened from, each page's path goes up to the pages above it, and the layouts follow the design's Large, Laptop, Tablet and Mobile frames.
Leaving or closing a page never withdraws a pairing, revokes access or cancels what runs in the background.

## Development

Node.js 22.13 or later (22.x or 24.x) and pnpm 10, which `corepack enable` provides:

```bash
cd avatar-app
pnpm install --frozen-lockfile
pnpm web                 # The Web App in a development server
pnpm typecheck && pnpm lint && pnpm test
```

Integration tests, the protocol, iOS builds and CI are in [CONTRIBUTING](../CONTRIBUTING.md#app-development).

## App and Host

The Host, its configuration, lifecycle and management API belong to [Avatar Host](../avatar-host/README.md).
The App reaches a Host only through that API ([host](../docs/cli/host.md)) and never starts a second backend; a Host runs without an App.
The App's version is the repository's `VERSION`, written into `package.json` by `scripts/maintenance/version.py`.

## More information

[App architecture](../docs/app/architecture.md) · [Hosts in the App](../docs/app/hosts.md) ·
[App navigation](../docs/app/navigation.md) · [Development](../CONTRIBUTING.md#app-development)
