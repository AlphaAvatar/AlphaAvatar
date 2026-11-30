# AlphaAvatar App

The client that connects to and manages AlphaAvatar Hosts, for the Web and iOS from one
TypeScript + React Native (Expo) code base. It is under development: today it holds the
App's framework and its client for the Host management API. Its entry screen shows the App's
version only; connecting to a Host, pairing and status pages come next. No installable App is
released yet.

## 📦 Package structure

```text
avatar-app/
├── app.config.ts        # Expo configuration; its version is package.json's
├── package.json         # Dependencies and scripts; "version" is written from VERSION
├── pnpm-lock.yaml
├── src/
│   ├── app/             # Entry and routes (Expo Router)
│   ├── features/        # Screens and their view logic, no I/O
│   ├── protocol/        # Host management API v1: types, answer validation, errors
│   ├── clients/         # The management client, and the device token and key it keeps secret
│   └── platform/        # Platform boundaries: HTTP (fetch), the App's own information
└── tests/
    ├── unit/, ui/       # No network and no Host
    ├── http/            # Real HTTP on local servers: redirects, deadlines, cancellation
    ├── contract/        # Answers recorded from a real Host
    └── integration/     # Against a real Host started from this repository
```

## Development

Node.js 22.13 or later (22.x or 24.x) and pnpm 10, which `corepack enable` provides as
`package.json` names it.

```bash
cd avatar-app
pnpm install --frozen-lockfile
pnpm web                 # The Web version in a development server
pnpm typecheck && pnpm lint && pnpm test
pnpm build:web           # The Web version as static files in dist/
```

The App never follows a redirect from a Host's address, so nothing meant for that Host reaches
another one. React Native's own `fetch` follows redirects before the App can refuse them, so on
iOS Host calls wait for the App's native transport; `fetchTransport()` refuses to be made there.

`pnpm test:integration` runs the management client against a real Host: `alphaavatar host
start` in a temporary application home, using the repository's `.venv` (or `ALPHAAVATAR_BIN`).
It needs no Avatar configuration, model or paid service. With
`ALPHAAVATAR_RECORD_FIXTURES=1` it records the Host's answers again for the contract tests.

The iOS version builds on a Mac with Xcode: `pnpm ios` generates the native project from
`app.config.ts` and runs a development build. Simulator, device and distribution steps are
in [CONTRIBUTING](../CONTRIBUTING.md#app-development).

## Boundary

The Host, its configuration, lifecycle and management API belong to
[Avatar Host](../avatar-host/README.md); the App reaches a Host only through that API
([host](../docs/cli/host.md)) and never starts a second backend. A Host runs without an App.
The App's version is the repository's `VERSION`, written into `package.json` by
`scripts/maintenance/version.py`.
