# v0.6.8 · 原生 Host、运行时能力与实时语音

- **发布**：released · 2026-10-22 · [v0.6.8](../../releases/v0.6.8-zh.md)
- **摘要**：原生 Host 与 Loop 取代 livekit.agents，能力成为运行时系统，插件分为 Foundation、Perception、Tools 三层，语音与字幕同步流式输出。
- **版本计划原文及对应事项：**
  - Persona 插件按子能力拆分重构注册，各自维护生命周期（类似 Router 插件中的 processor）；Persona 在 avatar-agents 中的业务逻辑移到插件中，avatar-agents 只保留抽象 → PER-18
  - Memory 插件按子能力拆分重构注册，各自维护生命周期（类似 Router 插件中的 processor）；重构 memory note、memory object_ids 及 Memory 存储 → MEM-16, MEM-17
  - 统一 workspace 实现 → RUN-24
  - capability 从「prompt metadata」升级为真正的运行时能力系统 → RUN-12
  - 实现 turn_runtime stream 来触发 Turn 级消费者 → CORE-12
  - Persona 插件的 config／provider 采用与 Memory 一样的按 processor 放置方式 → PER-18
  - 重构 Router 目录结构，将 `addressing` 和 `turn_taking` 移到 processor 对应目录下，Router 插件的 config 采用与 Memory 一样的按 processor 放置方式 → RTR-11
  - 优化插件注册（区分 avatar_module_plugin 和 avatar_runtime_plugin）和模型下载（去掉 download 函数，在 runner 初始化时按需下载，不需要提前下载） → RUN-25, PER-19
  - 规范相关插件模型的下载代码和目录 → RUN-25
  - avatar-plugins 拆成三层子目录（基础层、感知层、工具层），基础层进入 runtime，为其他插件（例如 Router）提供基础组件初始化，同时更新 README 和 Release 文档 → RUN-26, RUN-13
  - LiveKit RTC 搬迁到 avatar-rtc，独立出 Context 管理插件 → RTC-05, RUN-13
  - 移除 livekit.agents（统一工具和能力的注册；Provider 作为插件移到 avatar-plugins，avatar-agents 中的 provider 移到 avatar/ 目录下，并提供统一的模型输入输出结构，支持结构化输出和流式输出） → RUN-11, RUN-12, CTX-10
  - 优化日志系统 → RUN-27
  - 优化 pyproject.toml 的结构和规范，升级到 Python 3.13，完善 Ruff 检查 → RUN-14

## Core 运行时契约

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `CORE-12` | **已提交 Turn 事件流** — 新增权威的已提交 Turn 发布，消费者各有游标，与临时感知观测和模型 Run 的身份相区分。 | done | — | 2026-10 | Release 文档：Runtime Capabilities and Committed Turns |
| `CORE-13` | **规范输出与投递边界** — 区分执行信号、规范的模型／工具记录和面向用户的输出投递，打断精确，投递状态有界。 | done | — | 2026-10 | Release 文档：Runtime Capabilities and Committed Turns |

## RTC

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RTC-05` | **独立的 RTC 包** — LiveKit 媒体适配器移到 `avatar-rtc`，应用所有权归 Host，Core 媒体契约与传输无关。 | done | — | 2026-10 | Release 文档：Native Host and RTC Ownership |
| `RTC-06` | **原生媒体与转录投递** — 新增原生的文本、音频、状态和转录适配器，异步生命周期、按播放节奏推进的字幕、打断隔离和精确的输出身份。 | done | — | 2026-10 | Release 文档：Realtime Speech, Commentary, and Transcript Delivery |

## Prompt 与上下文

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `CTX-10` | **按查询截取的上下文与原生续接** — 一次截取 Turn 的 State 和不可变的生成前缀；之后的模型／工具步骤继续时，不会悄悄改变原来的感知边界。 | done | — | 2026-10 | Release 文档：Native Model, Provider, Context, and Tool Execution |
| `CTX-11` | **口语优先的回答与过程说明** — 音频输出开启时选择自然的口语回答；支持可选的、用户可见的、针对任务的工具前说明，不暴露内部推理。 | done | — | 2026-10 | Release 文档：Realtime Speech, Commentary, and Transcript Delivery |

## 运行时与 Host

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RUN-11` | **原生应用 Host** — `avatar-host` 负责统一的 CLI、应用服务、进程监管、托管执行、准入与收尾，以及 RTC 会话接入的生命周期。 | done | — | 2026-10 | Release 文档：Native Host and RTC Ownership |
| `RUN-12` | **原生 Loop 与运行时能力** — 移除 SDK 前台执行，引入可调用的能力绑定，验证原生 Provider 流式输出、工具策略和权威的模型／工具记录。 | done | — | 2026-10 | Release 文档：Runtime Capabilities and Committed Turns; Native Model, Provider, Context, and Tool Execution |
| `RUN-13` | **由处理器使用的 Foundation 服务** — Context、Loop、Provider 和 Voice 提供共享运行时服务，使用它们的插件保留各自的业务逻辑和生命周期。 | done | — | 2026-10 | Release 文档：Three-layer Plugin Workspace and Model Initialization |
| `RUN-14` | **Python 3.13 工具链** — 统一 Python 3.13 的包元数据、workspace 锁文件、Ruff／pre-commit，以及 CI 的构建、安装和适配器检查。 | done | — | 2026-10 | Release 文档：Python 3.13, Packaging, and Quality |
| `RUN-24` | **统一的 workspace 布局** — 环境数据、用户、图、Memory 记录、会话、索引、日志和缓存使用同一套 workspace 布局。 | done | — | — | Release 文档：Workspace, Logging, and Diagnostics |
| `RUN-25` | **插件注册与 runner 初始化时解析模型** — `AvatarModulePlugin` 注册与运行时插件实例分离；移除预下载步骤，启用的 runner 在初始化时解析模型；统一模型代码与缓存目录。 | done | — | — | Release 文档：Runtime Capabilities and Committed Turns; Three-layer Plugin Workspace and Model Initialization |
| `RUN-26` | **三层插件 workspace** — `avatar-plugins` 分为 Foundation、Perception 和 Tools 三层。 | done | — | — | Release 文档：Three-layer Plugin Workspace and Model Initialization |
| `RUN-27` | **结构化的 Host 日志** — 简洁的 Host 横幅，以及一致的时间、级别、源码位置、进程和消息格式。 | done | — | — | Release 文档：Workspace, Logging, and Diagnostics |
| `RUN-28` | **AvatarRuntime 的创建与关闭** — `AvatarRuntime.create()` 由已激活的资源组合出运行时，`aclose()` 将其关闭。 | done | — | — | Release 文档未逐条列出；由 `a92ff4e1`（2026-09-27）引入，早于 v0.6.8 tag；相关：EXE-01 |

