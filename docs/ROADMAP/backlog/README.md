# Unscheduled

- **Release:** unscheduled
- **Summary:** Directions and work not assigned to a version; the active client direction is AlphaAvatar Web, App and OS.
- Directions and work not assigned to a version. The active client direction is AlphaAvatar Web, App, and OS; third-party messaging bridges are outside the current implementation scope, while external tools and personal-workspace integrations remain part of the project.

## Core runtime contracts

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CORE-14` | Add source-aware retention, payload pruning, backpressure, and consumer-lag observability for long-running and multi-source sessions. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `CORE-15` | Extend temporal alignment to richer multi-source, multi-speaker, annotation-fusion, and long-running event scenarios. | planned | 🔹 | — | — |
| `CORE-16` | Add annotation fusion for face, speaker, object, action, scene, and screen understanding. | planned | 🔹 | — | — |
| `CORE-17` | Add reusable core policies for observation selection, temporal windows, and payload lifecycle management. | planned | 🔹 | — | — |

## RTC

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTC-07` | Extend RTC screen-share and data-channel coverage, frontend compatibility checks, and end-to-end transport recovery tests beyond the current LiveKit adapter set. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `RTC-08` | Add alternative RTC backends such as native WebRTC, `aiortc`, and custom RTC providers. | planned | 🔹 | — | WebRTC is scheduled as RTC-10 (v0.7.3); other backends stay here |
| `RTC-09` | Add RTC-level reconnect, transport recovery, flow control, and health monitoring. | planned | 🔹 | — | — |

## Agent foundations

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `AGT-12` | Complete multi-user streaming identity management with participant-level speaker tracking, face tracking, concurrent Persona resolution, conflict handling, and per-user routing. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round. Related: v0.7.2 identity items PER-31, PER-32, PER-34, PER-35 |
| `AGT-13` | Improve provider runtime capabilities with fallback chains, retry policies, cost estimation, provider health checks, and model compatibility validation. | planned | 🔹 | — | — |
| `AGT-14` | Solve the cocktail-party problem for multi-speaker scenarios, including speaker separation, speaker tracking, overlapping speech handling, and per-user context routing. | planned | 🔹 | — | Related: PER-32 (several people in one segment, v0.7.2) |
| `AGT-15` | Add user upload lifecycle management, including temporary session storage, identity-aware persistence, artifact indexing, and cleanup policies. | planned | 🔹 | — | Related: FIL-01 (v0.7.1) |

## Prompt and context

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CTX-12` | Add adaptive prompt budgeting and context selection based on modality, model capability, context size, latency target, and active participant. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `CTX-13` | Evaluate and extend spoken-first style and pre-tool commentary across providers, languages, client modes, and long-running tool workflows. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `CTX-14` | Add country / location hint support based on browser timezone, locale, and optional IP-based geo hints, while treating them as soft signals. | planned | 🔹 | — | — |
| `CTX-15` | Add runtime context compression to avoid long dynamic prompts when memory, RAG, reflection, and plans become large. | planned | 🔹 | — | — |
| `CTX-16` | Add prompt versioning and prompt evaluation for system prompt, runtime prompt, memory extraction prompt, and persona extraction prompt. | planned | 🔹 | — | — |
| `CTX-17` | Add model-specific prompt adapters for OpenAI, Gemini, Claude, local models, and small edge models. | planned | 🔹 | — | — |

## Runtime and Host

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RUN-19` | Complete runtime lifecycle contracts with consistent `aclose`, health checks, explicit resource ownership, worker recovery, and runtime health observability. | planned | 🔹 | — | Related: EXE-01, EXE-09 (v0.8.0) |
| `RUN-20` | Add session replay and audit tooling based on turns, provider traces, memory events, and runtime status events. | planned | 🔹 | — | — |
| `RUN-21` | Add richer error handling and recovery policies across model calls, tool invocation, plugin initialization, native-client adapters, and realtime media streams. | planned | 🔹 | — | — |
| `RUN-22` | Add version control and compatibility checks for each plugin package, provider integration, config schema, and runtime protocol. | planned | 🔹 | — | Related: CFG-02 (v0.7.0) |
| `RUN-23` | Optimize latency across the voice pipeline, provider calls, tool invocation, memory retrieval, RAG, MCP, status feedback, and native-client adapters, starting with streaming transcription, synthesis from the first short sentence, pre-established provider connections and early recall embedding; Doctor measures the current voice stages (v0.6.9). | planned | 🔹 | — | Related: VOI-02 (v0.7.1) |

