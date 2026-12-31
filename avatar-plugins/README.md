# Plugin Layout and Boundaries

This document describes the plugin workspace and its runtime boundaries. See the [plugin catalog](../README.md#alphaavatar-plugins) for capabilities and implementation status.

## 📦 Package structure

```text
avatar-plugins/
├── README.md
├── foundation/
│   ├── avatar-plugins-context/
│   ├── avatar-plugins-loop/
│   ├── avatar-plugins-provider/
│   └── avatar-plugins-voice/
├── perception/
│   ├── avatar-plugins-character/
│   ├── avatar-plugins-memory/
│   ├── avatar-plugins-persona/
│   ├── avatar-plugins-router/
│   └── avatar-plugins-status/
└── tools/
    ├── avatar-plugins-deepresearch/
    ├── avatar-plugins-mcp/
    └── avatar-plugins-rag/
```

Each `avatar-plugins-*` directory is an independently packaged workspace member. The layer directories organize the repository; they are not Python packages or separate distributions.

Python namespaces remain `alphaavatar.plugins.<plugin>`, and distribution names remain `alpha-avatar-plugins-<plugin>`. Layer names are not added to imports, entry points, YAML plugin selections, or model cache namespaces.

This aggregate README contains the plugin package tree. Individual plugin READMEs describe their configuration, behavior and limits without repeating a Package structure section.

## Layer responsibilities

### Foundation

Foundation plugins provide reusable execution and model services through `AvatarRuntime.foundation`:

```text
AvatarRuntime
└── foundation: FoundationRuntime
    ├── context: ContextManager
    ├── loop: Loop
    ├── provider: ProviderService
    └── voice: VoiceBundle
        ├── vad
        ├── stt
        └── tts
```

Host constructs Context, Voice and the required Loop, binds Foundation to the runtime, and then initializes Loop. Loop initialization resolves its shared services and checks streaming support; it is not a foreground model request. A `null` Loop is not a disabled operating mode.

Context owns complete native history, request-local projection and per-query preparation. Provider owns shared model clients and tracing, not conversation history or tool permissions. VoiceBundle owns reusable voice factories; Router owns the individual streams and synthesis jobs that borrow them.

The native main path is Engine -> Loop -> Context/Provider -> OutputRuntime. The OpenAI streaming backend and the LangChain structured-task backend have different capabilities; select `backend: openai` explicitly for the current native realtime Loop.

### Perception

Perception-layer plugins provide persistent memory, identity, interaction coordination, character presentation, and status feedback. This repository layer is broader than raw sensory processing and is distinct from Core's `PerceptionRuntime`.

Router receives `runtime` and borrows `runtime.foundation.voice`. Its factory passes required components to processors. Memory consumes committed Turns and canonical Output records independently. Persona owns identity/profile processing. Status consumes execution facts and produces typed presentation decisions and non-recursive narration.

The Character package provides native AIRI browser lifecycle through an injected CharacterTransport. Host owns room credentials and readiness callbacks; the plugin owns its browser. The shared trusted frontend is deployed separately, and no Character inference runner is registered. Current examples keep `character.plugin: null`; enabling it requires the Character deployment steps. Reflection, Planning and Behavior remain planned capabilities, not implemented standalone packages.

### Tools

DeepResearch, MCP and RAG own their operation schemas, implementations and configuration. Engine collects enabled capabilities; Loop invokes them through the native capability registry, with explicit execution policy and authorization. Tools do not receive a StatusEmitter or a `monologue` argument.

A registered capability is not automatically approved. Aggregate MCP or RAG capabilities must not be labelled read-only merely because one of their operations is read-only. Sandbox remains planned.

MCP owns native MCP client sessions in its isolated runner. One async task enters and exits each connection's transport/session scopes; the runner closes those owners before joining its loop thread. Network deadlines settle local work instead of abandoning a future and implicitly allowing a duplicate call. RAG storage finalization is serialized with its accepted operations.

## Registration and lifecycle

A configuration selects each implementation by capability type and name: `voice.stt.plugin: openai_segment` selects `voice.stt` `openai_segment`. An installed package declares it as an entry point in the group `alphaavatar.<type>` under that name, naming its `AvatarModulePlugin` class; built-in plugins are declared the same way in their `pyproject.toml`, and no package is imported to find them. The factory declares the settings of its section it reads itself, by key, each with the type it reads it as (`settings`: its `init_config` by its settings' model, `{"init_config": SileroVADConfig}`; a mapping whose entries it reads by `dict[str, <entry model>]`, MCP's `{"init_config": MCPSettings, "servers": dict[str, MCPServerConfig]}`), reads one as declared with `read(key, value)`, and names the inference runners it uses (`inference_runners`); `config check`, Doctor and start validate each declared setting, located under its section, resolve the selections, then plan workers from those runners, all before a session starts. A missing, duplicated or unloadable implementation fails at the setting that selects it. Factories create configured instances and own no execution-specific state.

A factory also says what its implementation reads, for setup and for the check before start: `credentials(section)` names the variables its settings make it read (the `api_key_env` they name, else its own default), and a provider backend's `providers(task)` lists the providers a task's `provider` may be set to, as its other settings allow (setup offers them; the one it names is found among them), each with the variable its key is read from, whether it works without one, the one read in its place and whether a server of one's own can stand in for it. Each backend lists its own. The Host gathers them; it keeps no list of its own.

### Settings setup asks

`alphaavatar setup` asks a person for a setting only where its field carries a mark from `alphaavatar.agents.configs.setup_marks` as its `json_schema_extra`; Setup keeps no list, so marking a field is all a plugin does, and an unmarked one keeps its schema's default without a question:

| Mark | On | Asked | Example |
| --- | --- | --- | --- |
| `SELECTS` | the setting selecting a part's implementation (its `plugin`), a string, or a string or null | Its implementation, at 01 Parts, however few there are: those of the capability type its section's path is (`voice.stt.plugin`: `voice.stt`) this release's catalog installs, else those installed, never typed; Off where it takes null | every part's `plugin`; the Host's `rtc.backend` |
| `Switch` (the type) | a bool | Whether the capability is on, at 03 Capabilities, its schema's value first. Off, the provider tasks under it ask no model and its credentials are not asked | `enabled` of Memory's `environment` |
| `asked(options, custom=)` | a string, or a string or null | Its value, at 04 Models: one of `options`, another typed where `custom`; Enter leaves it unset where its schema takes null. Options that depend on the implementation belong in that implementation's own settings schema | OpenAI speech's `model` and `speaker`; Voice.ai's `voice_id`, typed |
| `credentials(*keys)` | a setting whose values read credentials | Not asked at 05 Credentials: `alphaavatar setup` asks only what the parts' `credentials` declare. Where its part is selected, start fills, hides and requires as a credential each `<NAME>` placeholder in it, which its owner resolves, and each `${oc.env:NAME}` in the texts under the keys named; Setup's form lists each among the credentials it needs, by the setting reading it | MCP's `servers`, keys `Authorization` |
| `SECRET` | a setting whose values are credentials, or may hold them, whatever their keys are called | Nothing: wherever a configuration is shown (Setup's form among them), each text it holds is masked, its keys kept; Setup's form lists each `${oc.env:NAME}` and `<NAME>` in it among the credentials it needs, where its part is selected | MCP's server `headers` |
| `server(remote_https=)` | a string or null | Whether a server of one's own serves it, at 04 Models, then its URL, over HTTPS on another machine where `remote_https`; the key is read from a variable named after that URL | each speech implementation's `base_url` |

```python
from pydantic import BaseModel, Field

from alphaavatar.agents.configs.setup_marks import Switch, asked


class EnvironmentConfig(BaseModel):
    enabled: Switch = Field(
        default=True, description="Memories drawn from the session's audio and video by a model."
    )
    voice: str = Field(default="ash", json_schema_extra=asked(("ash", "coral"), custom=True))
```

A mark its field cannot answer, such as a switch that is no bool or a default that is not one of its options, is refused: `check_marks` names it by its keys, Setup refuses the bundle, and the workspace's tests check every installed schema. The field's `description` is what Setup and the App show for it, and what the profile writes above it. Mark a switch a person needs to choose, because the capability calls a model with a cost or a credential, runs a model on the machine, or sends what is seen or heard: never one that tunes behavior, one another capability cannot do without, or a diagnostic such as `trace.enabled`. A part a person decides by selecting it or not (`plugin: null`) needs no `enabled` of its own.

A capability type's implementations are the entry points its packages declare in the group `alphaavatar.<type>`, the Host's session backends too (`alphaavatar.host.rtc`); nothing lists them by name. A part that, selected, still creates nothing until a setting is given says why in an `idle` property of its settings (MCP with no server): start creates nothing for it (no credential read, no store opened, no runner), and Setup and the App show the reason beside its implementation. It is selected all the same: Setup installs it, loading resolves it and checks it installed, and the form describes its settings, so that the setting it waits for can be given.

How an interface names a setting, a part or a section to a person is its module's too: `shown(title=, purpose=, use=)`, beside a field's setup mark where it has one (`asked(...) | shown(...)`, or alone on the field holding a section or a part), gives each by language (`{"en": "Memory", "zh": "记忆"}`): a title, a short purpose, and, for a part, a short name for what it does, which lists the uses of a credential its parts read. A model is named as the nearest setting holding it is, such as the processor whose task it is; where none gives a title, an interface names it by its role and the part it is in, never by a path or a guess. A shown text, like any text the Host answers, passes its output redaction: never write a word such as "basic" or "bearer" before another, which it masks as an authorization.

What a part reaches over the network as it runs is its module's to say too: its factory's `remote_services(section)` gives each remote service it connects to by its address (`ServiceAddress`: how a person knows it, its URL, and whether that URL is itself a credential, never then shown): a server its settings name, else its own default. A provider backend says its providers' instead (`ServedProvider.address`), a task's server of its own standing in. MCP declares each server its settings name (a server of one's own, by its name, with the setting its URL is written at, `ServiceAddress.setting`, where it is repaired), DeepResearch Tavily's service; the pages a search finds, read as found, are none a module can declare. A check that reaches services (`config check --reach`, Setup's check) only resolves, connects and completes TLS to each, asking nothing and sending no credential: reachable never says a key, a model or a call works. One not reached, or whose reaching cannot be told there, fails the check; one no module declares is not reached, nor counted.

Models need no mark: Setup finds each provider task by its type, `ProviderTaskConfig`, wherever a part's settings hold one, a vector store's `embedding` (`VectorStoreConfig`) included. It offers the providers the task's backend serves, and for each the models its `ServedProvider.models` lists for that kind of task; another may be typed.

`alphaavatar.core.lifecycle.LifecycleComponent` defines `on_start()` and `on_stop()`. `LifecycleGroup` owns ordered startup phases, parallel independent components within a phase, and reverse-phase cleanup. Cleanup also covers partial and unstarted initialization. Repeated close requests share owned work, and a closed instance is not restarted.

Processor interfaces can retain their own `start()` / `stop()` methods and meaningful finalization arguments. Memory and Persona keep their business-specific record draining and persistence in their runtimes; those responsibilities do not belong in Core.

`HostExecution` owns Engine and AvatarRuntime inside an execution child. SessionManager orders attachment outputs, Engine and then inputs. On termination, attachment cleanup releases ingress, presentation, subscriptions and the connection before HostExecution settles Engine and Runtime. Engine keeps its internal record consumers alive while accepted tool work settles. `LiveKitConnection` only reports connection events and releases transport resources; it neither destroys executions nor deletes rooms.

A consuming plugin must not close borrowed Foundation services. Keep Core independent of Agents, concrete plugins, Provider SDKs and LiveKit. Do not introduce transport adapters into Engine to share a lifecycle implementation.

## Configuration and model initialization

Examples use five sections: Avatar Identity & Workspace, Runtime, Foundation Plugins, Perception Plugins, and Tools Plugins, and the multimodal example a sixth, Host & RTC Access. These headings organize authoring; the actual keys remain `avatar`, `runtime`, `loop`, `context`, `voice`, `vision`, `router`, `status`, `character`, `memory`, `persona`, and `tools`. `defaults` contains YAML anchors, not runtime configuration. Optional top-level `host` (application hosting and RTC) and `application` (home and cache root) sections are read by Host, which removes them before strict AvatarConfig validation.

Plugin configuration stays with its owning plugin or processor. The main model is configured under `loop.init_config.model`; temporal alignment belongs to `runtime.perception.temporal_alignment`. Conversation extraction and consolidation belong to `memory.init_config.conversation.pipeline`.

`prepare_inference_runners()` passes the validated AvatarConfig to plugin-owned selectors. Workers reconstruct the selected plan; selected runners resolve and load models during initialization, before serving realtime requests. Imports and factory registration must not download or load models. Changing enabled components requires restarting the application.

`InferenceRunner` is an execution contract, not a global runner registry. See [Model cache](../docs/layouts/models-cache.md) for downloads, offline use and cleanup, [Avatar workspace](../docs/layouts/avatar-workspace.md) for stored personal data and backups, and [Examples](../examples/README.md) for complete configurations.

## Workspace maintenance

Place new packages under the appropriate layer and keep their public namespace independent of the physical directory. Update workspace sources, release package lists, dependencies and lockfiles when changing package layout.

Preserve package-relative resources and update repository-relative paths, editable sources and documentation links. AIRI remains a Character submodule. Preserve its pinned revision; source-level lifecycle integration is not evidence of a successful real renderer/RTC validation.

```bash
uv lock --check
uv sync --all-packages --locked
```

Add one catalog row per plugin, not per processor or backend. Keep planned and unsupported integrations explicit. See [Contributing](../CONTRIBUTING.md) and the [v0.6.8 development release notes](../docs/releases/v0.6.8.md); native Host replaces Agents SDK worker hosting, but clean-install and real RTC/renderer validation remain separate requirements.
