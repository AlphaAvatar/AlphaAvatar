# v0.8.0 · 独立于交互连接的 Avatar 执行

- **发布**：planned
- **摘要**：让 Avatar 的执行独立于交互连接：Episode、持久与定时的 Context、暂停与恢复、唤醒与休眠、恢复、多设备连续使用，以及由 Reflection 插件承载、使用自有存储的 Dream。
- **重点**：交互连接的生命周期与 Avatar 执行生命周期分离。
- **顺序**：执行与连接分离（EXE-01）→ Episode 与 Context（EXE-02、EXE-03、EXE-10、EXE-11、EXE-04）→ 后台工作、暂停与恢复（EXE-15、EXE-05、EXE-06）→ Dream 与 Reflection（EXE-07、RFL-01、RFL-05～RFL-09）→ 多设备连续使用（EXE-12～EXE-14）→ 恢复（EXE-09）。
- **待定**：本版本中跨设备的数据是否超出"一个权威存储加远程访问"（EXE-13）。
- **背景**：当前已有的标识和建议语义见[执行生命周期](#pn-execution-lifecycle)和 [Reflection 与 Dream](#pn-reflection-dream)。

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `EXE-01` | **执行生命周期与连接分离** — 让 Avatar 拥有独立于交互连接的执行生命周期。 | planned | — | — | 感知和推理从会话移到执行，会话只是接入执行。见[执行生命周期](#pn-execution-lifecycle)；相关：RUN-19、RUN-28 |
| `EXE-02` | **Episode 管理** — 把 Episode 作为 Avatar 的活跃运行周期来管理。 | planned | — | — | 只有在有效交互已经超时、没有待处理的已接收输入、也没有必须继续且尚未到安全暂停点的工作时，Episode 才结束。`episode_id` 已存在，但没有这一生命周期 |
| `EXE-03` | **持久化 Context** — Context 可以跨会话和 Episode 持续存在。 | planned | — | — | Context 有自己的状态（运行、等待、暂停、结束），存在不等于正在运行。`context_id` 已存在，但不会持久保存工作 |
| `EXE-10` | **Context 的继续与派生** — 继续未完成的任务时保留 `context_id`，并把它的执行关联到下一个 Episode；从已有任务派生的任务使用新的 `context_id`，关联到它的来源。 | planned | — | — | 通过 `parent_context_id` 或其他明确的来源关系关联；两者都不叫"继承 Context" |
| `EXE-11` | **定时 Context** — 等待定时触发的 Context 继续存在，但不让当前 Episode 保持开启，触发时再运行。 | planned | — | — | 相关：EXE-06 |
| `EXE-04` | **执行关联与执行层 run_id** — 在 Context 和 Episode 之间关联执行；把 `run_id` 扩展到执行状态、追踪、重试和恢复。 | planned | — | — | 每次恢复都是一次新的 run，关联到上一次。run 的执行关联写明它在哪个 Episode 中执行，可以没有，例如 Avatar 休眠时运行的 Dream。`run_id` 已用于标识一次 Loop Run；早先的讨论把这一项放在 0.7.1 |
| `EXE-15` | **runtime 中的后台工作** — 交互之外的工作共用一套机制：优先级、预算、新的有效输入在安全点抢占，以及各平台的执行时段。 | planned | — | — | 定时 Context 和 Dream 都使用它；它们的业务逻辑和存储仍归各自的所有者 |
| `EXE-05` | **暂停与恢复** — 任务的暂停与恢复。 | planned | — | — | 在安全暂停点暂停，并留下检查点；Dream 也在同样的点让出（EXE-15） |
| `EXE-06` | **基础的唤醒与休眠** — 基础的自动唤醒和休眠。 | planned | — | — | Host 尚未实现休眠／唤醒 |
| `EXE-07` | **Dream** — 引入 `dream_id`：Dream 是可配置的后台活动，不与 Episode 一一绑定，可以处理多个 Episode 的材料；新的有效输入优先，Dream 在安全边界暂停或取消。 | planned | — | — | 由 Reflection 插件承载（RFL-01）。运行 Dream 不创建 Episode。见 [Reflection 与 Dream](#pn-reflection-dream)；相关：RFL-02 |
| `RFL-01` | **Reflection 插件** — 引入 Reflection 插件：承载 Dream 的插件，有自己的处理流程和持久化存储。 | planned | 🔸 | — | 放在感知插件层：`avatar-plugins/perception/avatar-plugins-reflection/`。配置、Provider、Prompt、Schema、生命周期、处理流程和存储都在插件内，通过明确的接口与 Memory、Persona 等模块协作；可以借用 runtime 的后台工作机制（EXE-15）。取代"Dream 产物只能通过 Memory 保存"的旧规则。原长期条目：构建 Reflection 插件 Alpha，总结近期记忆、工具结果、失败、重复的用户需求和行为改进 |
| `RFL-05` | **Reflection 存储** — Reflection 自有的存储：Dream、所用材料的引用、进度与检查点、结果及其关联；按所有者查询，按版本迁移。 | planned | — | — | 材料只引用并记下版本，不复制；结果保留证据。存储位置加入 Avatar 工作区的路径 API |
| `RFL-06` | **Dream 流程** — 触发、选材、分阶段执行与检查点、暂停与取消，以及恢复。 | planned | — | — | 只有支持这个 Dream 的存储 Schema 和检查点 Schema 的节点才能恢复它；否则交给兼容的节点，或者先经过明确的迁移。Prompt 或模型变化时重做受影响的阶段，另作决定。写入带有 `dream_id` 键，恢复后的 Dream 不会重复写入 |
| `RFL-07` | **Reflection 接口** — 通过所有者的接口读取 Memory、Persona、Context 和执行记录；通过所有者的写入路径提出修改；让 Context 等模块读取 Reflection 的结果。 | planned | — | — | 各模块的数据归各自所有：Memory 接受的归 Memory，Reflection 的结果归 Reflection。相关：RFL-04 |
| `RFL-08` | **跨设备的 Reflection** — 每个 Avatar 一个权威的 Reflection 存储，每次读取都检查所有者；在其他节点恢复的 Dream 同一时间只有一个所有者。 | planned | — | — | 带 epoch 的租约阻止过期的所有者写入；读不了 Dream 的 Schema 的节点交出它，不自行重做。相关：EXE-13、EXE-14 |
| `RFL-09` | **各平台运行 Dream** — 有设备内 runtime 的平台在本机运行 Dream；只有客户端的平台通过它连接的 runtime 使用。实际执行服从各平台的资源与生命周期限制，依靠检查点、暂停、恢复和延后执行。 | planned | — | — | 不承诺任何平台都能在后台常驻：Web 页面关闭、iOS 应用被挂起都会中断 Dream，它之后恢复，或者由兼容的节点接手。这不表示 App 第一批要实现设备内 runtime。相关：EXE-15 |
| `EXE-12` | **切换交互设备** — 一台设备断开，另一台接入同一个执行。原 Episode 仍活跃时，新会话接入它；已经结束时，创建新的 Episode，Context 保留 `context_id`，并新增指向新 Episode 的执行关联。 | planned | — | — | 验收覆盖短间隔切换（同一个 Episode，不重复 Turn）和超时后重新接入（新的 Episode，同样的 Context，从检查点继续）；未播放的音频不重放。不移动数据，也不移交执行所有权。相关：EXE-01、EXE-02 |
| `EXE-13` | **跨设备的持久数据** — 一个 Avatar 的 Memory、Persona、Reflection 和 Context 数据：一个权威存储、其他设备带版本的访问，以及权限。 | planned | — | — | 与切换设备、移交执行是不同的机制；不包括复制和离线合并 |
| `EXE-14` | **移交执行所有权** — 在安全点把一个 Context 或 Dream 的执行从一个节点移到另一个节点，同一时间只有一个所有者。 | planned | — | — | 留下检查点，租约随新的 epoch 移交，新的 run 关联到上一次；单纯断开连接不会移交。相关：ARCH-01 |
| `EXE-08` | **会话创建等待** — 新会话创建时不应让用户长时间等待。 | planned | — | — | 目前每次 dispatch 都启动一个执行进程并装配会话；Doctor 以 `session_ready` 报告这段耗时；原笔记中的 LiveKit Agents room 创建方式已在 v0.6.8 移除 |
| `EXE-09` | **停机后的恢复** — Host 停止后的数据恢复。 | planned | — | — | 持久执行恢复尚未实现 |
| `QA-05` | **v0.8.0 的 Agent 测试** — 基于 Agent 的缺陷查找和测试。 | planned | — | — | — |

<a id="pn-execution-lifecycle"></a>
## 执行生命周期（EXE-01～EXE-15，v0.8.0）

**现状**（[标识参考](../../identifiers-zh.md)、[Host README](../../../avatar-host/README.md)）：

- `PerceptionRuntime` 是 session-scoped 的，内部感知事件带有 `session_id`。因此现在的 session 既是交互连接，也是感知和推理所在的执行域。把二者分开是 EXE-01 的核心。
- `avatar_id`、`session_id`、`episode_id`、`context_id` 和 `parent_context_id` 已经存在。`StateRuntime` 默认为每次执行生成新的 `episode_id` 和 `context_id`，Memory 的 scope 复用它们。它们并不让工作持久化或可恢复。
- `run_id` 已经存在，标识一次 Loop 的模型／工具运行；Host 的 `execution_id` 标识一个托管的执行进程。早先的讨论建议在「0.7.1」引入执行层 `run_id`；按本次安排，这是 v0.8.0 的 EXE-04，是对现有字段的扩展。
- 还没有 `dream_id`。`MemoryScopeKind.DREAM` 已定义，但没有任何地方产生它。
- Host 每次执行只支持一个接入；重新接入、持久执行恢复和休眠／唤醒都没有实现。
- 每次 dispatch 都会启动一个执行进程，先装配会话才能就绪（EXE-08）。原笔记所说的 LiveKit Agents room 创建方式已在 v0.6.8 移除。

**建议语义**（未实现）：

| 标识 | 建议语义 | 生命周期边界 |
| --- | --- | --- |
| `avatar_id` | 持续存在的 Avatar 身份，也是 Avatar-owned memory 的所有者。 | 跨 episode、session、context 保持稳定。 |
| `episode_id` | Avatar 一次活跃、清醒的运行周期。 | 不由某个用户断连直接结束。 |
| `session_id` | 一次交互接入会话，例如实时房间、终端连接。 | 接入结束，不等于 Avatar 停止工作。 |
| `context_id` | 一项持续工作的上下文，例如交互、任务、监控、规划。 | 可以跨 session，也可以跨 episode；继续同一任务时保持不变。 |
| `parent_context_id` | 派生任务所来自的 Context。 | 派生新 Context 时设置；继续任务时从不设置。 |
| `run_id` | 一次实际执行，用于执行状态、trace、重试和恢复追踪。 | 与逻辑任务分离；一个 Context 或 Dream 可以有多次 run，每次恢复都是新的 run。 |
| `dream_id` | 一次 Dream：由 Reflection 插件承载的后台反思、整理活动。 | 不与 episode 绑定；可以处理多个 episode 的材料；它的 run 可以不在任何 episode 中执行；出现新的有效输入时暂停或取消。 |

**规则**（2026-11-30 修订）：

- 继续同一个未完成任务：保留原来的 `context_id`，新增它与下一 episode 的执行关联。从已有任务派生新任务：创建新的 `context_id`，通过 `parent_context_id` 或其他明确的来源关系关联前一个 context。这两者不能都叫「继承 context」，否则恢复、权限和历史追踪会混在一起。
- 只有同时满足三个条件，episode 才结束：有效交互已经超时；没有待处理的已接收输入；没有必须继续运行、尚未到安全暂停点的工作。
- 一个等待下次定时触发的 context 可以继续存在，但不阻止当前 episode 结束。Context 存在，不等于 Context 此刻正在执行。
- 正式引入 `dream_id`。Dream 不与 Episode 一一绑定，不是「一个 episode 结束 → 必须立即创建一个 dream → dream 完成才能再次醒来」。Dream 是可配置的后台整理活动，可以聚合多个 episode 的材料；出现新的有效输入时，前台交互优先，Dream 在安全边界暂停或取消。
- 后台工作（包括 Dream 和定时 context）共用 runtime 的一套机制，负责优先级、预算、抢占和各平台的执行时段（EXE-15）；工作做什么、存什么，仍归它的所有者。
- 同一个 Avatar 在多台设备上连续使用，涉及三种不同的机制，不能合成一种：切换交互设备（EXE-12：一个会话断开，另一个接入同一个执行，其他都不移动；原 episode 仍活跃时沿用，已结束时创建新的 episode，context 保留 `context_id` 并新增执行关联）；跨设备的持久数据（EXE-13：一个权威存储、带版本的访问、权限）；移交执行所有权（EXE-14：正在运行的 context 或 Dream 在安全点移到另一个节点，同一时间只有一个所有者）。
- 已取代：早先「Dream 产生的内容全部通过 Memory 提交路径写入、不建立 Dream 自己的存储」的规则。Dream 由 Reflection 插件承载，插件有自己的存储，见 [Reflection 与 Dream](#pn-reflection-dream)。

<a id="pn-reflection-dream"></a>
## Reflection 与 Dream（RFL-01、RFL-05～RFL-09、EXE-07，v0.8.0）

**现状**：`avatar-agents/alphaavatar/agents/reflection/` 是空包；还没有 Reflection 插件、`dream_id` 和 Dream 调度。`MemoryScopeKind.DREAM` 已定义，但没有任何地方产生它。

**建议设计**（未实现）：

- **独立的插件**：Reflection 是感知插件层中的一个插件包（`avatar-plugins/perception/avatar-plugins-reflection/`），像 Memory、Persona 一样通过入口点发现，通过明确的接口与它们协作，各自维护自己的数据。配置、Provider（通过 Provider 插件执行结构化任务）、Prompt、输出 Schema、生命周期和存储都在插件内；公开的结果类型放在 `alphaavatar.agents.reflection`。它借用 runtime 的后台工作机制（EXE-15）决定什么时候运行，但运行什么由它自己决定。
- **Dream 流程**：触发条件（Episode 结束、新材料足够多、定时、资源空闲、明确的请求）只让 Dream 成为可运行的。按游标从多个 Episode 中选材并按所有者过滤，然后分阶段执行，每个阶段结束时留下检查点。新的有效输入让它在下一个安全边界暂停。只有支持这个 Dream 的存储 Schema 和检查点 Schema 的节点才能恢复它，否则交给兼容的节点，或者先经过明确的迁移。材料仍然有效时从检查点恢复，否则重新选材；Prompt 或模型变化时重做受影响的阶段，另作决定。
- **自有存储**：Avatar 工作区中的一个权威存储，保存 Dream、所读材料的引用（带版本，不复制）、检查点、结果及其证据、结果之间以及结果与 Episode、Context、run 之间的关联，以及向其他模块提出的修改。Schema 按版本向前迁移；证据被删除的结果会被撤回或重新推导。
- **标识**：一个 `dream_id` 覆盖它的多次 run（`run_id`，每次执行或恢复一个），并通过材料引用任意多个 Episode 和 Context。run 在哪个 Episode 中执行单独记录，可以没有；不为运行 Dream 创建 Episode。Dream 提出的后续工作是由它派生的新 Context。
- **接口与归属**：Reflection 通过所有者的接口、在所有者的检查下读取 Memory、Persona、Context 历史和执行记录，只写自己的存储。它提出的记忆或画像修改通过 Memory、Persona 自己的写入路径提交，被接受后归该模块所有。Context 在准备查询时读取 Reflection 的结果。
- **设备**：每个 Avatar 一个权威存储（EXE-13）；一个 Dream 同一时间只有一个所有者节点，用带 epoch 的租约保证过期的所有者不能写入（EXE-14）。读取时沿用结果所依据数据的所有者检查。
- **平台**：所有平台都支持 Dream：有设备内 runtime 的平台在本机运行，只有客户端的平台通过它连接的 runtime 使用。桌面和服务器上的 Host 可以按计划随时运行。手机只能使用系统给出的后台时段（iOS 的后台任务可能被推迟或终止），Web 页面只在打开时存在，所以在这些平台上运行的 Dream 要频繁留下检查点，之后恢复或由兼容的节点接手，不假定一个时段内能完成。
