# v0.7.2 · 感知层插件与多人识别

- **发布**：planned
- **摘要**：面向多人的感知层插件：多模态的 Memory 与 Persona 更新、更细的记忆归属、多人检索与寻址，以及结合人脸与声音的身份识别。
- **重点**：感知层插件与多人识别的优化。
- **依赖**：多人场景的被动检索（MEM-36）和寻址输入（RTR-22）使用 Persona 各项的身份识别结果。

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `MEM-31` | **Memory 与 Persona 的多模态更新** — Memory 和 Persona 的更新引入多模态输入。 | planned | — | — | 相关：MEM-28 |
| `MEM-32` | **细粒度的记忆归属** — Memory 的更新关联到具体的 message、Turn 和 `user_id`，逐条确定记忆条目的归属。 | planned | — | — | 相关：O-29（混合批次）、MEM-26、MEM-30 |
| `MEM-33` | **环境的 Avatar 记忆** — 为 ENV 记忆添加 Avatar 记忆类型。 | planned | — | — | 目前 ENV 记忆归会话主参与者和 Avatar，经由其用户 owner 读取 |
| `MEM-34` | **工具的经验记忆** — 为工具记忆添加第二层级的经验记忆。 | planned | — | — | — |
| `MEM-35` | **更丰富的记忆来源引用** — 丰富记忆条目的 `source_ref`；目前记录的是消息、工具调用和结果，以及运行事件。 | planned | — | — | schema 另定义了感知来源、片段和实体三种，目前没有写入方；相关：MEM-22、MEM-31 |
| `MEM-36` | **多人场景的被动检索** — 被动检索考虑对话中的多个人。 | planned | — | — | 见[多人场景的被动检索](#pn-memory-recall) |
| `PER-29` | **可配置的画像详细度** — Persona 的 profile 详细度可配置，例如 YAML 配置；不配置时使用当前默认。 | planned | — | — | 原计划在 v0.6.10 |
| `PER-30` | **多角度人脸向量** — 为人脸的不同角度保留独立向量。 | planned | — | — | — |
| `PER-31` | **带缓冲带的跟踪阈值** — Persona 跟踪引入缓冲阈值（三段阈值）和策略，防止误匹配。 | planned | — | — | 相关：O-24、KD-41 |
| `PER-32` | **不确定的说话人与同段多人** — 说话人匹配处在阈值之间时，按阈值给出询问的不确定性通知；处理同一片段内多人说话的识别。 | planned | — | — | 相关：O-25 |
| `CTX-19` | **带用户 ID 的 XML 输入** — 注入给 Avatar、Persona 和 Memory Provider 的消息改用 XML，并带上 `user_id`。 | planned | — | — | — |
| `PER-33` | **按当前用户提取画像** — Persona profiler 按当前缓存的 `user_id` 提取。 | planned | — | — | — |
| `RTR-22` | **多人寻址输入** — 按多人识别结果格式化语义寻址的输入（XML）。 | planned | — | — | 相关：O-25（多人场景的寻址证据） |
| `PER-34` | **声画绑定** — 通过声音与人脸的绑定识别画面中谁在说话。 | planned | — | — | 相关：PER-28、VIS-11 |
| `PER-35` | **身份识别策略** — 更新身份识别策略。 | planned | — | — | 相关：AGT-12、PER-25 |
| `PER-36` | **Persona 的 Markdown 展示** — Persona 信息支持 Markdown 展示。 | planned | — | — | 相关：PER-21 |
| `QA-04` | **v0.7.2 的 Agent 测试** — 基于 Agent 的缺陷查找和测试。 | planned | — | — | — |

<a id="pn-memory-recall"></a>
## 多人场景的被动检索（MEM-36，v0.7.2）

**现状**。每个已提交的 Turn，被动检索会
（[Memory README](../../../avatar-plugins/perception/avatar-plugins-memory/README.md)、[标识参考 §9](../../identifiers-zh.md)）：

1. 按 Context 保存该 Turn 已提交的转录文本（`snapshot.text`）；
2. 把同一 Context 最近 `search_context` 个用户 Turn（含当前轮）拼成一条查询，最多保留末尾 `max_query_chars` 个字符。二者是 `memory.retrieval` 的设置，默认为 3 个 Turn 和 8192 个字符；
3. 读者有可读取的已存内容时，对这条查询调用一次 `embed_query()`，用于记忆及图谱候选搜索；没有则跳过 embedding（LanceDB runner 先做这一检查）；
4. 当前 Turn 明确归属于某个用户时，检索 Avatar 的记忆和该用户的记忆；无法归属或混有不同用户时，只检索 Avatar 的记忆；
5. 结果返回时再次检查身份，只保留读者可以读取的内容。

**方案**。检索考虑多人。具体设计未定，计划保留以下约束：

- 查询中的语义线索不授予访问权限。例如最近几轮包含 A、B 的发言，本轮属于 B：A 的话可以作为查询的语义线索，但不会因此获得读取 A 私人记忆的权限。
- owner 过滤在查询时就带上，返回的记录和身份还要再次复核。
- 这里的身份是运行时当前接受的 `user_id` 及身份版本，可能是新用户生成的临时身份，不一定已经完成声纹或人脸识别。

**未定**。附图还写了按 scope 过滤（owner、当前 episode／context）。当前契约按记忆类型和 owner 读取、不看 scope（[标识参考 §9](../../identifiers-zh.md)）；多人检索是否加入 scope 过滤待定。上面的窗口数值是当前默认值，不是方案中的固定值。
