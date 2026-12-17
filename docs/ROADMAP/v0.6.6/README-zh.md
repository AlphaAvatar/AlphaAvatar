# v0.6.6 · 统一时间、多模态对齐与能力感知

- **发布**：released · 2026-08-17 · [v0.6.6](../../releases/v0.6.6-zh.md)
- **摘要**：统一时间以对齐多模态输入，Avatar 的提示词说明自身能力，ENV Memory 接收音频，Qdrant 与 LanceDB 存储行为一致。
- **版本计划原文及对应事项：**
  - 修复相关缺陷 → GEN-01
  - 时间对齐，优化 prompt → CORE-06, CTX-06, CTX-07
  - ENV Memory 引入音频及自适应更新 → MEM-12, MEM-13
  - 修复 Memory 的 Qdrant 与 LanceDB 版本不一致 → MEM-14
  - 引入内部插件支持的功能描述（类似工具插件），作为 Avatar 的 prompt 输入，让它知道目前具备的能力 → CTX-08, RUN-08, PER-15
  - avatar-core 的流缓冲太短，容易遗忘 → CORE-07
  - Session 按创建日期归入文件夹（会话中的 Memory 存储按日期文件夹存放） → AGT-10
  - avatar-core 中 Stream／Observation 的枚举化、schema 化 → CORE-08

## Core 运行时契约

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `CORE-06` | **统一时间运行时** — 新增 `RuntimeClock`、`RuntimeTime`、`RuntimeTimeRange`、有序感知事件、来源状态跟踪、不可变的感知截止点和共享的多模态时间对齐。 | done | — | 2026-08 | Release 文档：time-aligned multimodal runtime |
| `CORE-07` | **按时间保留感知数据** — 用按生产节奏、保留时长和安全余量计算的可配置保留量，取代各模态固定的流长度。 | done | — | 2026-08 | Release 文档：reworked perception stream retention |
| `CORE-08` | **类型化感知契约 v2** — 流、观测、事件和媒体来源的种类在整个感知运行时中使用明确的枚举和 schema。 | done | — | 2026-08 | Release 文档：schema-ized and enum-ized perception contracts |
| `CORE-09` | **与传输无关的输出运行时** — 新增 AlphaAvatar 自有的输出流、输出时间线、投递状态、打断语义和感知播放进度的输出跟踪。 | done | — | 2026-08 | Release 文档：transport-independent `OutputRuntime` |

## Agent 基础

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `AGT-08` | 明确区分参与者的传输身份、会话内参与者 ID、临时用户身份和 Persona 解析出的用户身份。 | done | — | 2026-08 | Release 文档：participant transport identity separated from logical user identity |
| `AGT-09` | 区分应用时间、参与者时间和运行时时间，使持久化、用户时区上下文和实时时间对齐各自使用独立的时间语义。 | done | — | 2026-08 | Release 文档：runtime, application and participant time separated |
| `AGT-10` | 按创建日期存储会话，路径为 `sessions/YYYY-MM-DD/<session_id>/`，长时间运行的会话的创建日期保持不变。 | done | — | 2026-08 | Release 文档：sessions grouped by creation date |

## Prompt 与上下文

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `CTX-06` | **与 Provider 无关的模型输入** — 新增 AlphaAvatar 自有的文本、图像、音频、时间、函数调用和函数输出等模型输入结构，按输入类型渲染，在 Provider 边界转换。 | done | — | 2026-08 | Release 文档：provider-neutral model input and prompt pipeline |
| `CTX-07` | **结构化的时序输入上下文** — 当前多模态输入渲染为时间对齐的结构化时间线，包含语音、视觉证据、来源状态变化、停顿、感知缺口和直接输入。 | done | — | 2026-08 | Release 文档：structured `alphaavatar_input` timeline |
| `CTX-08` | **运行时能力感知** — 为 Memory 和 Persona 新增类型化的内部能力元数据，并把当前启用的能力注入稳定的 Avatar system prompt。 | done | — | 2026-08 | Release 文档：internal runtime capability descriptions |
| `CTX-09` | **参与者级时间上下文** — 运行时上下文可以为多个参与者分别表示当前时间和时区，持久化时间戳与面向用户的时间不耦合。 | done | — | 2026-08 | Release 文档：participant-scoped current-time snapshots |

