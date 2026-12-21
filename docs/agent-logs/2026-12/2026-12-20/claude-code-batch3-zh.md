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
- **`services/operations/held-operations.ts`**（3f5fa63 复核后，请求体改为按秘密保存，记录只保留元数据与哈希，见 8.1）：按已保存的 Host 保存请求（请求 ID、接口与请求体、发起前读到的位置、操作 ID、发起时间），键为 `alphaavatar.operations`，在共享存储锁下整体写入，用 zod 校验；无法读取时报 `corrupt`，从不当作空。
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

## 8. 3f5fa63 复核修复（2026-12-20）

### 8.0 开始状态与范围

- 本地与远端都在 `3f5fa63f2c03b87fce7537b8859f4091e101b186`（用户提交的第一阶段），开始时工作区干净。
- 复核指出 4 个可复现的问题，要求先修复再进入管理页面。本轮只修这 4 项并补回归测试，暂不接入页面。

### 8.1 P1：请求中的凭据以明文存入 App 的普通存储

- **原因**：`held-operations.ts` 保存完整的 `ask.body`，落在普通记录中（Web 为 localStorage，iOS 为 AsyncStorage）。合法的覆盖项（如 `memory.vdb_config.api_key=...`）会原样写入，违反 SecretStore 的边界。
- **修复**：
  - 记录只保存请求的元数据：接口、请求体文本的 SHA-256、读取位置、操作 ID、发起时间。
  - 请求体（实际发送的 JSON 文本）作为秘密保存在 SecretStore 中，名称为 `alphaavatar.operation.<请求 ID>`，保存方式与该 Host 的凭据相同（凭据只保存在当前会话时，请求体也只保存在当前会话；平台不支持该方式时，按平台的保存方式）。
  - 先写请求体，再写记录；记录写入失败时删除请求体。放下请求时先删记录，再删请求体，并清除所有没有记录指向的请求体。
  - 重发时只使用哈希相符的请求体；请求体已随会话消失或不相符时，返回 `unsendable`，什么都不发送。
  - 存储格式改为 version 2。3f5fa63 的 version 1 只出现在未发布的开发构建中，不再读取（按未知格式报 `corrupt`），不做迁移。
- **回归**：含 `api_key` 覆盖项的请求，记录中找不到该值；请求体按会话方式保存在 SecretStore 中，放下后连同遗留的请求体一并删除；请求体被替换或会话结束后重发，返回 `unsendable` 且不发送。

### 8.2 P2：淘汰时崩溃，可能把“已执行”判为“从未接受”

- **原因**：修剪写入使用最新的 `ended` 列表和最新的 `forgotten_through`，但是否写入边界取决于排队时那一次修剪自己的 `forgotten` 列表。几个操作连续结束、写入排队时，可能先写出不含 A 的 `ended.json`，`journal.json` 却还没有更新；此时停止，A 已执行，重启后却满足“从未接受”的条件。
- **修复**：
  - 每次修剪写入都在写入锁下取同一份快照（边界和 `ended` 列表）。
  - 只要边界超过记录中已写入的值（`_recorded_through`），就先写边界，再写 `ended.json`，最后删除被放弃的完整记录。无论哪一次修剪推动了边界，任何一步之后停止，每个已接受的操作要么仍有记录，要么在磁盘上的边界之内。
- **回归**：`test_a_stop_after_any_write_leaves_every_accepted_operation_kept_or_forgotten_on_disk`：
  - `keep=1`、`forget=1`，每轮三个操作在同一次事件循环中结束；
  - 每次写文件后对记录目录做快照；用新的 `Operations` 读取每个快照，检查每个已接受的操作要么仍能找到，要么 `forgotten_through` 不小于它的序号。
- **修复前**：把 3f5fa63 的 Host 代码放在 `PYTHONPATH` 最前运行同一测试，在第 9 个快照失败：序号 1 的操作已执行，却读作没有记录且不在边界内。修复后通过。

### 8.3 P2：“从未接受”的证明在重发前过期，导致重复执行

- **原因**：`resend()` 不带恢复所依据的位置，Host 接受请求时也不校验。App 证明“从未接受”之后，迟到的原请求先被执行、随后被淘汰；此时重发会被当作新请求再执行一次。
- **修复**：
  - **Host**：请求带上发起前读到的位置（新请求头 `AlphaAvatar-Journal: <epoch>:<sequence>`），每一份副本都相同，并计入请求的指纹（同一请求 ID 换了位置即 `request_conflict`）。
  - **Host 的校验**：在接受的临界区内、紧接重复检查之后执行：请求 ID 查不到，而 epoch 不同或 `forgotten_through` 已超过该位置的序号时，拒绝为 `request_expired`（409，`details` 给出当前位置），不执行。第一份副本和之后的每一份都这样校验。
  - **格式**：位置格式错误，或没有请求 ID 却带了位置，返回 `invalid_request`。
  - **契约**：新增该请求头（CORS 允许列表同步加入）和错误码，`SEMANTIC_REVISION` 改为 9，协议版本 `8633b33a86fce01f`。
  - **App**：`startOperation` 每次发送都带上记录中的位置。首次发送被拒为 `request_expired`，说明位置已过期、什么都没执行，记录放下；重发被拒为 `request_expired`，说明首次的副本是否执行无法确定，记录保留，结果未知。
- **回归**：
  - **Host**：迟到的原请求被接受，随后被遗忘，带同一位置的副本被拒、只执行一次；按当前位置的新请求可以执行；另一个 epoch 的位置被拒；同一请求 ID 换位置即冲突；各种格式错误被拒。
  - **API**：请求头经真实路由传递，重启后的重复请求带同一位置，仍返回原操作；另一 epoch 的位置返回 409。
  - **App**：每份副本都带位置；重发被拒为 `request_expired` 时记录保留、结果未知；首次发送被拒时放下。
  - **真实 Host 集成测试**：另一 epoch 的位置返回 409 `request_expired`。
- **修复前**：脚本（放在仓库外）在 3f5fa63 的 Host 代码上：`keep=1`、`forget=1`，接受请求 K 后令它被遗忘，再发送 K，同一请求 ID 执行了 2 次，副本被作为新操作接受。修复后为 1 次，副本被拒为 `request_expired`。

### 8.4 P2：持久化的内容与实际发送的内容可能不一致

- **原因**：`ask()` 保存调用者传入对象的引用。写盘之后、连接准备期间修改该对象，会改变实际发送的内容。
- **修复**：入口处一次序列化，得到唯一的快照（JSON 文本）：保存的是这段文本（作为秘密）及其哈希，发送的是由同一段文本解析出的对象；重发时使用保存的文本。
- **回归**：发送前修改原对象（`target` 和覆盖项）后，发送的内容和保存的内容都是原值。

### 8.5 验证

- **Host**：`tests/management/` 482 项通过（`operations/` 22 项）。
- **App**：`pnpm test` 1469 项通过；`typecheck`、`lint`、`protocol --check` 通过。
- **真实 Host**：`pnpm test:integration` 9 个文件、86 项全部通过（含新增的 `request_expired` 检查）。用真实 Host 重新录制契约答案（协议版本变化）。
- **全仓库与检查**：见 8.6。

### 8.6 检查与 CI

- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1836 passed（8 分 47 秒），比第一阶段多 3 项，即本轮新增的 Host 回归测试。
- **检查**：`uv lock --check`、`check_workspace.py`（16 个成员）、`ruff check .`、`ruff format --check .`（981 个文件）通过；`check_docs.py` 108 份，0 个问题；`git diff --check` 通过。
- **文档站**：从带本轮改动的临时克隆构建，76 个测试通过，check-export 858 个地址，文档站仓库没有改动。
- **清理**：没有残留的 `__pycache__`；复现脚本和 3f5fa63 的代码副本只放在仓库外的临时目录中。

- **`3f5fa63f` 自己的运行**（07:50 UTC 查询，push 触发，尝试 1）：Docs site 50596225890、Quality 50596225699、macOS package 50596225683、Linux package 50596225679 通过；iOS App 50596225722 仍在运行。
- **本轮修改**：尚未提交，没有自己的 CI。

### 8.7 状态

- 4 项已修复并补回归，停在审查；暂不接入管理页面。

## 9. fca03d7 复核修复（2026-12-20）

### 9.0 开始状态与范围

- 本地与远端都在 `fca03d7dc459011012c6d16a8d11c7e56bd926d2`（第 8 节的修复，由我按用户要求提交并推送），开始时工作区干净。
- 复核确认第 8 节的三项已修复：SecretStore 分离、淘汰时的快照、请求内容的快照。另有 3 个 P2，要求先修复再接入管理页面。

### 9.1 P2：写盘失败后序号回退，仍可导致重复执行

- **原因**：
  - Host 在写盘之前就增加了对外公开的 `sequence`。写盘失败后这个序号已被读取，重启后又从磁盘重建，于是降低，`epoch` 却不变。
  - 请求 K 随后取得同一个序号并执行、被淘汰，遗忘边界停在这个序号上，旧位置仍能通过检查，K 执行了两次。
- **修复**：
  - 分成两个计数：`_issued` 用于分配序号，本进程内从不重用；对外公开的 `_sequence` 只在该操作的记录写入成功后才前进。所以读取位置给出的序号一定是记录中确实保存了的，重启后重建的值不会更低。
  - 写入失败时尽量删除可能留下的部分记录。如果文件仍然留下，重启后读到的是 `interrupted`；调用者当时收到的是 503，App 也按结果未知处理，两者一致。
- **回归**：`test_a_reading_taken_after_a_failed_write_never_goes_back_with_a_restart`，用真实目录权限造成写盘失败，然后：读取位置 → 重启 → 同一 epoch 的序号不低于重启前 → 按该位置执行请求 → 淘汰 → 同一请求重发被拒为 `request_expired`，只执行一次。
- **修复前**：把 fca03d7 的 Host 代码放在 `PYTHONPATH` 最前运行同一测试，失败于 `assert 0 >= 1`：读到的序号是 1，重启后为 0。

### 9.2 P2：某一份副本失败，被误判为整个请求没有执行

- **原因**：App 只特别处理了“重发收到 `request_expired`”。其他情况都把这一份副本的失败当作整个请求的结果：
  - 重发收到 `operation_ended`（其中写明 succeeded），被当作拒绝；
  - 重发收到 401、403，或发送前就断线；
  - 重发先成功之后，迟到的首次副本才被拒为 `request_expired`。

  这些情况都会删除恢复记录。依赖本地的“首次／重发”标志无法判断整个请求是否执行。
- **修复**：
  - 保留的请求增加 `copies`（已发出的副本数，每次发送前先计入；存储格式改为 version 3，fca03d7 的 version 2 只出现在开发构建中，不再读取）。
  - 一份副本被拒绝，或根本没有发出时，由存储在锁内按当时的状态决定：只有它是唯一的副本、而且没有任何应答给出过操作 ID，才放下请求（返回 `refused`）。否则保留，结果未知。
  - 收到 `operation_ended` 时，按其中的结束情况返回 `ended`，记录保留，由页面展示后再放下。
  - 重发前先确认请求内容仍在，再计入副本数。
- **回归**（App 单元测试）：
  - 重发收到 `operation_ended` 时返回 `ended`，记录保留；
  - 重发收到 403、401，或没有发出，都为 `unknown`，记录保留，`copies` 为 4；
  - 首次副本仍在路上时证明“从未接受”，重发被接受；之后首次副本被拒为 `request_expired`，返回 `unknown`，记录保留，含操作 ID，`copies` 为 2；
  - 只有一份副本被拒绝时仍会放下（原有用例）。
- **修复前**：临时换回 fca03d7 的两个文件运行这三项：分别得到 `refused`（`operation_ended`）、`refused`（403）、`refused`（迟到的首次副本），与复核描述一致；换回后通过。

### 9.3 P2：请求快照遗漏读取位置

- **原因**：请求内容已复制，但读取位置仍引用调用者的对象。写盘后、连接准备期间修改该对象，实际发送的位置与保存的不同；位置计入请求指纹，恢复后重发会变成另一个请求，引发冲突。
- **修复**：在任何异步等待之前，把接口、请求内容和读取位置一起固定为独立快照；保存和发送都使用这份快照。
- **回归**：测试替身的 Host 在连接准备阶段停住，此时把原对象的 `sequence` 改为 8；发送和保存的都仍为 7。
- **修复前**：换回 fca03d7 的文件后，发送的是 8。

### 9.4 验证

- **Host**：`tests/management/operations/` 23 项通过。
- **App**：`pnpm test` 1473 项通过；`typecheck`、`lint`、`protocol --check` 通过。
- **真实 Host**：`pnpm test:integration` 9 个文件、86 项全部通过；契约没有变化，答案无需重新录制。
- **全仓库与检查**：见 9.5。

### 9.5 检查与 CI

- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1837 passed（8 分 49 秒），比第 8 节多 1 项，即本轮新增的 Host 回归测试。
- **检查**：`uv lock --check`、`check_workspace.py`（16 个成员）、`ruff check .`、`ruff format --check .`（981 个文件）通过；`check_docs.py` 108 份，0 个问题；`git diff --check` 通过。
- **文档站**：从带本轮改动的临时克隆构建，76 个测试通过，check-export 858 个地址，文档站仓库没有改动。
- **清理**：没有残留的 `__pycache__`；换回旧文件验证后已恢复本轮的文件（`git diff` 与恢复前一致）；fca03d7 的代码副本和备份只放在仓库外的临时目录中。

- **`fca03d7d` 自己的运行**（09:38 UTC 查询，push 触发，尝试 1）：Docs site 50607012355、macOS package 50607012043、Linux package 50607011967 通过；Quality 50607012006、iOS App 50607012053 仍在运行。
- **`3f5fa63f` 的 iOS App 50596225722**：已通过（8.6 记录时仍在运行）。
- **本轮修改**：尚未提交，没有自己的 CI。

### 9.6 状态

- 3 项已修复并补回归，停在审查；暂不接入管理页面。

## 10. 687d560 复核修复（2026-12-20）

### 10.0 开始状态与范围

- 本地与远端都在 `687d5606c17598161bb8e36cea7065ee47e063ec`（第 9 节的修复，由我按用户要求提交并推送），开始时工作区干净。
- 复核确认第 9 节的三项已修复，另有 1 个故障恢复的 P2，要求修完再接管理页面。

### 10.1 P2：写盘失败留下的旧记录，重启后夺走同一请求 ID 的成功结果

