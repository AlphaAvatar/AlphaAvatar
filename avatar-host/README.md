# AlphaAvatar Host

`alpha-avatar-host` starts AlphaAvatar, owns shared inference, and supervises Avatar
executions. Interaction connections belong to session backends; Agents, Core and RTC
do not depend on Host. The App is not required to run the service.

## 📦 Package structure

```text
alphaavatar/host/
├── main.py             # Public alphaavatar command.
├── version.py
├── cli/                # Commands (dev/start/stop, host, config, setup, upgrade, cleanup, doctor), arguments and rendering.
├── configs/            # Strict Host/Avatar configuration loading.
│   ├── files/          # Bundle and profile names, paths in the home, reading each file.
│   ├── loading/        # Selecting, composing, validating and restoring; where each setting is read.
│   ├── credentials/    # The credentials a configuration reads, and where their values come from.
│   ├── diagnosis/      # What a refused configuration says, and the packages it misses.
│   ├── schemas/        # Data types.
│   ├── host_config.py  # The bundle's host section, composed of its parts' configurations.
│   ├── application_config.py  # A configuration as loaded: Host, Avatar and their paths.
│   ├── settings.py     # The user's settings: the default bundle and stored credentials.
│   ├── template.py     # Bundles and profiles written from the schemas.
│   └── view.py         # Safe views and summaries.
├── workspace/          # The application home: its paths, how it is chosen, its directories; Workspace continuity.
├── log/                # Console, JSONL, previews and optional event diagnostics.
├── service/            # The running Host.
│   ├── management/     # The outermost layer: operations, the Avatar run, configuration and Setup, pairing, remote access, the management API.
│   ├── application/    # Bootstrap, shared services, health and signals.
│   ├── execution/      # Hosted execution ownership and end policies.
│   ├── processes/      # Execution subprocesses, IPC and bounded cleanup.
│   └── sessions/       # Attachments, modes and backend selection.
│       └── livekit/    # Native dispatch, connections and Character transport.
└── tools/              # Run on demand, beside the service.
    ├── doctor/         # Static and runtime diagnosis.
    ├── setup/          # Installation planning and environments.
    ├── upgrade/        # Switching an installation to another build once checked.
    └── cleanup/        # Removing the environments and builds current does not use.
```

[Startup overview](../.github/assets/avatar-host/start-up-flow.png) ·
[Package overview](../.github/assets/avatar-host/relationships.png)

The diagrams are conceptual. Host holds execution handles in the parent process;
Engine, Runtime and their session adapters are assembled inside execution children.

## Run

Use the repository's Python 3.13 environment and your configured provider credentials:

```bash
alphaavatar --help
alphaavatar --version
ENV_FILE=.env.dev alphaavatar dev examples/agent_configs/mm/pipeline_openai_tools.yaml
alphaavatar start examples/agent_configs/mm/pipeline_openai_tools.yaml
alphaavatar host start   # The management service alone, for an App to connect, configure and start
```

`dev` defaults to DEBUG and an available health port; it does not watch or reload code.
`start` defaults to INFO and port 8081, and reuses a Host `host start` runs for the same home
([host](../docs/cli/host.md)). Help/version do not start models or require RTC
credentials. Each command takes a bundle name, a YAML/JSON file, or nothing for the default
bundle; configuration overrides use `key=value` after it.

Create a bundle (with its profiles, kept per Avatar and by function under
`configs/profiles/my-avatar/`, see the [application home](../docs/layouts/application-home.md);
and as the default if none is set), and optionally check it without starting anything:

```bash
alphaavatar config init my-avatar --avatar-id my-avatar
alphaavatar config check my-avatar voice.tts.init_config.speed=1.2
alphaavatar doctor my-avatar          # installation, configuration, a diagnostic session
alphaavatar dev                       # the default bundle
```

`start` and `dev` run the same validation before starting. See [docs/cli](../docs/cli/) for
every command and the bundle layout. The Python entry points live in
`alphaavatar.host.configs` (`select_configuration`, `load_application`,
`check_application_paths`, `validate_plugin_settings`, `create_bundle`, `read_settings`,
`describe_summary`, `describe_application`, `describe_error`, `format_failure`,
`output_scrubber`); Doctor's report comes from `alphaavatar.host.tools.doctor.diagnose` (async),
or `prepare` and `Diagnosis.run` to run the static checks first.

## Configuration

Keep the existing Avatar settings at the top level and add Host settings beside them:

