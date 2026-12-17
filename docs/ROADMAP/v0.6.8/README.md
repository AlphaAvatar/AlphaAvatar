# v0.6.8 · Native Host, runtime capabilities and realtime voice

- **Release:** released · 2026-10-22 · [v0.6.8](../../releases/v0.6.8.md)
- **Summary:** A native Host and Loop replace livekit.agents, capabilities become a runtime system, plugins form Foundation, Perception and Tools layers, and speech and captions stream in sync.
- **Version plan, as recorded, and its items:**
  - Persona split into processors with their own lifecycles; business logic moved from Agents into the plugin, Agents keeps the abstractions → PER-18
  - Memory split into processors with their own lifecycles; memory notes, object IDs and storage refactored → MEM-16, MEM-17
  - Unified workspace → RUN-24
  - Capabilities upgraded from prompt metadata to a runtime capability system → RUN-12
  - Turn runtime stream drives Turn-level consumers → CORE-12
  - Persona configuration and providers placed per processor, as in Memory → PER-18
  - Router `addressing` and `turn_taking` moved under processors, with per-processor configuration → RTR-11
  - Plugin registration (module and runtime plugins) and model download at runner initialization → RUN-25, PER-19
  - Model download code and folders standardized → RUN-25
  - `avatar-plugins` in three layers; Foundation provides shared components; README and release notes updated → RUN-26, RUN-13
  - LiveKit RTC moved to `avatar-rtc`; Context became its own plugin → RTC-05, RUN-13
  - `livekit.agents` removed: unified tool and capability registration, Provider as a plugin, one model input/output structure for structured and streaming output → RUN-11, RUN-12, CTX-10
  - Logging improved → RUN-27
  - `pyproject.toml` structure, Python 3.13 and Ruff checks → RUN-14

## Core runtime contracts

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CORE-12` | **Committed Turn Event Stream** — Added authoritative committed-turn publication with consumer-specific cursors, distinct from transient perception observations and model Run identity. | done | — | 2026-10 | Notes: Runtime Capabilities and Committed Turns |
| `CORE-13` | **Canonical Output and Delivery Boundaries** — Distinguished execution signals, canonical model/tool records, and user-facing output delivery, with exact interruptions and bounded delivery state. | done | — | 2026-10 | Notes: Runtime Capabilities and Committed Turns |

## RTC

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTC-05` | **Standalone RTC Package** — Moved LiveKit media adapters to `avatar-rtc`, leaving application ownership with the Host and Core media contracts transport-independent. | done | — | 2026-10 | Notes: Native Host and RTC Ownership |
| `RTC-06` | **Native Media and Transcript Delivery** — Added native text, audio, status and transcript adapters with async lifecycle, playback-paced subtitles, interrupt isolation and exact output identity. | done | — | 2026-10 | Notes: Realtime Speech, Commentary, and Transcript Delivery |

## Prompt and context

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CTX-10` | **Query-scoped Context and Native Continuations** — Captures the turn's State and immutable generation prefix once; subsequent model/tool steps continue without silently changing the original perception boundary. | done | — | 2026-10 | Notes: Native Model, Provider, Context, and Tool Execution |
| `CTX-11` | **Spoken-first Answer and Commentary Guidance** — Selects natural conversational replies when audio output is active and supports optional, user-visible, task-specific pre-tool commentary without exposing private reasoning. | done | — | 2026-10 | Notes: Realtime Speech, Commentary, and Transcript Delivery |

## Runtime and Host

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RUN-11` | **Native Application Host** — `avatar-host` owns the unified CLI, application services, process supervision, managed executions, admission/settlement, and RTC session attachment lifecycle. | done | — | 2026-10 | Notes: Native Host and RTC Ownership |
| `RUN-12` | **Native Loop and Runtime Capabilities** — Removed SDK foreground execution, introduced callable capability bindings, validated native provider streaming, tool policies, and authoritative model/tool records. | done | — | 2026-10 | Notes: Runtime Capabilities and Committed Turns; Native Model, Provider, Context, and Tool Execution |
| `RUN-13` | **Processor-owned Foundation Services** — Context, Loop, Provider and Voice provide shared runtime services while consuming plugins retain their own business logic and lifecycle. | done | — | 2026-10 | Notes: Three-layer Plugin Workspace and Model Initialization |
| `RUN-14` | **Python 3.13 Toolchain** — Standardized Python 3.13 package metadata, workspace lock, Ruff/pre-commit and CI build/install/adapter gates. | done | — | 2026-10 | Notes: Python 3.13, Packaging, and Quality |
| `RUN-24` | **Unified workspace layout** — One workspace layout for environment data, users, graphs, Memory records, sessions, indexes, logs and caches. | done | — | — | Notes: Workspace, Logging, and Diagnostics |
| `RUN-25` | **Plugin registration and runner-time model resolution** — `AvatarModulePlugin` registration separated from runtime plugin instances; the pre-download step removed, enabled runners resolve their models during initialization; model code and cache folders standardized. | done | — | — | Notes: Runtime Capabilities and Committed Turns; Three-layer Plugin Workspace and Model Initialization |
| `RUN-26` | **Three-layer plugin workspace** — `avatar-plugins` organized into Foundation, Perception and Tools. | done | — | — | Notes: Three-layer Plugin Workspace and Model Initialization |
| `RUN-27` | **Structured Host logs** — Compact Host banner and consistent time, level, source, process and message formatting. | done | — | — | Notes: Workspace, Logging, and Diagnostics |
| `RUN-28` | **AvatarRuntime create and close** — `AvatarRuntime.create()` composes a runtime from activated resources; `aclose()` closes it. | done | — | — | Not itemized in the notes; introduced in `a92ff4e1` (2026-09-27), before the v0.6.8 tag. Related: EXE-01 |