- **过程**（复核用生产 Journal 复现）：
  1. 首次接受时文件已替换成功，但目录 fsync 报错；
  2. 删除残留文件也失败，Host 返回 503；
  3. 存储恢复后，同一请求 ID 重试成功，得到序号更大的成功记录，随后进入只留结束情况的一层；
  4. 重启后，加载先把旧的完整记录恢复为 `interrupted`，成功的摘要用 `setdefault` 无法取代旧的请求 ID 索引。

  于是重启前读回 succeeded，重启后读回旧操作的 interrupted，再次提交同一请求 ID 也返回这个旧操作。
- **原因**：加载时完整记录先占用请求 ID，只留结束情况的记录不会覆盖；同一请求 ID 有两条记录的情形没有处理。
- **修复**（`Operations.load`）：
  - 每个请求 ID 归它序号最大的那条记录，完整的或只留结束情况的都算。
  - 只要还有任何记录保留着，同一请求 ID 只会被接受一次（重复请求会找到它），所以同一请求 ID 下序号较小的记录只可能来自写盘失败又没能撤销的那次接受：当时调用者被拒绝，工作从未开始，之后的重试才是这个请求。这样的记录在加载时从记录中删除（`ended.json` 照当前情况写一次，再删除文件），不当作请求本身，也不计为 interrupted。
  - 计算序号时，被删除记录的序号仍然计入，不会再次分配。
- **仍然保留的行为**：残留记录没有后续重试时，它是记录中关于这个请求的全部信息，无法判断是否执行过，重启后读作 `interrupted`，不说成功，也不说从未接受。
- **回归**：
  - `test_a_record_a_failed_write_left_never_takes_the_request_from_its_retry` 覆盖完整链路：
    - 首次写入时文件已替换、随后报错，删除也失败（503），残留文件确实存在；
    - 同一请求 ID 重试成功；
    - 另一个操作结束，使成功记录进入只留结束情况的一层；重启前读回为 ended、succeeded；
    - 重启后读回仍为 ended、succeeded、同一个操作 ID；残留记录不再保留，文件已删除；
    - 再次提交同一请求 ID，以 `operation_ended` 拒绝，`details` 指向成功的操作，什么都不执行；序号没有回退。
  - `test_a_record_a_failed_write_left_alone_reads_as_interrupted_after_a_restart`：没有重试时，残留记录在重启后读作 interrupted。
- **修复前**：把 687d560 的 Host 代码放在 `PYTHONPATH` 最前运行第一项，失败于重启后读回 `operation`（旧的 interrupted 操作）而不是 `ended`，与复核一致；第二项在新旧代码上都通过，行为未变。

### 10.2 验证

- **Host**：`tests/management/` 485 项通过（`operations/` 25 项）。
- **真实 Host**：`pnpm test:integration` 9 个文件、86 项全部通过。App 代码本轮没有改动。
- **全仓库与检查**：见 10.3。

### 10.3 检查与 CI

- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1839 passed（8 分 45 秒），比第 9 节多 2 项，即本轮新增的 Host 回归测试。
- **检查**：`uv lock --check`、`check_workspace.py`（16 个成员）、`ruff check .`、`ruff format --check .`（981 个文件）通过；`check_docs.py` 108 份，0 个问题；`git diff --check` 通过。本轮只改了 Host 代码、测试和本日志，发布的文档没有变化，文档站无需重新构建。
- **清理**：没有残留的 `__pycache__`；687d560 的代码副本只放在仓库外的临时目录中。

- **`687d5606` 自己的运行**（10:01 UTC 查询，push 触发，尝试 1）：Docs site 50609846804、macOS package 50609846478、Linux package 50609846418 通过；Quality 50609846470、iOS App 50609846476 仍在运行。
- **`fca03d7d`**：Quality 50607012006 通过；iOS App 50607012053 被 `687d5606` 的推送按非 main 分支的并发规则取消，没有结论。
- **本轮修改**：尚未提交，没有自己的 CI。

### 10.4 状态

- 已修复并补回归，停在审查；暂不接入管理页面。

## 11. e36d5d9 复核修复（2026-12-20）

### 11.0 开始状态与范围

- 本地与远端都在 `e36d5d96ec87e0b9278a608ef546537e50800aaf`（第 10 节的修复，由我按用户要求提交并推送），开始时工作区干净。
- 复核确认第 10 节已修复，清理失败及中途崩溃的补充验证也通过。同一段恢复逻辑中还有 1 个既有 P2（687d560 上也能复现，是此前遗漏的边界），要求一并收尾后再接管理页面。

### 11.1 P2：同一操作 ID 的旧完整记录覆盖已保存的终态摘要

- **过程**（复核用生产代码和故障注入复现）：
  1. A 执行成功，但写入结束状态失败，完整记录仍是旧的 `queued`；
  2. 随后的修剪成功写入了 A 的 succeeded 摘要；
  3. 删除旧完整记录也失败，两种记录同时留在磁盘上；
  4. 重启时，加载无条件让同一 ID 的完整记录胜出，A 被恢复为 `interrupted`。

  已持久化的成功证据因此被盖住，读回从 succeeded 退为 interrupted。
- **原因**：同一操作 ID 同时有完整记录和摘要时，加载一律以完整记录为准。这只在完整记录已写入结束状态时才成立（写摘要和删文件之间停止，两者记录的是同一个结束）。
- **修复**（`Operations.load`）：选择分两层。
  - **同一操作 ID**：完整记录已结束时，它胜出，并保留结果；完整记录未结束而有摘要时，摘要胜出（完整记录的结束从未写入），返回结束摘要，表明完整结果已不保留，旧的完整记录文件随之删除。
  - **不同操作 ID**：同一请求 ID 仍按序号归属（第 10 节）。
- **回归**：
  - `test_an_end_a_summary_kept_is_never_hidden_by_a_whole_record_that_missed_its_end`，故障注入只针对这个请求：
    - A 的结束状态写入失败，修剪写入 succeeded 摘要，删除完整记录失败；磁盘上同时有 `queued` 的完整记录和 succeeded 的摘要。
    - 重启后读回为 `ended`、succeeded、同一操作 ID；不再保留完整记录，文件已删除。
    - 按 ID 读取得到 `not_found`，`details.ended` 为 succeeded；再次提交同一请求 ID，以 `operation_ended` 拒绝。
  - `test_an_operation_whose_whole_record_holds_its_end_is_kept_whole_beside_its_summary`：完整记录已写入结束状态、只有删除失败时，仍以完整记录为准，结果保留。
- **修复前**：把 e36d5d9 的 Host 代码放在 `PYTHONPATH` 最前，第一项失败于重启后读回 `operation`（interrupted）而不是 `ended`；第二项在新旧代码上都通过，行为未变。

### 11.2 验证

- **Host**：`tests/management/` 487 项通过（`operations/` 27 项）。
- **真实 Host**：`pnpm test:integration` 9 个文件、86 项全部通过。App 代码本轮没有改动。
- **全仓库与检查**：见 11.3。

### 11.3 检查与 CI

- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1841 passed（8 分 43 秒），比第 10 节多 2 项，即本轮新增的 Host 回归测试。
- **检查**：`uv lock --check`、`check_workspace.py`（16 个成员）、`ruff check .`、`ruff format --check .`（981 个文件）通过；`check_docs.py` 108 份，0 个问题；`git diff --check` 通过。发布的文档没有变化，文档站无需重新构建。
- **清理**：没有残留的 `__pycache__`；e36d5d9 的代码副本只放在仓库外的临时目录中。

