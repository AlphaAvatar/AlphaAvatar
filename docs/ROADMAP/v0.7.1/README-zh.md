# v0.7.1 · 工具层插件

- **发布**：planned
- **摘要**：改进工具层插件：DeepResearch、MCP，以及把其他 Agent 作为子 Agent 接入。是否纳入 RAG、Files 插件和流式语音调研尚未确定。
- **重点**：工具层插件的优化。
- **未定**：是否纳入 RAG 优化（RAG-13）；RAG 与 Files 是否合并（FIL-01）；是否纳入流式语音和 embedding 调研（VOI-02）。

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `DRS-07` | **改进 DeepResearch** — 优化 DeepResearch 插件。 | planned | — | — | 范围未定；候选为 DRS-03～DRS-06 |
| `RAG-13` | **改进 RAG** — 优化 RAG 插件。 | proposed | — | — | 是否纳入待定；候选为 RAG-07～RAG-12 |
| `FIL-01` | **Files 插件** — 引入 Files 插件。 | proposed | — | — | RAG 与 Files 是否合并为一个插件未定 |
| `MCP-15` | **改进 MCP** — 优化 MCP 插件。 | planned | — | — | 范围未定；候选为 MCP-11～MCP-14 |
| `AGX-01` | **其他 Agent 作为子 Agent** — 让 AlphaAvatar 可以把其他 Agent（如 Claude Code、Codex、DeepSeek harness）作为子 Agent 接入。 | planned | — | — | — |
| `VOI-02` | **流式 STT、TTS 与 embedding 调研** — 调研更多厂商的流式 STT 和流式 TTS，优化 embedding。 | proposed | — | — | 是否纳入待定；见[滚动提交 STT](#pn-rolling-stt)；相关：RUN-23 |
| `QA-03` | **v0.7.1 的 Agent 测试** — 基于 Agent 的缺陷查找和测试。 | planned | — | — | — |

<a id="pn-rolling-stt"></a>
## 滚动提交的流式 STT（VOI-02，v0.7.1）

**现状**。默认 STT `openai_segment` 在 VAD 切出完整语音段后对整段转写；另有 `openai_realtime`。转写事件包括 `INTERIM_TRANSCRIPT`，每段一个最终结果（[Voice README](../../../avatar-plugins/foundation/avatar-plugins-voice/README.md)）。

**方案**（较早的笔记，为 VOI-02 保留）：用户持续说话时，按固定时间窗口提交不重叠的音频块，实时生成中间转写，并按 `segment_id` 和 `chunk_index`（新字段）维护顺序、合并结果及失败状态。整段结束后，再对整段音频执行一次最终转写，生成该段唯一的最终结果，修正分块边界造成的漏词、重复、断句和上下文偏差。还需要覆盖分块乱序返回、单块失败、超时回退、片段取消、重复提交、最终结果覆盖中间结果，以及实时转写的延迟和准确率指标。是否采用未定。
