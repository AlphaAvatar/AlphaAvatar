# `alphaavatar upgrade`

Upgrade a Linux x86_64 installation to another build: its base package and, when
[`alphaavatar setup`](setup.md) made the environment `current` runs, the default bundle's
environment, both prepared and checked beside the current ones, then switched to at once. The
build `current` runs checks and unpacks the target; the target's own code carries out the rest
([handover](#the-handover)). Part of the Linux package; in a source checkout, `git pull` and
`uv sync --all-packages --locked` update it.

```bash
alphaavatar upgrade --check                 # the current build, the latest release's, and whether it upgrades
alphaavatar upgrade                         # to the latest release
alphaavatar upgrade --version 0.6.9         # to that release
alphaavatar upgrade --file ./alphaavatar-0.6.9-<commit>-linux-x86_64.tar.gz   # a CI build
```

| Option | Meaning |
| --- | --- |
| `--check` | Show the current build, the target's and whether it is an upgrade; nothing changes, and of a release only its manifest is downloaded |
| `--version X.Y.Z` | That release, instead of the latest |
| `--file PACKAGE` | A package already downloaded, such as a CI build of a commit; its SHA-256 from `--sha256` or `PACKAGE.sha256` beside it |
| `--sha256 HEX` | The package's SHA-256, instead of the `.sha256` file beside it |
| `--artifacts DIR\|URL` | Where the target build's own wheels are, a directory named from where `upgrade` runs or a URL; by default beside `--file` for a CI build, and a release's in that release |

Stop `alphaavatar start` before upgrading, and start it again afterwards.

## Builds

A build is told by its ID, `<version>-<commit>` (a build of a checkout with changes adds
`-dirty.<time>`), as its package's manifest records it. Two builds of one version, such as two
CI builds of 0.6.9, are two builds, and either upgrades to the other:

```text
AlphaAvatar / Upgrade

OK    Upgradable to AlphaAvatar 0.6.9-3ade593c77ca
      Current      0.6.9-0600b13e01d0
      Target       0.6.9-3ade593c77ca
      From         /srv/ci/alphaavatar-0.6.9-3ade593c77ca-linux-x86_64.tar.gz

Next
  alphaavatar upgrade --file /srv/ci/alphaavatar-0.6.9-3ade593c77ca-linux-x86_64.tar.gz
```

A target that is the build current runs is current already: `--check` says so, and `upgrade`
ends at once, changing nothing. A package file is told where it is, by its SHA-256 and the
manifest inside, so that takes no copy and no stage. An older version is not an upgrade:
`--check` says so and `upgrade` refuses it. Nor is a build whose manifest declares no
[handover](#the-handover) of the revision this build hands over by: `--check` says it is not
upgradable from this build, and `upgrade` refuses it before anything is unpacked. One that
declares another revision is installed with its own `install.sh`, which speaks it; one that
declares none carries out no upgrade, and nothing else is suggested.

A release publishes `alphaavatar-linux-x86_64.manifest.json` beside its package, so its build is
known before the package is downloaded: `--check` reads that file alone, and so does an upgrade
to the build already current. The release's package is
`alphaavatar-<version>-linux-x86_64.tar.gz` with its `.sha256`, as `install.sh --version` takes
it, and its own wheels are among its files.

To reproduce an upgrade between two CI builds, download each build's files (the
`alphaavatar-linux-x86_64-<commit>` artifact of the Linux package workflow) into a directory of
its own, install the first with `install.sh --file` and set it up, then upgrade with
`--file` to the second: its wheels are taken from beside it.

## What it does

```text
AlphaAvatar / Upgrade

01  Package        AlphaAvatar 0.6.9-3ade593c77ca · SHA-256 checked
02  Plan           Bundle my-avatar · 213 packages · 773 MB, then up to 49 MB for local inference
03  Install        219 packages · 815 MB
04  Validate       PASS · 8 runners

OK    Upgraded to AlphaAvatar 0.6.9-3ade593c77ca
      Previous     0.6.9-0600b13e01d0
      Current      ~/.local/lib/alphaavatar/envs/73bcf97c85db5e92
      Bundle       my-avatar
      The previous version and its environment stay until `alphaavatar cleanup` removes them.

Next
  alphaavatar doctor my-avatar
```

1. **Package**, by the build `current` runs: the package matches its SHA-256, as for
   `install.sh`: a file where it is, then this run's own copy, or the download, which is what
   unpacks. It is unpacked into `<prefix>/versions/<build>/` and checked as `install.sh` checks
   one: its command reports its version, its help runs and the native libraries of the base
   load. `current` is not touched. Then the upgrade is handed over, and the steps that follow
   are the target's.
2. **Plan**, by the target's executor: it plans the environment for the default bundle in the
   two stages its setup installs: its own `alphaavatar setup <bundle> --plan` gives the parts,
   so its configuration parser reads the bundle's settings and its catalog gives the packages,
   and the most the packages for local inference may add bounds the free space needed. The
   plan also keeps what the current environment holds, so bundles set up earlier keep
   working. When `current` runs a base that has no setup environment, the target's base is
   switched to alone.
3. **Install**: the parts first, in an environment of this run's own; there the target's own
   code reads the bundle's settings as they are now for the packages the runners of the
   capabilities on require, as its setup's 03 does: a capability switched on since setup, face
   recognition say, gets its packages here. Then each package of that whole plan, matching the
   size and SHA-256 the target's catalog records, into `<prefix>/envs/<plan>/` beside the
   current environment, by the target's own installer; the parts' environment is removed.
   Model weights are no package: the runners fetch theirs into the model cache when they start.
4. **Validate**: the new environment's command reports the target's version, its native
   libraries load, and its `config check` accepts the default bundle, with the credentials of
   the environment, `.env` and those stored, each the first that holds a value as `start`
   takes it: an empty or blank one in the environment gives way to the file's, then to the
   stored one.

Only then does `<prefix>/current` switch, once, and the command is run through it; if it does
not report the target, `current` goes back. Upgrading takes `<prefix>/.install.lock`, the lock
`install.sh`, `setup` and `cleanup` take, and holds it through the handover until the target's
executor ends: another installation into the prefix is refused while one runs. The default bundle, and the stored credentials the target's commands read, are read
once the lock is held, the plan and the check taking the same: a `setup` that finished just
before is planned and checked as it left them. Those commands run from `/`: they read `.env`
as `upgrade` read it when it started, never the file again, even under a relative `ENV_FILE`.

A failure or a signal before the switch leaves `current`, the command and the previous version
and environment as they were, and removes what this run made: each directory it makes is moved
into place and recorded as its own while signals wait, so none is left whenever one arrives.
A base or environment it removes goes whole into a marked stage first, and every stage, its
own or one a stopped run left, loses its mark last: stopped even then, a run leaves only marked
stages, which the next `install.sh`, `setup`, `upgrade` or `cleanup` removes. The reason goes to
stderr:

```text
FAIL  Upgrade failed; AlphaAvatar 0.6.9-0600b13e01d0 stays current
      The new environment fails check my-avatar:
        error: RuntimeError
          at alphaavatar.agents.runtime.plugin.resolution:189 in plan
        caused by: ValidationError
          fields: acceptance_marker
          at pydantic.main:705 in model_validate
      Fix what it names, then run the same install or upgrade command again
```

A bundle the target does not accept fails at its plan or at the check; fix the bundle (or the
credentials it reads), then upgrade again. The executor says a failure of its own on stderr,
once: `upgrade` adds nothing to it and ends with its exit status. A package that does not match its SHA-256, a wheel
that cannot be fetched or does not match, a machine without the glibc or CPU the target needs,
and too little free space fail the same way; the machine is checked against what installs,
the parts and then the packages of the capabilities on, so a capability off never refuses it.

Nothing in the application home is written: the default bundle and its profiles, the Avatar
ID, settings, stored credentials, workspaces and the model cache stay as they are. The
previous version and its environment stay in the prefix until
[`alphaavatar cleanup`](cleanup.md) removes them, with the Host stopped; there is no command
to go back to them.

## The handover

From step 2 on, the upgrade is the target build's: `upgrade` starts the target's own command,
`<prefix>/versions/<target>/bin/alphaavatar upgrade --continue FD`, from `/`. Its arguments are
an inherited descriptor and nothing else; the descriptor holds the handover document, JSON the
installer wrote to a pipe and closed:

| Field | What it holds |
| --- | --- |
| `revision` | The revision of this contract, the one the target's manifest declares as `handover` |
| `transaction` | This upgrade's ID |
| `prefix` | The installation |
| `lock` | The descriptor of `<prefix>/.install.lock`, held by the installer and inherited |
| `source`, `target` | The build `current` runs and the build whose executor this is |
| `unpacked` | Whether the installer unpacked the target's base for this upgrade |
| `home` | The application home whose settings and stored credentials the target reads |
| `current` | Where `current` pointed when the upgrade was handed over |
| `artifacts`, `release` | Where the target's own wheels are: a URL or a directory named from `/` (`--artifacts`, made absolute from where `upgrade` ran, or beside `--file`), or its release |
| `step` | The number the executor's first step is shown with |
| `result` | The file the executor writes what `current` runs to, once it has switched |

No credential is in it, nor anything of it in argv: the executor reads the environment it
inherits, with the `.env` values `upgrade` read given there in place of the file, and the
stored credentials itself. Before it acts, it checks the document against the installation:
the descriptor is the prefix's lock itself and held, the executor runs from the target's base,
`current` still points where it was handed over, and the home is the one named. A document
without a held lock of its own prefix is refused, so `--continue` is never a way past the lock;
so is one naming a relative directory for the wheels, which the executor, running from `/`,
would read elsewhere.

The executor records its transaction in `<prefix>/.upgrades/<transaction>.json` before it
changes anything: the source and target builds, where `current` pointed, and each directory it
makes, written before that directory appears. Once it has switched, or rolled back after a
failure or a stop, it removes the record, its last step; after a failure the base the upgrade
unpacked goes last, after the transaction's environment. A record left while nobody holds the
lock is a transaction whose executor is gone: the next `install.sh`, `setup`, `upgrade` or
`cleanup` has the target's own code recover it before anything else (`upgrade --recover FD`):
switched and running the target, it is done; otherwise `current` goes back to where it pointed,
and what the transaction made goes. A record whose target's base is gone left nothing to finish.

Every process the executor starts, such as the one creating the new environment, holds the
transaction's ID in its environment (`ALPHAAVATAR_UPGRADE_TRANSACTION`), and so does each it
starts. The executor ended by a signal, they may run on: before a recovery removes or switches
anything, it kills each still running, wherever it now belongs, and waits until none is left.
One that does not end stops the recovery, nothing removed and the record kept for the next.

Until the executor has recorded the transaction, the base the installer unpacked is the
installer's: if the handover document cannot be made, the executor does not start, or it ends
before its record exists, the installer removes that base once the executor has ended. Once
recorded, the record holds it: removed by the transaction's rollback or recovery, kept while a
recovery that failed leaves the record.

A Ctrl+C reaches both processes: the executor stops once, rolls back and says so, and
`upgrade` ends as it did. A signal sent to `upgrade` alone, it passes on to the executor, one
that comes as the executor is being started as soon as it runs. The
executor ended by a signal it cannot take, `upgrade` has its transaction recovered, then fails.
`upgrade` ended by one, the executor goes on alone, its lock its own, and finishes or rolls
back.

`install.sh` hands an upgrade over the same way when it installs a build over a setup
environment of another build: its executor plans, installs and checks the default bundle's
environment and switches `current` to it, with its steps numbered after `install.sh`'s two;
the environment is never left for the new base alone. A package that takes no handover of the
revision this `install.sh` hands over by is refused there, the installation left as it was.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Upgraded, the target current already, or `--check` printed |
| 1 | Nothing changed: a download, the SHA-256, the package, the plan, an install or the check failed; an older version, or a target that takes no handover of this build's revision; another installation running; not run from a Linux package |
| 2 | Nothing changed: another error |
| 130 | Interrupted with Ctrl+C; 143 for SIGTERM, 129 for SIGHUP |
