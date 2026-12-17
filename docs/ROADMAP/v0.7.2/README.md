# v0.7.2 · Perception plugins and multi-person recognition

- **Release:** planned
- **Summary:** Perception plugins for several people: multimodal Memory and Persona updates, finer memory ownership, multi-person recall and addressing, and identity from face and voice together.
- **Focus:** perception plugins and recognizing several people.
- **Depends on:** multi-person recall (MEM-36) and addressing input (RTR-22) use the identity results of the Persona items.

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `MEM-31` | **Multimodal Memory and Persona updates** — Memory and Persona updates take multimodal input. | planned | — | — | Related: MEM-28 |
| `MEM-32` | **Fine-grained memory ownership** — Link each Memory update to its message, Turn and `user_id`, so a memory item's owner is decided item by item. | planned | — | — | Related: O-29 (mixed batches), MEM-26, MEM-30 |
| `MEM-33` | **Avatar memory for the environment** — Add an Avatar memory type for ENV memory. | planned | — | — | Today ENV memory is owned by the primary participant and the Avatar and read through its user owners |
| `MEM-34` | **Experience memory for tools** — Add a second, experience level to tool memory. | planned | — | — | — |
| `MEM-35` | **Richer memory source references** — Extend memory items' `source_ref`, which today records messages, tool calls and results, and runtime events. | planned | — | — | The schema also defines perception source, segment and entity kinds, which nothing writes yet. Related: MEM-22, MEM-31 |
| `MEM-36` | **Passive recall with several people** — Passive Memory recall that accounts for several people in the conversation. | planned | — | — | See [multi-person passive recall](#pn-memory-recall) |
| `PER-29` | **Configurable profile detail** — Make Persona profile detail configurable, for example in YAML; without configuration the current detail is used. | planned | — | — | Earlier planned for v0.6.10 |
| `PER-30` | **Multi-angle face vectors** — Keep independent face vectors for different angles. | planned | — | — | — |
| `PER-31` | **Tracking thresholds with a buffer band** — Add buffer thresholds (three bands) and a policy to Persona tracking to prevent false matches. | planned | — | — | Related: O-24, KD-41 |
| `PER-32` | **Uncertain speakers and several people in one segment** — Add an uncertainty notice that asks when speaker matching falls between thresholds, and handle several people speaking within one segment. | planned | — | — | Related: O-25 |
| `CTX-19` | **XML input with user IDs** — Messages given to the Avatar, Persona and Memory providers use XML and carry `user_id`. | planned | — | — | — |
| `PER-33` | **Profiler by current user** — The Persona profiler extracts by the `user_id` of the current cache. | planned | — | — | — |
| `RTR-22` | **Multi-person addressing input** — Format Semantic Addressing input by the multi-person recognition result, in XML. | planned | — | — | Related: O-25 (addressing evidence in multi-person scenes) |
| `PER-34` | **Audio-visual binding** — Recognize which visible person is speaking by binding voice and face. | planned | — | — | Related: PER-28, VIS-11 |
| `PER-35` | **Identity recognition policy** — Update the identity recognition policy. | planned | — | — | Related: AGT-12, PER-25 |
| `PER-36` | **Persona in Markdown** — Show Persona information as Markdown. | planned | — | — | Related: PER-21 |
| `QA-04` | **Agent-assisted testing for v0.7.2** — Agent-based defect finding and testing. | planned | — | — | — |

<a id="pn-memory-recall"></a>
## Multi-person passive recall (MEM-36, v0.7.2)

**Today.** Passive recall, for each committed Turn
([Memory README](../../../avatar-plugins/perception/avatar-plugins-memory/README.md),
[identifier reference §9](../../identifiers-zh.md)):

1. keeps the Turn's committed transcript text (`snapshot.text`) for its Context;
2. joins the most recent `search_context` user Turns of the same Context, the current one
   included, into one query, keeping at most its last `max_query_chars` characters. These are
   `memory.retrieval` settings whose defaults are 3 Turns and 8192 characters;
3. when the readers can read anything stored, embeds the query once with `embed_query()` and uses
   it for memory and graph candidate search; otherwise skips the embedding (the LanceDB runner
   checks this first);
4. searches the Avatar's memory and the user's memory for a Turn attributed to one user, and the
   Avatar's memory only for a Turn that is unattributed or mixes users;
5. checks the identity again when results return, and keeps only what the readers may read.

**Proposal.** Recall that accounts for several people. The design is open. The plan keeps
these constraints:

- Semantic cues in the query never grant access. When recent Turns hold A's and B's words and
  the current Turn is B's, A's words can shape the query, but A's private memories stay
  unreadable.
- Owner filtering is part of the query, and returned records and identities are checked again.
- "Identity" is the runtime's currently accepted `user_id` and identity revision. It can be a
  temporary identity of a new user, not yet recognized by voice or face.

**Open.** The plan's diagram also filters by scope (owner, current Episode or Context). The
current contract reads by memory type and owners and does not filter by scope
([identifier reference §9](../../identifiers-zh.md)); whether multi-person recall adds a scope filter
is to be decided. The window figures above are today's defaults, not fixed values of the
proposal.