- **`e36d5d96` 自己的运行**（10:24 UTC 查询，push 触发，尝试 1）：macOS package 50612131738、Linux package 50612131798 通过；Quality 50612131787、iOS App 50612131748 仍在运行；Docs site 按路径规则未触发。
- **`687d5606`**：Quality 50609846470 通过；iOS App 50609846476 被 `e36d5d96` 的推送按非 main 分支的并发规则取消，没有结论。
- **本轮修改**：尚未提交，没有自己的 CI。

### 11.4 状态

- 已修复并补回归，停在审查；暂不接入管理页面。

## 12. ab502c5 的 CI（2026-12-20）

ab502c5 已通过 ChatGPT 代码审查，以下为它自己的运行（push 触发，均为尝试 1）：

| 工作流 | 运行 | 结论 |
| --- | --- | --- |
| Quality | 50614170323 | 通过（10:52 UTC） |
| Linux package | 50614170306 | 通过（10:41 UTC） |
| macOS package | 50614170348 | 通过（10:40 UTC） |
| iOS App | 50614170296 | 通过（simulator，10:36–11:15 UTC） |
| Docs site | — | 按路径规则未触发 |

- 补记第 11.3 节当时仍在运行的 `e36d5d96`：Quality 50612131787 通过；iOS App 50612131748 被 `ab502c51` 的推送按并发规则取消，没有结论。
- 第一阶段（长操作恢复与幂等）至此结束，进入管理页面阶段。范围按用户更正：不做“用户可见状态经 Core 对 Avatar 可见”，不做 Host 管理状态同步；复用第一阶段的恢复与幂等服务。

## 13. 管理页面单元 1：Avatar 启停（2026-12-20）

在 ab502c5 上实现，改动留在工作区等待审查。

### 13.1 实现

- **服务** `avatar-app/src/services/operations/avatar-control.ts`（`HostAvatar`）：在 `HostOperations` 之上，一台 Host 一次只发起一个启动或停止。
  - 页面显示时承接这台 Host 最新一条仍保留的启动或停止：已知操作 ID 时按 ID 跟踪，否则按请求 ID 读回；Host 记录证明从未接受时才重发同一个请求，否则结果未知。
  - 结果未知时只提供“检查”，从不换请求 ID；离开（`leave`）只停止等待。
  - 各步骤排队依次执行，每一步按当时的状态决定；每一步只在发起时的那次显示中等待。修复了页面快速挂载两次（先显示、离开、再显示）时，第二次显示的承接被丢弃的问题。
  - 结果永久无法确定（`no_reading`、`other_record`、`forgotten`、`unsendable`）时，“完成”可以放下请求，是否执行仍为未知；`no_answer` 和 `unreadable` 只能读回。
  - 请求没能写下（本地存储失败）时说明“没有发送任何内容”（`refused`，`unsaved`）。
- **组合**：`AppServices.hostOperations(port, scope, persistence)` 在运行时（组合根）创建 `HostOperations`，使用运行时注入的请求 ID 和 SHA-256，与存储校验请求内容的哈希一致。`supervisorPort` 每次使用时都按 ID 查找 supervisor：App 刚启动时它可能还没创建，`connections.of` 返回的是替身。
- **页面** `screens/settings/hosts/host/avatar/AvatarScreen.tsx`，路由 `app/settings/host/[id]/avatar/`（`index`、`start`、`stop`）：
  - 已停止或上次启动失败：显示读到的已保存默认配置包及其修订，“Review start”；没有默认值或配置尚未读取时不可用。
  - 运行中：显示运行配置和运行 ID、重启提示，“Review stop”（quiet danger）。
  - 启动和停止都先在确认页上确认：输入或运行、目标、权限、说明；请求写明确认时的配置包（`target`）或运行（`run`）。
  - 已接受（处理中）、结果未知（不要重复）、失败（按 Host 报告的消息；只有确认失败后才能再确认一次启动）、已结束，以及管理连接不可用、无权限、这台电脑的 Host（在桌面应用窗口中管理）各有对应界面。
  - 确认页：请求被接受、结果未知或已结束后转到 Avatar 页面，由它读回；被拒绝时在确认页上说明。
  - Avatar 页面每当连接重新连上 Host（`lastReachableAt` 变化）时，自动读回结果未知或读取失败的请求；读回不发送任何内容。
  - 总览中的 Avatar 一行打开 Avatar 页面；Host 导航在 Access 和 Setup 之间加入 Avatar。
- **文案**：`i18n/messages/host/avatar/`（en、zh-Hans）。
- **对第一阶段代码的修正**（由本单元的真实 Host 测试发现）：
  - `HostOperations.#send`：请求可能已经发出之后，记账失败（写入操作 ID、读取记录）不再抛出，而是返回结果（已接受，或结果未知且保留请求）。原来调用方无法区分“已发送”和“没有发送”。`ask` 只在发送前写入失败时抛出。
  - `HeldOperations.hold`：写入前按存储格式校验。原来会写入下次读取时被拒绝的记录，使所有 Host 的请求都无法读取。
- **文档**：`docs/app/hosts.md`（新增“The Avatar page”，并更新长操作、总览中的 Avatar 一行、Setup 卡片的说明）、`docs/app/navigation.md`，以及两份中文文件。

### 13.2 验证

- **App**：`pnpm test` 74 个文件、1496 项通过；`typecheck`、`lint` 通过。新增 `tests/unit/avatar-control.test.ts`、`tests/screens/host-avatar.test.tsx`；`host-operations.test.ts` 增加 3 项。总览、导航相关的旧断言按新行为更新（Avatar 一行可以打开，菜单中有 Avatar）。
- **修复前失败**：
  - 换回旧的单飞 `#run`，重新挂载的测试失败。
  - 换回已提交的 `host-operations.ts`，2 项失败；换回已提交的 `held-operations.ts`，1 项失败。
  - 单元测试中的假连接按真实 supervisor 的行为处理已中止的等待；原来它忽略中止，使旧代码也能通过。
- **真实 Host**：`pnpm test:integration` 9 个文件、87 项，连续两次全部通过。新增场景：从 Avatar 页面确认启动、发送一次，中途重启 App，页面读回同一个请求、没有重发；按 Host 报告显示失败（`Cannot construct Host`），点“完成”后不再承接。开发过程中，总览的一个测试失败过一次，之后 4 次运行都没有复现，原因不明。
- **检查**：`check_docs.py` 108 份，0 个问题；`git diff --check` 通过；文档站从临时克隆（带工作区改动）`pnpm build`、`pnpm test` 通过，文档仓库没有残留改动。没有改动 Python 代码，本单元没有运行 Python 测试。

### 13.3 设计缺口（交设计 agent）

- 停止 Avatar 没有设计稿，目前按启动确认页的结构实现（“Keep running”和“Stop Avatar”，后者为 danger confirm）。
- 结果永久无法确定时放下请求的“完成”，以及确认页上被拒绝的状态，都没有设计稿。
- 运行中的 Avatar 页面（运行配置、重启提示）沿用现有组件，没有专门的设计稿。

### 13.4 状态

- 停在审查，没有提交。下一个单元：Setup 配置原文编辑与安全保存。它需要先修正 `HostClient` 多段路径参数的编码（配置包名称可以含 `/`）。