```yaml
host:
  rtc:
    backend: livekit
    init_config:
      connection_mode: dispatch
  log:
    events: false
    conversation:
      content: dev
      file_content: false
```

LiveKit requires `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. Model and
tool providers need their own credentials. Remote services require TLS.

| Connection mode | Behavior |
| --- | --- |
| `dispatch` | Registers using `avatar.name` and waits for matching explicit dispatches. The assignment supplies the room. Host remains available after a session ends. |
| `direct` | Requires `room_name`, optionally selects `device_id`, and exits after its single execution ends. It still requires LiveKit. |

The remote participant's `session_type` metadata selects `chat`, `agent`, `audio` or
`video`; the default is `video`. This is independent of connection mode and `dev/start`.

Logs show time, severity, source location, PID and content. `dev` previews committed user
input and recorded assistant text; `content: off` hides those previews and `content: all`
enables them in both commands. JSONL files are saved under the resolved Avatar workspace's
`.logs/host/`; conversation text is excluded unless `file_content: true`. Console capture
and provider traces have separate retention. Review all logs for personal data before sharing.

`host.log.events=true` with DEBUG enables sampled Core event metadata and gap diagnostics.
These logs preserve source stream identities and sequence numbers; they are not lossless
records or a globally ordered replay log. Do not log raw media or credentials.

## Start-up flow

The order from a prepared configuration to an Avatar in a session:

```mermaid
flowchart TD
    subgraph prepare["Prepare"]
        setup["alphaavatar setup<br/>Linux package: installs what the bundle needs, checks it, makes it the default"]
        init["alphaavatar config init<br/>Creates a bundle and its profiles, installs nothing"]
        check["alphaavatar config check or doctor<br/>Optional: the same validation, nothing started"]
    end

    prepare --> dev["alphaavatar dev"]
    prepare --> start["alphaavatar start"]
    prepare --> hoststart["alphaavatar host start<br/>The management service alone"]

    start -- A Host already runs --> socket["Asks it to start, over the local socket"]
    start -- No Host runs --> own["Runs a Host and its management service in this process"]
    hoststart --> app["A paired App asks to start, over the network"]
    socket --> avatar["The management service's Avatar component<br/>One run at a time"]
    own --> avatar
    app --> avatar

    avatar --> load
    dev -- Without the management service --> load

    subgraph load["Load the configuration"]
        env["Environment, .env, credentials setup stored"] --> select["Choose the configuration: a file, a bundle or the default bundle"]
        select --> parse["Read the host section and the Avatar configuration<br/>Validate host.rtc"]
        parse --> plugins["Validate plugin settings"] --> caps["Check the installed capabilities"]
        caps --> paths["Prepare the application home and the Avatar workspace"]
    end

    load --> host["Construct AvatarHost<br/>Its session backend from host.rtc"]
    host --> serve["Health → shared inference → the session backend serves"]
```

- Starts from `start` and from the App both run through the management service's Avatar component; its progress is `loading`, `starting`, `starting inference`, `starting session`, `running`. `dev` does not use the management service.
- A failed start names the stage that failed; the steps above, in order, are `load environment`, `select application configuration`, `load application configuration`, `validate plugin settings`, `check the installed capabilities`, `prepare application paths`, `construct Host`, `run Host`.

### Choosing the RTC backend and joining a session

```mermaid
flowchart TD
    rtc["host.rtc.backend<br/>livekit is the only one so far"] --> creds["Read LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET"]
    creds --> mode{"host.rtc.init_config.connection_mode"}
    mode -- "dispatch (default)" --> register["Register as avatar.name<br/>Keep accepting matching explicit dispatches"]
    register --> job["Each assignment reserves an execution<br/>The assignment supplies the room"]
    mode -- direct --> room["Join the room room_name names<br/>Run that one execution"]
    job --> child
    room --> child

    subgraph child["Execution child process: one per session"]
        connect["Connect and join the room"] --> type["Read session_type from the participant's metadata"]
        type --> assemble["Assemble SessionRuntime, AvatarRuntime and AvatarEngine<br/>Use the shared inference over its socket"]
        assemble --> attach["Create the input and output adapters for the session type"]
        attach --> order["Start in order: output → Engine → input"]
    end

    child -- "direct: after the execution" --> ended["This Avatar run ends"]
