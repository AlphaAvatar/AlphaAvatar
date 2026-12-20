# Claude Code：Batch 3（管理功能）——第一阶段：长操作的恢复与幂等（2026-12-20）

Batch 3 的范围见 [Roadmap 交付计划](../../../ROADMAP/v0.7.0/README-zh.md#pn-v070-plan)：Setup、配置原文编辑与安全保存、默认 bundle、凭据、Doctor、Avatar 启停和更新，先做长操作的恢复与幂等。本日志记录 Batch 3 的全部阶段；本节为第一阶段。

## 0. 基线与范围

- **基线**：本地与远端都在 `ea270d72ee6de9ab43b639c24eb4bec516599e94`（`dev/v0.7.0`），开始时工作区干净；已重读编码规范。
- **STT 收尾**：本轮审查已通过；CI 见 [STT 日志 §13](../2026-12-19/claude-code-stt-concurrency-zh.md)：`bb8f3aff`、`47d975ed` 全部通过，`ea270d72` 的 Quality 通过；Roadmap VOI-03 改为 `implemented`，分别写明审查、自动验证和 CI。
- **第一阶段范围**：Host 长操作（Avatar 启动、停止，配置检查，Doctor）的幂等与恢复，App 的发起与读回服务，以及相应的测试、真实 Host 验证和文档。管理页面属于后续阶段。
- **边界**：不提交、推送或发布；不做桌面核验、系统授权或攻击性验证；依赖方向不变（RTC → Core、Agents → Core、Host → Agents），本阶段只改 Host 管理服务、Agents 的文件工具和 App。

## 1. 现有实现的核对

- **Host**（`components/operations/operations.py`）：
  - 操作只在内存中，Host 重启后全部消失。
  - `Idempotency-Key` 按操作种类保存在内存，不比较请求内容和调用者；只要操作记录仍保留（运行中或最近结束的 64 个），就返回同一操作。
  - 任务在首次运行前被取消时，协程不会进入 `_run` 的 `try`，记录会停在 `cancel_requested`，任务也不会从表中移除（见 4.1）。
- **已有的可复用部分**：操作 ID、进度、结果、取消、`?wait=` 等待；配对一侧已有“由调用者生成操作 ID、应答丢失时按 ID 查询”的做法（`pairing.code_operation`、`local_operation`），格式为 22 个 base64url 字符。
- **App**：
  - `HostClient` 没有任何发起或读取长操作的方法。
  - 已有 `held-changes.ts` 的模式：在共享存储锁下先记下再发送，用 `sent` 区分“未发出即失败”和“结果未知”，只读回、不重发。
  - 连接监督的 `operate` 每次都确认 Host 身份，且只发送一次。

## 2. 行为设计

请求 ID（`Idempotency-Key`）由调用者生成，22 个 base64url 字符，对应一个调用者的一次请求。

| 情形 | Host | App |
| --- | --- | --- |
| 重复提交（同一调用者、同一接口、解析后同样的请求体） | 返回它当初启动的操作，不论状态，不再执行 | 只在 Host 的记录证明从未被接受时才重发同一请求 |
| 内容冲突（换了调用者、接口或请求体） | `request_conflict`（409，`details` 给出那个操作），不执行 | 视为拒绝，放下记录 |
| 首次应答丢失、尚未拿到操作 ID | 操作在应答之前、工作开始之前已写入磁盘；`GET /api/operations/requests/{key}` 按请求 ID 读回 | 记录保留，状态“结果未知”；读回得到操作就继续跟踪 |
| 读回没有记录 | 附带记录的当前位置（`epoch`、`sequence`、`forgotten_through`） | 只有请求前读到的位置 `epoch` 相同、`sequence` ≥ 现在的 `forgotten_through`，才算“从未被接受”；否则“未知”：按现状读取它所作用的对象，是否重新发起由用户决定 |
| 断线、重连、离开页面 | 操作属于 Host，不受影响 | 只停止等待，从不隐式取消 |
| App 重启 | — | 保留的请求在 App 的记录中，重新读回 |
| Host 正常停止 | 运行中的操作照旧被取消（`the Host is stopping`），结果写入记录 | 读回得到 `canceled` |
| Host 被强制结束、断电 | 重启后，未结束的操作记为 `interrupted`（新的终止状态，错误码 `interrupted`）：不知道它改变了什么，不说它没有执行 | 读回得到 `interrupted`，按现状读取 |
| 记录淘汰 | 最近结束的 64 个保留完整；之后最多再保留 1024 个，只记结束情况、不留结果（重复这样的请求以 `operation_ended` 拒绝）；更早的遗忘，`forgotten_through` 随之推进 | 读回得到 `ended`，或按位置规则判定 |
| 记录损坏 | 无法读取的文件改名为 `<name>.unreadable` 放在一边，记录开始新的 `epoch` | 旧的读取位置不再能证明任何事，一律“未知” |
| 写入记录失败 | `operations_unavailable`（503），不执行 | 视为拒绝 |
| 权限变化 | 读回与读取一样需要 `manage`；缺少时 `forbidden`，被撤销时 `unauthorized` | 记录保留，结果仍未知 |
| 取消与完成竞争 | 只有工作结束才是终止状态；已结束再取消返回 `operation_ended` | 取消只由用户明确发起，且操作仍可能以别的方式结束 |

不承诺所有操作都能自动续跑：Host 重启后不会重新执行 `interrupted` 的操作。

## 3. 实现

### 3.1 Host

- **记录**（新增 `components/operations/journal.py`）：
  - 目录为 `settings/host/operations/`（`HostPaths.operations_dir`，0700）。每个保留完整的操作一个文件（0600，含结果），`ended.json` 记录只留结束情况的操作，`journal.json` 记录 `epoch` 和 `forgotten_through`。
  - 接受时与结束时写入，取消请求时也写入；运行状态、阶段和进度只在内存中。
  - 写入用 `write_text_atomic(..., durable=True)`：为共享工具新增可选的 `durable`，对文件和目录做 fsync，以便记录在断电后仍保留；其他调用方不变。
  - 读取时，未结束的操作记为 `interrupted`；无法读取的内容放在一边，并开始新的 `epoch`。
- **操作**（`operations.py`）：
  - `start(kind, work, *, request, check, started)` 是唯一的入口：重复检查、组件自己的检查（`check` 抛出即拒绝）、写入记录、登记、通知组件（`started`）、创建任务。这些在一个任务里一次完成，一个接一个；调用者被取消时也会做完。
  - 写入记录期间 Host 开始关闭的，记为 `canceled`，工作从不开始。
  - 操作结束时立即在内存中修剪，然后写入；写入不受任务取消影响，`aclose` 会等待全部写入完成。
  - 读回 `lookup`，按 ID 读取时对只留结束情况的操作给出 `details.ended`，列表附带 `journal`。
  - `requested()` 校验请求 ID 的格式，确定调用者（`owner` 或 `device:<id>`），计算接口和解析后请求体的 SHA-256 作为指纹：只保存哈希，不保存请求体（`config check` 的覆盖项可能含值）。
- **组件**：Avatar 的启动和停止、`config check`、Doctor 改为异步，传入 `OperationRequest`；原先在调用者一侧的拒绝条件改为 `check`，运行状态的登记改为 `started`。
- **API 与契约**：
  - 新增接口 `operations.request`；新增模型 `RequestedBy`、`Journal`、`EndedOperationView`、`OperationRequestAnswer`；操作模型新增 `key`、`requested_by`；列表新增 `journal`。
  - 新增错误码 `operations_unavailable`（503）；四个发起操作的接口增加 `request_conflict`、`operation_ended`、`operations_unavailable`。
  - `IDEMPOTENT` 说明改为比较请求内容和调用者、跨重启保留、应答前记录。
  - `SEMANTIC_REVISION` 改为 8，协议版本 `344b5a9b7ccf9caa`。
- **CLI**：`ENDED` 终止状态列表加入 `interrupted`（`client.settle` 与 `host` 的阶段显示），CLI 跟随的操作在 Host 重启后也能结束。

### 3.2 App

- **协议**：`pnpm protocol` 重新生成 `generated.ts`。
- **`HostClient`**：新增 `startOperation(ask, key)`（带 `Idempotency-Key`）、`operations(kind)`、`operation(id, wait)`（等待时 HTTP 超时相应加长）、`cancelOperation(id)`、`operationRequest(key)`。
- **`services/operations/held-operations.ts`**：按已保存的 Host 保存请求（请求 ID、接口与请求体、发起前读到的位置、操作 ID、发起时间），键为 `alphaavatar.operations`，在共享存储锁下整体写入，用 zod 校验；无法读取时报 `corrupt`，从不当作空。
- **`services/operations/host-operations.ts`**：`ask`（先记下，再发送一次）、`recover`（按请求 ID 读回，从不重发）、`neverAccepted`（位置规则）、`resend`（只在证明从未被接受之后）、`follow`（等待到结束，停止只停等待）、`cancel`（只由用户明确发起）、`settle`。
- **运行时**：`services.operations` 与 `services.changes` 并列。页面的接入属于后续阶段。

## 4. 发现并修复的问题

### 4.1 任务首次运行前被取消，记录停在 `cancel_requested`（原有缺陷）

- 原因：asyncio 在协程开始前取消任务时，协程从未进入 `_run` 的 `try`，记录不会结束，任务也不会从表中移除。
- 修复：任务的完成回调发现记录未结束时，把它记为 `canceled` 并写入。现在接受流程在调用者恢复前就已创建任务，这条路径只在 Host 关闭的边界上出现，作为兜底保留。

### 4.2 关闭时取消了正在写入结束状态的任务（本轮测试中发现）

- 现象：`aclose` 取消仍在 `_tasks` 中的任务，刚结束的操作正在写入结束状态，修剪写入因此被跳过，已放弃的完整记录文件留在磁盘上。
- 修复：结束状态的写入作为独立任务运行，并加以保护；`aclose` 等待全部写入。

### 4.3 接受流程不是原子的（设计时发现）

- 最初的做法是组件持锁、先查重复、写入，再登记。如果调用者在写入后、登记前被取消，磁盘上就会留下一条从未执行的记录，重启后被说成 `interrupted`。
- 改为 `Operations.start` 在一个受保护的任务中完成整个接受流程（见 3.1）。

## 5. 验证

### 5.1 离线

- **Host 定向**：`tests/management/operations/` 19 项（新增 `test_requests.py` 11 项：重复与并发重复、调用者/请求体/接口冲突、应答前记录及文件权限、强制重启后 `interrupted` 且不重新执行、完整/只留结束/遗忘三级保留与重启后一致、位置规则、损坏后放在一边并开始新 `epoch`、写入失败时拒绝且不执行、读回的权限、关闭时接受的操作记为取消且不开始、取消与完成竞争）。
- **Host API**：`test_host_service.py` 新增一项，经真实路由与两次 Host 进程：同一请求 ID 返回同一操作、冲突 409、格式错误 400、读回、未发送的请求为 none 且位置证明从未被接受、未认证 401；重启后同一请求返回已结束的同一操作，Avatar 不会再次启动。
- **迁移**：Avatar、配置检查、Doctor 的同步调用改为 `await`；语义版本测试改为至少 7。
- **App**：`pnpm test` 1465 项通过（含新增 `host-operations.test.ts` 7 项：先记下再发送、拒绝即放下、应答丢失后读回且不重发、位置规则与证明后重发同一请求、只留结束情况、App 重启后仍可找到而权限拒绝时保留、跟踪到结束且停止等待不取消）。`typecheck`、`lint`、`protocol --check` 通过。
- **全仓库**：见 5.3。

### 5.2 真实 Host

- **App 集成测试**（`pnpm test:integration`，用本工作区的 `alphaavatar host start` 启动真实 Host 进程）：9 个文件、86 项全部通过。
- **新增 `operations.integration.test.ts`**，5 项：
  - 一个请求 ID 只对应一个操作，另一请求用同一 ID 被拒绝；
  - 应答丢失后，Host 正常重启、App 也重启，仍能读回且不重发；
  - 只有记录证明时才判定从未被接受，之后重发同一请求只得到一个操作；
  - Host 在 Doctor 运行中被 SIGKILL，重启后该操作为 `interrupted`；
  - 只有 `pair` 的设备读回被拒（403），被撤销的设备被拒（401），记录仍保留，另一台有 `manage` 的设备可以读回。
- 测试辅助 `RunningHost` 新增 `kill()`：SIGKILL，保留 home。
- **契约答案**：用真实 Host 重新录制 14 个（协议版本变化），新增 `operation-request.json` 及对应的契约检查。

### 5.3 检查

- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1833 passed（8 分 47 秒）。
- **检查**：
  - `uv lock --check`、`check_workspace.py`（16 个成员）、`ruff check .`、`ruff format --check .`（981 个文件）通过；
  - `check_docs.py` 108 份，0 个问题；`git diff --check` 通过；
  - App：`typecheck`、`lint`、`protocol --check` 通过。
- **文档站**：从带本轮改动的本地克隆构建（在临时克隆中提交，因为构建读取已提交的版本；检查脚本用工作区的 Python 3.13），76 个测试通过，check-export 858 个地址，文档站仓库没有改动。
- **清理**：没有残留的 `__pycache__`；真实 Host 测试的 home 由测试自己删除。

## 6. 剩余边界

- **页面**：管理页面（Setup、配置编辑、默认 bundle、凭据、Doctor、Avatar 启停、更新）尚未使用这些服务。页面再次显示时如何读回保留的请求、何时在证明后自动重发、结果未知时怎样提示，随页面实现。
- **桌面窗口**：本机 Host 的窗口经 `LocalLink` 只允许列出的读取，尚不能发起操作，也不能读回（`/api/operations/requests/{key}` 不在允许列表中）。需要时与窗口的管理页面一起加入。
- **CLI**：`alphaavatar start` 通过本地 socket 发起时不带请求 ID，行为与之前相同。
- **不自动续跑**：`interrupted` 的操作不会被 Host 重新执行；恢复依据实际状态。
- **保留规模**：结果随完整记录保存（Doctor 报告每份约 200 KB，最多 64 份）；只按数量限制，没有按字节限制。
- **记录位置的使用**：App 需要在发起前读过一次操作列表，才能在没有记录时证明“从未被接受”；没有读过时一律视为“未知”。

## 7. 状态

- 第一阶段的实现、离线测试和真实 Host 验证已完成，停在审查；不提交、推送或发布。
- 下一阶段在审查通过后，复用已有的配置服务依次实现 Setup、配置原文编辑与安全保存、默认 bundle、凭据、Doctor、Avatar 启停和更新。
