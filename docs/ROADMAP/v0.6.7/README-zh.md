# v0.6.7 · 原生轮次判断、语义寻址与全双工打断

- **发布**：released · 2026-09-05 · [v0.6.7](../../releases/v0.6.7-zh.md)
- **摘要**：原生轮次判断：多模态回复决策取代 LiveKit 的轮次检测，并加入语义寻址、对话焦点和全双工打断。
- **版本计划原文及对应事项：**
  - 引入多模态回复判断，删除 LiveKit 的 turn detection → RTR-05, RTR-10, RUN-09
  - VAD processor 单独成文件 → RTR-21
  - `interaction` 目录改为 `router` → RUN-10

## Core 运行时契约

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `CORE-10` | **类型化感知身份与标注事件** — 标注提升为有序的感知事件，并新增来源、来源代、片段、实体和传输参与者的类型化引用，用于精确的多模态溯源。 | done | — | 2026-09 | Release 文档：Perception Events and Typed Lineage |
| `CORE-11` | **按决策精确截取的感知快照** — 新增在某个感知事件序号处截取历史感知的能力，已提交的 Turn 不会包含决策之后到达的观测。 | done | — | 2026-09 | Release 文档：Exact Turn Snapshots |

## 运行时与 Host

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RUN-09` | **原生的用户 Turn 决定权** — 新增由标注驱动的 AvatarTurnController、明确的 Router COMMIT／INTERRUPT 决定和精确的不可变 Turn 快照，不依赖 LiveKit 文本轮次检测。 | done | — | 2026-09 | Release 文档：Multimodal Turn Taking |
| `RUN-10` | **Router 契约分离** — 可复用的交互路由契约移到 `alphaavatar.agents.router`，公共 Router schema 和模型接口与具体插件实现分开。 | done | — | 2026-09 | Release 文档：Router Architecture (`alphaavatar.agents.router`) |

## Interaction Router

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RTR-05` | **多模态轮次判断运行时** — 新增带修订号、按说话人的轮次候选、不可变的证据快照、Smart Turn 说完判断、确定性的轮次策略，以及明确的 HOLD、COMMIT、PASSIVE、INTERRUPT 和 CANCEL 决定。 | done | — | 2026-09 | Release 文档：Multimodal Turn Taking |
| `RTR-06` | **语义寻址** — 用基于转写的语义寻址取代声学唤醒，使用 Avatar 身份、最近的对话上下文和与模型无关的本地推理契约。 | done | — | 2026-09 | Release 文档：Semantic Addressing |
| `RTR-07` | **对话焦点** — 新增按说话人的对话焦点：明确的 AVATAR／NON_AVATAR 证据更新焦点，UNKNOWN 保持原状态。 | done | — | 2026-09 | Release 文档：Conversation Focus |
| `RTR-08` | **寻址融合** — 新增类型化的语义、对话焦点、视觉及未来显式寻址证据，冲突时保守处理并保留证据来源。 | done | — | 2026-09 | Release 文档：Addressing Fusion (What's New) |
| `RTR-09` | **全双工的 Turn 打断** — 把开口打断与说完判断分开，Avatar 输出可以立即停止，同时寻址和最终轮次决定继续异步进行。 | done | — | 2026-09 | Release 文档：Full-Duplex Interruption |
| `RTR-10` | **移除 LiveKit 轮次检测** — 从 AlphaAvatar 的用户轮次决定中移除 LiveKit 文本轮次检测和旧的声学唤醒路径。 | done | — | 2026-09 | Release 文档：Removed |
| `RTR-21` | **音频活动处理器模块** — VAD 处理移到 Router 自己的处理器模块。 | done | — | — | Release 文档：Router Architecture (`AudioActivityProcessor`) |

## Persona

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `PER-17` | **说话人模型打包与验证** — 说话人向量和说话人属性的 ONNX 模型迁到专用、带版本的 Hugging Face 仓库，修正说话人属性的预处理和性别标签顺序，按用途分开模型缓存。 | done | — | 2026-09 | Release 文档：Persona Model Packaging |