## 14. 5cdf947 复核修复（2026-12-21）

用户把第 13 节的改动提交为 `5cdf947a`。审查结论：本单元暂不能通过，有 5 个 P2 和 1 项检查失败。

### 14.1 更正

- **第 13.2 节“lint 通过”不成立。** 那次 lint 是在页面导入 `SETTLED_UNKNOWN` 之前跑的；加入这个导入后，我只跑了 typecheck 和测试。这个导入违反“页面通过 `services/react` 使用服务层的值”的规则，本地 ESLint 和 5cdf947 的 Quality（App job）都因此失败。
- **5cdf947 的 CI**（push 触发，尝试 1）：
  - Linux package 50626278092、Docs site 50626278380、iOS App 50626278048 通过。
  - Quality 50626278050 失败：App job，即上面的 ESLint 错误。
  - macOS package 50626277955 失败：安装到 Applications 后的 RealHostTests 在 tear down 挂起，10 分钟超时。进度日志最后一条是 “RealHostTests: tear down”，与第 103 节记录的偶发拆卸挂起相同；这一步只测 Swift 端的 Host 连接，与本单元的 TypeScript 改动无关。没有重跑。

### 14.2 修复

1. **启动绑定确认时的修订。** 原来请求只带配置包名称，Host 接受之后文件被改，实际会加载新内容。
   - **Host**：新增请求体 `StartAvatar`（在 `Configuration` 上增加 `reviewed`：文件名，如 `bundles/home`，对应 `sha256:<hex>` 修订；格式不对以 400 拒绝；`configs.check` 不接受这个字段）。
   - **核对位置**：加载之后，用加载时读到的字节算出的修订（`run.files`）逐一核对，再构建运行时。不一致时，运行以 `check the reviewed configuration` 阶段失败，操作错误为 `configuration_changed`，不会构建或运行任何东西。这覆盖了从接受到实际加载之间的保存。
   - **契约**：`OPERATION_ERRORS` 加入 `configuration_changed`；`SEMANTIC_REVISION` 升到 10，protocol `fab2da925a7c3ae6`；App 的 `generated.ts` 已重新生成，契约 fixtures 已重新录制。
   - **App**：确认页把显示的修订随请求发送；这种失败会单独说明并提供重新确认。文案改为只承诺绑定配置包这个文件的修订。
   - **限制**：配置包引用的 profile 在页面上没有显示，因此没有绑定。要绑定，需要 Host 给出一个配置包完整输入的修订，属于后续工作。
2. **只保留结束状态的操作按请求 ID 读回。** 跟踪时，或“检查结果”按操作 ID 读取得到 `not_found` 时，转为按请求 key 读回（`#byKey`），不再按失效的操作 ID 反复查询。“检查结果”统一走 `#recover`：先按操作 ID，`not_found` 时改按 key。
3. **本机存储异常不再卡住，也不再放开新请求。**
   - **存储状态**：每一步遇到存储失败时转为 `storage` 状态，例如重发前计入副本失败、页面挂载时读取已保存请求失败、放下请求失败。请求保留，页面说明“这台设备无法读取它保存的请求”，只提供“再次检查”，自动读回也会重试。
   - **发起前先查**：发起前先读一遍保存的请求：有未放下的请求时改为读回它，读不出则进入 `storage`。因此任何时候都不会在旧请求之上发起新请求。
   - **其他**：“完成”也放进排队的步骤里执行。结果未知时能否放下由服务状态的 `final` 给出，页面不再导入服务层的值，ESLint 通过。
4. **读回时的记账失败不再掩盖 Host 的结果。** `HostOperations.recover()` 写入操作 ID 失败时仍返回 Host 给出的操作；下次按请求 ID 读回。
5. **设置读不出和没有默认值分开。** 开始配置分五种情况：未读取、Host 无法读取已保存的设置（显示它报告的问题，不再提示去选择默认值）、没有设置默认值、默认值指向不存在的配置包、可以启动。确认页也一样。

### 14.3 验证

- **新增回归**：
  - Host：服务层“接受后、加载前文件被改”时失败且什么都没构建，修订一致时可以启动；API 层 `reviewed` 生效、格式错误被拒、`configs.check` 不接受。两项在 5cdf947 的 Host 代码上都失败（`git archive` 放在 `PYTHONPATH` 最前）。
  - App 服务：第 2、3、4 项各有回归，另有“页面未承接时发起也不会叠加新请求”和“放下失败”。
  - App 页面：用仓库录制的真实 `configs-settings-problem` 应答渲染第 5 项；另有默认值缺失、存储状态、`configuration_changed` 失败。
  - `host-operations.test.ts` 增加读回记账失败一项。
- **逐项变异**：去掉各项修复后，对应测试失败（第 2 项 2 项、第 3 项 3 项、发起前检查 1 项、第 4 项 2 项、第 5 项 1 项），恢复后全部通过。
- **App**：`pnpm test` 74 个文件、1509 项通过；`typecheck`、`lint` 通过。
- **真实 Host**：重新录制 fixtures 时跑一遍，之后不录制再跑一遍：`pnpm test:integration` 两次都是 9 个文件、87 项通过。页面测试新增：确认页显示修订后把 `lab.yaml` 再保存一次，再确认启动；Host 运行失败于 `check the reviewed configuration`，错误为 `configuration_changed`，页面说明并提供重新确认。fixtures 的变化只有 ID、核对码、时间和 protocol。
- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1843 passed（8 分 50 秒），比第 11 节多 2 项，即本轮新增的 Host 测试。这次运行在 `service.py` 格式化之前开始，格式化不改变行为。
- **检查**：`ruff check .`、`ruff format --check .`（981 个文件；`service.py` 一行超宽，已格式化）、`export.py --check`、`uv lock --check`、`check_workspace.py`、`check_docs.py`（108 份，0 个问题）、`git diff --check` 都通过。文档站从临时克隆 `pnpm build`、`pnpm test` 通过。
- **文档**：`docs/cli/host.md`（启动接口的 `reviewed`）、`docs/app/hosts.md`（Avatar 页面：绑定修订、启动会用什么、本机存储异常、按 key 读回），以及两份中文文件。

### 14.4 状态

- 五项修复和那项 lint 错误都已处理，停在审查，没有提交。
- 下一个单元：Setup 配置原文编辑与安全保存，先修正 `HostClient` 多段路径参数的编码。

## 15. 77cafd02 复核修复：符号链接配置包（2026-12-21）

用户把第 14 节的改动提交为 `77cafd02`。复审结论：此前五项问题和 lint 错误已修复；另有一个 P2：合法的符号链接配置包被误判为配置已改变。本轮只修这一项，不进入 Setup 单元，也不扩展 profile 的完整输入快照。

### 15.1 复现与原因

- **复现**：配置目录内 `alias.yaml → original.yaml`，默认配置选 alias，内容不变。配置列表和 App 提交的修订都用 `bundles/alias`。启动时以 `configuration_changed` 失败，重新确认也解决不了；不绑定修订时可以启动。在当前代码上用新回归测试复现：服务层“链接配置包内容未变”的启动失败，加载证据里没有 `bundles/alias`。
- **原因**：`loader._composed` 先 `resolve(strict=True)`，再按解析后的路径记录读到的字节，所以证据里是 `bundles/original`。`snapshot`（启动现在会读什么）却按逻辑名记 `bundles/alias`。原有不变式“加载证据 == snapshot”对链接配置包不成立，第 14 节的核对又按逻辑名查，于是找不到。