## 运行时与 Host

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RUN-06` | **不可变的 Turn 快照** — 新增 Turn 级不可变感知快照，重试和工具后续步骤复用原来的输入边界，不观察之后的实时状态。 | done | — | 2026-08 | Release 文档：immutable turn snapshots |
| `RUN-07` | **分阶段并发的生命周期** — 运行时插件按依赖安全的阶段启动和停止，互不依赖的工作并发执行，启动失败时回滚，生产者先于消费者停止。 | done | — | 2026-08 | Release 文档：staged concurrent runtime lifecycle |
| `RUN-08` | **运行时能力元数据** — 新增可复用的能力契约，内部运行时组件可以独立于具体插件实现，向模型暴露语义能力。 | done | — | 2026-08 | Release 文档：`AvatarCapability` metadata |

## 视觉

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `VIS-06` | **无状态的视觉选择** — 移除有状态的采样帧视觉运行时，改为在不可变的对齐感知上做纯函数的 `VisualFrameSelector` 选择。 | done | — | 2026-08 | Release 文档：`VisualFrameSelector` |
| `VIS-07` | **有时间依据的视觉** — 视觉证据保留时间片和权威的起止来源状态，历史画面不会被误认为当前开着的摄像头或屏幕。 | done | — | 2026-08 | Release 文档：start and end source states retained |

## Interaction Router

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RTR-04` | **输出处理运行时** — Router 扩展到语音合成和感知播放进度的转录同步，保持与传输无关的取消和输出顺序。 | done | — | 2026-08 | Release 文档：speech synthesis and transcript synchronization in output routing |

## Memory

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `MEM-12` | **音视频 ENV 记忆** — ENV 记忆把采样的视觉观测与连续的原始环境音频结合，排除语音派生流和用户直接输入流。 | done | — | 2026-08 | Release 文档：audiovisual ENV Memory |
| `MEM-13` | **自适应的 ENV 记忆调度** — 周期性 ENV 更新在说话时推迟边界，尽量在完整的语音边界提交，并有推迟时长上限。 | done | — | 2026-08 | Release 文档：speech-aware ENV boundaries with a maximum defer |
| `MEM-14` | **Memory 向量库后端一致** — 统一 LanceDB 和 Qdrant 两种 Memory runner 的行为和持久化契约。 | done | — | 2026-08 | Release 文档未逐条列出；版本计划列在 v0.6.6；Qdrant runner 在 v0.6.5 与 v0.6.6 两个 tag 之间有改动 |
| `MEM-15` | **结构化的记忆时间戳** — 记忆条目持久化结构化的 `created_at` 时间戳，而不是面向用户的会话时间字符串，便于跨会话、跨时区排序。 | done | — | 2026-08 | Release 文档：structured timestamps |

## Persona

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `PER-14` | **结构化的 Persona 时间语义** — Persona 运行时状态和画像字段保留结构化的登录／更新时间，面向用户渲染时再转换为各参与者当前的时区。 | done | — | 2026-08 | Release 文档：structured login and update datetimes |
| `PER-15` | **Persona 能力元数据** — 画像、说话人识别和人脸识别能力在抽象组件层声明，自动出现在 Avatar 的 system prompt 中。 | done | — | 2026-08 | Release 文档：Persona capabilities |
| `PER-16` | **感知参与者的身份基础** — Persona 身份解析更新解析出的用户身份，同时保持参与者身份稳定和共享的运行时引用。 | done | — | 2026-08 | Release 文档：participant identity separated from user identity |

## 通用

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `GEN-01` | **v0.6.6 缺陷修复** — 随 v0.6.6 交付的修复，未逐条列出。 | done | — | — | 来自版本计划；Release 文档未逐条列出 |