## Status

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `STS-06` | **原生执行与投递状态** — 区分模型／工具进度、本地输出投递失败、打断和就绪；通用的思考播报改为可选，不再总是说出来。 | done | — | 2026-10 | Release 文档：Realtime Speech, Commentary, and Transcript Delivery |

## Interaction Router

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `RTR-11` | **由处理器持有的 Router 配置** — Addressing 和 Turn Taking 移到各自处理器的目录和配置下，与独立管理的语音处理器并列。 | done | — | 2026-10 | Release 文档：Highlights (processor-owned Router) |
| `RTR-12` | **流式语音与字幕同步** — 新增有界的 PCM 合成与预取、改进的语音分句、按播放节奏发布的转录，以及相互独立的异步音频与字幕传输。 | done | — | 2026-10 | Release 文档：Realtime Speech, Commentary, and Transcript Delivery |

## Memory

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `MEM-16` | **由处理器管理的 Memory 运行时** — 独立管理对话、工具、环境和检索能力，消费权威的已提交 Turn 和规范的模型／工具记录。 | done | — | 2026-10 | Release 文档：Processor-owned Persona and Memory |
| `MEM-17` | **统一的 Memory 存储与导出** — 在同一 workspace 布局下，分开全局主 Memory 记录与按 owner／episode／context 的 Markdown 投影、派生索引和图命名空间。 | done | — | 2026-10 | Release 文档：Workspace, Logging, and Diagnostics |

## Persona

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `PER-18` | **由处理器管理的 Persona 运行时** — 具体的 Profiler、Speaker 和 Face 业务逻辑、配置、Provider 和生命周期移到 Persona 插件；Agents 保留抽象契约。 | done | — | 2026-10 | Release 文档：Processor-owned Persona and Memory |
| `PER-19` | **按需初始化模型** — 统一处理器的模型缓存与解析，只初始化启用的 runner，不再有单独的模型下载命令。 | done | — | 2026-10 | Release 文档：Three-layer Plugin Workspace and Model Initialization |

## MCP

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `MCP-07` | **MCP 工具搜索过滤** — `tool_search` 支持动态 `top_k`、服务器过滤和工具类别过滤（由 MCP `readOnlyHint` 得出的 `read`／`write`／`unknown`），作为 LanceDB 预过滤执行。 | done | — | 2026-10 | Release 文档未逐条列出；在 v0.6.8 tag 之前合入（#11） |
| `MCP-08` | **MCP compact／raw 输出模式** — `tool_call` 支持 `output_mode="compact"`（截断结果、不回显参数）和 `"raw"`（默认），控制长工具结果。 | done | — | 2026-10 | Release 文档未逐条列出；在 v0.6.8 tag 之前合入（#11） |
| `MCP-09` | **MCP `refresh_tools`** — 新增 `refresh_tools` 操作，重新加载 MCP 工具并同步 LanceDB 索引，无需重启 worker。 | done | — | 2026-10 | Release 文档未逐条列出；在 v0.6.8 tag 之前合入（#12） |
| `MCP-10` | **MCP 日志脱敏** — 从 MCP 日志（包括 `httpx`／`mcp.client.*` 日志）中去除 token、API key、密码、授权头和 URL 中的凭据。 | done | — | 2026-10 | Release 文档未逐条列出；在 v0.6.8 tag 之前合入（#13） |
