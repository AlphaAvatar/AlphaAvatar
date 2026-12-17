# v0.6.9 · 语音可靠性、参与者归属与独立安装

- **发布**：released · 2026-11-25 · [v0.6.9](../../releases/v0.6.9-zh.md)
- **摘要**：语音时序与轮次判断更可靠，参与者及其数据按人归属，并提供带 setup、upgrade、cleanup 和 Doctor 的独立 Linux 包。
- **顺序**：语音时序与关联证据 → 配置公共服务与 CLI → Runner 并行与压力验证 → 安装、升级、清理及 Doctor。
- **验收路径**：干净 Linux 安装 → CLI 交互配置 → Doctor 验证并导出报告 → 启动、实际 LiveKit 通话和正常停止（维护者验收）→ 两份 0.6.9 构建之间升级 → 准备失败时原环境继续可用 → 安全清理旧环境。
- **Setup 流程**：能力选择 → Provider／模型选择 → 凭据收集 → 最终摘要与安装确认 → 安装依赖、校验、启用 Bundle → 成功结果和下一步。
- **版本计划原文及对应事项：**
  - 修复语音终态、取消和迟到结果处理链路，引入语音时序与关联证据，修复 TTS 语速 → RTR-14, VOI-01
  - 修复 Memory 失败批次恢复时覆盖新批次、造成事件丢失的问题。被动检索负责提供当前场景与历史记忆的关联线索，供后续主动检索精确定位 → MEM-18
  - 修复单人／多人场景下的用户解析、数据归属和覆盖问题，引入 ParticipantRuntime 统一参与者解析。SessionRuntime 迁移到 Core，Avatar Workspace 路径由 Agents 管理，应用目录和平台路径由 Host 管理，统一 ID 设计及文档 → AGT-11, AGT-16, AGT-17
  - Persona 支持多人 face／speaker 识别，统一感知实体、会话参与者与持久用户身份之间的关联 → PER-20
  - Runner 输入改为显式配置，移除对全局变量的隐式依赖 → RUN-15
  - 实现可配置的 Runner 并行，完成多路语音、队列压力和取消测试，并提供相应运行指标 → RUN-15, RUN-29
  - 补齐 Voice 给 Agent 的能力提示，优化 Context 插件结构及提示渲染 → CTX-18
  - 修复 turn-taking／addressing 链路，按实际 Turn 提交边界累计未提交输入，不再按 segment／speaker 独立判断。统一三分类 label，明确 HOLD、不确定超时决策及 notice → RTR-13
  - Memory 身份绑定优化和检索修复 → MEM-18
  - 引入新的 persona speaker vector 模型，支持短于推理窗口的原长推理与识别，并保留极短段累计策略；修复 speaker／face 向量更新和存储，按模型隔离声纹，优化匹配、tracking 及 Persona cache 退出去重 → PER-20
  - 简化复杂逻辑，统一身份字符串与 ID 契约，完善架构和标识符文档 → AGT-17
  - 引入独立 alphaavatar CLI 和 Linux 安装包，安装后可直接执行配置、启动、Setup、升级和清理等操作，无需激活开发环境或使用 uv run → RUN-17
  - 完善 Host 配置公共服务，引入 profiles／bundles、交互式 Setup 和凭据存储，统一配置校验、凭据优先级、环境加载及日志脱敏 → RUN-16
  - 完成事务式 upgrade 和独立 cleanup：在旁边准备并校验完整环境，成功后切换；准备失败时原环境继续可用。清理支持只读预览，并保护当前环境、依赖基础包和应用数据 → RUN-17
  - 完善 Doctor 自检及报告体验：一个入口串联静态检查与运行验证，覆盖纯语音和语音＋视觉，展示 Input → Context → Output 耗时、首字／首音频帧延迟、Runner 队列和失败阶段，并支持导出脱敏报告 → RUN-18
  - 建立基于 Agent 的开发审查与回归流程，补齐必要的确定性测试 → QA-01
  - 复用已有压力测试，补齐长时间运行、取消、队列积压和不同语音输入的覆盖验证；是否提供 alphaavatar test 入口另行确定。语音验证保留 input／segment／STT-final／Turn-cutoff 之间的有界关联证据 → RUN-29, QA-06

## Agent 基础

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `AGT-11` | 新增 `ParticipantRuntime`：需要时从 Turn 的输入读取其参与者，已确定的语音和人脸关联保留整个会话；私有 Memory 与 Persona 读取使用已接受的身份。 | done | — | 2026-11 | Release 文档：Participants, Identity and Persona |
| `AGT-16` | **会话与路径的所有权** — `SessionRuntime` 移到 Core；Avatar workspace 路径归 Agents，应用和平台路径归 Host。 | done | — | — | Release 文档未逐条列出；v0.6.9 tag 中有、v0.6.8 中没有 |
| `AGT-17` | **标识契约** — 统一身份字符串和 ID 契约，并写入标识参考文档。 | done | — | — | Release 文档未逐条列出；[identifiers-zh.md](../../identifiers-zh.md) 首次出现在 v0.6.9 tag |

