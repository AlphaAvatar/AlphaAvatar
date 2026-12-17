# Through v0.6.5

- **Release:** released · 2025-11-13 – 2026-07-25
- **Summary:** Foundations delivered from v0.1.0 to v0.6.5, by area and month; which release shipped each item was not verified.
- Items delivered before v0.6.6, by area and month. Their release versions were not verified; see the [release notes](../../releases/) and the README's release history.

## Core runtime contracts

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CORE-01` | **Environment Observation Model** — Added transport-agnostic `EnvObservation` and `EnvAnnotation` models for video, audio, screen, event, and future multimodal inputs. | done | — | 2026-07 | — |
| `CORE-02` | **Multi-representation Media Payload** — Added `MediaPayload`, `PayloadFormat`, `PayloadView`, and AlphaAvatar-owned video-frame representations without RTC-specific types. | done | — | 2026-07 | — |
| `CORE-03` | **Typed Perception Runtime** — Added independent video, audio, screen, event, and annotation streams with consumer-specific cursors. | done | — | 2026-07 | — |
| `CORE-04` | **Shared Timeline and Window Builder** — Added observation–annotation alignment and ordered consumer windows for Persona, Memory, Vision, and future routers. | done | — | 2026-07 | — |
| `CORE-05` | **Shared Audio and Speech Perception** — Added normalized audio observations and a derived speech stream, allowing Router, transcription, speaker recognition, and future audio processors to consume the same source independently. | done | — | 2026-07 | — |

## RTC

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTC-01` | **RTC Adapter Boundary** — RTC-specific media conversion is isolated from `avatar-core`; core observations no longer store LiveKit frame types directly. | done | — | 2026-07 | — |
| `RTC-02` | **LiveKit Video Input Runtime** — LiveKit video frames are normalized into AlphaAvatar media payloads and published once into `PerceptionRuntime`. | done | — | 2026-07 | — |
| `RTC-03` | **Model-bound Frame Conversion** — Generic AlphaAvatar frames are converted back to LiveKit frames only at the LiveKit model adapter boundary. | done | — | 2026-07 | — |
| `RTC-04` | **LiveKit Audio Input Runtime** — LiveKit microphone frames are normalized into AlphaAvatar audio payloads and published once into `PerceptionRuntime.audio`. | done | — | 2026-07 | — |

## Agent foundations

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `AGT-01` | Developed a context manager to route real-time updated interaction information to plugin models such as memory and persona. | done | — | 2025-10 | — |
| `AGT-02` | Added mutable user-scoped working directory support through `UserPath`, enabling plugins to follow identity changes dynamically. | done | — | 2026-05 | — |
| `AGT-03` | Added temporary-user to real-user identity resolution flow, including deferred temporary directory migration and cleanup at session exit. | done | — | 2026-05 | — |
| `AGT-04` | Added runtime-aware session context construction based on room type, session mode, modality availability, user metadata, and time context. | done | — | 2026-05 | — |
| `AGT-05` | Added LiveKit room binding support for runtime components that need direct room-level access, such as status sinks and data channel publishers. | done | — | 2026-05 | — |
| `AGT-06` | Introduced a unified provider layer for task-based LLM and embedding calls, including structured output, usage normalization, provider tracing, and provider-based Memory / Persona extraction. | done | — | 2026-06 | — |
| `AGT-07` | Refactored runtime and configuration foundations with `SessionRuntime`, `StateRuntime`, participant-aware sessions, nested YAML config, and initial plugin lifecycle boundaries. | done | — | 2026-06 | — |

