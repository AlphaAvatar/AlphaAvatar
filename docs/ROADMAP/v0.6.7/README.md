# v0.6.7 · Native turn taking, Semantic Addressing and full-duplex interruption

- **Release:** released · 2026-09-05 · [v0.6.7](../../releases/v0.6.7.md)
- **Summary:** Native turn taking: multimodal reply decisions replace LiveKit's turn detection, with Semantic Addressing, conversation focus and full-duplex interruption.
- **Version plan, as recorded, and its items:**
  - Multimodal reply decisions; LiveKit turn detection removed → RTR-05, RTR-10, RUN-09
  - VAD processor in its own module → RTR-21
  - `interaction` renamed to `router` → RUN-10

## Core runtime contracts

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `CORE-10` | **Typed Perception Identity & Annotation Events** — Promoted annotations into ordered Perception Events and added typed source, source-generation, segment, entity, and transport-participant references for exact multimodal lineage. | done | — | 2026-09 | Notes: Perception Events and Typed Lineage |
| `CORE-11` | **Exact Decision-bound Perception Snapshots** — Added historical perception capture at an exact Perception Event sequence so committed turns cannot include observations arriving after the turn decision. | done | — | 2026-09 | Notes: Exact Turn Snapshots |

## Runtime and Host

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RUN-09` | **Native User-turn Authority** — Added annotation-driven AvatarTurnController, explicit Router COMMIT / INTERRUPT decisions, and exact immutable turn snapshots independent of LiveKit text turn detection. | done | — | 2026-09 | Notes: Multimodal Turn Taking |
| `RUN-10` | **Router Contract Separation** — Moved reusable interaction-routing contracts under alphaavatar.agents.router, separating public Router schemas and model interfaces from concrete plugin implementations. | done | — | 2026-09 | Notes: Router Architecture (`alphaavatar.agents.router`) |

## Interaction Router

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `RTR-05` | **Multimodal Turn-Taking Runtime** — Added revisioned speaker-scoped turn candidates, immutable evidence snapshots, Smart Turn speech completion assessment, deterministic turn policy, and explicit HOLD, COMMIT, PASSIVE, INTERRUPT, and CANCEL decisions. | done | — | 2026-09 | Notes: Multimodal Turn Taking |
| `RTR-06` | **Semantic Addressing** — Replaced acoustic invocation with transcript-based Semantic Addressing using Avatar identities, recent conversation context, and model-independent local inference contracts. | done | — | 2026-09 | Notes: Semantic Addressing |
| `RTR-07` | **Conversation Focus** — Added per-speaker conversation focus where explicit AVATAR / NON_AVATAR evidence updates focus and UNKNOWN preserves the existing state. | done | — | 2026-09 | Notes: Conversation Focus |
| `RTR-08` | **Addressing Fusion** — Added typed Semantic, Conversation Focus, Visual, and future explicit addressing evidence with conservative conflict resolution and evidence provenance. | done | — | 2026-09 | Notes: Addressing Fusion (What's New) |
| `RTR-09` | **Full-Duplex Turn Interruption** — Separated speech-start interruption from speech completion so Avatar output can stop immediately while addressing and final turn decisions continue asynchronously. | done | — | 2026-09 | Notes: Full-Duplex Interruption |
| `RTR-10` | **LiveKit Turn Detection Removal** — Removed LiveKit text turn detection and the legacy acoustic invocation path from AlphaAvatar-owned user-turn decisions. | done | — | 2026-09 | Notes: Removed |
| `RTR-21` | **Audio activity processor module** — VAD processing moved to its own Router processor module. | done | — | — | Notes: Router Architecture (`AudioActivityProcessor`) |

## Persona

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `PER-17` | **Speaker Model Packaging & Validation** — Migrated speaker-vector and speaker-attribute ONNX models into dedicated versioned Hugging Face repositories, corrected speaker-attribute preprocessing and gender-label ordering, and separated model caches by purpose. | done | — | 2026-09 | Notes: Persona Model Packaging |