## Vision

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `VIS-08` | Improve visual frame sampling policy based on interaction state, user speech, motion, camera activity, and model demand. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `VIS-09` | Add user-facing visual grounding behavior, such as explicitly stating when the assistant can or cannot see the current camera frame. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `VIS-10` | Add screen sharing visual input support for debugging, document reading, and workflow assistance. | planned | 🔹 | — | — |
| `VIS-11` | Add multi-user visual scene understanding, including face tracking, active speaker alignment, and per-user context routing. | planned | 🔹 | — | Related: PER-34 (v0.7.2) |
| `VIS-12` | Expand visual-history retrieval with object, event, identity, time-range, screenshot, and whiteboard search. | planned | 🔹 | — | — |
| `VIS-13` | Add visual privacy controls, allowing users to enable, disable, inspect, or discard visual context per session. | planned | 🔹 | — | — |
| `VIS-14` | Add multimodal evaluation for visual grounding accuracy, latency, and hallucination resistance. | planned | 🔹 | — | — |

## Status

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `STS-07` | Add structured status trace logs showing whether an event was emitted, blocked by policy, rendered, delivered, skipped by sink, or interrupted. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `STS-08` | Make `TOOL_END` useful for UI action timelines while keeping it silent for text/voice by default. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `STS-09` | Add weighted status templates so common phrases appear more often while preserving variation. | planned | 🔹 | — | — |
| `STS-10` | Add template variables for safe metadata such as `url_count`, `tool_count`, `document_count`, and `data_source`. | planned | 🔹 | — | — |
| `STS-11` | Add per-user status verbosity preferences, such as quiet, normal, and verbose modes. | planned | 🔹 | — | — |
| `STS-12` | Add status timeline support for frontend UI, including thinking, searching, reading, tool execution, and result organization. | planned | 🔹 | — | — |
| `STS-13` | Add tool progress events for long-running DeepResearch, RAG indexing, and MCP parallel tool execution. | planned | 🔹 | — | — |
| `STS-14` | Add turn-level status metrics such as first-status latency, first-answer latency, tool count, status count, and interruption count. | planned | 🔹 | — | — |

## Interaction Router

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTR-15` | Improve Semantic Addressing accuracy, latency, quantization efficiency, and multi-speaker robustness with stronger local models and task-specific training. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `RTR-16` | Add concrete visual addressing signals such as gaze, face orientation, gesture, and visual attention on top of the existing visual evidence interface. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `RTR-17` | Add visual-only proactive turn producers for help requests, unusual events, and environment-driven interaction. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `RTR-18` | Extend multimodal routing to richer multi-user, shared-microphone, overlapping-speech, and group-conversation scenarios. | planned | 🔹 | — | Related: RTR-22 (v0.7.2) |
| `RTR-19` | Route committed interaction into answer, clarify, tool workflow, status-only, or other behavior paths using higher-level intention and Behavior policy. | planned | 🔹 | — | — |
| `RTR-20` | Select early status feedback based on user intention, task type, interaction mode, and expected latency. | planned | 🔹 | — | — |

## Character

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CHR-02` | Improve avatar synchronization between voice output, Live2D motion, facial expression, and conversation state. | planned | 🔹 | — | — |
| `CHR-03` | Connect status events to avatar animation states, such as thinking, searching, listening, speaking, and error recovery. | planned | 🔹 | — | — |
| `CHR-04` | Add persona-aware avatar expression control based on emotion, conversation topic, and user relationship. | planned | 🔹 | — | — |

