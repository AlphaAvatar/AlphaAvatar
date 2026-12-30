# `alphaavatar setup`

Install what a bundle needs, check it, then make it the default bundle. Part of the Linux
x86_64 package: [install it](../DEPLOY.md#or-install-the-linux-package-then-choose-capabilities)
with `install.sh` first.

```bash
alphaavatar setup                    # a new bundle, asked part by part
alphaavatar setup my-avatar          # an existing bundle, as config init made it or as edited
alphaavatar setup my-avatar --plan   # print the install plan, change nothing
```

| Option | Meaning |
| --- | --- |
| `BUNDLE` | An existing bundle: no questions about capabilities, models or credentials, which come from the environment, `.env` or those stored; in a terminal, its summary and `Install and enable?`. Omitted, setup asks in a terminal |
| `--name`, `--avatar-id` | The new bundle's name (default `avatar`) and Avatar ID (default: the name); not with `BUNDLE` |
| `--artifacts DIR\|URL` | Where this build's own wheels are when it is not a release: a CI or local build's directory. Without it, such a build is refused before the first question |
| `--plan` | Print the first stage's plan as JSON, the parts: packages, sizes, SHA-256s, and `local_inference_up_to_bytes`, the most the second stage's packages for local inference may add to the download (model weights are in neither: their runners fetch them); nothing is installed or written. A setting this version does not have decides nothing it installs: the plan is made without it and names it, by location, in `left_out`, as an upgrade's target plans; `setup` itself refuses it. A refusal prints `{"error": …}` there too: its `diagnostic`, the reason as the report gives it, and `configuration` and `origins` as [`config check --json`](config.md) describes them; a part this release's setup installs nothing for is the configuration's, at the setting that chooses it |

## Asked: a new bundle

`alphaavatar setup` makes a new bundle as `config init` makes one, asking what a person
chooses; Enter keeps each default. Every default is the schema's own, the values the demo
configuration runs with. In a terminal, it asks step by step:

1. **Parts**: the bundle name, asked again if a bundle has it, and the Avatar ID; then each
   part its schema marks as selecting an implementation, in the schema's order, asked by the
   part's name it gives (`Speech recognition` for `voice.stt.plugin`, `RAG` for
   `tools.rag.plugin`, …): one of the implementations of its capability type this release's
   catalog installs, or `Off` where the setting can be off (speech, the virtual character and
   the tools; Status events, like the conversation, memory and persona, are always there).
   One the catalog does not offer, such as Character in this release, is off. MCP is on with no
   server: installed as any part selected, it connects to nothing until a server is added to its
   settings, and start creates it from then on.
2. **Install**, the first stage: the bundle, each part's implementation and the installation,
   the parts' packages now and at most the packages for the local inference of the
   capabilities you keep later, then whether to install: the one question before anything
   downloads. It installs each part's implementation, the provider backends, the vector stores
   and the session transport, none of the packages a capability's local inference needs.
   Model weights are no package of either stage: `Model weights` says each runner fetches its
   own into the [model cache](../layouts/models-cache.md) as it first starts.
