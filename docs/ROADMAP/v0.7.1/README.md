# v0.7.1 · Tool-layer plugins

- **Release:** planned
- **Summary:** Improve the tool-layer plugins: DeepResearch, MCP and other agents as sub-agents. Whether RAG, a Files plugin and a streaming voice survey are included is still open.
- **Focus:** the tool-layer plugins.
- **Open:** whether RAG work is included (RAG-13), whether RAG and Files are one plugin (FIL-01), and whether the streaming voice and embedding survey is included (VOI-02).

| ID | Item | Status | Priority | Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `DRS-07` | **Improve DeepResearch** — Improve the DeepResearch plugin. | planned | — | — | Scope not defined; candidates DRS-03 to DRS-06 |
| `RAG-13` | **Improve RAG** — Improve the RAG plugin. | proposed | — | — | Inclusion undecided; candidates RAG-07 to RAG-12 |
| `FIL-01` | **Files plugin** — Introduce a Files plugin. | proposed | — | — | Whether RAG and Files become one plugin is open |
| `MCP-15` | **Improve MCP** — Improve the MCP plugin. | planned | — | — | Scope not defined; candidates MCP-11 to MCP-14 |
| `AGX-01` | **Other agents as sub-agents** — Let AlphaAvatar attach other agents, such as Claude Code, Codex or a DeepSeek harness, as sub-agents. | planned | — | — | — |
| `VOI-02` | **Streaming STT, TTS and embeddings survey** — Survey streaming STT and TTS from more providers and improve embeddings. | proposed | — | — | Inclusion undecided. See [rolling-commit STT](#pn-rolling-stt). Related: RUN-23 |
| `QA-03` | **Agent-assisted testing for v0.7.1** — Agent-based defect finding and testing. | planned | — | — | — |

<a id="pn-rolling-stt"></a>
## Rolling-commit streaming STT (VOI-02, v0.7.1)

**Today.** The default STT, `openai_segment`, transcribes each complete speech segment after VAD
ends it; `openai_realtime` also exists. Transcription events include `INTERIM_TRANSCRIPT` and
one final per segment ([Voice README](../../../avatar-plugins/foundation/avatar-plugins-voice/README.md)).

**Proposal** (an older note, kept for VOI-02): while the user keeps speaking, submit
non-overlapping audio chunks on a fixed time window to produce interim transcripts in real
time, ordered, merged and failed per `segment_id` and `chunk_index` (a new field). When the
segment ends, transcribe the whole segment once more to produce its single final transcript,
correcting words lost, repeated or split at chunk boundaries. It would need to cover chunks
returning out of order, a failed chunk, timeout fallback, segment cancellation, duplicate
submission, the final replacing interim results, and latency and accuracy measurements.
Whether to adopt it is undecided.