### 15.2 修复

- **加载器**（`configs/loader.py`）：按选择时的路径记录（`source.path.expanduser().absolute()`，与 `snapshot` 用的形式相同），字节是这次解析后读到的那一份。只解析一次、只读一次，加载结束后不再解析链接，也不再重读文件，所以核对的始终是本次实际加载的字节。
- **`files_read`**：同时按未解析的目录和解析后的目录匹配。按名称记录之后，经由别名访问的 home 里的配置包仍要对应到 `bundles/<name>`。
- **原有缺陷，顺带修正**：profile 一直按未解析路径记录，原来只按解析后的目录匹配，所以经由别名访问的 home 中，profile 在运行记录（`run.files`、`changed_files`）里显示为完整路径，而不是 `profiles/<name>`。新回归在 77cafd02 的代码上也会失败。
- **重启检测随之对齐**：`current_files` 按 `run.files` 的键重读。现在键是 `bundles/alias`，链接改指向其他文件时会被识别为已改变；原来跟踪的是解析后的 `original`。
- **文档**：`docs/cli/host.md`（及中文）：`reviewed` 按选择它的名称给出，经由 home 内链接访问的配置包仍用它自己的名称。
- 契约没有变化（`export.py --check`：protocol `fab2da925a7c3ae6`），App 没有改动。

### 15.3 回归

- **配置层**（`tests/management/configuration/test_home.py`，生产 `load_application` + `files_read`）：
  - 链接配置包按 `bundles/alias` 记录，修订等于读到的字节，没有 `bundles/original`，且与 `snapshot(paths, "alias")` 相等。
  - 加载解析之后、读取之前把链接改指向 `other`：加载的配置是 original（avatar id 为 `demo`），证据里 `bundles/alias` 是 original 的修订，不是 other 的。
  - 经由别名访问的 home：配置包和 profile 都按名称记录，与 `snapshot` 相等。
- **服务层**（`tests/management/avatar/test_avatar_service.py`）：加载函数走生产的 `select_configuration`、`load_application`、`files_read`，跳过环境替换和能力检查（这两步不读配置文件），运行时用测试替身。
  - 链接配置包内容未变，绑定修订后正常启动，`run.files["bundles/alias"]` 就是确认时的修订。
  - 确认后经由链接保存过，启动失败于 `configuration_changed`，没有构建运行时。
  - 加载过程中链接改指向：确认的是 original 时启动成功（核对的是实际加载的字节）；确认的是链接之后指向的 other 时失败，同样没有构建运行时。
- **变异**：
  - 只撤回加载器改动：4 项链接测试失败。
  - 只撤回 `files_read` 改动：别名 home 那项失败。
  - 恢复后全部通过。

### 15.4 观察（未修，待决定）

- `select_configuration` 在选择时用 `check_inside` 解析链接，确认它在 home 内；`_composed` 稍后再解析一次并读取。两次之间链接如果被改指到 home 外，加载会读到 home 外的文件，而“链接指向 home 外即报错”的规则只在选择时检查过；profile 也是先 `check_inside`、后读取。
- 这是原有的“先检查、后使用”间隙，与本轮无关。能改动配置目录链接的人本来就能改配置，影响有限。按规则先记录，等你决定是否处理。

### 15.5 验证

- **Host**：`tests/management/avatar/test_avatar_service.py` 和 `tests/management/configuration/test_home.py` 共 41 项通过。
- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1848 passed（8 分 47 秒），比第 14 节多 5 项，即本轮新增的回归。
- **真实 Host**：`pnpm test:integration tests/integration/pages.integration.test.tsx` 13 项通过，非链接配置包的启动和绑定路径不受影响。
- **检查**：`ruff check .`、`ruff format --check .`（981 个文件）、`export.py --check`（protocol 未变）、`check_docs.py`（108 份，0 个问题）、`git diff --check` 通过；文档站从临时克隆 `pnpm build`、`pnpm test` 通过；没有残留的 `__pycache__`。

### 15.6 77cafd02 的 CI

- **结果**（push 触发，尝试 1）：
  - Docs site 50664977469、Linux package 50664977160、macOS package 50664977162、iOS App 50664977285（19:25 UTC）通过。
  - Quality 50664977158 失败：build、lint、app 三个作业通过，install 作业的 “Run deterministic offline tests” 20 分钟超时。
- **挂起位置**：
  - faulthandler 在挂起测试开始后 60 秒打印线程栈（18:57:04）。它前一行进度（`test_host_service.py` 的 22 个点，53%）恰好在 60.00 秒前输出，所以挂起的是该文件第 23 个测试，即第 14 节新增的 `test_a_start_carries_what_was_reviewed_and_a_malformed_revision_is_refused`，在 `channels` fixture 拆卸时挂起。
  - 主线程正在执行 `Operations.aclose()` 第 621 行，即等待写入的循环 `while self._writes: await gather(...)`：转储时这个协程处于被执行状态，而不是挂起等待，像是写入集合一直不空。
  - 线程池工作线程空闲，说明没有写入在执行。另一个线程是 `avatar-agents` 的 `loop_thread`，来自更早的测试。
- **本地复现均未成功**：
  - 这个测试单独跑 25 次；整个文件 8 个并发跑 3 轮，共 24 次；全仓库 2 次。
  - 把 `os.fsync` 人为放慢 0.3 秒和 1 秒（仓库外注入），单独跑和整个文件都通过。
- **差异与结论**：CI 用 Python 3.13.18，本地是 3.13.13，本机的 uv 不提供 3.13.18。原因未明，没有按猜测改生产代码。下一次提交的 CI 会再跑这个测试；如果再次出现，就给 `aclose` 的写入循环加诊断（每轮剩余写入的数量和名称），找到原因再修。

## 16. 0924e25a 复核收尾：关闭空转、目录链接、发送后文案（2026-12-21）

用户把第 15 节的改动提交为 `0924e25a` 并推送。复审结论：
- **已通过**：文件级符号链接修复；Figma 补齐的状态、关键交互分支和移动端压力稿。
- **本轮处理**：两个 P2 和一项 App 文案；不开始 Setup。

### 16.1 `Operations.aclose()` 空转

- **机制**（审查独立复现，本地再确认）：
  - 写入任务已完成，但 `self._writes.discard` 的完成回调还没执行，任务仍留在集合里。
  - 子任务全部已完成时，`asyncio.gather()` 直接返回，不让出执行权。本机 Python 3.13.13 验证：`gather` 一个已完成的 future 之后，事先 `call_soon` 排队的回调没有执行。
  - 于是 `while self._writes` 每一轮都看到同一个集合，一直空转，移除回调永远轮不到执行，整个事件循环被阻塞。
- **区分**：
  - **代码缺陷已复现**：真实路径 `Operations.load` → `_spawn(_save)` → `_write`/`_locked`/`_saved` → `Journal.save`（fsync）。下面第一项回归在 0924e25a 的代码上，关闭 10 秒内不结束。
  - **那次 CI 的完整触发过程尚未证实**：77cafd02 那次 Quality 挂起的线程栈（主线程正在执行 `aclose` 第 621 行，线程池空闲）与这个机制一致，但旧日志没有记录集合中任务的状态，无法确认当时就是这样触发的。