```

- In dispatch mode the Host stays registered and runs up to `host.processes.capacity` executions at once (5 by default); it stays available after a session ends.
- `host.rtc` is validated when the configuration loads; LiveKit's credentials are read as AvatarHost is constructed, and a missing one fails at `construct Host`.
- `session_type` chooses input and output: `chat` and `agent` send and receive no audio, `audio` both, `video` (the default) adds video input.
- Each session is assembled in its own execution child; the Host owns the shared inference, and the child only connects to it.

## Host and RTC connections

Dispatch mode, as a sketch. Each arrow points away from the side that opens the connection:

```mermaid
flowchart TD
    subgraph device["The user's devices"]
        manager["App or CLI"]
        client["Interaction client<br/>such as a browser frontend"]
    end

    subgraph hostproc["Host process"]
        mgmt["Management service"]
        subgraph run["Avatar run"]
            backend["Session backend"]
            inference["Shared inference"]
        end
    end

    child["Execution child process, one per session<br/>Room connection and input/output adapters"]
    trusted["Trusted backend<br/>Issues room tokens, sends the dispatch"]
    livekit["LiveKit server"]

    manager -- "Host connection: local socket, or network with a paired device's credential" --> mgmt
    mgmt -- "Start, stop" --> run
    backend -- "Control connection: WebSocket /agent, registers avatar.name" --> livekit
    backend -- "One per assignment" --> child
    child -- "socket" --> inference
    child -- "RTC connection: joins the room as an agent" --> livekit
    client -- "Asks for a room token" --> trusted
    trusted -- "Dispatches avatar.name to the room" --> livekit
    client -- "RTC connection: joins the same room with its token" --> livekit
```

- **Direction:** a Host connection goes from a device to the management service: the local socket; the local entry (`http://127.0.0.1:8091` by default), this computer's browser; or the network entry, when set (TLS beyond loopback). On the RTC side, the Host opens both its control connection and its room connections to LiveKit, as the client does; the Host listens on no port for RTC.
- **Independent:** a Host connection carries no media, and an RTC connection does not pass through the management service. A paired device's credential serves the management API alone; an RTC participant's identity comes from its room token, and the two are not linked so far. The management API issues no room tokens and has no way to join a session. `dev` has no management service, only the RTC side.
- **Lifecycle:** dropping a Host connection leaves the Avatar and its sessions running (an App disconnecting or forgetting a Host does the same; revoking a device is the Host's); stopping the Avatar over a Host connection ends its executions and sessions, and the Host keeps running. A client dropping its RTC connection releases that session's adapters; Host policy decides when its execution ends, and the room is not deleted. When the control connection is lost, the affected jobs end first, then the Host registers again, without replaying model or tool work.

The device's side of a Host connection (the Hosts an App saves, checking a Host's identity before its credential goes, pairing, Access, Disconnect, Forget and Revoke, and results not known) is described in [Hosts in the App](../docs/app/hosts.md); the Host's commands, identity and management API, in [host](../docs/cli/host.md).

## Runtime boundaries

Host starts outputs before Engine and inputs. Detaching a session releases its adapters;
Host policy decides when its execution ends. Shared inference closes only after execution
children settle, and InferenceRuntime remains the sole owner of its runner processes.
Ctrl+C/SIGTERM request orderly shutdown; repeated Ctrl+C does not abandon cleanup.

Audio sessions use playback-driven captions through `TranscriptSynchronizationProcessor`.
PCM streams at the provider's native pace; caption publication and network sending do not
pace audio capture. PCM-only providers use estimated word timing, corrected by measured
audio duration. LiveKit playback feedback measures the local audio queue, not remote speakers.

The health check paths are `/live`, `/ready` and `/status`. They are unauthenticated and bind
to `127.0.0.1` by default; set `host.health.bind` explicitly only behind network controls.
`/status` reports readiness, runner startup states and recent execution ids and codes; it
returns no configuration or credentials.
Execution supervision requires POSIX. Process groups are not complete descendant sandboxes;
deployments that need containment of detached browsers require an external cgroup/container.
One attachment per execution is supported. Reattachment, persistent execution recovery and
sleep/wake are not implemented. Control loss finishes affected jobs before re-registration;
it does not replay model or tool work. Disconnecting does not delete the room.

## More information

[Deployment](../docs/DEPLOY.md) · [Development](../CONTRIBUTING.md) ·
[The Host management service](../docs/cli/host.md) · [Hosts in the App](../docs/app/hosts.md) ·
[Avatar workspace](../docs/layouts/avatar-workspace.md) ·
[Model cache](../docs/layouts/models-cache.md) ·
[Character setup](../avatar-plugins/perception/avatar-plugins-character/README.md)
