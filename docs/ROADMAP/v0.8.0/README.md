# v0.8.0 · Avatar execution independent of interaction connections

- **Release:** planned
- **Summary:** Avatar execution separate from interaction connections: Episodes, persistent and scheduled Contexts, pause and resume, wake and sleep, recovery, multi-device continuity, and Dream in a Reflection plugin with its own store.
- **Focus:** separate the lifecycle of an interaction connection from the Avatar's execution lifecycle.
- **Order:** execution separate from connections (EXE-01) → Episodes and Contexts (EXE-02, EXE-03, EXE-10, EXE-11, EXE-04) → background work, pause and resume (EXE-15, EXE-05, EXE-06) → Dream and Reflection (EXE-07, RFL-01, RFL-05 to RFL-09) → multi-device continuity (EXE-12 to EXE-14) → recovery (EXE-09).
- **Open:** whether data across devices goes beyond one authoritative store with remote access in this version (EXE-13).
- **Background:** see [execution lifecycle](#pn-execution-lifecycle) and [Reflection and Dream](#pn-reflection-dream) for what exists today and the proposed semantics.

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `EXE-01` | **Execution lifecycle separate from connections** — Give the Avatar an execution lifecycle independent of interaction connections. | planned | — | — | Perception and inference move from the session to the execution, which sessions attach to. See [execution lifecycle](#pn-execution-lifecycle). Related: RUN-19, RUN-28 |
| `EXE-02` | **Episode management** — Manage Episodes as the Avatar's active running periods. | planned | — | — | An Episode ends only when effective interaction has timed out, no accepted input is pending, and no work that must continue is short of a safe pause point. `episode_id` exists today without this lifecycle |
| `EXE-03` | **Persistent Context** — Contexts that persist across sessions and Episodes. | planned | — | — | A Context has a state of its own (running, waiting, paused, finished); a Context that exists is not necessarily running. `context_id` exists today; it does not persist work |
| `EXE-10` | **Continuing and deriving a Context** — Continuing an unfinished task keeps its `context_id` and links its execution to the next Episode; a task derived from another gets a new `context_id`, linked to its source. | planned | — | — | Linked by `parent_context_id` or another explicit source relation; the two are never both called inheriting a Context |
| `EXE-11` | **Scheduled Contexts** — A Context waiting for a timed trigger persists without keeping the current Episode open, and runs when its trigger fires. | planned | — | — | Related: EXE-06 |
| `EXE-04` | **Execution correlation and execution-level run_id** — Correlate executions across Contexts and Episodes; extend `run_id` to execution state, trace, retry and recovery. | planned | — | — | Each resumption is a new run linked to the one before. A run's link names the Episode it executed in, which may be none, as for a Dream run while the Avatar sleeps. `run_id` already identifies one Loop run; an earlier discussion placed this in 0.7.1 |
| `EXE-15` | **Background work in the runtime** — One mechanism for work outside interaction: priorities, budgets, preemption by new effective input at safe points, and each platform's execution windows. | planned | — | — | Scheduled Contexts and Dreams use it; their business logic and storage stay with their owners |
| `EXE-05` | **Pause and resume** — Pause and resume tasks. | planned | — | — | At safe pause points, with a checkpoint; Dreams yield at the same points (EXE-15) |
| `EXE-06` | **Basic wake and sleep** — Basic automatic wake and sleep. | planned | — | — | Host: sleep/wake is not implemented |
| `EXE-07` | **Dream** — Introduce `dream_id`: a configurable background activity, not bound one-to-one to an Episode, that can process several Episodes' material; new effective input takes priority, and a Dream pauses or is cancelled at a safe boundary. | planned | — | — | The Reflection plugin carries it (RFL-01). Running a Dream never creates an Episode. See [Reflection and Dream](#pn-reflection-dream). Related: RFL-02 |
| `RFL-01` | **Reflection plugin** — Introduce the Reflection plugin: the plugin that carries Dream, with a processing flow and a persistent store of its own. | planned | 🔸 | — | In the perception layer, `avatar-plugins/perception/avatar-plugins-reflection/`. Its configuration, providers, prompts, schemas, lifecycle, processing and storage stay in the plugin, which works with Memory, Persona and other modules through explicit interfaces; it may borrow the runtime's background work (EXE-15). Replaces the earlier rule that Dream output is saved only through Memory. Earlier backlog wording: Build Reflection Plugin Alpha for summarizing recent memories, tool results, failures, repeated user needs, and behavioral improvements |
| `RFL-05` | **Reflection store** — Reflection's own store: Dreams, references to their material, progress and checkpoints, results and their relations; queries by owner, and versioned migrations. | planned | — | — | Material is referenced with its version, not copied; results keep their evidence. Its location joins the Avatar workspace's path API |
| `RFL-06` | **Dream pipeline** — Triggers, material selection, staged execution with checkpoints, pausing and cancellation, and resumption. | planned | — | — | A node resumes a Dream only if it supports the Dream's store and checkpoint schemas; otherwise it hands the Dream to a compatible node, or the Dream is migrated explicitly first. A changed prompt or model redoes the affected stage as a separate decision. Writes carry `dream_id` keys, so a resumed Dream never writes twice |
| `RFL-07` | **Reflection interfaces** — Read Memory, Persona, Context and execution records through their owners' interfaces; propose changes to them through their owners' write paths; let Context and other modules read Reflection's results. | planned | — | — | Each module keeps its own data: what Memory accepts is Memory's; Reflection's results are Reflection's. Related: RFL-04 |
| `RFL-08` | **Reflection across devices** — One authoritative Reflection store per Avatar, owner checks on every read, and one owner at a time for a Dream resumed on another node. | planned | — | — | A lease with an epoch fences a stale owner; a node that cannot read a Dream's schemas hands it over rather than redoing it. Related: EXE-13, EXE-14 |
| `RFL-09` | **Dream on every platform** — A platform with a device runtime runs Dreams on the device; a client-only platform uses them through the runtime it connects to. Execution follows each platform's resource and lifecycle limits, with checkpoints, pausing, resuming and deferral. | planned | — | — | No platform is promised to stay resident in the background: a closed Web page or a suspended iOS app interrupts a Dream, which resumes later or is taken over by a compatible node. This does not put device runtimes in the first App batch. Related: EXE-15 |
| `EXE-12` | **Switching interaction devices** — A device detaches and another attaches to the same execution. While the original Episode is active, the new session joins it; once it has ended, a new Episode starts, and the Contexts keep their `context_id` with an execution link to it. | planned | — | — | Accepted for a quick switch (same Episode, no repeated Turn) and for reconnecting after the timeout (new Episode, same Contexts, resumed from their checkpoints); unplayed audio is never replayed. Moves no data and no execution ownership. Related: EXE-01, EXE-02 |
| `EXE-13` | **Persistent data across devices** — One Avatar's Memory, Persona, Reflection and Context data: one authoritative store, versioned access from other devices, and permissions. | planned | — | — | Separate from switching devices and from handing over execution; replication and offline merging are not part of it |
| `EXE-14` | **Handing over execution ownership** — Move a Context's or a Dream's execution from one node to another at a safe point, with one owner at a time. | planned | — | — | A checkpoint, a lease moved with a new epoch, and a new run linked to the last; a disconnection alone hands nothing over. Related: ARCH-01 |
| `EXE-08` | **Session start wait** — A new session should not keep the user waiting while it is created. | planned | — | — | Each dispatch now starts an execution process that assembles the session; Doctor reports it as `session_ready`. The LiveKit Agents room path in the original note was removed in v0.6.8 |
| `EXE-09` | **Recovery after shutdown** — Recover data after the Host stops. | planned | — | — | Persistent execution recovery is not implemented |
| `QA-05` | **Agent-assisted testing for v0.8.0** — Agent-based defect finding and testing. | planned | — | — | — |

<a id="pn-execution-lifecycle"></a>
## Execution lifecycle (EXE-01 to EXE-15, v0.8.0)

**Today** ([identifier reference](../../identifiers-zh.md), [Host README](../../../avatar-host/README.md)):

- `PerceptionRuntime` is session-scoped and its events carry `session_id`, so today's session
  covers both the interaction connection and the domain where perception and inference run.
  Separating them is the core of EXE-01.
- `avatar_id`, `session_id`, `episode_id`, `context_id` and `parent_context_id` exist. A
  `StateRuntime` gives each execution new `episode_id` and `context_id` values by default; Memory
  scopes reuse them. They do not make work durable or recoverable.
- `run_id` exists and identifies one Loop model/tool run. Host's `execution_id` identifies one
  hosted execution process. An earlier discussion proposed introducing an execution-level
  `run_id` in "0.7.1"; in this plan that is EXE-04, extending the existing field.
- No `dream_id` exists. `MemoryScopeKind.DREAM` is defined; nothing produces it.
- Host supports one attachment per execution; reattachment, persistent execution recovery and
  sleep/wake are not implemented.
- Each dispatch starts an execution process that assembles the session before it is ready
  (EXE-08). The LiveKit Agents room path the original note refers to was removed in v0.6.8.

**Proposed meanings** (not implemented):

| Identifier | Proposed meaning | Lifecycle boundary |
| --- | --- | --- |
| `avatar_id` | The persistent Avatar identity; owner of Avatar-owned memory. | Stable across Episodes, sessions and Contexts. |
| `episode_id` | One active, awake running period of the Avatar. | Not ended directly by one user disconnecting. |
| `session_id` | One interaction connection, such as a realtime room or terminal connection. | Ending the connection does not stop the Avatar. |
| `context_id` | The context of one ongoing piece of work: interaction, task, monitoring, planning. | Can span sessions and Episodes; kept when the same task continues. |
| `parent_context_id` | The Context a derived task came from. | Set when a new Context is derived; continuing a task never sets it. |
| `run_id` | One actual execution, for execution state, trace, retry and recovery. | Separate from the logical task; one Context or Dream can have several runs, each resumption a new one. |
| `dream_id` | One Dream: a background reflection or consolidation activity, carried by the Reflection plugin. | Not bound to an Episode; can process several Episodes' material; its runs may execute in no Episode; pauses or is cancelled for new effective input. |

**Rules** (revised 2026-11-30):

- Continuing an unfinished task keeps its `context_id` and adds an execution link to the next
  Episode. Deriving a new task from an existing one creates a new `context_id`, linked by
  `parent_context_id` or another explicit source relation. The two are not both "inheriting a
  Context"; otherwise recovery, permissions and history tracking mix.
- An Episode ends only when all three hold: effective interaction has timed out, no accepted
  input is pending, and no work that must continue is short of a safe pause point.
- A Context waiting for its next scheduled trigger can persist without keeping the Episode open.
  A Context existing does not mean it is running.
- `dream_id` is introduced. Dream is not bound one-to-one to an Episode ("an Episode ends → a
  Dream must start → the Dream must finish before waking"). It is a configurable background
  activity that can gather material from several Episodes; new effective input takes priority,
  and the Dream pauses or is cancelled at a safe boundary.
- Background work, Dreams and scheduled Contexts among it, shares one runtime mechanism for
  priorities, budgets, preemption and platform execution windows (EXE-15); what the work does,
  and what it stores, stays with its owner.
- Using one Avatar from several devices involves three separate mechanisms, never one:
  switching the interaction device (EXE-12: a session detaches, another attaches to the same
  execution; nothing else moves; the original Episode is reused while it is active, and once it
  has ended a new Episode starts, the Contexts keeping their `context_id` with an execution link), persistent data across devices (EXE-13: one authoritative
  store, versioned access, permissions) and handing over execution ownership (EXE-14: a running
  Context or Dream moves to another node at a safe point, with one owner at a time).
- Superseded: the earlier rule that Dream writes everything through the Memory commit path, with
  no Dream store of its own. Dream is carried by the Reflection plugin, which keeps its own
  store; see [Reflection and Dream](#pn-reflection-dream).

<a id="pn-reflection-dream"></a>
## Reflection and Dream (RFL-01, RFL-05 to RFL-09, EXE-07, v0.8.0)

**Today:** `avatar-agents/alphaavatar/agents/reflection/` is an empty package; no Reflection
plugin, `dream_id` or Dream scheduling exists. `MemoryScopeKind.DREAM` is defined; nothing
produces it.

**Proposed design** (not implemented):

- **A plugin of its own.** Reflection is a plugin package in the perception layer,
  `avatar-plugins/perception/avatar-plugins-reflection/`, discovered through its entry point like
  Memory and Persona and working with them through explicit interfaces, each keeping its own data. Its configuration, providers (structured tasks through the Provider
  plugin), prompts, output schemas, lifecycle and storage stay in the plugin; public result
  types go in `alphaavatar.agents.reflection`. It borrows the runtime's background work
  (EXE-15) for when it runs, never for what it does.
- **Dream flow.** Triggers (an Episode ended, enough new material, a schedule, idle resources, an
  explicit request) only make a Dream eligible. Material is selected by cursors over several
  Episodes and filtered by owner; the Dream then runs in stages, each ending in a checkpoint.
  New effective input pauses it at the next safe boundary. Only a node that supports the Dream's
  store and checkpoint schemas resumes it; otherwise a compatible node does, or the Dream is
  migrated explicitly first. It resumes from its checkpoint when its material still holds, and
  otherwise selects again; a changed prompt or model redoes the affected stage, a separate decision.
- **Its own store.** One authoritative store in the Avatar workspace: Dreams, references to the
  material they read (with versions, not copies), checkpoints, results with their evidence,
  relations among results, Episodes, Contexts and runs, and proposals made to other modules.
  Schema versions migrate forward; results whose evidence is deleted are retracted or derived
  again.
- **Identifiers.** A `dream_id` spans its runs (`run_id`, one per execution or resumption) and
  refers to any number of Episodes and Contexts through its material. The Episode a run executed
  in is recorded separately and may be none; no Episode is created to run a Dream. Follow-up work a Dream
  proposes is a new Context derived from it.
- **Interfaces and ownership.** Reflection reads Memory, Persona, Context history and execution
  records through their owners' interfaces, under their owner checks; it writes only its own
  store. A memory or profile change it proposes goes through Memory's or Persona's own write
  path and, once accepted, belongs to that module. Context reads Reflection's results when it
  prepares a query.
- **Devices.** One authoritative store per Avatar (EXE-13); a Dream has one owner node at a
  time, under a lease with an epoch, so a stale owner cannot write (EXE-14). Reads keep the
  owner checks of the data a result came from.
- **Platforms.** Every platform supports Dreams: one with a device runtime runs them on the
  device, a client-only one through the runtime it connects to. Desktop and server Hosts run them
  whenever their schedule allows. A phone gets only the background windows its system grants (iOS
  background tasks may be deferred or ended) and a Web page lives only while it is open, so a Dream
  there checkpoints often, resumes later or is taken over by a compatible node, and never assumes it
  finishes in one window.
