# Application data layout

What AlphaAvatar keeps on a machine sits under three roots: the **application home**, the
**application cache** and one **Avatar workspace** per Avatar. Unless configured otherwise, the
cache and the workspaces are inside the application home. This page says how each root is chosen,
what the application home holds, and which directories are created on demand or reserved; the
[Avatar workspace](avatar-workspace.md) and [models and cache](models-cache.md) pages describe the
other two roots.

The Linux package's program files are not under any of them: the installer puts them in
`~/.local/lib/alphaavatar` and the `alphaavatar` command in `~/.local/bin`. Upgrading writes
nothing in the application home, and cleanup never removes the home or its cache
([setup](../cli/setup.md), [upgrade](../cli/upgrade.md), [cleanup](../cli/cleanup.md)).

## Three roots

| Root | Holds | Set with | Default |
| --- | --- | --- | --- |
| Application home | Bundles, profiles, settings and stored credentials; by default the cache and the Avatar workspaces | `application.home`, or `ALPHAAVATAR_HOME` | Per platform, below |
| Application cache | Downloaded model files | `application.cache_root` in YAML | `<application-home>/cache/` |
| Avatar workspace | One Avatar's users, memories, sessions, logs and temporary files | `avatar.workspace_root` in YAML | `<application-home>/avatars/<avatar_key>/` |

Every path must be absolute, without `..`; a relative path or a literal `~` in YAML is rejected.
`application` takes only `home` and `cache_root`. Changing a root moves nothing: point it at the
existing directory, or copy the data there first. Host rejects the former settings
`avatar.work_dir`, `AVATAR_WORK_DIR` and `ALPHAAVATAR_MODEL_CACHE`.

## Choose the application home

The home is, in this order:

1. `application.home` given as a configuration override on the command line, or set in a
   configuration file that a command loads;
2. `ALPHAAVATAR_HOME` from the environment, or from the `.env` file that `ENV_FILE` names when the
   environment's is unset or empty;
3. the service account's platform data directory:

| Platform | Default application home |
| --- | --- |
| Linux | `$XDG_DATA_HOME/alphaavatar/`, or `~/.local/share/alphaavatar/` |
| macOS | `~/Library/Application Support/AlphaAvatar/` |
| Windows | `%LOCALAPPDATA%/AlphaAvatar/`, or `~/AppData/Local/AlphaAvatar/` |