## Prompt and context

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CTX-01` | **System Prompt / Runtime Prompt Split** — Static content such as avatar introduction, interaction method, persona, and global behavior rules is kept in the system prompt for better prefix-cache reuse. | done | — | 2026-05 | — |
| `CTX-02` | **Runtime Context Injection** — Dynamic per-turn information such as memory, current time, plan, reflection, and turn-level behavior rules is injected after the user query. | done | — | 2026-05 | — |
| `CTX-03` | **Synthetic Tool Runtime Context Mode** — Added a model-compatible way to inject runtime context using synthetic tool-call / tool-output frames. | done | — | 2026-05 | — |
| `CTX-04` | **Interaction Method Awareness** — Runtime prompt understands whether the current room supports text, voice, audio output, video input, and video output. | done | — | 2026-05 | — |
| `CTX-05` | **Browser Timezone Integration** — Web demo passes browser timezone, locale, and UTC offset through LiveKit participant metadata so AlphaAvatar can build natural login time context. | done | — | 2026-05 | — |

## Runtime and Host

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RUN-01` | **AvatarRuntime Composition** — Added `AvatarRuntime` as the session-scoped composition root for `SessionRuntime`, `StateRuntime`, `PerceptionRuntime`, and `InferenceExecutor`. | done | — | 2026-07 | — |
| `RUN-02` | **Simplified Plugin Lifecycle** — Runtime dependencies are injected during plugin construction, while `on_start()` and `on_stop()` only manage lifecycle work. | done | — | 2026-07 | — |
| `RUN-03` | **Producer / Consumer Orchestration** — Perception consumers start before RTC producers, while producers stop before consumers to preserve clean full-duplex lifecycle boundaries. | done | — | 2026-07 | — |
| `RUN-04` | **AlphaAvatar Inference Runtime** — Added Worker-owned `InferenceRuntime`, session-scoped `InferenceExecutor`, Unix domain socket IPC, and persistent runner processes independent of LiveKit Agent inference internals. | done | — | 2026-07 | — |
| `RUN-05` | **Isolated Inference Runners** — VAD, speaker vector, speaker attributes, face analysis, and all Persona, Memory, and MCP VDB workloads now run in independent persistent processes. | done | — | 2026-07 | — |

## Vision

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `VIS-01` | **Vision Input Module** — Added a dedicated `avatar/vision` module for real-time visual context handling, session-aware activation, and vision plugin integration. | done | — | 2026-05 | — |
| `VIS-02` | **Sampled Video Frame Support** — Supports sampled-frame visual input from real-time video streams instead of continuously sending every frame to the model. | done | — | 2026-05 | — |
| `VIS-03` | **Runtime Visual Context Injection** — Injects current sampled frames into the temporary model-facing context, strips stale historical visuals, and adds placeholders when needed. | done | — | 2026-05 | — |
| `VIS-04` | **Shared Perception Consumption** — Sampled Frame Vision consumes asynchronous observation windows from `PerceptionRuntime` instead of subscribing to RTC tracks directly. | done | — | 2026-07 | — |
| `VIS-05` | **Late-bound Annotated Frames** — Vision snapshots retain shared observations and resolve annotated frame views when visual context is injected into the model. | done | — | 2026-07 | — |

## Status

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `STS-01` | **Status Plugin Architecture** — Added a replaceable status plugin with policy, renderer, and sink implementations while keeping the core protocol in `alphaavatar.agents.status`. | done | — | 2026-05 | — |
| `STS-02` | **Intermediate Status Lifecycle** — Added status events such as `READY`, `THINKING`, `TOOL_START`, `TOOL_PROGRESS`, `TOOL_END`, `TOOL_ERROR`, and `FINALIZING` for real-time interaction feedback. | done | — | 2026-05 | — |
| `STS-03` | **LLM + Tool Status Feedback** — Introduced delayed thinking and tool feedback; v0.6.8 preserves status events but defaults generic waiting narration to off in favor of optional model-generated commentary. | done | — | 2026-05 | — |
| `STS-04` | **Template-based Status Renderer** — Moved status response templates out of Python code into language-specific template files selected by `type + source + stage`, with multiple randomized templates. | done | — | 2026-05 | — |
| `STS-05` | **Multi-sink Status Delivery** — Supports logger sink, LiveKit action event sink, and room-type-aware text/voice delivery with interruptible status speech that does not enter chat context. | done | — | 2026-05 | — |

## Interaction Router

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTR-01` | **Interaction Router Runtime** — Added a plugin-based processing runtime between raw perception streams and derived interaction streams. | done | — | 2026-07 | — |
| `RTR-02` | **Audio Activity Processing** — Added AlphaAvatar-native Silero VAD processing with pre-roll, bounded queues, speech boundaries, and publication into `PerceptionRuntime.speech`. | done | — | 2026-07 | — |
| `RTR-03` | **Speech Transcription Processing** — Added `openai_segment` and `openai_realtime` STT paths with normalized transcription events and a temporary LiveKit turn-pipeline bridge. | done | — | 2026-07 | — |

## Character

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CHR-01` | Integrated AIRI Live2D into AlphaAvatar. | done | — | 2025-12 | — |