- **修复**（`components/operations/operations.py`）：每轮先 `await asyncio.sleep(0)` 让出一次，已完成任务的移除回调和它们安排的后续工作（例如再写一次操作的结束）先执行；然后只等待真正未完成的写入，没有了才结束。新开始的写入会在下一轮被看到并等待。没有加超时，也没有跳过写盘。
- **回归**（`tests/management/operations/test_operations.py`，都走真实 `Journal` 写盘）：
  1. 写入已完成、移除回调尚未执行时关闭：场景在独立线程的事件循环里运行，旧代码会把循环卡死，循环内部的超时也触发不了，所以用 `join` 判断是否结束。断言确实进入了“已完成、仍在集合里”的状态，关闭后记录已落盘。在 0924e25a 的 `operations.py` 上失败，修复后通过。
  2. 关闭期间仍有未完成写入：`Journal.save` 被阻塞时关闭不结束，放行后结束，写入落盘。旧代码上同样通过，用来保证修复没有跳过未完成的写入。
  3. 关闭等待期间开始新的写入：第一条放行后关闭仍不结束，第二条放行后才结束，两条都落盘。旧代码上同样通过。
  - 为证明第 3 项有效，把修复改成“只看一次当时未完成的写入”，这一项稳定失败。
  - 初稿里第 3 项在这个变异下也通过：`settled()` 在操作进入终态时就返回，结束记录可能还在写，打桩之后才调用 `Journal.save` 的那条结束写入被阻塞，挡住了关闭。改为等所有写入完成（`_written`）再打桩。

### 16.2 目录链接导致的逻辑名称覆盖

- **原因**：第 15 节的 `files_read` 在内层用 `break` 跳出目录循环，外层仍继续检查下一个类别。`configs/profiles` 是指向 `configs/bundles` 的目录链接时，`bundles/demo` 先按逻辑目录匹配，又被 profiles 解析后的目录（即 bundles 的真实目录）覆盖成 `profiles/demo`，启动返回 `configuration_changed`。
- **修复**（`configuration/files.py`）：
  - 新增 `_named`：先在所有类别里按逻辑目录匹配，只有都没匹配上时才尝试解析后的目录。
  - `files_read` 改用它。仍然用加载时读到的那份字节，不重新读取配置，也不扩大 profile 快照范围。
- **回归**：
  - 配置层（`test_home.py`）：profiles 链接到 bundles 时，配置包记为 `bundles/demo`，profile 仍记为 `profiles/demo/...`，并与 `snapshot` 相等。
  - 服务层（`test_avatar_service.py`，生产选择、组合、证据链路）：内容未变时绑定 `bundles/demo` 正常启动；再次保存后返回 `configuration_changed`，没有构建运行时。
  - 两项在修复前都失败：配置层 `KeyError: 'bundles/demo'`；服务层状态为 failed 而不是 succeeded。修复后通过。
  - 文件链接、别名 home、加载中链接改指向的原有测试都保留并通过。

### 16.3 发送后文案

- **依据**：已通过复审的 Figma Avatar 功能页，启动和停止发送中两帧，英文和中文。
- **改动**：确认页发送中时，标题为 “Sending start request” / “Sending stop request”（“正在发送启动请求” / “正在发送停止请求”），说明为 “Leaving stops the wait. The request may still run. Returning won't send it again.”（“离开只会停止等待，请求仍可能执行。返回不会再次提交。”），“保持停止／保持运行”改为 “Back to Avatar” / “返回 Avatar”。发送前的确认页不变。
- **回归**（`tests/screens/host-avatar.test.tsx`）：
  - 启动和停止的发送中状态：标题、说明、“Back to Avatar”调用离开、不调用确认、没有“保持”按钮。
  - 发送前仍是“Keep stopped”。
  - 中文渲染。
  - 换回 0924e25a 的页面和文案，这两项失败。
- **文档**：`docs/app/hosts.md`（及中文）写明发送后按钮改为“返回 Avatar”，离开不取消、请求仍可能执行、返回后读回。
- **需确认的一点**：返回 Avatar 页面后，页面会按请求 ID 读回；Host 的记录证明请求从未被接受时，会按第一阶段已批准的规则用同一个请求 ID 发送一次。“返回不会再次提交”指不会产生重复执行，这条路径不违反，但字面上有差异，留待复审确认。

### 16.4 登记

- 链接边界检查与实际读取之间的竞态（第 15.4 节）登记为 `docs/bugs-zh.md`、`docs/bugs.md` 的 O-39，本轮不修改。

### 16.5 验证

- **Host**：`tests/management/operations/` 30 项；`test_avatar_service.py` 与 `test_home.py` 43 项通过。
- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1853 passed（8 分 51 秒），比第 15 节多 5 项，即本轮新增的回归；没有残留的 `__pycache__`。
- **App**：`pnpm test` 74 个文件、1511 项通过；`typecheck`、`lint` 通过。
- **真实 Host**：`pnpm test:integration` 9 个文件、87 项通过（Host 的启动和关闭都走修改后的 `aclose`）。
- **检查**：`ruff check .`、`ruff format --check .`（981 个文件）、`export.py --check`（protocol `fab2da925a7c3ae6`，未变）、`check_docs.py`（108 份，0 个问题）、`git diff --check` 通过；文档站从临时克隆 `pnpm build`、`pnpm test` 通过。

### 16.6 0924e25a 的 CI

`0924e25a`（push 触发，均为尝试 1）的运行全部通过：

| 工作流 | 运行 | 结论 |
| --- | --- | --- |
| Quality | 50733802594 | 通过（05:28 UTC） |
| Linux package | 50733802465 | 通过（05:20 UTC） |
| macOS package | 50733802552 | 通过（05:20 UTC） |
| Docs site | 50733803154 | 通过（05:18 UTC） |
| iOS App | 50733802468 | 通过（06:07 UTC） |

- 0924e25a 的 Quality 没有再出现关闭挂起，但这只说明那次没有触发；空转是时序问题，修复依据是第 16.1 节的复现，而不是这次 CI 通过。
- 本轮改动尚未提交，没有自己的 CI。

### 16.7 状态

- 两个 P2 和发送后文案已处理，停在审查，没有提交。
- 本单元复审及对应 CI 通过后，再开始 Setup 配置原文编辑与安全保存。

## 17. 15f6629f 复核：发送中说明的措辞更正（2026-12-21）

用户把第 16 节的改动提交为 `15f6629f`。复审结论：两个 P2（关闭空转、目录链接覆盖）通过，可以关闭。本轮只做文案收尾，恢复与幂等规则不变。

### 17.1 更正的原因

- 第 16.3 节按 Figma 写成“返回不会再次提交 / Returning won't send it again”，并在第 16.3 节末尾提出它与恢复规则字面不一致。
- **按已批准的规则**：返回 Avatar 页面后会按请求 ID 读回；Host 的记录证明从未接受、且原请求内容仍保存在这台设备上时，会用同一个请求 ID、内容和读取位置恢复（再次发送同一个请求）。“不会再次提交”这句绝对表述因此不准确。
- **用户决定**：保留这条恢复路径，改措辞。

### 17.2 改动

- **发送中说明**：
  - 中文：“离开只会停止等待，请求仍可能执行。返回后会继续确认这次请求的结果。”
  - 英文：“Leaving stops the wait. The request may still run. Return to check the outcome of this request.”