Settings never choose the home. A named bundle belongs to the home that stores it: if the bundle
sets `application.home`, it must name that same home. See
[choosing a configuration](../cli/config.md#choosing-a-configuration).

## What the application home holds

```text
<application-home>/
├── configs/
│   ├── bundles/<name>.yaml        # Startable configurations.
│   └── profiles/
│       └── <avatar_name>/         # One Avatar's profiles, by function, a directory per section:
│           ├── agent/             #   its Agent (runtime/main.yaml)
│           ├── host/              #   its Host (host/main.yaml)
│           └── plugins/           #   its plugins: foundation/, perception/, tools/, then sections
├── settings/
│   ├── settings.yaml              # default_bundle, the stored credentials' name, preferences.
│   ├── credentials-<id>.env       # Credentials for models and other services, readable only by you.
│   └── host/                      # The Host's own; readable only by you.
│       ├── settings.yaml          # Its management settings (management:).
│       ├── identity.key           # Its identity key: the Host itself.
│       ├── identity.json          # Its signed document's sequence.
│       ├── management.json        # The paired devices, and whether a first device may ask.
│       ├── management.key, .crt   # Off loopback without tls: its own TLS key and certificate.
│       ├── operations/            # Its long operations, kept across its restarts.
│       └── sign-in/               # Sign-ins to a service under way or not yet cleaned up.
├── run/
│   └── host/                      # The running Host's lock and run file; readable only by you.
│       ├── host.lock
│       └── host.json
├── cache/                         # The application cache, unless application.cache_root moves it.
│   ├── models/                    # Downloaded model files.
│   ├── downloads/                 # Programs the Host runs, downloaded at a pinned version.
│   ├── providers/                 # Reserved.
│   ├── diagnostics/               # Reserved.
│   └── avatars/                   # Reserved.
└── avatars/
    └── <avatar_key>/              # An Avatar workspace, unless avatar.workspace_root moves it.
```

`<name>`, `<avatar_name>`, `<id>` and `<avatar_key>` stand for real names: a bundle's name, the
directory one Avatar's profiles are kept in, a random identifier, and the filesystem-safe form of
the Avatar ID.

- **Bundles and profiles** are written by `alphaavatar config init` and `alphaavatar setup`, and
  can be edited by hand; [config](../cli/config.md#bundles-and-profiles) describes them.
  Profiles are kept per Avatar, then by function. `<avatar_name>` is the name the Avatar's
  configuration was created under, its bundle's too (setup asks for it, `avatar` unless you type
  another; `config init <name>` takes it): each Avatar has a directory of its own, never one
  shared by all. In it, each section has a directory of its own, holding its profiles:
  `agent/runtime/`, `host/host/`, and one per plugin section in `plugins/foundation/`,
  `plugins/perception/` or `plugins/tools/` (`plugins/foundation/voice/`); `config init` names
  each section's profile `main` (`plugins/foundation/voice/main.yaml`), and Setup offers a
  profile only for the section whose directory holds it. A bundle names a profile by its whole
  path below `profiles/`, without `.yaml` (`alice/plugins/foundation/voice/main`), and so do the
  configuration list and the management API: two Avatars' voice profiles never mix, and a
  bundle may name another Avatar's profile to share it.
- **Settings**: `settings.yaml` names the default bundle and the stored credentials file, and holds
  your preferences; `config init` and setup write it. A credentials file exists only once you agreed in setup to
  store what you typed; [credentials](../cli/config.md#credentials) says where else a command
  finds them.
- **The Host** ([host](../cli/host.md)) keeps its own files apart from your settings, in
  `settings/host/`: `settings.yaml` holds its `management` settings; `identity.key` is its
  identity: lose or replace it and it is another Host, which every device pairs with again, so
  back it up with the rest; `identity.json` keeps its signed document's sequence;
  `management.json` holds the devices paired with it, each with its credential's hash, and whether a first device may still ask on this computer without a code;
  `management.key` and `management.crt`, the TLS key and certificate it serves when it listens
  beyond loopback without `management.tls` (a new key is followed by paired devices once the
  identity signs it); `operations/` keeps its long operations (one file each, results included,
  the last 64 ended; then how up to 1,024 more ended; where the record stands), so that a request
  whose answer was lost is read back after a restart ([host](../cli/host.md#the-management-api)): an
  unreadable file is set aside as `<name>.unreadable`. `sign-in/` keeps, for each sign-in to a
  service that fills credentials ([host](../cli/host.md#credentials-by-signing-in)), a record
  with no secret in it (the project chosen, the key it made, whether that key was saved, its
  temporary session) and, while it lasts, the directory its sign-in runs in: both are removed
  once nothing is left to clean up; what an ended sign-in could not clean up stays listed until
  it is cleaned up or you let it go. `run/host/` holds the lock one running Host takes and `host.json`, naming its
  local socket (a short private path elsewhere), removed when it stops. The lock file stays.
- **An earlier layout** kept the Host's files directly in `settings/` (its `management` settings in
  `settings/settings.yaml`) and `run/`. The Host moves them once as it starts, keeping them as
  they were: the same Host, its devices still paired. A symbolic link moves as a link pointing
  where it did (a relative one is rewritten for its new directory), or, when it points at another
  of these files, at that file's new place. It never overwrites: a file in
  both places with other contents, or `management` settings in both with other values, stops it
  with an error naming both, for you to keep one. A Host of that layout still running (from before an upgrade)
  holds `run/host.lock`: the new one does not start beside it, and `alphaavatar host stop` stops
  it. That lock file stays, held by the running Host.
- **The cache** keeps model files under `models/`, and under `downloads/` the programs the Host
  runs at a pinned version, each checked against its published hash as it is downloaded (the
  LiveKit CLI a sign-in to LiveKit Cloud runs, in `downloads/livekit-cli/<version>/`); it can be
  cleared and downloaded again, unlike the rest of the home. [Models and cache](models-cache.md) covers moving, reusing and clearing
  it.
- **Avatar workspaces** hold private data that cannot be downloaded again; see
  [Avatar workspace](avatar-workspace.md).

## Created on demand, and reserved

`start` and `dev` create every directory in the tree above but the Host's own, and the Avatar
workspace's own directories, before Host starts; the Host makes `settings/host/` and `run/host/`
when it first starts; `config init` and `setup` create what they write. Files appear
only when something writes them: an empty `models/` means no model has been downloaded yet, and an
existing directory is no evidence that a feature has run.

**Reserved** directories are created but not used by this version: `providers/`,
`diagnostics/` and `avatars/` in the cache. The workspace has its own reserved directories, listed
in its [layout](avatar-workspace.md#what-the-folders-contain). Do not put other files in them.

## Back up

Stop Host first. Keep the home's `configs/` and `settings/` together with the workspaces you
need, and protect the credentials file like any other secret. The cache needs no backup: what it
holds can be downloaded again.