## Memory

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MEM-01` | **Automatic Memory Extraction v1** — Built on Memory Client, enabling memory capture and retrieval across Assistant–User, Assistant–Tools, and Assistant self-memory. | done | — | 2025-09 | — |
| `MEM-02` | **Automatic Assistant–Tools Extraction v1** — Added Assistant–Tools memory in user sessions for DeepResearch and RAG plugins. | done | — | 2026-01 | — |
| `MEM-03` | **Automatic Assistant–Tools Extraction v2** — Designed differentiated prompts for self-memory, shared Assistant–User memory, and shared Assistant–Tools memory. | done | — | 2026-04 | — |
| `MEM-04` | **Local Memory Storage and Retrieval** — Supports local memory storage and retrieval through LanceDB. | done | — | 2026-04 | — |
| `MEM-05` | **Runtime Memory Injection** — Memory is treated as dynamic per-turn context instead of static system prompt content to improve prefix-cache hit rate. | done | — | 2026-05 | — |
| `MEM-06` | **Graph-aware Memory Foundation** — Added graph-based memory association across sessions, users, entities, tools, and future multimodal observations. Includes multi-object MemoryItem, session-scoped graph nodes, alias-ready lookup, and LanceDB graph-node retrieval. | done | — | 2026-06 | — |
| `MEM-07` | **Online ENV Memory Extraction** — Added periodic ENV memory extraction from ordered live visual observation windows through configurable multimodal provider tasks. | done | — | 2026-07 | — |
| `MEM-08` | **Annotated Visual Evidence** — ENV extraction prefers annotated JPEG views and falls back to raw visual evidence without persisting runtime frame payloads. | done | — | 2026-07 | — |
| `MEM-09` | **ENV Memory Consolidation** — Added `MemoryType.ENV` updates and final fusion with conversation and tool memory during the session lifecycle. | done | — | 2026-07 | — |
| `MEM-10` | **Asynchronous ENV Scheduler** — Separated fast perception capture and cursor commits from serialized multimodal extraction, with pending-batch merging, bounded retries, and session-stop draining. | done | — | 2026-07 | — |
| `MEM-11` | **Memory VDB Runtime Migration** — Migrated Memory LanceDB and Qdrant workloads from LiveKit’s shared inference executor to dedicated AlphaAvatar runner processes. | done | — | 2026-07 | — |

## Persona

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `PER-01` | **Automatic User Profile Extraction v1** — Generates personalized, context-aware responses based on conversation history. | done | — | 2025-10 | — |
| `PER-02` | **Speaker Verification** — Added speech-based profiling through speaker vector extraction and identification. | done | — | 2025-11 | — |
| `PER-03` | **Runtime State Tracking** — Added deterministic user runtime state, including current timezone, login time, session ID, room type, last timezone, last login time, and login count. | done | — | 2026-05 | — |
| `PER-04` | **Runtime State Markdown Storage** — Runtime state is stored locally as markdown instead of being mixed into LLM-extracted profile vectors. | done | — | 2026-05 | — |
| `PER-05` | **Temporary Persona Replacement** — Runtime-only temporary persona can be replaced by the resolved real user profile while preserving current session runtime state. | done | — | 2026-05 | — |
| `PER-06` | **Identity-aware UserPath Binding** — Persona local storage follows user identity changes through mutable `UserPath`. | done | — | 2026-05 | — |
| `PER-07` | **Realtime Face Detection** — Added realtime face detection from camera input through the Persona visual identity pipeline. | done | — | 2026-06 | — |
| `PER-08` | **Face-based Identity Support** — Integrated face vectors with Persona identity resolution, local cache matching, and VDB-backed persistence. | done | — | 2026-06 | — |
| `PER-09` | **Perception-based FaceStream** — FaceStream consumes shared visual observations instead of subscribing directly to LiveKit tracks. | done | — | 2026-07 | — |
| `PER-10` | **Face Annotation Rendering** — Face detections are published as `EnvAnnotation` records and rendered into alternate annotated payload views. | done | — | 2026-07 | — |
| `PER-11` | **Perception-based SpeakerStream** — Speaker recognition now consumes routed speech observations from `PerceptionRuntime.speech` instead of depending on LiveKit VAD segmentation. | done | — | 2026-07 | — |
| `PER-12` | **Rolling Speaker Inference** — Added rolling speech windows, configurable inference cadence, reduced speaker-attribute frequency, and latest-window queue behavior. | done | — | 2026-07 | — |
| `PER-13` | **Isolated Persona Inference** — Speaker vector, speaker attributes, face analysis, and Persona VDB operations now run through independent AlphaAvatar inference processes. | done | — | 2026-07 | — |

## DeepResearch

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `DRS-01` | **Tavily API Integration v1** — Supports fast online retrieval, deep search, scraping, and webpage-to-PDF conversion. | done | — | 2025-12 | — |
| `DRS-02` | **Status-aware DeepResearch Tool** — Emits `TOOL_START` status with optional model-generated monologue and supports `TOOL_ERROR` fallback through ToolBase. | done | — | 2026-05 | — |

## RAG

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RAG-01` | **RAG Anything Integration** — Supports query and indexing based on documents and pages from DeepResearch plugin. | done | — | 2026-01 | — |
| `RAG-02` | **UserPath-aware RAG Workspace** — RAG local workspace dynamically follows user identity changes through mutable `UserPath`. | done | — | 2026-05 | — |
| `RAG-03` | **RAG Initialization Waiting** — Added `_ensure_loaded()` so query and indexing wait for RAGAnything initialization. | done | — | 2026-05 | — |
| `RAG-04` | **Temporary + Current RAG Query Support** — Keeps previous temporary RAG instances as fallback after user identity resolution, while new indexing writes to the resolved user workspace. | done | — | 2026-05 | — |
| `RAG-05` | **LLM-friendly RAG Query Output** — RAG query returns structured markdown sections instead of raw JSON for easier LLM consumption. | done | — | 2026-05 | — |
| `RAG-06` | **Status-aware RAG Tool** — Emits `TOOL_START` status with optional model-generated monologue and supports `TOOL_ERROR` fallback through ToolBase. | done | — | 2026-05 | — |