## Status

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `STS-06` | **Native Execution and Delivery Status** — Distinguishes model/tool progress, local output delivery failure, interruption and readiness; generic thinking narration is optional rather than always spoken. | done | — | 2026-10 | Notes: Realtime Speech, Commentary, and Transcript Delivery |

## Interaction Router

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTR-11` | **Processor-owned Router Configuration** — Addressing and Turn Taking moved under processor-owned directories and configuration, alongside independently managed speech processors. | done | — | 2026-10 | Notes: Highlights (processor-owned Router) |
| `RTR-12` | **Streaming Speech and Caption Synchronization** — Added bounded PCM synthesis and prefetch, improved speech segmentation, playback-paced transcript release, and independent async audio/caption transport. | done | — | 2026-10 | Notes: Realtime Speech, Commentary, and Transcript Delivery |

## Memory

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MEM-16` | **Processor-owned Memory Runtime** — Independently manages Conversation, Tool, Environment and Retrieval capabilities while consuming authoritative committed turns and canonical model/tool records. | done | — | 2026-10 | Notes: Processor-owned Persona and Memory |
| `MEM-17` | **Unified Memory Storage and Exports** — Separates the global primary Memory records from owner/episode/context Markdown projections, derived indexes and graph namespaces under one workspace layout. | done | — | 2026-10 | Notes: Workspace, Logging, and Diagnostics |

## Persona

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `PER-18` | **Processor-owned Persona Runtime** — Moved concrete Profiler, Speaker and Face business logic, configuration, providers and lifecycle to the Persona plugin; Agents retains abstract contracts. | done | — | 2026-10 | Notes: Processor-owned Persona and Memory |
| `PER-19` | **On-demand Model Initialization** — Standardized processor model cache/resolution and initializes only enabled runners, without a separate model-download command. | done | — | 2026-10 | Notes: Three-layer Plugin Workspace and Model Initialization |

## MCP

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MCP-07` | **MCP Tool Search Filters** — `tool_search` supports dynamic `top_k`, server filters, and tool category filters (`read` / `write` / `unknown` from MCP `readOnlyHint`), applied as LanceDB prefilters. | done | — | 2026-10 | Not itemized in the notes; merged before the v0.6.8 tag (#11) |
| `MCP-08` | **MCP Compact/Raw Output Modes** — `tool_call` supports `output_mode="compact"` (truncated results, no echoed args) and `"raw"` (default) to control long tool results. | done | — | 2026-10 | Not itemized in the notes; merged before the v0.6.8 tag (#11) |
| `MCP-09` | **MCP `refresh_tools`** — Adds a `refresh_tools` operation that reloads MCP tools and re-syncs the LanceDB index without restarting the worker. | done | — | 2026-10 | Not itemized in the notes; merged before the v0.6.8 tag (#12) |
| `MCP-10` | **MCP Log Redaction** — Redacts tokens, API keys, passwords, authorization headers, and URL credentials from MCP logs, including `httpx` / `mcp.client.*` loggers. | done | — | 2026-10 | Not itemized in the notes; merged before the v0.6.8 tag (#13) |