## Memory

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MEM-20` | Improve ENV memory retrieval with object-, event-, identity-, location-, and time-aware visual-history queries. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `MEM-21` | Refine ENV graph-node extraction so only concrete observed entities become graph anchors. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `MEM-22` | Expand processor-owned Memory with independently usable graph/temporal retrieval capabilities and richer media/source references. | planned | 🔹 | — | Related: MEM-35 (v0.7.2); also carries the media-history part of the earlier v0.7.2 plan |
| `MEM-23` | Add `node_merge` for graph node canonicalization, including alias conflict handling, duplicate node merging, scoped-local-to-canonical mapping, and optional VDB reindexing. | planned | 🔹 | — | — |
| `MEM-24` | Add cross-window event consolidation and duplicate suppression for long-running sessions. | planned | 🔹 | — | — |
| `MEM-25` | Allow users to actively query, recall, correct, or delete specific memories on demand. | planned | 🔹 | — | — |
| `MEM-26` | Add multi-user memory isolation when multiple users are interacting in the same session. | planned | 🔹 | — | Related: MEM-32, MEM-36 (v0.7.2) |
| `MEM-27` | Extend event-driven memory triggers beyond current periodic/user-turn ENV updates to reflection, planning, behavior adaptation, and status-aware interaction events. | planned | 🔹 | — | — |
| `MEM-28` | Add omni-memory updates from text, voice, images, video, tools, files, and external workspaces. | planned | 🔹 | — | Related: MEM-31 (v0.7.2) |
| `MEM-29` | Expand graph-aware retrieval to richer relationships, temporal events, aliases, and long-term user goals. | planned | 🔹 | — | — |
| `MEM-30` | Add memory confidence, source attribution, and conflict resolution. | planned | 🔹 | — | Related: MEM-32, MEM-35 (v0.7.2) |

## Persona

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `PER-21` | Support persona visualization interface for profile inspection and correction. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round. Related: PER-36 (v0.7.2) |
| `PER-22` | Add multi-user profile management for concurrent interactions. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `PER-23` | Add real-time profile retrieval and profile switching during active conversation. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `PER-24` | Add shared user identity and explicit identity linking across AlphaAvatar Web, App, and OS clients. | planned | 🔹 | — | — |
| `PER-25` | Add user-confirmed identity merge and identity conflict resolution. | planned | 🔹 | — | Related: PER-35 (v0.7.2) |
| `PER-26` | Add persona privacy controls, allowing users to inspect, edit, export, or delete profile fields. | planned | 🔹 | — | — |
| `PER-27` | Add event triggers for profile updates, reflection cycles, and planning refresh. | planned | 🔹 | — | — |
| `PER-28` | Add multi-user face tracking, active speaker alignment, and per-user visual context routing. | planned | 🔹 | — | Related: PER-34 (v0.7.2) |

## Reflection

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RFL-02` | Add offline reflection cycles after session exit. | planned | 🔹 | — | Covered in v0.8.0 by EXE-07 and RFL-06, where a session exit or an Episode end only makes a Dream eligible |
| `RFL-03` | Add online lightweight reflection during long sessions. | planned | 🔹 | — | — |
| `RFL-04` | Feed reflection results into memory, behavior, and planning plugins. | planned | 🔹 | — | v0.8.0 defines the interfaces (RFL-07); behavior and planning plugins do not exist yet |

## Planning

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `PLN-01` | Build Planning Plugin Alpha based on memory, persona, reflection, reminders, and external tool results. | planned | 🔸 | — | — |
| `PLN-02` | Add short-term task tracking for ongoing user requests. | planned | 🔹 | — | — |
| `PLN-03` | Add long-term goal tracking based on user memory and profile. | planned | 🔹 | — | — |
| `PLN-04` | Integrate planning outputs with Notion, Calendar, Todoist, or other task systems. | planned | 🔹 | — | — |

## Behavior

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `BHV-01` | Build Behavior Plugin Alpha for response style, workflow selection, tool-use policy, and proactive assistance rules. | planned | 🔸 | — | — |
| `BHV-02` | Add global behavior rules and turn-level behavior rules. | planned | 🔹 | — | — |
| `BHV-03` | Add user-configurable behavior preferences. | planned | 🔹 | — | — |
| `BHV-04` | Add safe fallback behavior when tools fail or runtime context is incomplete. | planned | 🔹 | — | — |

## World Sandbox

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `SBX-01` | **World Sandbox** — Interact with external virtual environments, code sandboxes, simulated worlds, or apps. | planned | — | — | Earlier a Plan Overview row |