## MCP

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MCP-01` | **MCP Host Integration** — Integrated MCP Host as an MCP plugin for AlphaAvatar, supporting MCP registration, tool search, and parallel invocation. | done | — | 2026-02 | — |
| `MCP-02` | **Runner-level MCP Initialization** — Moved costly MCP and retrieval initialization out of per-session work; v0.6.8 runs the selected MCP VDB service through AlphaAvatar-owned inference processes rather than the LiveKit Agents worker. | done | — | 2026-05 | — |
| `MCP-03` | **LanceDB-backed MCP Tool Retrieval** — Stores MCP tool metadata in LanceDB and supports top-k semantic tool search from agent queries. | done | — | 2026-05 | — |
| `MCP-04` | **MCP Tool Runtime Robustness** — Adds stable tool IDs, agent-friendly tool usage hints, argument validation, hybrid reranking, and server reconnect. | done | — | 2026-05 | — |
| `MCP-05` | **Status-aware MCP Tool** — Emits `TOOL_START` status with optional model-generated monologue and supports `TOOL_ERROR` fallback through ToolBase. | done | — | 2026-05 | — |
| `MCP-06` | **MCP VDB Runtime Migration** — Migrated MCP LanceDB and Qdrant retrieval workloads to dedicated AlphaAvatar inference runner processes. | done | — | 2026-07 | — |

## Web client

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `WEB-01` | **LiveKit Web Demo v1** — Built realtime browser demo with voice, text chat, camera preview, agent audio/video stage, and session controls. | done | — | 2026-04 | — |
| `WEB-02` | **Browser Timezone Metadata** — Sends browser timezone, locale, and UTC offset to AlphaAvatar through participant metadata. | done | — | 2026-05 | — |
| `WEB-03` | **Room / Session Modality Awareness** — Web session metadata helps AlphaAvatar infer available text, voice, and video interaction modes. | done | — | 2026-05 | — |
