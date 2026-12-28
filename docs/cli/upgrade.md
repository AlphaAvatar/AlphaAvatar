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
   working. A setting the target does not have decides nothing it installs, so the plan leaves
   it out; a configuration from which the target cannot tell what to install ends the upgrade
   here, pending ([below](#a-configuration-the-target-refuses)). When `current` runs a base
   that has no setup environment, the target's base is switched to alone.
3. **Install**: the parts first, in an environment of this run's own; there the target's own
   code reads the bundle's settings as they are now for the packages the runners of the
   capabilities on require, as its setup's 03 does: a capability switched on since setup, face
   recognition say, gets its packages here; a part's own setting the target does not have is
   left out the same way, and one from which it cannot tell what to install ends the upgrade
   there, pending. Then each package of that whole plan, matching the
   size and SHA-256 the target's catalog records, into `<prefix>/envs/<plan>/` beside the
   current environment, by the target's own installer; the parts' environment is removed.
   Model weights are no package: the runners fetch theirs into the model cache when they start.
4. **Validate**: the new environment's command reports the target's version, its native
   libraries load, and everything the default bundle's settings select is installed, the
   settings read as the plan read them, with the credentials of the environment, `.env` and
   those stored, each the first that holds a value as `start` takes it: an empty or blank one
   in the environment gives way to the file's, then to the stored one. Then every bundle of the
   home, the default one first, is checked there as `start` reads it (`config check`): one
   refused stops nothing, and the upgrade ends with its configuration to repair; one whose
   check does not tell whether it passes is named not checked, never passed.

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
      Cannot get insightface-1.0.1-py3-none-any.whl:
        https://files.pythonhosted.org/packages/…/insightface-1.0.1-py3-none-any.whl: URLError
```

A configuration the target refuses is no failure: the upgrade ends with it to repair, or pending
([below](#a-configuration-the-target-refuses)). The executor says a failure of its own on stderr,
once: `upgrade` adds nothing to it and ends with its exit status. A package that does not match its SHA-256, a wheel
that cannot be fetched or does not match, a machine without the glibc or CPU the target needs,
and too little free space fail the same way; the machine is checked against what installs,
the parts and then the packages of the capabilities on, so a capability off never refuses it.

Nothing in the application home is written: the default bundle and its profiles, the Avatar
ID, settings, stored credentials, workspaces and the model cache stay as they are. The
previous version and its environment stay in the prefix until
[`alphaavatar cleanup`](cleanup.md) removes them, with the Host stopped; there is no command
to go back to them.

How each upgrade ended is kept in the prefix, `<prefix>/.upgrade.json`, in place of the last, for
the Host to tell an App (Setup's repair after an upgrade, [`GET /api/setup/upgrade`](host.md#the-management-api)):
upgraded (with the bundles to repair, each setting at fault by its part, file and line, and those
not checked), pending (the bundle to repair), failed or stopped, and the builds before, after and
targeted; never a value. The target's executor keeps it, or, for what fails before the handover,
this command; a recovery keeps it for an executor that ended before it could, its bundles then not
checked. A failure of install.sh's own before it hands over is not kept.

## A configuration the target refuses

The target reads the configuration only as its own code does: strictly, by its current
schemas, with no alias for an earlier spelling, and it rewrites nothing. The program is updated
first: a setting the target does not have decides nothing it installs, so its plan and the
check of what it installs leave such a setting out; once installed and checked, every bundle is
checked as `start` reads it, and each setting refused is named, for a person or an agent to
repair. Only a configuration from which the target cannot tell what to install keeps the
upgrade waiting. Whether one build upgrades from another is the target's to say: it names what
it refuses, never more.

| The upgrade ends | When | What is left |
| --- | --- | --- |
| `OK  Upgraded to …`, exit 0 | Every bundle of the home checks | `current` the target |
| `WARN  Updated to …; configuration to repair`, exit 0 | Installed and checked, the target refuses a bundle's configuration, the default one's or another's | `current` the target; each bundle named is listed with what to repair, and does not start until it checks |
| `WARN  Updated to …; bundles not checked`, exit 0 | Installed and checked, a bundle's check ends without telling: an error not the configuration's (packages it selects not installed, say), a non-zero exit or one without its answer, or the check not run | `current` the target; each bundle named with what ended its check, not known to start until it checks |
| `WARN  Upgrade pending; … stays current`, exit 3 | The target cannot tell what to install from the default bundle's configuration: a value it refuses of a setting it has (the sections at the plan, a part's own settings once the parts are installed), a part it does not provide, or a file it cannot read as configuration (unreadable, not UTF-8 text, not YAML, holding a value its YAML type cannot hold, nested too deeply to read, not a mapping) | Everything as it was, the application home to the byte; the target's base kept in `<prefix>/versions/<target>/`, ready |
| `FAIL  Upgrade failed; … stays current`, exit 1 or 2 | A download, the SHA-256, the package, the machine, an install, or a check of what is installed | Everything as it was; what the run made removed |

`install.sh` over a v0.6.9 installation whose configuration is unmodified, the files kept as
they were:

```text
05  Validate       PASS · 8 runners

Configuration to repair

  Bundle reference
    Voice configuration is not compatible with AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227;
    repair it:
      configs/profiles/reference/plugins/foundation/voice/main.yaml
        profiles.voice of bundle reference
        line 7  vad.min_speech_duration is not a setting of this version
        …
        line 18  stt.model is not a setting of this version
        …

    Memory configuration is not compatible with AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227;
    repair it:
      configs/profiles/reference/plugins/perception/memory/main.yaml
        profiles.memory of bundles reference, second
        line 17  init_config.retrieval.enabled is not a setting of this version

  Bundle second
    …

  How AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227 writes each section, by its own command
  into an empty application home, this one left as it is; a part whose packages are not installed
  has its own settings (init_config) left empty there:
  ALPHAAVATAR_HOME="$(mktemp -d)" alphaavatar config init reference --avatar-id reference

06  PATH           ~/.local/bin is on PATH already

WARN  AlphaAvatar 0.6.9 installed; configuration to repair
      Build        0.6.9-94fad4f7c031-dirty.20261224153227
      Command      ~/.local/bin/alphaavatar
      Current      ~/.local/lib/alphaavatar/current -> envs/cfbaee0ea3bd3e9b
      Bundle       reference
      Repair       reference, second
```

Each setting refused is named in the file loading read it from, as
[`config check`](config.md#config-check) names it: under the part it configures, the
bundle's own file or the profile its `profiles` places under the section, with every bundle
naming that profile, and the line of its key. `is not a setting of this version` is what the
target's schema says of a key it does not have, and no more: it never says where else the
setting belongs.

To repair, edit what is named and check the bundle again with `alphaavatar config check
<bundle>`: it names every setting this version does not have at once, a part's own settings
too, so one round of repair takes them; a value it refuses stops the reading of that part, and
a check after its repair may name more. `start`, `dev` and the App's start refuse the bundle
until it checks, as they refuse any configuration that does not load. The target's own `config
init`, run into an empty application home as the report shows it, writes each section as the
target takes it; a part whose packages are not installed has its own settings empty there, and
its README lists them. A setting left out of the plan does not install what it switches on: once
the configuration checks, `alphaavatar setup <bundle>` installs what its settings now need, and
reuses the rest.

### Pending

```text
WARN  Upgrade pending; AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224152522 stays current
      AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227 is ready, in
      ~/.local/lib/alphaavatar/versions/0.6.9-94fad4f7c031-dirty.20261224153227, but cannot tell
      what to install from bundle reference's configuration, its files in
      ~/.local/share/alphaavatar:

      Vision configuration is not compatible with AlphaAvatar
      0.6.9-94fad4f7c031-dirty.20261224153227; repair it:
        configs/profiles/reference/plugins/foundation/vision/main.yaml
          profiles.vision of bundle reference
          line 13  frame_budget is not a setting of this version

      Memory configuration is not compatible with AlphaAvatar
      0.6.9-94fad4f7c031-dirty.20261224153227; repair it:
        configs/profiles/reference/plugins/perception/memory/main.yaml
          profiles.memory of bundles reference, second
          line 9  maximum_memory_num is not of the type it takes

      Repair it, then run the same install or upgrade command again: it plans from the configuration
      again before anything changes, and each part's own settings, read once its packages are
      installed, may then name more.
      How AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227 writes each section, by its own
      command into an empty application home, this one left as it is; a part whose packages are not
      installed has its own settings (init_config) left empty there:
  ALPHAAVATAR_HOME="$(mktemp -d)" /home/me/.local/lib/alphaavatar/versions/0.6.9-94fad4f7c031-dirty.20261224153227/bin/alphaavatar config init reference --avatar-id reference
```

The plan stops at the first configuration it cannot install from; the report names what the
target refuses there, the settings it does not have with it. A part's own settings are read by
its package, so the target reads them once the parts are installed: a run after a repair may
name more. To continue, repair what is named and run the same `alphaavatar upgrade` or
`install.sh` again: the target kept ready is taken up as it is, and everything is planned and
checked again before anything changes. A file repaired for the target may be refused by the
build `current` runs: keep the Host stopped from the repair until the upgrade has finished.
`alphaavatar cleanup` removes a target kept ready like any base `current` does not use; the next
upgrade unpacks it again.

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
| `result` | The file the executor writes what `current` runs to, once it has switched, with the bundles whose configuration is to repair (`repair`), the default one among them when it is, and those whose check did not tell (`unchecked`) |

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
recovery that failed leaves the record. An executor that ends with status 3, unable to tell
what to install from the default bundle's configuration, has rolled back all but that base: the installer
keeps it, ready for the next run. This is revision 3 of the contract: revision 2 had no
`unchecked`, and revision 1 knew neither that status nor `repair`.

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
| 0 | Upgraded, the target current already, or `--check` printed; `WARN  Updated to …; configuration to repair` when a bundle's configuration is refused once the target is installed, `…; bundles not checked` when a bundle's check did not tell |
| 1 | Nothing changed: a download, the SHA-256, the package, an install or a check of what is installed failed; an older version, or a target that takes no handover of this build's revision; another installation running; not run from a Linux package |
| 2 | Nothing changed: another error |
| 3 | Pending: nothing changed but the target's base, ready; the target cannot tell what to install until the default bundle's configuration is repaired |
| 130 | Interrupted with Ctrl+C; 143 for SIGTERM, 129 for SIGHUP |