3. **Capabilities**, listed as the installed packages' schemas have them: each capability a
   part's schema marks as one a person switches (vision; memory drawn from the conversation,
   from tool use and from the session's audio and video; persona's profiles, speaker and face
   recognition), on or off, with what its schema says of it, its setting, and what it uses while
   on: its models and their providers, the keys they read (`if set` where it works without), the
   models it runs on this machine. Enter takes them as listed; a number or a name, such as
   `4` or `environment`, switches it and lists it again, until Enter. One off asks no model or
   credential of its own. Then, on this step's line, the second stage, `local inference`: the
   packages the runners of the capabilities kept require, as the installed parts say, the
   libraries the turn-taking, addressing, face and speaker models run with, not their weights;
   one switched off downloads nothing of its own. A capability kept whose packages this machine
   cannot run (semantic addressing's needs an x86-64-v3 CPU) is refused here, named, and
   nothing is enabled.
4. **Models**, asked of the installed packages: each model the bundle's settings choose
   for the capabilities on (the conversation model, each memory and persona task, each store's
   embeddings, speech's model and voice). A task's provider is chosen from those its backend
   serves, its current one marked: ENV memory, which reads audio and video, takes Google alone. A
   model already chosen for a task of the same kind is offered first
   (`As for memory.conversation_delta: …`), and a server of your own where a provider's API can
   stand in for it, asked for its URL. Then its model, from those the backend lists for that
   provider and kind of task, the current one first where the provider is the same, with
   `Another: type it` last; a provider listing none (OpenRouter) and a server of your own have
   it typed. Speech's model and voice are chosen from those the selected implementation lists,
   the default marked where it is one of them, another typed; a voice the implementation lists
   none of (Voice.ai's, a voice ID of your own) is typed, or left unset with Enter. Speech in and
   out each asks whether a server of your own serves its implementation's API, `https://`
   unless the server is on this machine; a URL the backends would refuse is asked again. A
   server reads its own key variable (see [Credentials](#credentials)).
5. **Credentials**: what the parts read, as their installed packages say (see
   [Credentials](#credentials)); then whether to store them.
6. **Validate**: `config check` of the bundle in the new environment, then the bundle is
   written as those packages describe it and made the default.

Speech's settings are its implementation's own (`voice.tts.init_config`): Voice.ai's take no
speed or instructions, and with OpenAI's `tts-1` or `tts-1-hd`, which read no instructions,
they are written `instructions: null`, as a configuration that leaves them out takes them.

On a terminal, a provider or model is chosen from a list: the arrow keys move, typing narrows it to the
options holding what is typed, Escape clears that, Enter takes the marked one. With `TERM=dumb`
or `NO_COLOR`, the options are numbered: a number, or text only one option holds; Enter takes
the default. Ctrl+C or the input's end (Ctrl+D) leaves the terminal as it was and writes
nothing.

Without a terminal, setup refuses with exit code 1 and names `alphaavatar setup <bundle>`.

## Given: an existing bundle

`alphaavatar setup <bundle>` installs what the bundle's settings select, overrides and edits
included, as `start` would resolve them: the plugins of each part, the providers' backends,
the vector stores, and the packages for the local inference the switches leave on, in the
same two stages: the parts, then, as the parts installed say of its settings, its
capabilities' packages for local inference. A
model task that names its model alone takes its kind and backend from the provider schema's
defaults, as `start` does. It imports no plugin to plan the parts; set up again with the parts
the current environment holds, that environment says what follows, and nothing is installed
first.
A LanceDB index the bundle's plugins open, made with another embedding model than the bundle
names for it, fails the same way, before anything is installed: give the store another name, or
configure the model it was made with. The index is looked for where `start` opens it, in the
directory its `client_path` names or else the Avatar's own for that plugin; a Qdrant index is
checked as `start` opens it. A selection this release's setup installs nothing for, such
as a plugin that is not in the catalog, fails before anything is installed and is named by its
setting:

```text
FAIL  Setup failed; nothing was enabled
      This release's setup installs nothing for: character.plugin: character 'airi'
```

This is the way for CI and unattended installs, after [`config init`](config.md#config-init)
or a bundle of your own:

```bash
alphaavatar config init my-avatar --avatar-id my-avatar
alphaavatar setup my-avatar           # credentials from the environment
alphaavatar config check my-avatar
```

The credentials come from the environment, `.env` or those stored, and none is stored. Before
anything is installed, the selected session transport's are checked offline, as `start` reads
them, nothing contacted: LiveKit's three variables present, and its URL `wss://` unless the
server is on this machine. One missing or malformed fails at once, named, never shown:

```text
FAIL  Setup failed; nothing was enabled
      The session transport (livekit) cannot start: LIVEKIT_API_KEY and LIVEKIT_API_SECRET are
      required, in the environment, .env or the stored credentials
```

Without a terminal, the plan's confirmation is not asked. Once installed, the capabilities and
models its settings choose are shown as its installed packages read them, nothing asked; then the
credentials its parts read are checked as `start` checks them: one missing fails, named, and
nothing is enabled. Then `config check` of the bundle runs in the new environment.

## Credentials

Setup asks for what the bundle reads, as start reads and checks it: each part's installed
implementation says which variables its settings make it read (its `api_key_env`, else its
own default), a provider backend which one each provider of a task reads, and the session
transport its own. Each variable is asked once, with every part that reads it; a part off reads
none, and a provider not chosen asks nothing. A server of your own reads its own
`ALPHAAVATAR_SERVER_KEY_<hash>`, any text if it needs none. A variable read only where it is set,
such as Google's key for ENV memory (its models take application default credentials without
one), is listed on one line and not asked. `start` and `dev` refuse a configuration whose parts
need a variable that holds no value, before anything runs, naming each (stage
`check the credentials`).

- A server's variable is named after its URL: scheme, host, port and path. A default port
  and a trailing `/` are the same URL; another path is another server. Its key is sent to
  that server alone, and a server of your own never receives `OPENAI_API_KEY`. Loading checks
  the variable against the `base_url` in effect, overrides applied: a bundle whose `base_url`
  was moved to another server, or removed, fails [`config check`](config.md#config-check) and
  `start`. A variable you name yourself may point anywhere.
- A value already set, in the environment, `.env` or the stored credentials, is kept with Enter;
  an empty or blank one is not set, and is asked for. See
  [config's credentials](config.md#credentials) for which source wins.
- Typed values are stored only on a yes, in `<home>/settings/credentials-<id>.env`, readable only
  by you; a stored value, which other bundles may read, is replaced only on a second yes. Values
  are never printed or written elsewhere.

## What it does

- Plans from the catalog in the package, in two stages: the parts, then the packages for the
  local inference of the capabilities kept; every artifact with its version and SHA-256. What
  the current environment holds stays in the plan, so earlier bundles keep working. The
  default bundle's packages download about 815 MB in all (semantic addressing's need an
  x86-64-v3 CPU); with nothing inferred on this machine but voice activity detection, RAG off
  too, about 220 MB, the first stage alone. Model weights come on top, as their runners fetch
  them.
- Checks first that this machine runs the first stage's native code (glibc, CPU), and the
  free space: about four times the download, the most the second stage may add counted. What
  the second stage installs is checked against the machine once the capabilities are known,
  so a capability off never refuses a machine.
- Installs the parts into an environment of the run's own, which describes the bundle; then
  the whole plan, the files got already taken as they are, and removes the parts' one.
- Installs into `<prefix>/envs/<plan>/` beside the current version, or reuses the environment
  of the same plan, then checks it: its native libraries load and its `alphaavatar config check`
  accepts the bundle.
- Only then switches `<prefix>/current` to it and enables the bundle. One replacement of
  `settings.yaml` makes the bundle the default and names the credentials stored with it, so even
  a killed setup leaves both as they were or both new.
- Failing or interrupted before that, the current version, command, bundles, settings and
  credentials stay as they were, and the environment this run made is removed: whole into a
  marked stage first, and a stage, its own or one a stopped run left, loses its mark last, so a
  run stopped even then leaves only marked stages, which the next installation removes. Model
  weights are not part of the plan: runners download them into the model cache when they
  start, at `start` and in [`doctor`](doctor.md#runtime-start)'s runtime diagnosis alike.
- Takes the lock `install.sh` takes, `<prefix>/.install.lock`: a second installation into the
  prefix is refused while one runs. A lock that is not a regular file, a link or a pipe, is
  refused and left as it is.

It reports in six steps, each on one line once done. On a terminal, the current step is in
signal cyan, and its line shows the download in progress; a pipe, a log or `NO_COLOR` gets each
artifact on a line of its own. Asked, each step's questions go under it, and the plan comes
before the confirmation. A list, while it is asked, marks the option Enter takes; the capabilities
are listed, then taken as they are or switched first:

```text
01  Parts
    …
    Speech recognition: ↑↓ to move, type to narrow, Enter to choose
      openai_realtime
    › openai_segment  (default)
      Off
    …
03  Capabilities
    Each as its schema has it; switch any by its number or name, or press Enter to take them as
    listed.
      1  on   Camera frames reach the model (vision.enabled)
      …
      4  on   Memories drawn from the session's audio and video by a model
              (memory.init_config.environment.enabled)
              model memory.env_delta: google gemini-2.5-flash · key GOOGLE_API_KEY if set
      …
      7  on   People recognized by their face, on this machine (persona.init_config.face.enabled)
              runs on this machine: alphaavatar.persona.face.analysis
    Switch which (Enter takes them as listed): environment
      4  off  Memories drawn from the session's audio and video by a model
              (memory.init_config.environment.enabled)
              model memory.env_delta: google gemini-2.5-flash · key GOOGLE_API_KEY if set
    Switch which (Enter takes them as listed):
03  Capabilities   6 on · 1 off
04  Models
    …
    Provider for memory.conversation_delta: ↑↓ to move, type to narrow, Enter to choose
      As for loop.init_config.model: gpt-5.6-luna
    › OpenAI  (default)
      Anthropic
      Google
      OpenRouter
      A server of your own with OpenAI's API
```

A first setup as a terminal showed it once done, colors and all: `alphaavatar setup --artifacts
DIR` on Linux at 100 columns, recorded on 2026-12-23 with a package built that day from this
source, each part, capability and model at its default and fictional credentials;
[cli.html](cli.html) holds it with the other recordings:

```terminal setup-first
AlphaAvatar / Setup

01  Parts
    Each part starts from its default: Enter keeps it.
    Bundle name [avatar]: first
    Avatar ID [first]:
    Session transport: livekit
    Context: default
    Conversation loop: realtime
    Speech recognition: openai_segment
    Speech synthesis: openai
    Voice activity detection: silero
    Status events: default
    Interaction router: default
    Virtual character: Off
    Memory: default
    Persona: default
    DeepResearch: default
    RAG: default
    MCP: default
01  Parts          Bundle first · 12 parts
02  Install

    Configuration
      Bundle                     first · will become the default
      Avatar ID                  first
      Version                    0.6.9 · linux-x86_64

    Parts
      Session transport          livekit
      Context                    default
      Conversation loop          realtime
      Speech recognition         openai_segment
      Speech synthesis           openai
      Voice activity detection   silero
      Status events              default
      Interaction router         default
      Virtual character          Off
      Memory                     default
      Persona                    default
      DeepResearch               default
      RAG                        default
      MCP                        default · no server yet: add one in its settings

    Installation
      Packages                   217, then up to 13 for local inference
      Download                   774 MB, then up to 49 MB of packages for the local inference of the
                                 capabilities you keep
      Model weights              Not included: each runner fetches its own as it first starts

    Install, then choose the capabilities and models, and enable? [Y/n]:
02  Install        217 packages
03  Capabilities
    Each as its schema has it; switch any by its number or name, or press Enter to take them as
    listed.
      1  on   Camera frames reach the model (vision.enabled)
      2  on   Memories extracted from the conversation by a model
              (memory.init_config.conversation.enabled)
              model memory.conversation_delta: openai gpt-4o · key OPENAI_API_KEY
      3  on   Memories of the tools used, extracted by a model (memory.init_config.tool.enabled)
              model memory.tool_delta: openai gpt-4o · key OPENAI_API_KEY
      4  on   Memories drawn from the session's audio and video by a model
              (memory.init_config.environment.enabled)
              model memory.env_delta: google gemini-2.5-flash · key GOOGLE_API_KEY if set
      5  on   A user's personal details from the conversation, extracted by a model
              (persona.init_config.profiler.enabled)
              model persona.profile_delta: openai gpt-4o · key OPENAI_API_KEY
      6  on   Speakers recognized by their voice, on this machine
              (persona.init_config.speaker.enabled)
              runs on this machine: alphaavatar.persona.speaker.attribute,
              alphaavatar.persona.speaker.vector
      7  on   People recognized by their face, on this machine (persona.init_config.face.enabled)
              runs on this machine: alphaavatar.persona.face.analysis
    Switch which (Enter takes them as listed):
03  Capabilities   7 on · 0 off · local inference: 6 packages, 42 MB
04  Models
    Provider for loop.init_config.model: OpenAI
      Model for loop.init_config.model: gpt-5.6-luna
    Provider for memory.conversation_delta: OpenAI
      Model for memory.conversation_delta: gpt-4o
    Provider for memory.tool_delta: OpenAI
      Model for memory.tool_delta: gpt-4o
    Provider for memory.env_delta: Google
      Model for memory.env_delta: gemini-2.5-flash
    Provider for persona.profile_delta: OpenAI
      Model for persona.profile_delta: gpt-4o
    Provider for memory.vdb_config.embedding: OpenAI
      Model for memory.vdb_config.embedding: text-embedding-3-small
    Provider for persona.vdb_config.embedding: OpenAI
      Model for persona.vdb_config.embedding: text-embedding-3-small
    voice.stt.init_config.model: gpt-4o-transcribe
    voice.stt.init_config.base_url: a server of your own with openai_segment's API? [y/N]:
    voice.tts.init_config.model: gpt-4o-mini-tts
    voice.tts.init_config.speaker: ash
    voice.tts.init_config.base_url: a server of your own with openai's API? [y/N]:
04  Models         10 chosen
05  Credentials
    Read if set: GOOGLE_API_KEY, for memory.env_delta, from Google
    OPENAI_API_KEY, for speech recognition, speech synthesis, RAG, loop, memory.conversation_delta,
    memory.tool_delta, persona.profile_delta, memory embeddings, persona embeddings, from OpenAI:
    TAVILY_API_KEY, for web search, from Tavily:
    LIVEKIT_URL, for the LiveKit server sessions use: wss://livekit.example.com
    LIVEKIT_API_KEY, for sessions, from LiveKit:
    LIVEKIT_API_SECRET, for sessions, from LiveKit:
    Store OPENAI_API_KEY, TAVILY_API_KEY, LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET in
    ~/.local/share/alphaavatar/settings, readable only by you? [y/N]:
    Not stored: start reads them from the environment or .env
05  Credentials    Ready
06  Validate       PASS · 8 runners

OK    Bundle enabled
      Default       first
      Environment   ~/.local/lib/alphaavatar/envs/e37522b2aff964a7
      Start reads OPENAI_API_KEY, TAVILY_API_KEY, LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET
      from the environment or .env.

Next
  alphaavatar doctor first
```

An existing bundle is asked nothing but whether to install; once installed, its capabilities
and models are shown and the credentials its parts read are checked:

```text
01  Parts          Bundle reference · as its settings choose them
02  Install        223 packages
03  Capabilities   As the bundle's settings choose them
04  Models         As the bundle's settings choose them
05  Credentials    From the environment, .env or those stored
06  Validate       PASS · 8 runners
```

`Validate` counts the inference runners the new environment's `config check` plans. A failure,
a declined plan or Ctrl+C is reported on stderr, `FAIL  Setup failed; nothing was enabled`,
`WARN  Cancelled; nothing was enabled`, `WARN  Interrupted; nothing was enabled` or
`WARN  The input ended; nothing was enabled`, with the reason below; with `--plan`, the steps go to stderr too, leaving stdout to the plan's JSON.
Then diagnose the bundle with [`alphaavatar doctor`](doctor.md), and start it with
[`alphaavatar start`](start.md) or [`alphaavatar dev`](dev.md). Each screen, colors and all, is
in [cli.html](cli.html).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Enabled, or `--plan` printed |
| 1 | Nothing enabled: answered no, the input ended, no terminal to ask in and no bundle given, a selection setup does not install, missing credentials, the machine or free space, a download or the check failed, another installation running |
| 2 | Refused before installing: `--name` names a bundle that exists, unreadable settings, another error |
| 130 | Interrupted with Ctrl+C; 143 for SIGTERM, 129 for SIGHUP |
