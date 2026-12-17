# v0.6.6 · Unified timing, multimodal alignment and capability awareness

- **Release:** released · 2026-08-17 · [v0.6.6](../../releases/v0.6.6.md)
- **Summary:** Unified timing aligns input across modalities, the Avatar's prompt says what it can do, ENV Memory takes audio, and the Qdrant and LanceDB stores behave the same.
- **Version plan, as recorded, and its items:**
  - Fix related bugs → GEN-01
  - Temporal alignment and prompt improvements → CORE-06, CTX-06, CTX-07
  - ENV Memory takes audio and adapts its update boundaries → MEM-12, MEM-13
  - Memory Qdrant and LanceDB behave the same → MEM-14
  - Internal capability descriptions in the Avatar prompt, so it knows what it can do → CTX-08, RUN-08, PER-15
  - Core stream buffers were too short and forgot early input → CORE-07
  - Session storage grouped by creation date → AGT-10
  - Stream and observation kinds as enums and schemas in `avatar-core` → CORE-08

## Core runtime contracts

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CORE-06` | **Unified Temporal Runtime** — Added `RuntimeClock`, `RuntimeTime`, `RuntimeTimeRange`, ordered perception events, source-state tracking, immutable perception cutoffs, and shared multimodal temporal alignment. | done | — | 2026-08 | Notes: time-aligned multimodal runtime |
| `CORE-07` | **Time-based Perception Retention** — Replaced modality-owned fixed stream sizes with configurable retention derived from producer cadence, retention horizon, and safety headroom. | done | — | 2026-08 | Notes: reworked perception stream retention |
| `CORE-08` | **Typed Perception Contracts v2** — Stream, observation, event, and media-source kinds now use explicit enums and schemas across the perception runtime. | done | — | 2026-08 | Notes: schema-ized and enum-ized perception contracts |
| `CORE-09` | **Transport-independent Output Runtime** — Added AlphaAvatar-owned output streams, output timelines, delivery state, interruption semantics, and playback-aware output tracking. | done | — | 2026-08 | Notes: transport-independent `OutputRuntime` |

## Agent foundations

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `AGT-08` | Added explicit separation between participant transport identity, session-scoped participant ID, temporary user identity, and Persona-resolved user identity. | done | — | 2026-08 | Notes: participant transport identity separated from logical user identity |
| `AGT-09` | Added application-, participant-, and runtime-time separation so persistence, user timezone context, and realtime temporal alignment use independent time semantics. | done | — | 2026-08 | Notes: runtime, application and participant time separated |
| `AGT-10` | Added creation-date session storage using `sessions/YYYY-MM-DD/<session_id>/` while keeping the session creation date immutable across long-running sessions. | done | — | 2026-08 | Notes: sessions grouped by creation date |

## Prompt and context

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CTX-06` | **Provider-neutral Model Input** — Added AlphaAvatar-owned text, image, audio, temporal, function-call, and function-output model input structures with input-type-specific renderers and provider-boundary conversion. | done | — | 2026-08 | Notes: provider-neutral model input and prompt pipeline |
| `CTX-07` | **Structured Temporal Input Context** — Current multimodal input is rendered as a time-aligned structured timeline containing speech, visual evidence, source-state transitions, pauses, perception gaps, and direct inputs. | done | — | 2026-08 | Notes: structured `alphaavatar_input` timeline |
| `CTX-08` | **Runtime Capability Awareness** — Added typed internal capability metadata for Memory and Persona and injects currently enabled capabilities into the stable Avatar system prompt. | done | — | 2026-08 | Notes: internal runtime capability descriptions |
| `CTX-09` | **Participant-scoped Time Context** — Runtime context can represent independent current-time and timezone views for multiple participants without coupling persistence timestamps to user-facing time. | done | — | 2026-08 | Notes: participant-scoped current-time snapshots |

## Runtime and Host

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RUN-06` | **Immutable Turn Snapshots** — Added turn-scoped immutable perception snapshots so retries and tool follow-ups reuse the original input boundary instead of observing later realtime state. | done | — | 2026-08 | Notes: immutable turn snapshots |
| `RUN-07` | **Staged Concurrent Lifecycle** — Runtime plugins now start and stop in dependency-safe stages, execute independent lifecycle work concurrently, roll back failed startup, and stop producers before consumers. | done | — | 2026-08 | Notes: staged concurrent runtime lifecycle |
| `RUN-08` | **Runtime Capability Metadata** — Added reusable capability contracts that allow internal runtime components to expose model-facing semantic capabilities independently of concrete plugin implementations. | done | — | 2026-08 | Notes: `AvatarCapability` metadata |

## Vision

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `VIS-06` | **Stateless Visual Selection** — Removed the stateful Sampled Frame Vision runtime and replaced it with pure `VisualFrameSelector` selection over immutable aligned perception. | done | — | 2026-08 | Notes: `VisualFrameSelector` |
| `VIS-07` | **Temporal Visual Grounding** — Visual evidence now preserves temporal slices and authoritative start/end source state so historical frames cannot be mistaken for a currently active camera or screen. | done | — | 2026-08 | Notes: start and end source states retained |

## Interaction Router

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTR-04` | **Output Processing Runtime** — Extended the Router into speech synthesis and playback-aware transcript synchronization while preserving transport-independent cancellation and output ordering. | done | — | 2026-08 | Notes: speech synthesis and transcript synchronization in output routing |

## Memory

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MEM-12` | **Audiovisual ENV Memory** — ENV Memory now combines sampled visual observations with continuous raw environmental audio while excluding speech-derived and direct-user input streams from environment evidence. | done | — | 2026-08 | Notes: audiovisual ENV Memory |
| `MEM-13` | **Adaptive ENV Memory Scheduling** — Periodic ENV updates defer boundaries during active speech, commit at complete speech boundaries when possible, and enforce a bounded maximum defer duration. | done | — | 2026-08 | Notes: speech-aware ENV boundaries with a maximum defer |
| `MEM-14` | **Memory VDB Backend Parity** — Unified LanceDB and Qdrant Memory runner behavior and persistence contracts. | done | — | 2026-08 | Not itemized in the notes. The version plan lists it under v0.6.6; the Qdrant runner changed between the v0.6.5 and v0.6.6 tags |
| `MEM-15` | **Structured Memory Timestamps** — Memory items now persist structured `created_at` timestamps instead of user-facing session-time strings, enabling reliable ordering across sessions and timezones. | done | — | 2026-08 | Notes: structured timestamps |

## Persona

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `PER-14` | **Structured Persona Time Semantics** — Persona runtime state and profile fields now keep structured login/update datetimes while user-facing rendering converts them into each participant's current timezone. | done | — | 2026-08 | Notes: structured login and update datetimes |
| `PER-15` | **Persona Capability Metadata** — Profile, speaker-recognition, and face-recognition capabilities are declared at the abstract component level and automatically exposed to the Avatar system prompt. | done | — | 2026-08 | Notes: Persona capabilities |
| `PER-16` | **Participant-aware Identity Foundation** — Persona identity resolution updates resolved user identity while preserving stable participant identity and shared runtime references. | done | — | 2026-08 | Notes: participant identity separated from user identity |

## General

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `GEN-01` | **v0.6.6 bug fixes** — Fixes delivered with v0.6.6, not itemized. | done | — | — | From the version plan; not itemized in the notes |
