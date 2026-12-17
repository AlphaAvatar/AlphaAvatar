# AlphaAvatar Roadmap

This directory is the single maintained source of the AlphaAvatar Roadmap: what has been
delivered, what is in development and what is planned, by version. This file is its overview; each
milestone has a directory of its own, linked from the [Timeline](#timeline), with the milestone's
details, items and planning notes. [README-zh.md](README-zh.md) is the Chinese version and is kept
in step with it, as is each milestone's `README-zh.md` with its `README.md`. The docs site renders
its Roadmap page from these files; agents read them directly. What a version actually shipped is in its
[release notes](../releases/), and how the system works today is in the technical documents, such as
the [identifier reference](../identifiers-zh.md); this Roadmap links to them and does not replace them.

## Goal

> **Build a universal multimodal personal assistant** capable of recognizing users through streaming voice, text, image, and video input.

> It should possess **self-memory**, **persona awareness**, **autonomous reflection**, **planning ability**, **iterative self-evolution**, and **real-time interaction feedback**.

> The assistant will **seamlessly integrate** with mainstream external tools and personal workspaces to solve practical problems efficiently.

## Reading this Roadmap

- A **milestone** is a version, or one of two groups: `earlier` (delivered through v0.6.5) and
  `backlog` (not scheduled).
- An **item** has a stable ID, `<AREA>-<NN>`. Moving an item to another milestone moves its row;
  its ID stays. IDs are never reused. [Areas](#areas) lists the area codes.
- Three things are recorded separately: an item's **status**, the **milestone** it targets, and
  the milestone's **release** state. Completed items in a version do not mean the version is
  released.
- Dates keep the precision they were recorded with: months for completed items, the GitHub
  Release publication day (UTC) for releases. `—` means none.
- Planning notes, at the end of a milestone's file, are proposals recorded with the plan: not
  current behavior and not public contracts; the current contracts are in the technical documents
  they link to.

| Item status | Meaning |
| --- | --- |
| `proposed` | Listed, but whether or how it is done is undecided. |
| `planned` | Accepted for its milestone; not started. |
| `in-progress` | Work has started; the notes say where, or that the status is carried over from the earlier Roadmap without re-checking. |
| `implemented` | In the source, with validation still incomplete. |
| `done` | Implemented and validated; for a released milestone, shipped in that release. |

| Release state | Meaning |
| --- | --- |
| `released` | Tagged and published as a GitHub Release, with release notes. |
| `in-development` | A development branch exists; not released. |
| `planned` | Not started. |
| `unscheduled` | Not assigned to a version. |

**Priority** keeps the marks the earlier Roadmap gave its TODO items, `🔸` and `🔹`, as they were
recorded, including for items since moved to a version. That Roadmap did not define them, so they
are not translated into levels. `—` means the item had no mark.

## Timeline

### Upcoming

| Milestone | Version | Theme | Release | Released | Release notes |
| --- | --- | --- | --- | --- | --- |
| [`v0.7.0`](v0.7.0/README.md) | v0.7.0 | Configuration and versions, new Web/App UI, guided setup, docs and Roadmap, Demo stability | in-development | — | Branch `dev/v0.7.0` |
| [`v0.7.1`](v0.7.1/README.md) | v0.7.1 | Tool-layer plugins | planned | — | — |
| [`v0.7.2`](v0.7.2/README.md) | v0.7.2 | Perception plugins and multi-person recognition | planned | — | — |
| [`v0.7.3`](v0.7.3/README.md) | v0.7.3 | WebRTC backend | planned | — | — |
| [`v0.8.0`](v0.8.0/README.md) | v0.8.0 | Avatar execution independent of interaction connections | planned | — | — |
| [`v0.8.1`](v0.8.1/README.md) | v0.8.1 | Configuration initialization; remaining scope open | planned | — | — |

### Released

| Milestone | Version | Theme | Release | Released | Release notes |
| --- | --- | --- | --- | --- | --- |
| [`v0.6.9`](v0.6.9/README.md) | v0.6.9 | Voice reliability, participant ownership and standalone installation | released | 2026-11-25 | [v0.6.9](../releases/v0.6.9.md) |
| [`v0.6.8`](v0.6.8/README.md) | v0.6.8 | Native Host, runtime capabilities and realtime voice | released | 2026-10-22 | [v0.6.8](../releases/v0.6.8.md) |
| [`v0.6.7`](v0.6.7/README.md) | v0.6.7 | Native turn taking, Semantic Addressing and full-duplex interruption | released | 2026-09-05 | [v0.6.7](../releases/v0.6.7.md) |
| [`v0.6.6`](v0.6.6/README.md) | v0.6.6 | Unified timing, multimodal alignment and capability awareness | released | 2026-08-17 | [v0.6.6](../releases/v0.6.6.md) |

### Earlier history

| Milestone | Version | Theme | Release | Released | Release notes |
| --- | --- | --- | --- | --- | --- |
| [`earlier`](earlier/README.md) | v0.1.0–v0.6.5 | Foundations through v0.6.5 | released | 2025-11-13 – 2026-07-25 | Per-item versions not verified |

### Long-term

| Milestone | Version | Theme | Release | Released | Release notes |
| --- | --- | --- | --- | --- | --- |
| [`backlog`](backlog/README.md) | — | Long-term, unscheduled | unscheduled | — | — |

## Areas

| Code | Area | Scope |
| --- | --- | --- |
| `CORE` | Core runtime contracts | Transport-independent media, perception, time, Turn and output contracts in `avatar-core`. |
| `RTC` | RTC | Transport adapters that consume Core contracts; LiveKit is the implemented backend. |
| `AGT` | Agent foundations | Sessions, participants, identity and time foundations of the Agent runtime. |
| `CTX` | Prompt and context | Query preparation, model input, history and prompt rendering. |
| `RUN` | Runtime and Host | Runtime composition, inference runners, the native Host, packaging and diagnostics. |
| `VIS` | Vision | Visual input selection, grounding and visual history. |
| `STS` | Status | Readiness, model/tool activity and delivery feedback. |
| `RTR` | Interaction Router | Owns realtime speech routing, Semantic Addressing, conversation focus, multimodal turn taking, interruption, speech synthesis, transcript synchronization, and transport-independent interaction decisions. |
| `CHR` | Character | Virtual character presentation. |
| `MEM` | Memory | Conversation, tool and environment memory, storage and retrieval. |
| `PER` | Persona | User profiles, speaker and face recognition, identity continuity. |
| `RFL` | Reflection | Generates metacognitive insights from memory, persona, tool usage, failures, and interaction history. |
| `PLN` | Planning | Generates short-term tasks, long-term plans, reminders, and follow-up actions from memory, reflection, and tool results. |
| `BHV` | Behavior | Controls response style, workflow selection, tool-use policy, and proactive assistance rules. |
| `SBX` | World Sandbox | Enables AlphaAvatar to interact with external virtual environments, code sandboxes, simulated worlds, or apps. |
| `DRS` | DeepResearch | Web research tool plugin. |
| `RAG` | RAG | Document indexing and retrieval tool plugin. |
| `FIL` | Files | A planned files capability; its relation to RAG is open. |
| `MCP` | MCP | MCP server tools: discovery, retrieval and invocation. |
| `AGX` | External agents | Other agents attached to AlphaAvatar as sub-agents. |
| `WEB` | Web client | AlphaAvatar-web and the browser demo. |
| `APP` | App | The `avatar-app` client. |
| `UI` | Product UI | Visual and interaction design shared by Web and App. |
| `CFG` | Configuration and versions | Configuration experience, validation and version management. |
| `DOC` | Documentation | Repository documentation, the docs site and this Roadmap. |
| `OPS` | Deployment and operations | Demo deployment, health, updates and recovery. |
| `QA` | Quality and process | Agent-assisted review and testing, and development principles. |
| `VOI` | Voice providers | Speech recognition, synthesis and embedding providers. |
| `EXE` | Execution lifecycle | Avatar execution independent of interaction connections. |
| `ARCH` | Architecture direction | Cross-cutting principles not yet scheduled. |
| `GEN` | General | Work not tied to one area. |

## Format

For tools that read these files, such as the docs site.

- This file is the overview. Each milestone is one file beside it, `<milestone>/README.md`
  (Chinese: `<milestone>/README-zh.md`); milestones are versions (`vX.Y.Z`), `earlier` and
  `backlog`.
- The [Timeline](#timeline) lists the milestones in groups: under each `###` group heading, a table
  with the header `| Milestone | Version | Theme | Release | Released | Release notes |` (Chinese:
  `| 里程碑 | 版本 | 主题 | 发布 | 发布日期 | Release 文档 |`). A milestone cell links to the
  milestone's file in the same language.
- A milestone's file starts with its `#` heading. Bullets before its first table are details:
  release, order, acceptance path, open questions.
- A milestone's `**Summary:**` bullet (Chinese: `**摘要**：`), right after its release bullet,
  says in at most 240 characters (Chinese: 120) what the milestone is about; the docs site
  shows it on the milestone's card. Both languages give one for the same milestones.
- Item tables have the header `| ID | Item | Status | Priority | Date | Notes |` (Chinese:
  `| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |`), in milestone files only; a row belongs to the
  milestone of its file. `##` area headings only group rows.
- Priority is `🔸`, `🔹` or `—`.
- Status and release values are those in [Reading this Roadmap](#reading-this-roadmap), in
  English in both languages. Dates are `YYYY-MM`, `YYYY-MM-DD`, a range of two days, or `—`.
- Planning notes follow a milestone's item tables, each an `<a id="pn-…"></a>` anchor and a `##`
  heading. They are proposals, not current behavior.
- An `<a id>` anchor names one place in the whole Roadmap.
- Release notes are separate documents, one per version; the Roadmap links to them and the
  list of releases does not replace it.
- Both language versions hold the same milestones, item IDs, statuses, priorities and dates, and
  a milestone's two files have the same headings in the same levels.
- For a released version, the Timeline's release notes link points to a release notes entry of
  that version in [manifest.yaml](../manifest.yaml), whose `release.tag` and `release.published`
  match the Timeline's version and date. Translations of one version's release notes share the
  tag and date. A Roadmap links the release notes in its own language when they exist, otherwise
  those in an existing language. `earlier` summarizes several versions; unreleased milestones
  have no date or release notes.
- `scripts/docs/check_docs.py` checks these rules.