## DeepResearch

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `DRS-03` | Add richer `TOOL_PROGRESS` updates during long research workflows, such as searching, extracting, reading, and synthesizing. | planned | 🔹 | — | Candidate scope for DRS-07 (v0.7.1) |
| `DRS-04` | Retrieve all accessible webpage links under a specified webpage and store them in a specific folder for RAG indexing. | planned | 🔹 | — | Candidate scope for DRS-07 (v0.7.1) |
| `DRS-05` | Add automatic summary metadata for downloaded pages, PDFs, and search results so memory and RAG can reference them later. | planned | 🔹 | — | Candidate scope for DRS-07 (v0.7.1) |
| `DRS-06` | Make DeepResearch outputs identity-aware through `UserPath`, so downloaded artifacts are stored in the correct user workspace. | planned | 🔹 | — | Candidate scope for DRS-07 (v0.7.1) |

## RAG

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RAG-07` | Add robust temp-to-real RAG migration policy after identity resolution. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round. Identity rebinding no longer moves stored data (KD-10); revisit with PER-35. Candidate scope for RAG-13 |
| `RAG-08` | Add richer `TOOL_PROGRESS` updates during indexing, such as parsing, chunking, embedding, saving, and indexing completion. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round. Candidate scope for RAG-13 (v0.7.1) |
| `RAG-09` | Allow folder indexing and workspace-scoped retrieval across different data sources. | planned | 🔹 | — | Candidate scope for RAG-13 or FIL-01 (v0.7.1) |
| `RAG-10` | Add structured metadata for different data sources, including directories, source type, creation time, and user ownership. | planned | 🔹 | — | Candidate scope for RAG-13 or FIL-01 (v0.7.1) |
| `RAG-11` | Add RAG result reranking and answer synthesis across current user RAG, temporary session RAG, and global knowledge. | planned | 🔹 | — | Candidate scope for RAG-13 (v0.7.1) |
| `RAG-12` | Allow AlphaAvatar to index and retrieve pre-written Skills for more efficient command execution. | planned | 🔹 | — | Candidate scope for RAG-13 (v0.7.1) |

## MCP

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MCP-11` | Integrate Notion MCP. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round. Candidate scope for MCP-15 (v0.7.1) |
| `MCP-12` | Add richer `TOOL_PROGRESS` updates during parallel MCP execution, including tool count, completed count, failed count, and slow tool detection. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round. Candidate scope for MCP-15 (v0.7.1) |
| `MCP-13` | Support global MCP + user-level MCP routing for OAuth-based tools such as Gmail, Calendar, Todoist, and Notion. | planned | 🔹 | — | Candidate scope for MCP-15 (v0.7.1) |
| `MCP-14` | Add MCP permission model for user-scoped tools and external account authorization. | planned | 🔹 | — | Candidate scope for MCP-15 (v0.7.1) |

## Web client

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `WEB-04` | Add user-facing persona and memory inspection panels. | in-progress | 🔸 | — | Status carried over from the earlier Roadmap; actual progress not re-checked this round |
| `WEB-05` | Add upload UI for documents, folders, images, and URLs. | planned | 🔹 | — | — |
| `WEB-06` | Add screen sharing and visual grounding support. | planned | 🔹 | — | — |
| `WEB-07` | Add demo session debugging panel for room metadata, participant metadata, agent status, and tool status. | planned | 🔹 | — | Related: WEB-09 (v0.7.0) |
| `WEB-08` | Add user login and persistent identity binding. | planned | 🔹 | — | — |

## Documentation

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `DOC-03` | **Agents for docs and assets** — Use an agent to manage documentation and draw assets for AlphaAvatar-docs. | in-progress | — | — | A design agent is finishing the docs site design (2026-11) |

## Quality and process

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `QA-06` | **`alphaavatar test` entry point** — Whether to offer `alphaavatar test` for scenarios and benchmarks. | proposed | — | — | v0.6.9 left this undecided; [cli/test.md](../../cli/test.md) describes a proposal |
| `QA-07` | **Working with coding agents** — A way of working with agents that keeps construction visible and fast: rigorous, reproducible and explainable work; detailed logs, decisions, states and experiments; conclusions with evidence, no unfounded inference; failures analysed; validation gates; reflection summaries. | proposed | — | — | — |

## Architecture direction

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `ARCH-01` | **One runtime across devices** — Not a server edition plus a reduced phone edition: one AlphaAvatar runtime negotiates its capabilities from device resources, network and available accelerators. It can run on the device alone, connect to a server for stronger models, and connect several devices that share capabilities. | proposed | — | — | Includes multi-device self-hosting |
| `ARCH-02` | **Runtime state visible to the model** — Runtime state that users can see should in principle be visible to the model as well. | proposed | — | — | — |
