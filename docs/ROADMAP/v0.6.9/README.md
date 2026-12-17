# v0.6.9 · Voice reliability, participant ownership and standalone installation

- **Release:** released · 2026-11-25 · [v0.6.9](../../releases/v0.6.9.md)
- **Summary:** Reliable speech timing and turn taking, participants and their data owned per person, and a standalone Linux package with setup, upgrade, cleanup and Doctor.
- **Order:** speech timing and association evidence → configuration service and CLI → runner parallelism and stress validation → installation, upgrade, cleanup and Doctor.
- **Acceptance path:** clean Linux install → interactive CLI configuration → Doctor run and exported report → start, a real LiveKit call and a normal stop (accepted by the maintainer) → upgrade between two v0.6.9 builds → the current environment stays usable when preparation fails → safe cleanup of old environments.
- **Setup flow:** capabilities → provider and model → credentials → summary and install confirmation → install dependencies, check, enable the bundle → result and next steps.
- **Version plan, as recorded, and its items:**
  - Speech terminal states, cancellation and late results; speech timing and association evidence; TTS speech rate → RTR-14, VOI-01
  - Memory: a failed batch no longer overwrites newer batches; passive recall supplies clues for later active recall → MEM-18
  - User resolution and data ownership for one or several people; `ParticipantRuntime`; `SessionRuntime` in Core; workspace paths in Agents, application paths in Host; unified IDs and docs → AGT-11, AGT-16, AGT-17
  - Persona recognizes several faces and speakers; perceived entities, session participants and durable users associated one way → PER-20
  - Runner inputs configured explicitly, without globals → RUN-15
  - Configurable runner parallelism with multi-voice, queue-pressure and cancellation tests and metrics → RUN-15, RUN-29
  - Voice capability hints for the Agent; Context plugin structure and prompt rendering → CTX-18
  - Turn taking and addressing accumulate uncommitted input up to the committed Turn, not per segment or speaker; three labels; explicit HOLD, uncertainty timeouts and notices → RTR-13
  - Memory identity binding and retrieval fixes → MEM-18
  - New speaker-vector model, short-segment handling, speaker and face vector updates and storage, per-model voiceprints, matching, tracking and cache de-duplication → PER-20
  - Simpler logic; identity strings and ID contracts unified; architecture and identifier docs → AGT-17
  - Standalone `alphaavatar` CLI and Linux package → RUN-17
  - Host configuration service, profiles and bundles, interactive Setup and credential storage → RUN-16
  - Transactional upgrade and separate cleanup → RUN-17
  - Doctor checks and reports → RUN-18
  - Agent-based development review and regression, with the deterministic tests needed → QA-01
  - Stress tests extended to long runs, cancellation, queue backlog and varied voice input; whether to offer `alphaavatar test` decided separately → RUN-29, QA-06

## Agent foundations

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `AGT-11` | Added `ParticipantRuntime`, which reads a Turn's participants from its input whenever they are needed and keeps settled speech and face associations for the whole session; private Memory and Persona reads use the accepted identity. | done | — | 2026-11 | Notes: Participants, Identity and Persona |
| `AGT-16` | **Session and path ownership** — `SessionRuntime` moved to Core; Avatar workspace paths owned by Agents, application and platform paths by Host. | done | — | — | Not itemized in the notes; present at the v0.6.9 tag and absent at v0.6.8 |
| `AGT-17` | **Identifier contracts** — Identity strings and ID contracts unified and documented in the identifier reference. | done | — | — | Not itemized in the notes; [identifiers-zh.md](../../identifiers-zh.md) first appears at the v0.6.9 tag |

## Prompt and context

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CTX-18` | **Voice hints and Context structure** — Voice hints for the Agent; Context plugin structure and prompt rendering. | done | — | — | Not itemized in the notes; between the v0.6.8 and v0.6.9 tags the Context plugin gained model guidance for `<speech>`, `<unavailable_speech>` and speech and uncertainty notices |

## Runtime and Host

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RUN-15` | **Configurable Runner Workers** — Runners take explicit launch inputs; replicable runners (Silero VAD, Smart Turn v3) run several worker processes, with bounded per-method queues, separate deadlines, bounded restarts without replay and per-method health metrics. | done | — | 2026-11 | Notes: Inference Runners, Parallelism and Metrics |
| `RUN-16` | **Bundles, Profiles and Credentials** — Commented profiles from complete templates, `config init` and `config check`, interactive and unattended Setup, and stored credentials kept apart from configuration. | done | — | 2026-11 | Notes: Configuration, Credentials and Interactive Setup |
| `RUN-17` | **Linux Package, Upgrade and Cleanup** — A Linux x86_64 package with its own CPython 3.13, an installer that sets PATH and offers Setup, transactional forward upgrade (no rollback or downgrade) and cleanup of unused builds. | done | — | 2026-11 | Notes: Standalone CLI, Linux Package, Upgrade and Cleanup |
| `RUN-18` | **Doctor Diagnosis and Metrics** — Static checks and an authorized runtime diagnosis on fixed speech and image samples, with lost-sentence attribution, stage latency, runner queue figures and credential-free text/JSON reports. | done | — | 2026-11 | Notes: Doctor and CLI Display |
| `RUN-29` | **Stress and soak validation** — Long-running, cancellation, queue backlog and multi-voice stress tests on model-free stand-in runners. | done | — | — | Notes: Validation (synthetic stress and soak tests) |

## Interaction Router

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTR-13` | **Utterance Input Window** — One open input window across pauses, anonymous segments and speaker labels; explicit HOLD reasons, bounded uncertainty waits with notices, and progress only on committed Turns. | done | — | 2026-11 | Notes: Turn Taking and Addressing Across an Utterance |
| `RTR-14` | **Transcript Terminal States and Deadlines** — One terminal state per STT segment; a late final joins its Turn until a hard deadline, after which the Turn commits with a notice; a bounded segment-to-Turn correlation trace. | done | — | 2026-11 | Notes: Speech Transcription States, Late Results and Correlation |

## Memory

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MEM-18` | **Owner-based Retrieval and Batch Ownership** — Retrieval reads memories by type and owners; mixed batches keep their verified owners; a failed ENV batch retries only its own range; passive retrieval is time-bounded. | done | — | 2026-11 | Notes: Memory Ownership, Recovery, Retrieval and Embedding Spaces |
| `MEM-19` | **Embedding-space Records** — Each text-vector store records the embedding model that made it; another model is refused when the Host opens the store, before anything changes. Setup checks ahead only existing local LanceDB records; Qdrant and the actual vector size are checked as the store opens. | done | — | 2026-11 | Notes: Memory Ownership, Recovery, Retrieval and Embedding Spaces |

## Persona

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `PER-20` | **CAM++ Speaker Vectors and Session Entities** — CAM++ zh-en ONNX speaker vectors, one voice or face entity per session across sources, nearest-first multi-face association, short-speech carry-over and weighted stored-vector updates. | done | — | 2026-11 | Notes: Participants, Identity and Persona |

## Quality and process

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `QA-01` | **Agent-assisted review and regression** — Development review and regression with coding agents, with the deterministic tests they need. | done | — | — | Work records under `docs/agent-logs/` |

## Voice providers

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `VOI-01` | **TTS speech rate** — Synthesized speech rate fixed. | done | — | — | Not itemized in the notes; between the v0.6.8 and v0.6.9 tags the OpenAI and Voice.ai TTS implementations gained a validated `speed` setting |