## Prompt 与上下文

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `CTX-18` | **语音提示与 Context 结构** — 补齐给 Agent 的语音提示；优化 Context 插件结构和提示渲染。 | done | — | — | Release 文档未逐条列出；在 v0.6.8 与 v0.6.9 两个 tag 之间，Context 插件新增了对 `<speech>`、`<unavailable_speech>` 以及语音和不确定性通知的模型说明 |

## 运行时与 Host

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RUN-15` | **可配置的 runner worker** — runner 使用显式的启动输入；可复制的 runner（Silero VAD、Smart Turn v3）运行多个 worker 进程，每个方法有界队列、独立期限、有界且不重放的重启，以及按方法的健康指标。 | done | — | 2026-11 | Release 文档：Inference Runners, Parallelism and Metrics |
| `RUN-16` | **Bundle、Profile 与凭据** — 从完整模板生成带注释的 profile，`config init` 和 `config check`，交互式与无人值守的 Setup，凭据与配置分开存储。 | done | — | 2026-11 | Release 文档：Configuration, Credentials and Interactive Setup |
| `RUN-17` | **Linux 安装包、升级与清理** — 自带 CPython 3.13 的 Linux x86_64 安装包，安装器设置 PATH 并提供 Setup，事务式向前升级（不支持回滚或降级），以及清理不再使用的构建。 | done | — | 2026-11 | Release 文档：Standalone CLI, Linux Package, Upgrade and Cleanup |
| `RUN-18` | **Doctor 诊断与指标** — 静态检查，以及经授权在固定语音和图像样本上的运行诊断，包含丢句归因、阶段延迟、runner 队列数据和不含凭据的文本／JSON 报告。 | done | — | 2026-11 | Release 文档：Doctor and CLI Display |
| `RUN-29` | **压力与长时间验证** — 在不加载模型的替身 runner 上，进行长时间运行、取消、队列积压和多路语音的压力测试。 | done | — | — | Release 文档：Validation (synthetic stress and soak tests) |

## Interaction Router

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RTR-13` | **整句输入窗口** — 一个开放的输入窗口跨越停顿、匿名片段和说话人标签；明确的 HOLD 原因、有上限并附通知的不确定等待，只在 Turn 实际提交后推进。 | done | — | 2026-11 | Release 文档：Turn Taking and Addressing Across an Utterance |
| `RTR-14` | **转写终态与期限** — 每个 STT 片段只有一个终态；迟到的 final 在硬期限前并入所属 Turn，过期后 Turn 带通知提交；有界的片段到 Turn 关联追踪。 | done | — | 2026-11 | Release 文档：Speech Transcription States, Late Results and Correlation |

## Memory

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `MEM-18` | **按 owner 检索与批次归属** — 检索按记忆类型和 owner 读取；混合批次保留已验证的 owner；失败的 ENV 批次只重试自己的范围；被动检索有时间上限。 | done | — | 2026-11 | Release 文档：Memory Ownership, Recovery, Retrieval and Embedding Spaces |
| `MEM-19` | **embedding 空间记录** — 每个文本向量存储记录生成它的 embedding 模型；Host 打开存储时拒绝其他模型，在任何改动之前。Setup 只能提前检查已有的本地 LanceDB 记录；Qdrant 和实际向量维度在打开存储时检查。 | done | — | 2026-11 | Release 文档：Memory Ownership, Recovery, Retrieval and Embedding Spaces |

## Persona

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `PER-20` | **CAM++ 说话人向量与会话实体** — CAM++ 中英 ONNX 说话人向量，每个会话中一个声音或一张脸是一个实体并跨来源，就近优先的多脸关联，短句延续推理和加权更新存储的向量。 | done | — | 2026-11 | Release 文档：Participants, Identity and Persona |

## 质量与流程

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `QA-01` | **基于 Agent 的审查与回归** — 用编码 Agent 进行开发审查和回归，并补齐所需的确定性测试。 | done | — | — | 工作记录见 `docs/agent-logs/` |

## 语音服务

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `VOI-01` | **TTS 语速** — 修复合成语音的语速。 | done | — | — | Release 文档未逐条列出；在 v0.6.8 与 v0.6.9 两个 tag 之间，OpenAI 和 Voice.ai TTS 实现新增了经过校验的 `speed` 设置 |