- **代码与测试**：
  - 资源：`i18n/messages/host/avatar/en.ts`、`zh-Hans.ts`。
  - 页面注释：`AvatarScreen.tsx`，改为“返回后继续确认这次请求的结果（读回，不另起请求）”。
  - 测试：`tests/screens/host-avatar.test.tsx` 的测试名和中英文断言。
- **App 文档**（`docs/app/hosts.md` 及中文）：
  - 长操作的“Read back, never sent again / 读回，不重发”改为“Read back first / 先读回”，并写明：只有 Host 的记录证明从未接受、而且原请求内容仍保存在这台设备上时，才用同一个请求 ID、内容和读取位置恢复；从不另起请求代替它。
  - Avatar 页面一节去掉“返回后读回它，不会再发起一次 / without asking again”，改为：返回后继续确认这次请求的结果；无法证明时保持结果未知，不另起请求。
- **其他位置不改**：仍写着“never sent again”的地方属于访问修改和配对（`access/`、`pairing/`），那些请求确实从不重发，与长操作无关。

### 17.3 验证

- **审查中的情况**（复审报告，原样保留）：原有页面测试在审查中首轮超时，原样重跑通过。本节没有复现或改动那项测试。
- **本轮**：
  - App：`pnpm test` 74 个文件、1511 项通过；`typecheck`、`lint` 通过。
  - 检查：`check_docs.py` 108 份，0 个问题；`git diff --check` 通过；文档站从临时克隆 `pnpm build`、`pnpm test` 通过。
  - 只改了文案和文档，没有重复真实服务验证和 Python 测试。
- **`15f6629f` 的 CI**（08:52 UTC 查询，push 触发，尝试 1）：Quality 50761060440、Linux package 50761060524、macOS package 50761060324、Docs site 50761061043 通过；iOS App 50761060380 仍在运行。

### 17.4 状态

- **交付**：措辞更正留在工作区，由用户提交、推送。
- **之后**：我核对包含这次修改的提交 SHA 应触发的 CI，全部通过后直接开始 Setup 配置原文编辑与安全保存单元。先处理配置路径参数编码这个前置项；用户可见状态向 Avatar 同步、profile 完整快照不在这个单元扩展。

### 17.5 0f5401d2 的 CI

用户把第 17 节的措辞更正提交为 `0f5401d2` 并推送。它应触发的运行（push，均为尝试 1）全部通过；`release.yml` 只在发布时运行，不适用：

| 工作流 | 运行 | 结论 |
| --- | --- | --- |
| Quality | 50767358614 | 通过（09:27 UTC） |
| Linux package | 50767358723 | 通过（09:18 UTC） |
| macOS package | 50767358430 | 通过（09:17 UTC） |
| Docs site | 50767359462 | 通过（09:15 UTC） |
| iOS App | 50767358453 | 通过（09:43 UTC） |

Avatar 启停单元到此结束。

## 18. Setup 第一个单元：配置基础与原文编辑（2026-12-21 起）

用户的架构要求：Setup 的选项、默认值、必填条件、凭据需求、依赖和模型资源需求都来自实际所属模块；Host 负责权限、管理接口和编排，只保留平台、权限、发行产物和安装策略的过滤。只装基础包时 Setup 仍要能给出选择（用户 2026-12-21：基于已有代码，而不是安装以后）。三个单元依次审查；本节为第一个单元。

### 18.1 配置来源盘点

逐一核对了 `tools/setup/choices.py`、模板、CLI 提问（`cli/commands/setup.py`）、配置校验、管理 API、App Setup、Doctor、启动和安装需求解析，按事实分类：

- **所属模块已声明、但 Host 另有副本**：
  - 实现清单：入口点 `alphaavatar.<type>` 与构建目录。副本是 `choices.TRANSCRIPTION`/`SYNTHESIS`、Doctor 的 `_BUILT_IN`。
  - 依赖：runner `REQUIRES`、`plugin_requirement`、`vdb_requirement`。副本是手写的 `choices.requirements()`；`bundle_requirements` 为了在只装基础包时规划，复刻了 router/persona 的 runner 规划。
  - 各实现默认读取的凭据变量（写在插件的 `get_plugin` 和建模代码里）。副本是 `choices.KEYS`/`OPENAI_KEY`、`credentials()` 里的 LiveKit 与 Qdrant、`credentials.DEFAULT_CREDENTIALS`（还漏了插件读取的 `GEMINI_API_KEY`）、模板的 `REQUIRED_ENVIRONMENT`。
  - TTS 规则：语音插件创建实例时执行；Agents 的 `TTSConfig` 又按 `voiceai`、`openai`、`tts-1`/`tts-1-hd` 写死一份。
- **所属模块没有声明，只能写死在 Host**：
  - 后端可服务的服务商及其凭据变量（LangChain 的映射写在建模函数里）、哪些部分接受自托管服务器（`SERVED`/`SPEECH_SERVED`）。
  - 模型设置的位置和默认值：`MODEL_SETTINGS`、`EMBEDDINGS`，以及 `PROCESSORS`——它照抄 memory/persona 插件配置的默认开关和任务名。
  - 显示名：`NAMES`、`USES`、CLI 的 `SPEECH`/`PARTS`/`LABELS`。`AvatarModulePlugin.title` 存的是模块名，没有用于显示。
- **已由所属模块负责、Host 没有副本**：本地感知模型的文件（Silero、语义寻址、Smart Turn、说话人、人脸），通过 Agents 的解析器下载和缓存。模板中只有模型名这类取值，属于 Bundle/Profile 的内容。
- **App**：没有写死的服务商、模型或凭据清单。

### 18.2 第一版方案（已否决、已回退，2026-12-22）

- **第一版做法**：
  - 每个插件新增 `description.py`（入口点组 `alphaavatar.descriptions`），声明凭据、服务商和模型位置；
  - 安装包目录携带这些代码，供只装基础包时读取；
  - Host 的 Setup 和启动改为读这些声明。
- **否决理由**（用户）："还是硬编码"；改动 118 个文件，范围过大，而且另起了一层声明。
  - avatar-core/avatar-agents 随 Host 一起安装，配置结构可以直接从 avatar-agents 读取。
  - 插件先由用户选择并安装，再由 `.plugin` 找到 factory；runner、模型和 key 都从实例配置得出。
- **回退**：回到 0f5401d2。
  - 保留：App `HostClient` 多段路径按段编码及其测试；`test_local_entry.py` 中等待网络入口的测试辅助函数修复（两个入口都打开后再使用）。
  - 整个工作区事先存为补丁：scratchpad `setup-round-backup/`（`tracked.patch` 加 16 个新文件）。
  - 已重新安装 12 个插件包的元数据，环境中不再有 `alphaavatar.descriptions` 入口点。
- **本轮核实的事实**（与方案无关，仍然成立）：
  - RAG 未配置 `openai_api_key` 时读取 `OPENAI_API_KEY`；
  - Google 对话模型缺 key 时改用应用默认凭据（`required=False`），但模板注释和 `config init` 把 `GOOGLE_API_KEY` 列为必需；
  - 向量库未写地址时，`QDRANT_URL` 有值就连接该服务器，没有就用本地 LanceDB。

### 18.3 新方案（待用户确认）

见本轮回复："选择 → 安装 → 由 factory 得到配置、runner、模型和 key → 凭据 → 校验并启用"。用户确认后再细化到文件，并开始实现。
