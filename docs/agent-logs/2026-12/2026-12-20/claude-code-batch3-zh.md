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

### 18.3 新方案：用户的决定（2026-12-22）

用户已在 30e9b082 提交回退后的状态，并确认按以下决定实现：

- **流程**：avatar-agents 随 Host 安装，配置结构直接读它。先选部分和实现（`<section>.plugin`），再安装；之后由 `.plugin` 找到 factory，从实例配置得出 runner、模型和 key。
- **Setup 包含 config init**，不另写一套生成代码。
- **不手写模板**：profile 由 schema 生成，取值为默认值，注释来自 `Field(description)`。
- **schema 默认值改用 demo.yaml 的取值**，demo.yaml 本身不动（面向开发者的演示配置）。工具默认开启：DeepResearch、RAG、MCP，但 MCP 不带默认服务器。
- **规则**：配置中没写的设置取 schema 默认值；是否读环境变量，由对应 schema 自己的初始化决定，不写死在 Host。
- **服务商选择**：CLI 用选项，App 用下拉列表；所需 key 按实际选择的服务商统计。
- **代码位置**：每个后端在自己的模块里列出服务商，不放在 provider 包顶层的 `__init__`；顶层 `__init__.py` 不放通用函数；不为此新抽象出 helper。
- **测试**：只保留为实际代码服务的必要测试；删除固定配置、表格、长度之类的测试。

### 18.4 实现

- **schema 默认值**（Agents 与插件）：
  - Avatar 名称和介绍；语音：STT `openai_segment`/`gpt-4o-transcribe`，TTS `openai`/`gpt-4o-mini-tts`/`ash`，语速 1.15，并附 instructions；VAD `silero`；视觉开启。
  - memory/persona 的 `vdb_config` 默认值（collection 名称与 `default_embedding()`，即 OpenAI `text-embedding-3-small`）；MCP `enabled` 为真，但没有服务器时既不创建也不选中（`AvatarConfig.plugin_factories()` 与 `get_tools`）。
  - 各插件自身设置：loop 模型任务与推理强度；router 的 `avatar_identities` 与 `transcript_wait_sec` 3.0；memory 的检索、合并与三个任务（ENV 记忆开启，Gemini）；persona 画像任务；RAG `docling`；status 的 factory 新增 `settings()`。
  - `ExecutionPolicy.max_session_seconds` 默认 1800，由其 before validator 在设置缺省时读 `ALPHAAVATAR_MAX_SESSION_SECONDS`；删掉 Host loader 里的特例。
- **profile 生成**（`host/configs/template.py` 重写，删除 `configs/templates/` 下 12 个 YAML）：
  - 每段从其所属 schema 写出：Avatar 各段来自 Agents，Host 的来自 Host，所选实现的 `init_config` 来自该实现已安装的包（factory 的 `settings({})`）。
  - 只读 schema 的声明默认值，不构造嵌套模型，避免把环境变量的值写进文件；长文本写为折叠块，并检查能原样读回。
  - `create_bundle(..., given=..., texts=...)`：`given` 为替换默认值的设置；`texts` 为 Setup 已生成的文本。删除 `SECTIONS`、`REQUIRED_ENVIRONMENT`、`change_profile` 与 `Change`。
- **凭据需求**（Agents 契约 + 各所属模块）：
  - `AvatarModulePlugin` 新增 `credentials(section)`、`providers(task)`、`task_credentials(task, purpose)`；新类型 `CredentialNeed`、`ServedProvider`。
  - `credential_needs(config)` 只汇总已选部分的 factory、其任务所在后端、向量库 embedding，以及使用 Qdrant 时可选的 key；`merged_needs` 把同一变量的用途合并。
  - 各后端在自己的模块列出服务商（`openai/__init__.py`、`langchain/__init__.py`）；语音 STT/TTS factory、DeepResearch、RAG、LiveKit 各自给出变量。
  - Host：`configuration_needs`/`check_credentials`；`start`/`dev` 加载后检查，Avatar 服务在阶段 `check the credentials` 失败。只说明变量名和用途，不显示值；可选的（例如 ENV 记忆的 Google key，缺少时用应用默认凭据）不当作必需。
- **Setup**（`tools/setup/choices.py` 重写，新增 `tools/setup/describe.py`，`cli/commands/setup.py` 重写）：
  - 新 bundle：01 部分（名称、Avatar ID、每个选择实现的设置，只提供 catalog 能安装的实现，默认为 schema 的，能关的可选 Off）→ 02 安装 → 03 模型 → 04 凭据 → 05 校验并按已安装的包写出 bundle。
  - 03/04 的内容由新环境的解释器回答（`python -I -m alphaavatar.host.tools.setup.describe`，JSON 进出）：每个服务商任务的可选服务商、向量库 embedding，以及 schema 标记为 `json_schema_extra={"setup": "asked"}`（语音模型、音色）或 `{"setup": "server"}`（语音 `base_url`）的设置。标记的默认值只对默认实现提供；schema 不需要的（Voice.ai 的音色）可按 Enter 留空。
  - 同类任务先提供已选的模型（`As for …`）；能由自有服务器代替的服务商可选自有服务器，其 key 变量按 URL 命名，语音的服务器除本机外须 `https://`。
  - 模型选定后，按所选 embedding 再查一次 Avatar 已有的向量库，冲突在询问凭据之前拒绝。
  - 现有 bundle：先规划（`--plan` 不需要凭据，upgrade 读它）；安装前离线检查会话传输凭据；安装后按已安装的包检查所需凭据，缺少即失败并指出名称。
  - Linux 包中的 `config init` 按 Setup 的提供方式写各部分：catalog 不能安装的（本版本的 RAG）写为关闭，这样 `config init` 之后可直接 `setup <bundle>`。源码检出中仍是各 schema 的默认值。
  - `config init` 列出已安装部分读取的凭据（必需与「Read if set」分开）；尚未 setup 的 Linux 包、或各部分未安装时不列，交给 setup 和 `config check`。
  - Doctor 判断「自定义插件」改按声明它的发行包是否属于本版本，不再维护 `_BUILT_IN` 清单。
- **文档**（中英同步）：`docs/cli/setup.md`（新 bundle 的五步、凭据一节、现有 bundle 安装后的检查、示意输出；旧录制标注为之前的提问顺序）、`docs/cli/config.md`（凭据来源、缺凭据时 start/dev 拒绝、`config init` 的生成方式与输出）、`avatar-plugins/README.md`（factory 的 `credentials`/`providers` 与 setup 标记）、`docs/quickstart.md`、`docs/DEPLOY.md` 与 `docs/cli/README.md`（不再称「参考配置」，改述新的提问顺序和默认开启的工具）；`setup --help` 同步。

### 18.5 测试的取舍

- **删除**（对应代码已删除，或只是固定内容）：
  - 选择组合表与其需求表；`PROCESSORS`/`bundle_shown`；runner 数量；各部分的服务商与模型表；
  - 模板逐字、逐行布局与「等于参考配置」的测试；
  - 现有 bundle 摘要中模型、向量库和工具各行的测试（摘要现在只列各部分的实现）。
- **保留并改写**：
  - 自有服务器 key 变量按 URL 区分；key 变量与 `base_url` 不一致时在校验处拒绝；URL 规则与后端一致；
  - 真实请求测试：每个自有服务器只收到自己的 key，从不收到 OpenAI 的；
  - catalog 记录的模块给出存储命名空间；远程推理不规划本地模型与 CUDA；编辑过的 bundle 的规划覆盖 start 解析的需求（另外最多多出已提供的服务商后端）；裸基础包规划时不导入任何插件；
  - CLI：会话凭据离线检查且不显示值；安装成功才启用；Ctrl+C/输入结束不启用；凭据存储与替换；结束启用时 current、bundle、凭据一致；名称冲突；手改过的 bundle 逐字节不变；向量库 embedding 冲突；非 release 构建需 `--artifacts`。
- **新增**：
  - 生成的 bundle 中每个值读回都等于其 schema 默认值（含各实现自身设置）；`given` 只替换给定的设置；环境变量中的值（含凭据）不会写进任何文件；
  - describe 在独立解释器中按名称回答、不含值，拒绝时指出设置；
  - Avatar 服务在 `check the credentials` 阶段失败且不构建任何东西；
  - CLI：每个部分先问服务商再问模型，每个 key 只问一次；Voice.ai 不提供 OpenAI 的默认值、音色可留空；语音自有服务器；可选的 Google key 不询问；现有 bundle 安装后缺凭据失败；按所选 embedding 在凭据之前拒绝。
- **因新默认值和启动检查而调整的已有测试**：`config check` 的显示（语音、视觉、ENV 记忆开启）；样例里 loop 的模型改为显式 `null`（缺省时取默认任务，不再无效）；STT 缺 `model` 不再报错（取默认值），只保留空值与空白两例；`start` 遇到缺凭据时以退出码 2 失败于 `check the credentials`；dev 子进程带虚构凭据；不可用插件清单加上默认开启的 DeepResearch 与 RAG。
- 关键新逻辑都用变异验证过测试确实会失败：安装后不再查向量库、`--plan` 前检查会话凭据、去掉安装后的凭据检查、`config init` 忽略 catalog、对任何实现都提供默认值、Avatar 服务不检查凭据。

### 18.6 验证

基于 30e9b082 的工作区（未提交），全部离线（`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`），按组运行，最终代码上一次跑完：

| 组 | 结果 |
| --- | --- |
| avatar-core / avatar-rtc / avatar-agents | 62 / 2 / 132 通过 |
| avatar-plugins | 383 通过 |
| Host management / application / execution | 500 / 17 / 32 通过 |
| Host cli / configs / setup | 117 / 119 / 160 通过 |
| Host doctor / log / packaging / upgrade / cleanup / version | 92 / 4 / 21 / 26 / 14 / 44 通过 |

- 合计 1725 个，全部通过；未留下字节码文件。警告为已有的 OmegaConf 语法用例与依赖的弃用提示。
- `ruff check`、`ruff format --check`、`git diff --check`、`uv lock --check`、`check_workspace.py`、`scripts/protocol/export.py --check`（契约不变，App 的 `generated.ts` 无需更新）、`check_docs.py`（108 篇，0 个问题）均通过；`examples/agent_configs/roles/demo.yaml` 未改动。
- 文档站：本地克隆提交工作区改动后在 alphaavatar-docs 构建，站点测试 76 个通过，check-export 858 个地址全部可达。
- 未做：真实安装包上的 setup、真实服务商与 LiveKit、App 测试（App 未改）。

### 18.7 留给审查的问题

1. **RAG 默认开启，但本版本 catalog 不提供 RAG**：Linux 包中的 `config init` 因此写为关闭（与 Setup 一致）。另一种做法是把 RAG 加进 `setup-catalog`，由用户决定。
2. **现有 bundle 的安装摘要只列各部分的实现**，不再在安装前显示每个任务的模型、向量库和工具：这些需要已安装的包才能读出，原先靠 Host 侧的表格。
3. **规划时包含所有已提供的服务商后端**（`provider[openai]` 与 `provider[langchain]`）：插件自身设置写为空时，安装前读不出其任务，最多多装一个后端。
4. **问题以设置路径命名**（如 `Provider for memory.conversation_delta`）：所属模块没有显示名（`AvatarModulePlugin.title` 存的是模块名），这一版不在 Host 另建名称表。
5. **在隐藏输入（getpass）处按 Ctrl+C 时，该行不换行**：此前就是这样，本轮未改。
6. `docs/cli/cli.html` 中的 setup 录制仍是旧的提问顺序，需要重新录制（已在 18.8 重录）。
7. 已有、未改：loop 模型名写成空白（`" "`）时校验通过（已在 18.8 修正）。

### 18.8 第七点的修改与 uv 0.14.0（2026-12-22）

用户：先改第七点（getpass 处 Ctrl+C 不换行、loop 模型名空白通过校验、cli.html 的 setup 录制），再讨论 18.7 的 1–5；其间又说：uv 有最新版本的话可以更新。

- **getpass 处 Ctrl+C**：`Report` 新增 `secret()`，与 `ask()` 一样在 Ctrl+C 或输入结束时结束该行；Setup 的隐藏输入改用它。CLI 测试加上隐藏输入处中断的用例（变异验证：去掉换行即失败）。
- **空白模型名**：`ProviderTaskConfig` 的 `model` 加字段校验，空串和空白都在字段处拒绝（例如 `loop.init_config.model.model`），所有服务商任务共用。`test_check.py` 加 loop 与 Memory 任务两例（变异验证：去掉校验即失败）。另发现、未改：`vdb_config.embedding` 里的空白模型名在 `config check` 时仍通过，因为 `vdb_config` 是自由字典，检查时不按任务 schema 校验。
- **uv 0.10.0 → 0.14.0**（PyPI 最新）：
  - 修改：两个构建脚本的 `UV_VERSION`，quality、linux-package、macos-package、ios-app 四个工作流中的六处 `pip install uv==`，`[tool.uv] required-version`，CONTRIBUTING 与 quickstart（中英）。
  - 本机 `~/.local/bin/uv` 用 `uv self update 0.14.0` 从 0.11.11 升级，否则 `required-version` 会拒绝它。
  - 核对了 0.11–0.14 的不兼容改动：锁文件中没有非 `.tar.gz` 源码包；Python 都已固定（`.python-version` 3.13，构建脚本 3.13.12）。
  - 0.14.0 下 `uv lock` 不改变锁文件，`uv sync --all-packages --locked` 与 `uv pip check` 通过，Linux 构建通过（manifest 记录 uv 0.14.0）。macOS 与 iOS 工作流无法在本机验证。
- **构建时发现的遗漏**：`packaging/linux/build.sh` 末尾内嵌的检查仍从 `choices` 导入已删除的 `Selection`/`requirements`，构建因此失败。已改写：按包中 `config init` 和 setup 的方式写 bundle（catalog 能装的取默认，不能装的关闭），在裸基础包里像 `setup <bundle>` 那样规划，断言没有装不了的选择；本机不运行模型时不规划本地模型库。结果：默认 bundle 105 个包 516 MB，本机不运行模型 86 个包 221 MB。文档中的「约 210 MB」随之改为约 220 MB。
- **重录 cli.html**：
  - 包：用工作区源码构建，`packaging/linux/build.sh --app <App Web 导出> --allow-dirty --max-glibc 2.32`，uv 0.14.0，Build ID `0.6.9-30e9b0829e9c-dirty.20261222061304`。包内 Host 与 Agents 的相关源码与工作区逐字节相同；构建期间只改了 `docs/`，构建不读它。
  - 环境：bubblewrap 0.4.0，系统只读，网络共享，录制用的空 home 挂为 `/home/tester`；用包自带的 `install.sh --file … --non-interactive` 安装。录制辅助脚本放在 scratchpad，不进仓库，在 PTY 中按规则作答。
  - Ctrl+C：让 bwrap 忽略 SIGINT，沙箱内再恢复为默认后 exec setup（本机 coreutils 8.30 没有 `env --default-signal`），使退出码 130 来自 setup 本身。
  - 重录面板：init-bare、check-bare、setup-unserved、setup-first（真实下载并安装 105 个包，`PASS · 8 runners`）、setup-bundle、check、setup-cancel、setup-interrupt、setup-nocolor。setup-first 与 setup-interrupt 的标题、中英页面说明中的录制条件已更新；setup 指南中的录制块由 `cli_preview.py blocks` 生成，示意块改为只显示列表在询问时的样子，现有 bundle 的步骤按录制改为四步。
  - 录制中发现并修正：存储凭据的提问显示设置目录的绝对路径（录制里是本机路径），改为与 Environment 一样按 home 相对路径显示；`cli_preview.py` 生成的页面保留了行尾空白（以 Enter 作答的提示），按 `plain()` 已有的规则去掉。
  - 页面中没有本机路径、凭据值；无颜色面板中没有转义字符。
- **验证**：最终代码上离线全量测试 1728 个全部通过（cli 120、configs 119、setup 160、management 500、doctor 92，其余各组同 18.6），未留下字节码；ruff、格式、`git diff --check`、`uv lock --check`、工作区检查、协议契约（不变）、文档检查（108 篇，0 个问题）、四个工作流的 YAML 解析与 `build.sh`/`install.sh` 语法检查都通过；文档站本地构建通过，站点测试 76 个，check-export 858 个地址。

### 18.9 18.7 中已定的两项（2026-12-22）

- **第 1 项，RAG 进入安装 catalog**（用户：选「先精简依赖再加入」；RAG 要默认开启，让用户知道有这个能力，再自行开关；0.7.1 会优化工具插件，现在能保持现状就保持；Character 保持不纳入）。
  - 不纳入的原因见 2026-11-05 的安装记录：「rag 和 character 依赖太重（docling、playwright 浏览器）」，当时没有计量。
  - 计量（按 `catalog.py` 的闭包与 wheel 选择）：在默认 bundle 之上，RAG 多 109 个包、约 305 MB 的 wheel。`raganything[all]` 的 `[all]` 不带来任何 catalog 中没有的包，体积来自其必需依赖 mineru（约 90 MB）、docling（约 72 MB）、lightrag 及其传递依赖；不改插件就精简不了，因此保持插件与依赖不变。
  - 改动：`setup-catalog` 组加入 `alpha-avatar-plugins-rag`。RAG 的依赖含 torchvision，PyPI 的 Linux 版按 CUDA 版 torch 构建，因此在 `torch-cpu.txt` 加入 CPU 版 torchvision 0.24.0（与锁文件同版本，SHA-256 已下载核对，要求 `torch==2.9.0`，不含 CUDA 库）。`uv.lock` 随之更新（uv 0.14.0 同时把格式升为 revision 5）。
  - 「本机不运行模型」的计划中 RAG 也关闭（其文档解析在本机运行版面模型）：构建检查与测试同步。
  - 测试：「安装不了的选择」改用 `character.plugin: airi`；规划测试断言 RAG 在计划中；两个关于 OpenAI key 的测试显式关闭 RAG（RAG 直接读 `OPENAI_API_KEY`，不走服务商任务）。
  - 文档：删去「本版本 setup 不安装 RAG」；`catalog 没有的部分`的例子改为 Character。
- **第 5 项，规划包含所有已提供的服务商后端**：保留。实测只在所有任务只用一个后端时才多装：多装 openai 后端只多 opencv-python-headless（54 MB，人脸识别开启时本来就要），多装 langchain 后端约 23 个包、12 MB。

### 18.10 18.7 第 2–4 项按建议执行；交给设计 agent 补齐的 App Setup 设计（2026-12-22）

用户：第 2、3、4 项按建议；提交和推送由用户自己做。

- **第 2 项**：保留（缺省的 STT `model` 取默认值；`start` 缺凭据以退出码 2 失败于 `check the credentials`）。
- **第 3 项**：describe 对现有 bundle 也返回模型；Setup 在安装后以第 03 步「Models」逐行列出，只显示、不提问：任务为「名称: 服务商 模型」，自有服务器只写「a server of your own」，不显示其地址。两条路径都是五步（Parts、Install、Models、Credentials、Validate）。测试断言列出的是 bundle 设置（含手改）中的模型；变异验证：去掉列出即失败。
- **第 4 项**：各部分的名称写在 Agents 的容器字段上（`Field(title=...)`：`AvatarConfig.loop` 为 Conversation loop，`VoiceConfig.stt` 为 Speech recognition，`ToolsConfig.rag` 为 RAG 等；`deepresearch` 与 `rag` 共用 `ToolConfig`，所以不放在 `plugin` 字段上）。`choices.title(location)` 读取它；Setup 的部分提问和安装摘要都用名称；任务仍用任务名，设置仍用路径，错误信息仍指出设置路径。

#### 设计补齐要求（App 的 Setup）

背景：App 的 Setup 页现在只读（已保存的 bundle、默认 bundle、Running configuration）。Batch 3 要让 App 也能完成 Setup，流程与 Host 的 `alphaavatar setup` 相同；CLI 的真实画面见 `docs/cli/cli.html` 的 setup-* 面板，可作逐项参照。选项、默认值、名称、凭据都由 Host 按其 catalog 和已安装的包给出，App 不写死任何清单；凭据的值任何时候都不显示。中英文、四种布局都要。现有组件优先复用（FactCard、RowGroup/InfoRow、Primary/Secondary/DangerQuiet/Danger 按钮及忙碌态）。

1. **入口**（Setup 页）：「新建 bundle」；每个已保存的 bundle 一个「安装并启用」。操作期间页面其余内容照常只读显示。
2. **新 bundle，五步，带步骤指示**：
   - **01 部分**：
     - bundle 名称、Avatar ID（默认与名称相同）。名称已被占用分两种：已有同名 bundle（提示可直接对它运行 Setup）；同名 profile 目录已存在、可能被其他 bundle 共用（只能换名）。
     - 然后每个部分一行：部分名称（如 Speech recognition、RAG）加下拉列表。选项为该 Host catalog 能安装的实现，可关闭的另加 Off，默认项标出。
     - 只有一个选项的部分显示为固定值（「唯一选项」）。
     - MCP 显示「尚无服务器：在其设置中添加」。
   - **02 安装**：
     - 确认前显示摘要：配置（bundle，是否将成为默认；Avatar ID；版本与平台）、各部分的实现、安装信息（包数、下载量或「已安装，复用」、计划编号、环境位置；保留自当前环境的包）。
     - 主按钮「安装，然后选择模型」，另有取消。
     - 安装中：总进度和当前下载项。取消后说明「未启用任何内容」。默认 bundle 约 219 个包、815 MB，需要约四倍的空闲空间。
   - **03 模型**（安装后才出现，内容由新环境的包给出）：
     - **服务商任务**：一行一个，以任务名为标签，如 `memory.conversation_delta`；对话模型为 `loop.init_config.model`。
       - 服务商下拉：该任务后端支持的服务商，当前的标为默认。
       - 同类任务已选过的模型排在最前（「As for 某任务: 模型」）。
       - 能代替的服务商另有「使用自有服务器（该服务商的 API）」。
       - 模型文本框：只有沿用默认服务商时才预填默认模型。
       - 选自有服务器时出现 URL 输入框，预填上一次填写的服务器。错误就地显示：须为 http(s) API 根地址；不能含凭据、query、fragment；端口须为 1–65535。
       - 只有一个服务商的任务显示为固定值，例如 ENV 记忆只能用 Google。
     - **向量库 embedding**：Memory、Persona 各一行，规则同上。
     - **语音**：
       - 模型文本框（必填；只有默认实现时才预填）；
       - 音色（OpenAI 必填；Voice.ai 可留空，显示为「无」）；
       - 「使用自有服务器」开关（默认关），打开后填 URL。除本机外须 https，否则就地提示。
   - **04 凭据**：
     - 「设置了才读取」的变量单列说明，不要求填写，例如 ENV 记忆的 Google key。
     - 必填变量每个一项，列出读取它的所有部分。输入框遮盖（LiveKit URL 除外）。
     - 已在 Host 的环境、.env 或已存储凭据中有值的，标为「已设置，留空即保留」，不显示其值。
     - 「存储到 Host（仅你可读）」默认不选。已存储的值被替换时单独确认，并说明其他 bundle 可能也在读取它。
     - 错误：缺少的逐个指出；LiveKit URL 不合法或不是 TLS，只指出问题，不回显所填值。
   - **05 校验**：
     - 进行中状态；通过时显示 runner 数。
     - 结果页：bundle 已启用并成为默认、环境位置；未存储的凭据说明「启动时从环境或 .env 读取」；下一步为 Doctor。
3. **现有 bundle**：
   - 确认摘要（各部分实现、安装信息）→ 安装进度。
   - 03 模型：只读列表，按 bundle 设置显示；自有服务器只写「自有服务器」。
   - 04 凭据：只说明来自 Host 的环境、.env 或已存储凭据，不提问；缺少即失败并逐个指出。
   - 05 校验 → 已启用。
   - 整个过程中 bundle 的文件不改动；这一点要在页面上说明。
4. **拒绝与失败**（每种都说明「未启用任何内容」，并给出原因和下一步）：
   - 选择了本版本 catalog 不提供的实现：指出设置，例如 `character.plugin: character 'airi'`；
   - Avatar 已有的向量库是用另一个 embedding 建的：指出表、原 embedding，建议换集合名或改回原模型。现有 bundle 在安装前发现；新 bundle 在选完模型后、问凭据前发现；
   - 会话传输设置或凭据不合法：只指出字段或变量名；
   - 安装失败；
   - 新环境拒绝该 bundle（附诊断）；
   - 校验失败（附 `config check` 的诊断）。
5. **中断与连接**：
   - 在任何一步取消或关闭：说明未启用、什么也没写入。
   - App 断开时，长操作在 Host 上的状态沿用 Batch 3 第一阶段的「结果未知、可恢复」页面模式。这需要设计确认 Setup 各步怎样接上这套模式。
6. **文字**：
   - 部分用 schema 给出的名称：Conversation loop、Context、Voice activity detection、Speech recognition、Speech synthesis、Status events、Interaction router、Virtual character、Memory、Persona、DeepResearch、RAG、MCP。中文译名由设计给出，App 自己的界面文字放在 i18n。
   - 任务用任务名，设置用路径。

工程侧对应的缺口（不属于设计，后续单元补）：管理 API 尚无 Setup 的接口，需要的有：
- catalog 提供的部分与实现；
- 安装计划；
- 安装长操作及其进度与取消；
- describe 的模型与凭据清单；
- 提交模型答案与凭据；
- 校验与启用。

### 18.11 用户提问与 KD-65（2026-12-22）

- 用户要求先停下，答完问题再继续。所答内容：bundle 只是配置，与「是否已安装」无关；`config init` 写出各部分的选择（Agents 配置），`setup <bundle>` 按这些选择安装对应的包；插件自己的设置（`init_config`）要装上插件才能完整写出；各 profile 文件的位置与结构；01 Parts 只有 schema 允许为空的部分能选 Off。
- 发现并按用户决定登记 **KD-65**（`docs/bugs-zh.md`、`docs/bugs.md`）：新流程的 01 Parts 不问插件设置里的本机模型开关（人脸、说话人、轮次判断、语义寻址、ENV 记忆），默认全装；旧流程用 Host 里写死的知识一问全关。暂不处理。
- 停下时的状态：带 RAG 的安装在新环境中以 `FileExistsError` 失败（`thop` 与 `ultralytics-thop` 都提供 `thop` 模块；`doclayout_yolo` 与 `ultralytics` 都装 `bin/yolo` 脚本），修复方案等用户同意；cli.html 尚未用新录制更新。

### 18.12 对齐「先选包、再按包的配置选能力」（2026-12-22）

用户指出：实现没有对齐要求，应当先选择安装哪些包，再根据包的配置，选择是否使用每个可开关的能力（以 `enabled` 表示），例如关闭 ENV 记忆、工具记忆；否则在 Setup 和 App 里关不掉 ENV 记忆，就绕不开它的模型和 key。用户随后确定：

- **要问的开关**（7 个）：`vision.enabled`；Memory 的 `conversation`、`tool`、`environment`；Persona 的 `profiler`、`speaker`、`face`。轮次判断和语义寻址不问，以后需要再加（并入 KD-65）。
- **删除的开关**（与「选不选实现」重复，用户批准，`examples/` 中对应的行一并删除，含 demo.yaml 的 4 行）：
  - `tools.mcp.enabled`：与 `tools.mcp.plugin` 重复。
  - `router.init_config.audio_activity.enabled`：Router 工厂原本要求选了 VAD 且开关开着，现在选了 VAD 就运行。
  - `status.enabled`：`status.plugin` 改为可以为空，选 Off 时 Engine 不创建 Status。更正：此前我说它「运行时没有代码读」是错的，它作为参数传给 Status 插件，关掉时 `StatusRuntime` 不建任何处理器；删除的理由是它与选择重复。
  - `memory.init_config.retrieval.enabled`：检索随 Memory 一起运行。
- **标记集中到一个文件**：`avatar-agents/alphaavatar/agents/configs/setup_marks.py` 定义 `ASKED`、`SERVER`、`SWITCH`。语音配置、Memory 和 Persona 插件、Host 的 describe 都从这里取；开发者说明写在 `avatar-plugins/README.md` 及中文版的「setup 会询问的设置」一节。
- **App 与 CLI 的交互**（用户）：每个能力一行开关，可展开看 schema 说明、是否需要模型、是否需要 key；初始按 schema 默认值；可以直接全部接受，或改完再全部接受。CLI 照此引导。

实现：

- **Setup 改为六步**：01 Parts、02 Install、03 Capabilities、04 Models、05 Credentials、06 Validate。
  - 03 先列出全部能力（编号、开或关、说明与设置路径，下一行是它用到的模型与默认供应商、key（`if set` 表示缺少也能工作）、本机运行的 runner），然后只问「Switch which (Enter takes them as listed)」：回车即接受；输入编号或名称切换并重列，直到回车。
  - 已有 bundle 的 03 只列出，不提问。
  - 关掉的能力，其下的任务不再出现在 04，读取的凭据不再出现在 05（`settings_tasks` 与凭据统计本来就跳过 `enabled: false` 的配置块）。
- **describe 报告每个开关**：遍历 Agents 各段与已安装插件的配置，找带 `SWITCH` 的字段，附上：
  - 它下面的服务商任务及其后端 `task_credentials` 给出的凭据；
  - 「开着与关着」两次 `plan_inference_runners` 的差，即它在本机运行的 runner。

  全由已安装的包算出，Host 没有清单。
- **安装冲突**：带上 RAG 后，`thop` 与 `ultralytics-thop`、`doclayout_yolo` 与 `ultralytics` 写同名文件，Setup 的安装以 `FileExistsError` 失败。修复：同一次安装中，前面的 wheel 写过的文件可被后面的覆盖（按计划的字母顺序，与开发环境 uv 的结果一致：留下 `ultralytics-thop` 与 `ultralytics` 的），环境原有的文件仍拒绝。回归测试与变异验证已做。
- **TTS 省略的语速与 instructions**：默认值改为 demo 的 1.15 与说明文字后，未写这两项的 Voice.ai（以及 `tts-1` 的 instructions）配置会被拒绝；示例 `pipeline_voiceai_airi.yaml` 由此暴露。修复在 `TTSConfig`：省略时按 `takes_speed`/`takes_instructions` 取 1.0 与 null，写了的照常校验。回归测试与变异验证已做。
- **测试**：
  - 新增：关掉 ENV 记忆与工具记忆后不问其模型、不列 Google 的 key、写出为关闭；describe 报告能力的模型、key 与本机 runner；同名文件安装；TTS 省略值。
  - 改动：已有 bundle 改为六步；Status 选 Off 不需要它的包；MCP 只以「没选插件」为不创建；Memory 与 Persona 的测试不再关闭检索；Memory 的「Context 不等 Memory 记录对话的消费者」改为只允许检索在等（被动检索本就是 Context 要读的）。

#### 设计补齐要求（App 的 Setup，完整版，取代 18.10 中的那一版）

背景：App 的 Setup 页现在只读（已保存的 bundle、默认 bundle、Running configuration）。Batch 3 要让 App 完成与 `alphaavatar setup` 相同的流程，CLI 的真实画面见 `docs/cli/cli.html` 的 setup-* 面板。选项、默认值、名称、说明、所需模型与凭据都由 Host 按其 catalog 和已安装的包给出，App 不写死任何清单；凭据的值任何时候都不显示。中英文、四种布局都要，现有组件优先复用（FactCard、RowGroup/InfoRow、Primary/Secondary/DangerQuiet/Danger 按钮及忙碌态）。

1. **入口**（Setup 页）：「新建 bundle」；每个已保存的 bundle 一个「安装并启用」。
2. **新 bundle，六步，带步骤指示**：
   - **01 部分**：
     - bundle 名称、Avatar ID（默认同名）。名称冲突分两种：已有同名 bundle（提示可直接对它运行 Setup）；同名 profile 目录已存在（只能换名）。
     - 每个部分一行，左为部分名称（Conversation loop、Context、Voice activity detection、Speech recognition、Speech synthesis、Status events、Interaction router、Virtual character、Memory、Persona、DeepResearch、RAG、MCP），右为下拉列表：本 Host catalog 能装的实现，可关闭的另有 Off，默认项标出。
     - 只有一个选项的部分显示为固定值。
     - MCP 标注「尚无服务器，添加后才连接」。
   - **02 安装**：
     - 摘要：配置（bundle 是否将成为默认、Avatar ID、版本与平台）、各部分实现、安装信息（包数、下载量或「已安装，复用」、计划编号、环境位置、保留自当前环境的包）。
     - 主按钮「安装，然后选择能力与模型」，另有取消。
     - 安装中显示总进度与当前下载项。默认 bundle 约 219 个包、815 MB，需约四倍空闲空间。
   - **03 能力**（安装后出现，由新环境的包给出）：
     - 每个能力一行开关，初始为 schema 的默认值，左侧是 schema 的说明。
     - 展开后显示：
       - 设置路径（如 `memory.init_config.environment.enabled`）；
       - 开启时要用的模型（任务名、默认服务商与模型）；
       - 需要的 key（变量名，标明必填或「设置了才读取」）；
       - 是否在本机运行模型（runner 名称）。
     - 底部一个「全部接受」：未改动时即接受默认，改动后接受当前状态。
     - 关掉的能力，后面两步不再出现它的模型和 key。设计需体现这种联动，例如在关闭时说明「其模型与 key 将不再需要」。
     - 当前会列出：视觉、对话记忆、工具记忆、ENV 记忆、用户画像、说话人识别、人脸识别。
   - **04 模型**（只针对开启的能力）：
     - **服务商任务**：一行一个，以任务名为标签（对话模型为 `loop.init_config.model`）。
       - 服务商下拉：该任务后端支持的服务商，当前的标为默认；同类任务已选的模型排在最前（「As for 某任务: 模型」）；可代替的服务商另有「自有服务器（该服务商的 API）」。
       - 模型文本框只在沿用默认服务商时预填。
       - 选自有服务器时出现 URL 输入框（预填上次的地址；须为 http(s) API 根地址，不能含凭据、query、fragment，端口 1–65535，就地报错）。
       - 只有一个服务商的任务显示为固定值（ENV 记忆只能用 Google）。
     - **向量库 embedding**：Memory、Persona 各一行，规则同上。
     - **语音**：
       - 模型（必填；只有默认实现时预填）；
       - 音色（OpenAI 必填；Voice.ai 可留空，显示为「无」）；
       - 「使用自有服务器」开关，默认关；打开后填 URL，本机以外须 https。
   - **05 凭据**：
     - 「设置了才读取」的单列说明，不要求填写。
     - 必填变量每个一项，列出读取它的部分。遮盖输入（LiveKit URL 除外）。
     - Host 已有值的标为「已设置，留空即保留」，不显示其值。
     - 「存储到 Host（仅你可读）」默认不选；替换已存储的值须单独确认，并说明其他 bundle 可能也在读取它。
     - 错误逐个指出：缺少；LiveKit URL 不合法或不是 TLS。不回显所填值。
   - **06 校验**：
     - 进行中状态；通过时显示 runner 数。
     - 结果页：已启用并成为默认、环境位置；未存储的凭据说明「启动时从环境或 .env 读取」；下一步 Doctor。
3. **现有 bundle**：
   - 确认摘要（各部分实现、安装信息）→ 安装进度；
   - 03 能力：只读列表（开或关，可展开看同样的详情）；
   - 04 模型：只读列表（自有服务器只写「自有服务器」，不显示地址）；
   - 05 凭据：只说明来自 Host 的环境、.env 或已存储凭据，缺少即失败并逐个指出；
   - 06 校验 → 已启用。
   - 过程中不改动 bundle 的文件，页面需说明。
4. **拒绝与失败**（每种都说明「未启用任何内容」，并给出原因和下一步）：
   - 选了本版本 catalog 不提供的实现（指出设置，如 `character.plugin: character 'airi'`）；
   - 已有向量库由另一个 embedding 建成：现有 bundle 在安装前发现，新 bundle 在选完模型后、凭据前发现；
   - 会话传输设置或凭据不合法：只指出字段或变量名；
   - 安装失败；
   - 新环境拒绝该 bundle（附诊断）；
   - 校验失败（附 `config check` 的诊断）。
5. **中断与连接**：
   - 任何一步取消或关闭：说明未启用、未写入。
   - App 断开时，长操作沿用 Batch 3 第一阶段「结果未知、可恢复」的页面模式；Setup 各步如何接上需由设计确认。
6. **文字**：部分用 schema 名称（中文译名由设计给出，App 自己的界面文字在 i18n）；能力用 schema 的说明，并附设置路径；任务用任务名；设置用路径。

工程侧对应的缺口（不属于设计，后续单元补）：管理 API 尚无 Setup 的接口，需要的有：
- catalog 的部分与实现；
- 安装计划；
- 安装长操作（进度、取消）；
- describe 的能力、模型与凭据清单；
- 提交开关、模型答案与凭据；
- 校验与启用。

### 18.13 标记的约束与校验、部分的选择、模型选项、向量库配置的类型（2026-12-22）

开始前，用户要求先把当时的工作区提交并推送：466c6888（`update`），本节的改动都在它之上，未提交。

用户在复查中指出并决定：

- **Status 必须有**，不加开关，默认 `default`，与其他必选部分一样：`status.plugin` 恢复为必填，`get_plugin` 总是返回 Status，Engine 恢复为 `self._status`（与 30e9b082 一致）。`status.enabled` 仍然删除，状态事件不再有总开关，只能用 `narration.enabled` 关掉播报。
- **标记要有约束和校验**：`asked` 必须给出选项或允许自行输入；`SWITCH` 只能用在 bool 字段上。此前 `check_marks` 写了却没有任何调用方，等于没有校验，这是我的疏漏。
- **选项写在 schema 里**，允许自行输入；服务商任务的模型选项由后端声明（见下）。
- **各部分的 `plugin` 字段由标记声明它选哪种能力**，取代 `AvatarConfig.selections()` 的手写表。
- **向量库配置改为带 schema 的类型**，用一个通用类型，不出现 Qdrant 命名；**不再从环境变量读 `QDRANT_URL`**（方案 A）。

实现：

- **`setup_marks.py`**（Agents）：
  - `selects(module)`：写在存放某部分设置的字段上（与 title 同处），因为 `deepresearch`、`rag` 共用 `ToolPluginConfig`，写在 `plugin` 字段上就得为它们各拆一个子类。13 个部分都已标上；`selections()` 改为从 schema 读出，顺序随 schema：Context、Conversation loop、语音（识别、合成、VAD）、Status……
  - `Switch`：`Annotated[bool, Field(strict=True, validate_default=True, …)]`。7 个开关都改用它，非 bool 的值和默认值都被拒绝。
  - `asked(options, custom=)`：没有选项又不允许自行输入时，定义时就报错；选项可以按实现分组（语音几种实现共用一个字段）。
  - `server(remote_https=)`：「其他机器必须用 HTTPS」由字段的所有者声明，Host 不再假定是语音。
  - `check_marks(model)`：递归检查，按字段路径指出问题。两处调用：Setup 的 describe 对每个 Avatar 段和每个所选插件的设置先检查，有问题就拒绝；契约测试检查 AvatarConfig 和全部 18 个已安装实现的设置 schema。
- **语音的选项**（`voice_config.py`）：
  - STT 模型：openai_segment 为 gpt-4o-transcribe / gpt-4o-mini-transcribe / whisper-1；openai_realtime 另含 gpt-realtime-whisper。
  - TTS 模型：openai 为 gpt-4o-mini-tts / tts-1 / tts-1-hd；voiceai 为 voiceai-tts-v1-latest。
  - 音色：openai 的 11 个；Voice.ai 没有选项（voice ID 自行输入）。
  - 都允许自行输入。默认值只在属于所选实现的选项时才预选，取代「只对默认实现给默认值」的写死规则。
- **服务商的模型选项**：`ServedProvider.models`。
  - openai 后端：gpt-5.6-luna / gpt-4o / gpt-4o-mini。
  - langchain 后端：OpenAI 对话（同上）和 embedding（text-embedding-3-small / -large），为此拆成 `OPENAI_CHAT` 与 `OPENAI_EMBEDDINGS`；Anthropic 为 claude-sonnet-5-5 / claude-opus-5-5 / claude-haiku-5-5；Google 对话为 gemini-2.5-flash / gemini-2.5-pro，embedding 为 gemini-embedding-001；OpenRouter 不列，直接输入。
  - 这些列表需要随服务商更新，只维护在后端模块这一处。
- **describe 与 CLI**：
  - describe 用一次通用遍历（Avatar 各段和所选插件的设置，任意深度）找全部标记，关掉的部分和开关下面的不再读。服务商任务按 `ProviderTaskConfig` 类型找，包括向量库的 embedding；每个服务商带上它的模型列表。
  - CLI 的 04 中，模型、语音的模型和音色都从列表中选，最后一项是「Another: type it」；没有列表时直接输入。「可以留空」仍以字段所有者的 schema 校验为准：只看类型的话，OpenAI 的音色也会被当作可留空。
- **向量库配置**（`agents/configs/vdb_config.py`）：
  - `VectorEmbeddingConfig`：`ProviderTaskConfig` 的子类，类型固定为 embedding，后端须是 runner 加载的那个。
  - `VectorStoreConfig` 是通用类型，字段为 `embedding`、`client_path`、`url`、`host`、`port`、`api_key`、`prefer_grpc`；`extra="forbid"`。
  - 有 `url` 或 `host` 时用服务器，否则用本机存储；「服务器即 Qdrant」只写在 `utils/vdb/backend.py`（`SERVER_BACKEND`、`LOCAL_BACKEND`、`SERVER_KEY`）。
  - 指定了服务器且没给 key 时，读 `QDRANT_API_KEY`；不再读 `QDRANT_URL`，存储在哪只看 profile。
  - Memory、Persona、MCP 各有子类，加上自己的 collection 名；MCP 以 `servers = False` 声明只存本机，配了服务器就在该字段处拒绝。
  - 删除 `default_embedding`、`snapshot_vdb_config`、`vdb_backend`。五个 runner 改为校验类型后读取（`server_settings()`，`create_embedding_model(store.embedding)`）。凭据统计、冲突检查（`recorded_conflicts` 改收 AvatarConfig）、Doctor、配置视图、Setup 规划都改读类型。
  - `config check` 现在会在出错的字段处拒绝未知键、空白模型名、没有端口的 host、给 MCP 配服务器。
  - 改为不读 `QDRANT_URL` 的原因：profile 会把每个字段都写出来，「键缺失才读环境变量」这一区分就不成立了，而 execution 子进程恢复快照时必须得到同一个存储。
- **上一轮遗漏的修复**：`configs/problems.py` 判断 MCP 是否创建时还在读已删除的 `enabled`，导致 MCP 服务器 Authorization 里的变量不被认作凭据。现在只看 `plugin`。
- **测试**：
  - 新增：标记的误用被按路径指出、`Switch` 拒绝非 bool、全部已安装 schema 的契约测试、describe 拒绝误用标记的 bundle、向量库错误设置在字段处被拒绝。
  - 改动：配置不读环境里的 URL；快照冻结的对象由 URL 改为 key；冲突检查改用校验后的配置；CLI 从列表选模型并自行输入一个；Persona profile 测试用 fixture 替换 embedding。
  - 原先依赖「Status 可关」的测试改为接受状态事件：`answering()` 排除状态输出。Doctor 和执行测试的样例删去已移除的开关。
  - 变异验证：去掉 describe 里的检查、去掉 `Switch` 的 strict，对应测试都会失败。

行为变化，需在报告中说明：
- 只设了环境变量 `QDRANT_URL` 的部署，要把 URL 写进 profile。
- Persona 的 Qdrant 存储以前没写 `face_collection_name` 时用 `<speaker>_face`，现在用 schema 默认的 `persona_face`。
- 配置视图里向量库的服务器地址以类型字段显示，key 显示为 `[redacted]`；以前整个字典都隐藏。

讨论中、未实现（用户要求先讨论）：把语音的模型、音色、instructions、语速移到各实现自己的设置 schema（`voice.*.init_config`）。届时 `takes_speed`、`takes_instructions`、`_taken_defaults`、STT 的 `options()` / `unsupported()`、按实现分组的选项，以及 Host 的 TTS 特例都可以去掉。代价是配置路径改变（如 `voice.tts.model` → `voice.tts.init_config.model`）。我建议把构建和重录放在语音迁移之后统一做一次，等用户决定。

### 18.14 18.13 之后：plugin 字段的标记、会话传输作为部分、去掉写死、两段安装、语音设置迁移（2026-12-22）

18.13 记的是当时的做法，下面几处之后按用户的复查改了，以本节为准。

**选择标记放在 `plugin` 字段上。** 18.13 的 `selects(module)` 写在存放设置的字段上，用户指出位置不对，也不必拆子类：
- 改为常量 `SELECTS`，写在每个部分的 `plugin` 字段上，不带参数；能力类型就是该段的路径（`voice.stt.plugin` 的能力类型是 `voice.stt`）。
- `AvatarConfig.selections()` 和 `HostConfig.selections()` 都从标记读出；`check_marks` 检查它只用在字符串或可空字符串字段上。

**会话传输也是一个部分。** 用户要求：标了选择的都要问，只有一个实现也列出来，rtc 同理，并且要通用：
- 01 Parts 里每个部分都作为列表问。
- Host 的会话后端改为插件：`SessionPlugin`（`service/sessions/base.py`），入口点组 `alphaavatar.host.rtc`，LiveKit 在 `avatar-host/pyproject.toml` 注册。凭据、校验、创建都经它；`host.rtc.backend` 标了 `SELECTS`。
- 会话后端需要的包从入口点所在的发行包得到，不再写死。

**去掉 Host 的写死**（用户：「写死的都改」），按 E → C1 → D → A → B → C2 → F：
- **E**：MCP 总是收到 `vdb_config`，由实现决定用不用。MCPConfig 新增 `idle` 属性（没有服务器时说明原因），`plugin_factories`、`get_tools`、Setup 摘要、config check、Doctor 都通用地读它。
- **C1**：Setup 规划按类型找 `VectorStoreConfig` 字段，按其 `backend` 装对应 extra 和 embedding 后端，不再写死 Memory、Persona、MCP。
- **D**：MCP 的 `servers` 标了 `credentials("Authorization")`，Host 按标记扫描凭据；是否创建看 `plugin` 和 `idle`。
- **A**：config check 的摘要按部分通用生成：所选实现、`vdb`、`Switch` 开关、`idle` 原因。JSON 的 `plugins` 以段路径为键。
- **B**：profile 分层由 AvatarConfig 字段上的 `profile(layer)` 标记声明（HostConfig 写在 `model_config`），`layers()` 取代手写的 `LAYERS`。
- **C2**：按开关决定装哪些本机模型，改为两段安装（见下），同时解决 KD-65。
- **F**：Doctor 的服务清单按能力类型生成；对话模型按任务类型在 loop 的设置里找；`ServiceKind.QDRANT` 改名为 `VECTOR_SERVER`。

**两段安装。** 用户选「只确认一次」，第二段放在 03 结尾：
- 第一段只装各部分的实现包，放在 `stage/parts`，保留 wheel。
- 03 问完开关后，在第一段的环境里运行 describe，得出所选 runner 需要的包（`requires`），算出整体方案，再装成 `envs/<id>`。下载时复用 stage 里已校验的文件。
- 摘要分两段写，只问一次：
  - 包：「N, then up to M for local models」；
  - 下载：「X MB, then up to Y MB for the local models of the capabilities you keep」。
- `--plan` 只算第一段，另给 `local_models_up_to_bytes`。
- 当前环境已含各部分时（`holds()`），用它来 describe；这时未发布的构建不需要 `--artifacts`。
- 已核对：本机模型库被屏蔽时，runner 模块仍能导入，所以第一段的环境就能读出 `requires`。

**语音设置迁移。** 用户批准了迁移计划，并决定：VAD 参数迁到 Silero，Voice.ai 的音色字段叫 `voice_id`，STT 各实现只声明自己支持的项。
- **Agents 侧**：`STTConfig`、`TTSConfig`、`VADConfig` 只剩 `plugin`（`SELECTS`）和 `init_config`。删除了：
  - 模型和音色列表；
  - `takes_speed`、`takes_instructions`、`_taken_defaults`；
  - STT 的 `options()`、`unsupported()`；
  - `AvatarModulePlugin.supports()`；
  - `resolve_plugins` 里按 `unsupported` 拒绝的逻辑。

  实现不接受的设置，由该实现 schema 的 `extra="forbid"` 在 `voice.stt.init_config.<名>` 处拒绝。
- **语音插件**：
  - 新增 `stt/config.py`、`tts/config.py`、`vad/config.py`。
  - 各工厂实现 `settings()`；`credentials()` 和 `get_plugin(init_config=)` 都从校验后的设置构建。
  - 模型、音色、voice ID 都要求非空白。
  - Voice.ai 的 `speed` 参数删除：schema 已拒绝 speed，也没有调用方再传。
- **标记**：`asked()` 的选项不再按实现分组，`offered()` 删除。Host `choices.given()` 里的 TTS 特例删除。
- **生成 profile**（`template.py`）：
  - 给出的设置照旧与默认值合并后写出。
  - 没给的设置，取实现 schema 按给出值算出的默认，例如 tts-1 的 instructions 为空。
  - schema 拒绝时按原样写出，留给校验在字段处报错。

  第一版曾把整个设置校验后写出，结果只给出部分的嵌套设置会丢掉默认值（loop 的 `model` 只给 provider 和 model 时，backend 变成 langchain），测试发现后改成上面的做法。
- **Doctor**：标签从语音实现自己的设置里读 `asked` 的值。describe 让同一部分先问它的值，再问服务器。
- **迁移暴露的一个问题**：`vad/__init__.py` 缺 `from __future__ import annotations`，只在类型检查时导入的 `InferenceExecutor` 让模块加载失败，Silero 因此解析不出来。已修复。
- **文档与示例**：
  - 5 个示例 profile、语音 README、插件 README（选项不再分组）、CLI 的 config 和 doctor 文档、Host README、Roadmap VOI-03 都改成新路径。
  - O-27（TTS 缺 model 时只定位到 `voice.tts`）随之修复，移到已修复。
  - setup 文档中由面板生成的示例暂时保留旧路径，重录面板时一并更新。

**测试。**
- **删除**：Agents 里三个已不适用的语音测试，分别针对转发式 STT 工厂的 `supports`、段级 STT model，以及 TTS 默认值随实现变化。
- **新增**：语音插件的 `test_speech_settings.py`，覆盖：
  - OpenAI TTS 的 instructions 随模型取默认；
  - Voice.ai 只接受 `voice_id`，拒绝 speed、instructions、speaker；
  - 首音对冲的约束。
- **改写**：
  - 段级 STT 的测试改为在实现的 schema 处检查拒绝；
  - Setup 测试改为检查写出的 bundle 按实现的 schema 取值；
  - 已有 bundle 里 STT model 为空白的测试，改为验证第一段装完、describe 读到时拒绝，整体方案不再安装，什么也不启用。用一个记录步骤的替身验证；把空白值换成有效值时，测试确实失败。
- **路径**：其余测试的语音设置一律移到 `init_config` 下。

**录制中发现、经用户同意后修复：Doctor 服务清单的大小写。**
- **现象**：F 项改为直接用各部分的标题后，Doctor 提问和 `services.external` 里的清单变成 `model providers (...)`、`Speech recognition (...)` 大小写混排。
- **修法**：新增 `doctor.py` 的 `_service()`，只在这个清单中把标题的首字母转小写，条件是标题除首字母外没有其他大写字母，所以 `RAG`、`MCP`、`DeepResearch` 保持原样。标题本身仍保持首字母大写（用户确认），因为它们主要用作 Setup 列表、摘要表格和 schema 中的标签。
- **测试**：断言 `speech recognition (openai_segment)`、`vector store server (memory)`、`MCP (default)`、`DeepResearch (default)`。只看第二个字母的写法会把 `DeepResearch` 改成 `deepResearch`，变异检查中测试失败。
- **我的疏漏**：Doctor 测试中按前缀 `"Speech s"`、`"Speech r"` 查找服务的两处一开始漏改，单独重跑时发现，已改正。

**构建与录制。**
- **包**：用工作区源码构建，`build.sh --app <App Web 导出> --allow-dirty --max-glibc 2.32`，uv 0.14.0，Build ID `0.6.9-466c68884042-dirty.20261222155004`。App 自 12-22 的 Web 导出以来没有改动，沿用该导出。
- **包内的规划检查**：

  | 情况 | 第一段 | 之后本机模型最多再加 |
  | --- | --- | --- |
  | 默认 bundle | 213 个包、773 MB | 49 MB |
  | 关闭 RAG | 86 个包、221 MB | 302 MB |

  默认 bundle 的第二段很小，因为 RAG 的文档解析在第一段已带进大部分重依赖。setup-first 实际在 03 结尾装了 6 个包、42 MB，两段合计 815 MB，与文档中的「约 815 MB」一致。
- **沙箱录制**（与 18.8 相同的环境，即 bubblewrap、空 home、包自带的 install.sh、虚构凭据）：
  - init-bare、check-bare、setup-unserved、setup-first、setup-bundle、check、setup-cancel、setup-interrupt、setup-nocolor；
  - 新增从包中录制的 doctor-declined、doctor-nometrics。

  setup-first 真实安装了第一段 213 个包，03 结尾安装 6 个本机模型包，`PASS · 8 runners`。setup-bundle、setup-cancel、setup-nocolor 显示 219 个包：当前环境（setup-first 留下的）已有的本机模型按设计保留在规划中（`installed_requirements()`），不是两段安装失效。
- **Doctor 离线测试替身面板**：agreed、agreed-72、voice、fetch、rounds、noimages、interrupt 由同一份源码，按 Doctor 测试的方式在伪终端中录制。录制脚本放在 scratchpad，不进仓库。工作目录显示为 `$WORK`。doctor-partial 的标题写明是历史录制，保留不动。
- **核对**：各面板的退出码与旧面板一致，作答规则全部用上；页面和文档里没有本机路径和凭据值。
- **文档**：
  - 中英页面导语改为 2026-12-23 的录制条件；
  - doctor 文档中 doctor-rounds 的录制说明同步更新；
  - setup、doctor 文档中嵌入的面板块由 `cli_preview.py blocks` 重新生成。

**验证。**
- **全量测试**：语音迁移后，离线全量测试 1740 个全部通过：

  | 组 | 通过 |
  | --- | --- |
  | core | 62 |
  | agents | 132 |
  | rtc | 2 |
  | plugins | 386 |
  | host setup | 166 |
  | host cli | 122 |
  | host configs | 118 |
  | host doctor | 92 |
  | host management | 500 |
  | host execution | 32 |
  | host 其余 | 128 |
- **Doctor 服务名修复之后**：重跑了受影响的 Doctor 测试（Doctor 组和 `cli/test_doctor.py`），97 个全部通过。期间与构建同时运行时，曾有 2 个计时敏感的测试失败，单独重跑后通过。
- **静态检查**：ruff check 和 format、`git diff --check`、`uv lock --check`、工作区检查、协议导出（`fab2da925a7c3ae6`，未变）、check_docs（108 份，0 问题）均通过；没有留下字节码。
- **文档站**：用本地克隆（工作区改动只在克隆里提交）在 alphaavatar-docs 构建：`v0.7.0 ← dev/v0.7.0`，生成 141 个文件，站点测试 76 个通过，check-export 858 个地址全部可达。

### 18.15 c912772f 的复审问题（2026-12-23）

审查基线是已推送的 c912772f。改动在它之上，未提交；仍属 Setup 单元 1，没有进入下一单元。

**c912772f 的 CI。**
- Quality、Docs site：通过。
- Linux package：失败在 verify 的「Setup 不提供 RAG」断言。RAG 在 18.14 之前已由 Setup 提供，断言过时，属于代码问题。往后还会碰到两处：第一段 `--plan` 应含全部本机推理依赖的断言（两段安装后已不成立），以及默认开启的 DeepResearch 需要的 `TAVILY_API_KEY`（verify 的环境里没有）。
- macOS package、iOS App：「The job was not acquired by Runner」，macOS runner 未分配，属于环境问题，没有运行任何步骤。

**1. Qdrant 凭据的快照。**
- **问题**：`VectorStoreConfig` 的校验器在指定了服务器、`api_key` 为空时读 `QDRANT_API_KEY`。启动快照里记下的 `api_key: null` 被 `restore_application()` 和 Memory、Persona runner 的 `config_for()` 再次校验时，又会读一次环境：首次解析时没有密钥、恢复前环境里新加了密钥，子进程和 runner 就会拿到首次解析时没有的密钥。
- **修法**：
  - `agents/utils/env_utils.py` 新增校验上下文 `SNAPSHOT` 和 `from_snapshot()`。
  - `VectorStoreConfig` 仍按自己的规则在首次解析时读环境，在快照上下文里不读，所以快照里的值，或「当时没有密钥」，都原样保留。
  - `restore_application()` 以 `SNAPSHOT` 校验 AvatarConfig。
  - Memory、Persona（Qdrant 和 LanceDB）以及 MCP 的 runner，校验 `config_for()` 的内容时都带 `SNAPSHOT`。
- **核对**：配置校验器里读环境的只有这一处。`<NAME>` 占位符在组合阶段解析，恢复路径不经过它。
- **测试**：`configs/test_loading.py` 新增完整链路回归：
  - 场景：指定服务器、首次没有密钥；然后在环境里加入密钥，再恢复，并启动 Memory 和 Persona 的 Qdrant runner（截获 `get_client` 收到的 key）。
  - 修复前失败：恢复后得到新加的密钥。
  - 变异：分别拿掉 restore、Memory runner、Persona runner 的 `SNAPSHOT`，测试各自失败。

**2. 空间预估与硬件检查分开。**
- **问题**：`check_machine(installation, upper)` 用第二段的上限检查 CPU 和 glibc。上限包含 llama-cpp-python（需要 avx2、bmi2、f16c、fma，本地构建为 glibc 2.32），所以一个已关闭语义寻址的 bundle，在缺少 AVX2 的机器上也会被拒绝。
- **修法**（`tools/setup/environment.py`）：
  - `check_machine(plan)` 只检查实际要装的第一段；`check_room(installation, upper)` 只用上限检查空间。
  - 第二段由 `plan_whole(catalog, installed, requires)` 规划，并对照本机检查。拒绝时按依赖列出需要它的 runner 和缺少的 CPU 或 glibc，并说明什么都没有启用。
  - CPU 标志的读取提成 `_cpu_flags()`。
  - setup 和升级共用以上函数。
- **测试**：`cli/test_setup.py` 新增参数化回归，场景是已有 bundle、机器没有 AVX2：
  - 关闭语义寻址：安装成功。
  - 开启语义寻址：在 03 之后被拒绝，指出 `alpha-avatar-plugins-router[semantic]` 和它的 runner。
- **修复前证据**：在 c912772f 的独立 worktree 上运行同一回归，CPU 标志改为替换 `/proc/cpuinfo` 的读取，因为旧代码没有 `_cpu_flags()`。两种情况都失败：关闭时被「This machine lacks what the plan needs: a CPU with avx2」拒绝；开启时在安装前就被拒绝，信息也不同。

**3. 升级适配两段安装。**
- **问题**：升级把目标版本 `setup <bundle> --plan` 的输出当作完整计划，但它只有第一段。setup 时关闭、之后在配置里打开的能力（例如人脸识别），升级后缺少 `persona[face]`。
- **修法**（`tools/upgrade/upgrade.py`）：
  - 第一段仍是目标的 `--plan`，加上当前环境已有的依赖；上限只用来检查空间。
  - `install_locked` 加了 `describe` 回调：第一段装进本次运行的 stage 后，用目标版本自己的 describe（在第一段的环境里运行，是目标的代码）按 bundle 当前的设置读出 `requires`，再由 `plan_whole` 得到整体计划并安装。
  - describe 拒绝时附上「Fix what it names」。校验完成后才切换，失败和取消时的清理与恢复都沿用 `install_locked`。
  - 依赖仍由 runner 的 `REQUIRES` 声明，Host 没有特例表。
  - `describe_bundle` 从 setup 的 CLI 移到 `tools/setup/environment.py`，setup 和升级共用。
- **测试**：
  - 升级测试替身的构建新增 describe 替身：`UPGRADE_REQUIRES` 交给真实的 describe 读 bundle；catalog 可以带指定的 extra。
  - 新增回归：用 `create_bundle` 建一个关闭人脸识别的 bundle，按其 `requires` 安装 A；再在 persona 的 profile 里打开人脸识别；升级到 B。B 的环境必须包含 `alpha-avatar-plugins-persona[face]`（可以导入），且 describe 在 B 的第一段环境里运行。
  - 修复前（worktree）失败。变异：忽略 describe 的 `requires`，测试失败。
  - 失败场景新增「description refused」：current 不变，本次产生的目录全部移除。
  - 现有升级测试（`upgrade/`、`cli/test_upgrade.py`）的命令记录都加上了 describe。
- **文档**：upgrade 中英版的步骤说明。

**4. Linux CI 的安装验证。**
- **改动**（`.github/workflows/linux-package.yml` 的 verify 作业）：
  - 环境加占位的 `TAVILY_API_KEY`。
  - 基础步骤：RAG 改为断言「`alphaavatar setup reference` installs it」；另用 `character.plugin=airi` 保留「this release's `alphaavatar setup` does not offer it」的覆盖。
  - 第一段：各部分和 torch 在内（RAG 默认开启）；不含 llama-cpp-python、insightface；`local_inference_up_to_bytes` 大于 0。
  - 安装后：03 的行显示第二段装了几个包；current 的 `plan.json` 含 torch、llama-cpp-python、insightface 以及 `persona[face]`、`persona[speaker]`、`router[semantic]`、`router[turn-taking]`；`config check` 通过。
  - 其余（Host 本地入口、大小、glibc 下限）保留。
- **本地按工作流验证**：从 YAML 取出 verify 各步骤的脚本原样执行。空 home，新构建挂在 `/srv/alphaavatar`，使用作业的占位环境。不同之处：跳过「干净机器」的工具检查和 apt-get；工作目录为 `/` 的步骤改在一个空目录里运行，因为沙箱的 `/` 只读。
  - 安装、基础 CLI、第一段、安装与配置、Host 本地入口：全部通过。第一段 213 个包，上限 48,981,001 字节；03 的行为「local inference: 6 packages, 42 MB」；`PASS · 8 runners`。
  - glibc 下限一步失败：环境需要 2.32。原因是本地构建用 `--max-glibc 2.32` 在本机编译了 llama-cpp-python；CI 在 manylinux_2_28 中构建，上一次通过的运行（30e9b082）环境下限是 2.28。这是本地构建环境造成的，不是代码问题；对应提交的 CI 才能验证这一步。
- **`build.sh`**：构建自带的规划检查还在调用旧的 `choices.local_models`，第一次构建因此失败。已改为 `plan_upper`，并把输出改为「local inference up to … MB more」。

**5. 其余收尾。**
- **Host `SELECTS` 契约测试**（`setup/test_choices.py`）：
  - 已安装的包在 `alphaavatar.host.*` 下声明的入口点组，与 `HostConfig.selections()` 的能力类型一一对应。
  - 创建会话后端所用的组正是 `host.rtc.backend` 的组。
  - 字段默认值在该组里有声明。
  - 变异：把 `SESSION_BACKENDS` 改为 `host.session`，或把默认值改为 `webrtc`，测试都失败。
  - 顺带去掉了 `choices.bundle_requirements` 里写死的 `host.rtc.backend`，改为遍历 `HostConfig.selections()`。
- **Voice.ai 的 language**：从 `min_length=1` 改为 `pattern=r"\S"`，与创建实例时的检查一致。回归覆盖空串、空格、制表符；修复前空格和制表符被接受。
- **本机推理依赖包与模型权重**：第二段装的是 runner 运行模型所需的包，不含权重；权重仍由各 runner 首次启动时获取。
  - **CLI**：
    - 摘要为「Packages 213, then up to 13 for local inference」「Download 773 MB, then up to 49 MB of packages for the local inference of the capabilities you keep」；
    - 新增一行「Model weights · Not included: each runner fetches its own as it first starts」；
    - 03 的行为「local inference: N packages, X MB」或「local inference: no packages to add」。
  - **JSON 和代码**：字段改名为 `local_inference_up_to_bytes`；`local_models` 改名为 `local_inference` 并移到 `plan.py`，新增 `plan_upper`。
  - **文档**：setup、upgrade、models-cache、quickstart、DEPLOY 的中英版都说明「约 815 MB」是包、权重另计。顺带修正了 setup 文档中两处过时内容：RAG 已由 Setup 提供，示例改为 `character 'airi'`；TTS 的设置已属于各实现。
  - **录制面板**：用新构建重录 11 个包面板（见下）。

**6. Roadmap。** v0.7.0 新增 `CFG-04`「修复并更新 alphaavatar setup 引入的 hardcode 问题」，中英两版同步，状态 `in-progress`。
- 说明里列出已在源码中的部分。
- 未完成的写明：本轮复审和对应提交的 CI。
- Setup 的管理 API 和 App 的 Setup 页面不属于本事项，也尚未交付。

**我的疏漏（都已改正）。**
- `_avatar()` 加参数时漏了 `load_selections` 这个调用方，setup 测试大面积失败后发现，参数改为默认 `False`。
- `build.sh` 对 `local_models` 的引用没有搜到，第一次构建失败。
- `cli/test_upgrade.py` 起初没有跑，全量测试中发现 3 处断言需要更新。
- 一次变异检查中变量为空，`cp` 把 upgrade.py 的副本写成了仓库根目录的 `.bak`。发现后已删除，从未进入 git。

**构建与录制。**
- **包**：`build.sh --app <App Web 导出> --max-glibc 2.32 --allow-dirty`，uv 0.14.0，Build ID `0.6.9-c912772fddb1-dirty.20261222192205`。包内规划检查：
  - 默认 bundle：第一段 213 个包、773 MB，本机推理依赖最多再加 49 MB；
  - 关闭 RAG：第一段 86 个包、221 MB，最多再加 302 MB。
- **重录**：与 18.14 相同的沙箱录制了 11 个包面板。退出码与旧面板一致；页面里没有本机路径和凭据值。
  - 有变化的只有 setup-first、setup-bundle、setup-cancel、setup-nocolor 四个：措辞，以及新构建的环境 ID。其余七个与上次完全相同。
  - Doctor 测试替身的 7 个面板，涉及的代码本轮没有改，保留；导语注明它们来自提交为 c912772f 的源码。doctor-partial 仍是历史录制。
  - 中英页面导语、`cli.html`、`cli-zh.html` 和文档中的面板块已重新生成。

**验证。**
- **全量测试**：离线全量测试在最终代码上 1747 个全部通过：

  | 组 | 通过 |
  | --- | --- |
  | core | 62 |
  | agents | 132 |
  | rtc | 2 |
  | plugins | 389 |
  | host setup | 167 |
  | host cli | 124 |
  | host configs | 119 |
  | host doctor | 92 |
  | host management | 500 |
  | host execution | 32 |
  | host 其余（含 upgrade） | 128 |
- **静态检查**：ruff check 和 format、`git diff --check`、`uv lock --check`、工作区检查、版本检查、协议导出（`fab2da925a7c3ae6`，未变）、check_docs（108 份，0 问题）、工作流 YAML 解析，均通过；没有新文件，也没有留下字节码。
- **文档站**：用本地克隆在 alphaavatar-docs 构建，站点测试 76 个通过，check-export 858 个地址全部可达；alphaavatar-docs 的目录没有改动。
- **未验证**：对应提交的 GitHub CI，尤其是 manylinux_2_28 构建下的 glibc 下限一步，以及 macOS、iOS 两个作业；真实服务上的 Doctor 和 LiveKit；真实机器上的跨版本升级（替身构建之外）。

**下一步。** 等这一轮的复审和对应提交的 CI 通过，再进入下一单元。

### 18.16 4f2b993c 的验证与 CI 收尾（2026-12-23）

18.15 的改动已由用户提交为 4f2b993c 并推送。它的独立代码复审没有发现新的 P1/P2。本轮只做验证，代码没有改动；仍属 Setup 单元 1。

**4f2b993c 的 CI。** 下面是 headSha 为 4f2b993c97b3… 的全部运行；Release 只由标签触发，不在其列。

| 工作流 | 运行 | 结果 |
| --- | --- | --- |
| Quality | 51255296581 | 通过（app、build、lint、install） |
| Linux package | 51255296613 | 通过（app、build、verify） |
| macOS package | 51255296692 | 通过 |
| Docs site | 51255297390 | 通过 |
| iOS App | 51255296655 | 未运行：三次尝试（05:20、08:18、08:51 UTC 排队）都是「The job was not acquired by Runner」，macos-26 runner 容量不足，0 个步骤 |

- Linux verify 的关键输出：
  - 第一段 `local_inference_up_to_bytes` 为 49,991,235；
  - 03 的行为「local inference: 6 packages, 43 MB」；校验为 `PASS · 8 runners`；
  - Host 本地入口能提供 App；
  - base 和环境的 glibc 下限都是 2.28。18.15 中本地 2.32 的失败确是本地构建环境造成的。
- iOS 是环境问题，但没有运行就不算通过。iOS 上一次成功的是 466c6888；之后 c912772f、4f2b993c 的作业都没有分到 runner。

**真实安装包与环境。**

| 包 | Build ID | 来源 | glibc 下限 |
| --- | --- | --- | --- |
| v0.6.9 正式版 | `0.6.9-4bfdb221c6eb` | GitHub Release v0.6.9 的全部文件 | 2.17 |
| c912772f 的 CI 构建 | `0.6.9-c912772fddb1` | Linux package 运行 51137892826 的 `alphaavatar-linux-x86_64-<commit>` 工件 | 2.28 |
| 4f2b993c 的 CI 构建 | `0.6.9-4f2b993c97b3` | 运行 51255296613 的同名工件 | 2.28 |

- 三个目录的 `SHA256SUMS` 都校验通过。
- 每个场景在独立的 bwrap 沙箱中运行：
  - 空的 HOME；安装包只读挂在 `/srv`；凭据只有 Linux 作业的占位值；可以联网；
  - 本机是 glibc 2.32 的 x86_64，有 AVX2。
- 运行中，每 0.1 秒记录一次：current 的指向、`envs/` 和 `versions/` 的全部条目（含 stage），以及安装目录内各进程的命令行（从中能看出进程在哪个环境运行）。
- 每次运行前后，对以下内容取快照比对：current、命令链接、前缀下的条目、current 的计划，以及应用目录全部文件（配置、设置、存储的凭据、模型缓存）的 SHA-256 摘要。
- 测试脚本放在会话的临时目录，不进仓库。

每个场景执行的命令：

```bash
bash /srv/<包>/install.sh --file /srv/<包>/alphaavatar-<id>-linux-x86_64.tar.gz --non-interactive
alphaavatar config init reference --avatar-id reference
# persona 的 profile：init_config.face.enabled: false
alphaavatar setup reference --artifacts /srv/<包>
# 保存配置：face.enabled: true
alphaavatar upgrade --check --file /srv/<目标>/alphaavatar-<id>-linux-x86_64.tar.gz
alphaavatar upgrade --file /srv/<目标>/alphaavatar-<id>-linux-x86_64.tar.gz
```

**A. 新机制：源 `0.6.9-4f2b993c97b3` → 目标 `0.6.9-c912772fddb1`。**
- **为什么目标是较早的提交**：不推送就没有比 4f2b993c 更新的构建。升级指南规定，同一版本的两个构建可以互相升级。这里执行升级逻辑的是源（4f2b993c），`setup --plan`、describe、probe 和 config check 都是目标（c912772f）自己的代码。
- **源的 setup（人脸关闭）**：213 个包，再加本机推理依赖 3 个包、20 MB；`PASS · 7 runners`；计划里没有 `persona[face]` 和 insightface。
- **开启人脸后**：源的 `config check` 拒绝：`persona[face]: insightface is not installed`。`upgrade --check` 显示 Upgradable。
- **成功升级**：在 r1、r3 两个沙箱各跑一次（S1、S2）。以 S2 为例：
  - 01：c912772f 解包到 `versions/` 并通过检查。
  - 02：运行的是目标自己的 `versions/0.6.9-c912772fddb1/…/python3 … setup reference --plan`；从当前环境保留了 `persona[speaker]`、`router[semantic]`、`router[turn-taking]`；输出「Bundle reference · 216 packages · 793 MB, then up to 30 MB for local inference」。
  - 03：先把第一段装进 `envs/.setup-*/parts`；目标的 describe 以 `envs/.setup-*/parts/bin/python -I -m alphaavatar.host.tools.setup.describe` 运行；随后「Installing 219 packages into envs/ece1b224e178d8db」，「219 packages · 816 MB」。
  - 04：probe 和 `config check reference --json` 都在新环境里运行。16:41:32.211 输出「04 Validate PASS · 8 runners」，16:41:32.236 的采样里 current 才指向新环境；stage 随后移除。全程约 1 分 45 秒。
  - 升级后：
    - current 指向 c912772fddb1 上的 `envs/ece1b224e178d8db`；
    - 计划含 `persona[face]` 和 insightface，共 219 个包；insightface 1.0.1、onnxruntime 1.23.1 可以导入；
    - 人脸开启时 `config check` 通过；
    - 旧版本和旧环境都保留；应用目录的摘要不变。
- **失败场景**：每个场景前后，current、命令链接和应用目录摘要（配置、设置、凭据）都不变；`versions/<目标>` 和全部 stage 都被移除。

  | 场景 | 做法 | 停在 | 退出码 |
  | --- | --- | --- | --- |
  | F1 目标在规划时拒绝 | `character.plugin: airi` | 02：「does not plan bundle reference: This release's setup installs nothing for: character.plugin: character 'airi'」 | 1 |
  | F2 目标的 describe 拒绝 | `face.max_faces: 999`：`--plan` 不校验插件设置，能通过 | 03 第一段之后：「The new environment refuses the bundle … fields: face.max_faces」 | 1 |
  | F3 第二段安装失败 | 经 HTTPS 代理下载；describe 运行后，代理拒绝新的连接 | 03 [70/219]：「Cannot get insightface-1.0.1-py3-none-any.whl」，本地目录没有该文件，PyPI 为 URLError | 1 |
  | F4 第二段中取消 | 下载 onnx（`.part`）时向升级进程发送 SIGINT | 「WARN Interrupted; AlphaAvatar 0.6.9-4f2b993c97b3 stays current」 | 130 |

- **校验失败（04）**：这套机制下，找不到能让完整安装后的校验单独失败的真实配置。清空 `OPENAI_API_KEY`、把 workspace_root 放到普通文件之下，config check 都能通过；而 describe 与 config check 用的是同一份 runner 声明。这个场景在 B 的 R2e 里由旧升级程序真实出现。

**B. 跨版本：从正式版 `0.6.9-4bfdb221c6eb` 升到 `0.6.9-4f2b993c97b3`，执行的是 v0.6.9 自己的升级代码**（沙箱 r2）。
- **v0.6.9 的 setup（人脸关闭）**：「04 Install 96 packages · 435 MB」「05 Validate PASS · 7 runners」，没有 `persona[face]`。之后开启人脸。

  | 运行 | bundle | 结果 |
  | --- | --- | --- |
  | R2a | v0.6.9 `config init` 的默认值 | 02：目标拒绝，字段为 `voice.stt.model` … `voice.tts.*`（语音设置已移到各实现的 `init_config`） |
  | R2b | voice.yaml 换成 4f2b993c 的默认值 | 02：仍拒绝，字段为 `status.enabled`、`tools.mcp.enabled` |
  | R2c、R2d | bundle 和全部 profile 换成 4f2b993c 的默认值（RAG 开、人脸开） | 03：「error: FileExistsError at installer.destinations:167 in write_to_fs」，退出码 2。v0.6.9 的安装不允许后一个 wheel 覆盖前一个写过的文件，而 RAG 的依赖会这样写（`thop` 与 `ultralytics-thop`，`doclayout_yolo` 与 `ultralytics` 的 `bin/yolo`）。这个处理是 18.14 才加入的（466c6888） |
  | R2e | 同 R2c，但关闭 RAG | 03 完整装了 97 个包，即第一段加保留的依赖；v0.6.9 不知道有第二段，没有运行 describe。04：目标的 config check 以 `MissingCapabilities` 拒绝（`persona[face]: insightface is not installed`），新环境被移除，退出码 1 |
  | R2f | 同 R2e，但关闭人脸 | 成功：97 个包、444 MB，`PASS · 7 runners`；current 指向 4f2b993c 上的 `envs/c13a2e82bf41d1cd` |

- **R2f 之后的恢复**：开启人脸，再执行 4f2b993c 的 `setup reference --artifacts /srv/pk-4f2b`：本机推理依赖 8 个包、73 MB，`PASS · 8 runners`，装上了 `persona[face]` 和 insightface。不带 `--artifacts` 时按设计拒绝：CI 构建自带的 wheel 没有发布到别处。
- **其余事实**：
  - 所有失败的运行都没有改动 current、命令链接和应用目录，本次产生的目录都已移除。
  - v0.6.9 自己的命令也拒绝迁移后的 bundle（`voice.stt.model`、`voice.*.init_config`）。所以 v0.6.9 是 current 时，R2e 提示的「`alphaavatar setup reference` installs it」对这个 bundle 用不上。
- **结论（待用户决定，未修改）**：
  - 用 v0.6.9 正式版自带的 `alphaavatar upgrade` 升到当前开发线，默认 bundle 走不通。
  - 一是没有配置迁移：v0.6.9 的 bundle 被新结构拒绝，新结构又被 v0.6.9 拒绝。
  - 二是 RAG 开启时，v0.6.9 的安装代码装不了新计划。
  - 三是 v0.6.9 的升级程序不运行 describe：setup 之后才开启的能力不会补装，只能由目标的校验拦下。
  - 以上失败都安全：current 和配置不变，目录已清理。但从正式版升级到 v0.7.0 的路径，需要另行决定并在发布说明里写明。

**依赖包与模型权重分开记录**（r1，S1 之后）。
- **升级和 setup**：应用的模型缓存（`~/.local/share/alphaavatar/cache/models`）是 0 个文件。所有升级前后，应用目录摘要都不变：没有下载任何权重。
- **face runner 自己启动时**：在升级后的环境里，用应用的 `models_dir` 调用 `FaceAnalysisRunner.initialize()`。它从 insightface 的 GitHub Release 下载并解压 buffalo_l，用时 25.6 秒；缓存变为 8 个文件、481,252,259 字节（含 det_10g、genderage、w600k_r50）；FaceAnalysis 随后在 CPU 上就绪。
- **附带观察**：各环境的校验导入 huggingface_hub 时，会在 `~/.cache/huggingface/xet/logs` 写一份约 0.4–1.2 KB 的日志，不是权重。

**我的疏漏。**
- F4 第一次尝试时，测试脚本以 `&` 启动升级。非交互 bash 不启用作业控制，后台作业继承了对 SIGINT 的忽略，所以升级没有中断而是正常完成。这次运行如实记为成功运行 S1。取消测试换到新沙箱 r3，改用先把 SIGINT 恢复为默认、再执行升级的包装重做。
- 关闭 RAG 的编辑断言失败了（`rag:` 与 `plugin:` 之间有注释行），但串联的命令继续执行，所以 R2d 实际是 R2c 的重复，结果相同。改正编辑后另跑了 R2e。

**未验证。**
- 4f2b993c 的 iOS 作业：runner 未分配。
- 真实服务上的 Doctor 和 LiveKit。
- 权重在 Doctor 运行中的准备：本轮由 runner 的 `initialize()` 单独触发，不在 Doctor 内。
- 新机制下目标晚于源（按提交顺序）的升级：不推送就没有这样的构建。
- 从 v0.6.9 经 `install.sh` 重装、再 setup 的路径。

**下一步。** B 的结论等用户决定。CFG-04 在 4f2b993c 的 iOS 作业实际运行前保持 `in-progress`。

### 18.17 升级由目标版本执行：单元 1，交接（2026-12-23）

基线是 c279bb23（只含 §18.16 的日志，代码与 4f2b993c 相同）。用户在 review 中定下了方向和 D1–D6，要求分成两个单元推进；本节只记单元 1（交接）。单元 2（配置迁移与事务恢复）尚未开始。改动未提交，停在 review。

**c279bb23 的 CI。** 只改了日志，按路径过滤只触发 Quality，结果通过。4f2b993c 的 iOS 作业三次都没有分配到 runner（§18.16），仍不计为通过；下一次推送改动了 avatar-host，会重新触发它。

**调研表述的更正。** 上一轮回复里的两句说得太绝对：
- 「成熟的做法都是由新版本的代码执行升级」：查到的只是部分项目这样做。dpkg 调用新包的维护脚本，kubeadm 先升级自身二进制，Nextcloud 用新代码执行迁移。Homebrew 和 rustup 的细节没有查证。
- 「各项目都只保证从上一个版本迁移」：各家限制不同。kubeadm 一次一个次版本，Nextcloud 一次一个大版本，GitLab 规定必经版本。Home Assistant 和 Terraform 的迁移依赖版本号，VS Code 和 Zed 按键或形状识别。
- 方案的依据是 AlphaAvatar 自身的约束和 §18.16 的真实证据：旧版本的安装代码装不了新计划，也不知道有第二段。

**定下的决定（D1–D6）。**
- D1：目标版本没有声明交接，或声明了另一个修订号时，明确拒绝，不保留旧流程作为备用。只有目标声明了交接（说明它的 install.sh 支持交接）时，才提示改用它的 install.sh。交接协议的修订号与配置版本计数是两回事。
- D2：install.sh 在已有安装上运行时，交给同一个执行器；首次安装保持原有语义；已有 setup 环境不再先切成裸 base、再要求重新 setup。
- D3–D5 属于单元 2：迁移按所属模块支持的旧结构保留；备份按独立的升级事务 ID 保存；盘点全部受管的 bundle 和 profile。
- D6：v0.7.0 新增 `CFG-05`，与 CFG-04 分开。

**方案与修改。**
- **交接契约**（新模块 `tools/upgrade/handover.py`）：
  - `HANDOVER = 1`。build.sh 从 base 自己的代码读取它，写进 manifest 的 `handover`。
  - 安装程序把交接文档（`Handover`：修订号、事务 ID、前缀、锁的 FD、源和目标构建、`unpacked`、应用目录、交接时 current 的指向、`artifacts`/`release`、首个步骤号、结果文件）写进管道后关闭，以 `upgrade --continue FD` 启动目标版本的命令。锁的 FD 和管道通过 `pass_fds` 继承。argv、普通日志和事务记录里都没有凭据；`.env` 的值沿用 `FILE_VALUES`，放在环境变量里。
  - 事务记录 `<prefix>/.upgrades/<事务>.json`：写到旁边、fsync 后再改名，最后 fsync 目录；最后一条删除时，目录一并删除。
  - `run_executor`：等待执行器期间，父进程把只发给自己的 INT/TERM/HUP 转给执行器，自己不处理；返回执行器的退出状态。
  - `recover_unfinished`：每条遗留的记录交给目标版本自己的 `upgrade --recover FD` 处理；目标 base 已不存在的记录直接删除；恢复失败就停止，记录保留。
- **源版本**（`upgrade.py`）：只做 01（取包、SHA-256、manifest、`accepted()`、本机检查、解包并检查 base），然后交接。交接后，fresh base 归事务所有，父进程不再删除它。执行器结束后，只要它的记录还在，就先恢复；执行器自己已报告的失败用 `ExecutorEnded` 返回，不重复输出；被信号结束的执行器，恢复后以失败报告。
- **目标版本的执行器**（新模块 `tools/upgrade/executor.py`）：
  - 核对顺序：前缀；锁（同一文件、同一 inode，且已持有）；自己就是目标 base；然后写事务记录；再核对 current、current 所在的 base 是源构建、应用目录。
  - 原先 `upgrade()` 里的规划、安装和校验搬到这里，用的都是目标版本自己的代码，`replacing` 是源构建，因此不再要求「运行版本必须等于 current」。
  - `making` 回调：新环境出现之前先记入事务；`capabilities` 读出目标环境后写入 `result`。
  - `finish`：执行器的最后一步，删除事务创建且 current 未使用的内容，环境在前、base 最后，然后删除记录。
  - `recover`：已切换且 current 能运行目标版本，就算完成；否则把 current 切回原处再回滚。恢复时持有锁，所以顺带删除已停止运行留下的 setup stage。
- **CLI**：`--continue`、`--recover` 不出现在帮助里，也不能与其他选项同用。执行器的第一个停止信号按一次中断处理，之后的信号忽略（安装程序转来的 Ctrl+C 副本不会打断回滚）。失败由执行器输出一次，前面总是空一行；清理本身被中断时给出一行说明，不输出回溯。`upgrade --check` 会说明目标版本是否接受本构建的交接。
- **`environment.py`**：`locked()` 返回锁的 FD，拿到锁后先恢复未完成的事务；`install_locked()` 增加 `making` 回调。
- **install.sh**：
  - `HANDOVER=1`，由契约测试保证它与 Python 端一致。
  - 拿到锁后先恢复遗留的事务。
  - current 是另一个构建的 setup 环境时进入交接：目标没有声明交接或声明了别的修订号就拒绝，安装保持原样。交接时执行器在后台运行，INT/TERM/HUP 转发给它；03–05 是执行器的步骤，06 是 PATH。
  - fresh base 的清理改为 `used()` 判定：current 指向它、current 的环境在它之上，或有未完成的记录引用它时，都保留。交接后它归事务所有。
  - 「能力属于之前版本」的 WARN 已不可能出现，删除。
- **文档**：升级指南中英两版新增「交接」一节（文档字段、核对、记录与恢复、两个进程的停止语义、install.sh 交接）；改写了 DEPLOY 中英两版关于「再次运行 install.sh」的段落；cleanup 中英两版写明先恢复事务；Roadmap 见下。

**测试。**
- 替身构建：
  - manifest 默认声明交接；
  - base 的 `upgrade --continue/--recover` 以该构建的身份运行真实的 CLI `main`（只把 `Installation.running` 指向它自己的 base），并记录 `continue`/`recover` 和构建 ID；
  - 执行器在子进程里遇到的故障用 `UPGRADE_FAULT` 指定；
  - `UPGRADE_PAUSE` 在 describe 或新环境的 config check 处暂停，用来在事务进行中发信号。
- 原有升级测试全部适配：日志多了 `continue` 一行；失败信息改从执行器的 stderr 读取；原先在进程内打的补丁改成子进程里的故障；进程内取的锁要返回 FD。
- 新增回归：
  - 未声明交接或声明了另一个修订号：解包前就拒绝；只有前一种不提 install.sh。
  - 交接期间另一个安装拿不到锁。
  - 执行器拒绝五种交接：其他文件、其他运行持有的锁、其他前缀、current 已变、其他应用目录。
  - 没有继承锁的 `--continue` 什么都不做。
  - 父子进程停止的 8 种情况：进程组 Ctrl+C；只给安装程序 TERM；只给执行器 TERM；执行器 KILL（在 describe 处，以及新环境建好后）；只杀安装程序（执行器独自完成）；两者都被杀（下一个拿锁的进程恢复，分别在 describe 处和新环境建好后）。
  - install.sh：在另一构建的 setup 环境上交接、交接失败、不接受交接的包、修订号契约、进程组 Ctrl+C、只给 install.sh TERM、只杀 install.sh、先恢复遗留记录。
  - CLI：`--check` 说明不可升级；执行器的失败只输出一次。
- **修复前证据**：
  - c279bb23 的 install.sh 在另一构建的 setup 环境上安装 B（替身构建）：current 从 `envs/…` 切到裸 base `versions/9.9.9-bbbb`，并提示「run `alphaavatar setup <bundle>`」。
  - 「旧版本代码执行安装」的真实证据是 §18.16 的 R2c（v0.6.9 的安装代码因 `FileExistsError` 失败）和 R2e（旧升级程序不运行 describe）。
- **变异**：12 项全部被拦下。
  - 不核对锁；
  - 父进程不转发信号；
  - 安装程序不恢复；
  - 不要求声明交接；
  - 执行器最后不回滚；
  - `locked()` 不恢复；
  - 不记录新建的环境；
  - 不核对 current；
  - install.sh 不交接；
  - install.sh 不恢复；
  - install.sh 删除仍在使用的 base（`used()` 失效，且交接后不清空 fresh）；
  - install.sh 不转发 TERM。

**真实包验证。**
- 构建：用工作树构建 A `0.6.9-c279bb2390fe-dirty.20261223110011` 和 B `0.6.9-c279bb2390fe-dirty.20261223110121`。uv 0.14.0，`--max-glibc 2.32 --allow-dirty`，两者 manifest 中都是 `handover: 1`。
- 环境：每个场景在 bwrap 沙箱里跑，空 HOME，凭据只用 CI 的占位值。被测命令在独立的会话和进程组中启动，SIGINT 与终端一致。观察脚本每轮取一次进程快照。
- 准备：每个沙箱都装 A，人脸关闭时 setup，再在 profile 里打开人脸。

| 场景 | 结果 |
| --- | --- |
| g1 目标规划时拒绝（`character.plugin: airi`） | 进程记录：B 的执行器 `versions/B/…/python3 … upgrade --continue 5`，随后是 B 的 `setup reference --plan`，拒绝；退出码 1；状态不变（current、命令、应用目录摘要；B 的 base、stage、记录都已删除） |
| g2 describe 拒绝（`face.max_faces: 999`） | describe 在 stage 的 parts 环境里运行并拒绝；退出码 1；状态不变 |
| g3 第二段断网（代理在 describe 完成后拒绝） | 取 insightface 时 URLError；退出码 1；状态不变 |
| h4 整个进程组 Ctrl+C（第二段下载 ml_dtypes 时） | 「WARN Interrupted; A stays current」，退出码 130；状态不变 |
| h5 执行器单独 SIGKILL（下载 insightface 时） | 父进程启动 B 的 `upgrade --recover 5`，「rolled back」；父进程报告「executor was ended by signal 9; what it left is recovered」，退出码 1；状态不变，setup stage 也已清理 |
| h6 成功升级 | B 的执行器、B 的 `setup --plan`、stage 的 describe、新环境的 probe 和 config check，全部来自 B；19:21:33.999 输出「04 Validate PASS · 8 runners」，19:21:34.004 的采样里 current 才切换；之后记录删除；计划含 `persona[face]`、insightface，共 219 个包 |
| h7 只杀安装程序（下载 insightface 时） | 执行器独自校验 PASS 并切换；锁随后释放（`flock -n` 成功）；insightface 可导入，config check 通过；安装程序带标记的 stage 留给下一次运行 |
| i1 B 的 install.sh 交接（在 A 的 setup 环境上） | 01、02 由 install.sh 完成；B 的执行器（`upgrade --continue 8`）完成 03 Plan、04 Install、05 Validate PASS；06 PATH；current 指向 B 上的环境，B 的 base 保留，记录删除 |
| k1 同构建重装（B 已是 current，再运行一次 B 的 install.sh） | 「already installed · current: envs/…, set up over this build」；环境保留，状态不变 |
| k2 B 的 `upgrade` 指向 v0.6.9 正式版的包（没有声明交接） | `--check` 显示「WARN Not upgradable from this build」；`upgrade` 在解包前就拒绝，退出码 1，没有建议用 install.sh；状态不变 |
| j1 v0.6.9 正式版自身的默认配置（未作任何改写），运行 B 的 install.sh | B 的执行器规划时拒绝（`voice.stt.*` 等）；install.sh 退出码 1；状态不变：current 仍是 v0.6.9 的环境，应用目录摘要不变，B 的 base 已删除。这条完整链路留到单元 2 |

- 启动：i1 和此前的 u1 之后，新环境都能启动 Host（`host start`，从 `current` 运行，本地入口提供 App），`doctor --no-metrics` 9 项通过、6 项跳过。
- 另外两次运行：g4 本想发 Ctrl+C，但触发条件没有生效，升级完整成功，计为又一次成功升级；之后的 g5 遇到「已是当前构建」，什么都没做。h4、h5 在新沙箱 v2 里重跑。
- 更早的一轮：用第一次构建的 A、B（u1、u2）跑过 S、F1–F5 和 Host 启动，结果相同。随后改了执行器失败前的空行和恢复时清理 stage，所以重新构建，上表全部取自最终构建。
- 构建之后只改动了 `tools/upgrade/__init__.py` 的包说明（docstring），没有行为改动。

**验证（本地）。**
- 离线全量测试在最终代码上 1775 个全部通过：core 62、agents 132、rtc 2、plugins 389、host setup 176、cli 126、configs 119、doctor 92、management 500、execution 32、其余 145。
- ruff check 和 format、`git diff --check`、`uv lock --check`、工作区检查、版本检查都通过；协议导出未变（`fab2da925a7c3ae6`）；`bash -n` 检查了 install.sh 和 build.sh；check_docs 108 份，0 问题。
- 文档站：用本地克隆构建，站点测试 76 个通过，check-export 858 个地址都可达；alphaavatar-docs 的目录没有改动。
- 以上都是本地通过，不是 CI 通过。

**待决定。** 执行器的失败提示固定写着「then run `alphaavatar upgrade` again」。从 install.sh 进入时（j1），用户运行的是 install.sh。按「先报告再修」的规则，这次不改，待用户决定。

**我的疏漏。**
- 观察脚本最初用了沙箱的 `COLUMNS=200`，`ps` 截断了长命令行，漏记了 B 的执行器和 B 的 `setup --plan`；改用 `ps -ww` 后重跑。
- 「看到 describe 进程才触发」的条件在采样慢时会漏，g4 因此没有发出 Ctrl+C。改成每轮只取一次进程快照，并以事务记录写入 `result` 作为第二段开始的标志。
- 测试里起初在进程内 patch 了函数，到子进程里就不起作用；也改漏了包装 `locked()`（它现在返回 FD）的测试替身。这些都在跑测试时发现并改正。
- 检查替身脚本时一次 `tempfile.mkdtemp()` 用了默认目录，在 /tmp 下留了一个临时构建，发现后已按字面路径删除。

**未验证。**
- 本单元对应提交的 GitHub CI，包括 iOS。
- 真实服务上的 Doctor 运行时诊断和 LiveKit。
- 未来某个构建作为源、交接修订号变化后的情况（目前只有修订号 1）。
- v0.6.9 原配置的完整升级：属于单元 2。

**Roadmap。** v0.7.0 新增 `CFG-05`「升级由目标版本执行，配置迁移由所属模块声明」，中英同步，状态 `in-progress`。说明里写明单元 1 已在源码中，未完成的是单元 1 的复审、对应提交的 CI 和单元 2。CFG-04 的未完成项按事实改为：4f2b993c 的复审没有新问题，CI 中 iOS 未运行、不计为通过。

**下一步。** 停在 review。复审通过、对应提交的 CI 核对完后，再开始单元 2。

### 18.18 c124a59b 复审：三个 P2 与失败提示（2026-12-23 至 2026-12-24）

用户把 §18.17 提交为 c124a59b。复审发现三个 P2，并要求把失败提示一并改掉；单元 1 未通过，单元 2 不开始，App 和设计不动。改动未提交，停在 review。

**c124a59b 的 CI。**
- Linux package、Docs site 通过。
- Quality 失败：install 作业 1 failed、1776 passed。失败的是 `test_install_sh_stopped_while_the_executor_works[installer-kill]`：测试先判断 `/proc/<pid>` 存在，再读 `status`，进程恰好在两步之间退出，抛出 `ProcessLookupError`。这是我写的测试里的竞态，不是产品行为；已改为读不到即视为已结束（`running()`/`ended()`），与 test_upgrade 里的 `_state` 一致。
- macOS package 和 iOS App：「The job was not acquired by Runner of type hosted even after multiple attempts」，15:04 UTC 被取消，没有运行，不计为通过。

**P2-1：执行器被强制结束后，它启动的写盘进程仍可能继续。**
- 原因：恢复只等执行器退出。执行器用 `subprocess.run` 启动的进程（例如创建 `envs/<plan>` 的 `python -m venv`）在执行器被 SIGKILL 后成为孤儿继续运行；恢复删掉环境、base 和记录并释放锁后，它重新建出没有 setup 标记的目录，下一次升级报「exists and is not setup's; left as it is」。
- 修复：事务的进程有明确的归属。
  - 执行器（`upgrade --continue`）读到交接文档后，把事务 ID 放进自己的环境变量 `ALPHAAVATAR_UPGRADE_TRANSACTION`，它启动的每个进程以及这些进程再启动的进程都继承这个变量，与父进程是谁无关。
  - 目标版本的 `recover()` 在删除或切换任何内容之前先调用 `end_processes()`：扫描 `/proc`，向环境中带有该事务 ID 的每个进程（自身除外）发 SIGKILL，并等到一个也不剩。已成僵尸或正在退出的进程，`environ` 已为空，不再算数。30 秒内仍有进程未结束时，恢复失败，什么都不删，记录保留给下一次。
  - CLI 的安装程序、install.sh 和下一个拿到锁的运行，都是通过目标版本的 `--recover` 恢复，所以三种入口都先结束这些进程。
  - 执行器自己的 `finish()` 不需要这一步：它运行的每个命令都已被等待；收到停止信号时，`subprocess.run` 会先杀掉子进程再等待它。最初我也在 `finish()` 里加了这一步，但没有任何测试能触及它，已撤掉。
  - 按 PID 发信号的时机紧接在读取 `environ` 之后。原本想用 pidfd 排除 PID 复用，但本机 venv 的 Python 和安装包自带的 Python 3.13 都没有 `os.pidfd_open`，所以不用。
- 只让子进程继承锁 FD 不够：安装程序自己也持有同一个锁，锁的状态说明不了子进程是否还在。

**P2-2：相对路径的 `--artifacts` 在交接后失效。**
- 原因：`upgrade.py` 把 `sources.location` 原样写进交接文档，执行器从 `/` 启动，`./dist` 被当作 `/dist`。
- 修复：`Sources.absolute()`：目录按调用者当前目录转为绝对路径，URL 保持原样（判断沿用 `Sources.remote`，即原来 `"://"` 的规则）。`upgrade.py` 在交接边界调用它。目标版本的 `Handover.read` 拒绝相对目录：「Not an upgrade handed over: artifacts … is not absolute」。install.sh 原本就从 `--file` 的目录用 `pwd -P` 得到绝对路径，URL 取包所在的目录，不需要改。

**P2-3：目标建立事务之前，源程序就放弃了新 base 的清理责任。**
- 原因：`upgrade.py` 在执行器启动前就把 `fresh` 置空；install.sh 在生成事务 ID 和交接文档之前就清空 `fresh`。交接准备失败、执行器启动失败、执行器在写入记录前退出时，原 current 不变，但新 base 留下，也没有记录负责它。
- 修复：
  - 源侧一直对它解包的 base 负责，直到执行器结束；结束后看事务记录：记录在，交给目标版本恢复，恢复失败时 base 随记录保留；记录不在且 current 没用它，源侧删除。`upgrade.py` 和 install.sh（`used()` 本来就把未完成记录引用的 base 视为在用）都按这个规则处理。
  - `run_executor` 在启动执行器之前就装好转发信号的处理函数：执行器还不存在时到达的信号，先记下，执行器一启动就转给它；执行器根本没启动时，信号恢复原处理后照常作用于本进程。启动成功后，只在执行器结束后返回。管道或 `Popen` 的 `OSError` 改为 SetupError「… does not start: …」。
  - install.sh 同样在启动执行器之前设好转发，并用 `pending` 记下先到的信号。cleanup 先确认 base 仍在再移走（执行器的回滚可能已经删掉它）。执行器被它不处理的信号（INT/TERM/HUP 以外）结束且没有留下记录时，install.sh 说明「executor was ended by SIGKILL; it had taken nothing over」，不再无声退出。
  - CLI 被信号结束、没有记录时说「it had taken nothing over」；有记录时仍是「what it left is recovered」。

**失败提示。** `FIX` 改为「Fix what it names, then run the same install or upgrade command again」，不再把从 install.sh 进入的用户引向 `alphaavatar upgrade`，也不给出可能丢失参数的具体命令。升级指南中英两版的示例同步。

**测试。**
- 替身构建：
  - `UPGRADE_PAUSE_AT=create`：执行器创建 `envs/<plan>` 的 Python 进程已经运行，在写任何内容之前等待，`.ready` 里依次写执行器和它自己的 PID。最初用 shell 包一层再 `exec` Python，但 base 被删后 `exec` 失败，复现不出评审描述的链路，于是改成等待发生在 Python 进程内部。
  - 故障「killed before/after its record」「…, its recovery failing」。
  - `UPGRADE_PYTHON_FAILS`：安装包自带的 Python 在参数中出现指定字符串时失败，用来让 install.sh 生成事务 ID 的那一步失败。
- 新增回归（test_upgrade）：
  - 执行器单独被杀，以及执行器和安装程序都被杀（由下一个拿锁的运行恢复）：恢复结束时创建进程已结束；放行后不再写入；没有记录；锁空闲；同一目标再次升级成功。
  - `--artifacts` 为相对目录、绝对目录、URL（本机回环），升级都成功。
  - `Handover.read` 拒绝相对目录，接受绝对目录和 URL。
  - base 的归属：交接文档的管道创建失败（EMFILE）、启动失败（EAGAIN）、记录前被杀、记录后被杀、记录后被杀且恢复失败（base 和记录保留，下一个拿锁的运行恢复）；每种之后同一目标都能再次升级，base 保留在 current 之下。
  - 执行器正在启动时到达的 Ctrl-C：启动成功时转给执行器，`upgrade` 等它结束后才处理 base；没有启动时作用于 `upgrade` 自身；两种情况安装都不变。
  - 不肯结束的事务进程：恢复失败，什么都不删。
- 新增回归（test_install_script）：执行器被杀时创建进程仍在等待，install.sh 的恢复先结束它，之后再运行 install.sh 成功；base 的归属（交接信息生成失败、记录前被杀、记录后被杀、恢复失败），每种之后再运行都成功；install.sh 以相对 `--file` 和 `--url` 交接时，执行器拿到包旁边的 wheel。交接失败的测试补了一条断言：stderr 只有执行器的报告，不能有 `mv: cannot stat`。
- **修复前证据**：
  - 新测试在 c124a59b 的产品代码上（测试和替身用新的）：10 个失败、8 个通过。
    - 两种杀法下，恢复之后创建进程仍是 `S (sleeping)`。
    - 相对 `--artifacts` 下执行器报错。
    - `Handover.read` 没有拒绝相对目录。
    - 管道失败、启动失败、记录前被杀时，异常信息与预期不同，且 base 留下。
    - install.sh 在生成事务 ID 失败、执行器在记录前被杀时，base 留下。
  - 通过的 8 个属于覆盖性用例，修复前就通过：绝对目录、URL、记录后被杀、恢复失败，以及 install.sh 的相对路径和 URL。
  - 同一份 c124a59b 代码上的完整链路（scratchpad 里的脚本，替身构建）：恢复后创建进程仍是 `S (sleeping)`；放行后 `envs/<plan>` 重新出现且没有标记；再升级报「… exists and is not setup's; left as it is」。相对 `--artifacts ci` 报「Cannot get alpha-1.0-py3-none-any.whl: ci/…: No such file or directory」，绝对路径成功。管道失败、启动失败、记录前被杀三种情况下 B 的 base 都留下，没有记录。
- **变异**：17 项全部被拦下。第 11 项让测试卡住，靠 300 秒超时判定。
  1. 恢复不结束进程；
  2. `recover` 跳过这一步；
  3. 执行器不标记进程；
  4. 不转绝对路径；
  5. 目标版本接受相对目录；
  6. 记录还在时也删除 base；
  7. 启动执行器前放弃 base；
  8. 执行器启动前到达的信号被丢掉；
  9. 执行器没启动时信号被丢掉；
  10. 启动失败不转换为 SetupError；
  11. 不肯结束的进程无限等待；
  12. 不区分「nothing over」；
  13. install.sh 交接前清空 `fresh`；
  14. install.sh 移走已不存在的 base；
  15. install.sh 对信号致死不说明；
  16. install.sh 不把包所在目录转为绝对路径；
  17. install.sh 的 `used()` 不看记录。

**真实包验证。**
- 构建：用本轮的工作树构建 A3 `0.6.9-c124a59b3090-dirty.20261223161045` 和 B3 `0.6.9-c124a59b3090-dirty.20261223161157`，manifest 都是 `handover: 1`，包里都有 `end_processes`。
- 环境：每个 bwrap 沙箱都装 A3，人脸关闭时 setup `reference`，再在 profile 里打开人脸。
- 观察脚本每 1 ms 扫一次 `/proc`。它要么在执行器出现时立即 SIGKILL，要么在真实的 `python -m venv … envs/<plan>` 出现时 SIGSTOP 它，再 SIGKILL 执行器。安装包本身不做任何改动。

| 场景 | 结果 |
| --- | --- |
| R1 CLI，执行器一出现就 SIGKILL（此前没有记录） | 「executor was ended by signal 9; it had taken nothing over」，退出码 1；B3 的 base 由源侧删除；状态不变（current、命令、prefix 条目、应用目录摘要）；锁空闲 |
| R2 CLI，SIGSTOP 正在创建 `envs/4512431d68ceb32a` 的进程（目录里只有 `.alphaavatar-setup`），再 SIGKILL 执行器 | B3 的 `--recover`：「rolled back」；命令结束时创建进程已不存在，没有可放行的进程；环境、B3 的 base 和记录都已删除；状态不变；锁空闲 |
| R3 CLI，在 `/srv` 下运行 `upgrade --file B/… --artifacts B` | 退出码 0；current 指向 B3 之上的 `envs/4512431d68ceb32a`，219 个包，含 `persona[face]`，没有记录；B3 自己的 wheel（不是发布版本，只能从 `/srv/B` 取）已安装，说明相对路径以绝对路径交给了执行器；`--version` 为 0.6.9，`config check reference` 通过，`doctor reference --no-metrics` 9 项通过、6 项跳过 |
| I1 B3 的 install.sh，执行器一出现就 SIGKILL | 「executor was ended by SIGKILL; it had taken nothing over」，退出码 1；install.sh 解包的 B3 base 已删除；状态不变；锁空闲 |
| I2 B3 的 install.sh，SIGSTOP 创建进程后 SIGKILL 执行器 | install.sh 启动 B3 的 `--recover`：「rolled back」，然后「executor ended (exit 137); what it left is recovered」；创建进程已不存在；状态不变；锁空闲 |
| I3 在 `/srv/B` 下运行 `bash install.sh --file ./… --non-interactive` | 退出码 0；03 Plan、04 Install（219 个包）、05 Validate PASS · 8 runners 由 B3 的执行器完成，06 PATH；current 指向 B3 之上的环境，B3 的 base 保留；`config check reference` 通过 |

- 交接准备失败、启动失败、恢复失败这三种情况，只用替身构建验证过，没有在真实安装包上注入。
- install.sh 下执行器被信号结束时，bash 会自己打印一行作业状态（「line 540: … Killed …」）。这是 bash 对后台作业的通知，c124a59b 也有，这次没有改。

**验证（本地）。**
- 离线全量测试：1797 个通过，1 个失败。失败的是 `avatar-plugins-voice/tests/test_openai_segment.py::test_the_final_goes_out_once_and_the_bodys_rest_never_holds_the_next_segment[stall]` 的时间断言（`queue_ms < answered + tail + 150 ms`）。这次运行时，两个安装包的构建和两个沙箱的 setup 正在同时进行；该测试单独重跑 3 次（每次 6 个用例）都通过，本轮也没有改动 avatar-plugins。
- 改动直接相关的测试：test_upgrade 59 个、install.sh 交接部分 16 个，单独运行和在全量测试中都通过。
- ruff check 和 format（993 个文件）、`git diff --check`、`uv lock --check`、工作区检查（16 个成员）、版本检查都通过；`bash -n` 检查了 install.sh 和 build.sh；check_docs 108 份，0 问题；没有残留的 `__pycache__`。
- 文档站：用本地克隆构建，站点测试 76 个通过、0 失败，check-export 858 个地址都可达；alphaavatar-docs 的目录没有改动。
- 以上都是本地结果，不是 CI 结果。

**已知但未改。**
- 在 install.sh 下，后台作业的 SIGINT 处置是忽略。执行器在自己装好处理函数之前收到的 SIGINT（包括 pending 转发和进程组 Ctrl+C）会被忽略，升级继续进行。这个窗口在 c124a59b 里就有，只有 Python 启动的那一小段，没有改。
- install.sh 在 `&` 与 `executor=$!` 之间收到信号时，会由 `pending` 处理。这一顺序没法用测试稳定触发，所以没有回归测试。

**我的疏漏。**
- c124a59b 的 Quality 失败来自我写的测试竞态（见上）。
- 排查时发现机器上留着我前几次测试运行遗留的进程，都已按 PID 结束：
  - 单元 1 开发期间（18:56）一次 install.sh 测试留下的 install.sh、执行器和 describe 进程，它们所在的 pytest 目录早已删除，进程一直卡在暂停点；
  - 本轮最初几次修复前运行中，shell 版的暂停进程卡住了 6 个。原因是测试在超时前没有放行它们；现在测试在 `finally` 里放行，并改为等待进程而不是等待管道。
- 真实包的 R3 把输出写到了沙箱里 `/srv` 的 tmpfs 上，日志丢失。结果是在沙箱外从安装状态读取的；I3 改用绝对路径。
- 脚本最初没有设置替身需要的 `UPGRADE_LOG`/`UPGRADE_PREFIX`，卡在第一步；沙箱的系统 Python 是 3.6，观察脚本第一次因类型注解报错，没有执行任何操作。两次都修正后重跑。

**未验证。**
- 本轮修复对应提交的 GitHub CI，包括 macOS 和 iOS。
- 上面三种只用替身验证的失败路径。
- 真实服务上的 Doctor 运行时诊断和 LiveKit。

**Roadmap。** CFG-05 保持 `in-progress`。说明里写明 c124a59b 复审的三个问题已在源码中修复、c124a59b 的 CI 未通过，未完成的是这些修复的复审、对应提交的 CI 和单元 2。中文 CFG-04 一处多余的「尚」字已删除。

**下一步。** 停在 review。这三项的复审通过、对应提交的 CI 也通过后，才开始单元 2。

### 18.19 d0027f54 的 CI、耗时分析的更正与 CI 调整（2026-12-24）

用户把 §18.18 提交并推送为 d0027f54。本轮开始时 HEAD 与 origin/dev/v0.7.0 都是 d0027f54，工作区干净。本轮只调整 CI 与发布流程、更正耗时分析，不涉及 upgrade 单元 2；改动未提交。

**d0027f54 的 CI（各运行都是第 1 次尝试，分别记录）。**
- Docs site 51384393011：通过。Linux package 51384392058：通过。
- Quality 51384392140：失败。lint、build、app 三个作业通过；install 作业的 `Run deterministic offline tests` 在 16:44:27 UTC 开始，17:04:40 被 20 分钟的步骤上限终止。收集了 1798 项，日志进度到约 85%，已出现的测试全部通过；没有完整结果，也就没有最终的统计行和 `--durations` 输出。
- macOS package 51384391932 和 iOS App 51384392206：16:55 UTC 被取消，原因是「not acquired by Runner」，没有执行，不计为通过。
- 我没有重跑这些运行。之后如果重跑 d0027f54，它仍按旧的 20 分钟上限执行，结果要与新提交的 CI 分开记录。

**耗时分析的更正（追加，原记录不改）。** 我在交付 d0027f54 时的对话报告里写过两句话（本日志此前没有记录 d0027f54 的 CI）：
- 一是「主要原因是这次的 runner 整体变慢」，依据是 `doctor/test_session.py`「8m27s → 12m34s」、`version/test_release_version.py`「25s → 1m25s」；
- 二是「即使不加新测试，也要约 19.8 分钟」。

独立复审核对原始日志后指出这两项归因是错的。我用同样的原始日志复算：两次 Quality 运行的 install 作业完整日志，每个文件的区间取它最后一行进度的时间戳减去前一个文件最后一行的时间戳。结果与复审一致：

| 文件 | c124a59b 近似文件耗时 | d0027f54 近似文件耗时 |
| --- | ---: | ---: |
| `doctor/test_session.py` | 3 分 47.87 秒 | 4 分 49.10 秒 |
| `upgrade/test_upgrade.py` | 1 分 13.18 秒 | 2 分 40.61 秒 |
| `setup/test_install_script.py` | 51.75 秒 | 94.08 秒 |
| `version/test_release_version.py` | 0.28 秒 | 0.42 秒 |

- 这些数字是包括续行、setup/teardown 和日志间隔在内的近似文件区间，不是逐项测试的精确计时。
- 我原先引用的「8m27s → 12m34s」是从收集开始到该文件结束的累计时间，不是这个文件的耗时；version 的「25s → 85s」主要是前一个 upgrade 文件续行的间隔。
- **撤回**「主要原因确定是 runner 变慢」和「没有新增测试也需要 19.8 分钟」这两个确定的说法。现有证据只能说明部分已有测试的区间变慢了，同时新增了 21 项测试，两者各自的贡献无法精确拆分。
- **原始结果保持原样：**
  - c124a59b：完整运行 820.32 秒，1776 通过、1 失败（`test_install_sh_stopped_while_the_executor_works[installer-kill]`）；
  - d0027f54：收集 1798 项，约 85% 时被 20 分钟上限终止，没有完整结果；
  - 本地（§18.18）：1797 通过、1 失败，失败项单独复跑通过，这不能改写成首次全量通过。
- **证据来源**：Quality 运行 51360574357（c124a59b）和 51384392140（d0027f54）的 install 作业日志。复算脚本放在 scratchpad，不入库。
- 以后的逐项计时由下面新增的进度文件提供。

**CI 调整（按用户确认的方案）。**
- **Quality 超时与证据**（`quality.yml`、根目录 `conftest.py`、新脚本 `scripts/quality/test_progress.py`）：
  - 离线测试这一步的上限从 20 分钟改为 30 分钟；install 作业 45 分钟的总上限、`--durations=10` 和所有断言保持不变。
  - 新增 `-o faulthandler_timeout=300`：单个测试运行超过 300 秒，输出所有线程的调用栈。
  - `ALPHAAVATAR_TEST_PROGRESS`：`conftest.py` 在配置阶段读取它（每个测试开始前，环境变量会被清掉），每个测试开始和结束时即时写一行（相对时间、事件、测试 ID）。
  - 测试步骤之后，一个无论成败都会运行的步骤用 `test_progress.py` 汇总：最后一个事件、开始了但没有结束的测试，以及按测试自身耗时之和排序的前十个文件。汇总写入作业摘要，原文件作为 `pytest-progress-<sha>` 产物上传。
- **日常 Apple 原生检查**（GitHub 托管的 macOS runner，按依赖触发；删除 `macos-package.yml`）：
  - `macos-native.yml`：只在 Swift（`packaging/macos/AlphaAvatar/**`）或共用传输层（`modules/alphaavatar-transport/apple/**`）变化时运行 HostCore 测试和传输层测试（原工作流的步骤原样移过来）。
  - `macos-bundle.yml`：构建 ad hoc 签名的开发版应用包，用 `packaging/macos/verify.sh` 检查安装、自检、RealHostTests，以及打开、退出、再次打开。它不签名、不公证、不做替换检查，也不上传应用包。
  - `ios-app.yml`：收窄触发范围；新增 `workflow_call`（输入是提交），供 iOS 发布使用。
  - 两者的 Host 部分由测量得出：按 macOS 应用和 iOS 检查的方式启动 Host（不带网络入口和带回环网络入口各一次），发出它们的请求，再运行 `host locate`、`host stop`，用 `-X importtime` 取得加载的全部模块，共 190 个文件，整理成 60 条路径（整个目录都被加载的写 `目录/**`，其余逐个文件列出）。
  - 新测试 `avatar-host/tests/packaging/test_ci_workflows.py` 每次都重新测量，任一工作流漏列时 Quality 失败。
- **`packaging/macos/verify.sh`**：原工作流里内联的安装和运行检查移到这里，日常和发布共用。命令有 install、realhost、open（可以跟后续构建，用于替换或升级）、clean。
  - 新增：应用或 `~/Library/Application Support/AlphaAvatar` 已经存在，或已有 Host 在运行时，拒绝开始。
  - clean 只删除本次运行创建的内容；状态目录只用 `RUNNER_TEMP`，或者显式给出的 `VERIFY_STATE`，避免把别人留下的状态当成自己的。
- **macOS 正式发布**（`macos-release.yml`，只能由 `release.yml` 调用，运行在标签为 `self-hosted, macOS, ARM64, alphaavatar-release` 的 runner 上）：
  - 先核对：机器（Apple 芯片、所需工具），标签指向当前提交，Developer ID 和公证凭据齐全，Bundle ID 不是开发用的那个，账户中没有已安装的 AlphaAvatar 或其数据。缺什么就列出名称并失败，不会跳过。
  - 然后：HostCore 测试；带 `--release` 的签名构建，以及构建号加一的第二个构建；`notarize.sh`。因为它在没有凭据时直接返回 0，之后再用 `stapler validate` 和 `spctl`（要求「Notarized Developer ID」）独立核对。
  - 接着：安装、RealHostTests、打开/退出/再打开、被后一个构建替换；从最近一个带 macOS 构建的早先版本升级（由一个 Ubuntu 作业下载那个版本；目前没有这样的版本，摘要如实写明）。
  - 最后：上传产物，最后一步才设置 `verified=true`。
  - 无论以何种方式结束，都会删除本次安装的内容和临时钥匙串，并恢复钥匙串搜索列表。
- **`release.yml`**：
  - `macos_package` 与 Linux 并行，都在 Quality 之后；`github_release` 需要 notes、Linux 和 macOS 三者都完成，并要求 `verified == true`。
  - Linux 原有的核对全部保留：`SHA256SUMS`、`.tar.gz.sha256`、草稿重新下载后的比对。
  - 新增 macOS 的校验和核对；macOS 的 `SHA256SUMS` 以 `alphaavatar-macos-arm64.SHA256SUMS` 附加，不与 Linux 的同名文件冲突；任一文件名重复则失败。
  - 草稿、已发布就保持不变、重跑失败作业时保留已成功的产物，这些机制沿用原有的。
- **iOS 发布**（`ios-release.yml`，只有 `workflow_dispatch`）：
  - 输入是完整 SHA、版本、build number 和是否上传。
  - 阶段分开：核对输入；模拟器（调用 `ios-app.yml`）；真机归档（Xcode 使用 App Store Connect API 密钥自动签名，导出 `.ipa` 后核对版本、build number、Bundle ID 和分发签名，且没有开启诊断）；TestFlight（只有选择时才运行，在 `testflight` environment 中进行）。
  - 不参与 `v*` 的 Release，也不被它等待。本轮没有运行。
- **不变**：Linux package、Docs site 的工作流和 Makefile（`make release` 仍然推送版本标签）。
- **文档**：CONTRIBUTING 中英两版新增「CI 检查」，重写「发布流程」，加入发布用 Mac 和 iOS 发布的配置清单；Host 指南中英两版改写了替换与签名的说明；`build.sh` 中指向旧工作流的注释已更新。AGENTS.md 只做导航，没有改。

**验证（本地，不是 CI 结果）。**
- `test_ci_workflows.py`：29 项通过，测量约 5.5 秒。
  - 按 GitHub 的规则匹配路径过滤，覆盖 22 个代表性改动：Host 的升级、Setup 规划、清理、其他命令、测试、插件、Agents 引擎、App 页面、Linux 的 install.sh 和文档都不触发 Apple 检查；Swift、共用和 iOS 专属的原生模块、打包、`base.txt`、平台桥接、协议、原生配置、锁文件、管理 API 和 `host` 命令则分别触发对应的检查。
  - 测量覆盖：前面提到的 190 个文件。
  - 只有 `macos-release.build` 在 self-hosted runner 上运行，它只由 Release 在 Quality 之后调用。
  - 发布要等两个安装包都通过且 `verified` 为 true 才会公开。
  - iOS 发布只能手动启动，没有工作流调用它，Release 也不使用 iOS 工作流。
  - 日常 Apple 检查不引用 secrets、`notarize.sh` 和 `--identity`。
  - Quality 的上限和证据配置：30 分钟、45 分钟、durations、faulthandler、进度文件。
  - 子进程 pytest 写出的进度在被截断时，能指出没有结束的测试。
- **变异**：19 项全部被拦下。
  1. 打包检查对任意 Host 改动都触发；
  2. 打包检查漏列一个加载的 Host 模块；
  3. iOS 漏列一个加载的 Host 模块；
  4. native 漏列共用传输层；
  5. iOS 漏列原生模块；
  6. 日常检查跑到发布用的 Mac 上；
  7. 发布用的 Mac 的作业可以由推送触发；
  8. macOS 不等 Quality；
  9. 发布不等 macOS；
  10. 发布不检查 `verified`；
  11. `verified` 无论成败都设置；
  12. iOS 发布由标签触发；
  13. Release 等待 iOS；
  14. TestFlight 总是运行；
  15. 日常打包使用签名身份；
  16. 恢复 20 分钟上限；
  17. 去掉调用栈输出；
  18. 不写进度；
  19. 汇总漏报没有结束的测试。
- **触发范围的前后对比**：用同一套路径匹配，算最近 25 个提交各自改动的文件会触发哪些 Apple 检查。
  - 调整前：其中 23 个提交都会同时触发完整的 macOS package（含两次构建、替换检查和上传）和 iOS App。
  - 调整后：15 个提交触发 macOS bundle 和 iOS App，每个都因为改了运行中的 Host 真正加载的文件或运行时依赖，例如 d0027f54 和 c124a59b 的 `tools/setup/environment.py`、`cli/app.py`，以及管理服务、配置、协议、`pyproject.toml`；8 个提交不触发任何 Apple 检查；这 25 个提交都没有改 Swift，所以没有一个触发 macOS native；日常检查不再签名、公证或上传。
  - 按依赖划分后，Host 的大批改动仍然经常需要打包检查，这是依赖关系本身决定的。
- **发布步骤的本地模拟**：从 `release.yml` 取出发布脚本，配一个把 Release 存在目录里的假 `gh`，跑了 6 种情况。
  - 新发布：两个安装包共 9 个文件，`SHA256SUMS` 是 Linux 的，macOS 的校验和以单独的文件名附加；核对后发布。
  - 重跑时已有旧草稿：多余的旧文件删除，全部重新上传、核对后发布。
  - 已发布：保持不变。
  - macOS 未验证、macOS 包被篡改、两个包有同名文件：都在调用任何 `gh` 之前失败，不会创建草稿。
- **进度与调用栈**：
  - 用 SIGKILL 中途结束 pytest 后，汇总指出「没有结束的会话」和正在运行的测试；
  - 超过时限的测试会输出它的文件和行号。
- **静态检查**：actionlint 1.7.7（配置了 `macos-26` 和 `alphaavatar-release` 两个标签）和 shellcheck 0.10.0 只报告 `ios-app.yml` 冒烟步骤中原有的 SC2024（以 runner 用户身份写 tcpdump 的输出，本轮没有改）；`verify.sh` 没有问题。两个工具都下载到 scratchpad，不入库。
- App 中读取 iOS 工作流的测试（`tests/ci`，jest）：25 项通过。
- 离线全量测试在最终代码上首次运行即全部通过：1827 项（1798 项加本轮新增的 29 项），用时 800.34 秒；运行时这台机器没有其他负载。
  - 这次运行同时写了进度文件，按测试自身的耗时之和排序：`doctor/test_session.py` 205.9 秒、`upgrade/test_upgrade.py` 92.9 秒、`setup/test_install_script.py` 64.5 秒。
- ruff check 和 format（995 个文件）、`git diff --check`、`uv lock --check`、工作区检查、版本检查都通过；协议导出未变（`fab2da925a7c3ae6`）；`bash -n` 检查了四个脚本；check_docs 108 份，0 问题。
- 文档站：从克隆构建，站点测试 76 项通过，check-export 858 个地址都可达；新增的锚点（`#ci-checks`、`#the-release-mac`、`#the-ios-release`、`#ci-检查`、`#发布用的-mac`、`#ios-发布`）在生成的页面中都存在；alphaavatar-docs 的目录没有改动。

**没有执行的部分。**
- 这台机器不是 macOS：`macos-native`、`macos-bundle`、`macos-release`、`ios-app`、`ios-release` 的 macOS 步骤都没有运行过。
- `verify.sh` 中移过来的逻辑与原工作流相同，原工作流在 4f2b993c 上通过过；新增的保护和清理，以及发布流程、iOS 归档和上传，第一次真正执行要等托管 macOS runner 分配到机器，或者发布用的 Mac 配置完成。
- iOS 归档用的是 Xcode 通过 API 密钥自动签名，在 CocoaPods 工程上是否需要按 target 调整，要到第一次运行才知道。

**发布前待配置**（CONTRIBUTING 的「The release Mac」和「The iOS release」中有完整说明）：
- 一台 Apple 芯片的 Mac，给 runner 单独使用一个保持登录的账户，runner 以 LaunchAgent 方式运行，标签为 `self-hosted, macOS, ARM64, alphaavatar-release`；
- secrets：`MACOS_DEVELOPER_ID_P12`、`MACOS_DEVELOPER_ID_PASSWORD`、`MACOS_DEVELOPER_ID_NAME`、`MACOS_NOTARY_KEY_P8`、`MACOS_NOTARY_KEY_ID`、`MACOS_NOTARY_ISSUER`；变量 `MACOS_BUNDLE_ID`；
- iOS 的 secrets：`APP_STORE_CONNECT_KEY_P8`、`APP_STORE_CONNECT_KEY_ID`、`APP_STORE_CONNECT_ISSUER_ID`；变量 `IOS_BUNDLE_ID`、`IOS_TEAM_ID`；`testflight` environment。
- `ios-release.yml` 进入默认分支后，才会出现在 Actions 的手动入口中。

**我的疏漏。**
- 第 18.18 节交付后，我在对话报告里用累计时间当作文件耗时，得出了「主要是 runner 变慢」和「19.8 分钟」这两个结论（见上面的更正）。
- 本轮中途发现并改正：
  - 起初把 `runner.temp` 写进了作业级 `env`，那里拿不到这个上下文；
  - 钥匙串列表起初用 `xargs` 处理，路径带空格时会被拆开，在 bash 3.2 下空数组也会报错；
  - 升级检查起初会用新源码的 RealHostTests 去测旧版本的 Host；
  - iOS 发布的结构测试起初误把注释中的文字当作调用；
  - 发布模拟用的假 `gh` 起初有两处解析错误；
  - Host 路径起初按目录粗略列出，会把未加载的文件也算进去，后来改为由测量结果生成。

**Roadmap。** CFG-05 保持 `in-progress`。补充了 d0027f54 的 CI 结果，并说明本次 CI 调整属于 CI 工作、尚未提交，不是本事项的一部分。未完成的是：修复的复审、包含修复的提交 CI 通过，以及单元 2。

**下一步。** 停在 review。用户提交并推送后，我核对那个提交自己的 CI；不重跑 d0027f54 来代替。

### 18.20 用户决定：所有发布都从 main 进行，包括 iOS（2026-12-24）

§18.19 交付时，iOS 发布只要求所选提交存在。`make release` 虽然在本地要求当前分支是 main，但 Release 工作流本身不核对标签在哪里。用户决定：所有发布都必须在 main 上，iOS 也一样。改动未提交。

**改动。**
- **`release.yml`**：新增第一个作业「The tag is on main」：用完整历史核对标签所在的提交是 `origin/main` 的祖先，否则失败。Quality 改为等它通过，其余作业又都等 Quality，所以标签不在 main 上时什么都不会构建。
- **`ios-release.yml`**：输入核对一步新增两条：
  - 本次运行必须从 main 启动（`GITHUB_REF` 为 `refs/heads/main`），这样工作流文件本身也是 main 上的版本；
  - 所选提交必须是 `origin/main` 的祖先。
  - 摘要中原来列出包含该提交的分支，现改为写明「on main」。
- **文档**：CONTRIBUTING 中英两版写明所有发布都从 main 进行；流水线图加上「The tag is on main」；发布阶段从五个改为六个；iOS 发布写明要从 main 启动、提交要在 main 上。

**验证（本地）。**
- 新增的测试直接运行从工作流中取出的核对脚本：在临时 git 仓库里建一个 main 上的提交和一个侧分支上的提交，`refs/remotes/origin/main` 指向前者。
  - Release：main 上的提交通过，侧分支上的提交失败；同时确认其余每个作业都直接或间接等待这项核对。
  - iOS：从 main 启动且提交在 main 上，通过；提交不在 main 上，失败；从 dev 分支启动，失败；同时确认其余作业都等待输入核对。
- `test_ci_workflows.py` 共 34 项通过。
- 变异 4 项都被拦下：去掉 Release 的祖先核对；Quality 不再等待这项核对；去掉 iOS 的「从 main 启动」核对；去掉 iOS 的提交祖先核对。这些变异实际上就是修改前的状态：不在 main 上的标签或提交照样可以通过。
- 修改后：
  - 离线全量测试首次运行即全部通过，1832 项（§18.19 的 1827 项加这里新增的 5 项），用时 798.16 秒；
  - actionlint 和 shellcheck 只报告 `ios-app.yml` 中原有的 SC2024；
  - ruff、`git diff --check`、check_docs（108 份，0 问题）都通过；
  - 文档站从克隆构建：站点测试 76 项通过，check-export 858 个地址都可达，alphaavatar-docs 的目录没有改动。

**下一步。** 停在 review。

### 18.21 2443b44c 的 CI 收尾与 macOS 检查中的两个 P2（2026-12-24）

基线是 2443b44c（用户提交并推送的 §18.19–§18.20，即 origin/dev/v0.7.0），开始时工作区干净。用户定的范围：当前优先完成 v0.7.0，只做两个 P2 和必要的 CI 收尾，不扩大到发布基础设施；改动留在工作区，停在 review；upgrade 单元 2 不开始。

**2443b44c 的实际 CI**（各 run 都是第 1 次尝试，没有重跑；d0027f54 也没有重跑过）

| 工作流 | run | 结果 |
| --- | --- | --- |
| Docs site | 51516094435 | 通过 |
| Linux package | 51516093815 | 通过 |
| Quality | 51516093954 | 通过：离线测试 1832 项全部通过，用时 1083.64 秒（18:03），在 30 分钟上限之内；进度摘要为「Ended tests: 1832; last event at 1083.7 s: session ended」 |
| macOS native | 51516094123 | 通过：GitHub 的 macOS runner，05:15:46–05:17:24 UTC，HostCore 测试和共用传输层的测试 |
| iOS App | 51516093825 | 通过：simulator 作业 05:20:43–05:56:49 UTC，各步骤都成功 |
| macOS bundle | 51516094102 | **未执行**。run 的结论显示为 failure，但唯一的作业从未分配到 runner：05:15:39 排队，05:30:41 被取消，0 个步骤；注释为「The job was not acquired by Runner of type hosted even after multiple attempts」和「Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times」。不是代码失败，也不能算通过 |

#### P2-1：历史 macOS Release 查询失败，被当成没有历史安装包

**问题。** 2443b44c 的 `macos-release.yml` 中，`previous` 作业对每个更早的标签执行 `gh release view … 2>/dev/null | grep -qx …`，而且写在 `if` 条件里。GitHub API、权限或网络出错，都等同于「这个版本没有 macOS 包」。循环走完后得到 `found=false`。build 作业的升级步骤又把不是 `true` 的任何值都当作「没有」，在摘要里写「No earlier release carries a macOS build」，最后照样设置 `verified=true`。

**修复。**
- 改为一次列表查询：`gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/releases?per_page=100"`。失败时重试，最多三次，间隔 15 秒和 30 秒。三次都失败，就输出 `::error::` 并让作业失败。build 作业依赖它，因此不会运行，`verified` 不会设置，Release 也不会公开。
- 从读到的 JSON 中挑选：已发布（`draft` 为 false）、带有 `alphaavatar-macos-arm64.manifest.json` 的版本。在本标签之前的标签中（`git tag --merged "${RELEASE}^"`，按版本从新到旧），取第一个符合条件的，下载它的包（同样最多三次，`--clobber`）。没有符合条件的版本时，写 `found=false`，摘要说明这是依据读到的发布列表得出的。
- `git describe … || true` 改为 `git tag --merged`：真正出错时失败，没有更早的标签时输出为空。
- 升级步骤改为 `case "$FOUND"`：`true` 时检查升级；`false` 时写摘要后通过；其他任何值都报错失败。

**测试**（`avatar-host/tests/packaging/test_ci_workflows.py`）。测试直接运行工作流中的这一步脚本，用替身 `gh` 和 `sleep`，在临时克隆中打好 v0.6.8、v0.6.9、v0.6.10、v0.7.0 四个标签。发布列表分两页：v0.7.0 的草稿（本次发布上一次尝试留下的，带 macOS）、v0.6.10 的草稿（从未发布，带 macOS）、v0.6.9（只有 Linux）、v0.6.8（Linux，按用例决定是否带 macOS）。
- 查询三次都失败：作业失败，并说明发布列表无法读取；调用顺序为 api、sleep、api、sleep、api；不输出任何 `found=`。
- 第二次读到，v0.6.8 带 macOS 包：`found=true`、`tag=v0.6.8`，下载一次。
- 读到了，但没有版本带 macOS 包：`found=false`，摘要写明。
- 升级步骤：`FOUND=false` 时通过，`FOUND` 为空时失败。

**修复前**（2443b44c 的 `macos-release.yml`，同样的测试）：4 项失败。
- 查询三次都失败：旧脚本以 0 退出，写出 `found=false`、`tag` 为空，正是这个缺陷。
- 第二次读到：旧脚本得到 `found=false`。它按标签查询 `gh release view`，替身不回答这种调用，空结果被当作「没有」，同样是把查询吞掉。
- 没有版本带 macOS 包：只是摘要措辞不同（旧的写作「…: none」）。
- `FOUND` 为空：旧的升级步骤以 0 退出。

**变异**（在副本中改，跑对应的测试）：5 项全部被拦下，失败原因都与所改的内容一致。
- 读取失败时当作空列表：作业以 0 退出。
- 只尝试一次：调用顺序不符。
- 草稿也算数：选中了 v0.6.10。
- 去掉 `--slurp`：多页输出无法解析，作业失败。
- 升级步骤把空值当作 `false`：通过了。

「按版本排序」的变异没有计入：这组数据中字母序和版本序的结果相同，测试分辨不出来。

#### P2-2：macOS 安装验证的清理不能影响已有的 Host

**问题**（2443b44c 的 `packaging/macos/verify.sh`）：
1. 它只检查默认的 `~/Library/Application Support/AlphaAvatar`。Host 的主目录可以在别处：`ALPHAAVATAR_HOME`，或 `ENV_FILE` 指定的 `.env` 文件。而 verify.sh 自己执行的 `host locate`、`host stop` 都继承了这些设置。
2. `began` 在「是否有 Host 在运行」的检查之前就写下了。安装因为该主目录已有 Host 在运行而拒绝时，清理阶段仍会执行 `host stop`，把别人的 Host 停掉。
3. 用 `open` 打开的应用继承的是登录会话（launchd）的环境，不是这一步的环境。它启动的 Host 可能用的是另一个主目录，而不是 verify.sh 检查的那个。
4. 检查自己创建的、默认位置以外的主目录，清理时不会删除。另外，清理在应用可能还在用包内的运行时停止它的 Host 时，就删掉了应用包。修复前的测试运行中，就因此留下了两个 Host 进程，已按 PID 结束。

**修复。**
- 第一次安装（`begin`）：
  - 应用或它的 Application Support 已经存在，或者有 AlphaAvatar 应用进程在运行（`pgrep -x AlphaAvatar`），就拒绝开始。
  - 在创建之前，先把应用和 Application Support 记为本次所有。
  - 放好应用后，用安装的运行时，在继承的环境中执行 `host locate`，得到主目录和为它运行的 Host。
  - 有 Host 在为它运行，或者主目录已经存在，就拒绝开始；这两项都通过后，才把主目录记为本次所有。
  - 摘要写明哪些内容属于本次。
- 之后的每个 CLI 调用都固定 `ALPHAAVATAR_HOME=<该主目录>`。应用用 `open --env ALPHAAVATAR_HOME=<该主目录>` 打开，因此应用、它的 Host 和检查用的是同一个主目录。每次打开后，把看到的 Host 进程 ID 记下来。
- 清理（`clean`）只处理记下的内容：
  - 本次安装的应用正在运行时，退出它，并等它结束。
  - 只停止为本次创建的主目录运行的 Host。
  - 之后如果应用或任何记下的 Host 进程仍在运行，就失败，并且什么都不删。
  - 都已结束后，再删除应用、Application Support 和主目录（路径必须是绝对路径，且不是 `$HOME`），最后清空状态。
- `put` 用 `bundle_info.py check` 代替 PlistBuddy，按 manifest 核对构建号、版本和 Bundle ID。这比原来只核对构建号更严，测试也因此能在 Linux 上运行。

**测试**（新增 `avatar-host/tests/packaging/test_macos_verify.py`，6 项，约 33 秒）。

替身：
- `ditto`、`shasum`、`osascript`；
- `open`：照 LaunchServices 的方式，从 `/` 启动，只用会话环境加上 `--env` 给出的值，不继承调用方的环境；
- 应用：运行时是本仓库的 Python，打开后启动真实的 Host，或者使用已在运行的 Host，然后像 App 窗口一样保存记录。它有两种出错方式：保存了另一台 Host，或者崩溃时留下自己的 Host。

Host 都是真实进程。用例：
- 自定义主目录中已有 Host（分别由 `ALPHAAVATAR_HOME` 和 `ENV_FILE` 指定）：安装拒绝，清理成功；对方的 Host 仍在运行（PID 和 host_id 不变），主目录和数据都在；`$HOME` 下没有留下文件，状态为空。
- 验证中途失败（App 保存了另一台 Host；应用分别正常退出、崩溃并留下 Host）：清理后，应用、记录和主目录都已删除，本次的进程都已结束。
- 正常完成（平台默认的主目录；`ENV_FILE` 指定的主目录）：安装和打开都通过，摘要写明使用的主目录；清理后什么都不留。

**修复前**（2443b44c 的 verify.sh，只把 PlistBuddy 那一行换成 plistlib，以便在 Linux 上运行，其余不变）：6 项全部失败。
- 已有 Host：清理之后对方的 Host 不见了，被旧的清理停掉了。这正是缺陷本身。
- 中途失败的两项和正常完成的 `ENV_FILE` 一项：报「the application did not start the management service」。应用打开时没有拿到主目录，它的 Host 在平台默认目录，而 verify.sh 看的是继承的那个。
- 正常完成的平台默认目录一项：Host 的主目录留了下来。Linux 上它是 `~/.local/share/alphaavatar`，不是 Application Support；macOS 上默认主目录就是 Application Support，所以这一项在 macOS 上对应的是「自定义主目录没有删除」，不是默认目录。

**变异**：8 项中 7 项被拦下，失败原因都与所改的内容一致。
- 清理按继承的环境停 Host：对方的 Host 被停。
- 先记主目录、后做检查：对方的 Host 被停。
- 去掉对正在运行的 Host 的检查：拒绝的原因不对。
- 打开时不给主目录：应用的 Host 不在找到的主目录中。
- 清理不删主目录：主目录留了下来。
- 清理时不退出应用：报「still running」。
- 清理时不停 Host：应用崩溃留下的 Host 仍在运行，报「still running」。

没有拦下的一项：同时去掉「等应用结束」和「应用仍在运行」两项检查。这些用例里清理自己会停掉 Host，结果相同；「应用仍在运行」的检查已由「清理时不退出应用」那项变异覆盖。

**我在这一轮的问题。**
- 替身应用经 shell 函数启动 Host，记下的 PID 是子 shell 的，所以「不留进程」的断言和测试结束时的清理看的都不是 Host 本身。已改为直接启动，记下的就是 Host 的 PID。
- 断言先比对措辞，修复前的运行在措辞处就停下了，看不到行为本身。已改为先断言行为、最后再比对措辞，并重新得到修复前的结果。
- 修复前的运行和变异检查同时进行时，前者的替身应用触发了后者的 `pgrep -x AlphaAvatar`，那 5 项变异「被拦下」的原因不对。已在没有其他运行时单独重跑，上面记的是重跑的结果。
- 临时克隆中，测试数据和脚本写的 `releases.json` 用了同一个路径，脚本写入时截断了测试数据。已把 `RUNNER_TEMP` 换到单独的目录。

**其他验证（本地）。**
- 离线全量测试首次运行即全部通过：1843 项（1832 项加本轮新增的 11 项），用时 791.18 秒；没有留下 Host 进程；除本日志外，checkout 没有变化（日志是运行期间我自己改的）。
- ruff check（996 个文件）、ruff format、`uv lock --check`、check_workspace、`git diff --check` 都通过；`bash -n` 和 shellcheck 检查 verify.sh 通过；actionlint 只报告 `ios-app.yml` 中原有的 SC2024。
- check_docs：108 份，0 问题。
- 文档站从克隆构建：站点测试 76 项通过，check-export 的 858 个地址都可达；新段落在中英两版 Roadmap 和 CONTRIBUTING 中都已生成；alphaavatar-docs 的目录没有改动。

**尚未执行的平台验证。**
- 这里没有 Mac，verify.sh 的改动都没有在 macOS 上运行过：`open --env`（macOS 的 `open` 手册列有这个选项，只作用于新启动的应用；verify.sh 每次打开之前都先确认应用已经退出）、按进程名的 `pgrep -x`、osascript，以及代替 PlistBuddy 的 `bundle_info.py check`。这次改动在 `packaging/macos/**` 之下，下一次提交会触发 GitHub 上的 macOS bundle 检查；前提是分配到 runner。
- 从更早的 macOS 版本升级：还没有任何版本带 macOS 包，`previous` 作业的查询只用替身运行过。
- iOS 没有改动。

**延期到发布准备的事项（都未解决，不算完成）。**
1. 仓库是公开的，而发布用 Mac 是自托管 runner：来自 fork 的拉取请求可以在自己的工作流里写上 `alphaavatar-release` 等标签，让代码在那台 Mac 上运行。secrets 不会提供给 fork，但它可以在机器上留下东西，等到下一次发布时读取证书。首次使用发布用 Mac 发布之前必须处理。
2. 签名与公证凭据是仓库级 secrets，经 `secrets: inherit` 传下去，任何工作流都能读取，没有限定给发布使用。同样必须在那之前处理。
3. 记录的方案，暂不实施：由私有的发布仓库驱动发布用的 Mac，安装包仍上传到公开的 AlphaAvatar Releases。
4. iOS 的凭据预检和发布流程的其余收尾，放到发布准备阶段。
5. 发布用 Mac、它的 runner、各项 secrets 和正式 Bundle ID（两个平台的开发用 ID 前缀不同：macOS 为 `ai.alphaavatar.app.dev`，iOS 为 `io.alphaavatar.app.dev`），都在发布准备时配置。这一轮不向用户索取任何证书或密钥。

**Roadmap。**
- CFG-05 保持 in-progress。它的说明补上了 2443b44c 的 CI，以及本轮未提交的修复；这些都不算配置迁移和事务恢复的进展。
- v0.7.0 工作顺序的第 8 步改为用户定的顺序：开发和自动验证 → 发布准备和各平台候选安装包 → 各平台在真实设备上的完整人工核验 → 正式发布。
- 第 8 步之后加了一段，列出发布前必须处理的上面两项问题和那个暂不实施的方案。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布。用户推送后，按那个提交自己的 SHA 核对 CI；分配不到 runner 的检查记为未执行。upgrade 单元 2 要等复审通过、对应的 CI 通过之后。

### 18.22 b443c1d6 复审：verify.sh 清理漏掉未记下的 Host（2026-12-24）

基线是 b443c1d6（用户提交并推送的 §18.21，即 origin/dev/v0.7.0），开始时工作区干净。复审结论：历史 macOS Release 查询的 P2 通过，关闭；剩下 `packaging/macos/verify.sh` 中 `clean()` 的一个 P2。范围只限这一项：最小修复，不增加新的管理框架。核对 b443c1d6 的 CI 时又发现，Quality 因测试在 checkout 中写入字节码而失败，原因在 b443c1d6 新增的测试中；这是必要的 CI 收尾，一并修复（只改测试），在下面单独记录。改动留在工作区，停在 review；upgrade 单元 2 不开始。发布仓库、secrets、Environment、签名公证和 Mac runner 的配置继续延期（§18.21 的延期事项不变）。

**b443c1d6 的实际 CI**（各 run 都是第 1 次尝试，没有重跑）

| 工作流 | run | 结果 |
| --- | --- | --- |
| Docs site | 51543782385 | 通过 |
| Linux package | 51543782020 | 通过 |
| Quality | 51543781908 | **失败**，是真实失败。lint、build、app 三个作业通过；install 作业中，离线测试 1843 项全部通过（995.10 秒，16:35；进度摘要「Ended tests: 1843; last event at 995.2 s: session ended」）。但测试步骤最后比较测试前后的 `git status --porcelain --ignored`，多出 48 个 `__pycache__` 目录，`diff` 以 1 退出，步骤因此失败。原因见下文「Quality 失败」 |
| macOS bundle | 51543781865 | **未执行**。run 的结论显示为 failure，但唯一的作业从未分配到 runner：08:16:47 排队，08:31:48 被取消，0 个步骤，runner 为空；注释与 2443b44c 那次相同（「The job was not acquired by Runner of type hosted even after multiple attempts」「Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times」）。不是代码失败，也不能算通过；b443c1d6 的 verify.sh 因此仍没有在 macOS 上运行过 |
| macOS native、iOS App | — | 没有触发：b443c1d6 改动的文件不在它们的路径过滤之内。不算通过，也不能用 2443b44c 的结果代替 |

**问题。** 打开流程可能在应用已经启动、`opened()` 还没把 Host 的 PID 写进状态文件 `hosts` 时被中断（例如作业被取消，随后 `if: always()` 的清理步骤运行）。如果应用随后崩溃并留下它的 Host，旧的 `clean()` 虽然能通过 `host locate` 发现这个 Host，但 `cli stop || true` 忽略了停止失败，等待 30 秒结束后也不要求它必须已经退出。最后的检查只看 `hosts` 中记下的 PID，于是会删掉仍在运行的 Host 所用的应用和主目录，并以 0 退出。另外，`host locate` 本身失败时，`running` 的输出为空，被当作「没有 Host」，同样会删除。复审已用原脚本和隔离的替身进程复现：PID 未记下且停止失败时返回 0、删除文件、进程仍在；同一 PID 已记下时返回 1、保留文件。那只是脚本控制流的复现，不是 macOS 真机验证。

**修复**（只改 `clean()` 中停止 Host 的一段，以及文件开头对 clean 的说明）。
- 条件由「应用的可执行文件在」改为「本次拥有主目录，且主目录存在」。Host 的运行文件在主目录中，主目录不存在时不可能有 Host 为它运行。
- 用 `cli locate` 读出为本次主目录运行的 Host 的 PID。读不出（命令失败或输出无法解析）时，报「whether a Host runs for … could not be read, so nothing was removed」，以非零退出，什么都不删，状态保留。
- 发现的 PID 先追加到状态文件 `hosts`，与 `opened()` 记下的放在一起，再执行 `cli stop`；之后等待这个 PID 结束（最多 150 × 0.2 秒）。
- 原有的最后检查不变：应用仍在运行，或 `hosts` 中任何 PID 仍在运行，就以非零退出、什么都不删。因为发现的 PID 已在 `hosts` 中，停止失败或等待耗尽都会落到这里；状态文件（包括新记下的 PID）保留，之后可以再次执行 clean。
- 边界不变：只停止为本次创建的主目录运行的 Host，不碰其他 Host；只删除记为本次所有的路径。
- CONTRIBUTING 中英两版补了一句：本次的进程仍在运行或无法确认时，应用、Application Support 和主目录都不删除并给出警告；这些内容删除之前，下一次运行会拒绝开始（发布工作流最后的清理步骤失败时只给警告）。

**测试**（`avatar-host/tests/packaging/test_macos_verify.py`，新增 3 项，共 9 项）。
- 运行时替身增加 `STAND_IN_REFUSE=命令`：该 Host 命令以 1 退出，模拟运行时无法执行它。只在清理那次调用的环境中设置，应用和它的 Host 不受影响。
- `cut_short`：安装之后，按 `opened()` 的方式（`open --env ALPHAAVATAR_HOME=…`）打开应用，等它的 Host 运行、App 记录写好，然后让应用崩溃并留下 Host。此时 `hosts` 不存在，Host 的 PID 没有记在任何地方。这与「打开被中断后应用崩溃」得到的状态相同；用直接构造代替真正中断 verify.sh，避免依赖时机。
- 未记下 PID、停止成功：清理以 0 退出，Host 已结束，没有残留进程，应用、记录和主目录都已删除，状态为空。
- 未记下 PID、无法确认结束（参数化）：
  - `stop`：`host stop` 被拒绝，等待耗尽；
  - `locate`：`host locate` 被拒绝，无法读出是否有 Host。

  断言：清理以非零退出；Host 仍在运行，仍是同一个 PID；`$HOME` 下的文件与清理前完全相同，主目录还在；状态文件逐项保留（`stop` 时 `hosts` 中记下了发现的 PID）。之后不加拒绝再执行一次 clean：以 0 退出，Host 已停止，全部删除，状态为空。最后才比对报错措辞。
- 「等待耗尽」用替身 `sleep`（立即返回）模拟：clean 的等待按次数计，不按时间计，所以不用真的等 30 秒。这个替身只放在被拒绝那次清理的 PATH 中。
- 原有 6 项（已有 Host 不受影响、中途失败、正常完成）不变，继续通过。

**修复前**（b443c1d6 的 `packaging/macos` 目录原样，同样的测试）：2 项失败，7 项通过。
- `stop`：旧的 clean 以 0 退出，输出「Removed …, this run's」，删除了应用、Application Support 和主目录，而 Host 仍在运行。这正是复审指出的缺陷。
- `locate`：旧的 clean 把读不出当作没有 Host，同样以 0 退出并删除。
- 通过的 7 项包括「未记下 PID、停止成功」：旧代码在 `cli stop` 成功时同样能清理干净。这一项用来防止修复后过度拒绝，不用来证明缺陷。
- 修复前运行结束后，测试夹具按 PID 结束了留下的 Host，没有残留进程。

**变异**（在副本中改，单独运行指定的测试）：5 项全部被拦下，失败原因都与所改的内容一致。
- 不把发现的 PID 记入 `hosts`：`stop` 一项中旧行为重现，以 0 退出。
- 读不出时当作没有 Host（`|| pid=""`）：`locate` 一项以 0 退出。
- 最后检查失败时先删掉状态文件：`stop` 一项中状态为空。
- 清理按继承的环境停 Host（§18.21 的 V1，按新代码重写）：已有 Host 的用例中对方的 Host 被停掉。
- 清理时不停 Host（§18.21 的 V7，按新代码重写）：「中途失败、应用崩溃留下 Host」和「未记下 PID、停止成功」两项都报「still running」。

#### Quality 失败：测试在 checkout 中写入字节码

**原因。** 多出的 `__pycache__` 都在 Host CLI 会导入的模块下（`avatar-host/alphaavatar/host/` 下的 cli、configs、log、service/management、tools、workspace 等）。b443c1d6 新增的 `test_macos_verify.py` 用 `sys.executable -I -m alphaavatar.host.main host …` 运行 Host，运行时替身也是用 `-I` 执行 Python（verify.sh 本身就以 `-I` 调用运行时）。`-I` 会忽略包括 `PYTHONDONTWRITEBYTECODE` 在内的所有 `PYTHON*` 环境变量，而工作区以可编辑方式安装，于是字节码写进了源码目录。2443b44c 的 Quality 没有这个问题，因为当时还没有这个测试文件。

**证据。** 在临时克隆中按 Quality 的方式核对：克隆、`uv sync --all-packages --locked`，记录 `git status --porcelain --ignored`，在 `PYTHONDONTWRITEBYTECODE=1` 下运行 b443c1d6 新增或改动的两个测试文件（`test_macos_verify.py`、`test_ci_workflows.py`），再记录一次并比较。
- b443c1d6 原样：45 项通过，checkout 多出 55 个 `__pycache__`（avatar-host 48 个，avatar-agents 5 个，avatar-core 2 个），没有其他文件。CI 中只多出 48 个，其余在测试之前就已由导入检查步骤生成。
- 加上本轮改动（最终版测试文件）：连续三次各 48 项通过（86.89 秒、85.83 秒；第三次所有 CPU 都被占满，148.64 秒），每次之后 checkout 都与测试前相同，源码目录中没有 `__pycache__`。

**修复**（只改测试，不改 verify.sh）。测试直接调用的 Host 命令加 `-B`；运行时替身执行 Python 时加 `-B`，经 verify.sh、替身应用和它启动的 Host 的调用都由它进入。`-B` 不受 `-I` 影响。生产脚本不为测试增加任何参数。代价：没有字节码缓存，每次启动 Python 都要编译模块，`test_macos_verify.py` 在干净的克隆中约 80 秒（有缓存时约 45 秒）。据此估计 CI 中会多出约 35 秒，尚未在 CI 中实测。

**由此暴露的测试竞态。** 修复后的克隆第一次运行时（当时文档站构建在并行），48 项中 1 项失败：`test_a_host_running_for_the_home_chosen_here_is_refused_and_keeps_running[ALPHAAVATAR_HOME]`，失败在调用 verify.sh 之前（临时目录中没有状态目录和摘要）。原因：`host locate` 用 `running_host(paths, wait=0)`，Host 已拿到锁、还没写出运行文件时，它抛出 `HostUnavailable`，命令以 1 退出，报「The Host does not answer: A Host holds this home's lock but names no socket」；测试等待对方 Host 启动时用的 `located()` 带 `check=True`，正好在这个窗口调用就失败。这个竞态在 b443c1d6 的测试中已经存在；`-B` 使每次启动变慢、窗口变宽，才暴露出来。
- 证据：Host 刚创建锁文件就用 SIGSTOP 暂停它，再执行 `host locate`，5 轮都以 1 退出、报上面那句；同样暂停时，旧的等待方式（`located()`）抛出 `CalledProcessError`，新的 `came_up()` 一直等到 Host 继续，3.3 秒后返回的正是对方的 PID。
- 修复（只改测试）：新增 `came_up()`，等待某个主目录的 Host 起来；`locate` 失败且报的正是「holds this home's lock but names no socket」时再问一次，其他失败照常报出。对方 Host 的等待和 `cut_short` 都改用它。
- verify.sh 不需要为此修改：`opened()` 的等待把读不出当作还没起来；修复后的 `clean()` 在这个窗口读不出时以非零退出、什么都不删，可以重试，是安全的方向。
- 只报告、不修改：`host locate` 的文档字符串写着「Exits 0 either way」，而 Host 启动的这个窗口中它以 1 退出。macOS 应用也调用它：`Service.swift` 的 `locate()` 在非零退出时抛出 `TransportError.malformed`；它的调用方如何对待这个窗口，本轮没有核查。是否改 CLI 或它的说明，由用户决定。

**我在这一轮的问题。** 上一轮（§18.21）我写「除本日志外，checkout 没有变化」，依据的是 `git status --short`，它不显示被忽略的文件，所以没有发现这些字节码。本地 checkout 中现在有 55 个这样的 `__pycache__` 目录，是生成的缓存、已被忽略；我没有删除它们，是否清理由用户决定。之后核对 checkout 改用 `git status --porcelain --ignored`，与 Quality 一致。

第一次在修复后的克隆中运行时，我只保留了 pytest 的最后一行输出，失败的是哪一项，是从 pytest 保留的失败用例临时目录中找出的；之后的运行都保留了完整输出。

第一次取修复前证据时，只把旧的 verify.sh 单独放进临时目录，没有放它旁边的 `bundle_info.py`，所有用例都在安装时失败。这是我的测试布置错误，不是修复前的行为；已改为取 b443c1d6 的整个 `packaging/macos`，上面记的是重跑的结果。

**其他验证（本地）。**
- `avatar-host/tests/packaging` 全部（最终版）：69 项通过，用时 54.21 秒。修复前证据和变异都用最终版测试文件重跑过，结果与上面相同（修复前 2 项失败、7 项通过；变异 5 项全部被拦下）。没有留下 Host 进程。checkout 中是否留下字节码，在本地看不出（checkout 中已有之前留下的 `__pycache__`），改在克隆中核对，见「Quality 失败」。
- ruff check、ruff format、`uv lock --check`、check_workspace、`git diff --check` 都通过；shellcheck 和 `bash -n` 检查 verify.sh 通过。
- check_docs：108 份，0 问题。文档站从克隆构建：站点测试 76 项通过，check-export 的 858 个地址都可达；中英两版 Roadmap 和 CONTRIBUTING 的新文字都已生成；alphaavatar-docs 的目录没有改动。

**尚未执行的平台验证。**
- 这里没有 Mac。修复只用 Linux 上的替身检查了脚本控制流，不代表 macOS 通过；verify.sh 至今没有在 macOS 上运行过（2443b44c 和 b443c1d6 的 macOS bundle 都没有分配到 runner）。这次改动在 `packaging/macos/**` 之下，下一次提交会再次触发 macOS bundle；前提是分配到 runner。
- 修复依赖 `kill -0` 判断同一用户的进程是否已经结束，并依赖孤儿进程由系统回收（macOS 上是 launchd）。这些在 Linux 上成立，在 Mac 上没有实际验证。

**Roadmap。** CFG-05 保持 in-progress。说明改为：§18.21 的修复已提交为 b443c1d6，以及它的实际 CI（Docs site 和 Linux 包通过；Quality 的测试都通过，但因字节码失败；macOS bundle 没有分配到 runner）；复审发现的清理问题和字节码问题已修复、尚未提交（本节）。未完成：这些修复的复审，以及包含它们的提交 CI 通过；单元 2 尚未开始。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布。用户推送后，按那个提交自己的 SHA 核对 CI；运行中、排队和分配不到 runner 的都如实记录。复审和对应的必要 CI 通过后，继续 upgrade 单元 2。

### 18.23 2a71693c 的收尾：`host locate` 的说明、证据与清理、CI（2026-12-24）

基线是 2a71693c（用户提交并推送的 §18.22，即 origin/dev/v0.7.0）。复审通过，清理的 P2 关闭。用户的要求：修正 `host locate` 的说明（不改返回码、重试逻辑和运行时契约）；先保留证据，再清理本轮遗留；按 2a71693c 的完整 SHA 核对 CI；收尾完成、必要 CI 通过后直接开始 upgrade 单元 2。改动留在工作区，停在 review。

**`host locate` 的说明。** 只改说明：`commands/host.py` 中 `locate()` 的文档字符串，以及 `docs/cli/host.md`、`host-zh.md` 的那一段。现在写明：
- 能确定是否有 Host 为该主目录运行时，以 0 退出并输出 JSON；
- 有 Host 持有该主目录的锁、但运行文件暂时读不到有效内容时，不输出 JSON，在标准错误中说明，以 1 退出；
- 这种情况出现在 Host 启动或停止期间，不表示没有 Host，调用方应稍后再试。

依据：`running_host(paths, wait=0)` 在持锁而无有效运行文件时抛出 `HostUnavailable`，CLI 的入口把它报为「The Host does not answer: …」并返回 `NO_HOST`（1）。启动时 Host 先拿锁、后写运行文件；停止时（`service.py` 的 `_close`）先删运行文件、最后才释放锁，所以两个阶段都有这个窗口。CLI 的帮助文字没有改：它没有说退出码，改了还要重新录制 CLI 面板。

**证据。** 放在仓库外的 `/home/ecs-user/alphaavatar-ci-evidence/2026-12-24-verify-clean/`（776 KB，只有日志、脚本、差异和说明，不含克隆、虚拟环境或凭据），目录中的 README 逐项说明。主要内容：
- b443c1d6 和 2a71693c 各 run 的记录，以及 Quality、macOS bundle 作业的完整日志；
- 修复前（b443c1d6 的 verify.sh）的两次完整运行；
- 变异的脚本，每项变异的差异和每次运行的完整输出（本轮为保存完整日志又跑了一轮，结论不变）；
- 字节码问题：在 b443c1d6 和修复后的克隆中各重跑一次完整输出（前者新增 55 个 `__pycache__`，后者 checkout 不变）；
- `host locate` 启动窗口的复现脚本和输出；
- 本节下面那个不稳定测试的证据。

两处无法补全，如实说明：
- 修复后克隆的第一次运行（1 项失败）当时只保留了最后一行。
- 它的 pytest 临时目录之后被轮换删除，内容只在 §18.22 的文字记录中。

**清理。**
- **checkout 中的 `__pycache__`：** 共 56 个目录、191 个文件，逐个确认是生成的缓存：都被 git 忽略且没有被跟踪；里面只有 `*.cpython-313.pyc`，每个都在上一级有同名的 `.py`。
  - 其中 55 个就是克隆中复现出的那 55 个（测试经 `-I` 写入）。
  - 多出的 1 个是 `scripts/docs/__pycache__/cli_preview.cpython-313.pyc`，08:47:52 UTC 由我运行 `check_docs.py` 时写入：那次没有设 `PYTHONDONTWRITEBYTECODE`，也没有加 `-B`。之后运行它都加了 `-B`。
  - 这 56 个按逐个列出的绝对路径删除，之后 checkout 中为 0。
- **scratchpad：**
  - 删除 `scratchpad/bytecode`：两个核对用的克隆、它们的虚拟环境、竞态实验的临时主目录，以及已复制进证据目录的结果文件。克隆中的 b443c1d6 一份 8.9 GB。
  - 本轮其余遗留也按绝对路径删除：pytest 保留的失败用例目录 pytest-583 至 585（保存完整日志那轮变异留下的，含测试 Host 的主目录）、修复前取证用的副本、变异副本、竞态实验目录。
- **保留：** 更早日期的 pytest 目录（不是本轮的）、文档站构建用的 `siteclone`、真实的应用主目录 `~/.local/share/alphaavatar` 和其他仓库都没有动。
- **进程：** 清理之后没有本轮遗留的进程。`pgrep` 匹配到的是另一个项目（AlphaAvatar-distill）的进程，与本轮无关，没有动。

**2a71693c 的实际 CI**（各 run 都是第 1 次尝试，没有重跑）

| 工作流 | run | 结果 |
| --- | --- | --- |
| Docs site | 51555719933 | 通过 |
| Linux package | 51555719065 | 通过 |
| macOS bundle | 51555719227 | **通过**。这次分配到了 GitHub 托管的 macOS runner（macOS 15.8.3 arm64，Swift 6.1.2），09:33:44–09:37:06 UTC。verify.sh 第一次在 macOS 上实际运行：install（摘要与 manifest 核对、自检）、realhost（RealHostTests 2 项通过）、open（打开、App 自行连接、退出、再打开）、clean 都通过。clean 输出两次「Removed …/Application Support/AlphaAvatar」：macOS 上 Host 的默认主目录就是 Application Support，状态中的 support 和 home 是同一路径，第二次删除不起作用；只是观察，没有修改。这仍是托管 runner，不是发布用的 Mac |
| Quality | 51555719014 | **失败**。lint、build、app 通过；install 作业的离线测试 1 项失败、1845 项通过（1062.88 秒）。测试失败后步骤即退出，**测试前后 checkout 的比较没有执行**，所以 §18.22 的字节码修复在 CI 中尚未得到验证 |
| macOS native、iOS App | — | 没有触发：2a71693c 改动的文件不在它们的路径过滤之内，不算通过 |

**Quality 的失败：一个测试的竞态。**
- **失败的测试：** `avatar-host/tests/execution/test_transcription_order.py::test_transcripts_that_end_out_of_order_reach_the_turn_and_the_model_in_speech_order`。它与 2a71693c 的改动无关，在 2443b44c 和 b443c1d6 的 Quality 中都通过过。
- **原因：** 两段语音的转写任务进入同一个先进先出队列，由几个并发的消费者取出，各自经 httpx 建立连接后发出，产品不保证第一段的请求先到达服务端。测试却在「第二段已有回答」的那一刻断言第一段已经到达（`transcriber.arrived[1].is_set()`）。CI 的 runner 上第二段的请求先到达并被回答，断言失败。
- **证据：**
  - 本地在所有 CPU 被占满时运行 40 次都通过，没有重现。
  - 让第一段请求晚 1 秒到达替身服务（临时测试，跑完即删除）：修复前的写法以与 CI 相同的断言失败，修复后的写法通过。
- **修复（只改测试）：** 先等到「第一段已到达」且「第二段已回答」两个条件同时成立，再断言第一段仍未回答。要证明的内容不变：两段请求都已发出，后一段先结束，前一段被挡住、尚未回答。
- **变异：** 把 openai_segment 的请求消费者改为 1 个（一次只转写一段），修复后的测试失败（「the first never arrived or the second was never answered」），仍能发现缺少并发。第一次做这项变异时，我的替换脚本没有找到要改的那一行，什么都没改、测试照常通过，这次不计；改为精确替换后重做，得到上面的结果。
- 这项修复属于新的测试代码改动，需要复审。

**其他验证（本地）。**
- 修改的测试、`cli/test_host.py` 和 `avatar-host/tests/packaging`：80 项通过。
- ruff check、ruff format、`git diff --check` 都通过；check_docs 108 份，0 问题。
- 文档站从克隆构建：76 项站点测试通过，858 个地址都可达；`host locate` 的新说明在中英两版页面中都已生成。
- 之后 checkout 中仍没有 `__pycache__`。

**单元 2 没有开始。** 用户的条件是「收尾完成、对应必要 CI 通过后」。2a71693c 的 Quality 没有通过，修复需要复审，而且下一次提交前工作区里不应混入一半的单元 2，所以停在这里。为单元 2 做的准备（只读，没有改代码）：
- 在新的 bwrap 沙箱（`upg/u2v069`）中安装 v0.6.9 正式版，用它自己的 `config init` 生成未经改写的默认配置。§18.16 用的 `configs-069` 是改写过的，不能代表原配置。
- 用当前代码校验这份原配置，并逐步排除，得到全部被拒绝的字段：
  - voice 的全部平铺字段（含 STT 的 `delay`）；
  - `status.enabled`、`tools.mcp.enabled`；
  - `router.init_config.audio_activity.enabled`、`memory.init_config.retrieval.enabled`。

  改掉这些之后能通过；打开 RAG、DeepResearch、MCP 后也能通过（`rag.init_config.doc_parser` 仍然有效）。
- 在 v0.6.9 沙箱中用它自己的 Python 导出 `AvatarConfig`、`HostConfig` 全部字段的路径和默认值，与当前代码比较。默认值改变的有：
  - voice 三个 `plugin`（`None` 改为默认开启）；
  - `vision.enabled`（false 改为 true）、`vision.input_mode`（text 改为 vlm）；
  - `memory.maximum_memory_num`（10 改为 28）；
  - `avatar.name`、`avatar.introduction`；
  - memory、persona、MCP 的 `vdb_config` 从自由的字典改为有结构的模型。

  Host 部分没有删除的字段。
- 需要注意的语义：
  - v0.6.9 的 MCP 是 `enabled: false` 加 `plugin: default`。只删除 `enabled` 会把 MCP 打开，迁移必须把 `false` 改写为 `plugin: null`。
  - router 和 memory 的这两个开关已不能关闭，值为 `false` 时要指名报出，不能替用户决定。
  - 这些都留到单元 2 按所属模块声明。

**我在这一轮的问题。**
- 不稳定测试的变异第一次没有生效（见上）。
- 保存证据时 pytest-572 已被轮换删除，修复后克隆那次失败的现场没有保住。

**Roadmap。** CFG-05 保持 in-progress，说明补上 2a71693c 的实际 CI 和本轮未提交的两处修复；单元 2 尚未开始。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布。用户推送后，按那个提交的 SHA 核对 CI：Quality 要测试通过，也要通过 checkout 未变化的比较。本轮改了 `commands/host.py`，下一次提交会触发 macOS bundle 和 iOS App。通过之后开始单元 2。

### 18.24 upgrade 单元 2（调整后）：配置兼容性检查与修复指引（2026-12-24）

基线是 94fad4f7（用户提交并推送的 §18.23，即 origin/dev/v0.7.0）。用户的要求：先核对 94fad4f7 的 CI，通过后按调整后的方案完成单元 2，完成实现和验证后停在 review；改动留在工作区，不暂存、提交、推送、打标签或发布；发布仓库、secrets、签名公证和 Mac runner 继续延期。

**收尾项的核实（§18.23 已完成，只核实，未重复执行）。** `host locate` 的说明已随 94fad4f7 提交；证据目录 `/home/ecs-user/alphaavatar-ci-evidence/2026-12-24-verify-clean/` 仍在；checkout 中没有 `__pycache__`，两个核对用的克隆已删除。

**94fad4f7 的实际 CI**（各 run 都是第 1 次尝试，没有重跑）

| 工作流 | run | 结果 |
| --- | --- | --- |
| Docs site | 51561959257 | 通过 |
| Linux package | 51561958254 | 通过 |
| Quality | 51561958271 | 通过：1846 项全部通过（1030.76 秒，17:10），测试步骤最后的 checkout 比较这次执行到了，没有差异；lint、build、app 都通过 |
| macOS bundle | 51561958273 | **未执行**：作业没有分配到 runner（10:05:55 排队，10:20:57 取消，0 个步骤；「The job was not acquired by Runner of type hosted even after multiple attempts」） |
| iOS App | 51561958343 | **未执行**：同上，0 个步骤 |

必要的 CI（Quality、Linux package、Docs site）通过，按门槛进入单元 2。

**方案调整（用户 2026-12-24 的决定，替代 §18.17 所记的单元 2 方案）。** 原方案是由各配置模块、插件和具体实现声明迁移函数，升级时在候选副本中自动改写配置，再在配置写锁下提交，按事务 ID 保留原件并在中断后恢复。用户改为：保留目标版本交接（单元 1 的规划、安装、校验、切换、安装锁、stage、事务记录和失败恢复都不变），不做自动配置迁移；由目标版本按自己当前的 schema 检查配置，把问题定位到实际出错的文件和字段，给出修复指引，由用户或 agent 修改配置后用现有入口继续。原因（用户所述）：优先完成 v0.7.0，不为各模块增加历史配置迁移的负担。因此本单元没有实现：各模块的历史迁移函数、旧字段映射、配置版本计数、自动移动/重命名/删除字段、用新模板重新渲染用户文件，以及为自动改写配置而设的备份、提交和恢复框架。§18.23 记下的 v0.6.9 字段差异只作为历史记录保留，没有据此写任何迁移。

**实现。**
- **按实际来源定位（通用，Host 的 configs）**：新模块 `configs/origins.py`，数据类型 `configs/schemas/origin.py`。一个出错设置的位置（如 `memory.init_config.retrieval.enabled`）按加载时的组合方式对应到文件：bundle 的 `profiles` 为该 section 放了 profile 时，是那个 profile 文件，键为 section 之后的部分；否则是 bundle 文件本身；由覆盖项（`KEY=VALUE`）设置的，不在任何文件中。再用 YAML 的节点位置找到键所在的行（含合并键），键没有写出时给出最近一个已写出的键的行（`written` 为 false）。引用同一 profile 的所有 bundle 一并列出。所属部分取 schema 中该 section 的 title，没有 title 时用 section 名。只读取键、名称和行号，不读取任何值。
- **原因用固定文字**：`problems.py` 按校验错误的类型给出原因（`extra_forbidden` 为「is not a setting of this version」，`missing` 为「is required and not set」，类型、取值范围、格式等各有一句），不显示校验消息或值；只说明当前 schema 的结论，不推测字段应迁到哪里。
- **`describe_error` 增加两项**：`configuration`（是否是配置本身写的内容有问题；缺少安装的包 `MissingCapabilities` 不算）和 `origins`（每个出错设置的位置）。定位覆盖全部失败，不受诊断文字只列前 16 个字段的限制。
- **两处已有的定位缺陷**：插件在规划 runner 时自己校验 `init_config`，抛出的校验错误被包成 `RuntimeError`、位置不带 section（例如只有 `audio_activity.enabled`），后面的插件错误也被挡住；改为先做有定位的插件设置校验（`_provider_tasks`），再规划 runner。Host section 的校验错误位置缺少 `host.` 前缀（会话后端设置缺少 `host.rtc.init_config.`），在 `loader.py` 中补上。
- **`config check`**：失败且是配置问题时，在诊断之后按「部分 + 文件」列出要修复的设置：引用关系、引用它的 bundle、行号、键和原因；同一文件按行号排序。JSON 增加 `configuration` 和 `origins`。管理 API 的配置检查原样返回这份 JSON，Avatar 启动失败的 `failure.problems` 也是 `describe_error`，所以 App 能拿到同样的数据，契约类型（`dict[str, Any]`）不变。
- **setup 的 `--plan` 和 describe**：拒绝时输出 `describe_error` 的完整结构；所选实现本版本 setup 不提供时（`Unserved`，文字与原来逐字相同，录制的面板不变），定位到选择它的设置。
- **`ConfigurationRefused(SetupError)`**：`describe_bundle`、`check_environment` 和执行器的规划步骤遇到配置问题时抛出它，带着结构化描述；其他失败仍是 `SetupError`。setup 的交互输出不变。
- **执行器的结果**：默认 bundle 在规划（section 层）、describe（各部分自己的设置，parts 安装之后）或最终校验时被按配置拒绝，就停止：除目标 base 外回滚本次所做的一切，目标 base 保留（已准备），以 `PENDING`（3）结束。默认 bundle 全部通过后，在新环境中用 `config check --json` 逐个检查主目录中的其他 bundle：被按配置拒绝的不阻止切换，结果中列为 `repair`。
- **输出**：
  - 升级待完成：`WARN  Upgrade pending; <源> stays current`，说明目标已准备（路径）、拒绝的是哪个 bundle 的配置、文件所在的应用主目录，然后按文件列出，最后是「修复后运行同一条 install 或 upgrade 命令」和目标版本 `config init` 写到空目录的命令（只有 base 时，未安装的部分 `init_config` 为空，文字如实说明）。
  - 已更新、配置待修复：执行器在步骤后列出「Configuration to repair」，源版本最后一行为 `WARN  Updated to …; configuration to repair`，并给出每个 bundle 的 `config check` 命令；install.sh 最后一行为 `WARN  AlphaAvatar … installed; configuration to repair` 并列出 bundle。
  - 升级失败：不变（`FAIL  Upgrade failed`）。
- **交接契约修订号 2**：结果文档增加 `repair`，执行器的 `PENDING`（3）表示保留目标 base；源版本的 `upgrade.py` 和 install.sh（`PENDING=3`，由契约测试保证与 Python 端一致）都据此保留。修订号 1 的安装程序会在解包前拒绝修订号 2 的目标；目前没有带交接的正式版，修订号 1 只存在于开发构建中。
- **Memory section 不再静默忽略未知键**：真实验证 V3 中发现，`MemoryConfig` 没有 `extra="forbid"`，memory profile 顶层写错的键被悄悄丢掉、不报错，违背「正常配置加载仍然严格校验」。12 个 section 中只有它如此；修正后加了一项通用回归：Avatar 配置的每个 section 都拒绝自己没有的键。

**三种结果与用户的表述。**
- 「程序已更新，配置待修复」：默认 bundle 规划、安装、校验都通过并已切换，其他 bundle 的配置被拒绝；这些 bundle 在修复之前无法启动（`start`、`dev`、App 的启动都按原有的严格加载拒绝）。
- 「目标版本已准备，修复配置后继续升级」（升级待完成）：默认 bundle 的配置导致目标无法确定依赖、完成安装或必要验证；原安装保持可用、不变，应用主目录逐字节不变，目标 base 保留。修复后用同一条 `alphaavatar upgrade` 或 `install.sh` 继续，目标按实际内容重新规划和校验。
- 「升级失败」：下载、完整性、包、机器、安装或对已安装内容的校验失败；按单元 1 的机制清理或恢复。
- 没有为了显示成功而跳过检查、切成缺少能力的裸 base，或关闭用户配置的功能。

**App 的交互要求（记录，不实现）。** App 现有的页面不扩大；需要的数据已经能经现有接口拿到：配置检查（管理 API 的 config check 返回 `check.error.configuration`、`origins`）和 Avatar 启动失败（`failure.problems.origins`）。页面应能：
- 按部分和文件列出出错的设置：`part`、`file`（相对应用主目录，对应管理 API 配置文件的种类和名称）、`key`、`line`、`problem`、`reference` 及引用它的 `bundles`；
- 从每个文件直接进入对应的配置编辑（profile 或 bundle），保存后重新检查；
- 明确区分三种状态：「已更新，配置待修复」「升级待完成」「升级失败」，并给出继续升级或启动的入口；
- 不显示任何值。

这些页面尚未经过设计复审，也没有接入，不算本单元已完成。升级本身目前只由 CLI 和 install.sh 执行，管理 API 没有升级操作；升级的三种状态如何传给 App，需要另行设计。

**测试**（离线）。
- **新增**：
  - `avatar-host/tests/configs/test_origins.py`（8 项）：
    - bundle 自己的设置、被两个 bundle 引用的 profile、Host 的会话后端设置、插件自己的设置，都定位到实际文件、键和行，并列出引用关系；
    - 没写出的必填键定位到最近的键（`near line`）；
    - 覆盖项不在任何文件中；
    - 缺少安装的包不算配置问题；
    - 超过诊断文字上限（16 个）的失败也逐个定位；
    - 文本和 JSON 输出都不含值，文件逐字节不变。
  - `cli/test_upgrade.py`：
    - 默认 bundle 分别在规划、describe、最终校验三处被按配置拒绝，结果都是升级待完成：退出码 3，报告逐行核对，应用主目录逐字节不变，current 不变，除目标 base 外 prefix 不变，没有事务记录；修复后同一条命令完成升级，目标 base 是同一个（inode 相同）。
    - 另一个 bundle 被拒绝：照常切换，输出「Configuration to repair」和 `WARN  Updated to …; configuration to repair`；没有问题的 bundle 不列出。
  - `cli/test_setup.py`：`setup --plan` 的拒绝，无论是 section 中写了不存在的设置，还是选择了本版本 setup 不提供的实现，都标为配置问题，并定位到文件和行，文件不变。
  - `setup/test_install_script.py`：install.sh 交接后升级待完成，以 3 退出，保留目标 base；再次运行时复用它完成升级。
  - `avatar-agents/tests/test_avatar_config.py`：Avatar 配置的每个 section 都拒绝自己没有的键。
- **适配**：
  - 测试里写死的交接修订号改为由 `HANDOVER` 推出；契约测试同时核对 install.sh 的 `PENDING`。
  - `unserved` 改为按位置给出的字典。
  - 插件设置错误的位置改为带 section 前缀。这是本次修复的定位行为，旧的期望值编码的正是缺陷。
  - `config check --json` 多了两个键。
  - install.sh 测试读取 bash 输出时容忍 0xff：截断的脚本被 bash 报错时，会引用它内部表示文件结束的字节；install.sh 改动后，截断点正好落在 `[[ "$(sha` 中间。
- **替身构建**：增加按配置拒绝的开关：`UPGRADE_PLAN`、`UPGRADE_DESCRIBE`、`UPGRADE_CHECK` 设为 `repair`，或用 `UPGRADE_REPAIR=<bundle>` 只拒绝指定的 bundle。

**修复前证据**（独立克隆，生产代码换回 94fad4f7，新测试不变）。
- 25 项新测试中 14 项失败，11 项通过：
  - 通过的 11 项是本来就拒绝未知键的 section，作为保护用例；
  - 失败的是：`memory` 那一项（DID NOT RAISE，即 MemoryConfig 静默接受未知键）、定位测试（`describe_error` 没有 `configuration` 和 `origins`），以及 CLI 和 install.sh 的升级待完成测试（因导入 `PENDING` 失败）。
- 为了看到修复前的实际行为，又在克隆里把那两处导入换成字面值 3 再运行：三处按配置拒绝的情况都报 `FAIL  Upgrade failed`，以 1 退出；install.sh 同样如此。另一个 bundle 被拒绝时报 `OK  Upgraded`，没有修复清单。
- `setup --plan` 的新测试在修复前两项都失败（`KeyError: 'configuration'`）。

**变异**（同一克隆恢复为当前代码，每项单独运行指定的测试）：17 项全部被拦下。
- M1：先规划 runner、后校验插件设置；
- M2：Host 设置不加前缀；
- M3：只定位诊断文字列出的前 16 个字段；
- M4：配置永远不算出错；
- M5：profile 中的设置定位到 bundle；
- M6：覆盖项定位到文件；
- M7：没写出的键也标为已写出；
- M8：写成「<设置>: <原因>」；
- M9：describe 的配置拒绝当普通错误；
- M10：规划的配置拒绝当普通错误；
- M11：执行器回滚时删除已准备的目标；
- M12：源版本删除已准备的目标；
- M13：install.sh 删除已准备的目标；
- M14：不检查其他 bundle；
- M15：其他 bundle 被拒绝时阻止升级；
- M16：Memory 接受任意键；
- M17：setup 不提供的选择不算配置问题。

第一轮时我把 M4 的对应测试写成了「升级待完成[plan]」，结果没有被拦下：那项测试的替身直接输出写好的 `configuration: true`，不经过 `describe_error`，所以与 M4 无关。为此补上了 `setup --plan` 的测试，M4 改为对应它，被拦下。两轮的结果都保留在证据中。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据，可以联网）。
- **构建**：
  - A6 `0.6.9-94fad4f7c031-dirty.20261224111234`、B6 `0.6.9-94fad4f7c031-dirty.20261224111346`，均由工作树构建（`--max-glibc 2.32 --allow-dirty`），manifest 中 `handover: 2`；
  - B6 中 Host 和 Agents 的改动文件与工作区逐个相同，包旁的 install.sh 也相同；构建之后只改了执行器 `carry_out` 和 upgrade 命令 `_pending` 的文档字符串，没有行为改动；
  - v0.6.9 为 GitHub Release 的原样文件。
- **准备**：
  - v0.6.9 沙箱：v0.6.9 自己安装，`config init reference`、`config init second`，人脸关闭时用 v0.6.9 自己的 setup 安装（96 个包，PASS · 7 runners，没有 insightface），之后打开人脸；second 的 `profiles.memory` 指向 reference 的 memory profile（共用）。
  - A6 沙箱：同样的步骤，A6 自己的 setup 装了 216 个包（RAG 开，人脸关），PASS · 7 runners，之后打开人脸。
  - 每个场景从基础沙箱复制。

| 场景 | 运行 | 结果 |
| --- | --- | --- |
| V1 v0.6.9 原配置经 B6 的 install.sh | 第 1 轮 | 退出码 3，升级待完成：报出 33 项，按文件和行号排列：voice 31 项、`status.enabled`、`tools.mcp.enabled`。应用主目录逐字节不变，current 不变，只多了已准备的 B6。v0.6.9 自己的 `config check` 在这一轮前后输出相同（只缺人脸的包） |
| | 修复 1 | 按报告在原文上修改：voice 的三个子节各加 `init_config` 并把设置挪入（注释保留）；删除 `status.enabled`；MCP 的 `enabled: false` 改为 `plugin: null`（v0.6.9 中 MCP 是关闭的） |
| | 第 2 轮 | 退出码 3：B6 已准备，直接复用；装好各部分后，报出 `stt.init_config.delay`、router 的 `audio_activity.enabled` 和 Memory 的 `retrieval.enabled`，后者注明「profiles.memory of bundles reference, second」。状态没有任何变化（parts 环境已删除） |
| | 修复 2 | 删除 `delay`（openai_segment 不接受），以及两个值为 true 的开关（目标总是开启，行为不变） |
| | 第 3 轮 | 退出码 0：93 个包，PASS · 8 runners，补装了人脸（`persona[face]`、insightface）；second 的 voice、status、tools 列为待修复（33 项），最后一行 `WARN  AlphaAvatar 0.6.9 installed; configuration to repair`。这一轮运行本身没有改动应用主目录 |
| | 收尾 | 按报告修复 second 后，`config check second` 又报出它自己的 router（section 层通过后才检查插件层），修好后 `config check` 两个 bundle 都通过；Host 启动、`host status`、`host stop` 都成功；`doctor reference --no-metrics` 9 项通过、6 项跳过 |
| V2 兼容配置，A6 → B6，`alphaavatar upgrade` | — | 退出码 0：219 个包，PASS · 8 runners，补装人脸；应用主目录不变 |
| V3 阻止规划：memory（共用）和 vision 各一个当前没有的键 | 第 1 轮 | 退出码 3：Vision 第 13 行 `frame_budget`；Memory 第 45 行 `recall_depth`，注明 bundles reference、second。两个文件（含我写的注释）逐字节不变，current 不变，只多了已准备的 B6 |
| | 修复后 | 退出码 0：输出「is unpacked already」，复用同一个 B6，完成升级 |
| V4 第二段开始后断网（代理拒绝新连接） | 第 1 轮 | 退出码 1，`FAIL  Upgrade failed`：「Cannot get insightface-1.0.1…: URLError」。状态完全不变，本次解包的 B6 也已删除 |
| | 重试 | 退出码 0 |
| V5 第二段下载时对进程组发 SIGINT | 第 1 轮 | 退出码 130，`WARN  Interrupted`；状态完全不变 |
| | 重试 | 退出码 0 |
| V6 第二段下载时只杀执行器（SIGKILL） | 第 1 轮 | 父进程让 B6 恢复：「The unfinished upgrade … is rolled back」，然后 `FAIL … executor was ended by signal 9; what it left is recovered`，退出码 1；状态完全不变 |
| | 重试 | 退出码 0 |

- 每次运行前后都对比了 current、命令链接、prefix 的全部条目、计划，以及应用主目录中每个文件的摘要。所有运行，包括待完成、失败、取消和中断，都没有改动应用主目录。
- 成功的运行另有一个约 1 KB 的 `~/.cache` 日志：新环境校验时导入 huggingface_hub 所写，§18.16 已记录，不是模型权重。
- 用 B4、B5 做的探索性运行发现了三处，已在 A6、B6 之前修好，正式结果不含它们：同一文件内没有按行号排序；没有 title 的 section 名首字母小写；模板入口的说法不准确（只有 base、插件未安装时，`config init` 写出的 `init_config` 为空）。V3 的探索性运行（B5）只报出 Vision，Memory 的未知键被静默接受，由此发现了 MemoryConfig 的问题。

**其他验证（本地）。**
- ruff check、ruff format（999 个文件）、`uv lock --check`、工作区检查、版本检查、`git diff --check` 都通过。
- 管理协议导出未变（`fab2da925a7c3ae6`）。
- `bash -n` 通过，install.sh 的 shellcheck 警告与 94fad4f7 相同。
- check_docs：108 份，0 问题。
- 离线全量测试：1873 项全部通过（802.96 秒），即 94fad4f7 的 1846 项加本单元新增的 27 项。按 Quality 的方式比较测试前后的 `git status --porcelain --ignored`：唯一的差异是测试期间我自己编辑的 Roadmap 和日志，没有 `__pycache__`，没有测试留下的文件；没有遗留进程。
- 文档站从克隆构建：站点测试 76 项通过，check-export 的 858 个地址都可达；升级指南的新一节、CFG-05 的新标题和 `config check` 的示例在中英两版页面中都已生成；alphaavatar-docs 的目录没有改动。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-24-upgrade-unit2/`，包括：
- `ci/`：94fad4f7 的 run；
- `real/`：脚本、正式运行的完整输出、观察记录和前后状态，以及探索性运行；
- `prefix/`：修复前的完整输出；
- `mutations/`：脚本、每项变异的差异和每次运行的完整输出；
- `local/`。

**观察（只报告、不修改，由用户决定）。**
- provider 一族的模型（`ProviderTaskConfig`、`ProviderTraceConfig`、`ProvidersConfig`，以及继承前者的向量库 `embedding`）没有 `extra="forbid"`，写错的键会被静默忽略。它们覆盖所有插件的 provider 任务，而且整族一致，可能是刻意的，所以没有改。
- Context 的 profile 仍接受已删除的 `history_max_*`，并忽略它们的值（`test_a_context_profile_with_the_removed_history_limits_still_loads`）。这正是「通过兼容别名接受旧写法」，是这次之前就有的。
- 检查分两层：section 层先校验，通过之后（各部分安装后）才校验插件自己的设置，所以修复可能要分轮进行。V1 用了两轮；second 在升级后的 `config check` 中，修好 section 层之后又报出了 router。报告中已写明「may then find more」。
- 为目标版本修复过的文件，可能被 current 运行的旧版本拒绝。v0.6.9 正是如此：修复 1 之后，v0.6.9 已不能加载 reference。指南中写明：从修复开始到升级完成，保持 Host 停止。

**未执行的平台验证。**
- 本单元没有改动 macOS 和 iOS 的代码。94fad4f7 的 macOS bundle 和 iOS App 都没有分配到 runner，未执行。
- 下一次提交改动了 `avatar-host/alphaavatar/host/configs/**` 和 `host/cli/render.py`，在 macOS bundle 和 iOS App 的路径过滤之内，会触发它们；能否执行取决于是否分配到 runner。
- 本单元提交的 CI 尚未运行。

**Roadmap。**
- CFG-05 改名为「升级由目标版本执行，提供配置兼容性检查与修复指引」（中英）。
- 说明中保留全部历史，只补上 94fad4f7 的 CI、方案调整和单元 2 的状态。
- 状态仍为 in-progress；未完成的是单元 2 的复审、包含它的提交 CI 通过，以及 App 的页面（已记录、未实现）。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布。用户推送后，按那个提交的 SHA 核对 CI：Quality 要测试通过，也要通过 checkout 比较；分配不到 runner 的检查记为未执行。

### 18.25 删除 Context 对 `history_max_*` 的兼容处理（2026-12-24）

**来由。** §18.24 的观察第二条报告：Context 的 profile 仍接受已删除的 `history_max_turns`、`history_max_items`、`history_max_bytes`，并忽略它们的值。用户确认这三个参数已没有任何用处后，决定删除。与 §18.24 的改动同在工作区，未提交；§18.24 的记录保持原样。

**核实。**
- 这三个参数在当前代码中没有任何读者：整个仓库只有 `context/config.py` 列出键名，在校验前丢掉；`ContextHistory` 的构造只接收 `output` 和 `turns`，没有容量参数；`ContextCompressor` 只替换历史图片，与它们无关。
- 来历：v0.6.8 中它们是真实上限（32 轮、4096 条、8 MB），示例配置写了它们，v0.6.8 还没有 `config init`；v0.6.9 去掉历史容量时删除了字段，因开发构建的 `config init` 写过它们而加了忽略（2026-11-04 Context 日志）。v0.6.9 正式版的 `config init` 不写它们：真实验证沙箱中 v0.6.9 生成的两份 Context profile 都没有这些键。
- 写了它们的配置不会得到任何效果，也没有任何提示，比报错更容易误导；且违背「正常加载保持严格，不提供兼容别名」。

**改动。**
- `avatar-plugins/foundation/avatar-plugins-context/alphaavatar/plugins/context/config.py`：删除 `_HISTORY_LIMITS` 和 `mode="before"` 的校验器（及随之不用的导入）；`ContextConfig` 只剩 `extra="forbid"` 下的两个设置。
- Context README（中英）：历史没有容量设置；Context 没有的设置会被拒绝，包括早期版本的这三个键，`config check` 指出每一项的文件和行。examples README（中英）：这三个设置同样会被拒绝。
- 测试：`avatar-host/tests/configs/test_bundles.py` 中原来的 `test_a_context_profile_with_the_removed_history_limits_still_loads` 改为 `test_a_context_profile_with_the_removed_history_limits_is_refused_where_it_sets_them`：`config init` 生成 bundle，把 Context profile 的正文换成旧版正文（三键都在，文件头不变）；`config check --json` 返回 2，三项分别定位到该 profile 文件和各自的行，原因为「is not a setting of this version」；文件逐字节不变。原测试中「旁边再加 `history_max_tokens` 被拒绝」的部分不再需要：三个旧键本身就是被拒绝的未知键，通用的未知键拒绝由 §18.24 的 `test_every_section_refuses_a_key_it_does_not_have` 和 `test_origins.py` 覆盖。

**修复前与变异。**
- 修复前（当前工作区，只换了测试）：新测试失败，`config check` 返回 0（三键被丢掉，配置通过）。
- 变异：只忽略 `history_max_bytes` 一个键：新测试失败，缺少该键的定位。之后放回原文件。

**验证。**
- 相关目录（`avatar-host/tests/configs`、`tests/cli/test_check.py`、Context 插件测试、`tests/application/test_lifecycle.py`、`avatar-agents/tests/test_avatar_config.py`）：189 项通过；2 条警告是有意使用 OmegaConf 已弃用的 `${oc.env:NAME,}` 写法的既有测试。
- 离线全量测试：1873 项全部通过（800.74 秒；新测试替换了原测试，总数不变）。按 Quality 的方式比较测试前后的 `git status --porcelain --ignored`，没有差异；checkout 中没有 `__pycache__`，没有遗留进程。
- ruff check/format（999 个文件）、`git diff --check`、check_docs（108 个文档，0 个问题）通过。
- 文档站从克隆构建（含下面的 Roadmap 修改，构建两次）：站点测试 76 项通过，check-export 858 个地址可达；Context 页面的新文字在中英两版中都已生成，`config check` 链接指向 `/…/v0.7.0/cli/config/#config-check`；alphaavatar-docs 的受跟踪文件没有改动。

**Roadmap。** CFG-05 的说明补一句（中英）：Context 不再接受并忽略已删除的历史上限，和它没有的其他设置一样会被拒绝。CFG-05 写着「正常加载不接受旧字段别名」，这次删除之前它并不完全成立。

**影响。** 仍写着这三个键的配置（从 v0.6.8 示例抄来的，或开发构建留下的），`config check` 会拒绝，并按 §18.24 的方式指出 Context profile 的文件和行（已测试）；`start` 和升级时对各部分设置的检查走同一个 `ContextConfig` 校验，同样会拒绝（这次没有单独实测）。删去这几行后用同一条命令继续。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-24-upgrade-unit2/history-limits/`。

**下一步。** 同 §18.24：停在 review；用户推送后按那个提交的 SHA 核对 CI。

### 18.26 单元 2 回退后按原要求重做：先更新程序，再检查配置并提示修复（2026-12-24）

**来由。** 用户指出：已说好的是"先完成升级，不覆盖原来配置，重新配置检查，然后提示"；随后要求"除了删除 history max 的配置的代码以及 bug 修复的代码以外，其他全部回退"，按此前发来的单元 2 要求（重新贴出）实现。§18.24 的实现偏离了要求第 4 条：默认 bundle 的配置只要被目标版本拒绝（规划、describe 或装好之后的最终检查），升级就停在"待完成"，连程序和依赖已装好、已校验的情况也是如此；V1 因此要先修两轮配置，升级才在第三轮完成。要求中的"升级待完成"只用于配置问题使目标版本无法确定依赖、完成安装或必要校验的情况。§18.24、§18.25 的记录保持原样，本节记录回退与重做。

**回退。**
- 回退前，完整工作区（补丁、新文件、状态）存档到证据目录 `reverted/`。
- 保留：§18.25 删除 Context 对 `history_max_*` 的忽略（代码、测试，以及按用户要求改写的 README；测试改为断言 `fields`，因为定位模块随回退一度不在）；三处 bug 修复及其测试：插件设置在规划 runner 之前按其 schema 校验（位置带 section，不再被包成 `RuntimeError`、不挡住后面插件的错误）、Host section 的错误带 `host.` 前缀、`MemoryConfig` 补上 `extra="forbid"`（附"每个 section 都拒绝自己没有的键"的通用测试）。
- 其余全部回退到 94fad4f7。回退后受影响的测试 327 项通过。

**重做。**
- 原实现中符合要求第 2、3 条及结果契约的部分，从存档按文件原样套用：按实际加载来源定位（`configs/origins.py`）、`describe_error` 的 `configuration` 和 `origins`、`config check` 的修复清单、`setup --plan` 和 describe 拒绝时的结构化描述（`Unserved` 定位到选择它的设置）、`ConfigurationRefused`、交接修订号 2（`PENDING`=3、结果中的 `repair`）、install.sh 的对应处理。
- 改动的是何时停下：
  1. **目标版本没有的设置（未知键）不影响它要安装的内容**：目标只读取自己有的设置。规划（`setup --plan`）、describe 和对安装内容的检查都在内存中略过这类设置，文件不动。V1 的数据：v0.6.9 原配置被拒绝的 36 项全部属于这一类。
  2. 其他拒绝（它有的设置的值被拒绝、所选实现它不提供、文件读不了）使目标版本无法确定要安装什么：升级待完成，退出码 3，保留已准备的目标。
  3. 安装且必要校验通过后（原生库加载；默认 bundle 的设置所选内容都已安装，`check_upgraded`），按 `start` 的读取方式检查主目录中的每个 bundle，先检查默认 bundle：被拒绝的不阻止切换，升级以 `WARN  Updated to …; configuration to repair` 结束（退出码 0），逐个列出要修复的文件、行和原因，并给出目标版本的模板命令；修好之前这些 bundle 无法启动。
  4. **严格加载一次列出全部未知设置**：加载略过每个未知设置继续读取，所以 section 的和各部分自己的（`init_config`）都能一次读到，同时遇到的值错误一并列出；其间遇到的其他失败（例如缺少包）让位于配置本身的问题。`config check`、Doctor 和管理服务的 Avatar 启动用的是同一个加载，所以都这样报告。
- `setup --plan` 的 JSON 增加 `left_out`（略过的设置的位置）；`setup` 本身仍拒绝它们。describe 的请求增加 `left_out` 和 `installed`（仅升级使用）。

**文档。** 按用户要求，文档不再描述已不存在的内容：examples README（中英）去掉已移除的 `llm` 部分、`history_max_*`、`voice.allow_interruptions` 的说明，Context README（中英）去掉关于 `history_max_*` 的句子。Context README 第 44 行"SDK 生成桥接已移除"属于同类，早已存在，不在用户点名的文件中，未改，报告给用户。

**三种结果与用户的表述。**
- 「程序已更新，配置待修复」：程序和所需依赖已安装、必要校验通过，某个 bundle（默认的或其他的）的配置被拒绝：`WARN  Updated to …; configuration to repair`（install.sh 为 `WARN  AlphaAvatar … installed; configuration to repair`），退出码 0，修复清单和模板命令；修好之前不能用它启动 Avatar（`start`、`dev` 和管理服务的启动都用同一个严格加载）。
- 「目标版本已准备，修复配置后继续升级」：目标版本无法从默认 bundle 的配置确定要安装什么（规划时某个 section 的值、各部分装好后某个部分自己的值、所选实现不提供、文件读不了）：`WARN  Upgrade pending; … stays current`，退出码 3，除已准备的目标外没有任何更改；同一条命令继续。
- 「升级失败」：下载、安装、完整性或必要校验失败，按原有机制回滚。

**App 的交互要求。** §18.24 记录的要求不变（哪个模块、哪个文件、查看问题、进入编辑、修复后重新检查、三种状态分开），改动的是「已更新，配置待修复」现在也可能是默认 bundle：App 应在默认 bundle 待修复时不提供启动入口，而是进入修复。仍只记录，不实现。

**测试**（离线，相对 94fad4f7）。
- 新增 33 个测试用例，替换 1 个（Context 的 `history_max_*`）：
  - `tests/configs/test_origins.py`（9）：按实际来源定位（profile、bundle、Host、插件设置）、键没写出时给出最近的键、覆盖项不在文件中、缺少安装的包不是配置的问题且与未知设置同时出现时先报未知设置、诊断的 16 项上限之外也全部定位、一次列出 section 层和插件层的全部未知设置及插件层的值错误。
  - `tests/cli/test_setup.py`（3）：`--plan` 略过未知设置并在 `left_out` 中列出、`setup` 本身仍拒绝；值错误（与未知设置同在）和 setup 不提供的选择按配置拒绝并定位。
  - `tests/setup/test_describe.py`（2）：升级方式的 describe 略过未知设置、runner 与原样配置相同；`installed` 时缺少的包被发现。
  - `tests/cli/test_upgrade.py`（5）：在规划、describe、安装检查三处无法确定要安装什么时升级待完成并保留目标、修复后用同一目标继续；默认 bundle 或其他 bundle 安装后被拒绝时升级完成并列出修复清单和模板。
  - `tests/setup/test_install_script.py`（2）：install.sh 在待完成时保留目标；切换后按 JSON 的写法逐个列出待修复的 bundle（一个空格）。
  - `avatar-agents/tests/test_avatar_config.py`（12）：每个 section 都拒绝自己没有的键。
  - `tests/configs/test_bundles.py`（1，替换）：带 `history_max_*` 的 Context profile 被拒绝。
- 适配：替身的 describe 只接受升级方式的请求（`left_out`），`installed` 时报告 runner 数；安装检查改由 describe 完成，相应的日志序列和失败用例名随之调整。
- 离线全量测试：1879 项全部通过（737 秒），即 94fad4f7 的 1846 项加本单元新增的 33 项。按 Quality 的方式比较测试前后的 `git status --porcelain --ignored`，没有差异；没有遗留进程。

**修复前证据**（独立克隆，生产代码换成指定版本，测试用当前的；`redo/prefix/`）。
- 当前代码：37 项全部通过。
- 94fad4f7：20 项失败，describe 的测试无法导入（`ConfigurationRefused` 不存在）；通过的 11 项是本来就严格的 section。
- 回退前的第一版实现：10 项失败：`config check` 不一次列全两层的未知设置；`--plan` 和 describe 不略过未知设置，describe 也没有安装检查；默认 bundle 安装后被拒绝时停在待完成，而不是完成升级并列出修复清单（其他 bundle 的那项因修复清单不带模板而失败）；待完成的三项和 install.sh 的一项，是因为第一版的执行器不按升级的方式请求 describe（替身据此拒绝），提示文字也不同。
- install.sh 修复清单的双空格：修复前新测试失败，输出为 `avatar,  second`。

**变异**（克隆，逐项改代码，只运行指定测试；`redo/mutations/`）：28 项全部被拦下。
- 第一轮 L3（插件层的值错误不带上之前略过的未知设置）未拦下：测试里未知设置和值错误在同一层，pydantic 本来就一起报。补了"section 层未知设置 + 插件层值错误"的测试后拦下。
- 第二轮因同步脚本漏掉"改回与 HEAD 相同"的文件，测试无法导入，全部显示为错误；该轮作废（记录保留），修好同步脚本后重跑。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据，可以联网）。
- 构建：A7 `0.6.9-94fad4f7c031-dirty.20261224152522`、B7、B8 `…20261224153227`，均由工作区构建，交接修订号 2；B8 中 18 个改动的模块和 install.sh 与工作区逐字节相同；构建前后 checkout 不变。B7 跑 V1 时发现 install.sh 修复清单的双空格（`reference,  second`），修复后构建 B8，V1–V6 全部用 B8 重跑。
- V1：v0.6.9 正式版原样配置，B8 的 install.sh：一次完成，退出码 0；93 个包，PASS · 8 runners；reference 和 second 都列为待修复（各 36 项，其中共用的 memory profile 注明"of bundles reference, second"）；应用主目录 27 个文件前后摘要相同，检查之后也相同；B8 的 `config check` 两个 bundle 都以 2 结束并给出同样的定位。按报告手动修复（repair1/repair2，原文上编辑、保留注释）后两个 bundle 检查通过，Host 启动、status、stop 正常，doctor 以 0 结束。
- V2：兼容配置，A7 → B8，`alphaavatar upgrade`：退出码 0。
- V3a：共用的 memory profile 和 vision 各写一个目标版本没有的设置：退出码 0，`WARN  Updated …; configuration to repair`，reference 两项、second 一项（共用的 memory）；两个文件逐字节不变；删去两行后两个 bundle 检查通过。
- V3b：memory 的 `maximum_memory_num: many`（section 层的值）、`init_config.conversation.enabled: maybe`（插件自己的值），以及 vision 一个未知设置：r1 待完成（退出码 3），报出 memory 的值和 vision 的未知设置，只多了目标 base；r2（修好 section 的值）再次待完成，报出插件自己的值，没有任何更改；r3（修好插件的值）复用同一个目标 base 完成，退出码 0，只剩 vision 待修复；删去后两个 bundle 检查通过。两次待完成时文件逐字节不变。第一次 V3b 的脚本把插件的值写错了地方（A7 的 `config init` 在没有插件的 base 中运行，profile 里只有 `init_config: {}`），只测到一半，记录保留在 `out/v3b-first/`。
- V4 断网（第二段下载时代理拒绝）：退出码 1，`Cannot get insightface-1.0.1…: URLError`；重试 0。
- V5 Ctrl+C：130；重试 0。V6 杀掉执行器：由目标版本的代码回滚，退出码 1；重试 0。
- 每次运行：应用主目录前后相同；失败、中断和待完成时 current 不变；缓存只多出 huggingface 的约 1 KB 日志（此前已记录）。

**其他验证（本地）。**
- ruff check、ruff format（999 个文件）、`uv lock --check`、check_workspace、`version.py check`、`git diff --check`、`bash -n` 都通过；协议导出未变（fab2da925a7c3ae6）；install.sh 的 shellcheck 警告与 HEAD 相同（5 条）；check_docs：108 个文档，0 个问题。
- 文档站从克隆构建：站点测试 76 项通过，check-export 的 858 个地址都可达；升级指南的两段真实示例、`config check` 示例和修复清单在中英页面中都已生成；示例和 Context 页面中不再出现 `history_max`；alphaavatar-docs 的受跟踪文件没有改动。
- checkout 中曾有 146 个 `__pycache__`：是我为查看模板两次运行 `uv run alphaavatar config init` 时没有加 `-B` 写下的（2026-12-24 23:09–23:18），不是测试写的（全量测试前后比较没有差异）；已逐个核对后删除，checkout 中不再有。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-24-upgrade-unit2/` 的 `reverted/` 和 `redo/`（README 逐项说明）。按用户新的规则，本单元用完的沙箱、构建和克隆都已删除（约 50 GB，含此前各轮遗留的）。

**观察（只报告、不修改）。**
- provider 一族的模型（`ProviderTaskConfig` 等，以及向量库的 `embedding`）仍会静默忽略写错的键（§18.24 已报告）。
- Context README 第 44 行"SDK 生成桥接已移除"描述已不存在的内容，与用户这次的文档要求同类，不在点名的文件中，未改。
- 第一轮受影响目录的运行中，远程访问的一项测试（`test_a_configured_public_address_is_a_route_from_outside_with_or_without_a_gateway`）在并行负载下失败一次；单独运行和整文件重跑 3 次都通过，最终全量见上。

**未执行的平台验证。** 本单元没有改动 macOS 和 iOS 的代码；下一次提交改动了 `host/configs/**` 和 `host/cli/render.py`，会触发 macOS bundle 和 iOS App，能否执行取决于是否分配到 runner。本单元的提交 CI 尚未运行。

**Roadmap。** CFG-05 的说明改写单元 2 的部分（中英）：第一版实现的偏离与回退、重做后的行为、真实验证；去掉了此前关于 `history_max_*` 的一句。状态仍为 in-progress。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布。用户推送后，按那个提交的 SHA 核对 CI。


### 18.27 已规划：图形化编辑已配置的 Avatar，纳入 App Setup 单元的验收（2026-12-25）

**来由。** 用户要求：先完成 upgrade 单元，再把下面的要求补进 Setup 设计说明、实现交接文档和本日志，作为后续 App Setup 单元的验收范围；这次只补文档和后续实现要求，不提前开始 App 页面开发，文档中区分「已规划」和「已实现」。本节全部为**已规划，未实现**。

**要求：Setup 必须能通过图形化界面编辑已经配置好的 Avatar，不能只提供 YAML 原文编辑。**
1. 首次 Setup 与之后的编辑复用同一套配置声明和表单。打开已有配置时，回填当前所选的实现、模型、服务器、能力开关和各实现自己的设置。
2. 字段、选项、校验和依赖仍由对应的配置模块（Agents、Host/RTC、Plugins）声明；Host、管理 API 和 App 不新增写死的内容。
3. 图形化编辑支持校验、安全保存和修订冲突处理；保存后明确告知是否需要重启才能生效。
4. 普通设置的修改不重复执行完整安装；引入新依赖时按需规划，经用户确认后才安装。
5. 升级发现配置不兼容时，能定位到字段的问题引导到对应的图形化设置页修复；YAML 原文编辑保留为高级入口。
6. 验收覆盖完整流程：首次配置完成 → 再次打开 → 图形化修改已有配置 → 校验并保存 → 按规则生效。

**已实现的、可作为基础的部分**（只列事实，不等于上面的要求已实现）：
- Host 的管理 API 按修订号读取和保存单个 bundle 与 profile 文件（`base_revision`、409 修订冲突、422 文本无效），凭据单独读写且从不返回其值（[host](../../../cli/host-zh.md)）；App 的 Setup 页目前只读显示正在运行的配置。
- 配置模块用 schema 标记声明 Setup 问什么、怎么问（CFG-04，§18.13–§18.16）；CLI 的 `alphaavatar setup` 按两段安装（各部分，再按开启的能力安装本机推理依赖包）。
- 本单元（§18.26）：配置被拒绝时按实际文件和行给出定位（`config check --json` 的 `configuration` 与 `origins`，管理 API 原样返回，Avatar 启动失败也带上），是第 5 条把字段对应到设置页所需的数据。

**尚无的部分**（实现时按需补齐接口，不在本次范围）：按 schema 生成表单所需的字段描述、为已有配置计算差异并只按差异规划依赖、保存后的生效判定（是否需要重启）随编辑返回、把 `origins` 的位置映射到表单中的字段。

**文档。**
- 设计文件（Setup 页）：「Setup / Configuration sources, original files and recovery」新增第 20 节「编辑已配置的 Avatar · Editing a configured Avatar」，中英两段，开头标明「已规划，未实现 · 纳入后续 App Setup 单元的验收范围」；实现交接合同 C24（Feature settings and file editing）新增一张「Planned · Editing a configured Avatar · App Setup unit」卡片，写明「Not implemented」及以上六条和验收流程。为容纳新增内容，同一分区中位于这两个画框下方的画框整体下移（C24 下方 185 px，说明画框下方再 344 px），相对位置不变，没有重叠；分区高度相应增加。设计 agent 此前已加的「Saved configurations」和「Repair after an update」两个设计复审画框与这些要求一致（复用首次 Setup 的表单；三种升级结论分开；可定位的字段直接打开），未改动。
- 本日志：本节。

**下一步。** 随本轮结果一起停在 review。App Setup 单元开始时，按以上六条和第 6 条的流程验收。

### 18.28 8873f57c 复审的两项 P2；Setup 的手改 YAML 与图形化编辑往返要求（2026-12-25）

**来由。** 用户把 §18.26、§18.27 提交为 8873f57c 并推送。复审从源码确认了两项 P2（复审环境断连，没有动态复现，由我补齐证据），并要求把"手改 YAML 与图形化编辑能够往返使用"补入后续 Setup 的强制要求。设计文件中的 Setup 原件和 C24 合同由设计 agent 统一修订，我只同步工程要求，本轮没有改动设计文件，避免双方同时修改同一画框；§18.27 我在设计文件中加的第 20 节和 C24 的"Planned"卡片仍在，由设计 agent 一并修订。

**8873f57c 的 CI**（各 run 都是第 1 次尝试）

| 工作流 | 结果 |
|---|---|
| Docs site、Linux package | 通过 |
| macOS bundle | 通过（15 个步骤，约 4 分钟） |
| Quality | 通过：1879 项全部通过（24 分 25 秒），同一步骤中测试前后的 checkout 比较通过 |
| iOS App | **未执行**：作业没有分配到 runner，0 个步骤，15 分钟后被取消；run 显示 failure，不算通过 |

**P2-1：不是 YAML 的配置文件被错误分类，非默认 bundle 可能漏出修复清单。**
- 动态复现（8873f57c）：`configs/bundles/broken.yaml` 为 `avatar: [`，`config check broken --json` 退出 2，`type` 为 `ValueError`，`configuration` 为 false，没有定位，诊断只有 `at alphaavatar.host.configs.loader:341 in _composed`，不指出文件。执行器的检查只认 `configuration` 为真的拒绝，其余非零结果和无法解析的输出都当作通过：用替身让检查以非配置错误、非零退出、零退出但无 JSON、被杀四种方式结束，8873f57c 在默认 bundle 和其他 bundle 上都显示 `OK    Upgraded`（8 个用例）。默认 bundle 的同一个文件在规划时被当作非配置的失败，升级失败并清理目标，而不是待完成。
- 修复：
  - 读取和解析的边界（`configs/bundles.py`）：新增 `ConfigFileError`（属于 `ConfigReferenceError`，所以是配置本身的问题），由 `read_config` 统一读取 bundle 和 profile：无法读取（附系统给出的原因）、不是 UTF-8 文本、不是 YAML（`.json` 按 JSON）各自给出文件、解析停下的行和列和固定文字，绝不带文件中的任何内容；主文件不是映射、键不是字符串、后缀不是 YAML/JSON 也归为文件问题。命令行覆盖值的语法错误、覆盖值与配置合并失败、`application.home` 无法解析，各自成为 `ConfigReferenceError`，固定文字，不回显值；不再把这些一律变成 `ValueError`，也没有把所有 `ValueError` 归为配置问题。
  - `describe_error` 对文件问题给出一个定位：文件（相对应用主目录），profile 还给出它所配置的部分、引用它的设置和引用它的所有 bundle；修复清单显示为 `line 2  the file is not valid YAML`。
  - 执行器的 `checked()` 分三种结果：通过（退出 0 且 JSON 的 `valid` 为真）、配置待修复（退出 2 且 `configuration` 为真）、未能给出结论（非配置错误、非零退出、零退出但没有 JSON、被信号结束、命令无法运行），后者附原因，绝不当作通过。
  - 未给出结论的 bundle 列为 `unchecked`：升级结果新增该字段，交接契约升到修订号 3（修订号 2 只在开发构建中）；执行器输出"Not checked"并给出原因，最后一行为 `WARN  Updated to …; bundles not checked`（install.sh 为 `WARN  AlphaAvatar … installed; bundles not checked`），另有 `Unchecked` 一行，下一步逐个 `config check`。
  - 默认 bundle 的同一个文件：`setup --plan` 按配置拒绝并定位，执行器停在待完成（退出码 3），保留目标，修复后用同一条命令继续。

**P2-2：一个字段的命令行覆盖抹掉同段其他错误的文件来源。**
- 动态复现（8873f57c）：voice profile 中写一个目标版本没有的 `stt.model`，命令行覆盖 `voice.tts.init_config.speaker=ash`，`voice.stt.model` 被定位为覆盖值（`file`、`line` 都为空，没有引用和共享它的 bundle）。
- 修复（`configs/origins.py`）：按覆盖值的实际路径判断来源：映射按键逐个合并进它覆盖的节点，其他值整体替换所在节点；一个失败只有在某个覆盖路径上或其下时才归于覆盖值，同一 section 的其余设置仍在文件中原来的位置。

**测试**（离线）。
- 新增：
  - `tests/configs/test_origins.py`：无法作为配置读取的文件（不是 YAML、不是 UTF-8、不是映射、无法读取），分别作为非默认 bundle 的文件和 bundle 引用的 profile（8 个用例），定位到文件和行、列出共享它的 bundle、不泄露文件中的值、文件不变；给出的配置文件不存在；覆盖同段另一个字段、覆盖值整体替换节点（其上的失败归覆盖值，旁边的仍归文件）、`profiles.voice=other/voice` 换引用后定位到那个 profile（12 个用例）。
  - `tests/cli/test_setup.py`：默认 bundle 的文件或它的 profile 不是 YAML 时，`setup --plan` 按配置拒绝并定位（2）。
  - `tests/cli/test_upgrade.py`：默认 bundle 和其他 bundle 的检查以四种方式未给出结论时，升级完成、列为未检查、绝不显示通过（8）；检查命令无法运行时不是通过（1）。
  - `tests/setup/test_install_script.py`：install.sh 列出未检查的 bundle（1）。
- 适配：`test_reference_errors_locate_the_bundle_and_profile_without_values` 中 profile 不是映射、不是 YAML 两例的期望改为新的 `ConfigFileError` 及其指出文件和行的信息；其余各例仍断言 `ConfigReferenceError`。替身的 config check 增加 `UPGRADE_UNCHECKED=<bundle>:<mode>`。
- 修复前（工作区，生产代码为 8873f57c）：新测试 22 项失败、1 项通过（换 `profiles.voice` 引用的定位，旧代码本来就对，作为新代码的守护）；"给出的配置文件不存在"一项后补，在克隆中换回 8873f57c 的生产代码运行，失败。
- 变异（克隆，逐项改代码，只运行指定测试）：16 项全部被拦下。F5（解析路径无法解析时不归为文件问题）第一次未拦下：原测试的无法读取只经过 `read_config`，未到达这个分支；补了"给出的配置文件不存在"的测试后拦下。
- 离线全量测试：1903 项全部通过（847 秒），即 8873f57c 的 1879 项加本轮新增的 24 项；按 Quality 的方式比较测试前后的 `git status --porcelain --ignored`，没有差异；checkout 中没有 `__pycache__`，没有遗留进程。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据，可以联网）。
- 构建：A9 `0.6.9-8873f57cc132-dirty.20261224174036`、B9 `…174144`，均由工作区构建，交接修订号 3；B9 中本轮改动的 9 个模块和 install.sh 与工作区逐字节相同；构建前后 checkout 不变。
- P1（B9 的 install.sh 覆盖 A9）：非默认 bundle `broken.yaml` 为 `avatar: [`，另一个 bundle `second` 的 vision profile 不可读（mode 000）：退出码 0，`WARN  AlphaAvatar 0.6.9 installed; configuration to repair`，`Repair  broken, second`；`broken` 定位为 `configs/bundles/broken.yaml` 第 2 行"the file is not valid YAML"，`second` 定位为它的 vision profile"the file cannot be read (Permission denied)"并注明引用；两个文件逐字节不变、权限不变；修复后两个 bundle 检查通过。
- P2（`alphaavatar upgrade`）：默认 bundle `reference.yaml` 为 `avatar: [`：退出码 3，升级待完成，报告定位到 `configs/bundles/reference.yaml` 第 2 行；只多了目标 base，current 不变，文件逐字节不变；改回后同一条命令复用已解包的目标，完成（219 个包，PASS · 8 runners）。
- P3（`alphaavatar upgrade`）：`second` 的 character 选择未安装的 `airi`：退出码 0，`WARN  Updated to …; bundles not checked`，"Not checked / Bundle second"给出 MissingCapabilities 的原因，`Unchecked  second`，下一步 `alphaavatar config check second`；没有显示通过。
- V2（`alphaavatar upgrade`）：兼容配置，退出码 0（修订号 3 的交接端到端）。
- 每次运行应用主目录前后相同。本轮的改动不涉及下载、取消、中断和回滚的路径，这些场景沿用 §18.26 在 B8 上的结果，没有重跑；v0.6.9 经 install.sh 的路径中改动的只有修复清单和未检查的解析，由 P1 覆盖。

**Setup：手改 YAML 与图形化编辑往返使用（已规划，未实现；纳入 App Setup 单元的验收）。** 在 §18.27 的六条之外，强制要求：
1. 手动修改 YAML 后，图形界面读取实际值，包括列表之外但合法的值。
2. 保存只修改用户明确编辑的字段，保留表单外字段、尚未处理的旧字段、用户注释及其他未修改的内容。
3. 写回字段所属的 bundle 或 profile，不能把合并后的配置整体写回主文件。
4. 修改共用的 profile 时，说明实际影响哪些 bundle。
5. 编辑期间文件又被外部修改，按修订冲突处理，不能覆盖最新内容。
6. 无法安全保留内容时，明确阻止这次图形化保存，提供原文处理入口，不能静默丢失内容。
7. 不强制某一种 AST 技术，但内容保留是必须满足的结果。

验收增加：手改 YAML 的非默认值、注释和表单外字段 → 图形界面正确回填 → 只改一项 → 保存 → 核对其他内容都保留 → 再次打开；另测编辑期间发生外部修改。

已有可作为基础的部分：管理 API 按修订号读写单个文件（`base_revision`、409 修订冲突），保存发送的是完整原文；本单元的 `origins` 给出每个设置所在的文件和行。尚无：按字段读写并保留注释和其余内容的写回、表单与原文之间的往返、字段到所属文件的映射在保存时的使用。记录在：Roadmap CFG-01（中英）、App 的导航说明（中英，Setup 一条）、本节；设计文件与 C24 由设计 agent 修订。

**文档。**
- 升级指南（中英）：新增"未检查"的结果一行；待完成的条件补上无法作为配置读取的文件；验证步骤说明未给出结论的检查不算通过；结果文件的 `unchecked`、契约修订号 3、退出码 0 的说明。
- 配置指南（中英）：覆盖值只对应它设置的路径；无法作为配置读取的文件本身被指出、附行号、不显示内容。
- Roadmap：CFG-05 补上 8873f57c 的 CI、复审的两项问题与修复；CFG-01 补上已规划的编辑要求和验收。App 导航说明的 Setup 一条指向 CFG-01。

**其他验证（本地）。**
- ruff check、ruff format（999 个文件）、`uv lock --check`、check_workspace、`version.py check`、`bash -n`、`git diff --check` 都通过；协议导出未变（fab2da925a7c3ae6）；install.sh 的 shellcheck 警告与 HEAD 相同（5 条）；check_docs：108 个文档，0 个问题。
- 文档站从克隆构建：站点测试 76 项通过，check-export 的 858 个地址都可达；新增的结果、配置指南的说明和 CFG-01 在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-25-upgrade-unit2-p2/`（README 逐项说明）。本轮用完的沙箱、构建和克隆都已删除。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布。用户推送后，按那个提交的 SHA 核对 CI；本单元的改动会触发 macOS bundle 和 iOS App，能否执行取决于是否分配到 runner。

### 18.29 00a4e569 复审的两项 P2：配置解析错误的分类与诊断边界、覆盖值来源按实际合并关系（2026-12-25）

**来由。** 用户把 §18.28 提交为 00a4e569 并推送。复审确认原来的具体复现（`avatar: [`）已修复，unchecked 分支也不会误报通过，但还有两项 P2 边界。本轮只处理这两项，不开始 App 页面对齐或其他单元。

**00a4e569 的 CI**（按这个提交自己的 SHA 核对，各 run 都是第 1 次尝试）

| 工作流 | 结果 |
|---|---|
| Docs site、Linux package | 通过 |
| Quality（push） | 通过：1903 项全部通过（18 分 43 秒），同一步骤中测试前后的 checkout 比较通过 |
| Quality（pull_request，来自用户测试用、已关闭的 PR #19） | 同一 SHA 又跑了一次，也通过：1903 项（15 分 51 秒） |
| macOS bundle、iOS App | **未执行**：作业都没有分配到 runner，0 个步骤，15 分钟后被取消；run 显示 failure，不算通过，也不能用上一提交的结果代替 |

**P2-1：配置解析错误的分类和诊断边界不完整。**
- 动态复现（00a4e569，源码，`config check --json`）：
  - 默认 bundle 末尾加 `invalid_date: 2026-13-01`：`type` 为 `ValueError`，`configuration` 为 false，没有定位（PyYAML 构造时间戳时抛出 `ValueError`，不属于 `yaml.YAMLError`）。真实安装包上，这让默认 bundle 的规划失败、升级按失败处理（见下文 G1pre）。
  - 非默认 bundle 加 `old_number: !!int test-placeholder`：同样是 `ValueError`、不是配置问题、没有定位；升级时这个 bundle 只能列为未检查（G2pre）。
  - 另一个 bundle 含这种值、当前 bundle 的共用 profile 中有一个目标版本没有的设置：`config check` 在定位时扫描引用 profile 的 bundle，`referencing()` 抛出 `ValueError`，命令以 traceback 退出 1，没有 JSON，而且 traceback 带出了那个值（`'test-placeholder'`）。
  - 覆盖值 `voice.stt.init_config.model=[`：`type` 为 `ParserError`，`configuration` 为 false（OmegaConf 解析覆盖值时抛出 `yaml.ParserError`，不属于 `OmegaConfBaseException`）。
  - `settings.yaml` 中的 `2026-13-01` 同样是未分类的 `ValueError`（同一文件中的同一个解析边界，一并修复）。
- 修复（`configs/bundles.py`，在具体解析处处理，没有把业务中的 `ValueError` 一概当作配置问题）：
  - YAML 用 `SafeLoader` 的子类解析，它记下构造失败的那个节点。`yaml.YAMLError` 仍是"is not valid YAML"附解析停下的行列；构造某个值时类型构造器抛出的错误（`ValueError`、`KeyError`、`AttributeError`、`TypeError`、`ArithmeticError`，只在这一次解析调用内捕获）为"has a value its YAML type cannot hold"，附那个值所在的行列；嵌套过深的 `RecursionError` 为"nests too deeply to read"。JSON 另有过深嵌套和超过 Python 转换上限的整数（"has a number too long to read"）。都用固定文字，绝不带解析器自己的信息，因为它会引用读到的内容。
  - 读 bundle、profile 和给出的配置文件都经过 `read_config`，`settings.yaml` 经过同一个解析函数，保留原来的"Settings are not valid YAML"并附行号。
  - 覆盖值由新的 `read_overrides` 逐个读取：OmegaConf 自己的错误、YAML 语法错误、值的类型构造错误和过深嵌套，都成为 `ConfigReferenceError`，按它在覆盖项中的序号、它设置的设置项（只在路径的每一段都是合法键名时显示）和值停下的列指出，例如 `Override 1 (voice.stt.init_config.model) is not KEY=VALUE as the configuration reads it: its value stops at column 2`，绝不显示值。选择应用主目录（`application_paths`）、加载（`_composed`）和 `profile_references` 都改用它。
  - `origins.referencing()` 用 `read_config` 读其他 bundle，读不了的跳过，由它自己的检查指出；`locate` 读主文件也用 `read_config`。

**P2-2：覆盖值来源没有按实际合并关系判断。**
- 动态复现（00a4e569）：profile 中 `stt.plugin: openai_segment`，覆盖值 `voice.stt.plugin={}`、`voice.stt.plugin={bad: x}`、`voice.stt.plugin.bad=x` 都把字符串换成映射，当前 schema 的错误都在 `voice.stt.plugin`，但定位仍指向 profile 第 7 行（`_overridden()` 对空映射不记录，对非空映射只记录子叶）。
- 修复（`configs/origins.py`）：先按加载的方式得到放入 profile 之后、应用覆盖值之前的配置，再沿覆盖值逐层对照：两边都是映射时按键合并、继续向下；覆盖值不是映射，或文件中该处不是映射（字符串、空值、不存在）时，整个节点由覆盖值放入。失败在这样的节点上或其下，才归于覆盖值。"覆盖 TTS 字段不影响 STT 错误来源"的行为保留（`voice.tts.init_config.speaker=ash` 时，`voice.stt.model_size` 仍定位到 profile 第 6 行）。`locate` 没有要定位的失败时直接返回，不再读取 profile。

**测试**（离线）。
- 新增或扩展（新增 18 个用例，另扩展 1 个已有测试）：
  - `tests/configs/test_origins.py`：无法作为配置读取的文件增加"不是日期的日期"和"`!!int` 标在占位凭据上"，分别作为非默认 bundle 和 bundle 引用的 profile（4 个用例），定位到值所在的行、不泄露值、文件不变；覆盖值整体替换节点扩展为标量、空映射、非空映射、点号路径四种（新增 3 个），其上的失败归覆盖值，同一 section 中旁边的失败仍归 profile；无法读取的覆盖值按位置指出，以 bundle 名称和文件路径为目标各一次（2）；相邻坏 bundle 不影响当前 bundle 的定位，引用 profile 的 bundle 只列出能读取的（1）；给出的文件嵌套过深（YAML、JSON）或数字过长（3）。
  - `tests/cli/test_setup.py`：默认 bundle 的文件或它的 profile 含有类型无法表示的值时，`setup --plan` 按配置拒绝并定位到第 2 行（新增 4 个），这是升级目标读取默认 bundle 的方式。
  - `tests/configs/test_loading.py`：加载自己读取覆盖值，不依赖调用方先读：无法读取的覆盖值是配置的问题（1）。
  - `tests/configs/test_bundles.py`（扩展已有的设置读取测试）：`settings.yaml` 含 `!!int` 标在占位凭据上时，按设置无法读取指出并附行号，不泄露值。
- 修复前（克隆，生产代码为 00a4e569，测试为本轮）：新增的 18 个用例和扩展的 1 个测试全部失败；同一批中 12 个原有用例作为守护通过（原来 4 种文件问题的 8 个用例、标量替换、覆盖另一个字段、`setup --plan` 对不是 YAML 的两个用例）。
- 变异（克隆，逐项改代码，只运行指定测试）：15 项，每项都被至少一个指定测试拦下（23 次运行中 22 次失败）。第一次运行中有两项没被拦下，已经处理：
  - V3：原来只记录最内层节点，改成每层都记录。`SafeLoader` 先建容器、后填内容，构造不会嵌套，两种写法等价，所以把代码改成更简单的写法，变异改为"不记录失败的节点"，这次拦下了。
  - R2：把加载中的覆盖值读取改回旧写法。CLI 测试没有拦下，因为 CLI 在选择应用主目录时已经先读取了覆盖值；补了直接调用加载器的测试，拦下了。
- 受影响目录（`avatar-host/tests/configs`、`cli`、`setup`、`upgrade`、`management`）：1050 项全部通过（9 分 9 秒）。
- 离线全量测试：1921 项全部通过（824 秒），即 00a4e569 的 1903 项加本轮新增的 18 项；按 Quality 的方式比较测试前后的 `git status --porcelain --ignored`，没有差异；checkout 中没有 `__pycache__`，没有遗留进程。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据，可以联网）。
- 构建：
  - A10 `0.6.9-00a4e5694861`（00a4e569 的干净克隆）。
  - B10pre `0.6.9-00a4e5694861-dirty.20261225092802`：同一克隆，根目录多一个不进任何包的未跟踪标记文件，用来得到不同的 Build ID，代码仍是 00a4e569；两次干净构建的 Build ID 相同，无法互相升级。
  - B10 `0.6.9-00a4e5694861-dirty.20261225092949`：从工作区构建，其中本轮改动的 3 个模块与工作区逐字节相同。
  - 构建前后工作区 checkout 不变。
- 基础环境：按用户的方式安装 A10，`config init reference`（默认）和 `second`（`second` 引用 reference 的 memory profile），`setup reference`；每个场景复制一份。
- 修复前（目标 B10pre）：
  - G1pre：默认 bundle 末尾加 `invalid_date: 2026-13-01`，执行 `alphaavatar upgrade`：退出 1，`FAIL  Upgrade failed`，原因 `ValueError at yaml.constructor:330 in construct_yaml_timestamp`；目标从 `versions/` 中清理掉。复审所说的问题在真实安装包上复现。
  - G2pre：`second` 末尾加 `old_number: !!int test-placeholder`：退出 0，`second` 列为未检查（`ValueError`），没有文件定位。
  - G3pre：`broken`（复制 `second`，引用 second 的各 profile，并加 `!!int`），同时 `second` 的 voice profile 加一个目标版本没有的 `stt.model_size`：退出 0，`broken` 列为未检查（`ValueError`）；`second` 的检查"ended with 1, without its answer"，因为定位时扫描 bundle 失败，也只能列为未检查。
- 修复后（目标 B10）：
  - G1：同样的默认 bundle，第一次退出 3，`WARN  Upgrade pending`，定位为 `configs/bundles/reference.yaml` 第 38 行"the file has a value its YAML type cannot hold"；目标保留在 `versions/` 中，current 不变，文件逐字节不变。改回原文件后，同一条命令复用已解包的目标，完成升级（219 个包，PASS · 8 runners）。
  - G2：同样的 `second`，经 B10 的 install.sh：退出 0，`WARN  AlphaAvatar 0.6.9 installed; configuration to repair`，`Repair  second`，定位到第 38 行，文件逐字节不变。之后 `config check second` 退出 2 并给出同一定位；改回后退出 0。
  - G3：同样的 `broken` 和 `second`，执行 `alphaavatar upgrade`：退出 0，`WARN  Updated …; configuration to repair`，`Repair  broken, second`。`broken` 定位到第 38 行；`second` 定位到它的 voice profile 第 6 行 `stt.model_size is not a setting of this version`，并注明"profiles.voice of bundle second"（`broken` 读不了，不计入）。两个文件都逐字节不变。
  - V：兼容配置，退出 0，`OK    Upgraded`。
- 每次运行前后，应用主目录逐字节相同。`~/.cache` 中只多出 huggingface_hub 的 xet 日志文件，由验证步骤写入，不含模型权重，基础环境中已有一份。任何输出中都没有出现 `test-placeholder`，只有保存下来的输入副本中有。
- 本轮的改动不涉及下载、取消、中断和回滚的路径，这些场景沿用 §18.26 的结果，没有重跑。

**平台验证（未执行）。** macOS bundle 和 iOS App 在 00a4e569 上都没有分配到 runner，未执行；本机无法执行 macOS/iOS 验证。本轮改动只在 Host 的配置读取中，修复所在提交的 CI 仍按它自己的 SHA 核对。

**Setup 的手改 YAML 与图形化编辑往返**：仍为已规划、未实现（§18.27、§18.28、Roadmap CFG-01），不属于本轮交付。

**本轮未处理、只报告的问题**（同类问题，但不在本轮指定的边界内）：
- 管理 API 写配置文件前的文本检查（`service/management/components/configuration/files.py` 的 `_check_text`）只捕获 `yaml.YAMLError`。提交含 `2026-13-01` 的文本时会抛出 `ValueError`，被中间件变成 500 `internal`，而不是 `invalid_config_text`。管理 API 读取 Host 设置时（`service/management/layout.py`），以及写设置时的比较（`configs/settings.py`），也只捕获 `yaml.YAMLError`。建议后续让它们共用本轮的解析边界。
- `application_paths` 中，覆盖的 `application.home` 无法解析时（例如引用未设置的环境变量），仍是普通 `ValueError`。这不属于本轮的解析问题，没有改。
- `locate` 读取 profile 时，如果它恰好变得无法读取（与加载之间的竞态），按空映射处理。这只影响覆盖值来源判断的精度；没有测试。
- 覆盖项的设置项中含 `[0]` 这种下标时，只显示覆盖项的序号，不显示设置项。

**文档。**
- 配置指南（中英）：覆盖值的合并方式；无法读取的覆盖值按序号、设置项和列指出；无法作为配置读取的文件，补上类型无法表示的值和嵌套过深；无法读取的其他 bundle 不计入引用 profile 的 bundle。
- 升级指南（中英）：待完成的条件补上这两种文件问题。
- Roadmap CFG-05（中英）：补上 00a4e569 的 CI（含未执行的平台），以及本轮复审的两项问题与修复。

**其他验证（本地）。**
- ruff check、ruff format（999 个文件）、`uv lock --check`、check_workspace、`version.py check`、`git diff --check` 都通过；check_docs：108 个文档，0 个问题。
- 文档站从克隆构建：站点测试 76 项通过，check-export 的 858 个地址都可访问；新文字在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-25-upgrade-unit2-p3/`，README 逐项说明。本轮用完的沙箱、构建和克隆都已删除。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布。用户推送后，按那个提交的 SHA 核对 CI。

### 18.30 45fdc13f 复审：YAML 不允许的字符绕过了解析边界（2026-12-25）

**来由。** 用户让我把 §18.29 提交并推送，提交为 45fdc13f。复审结论：覆盖值来源的 P2 可以关闭；日期、`!!int` 和非法覆盖值的原复现都已修复。但解析边界新增了一项 P2，本轮只做小范围修复，不开始下一单元。管理 API 等已报告的既有边界（§18.29）继续登记，留给后续 Setup/API 单元处理。Setup 的图形化编辑和 YAML 无损保存仍是已规划、未实现。

**45fdc13f 的 CI**（按这个提交自己的 SHA 核对，各 run 都是第 1 次尝试）

| 工作流 | 结果 |
|---|---|
| Docs site、Linux package | 通过 |
| macOS bundle | 通过，实际在 macOS runner（macos-15-arm64）上执行：构建开发 bundle 并临时签名，装进 Applications 后自检，运行时启动 Host（真实 Host 测试 2 项通过）；打开后 App 自己连上本机 Host，退出后服务停止，再次打开仍是同一个 Host；最后清理了检查安装的内容 |
| Quality | 通过：1921 项全部通过（15 分 28 秒），同一步骤中测试前后的 checkout 比较通过 |
| iOS App | 通过：作业在 runner（macos-26-arm64，Xcode 26.6）上执行；为 iOS 模拟器编译（Release，未签名，约 38 分钟），从源码启动真实 Host，在模拟器（iPhone 17 Pro）中分别在 App 运行时和冷启动时打开邀请链接，并收集了网络日志 |

本地的 1921 项结果（§18.29）不代替这里的 CI 结果。

**P2：SafeLoader 在初始化时就会拒绝 YAML 不允许的字符，绕过了解析边界。**
- 原因：`configs/bundles.py` 的 `_document()` 在 `try` 之外创建 loader。PyYAML 的读取器在初始化时检查整段文本，合法的 UTF-8 文本中含 YAML 不允许的字符（NUL `\x00`、垂直制表符 `\x0b`、`\x7f` 等）时，直接抛出 `yaml.reader.ReaderError`，没有转成 `ConfigFileError`。00a4e569 用 `yaml.safe_load` 时整个调用都在 `try` 内，所以是对的；45fdc13f 拆开写时漏掉了。
- 复现（45fdc13f）：`_document()` 对这三种字符都抛出普通的 `ReaderError`；真实安装包上见下文 H1pre–H3pre。
- 修复：loader 的创建移进同一个 `try`，`dispose()` 只在实例创建成功后调用。`ReaderError` 不带 mark，只有字符的位置，就由这个位置换算出行和列，报为固定文字 "is not valid YAML"，绝不显示文件内容。没有扩大捕获的范围：仍只是这一次解析调用内的 YAML 错误和类型构造错误。

**测试**（离线）。
- 新增 7 个用例：
  - `tests/configs/test_origins.py`：文件问题增加"含 NUL"和"含垂直制表符"两种（各带占位凭据），分别作为非默认 bundle 和它引用的 profile（4 个用例）。结果是配置问题，定位到第 2 行，不泄露值，文件不变。相邻坏 bundle 的测试按坏的方式参数化为 `!!int` 和 NUL，NUL 一种是新增的（1）。
  - `tests/cli/test_setup.py`：默认 bundle 的文件或它的 profile 含垂直制表符时，`setup --plan` 按配置拒绝，定位到第 2 行（2）。这是升级目标读取默认 bundle 的方式。
- 修复前（克隆，生产代码为 45fdc13f，测试为本轮）：恰好新增的 7 个用例失败；同一批中 40 个原有用例通过，包括日期、`!!int`、覆盖值读取和覆盖值来源的用例。
- 变异（克隆，逐项改代码，只运行指定测试）：3 项全部被拦下：
  - loader 改回在 `try` 之外创建，也就是 45fdc13f 的写法（4 个测试）；
  - 不给出字符所在的行；
  - 不论实例是否创建成功都调用 `dispose()`。
- Host 的全部测试（`avatar-host/tests`）：1331 项全部通过（871 秒），测试前后 `git status --porcelain --ignored` 没有差异，checkout 中没有 `__pycache__`。改动只在 Host 的配置读取中，Agents、插件和 Core 不导入它，所以没有重跑这些部分的测试。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据，可以联网）。
- 构建：A11 `0.6.9-45fdc13fb168`（45fdc13f 的干净克隆）；B11pre `…-dirty.20261225102245`（同一克隆，根目录多一个不进任何包的标记文件，代码仍是 45fdc13f）；B11 `…-dirty.20261225102118`（工作区，`bundles.py` 与工作区逐字节相同；构建前后 checkout 不变）。
- 基础环境：与 §18.29 相同，A11 安装，`reference`（默认）和 `second`，`setup reference`。每个场景复制一份，都用 `alphaavatar upgrade`。
- 修复前（目标 B11pre）：
  - H1pre：默认 bundle 末尾加一行含垂直制表符：退出 1，`FAIL  Upgrade failed`，原因 `ReaderError at yaml.reader:143 in check_printable`，目标被清理掉。
  - H2pre：`second` 末尾加一行含 NUL：退出 0，`second` 列为未检查（`ReaderError`）。
  - H3pre：`broken`（复制 `second` 并加一行含 NUL），同时 `second` 的 voice profile 中有目标版本没有的 `stt.model_size`：`broken` 未检查；`second` 的检查"ended with 1, without its answer"，同样只能列为未检查。
- 修复后（目标 B11）：
  - H1：第一次退出 3，`WARN  Upgrade pending`，定位为 `configs/bundles/reference.yaml` 第 38 行"the file is not valid YAML"；目标保留在 `versions/` 中，current 不变，文件逐字节不变。改回原文件后，同一条命令复用已解包的目标完成升级（PASS · 8 runners）。
  - H2：退出 0，`WARN  Updated …; configuration to repair`，`Repair  second`，定位到第 38 行，没有列为未检查。
  - H3：退出 0，`Repair  broken, second`。`broken` 定位到第 38 行；`second` 定位到 voice profile 第 6 行，注明"profiles.voice of bundle second"。之后两个 bundle 的 `config check` 都退出 2，并给出同样的定位。
- 每次运行前后，应用主目录都逐字节相同；任何输出中都没有出现占位值。

**平台验证。** 本轮改动只在 Host 的配置读取中，没有重跑平台或发布流程；本机无法执行 macOS/iOS 验证。修复所在提交的 CI 由用户推送后按它自己的 SHA 核对。

**文档。** 配置指南和升级指南中"不是 YAML"已经包括这类字符，没有改。Roadmap CFG-05（中英）补上 45fdc13f 的 CI 和本轮的问题与修复。

**其他验证（本地）。** ruff check、ruff format（999 个文件）、`git diff --check` 都通过；check_docs：108 个文档，0 个问题；Roadmap 是对外发布的文档，从克隆构建了文档站：站点测试 76 项通过，check-export 的 858 个地址都可访问，CFG-05 的新文字在中英页面中都已生成，alphaavatar-docs 的受跟踪文件没有改动。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-25-upgrade-unit2-p4/`，README 逐项说明。本轮用完的沙箱、构建和克隆都已删除。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始下一单元。用户推送修复后，按新提交的 SHA 核对 CI。

### 18.31 4f25a882 的 CI 与 upgrade 单元收尾（2026-12-25）

**来由。** 用户让我把 §18.30 提交并推送，提交为 4f25a882。复审通过，解析边界的 P2 关闭。用户要求核对这个提交自己的最终 CI：未分配 runner、被取消或尚未执行的都不算通过，也不能用上一提交或本地结果代替；出现失败先查明原因并处理；通过后按实际交付范围关闭 upgrade 单元和 CFG-05，再开始 Setup（第 19 节）。

**4f25a882 的 CI**（按这个提交自己的 SHA 核对）

| 工作流 | run | 结果 |
|---|---|---|
| Docs site | 51785857786 | 第 1 次尝试通过 |
| Linux package | 51785857428 | 第 1 次尝试通过：构建基础包和能力 wheel；在干净机器上安装，CLI 创建并检查配置，Setup 规划、安装、检查并启用参考 bundle，已安装的 Host 的本机入口提供包内的 App |
| macOS bundle | 51785857396 | 第 1 次尝试通过，在 macOS runner（macos-15-arm64）上执行：构建开发 bundle 并临时签名，装进 Applications 后自检，运行时启动 Host（真实 Host 测试 2 项通过）；打开后 App 自己连上本机 Host，退出后服务停止，再次打开仍是同一个 Host；最后清理了检查安装的内容 |
| Quality | 51785857425 | 第 1 次尝试通过：1928 项全部通过（20 分 14 秒），即 45fdc13f 的 1921 项加 §18.30 新增的 7 项；同一步骤中测试前后的 `git status --porcelain --ignored` 比较通过；契约导出检查、导入与会话适配器检查通过 |
| iOS App | 51785857375 | 第 1、2 次尝试**未执行**：作业都没有分配到 runner（12:34:33 排队、12:49:35 取消；12:51:57 排队、13:06:58 取消），0 个步骤；GitHub 的注释为「The job was not acquired by Runner of type hosted even after multiple attempts」「Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times」。原因是托管 macOS arm64 runner 的容量，与代码无关，我两次重跑失败的作业。第 3 次尝试通过：在 runner（macos-26-arm64，Xcode 26.6）上执行，为 iOS 模拟器编译（Release，未签名，13:16:45–13:54:32，约 38 分钟），从源码启动真实 Host，在模拟器（iPhone 17 Pro）中分别在 App 运行时和冷启动时打开邀请链接，并收集了网络日志 |

五个工作流都在 4f25a882 上通过；iOS App 以第 3 次尝试为准，前两次不计为通过。本地结果不代替这里的任何一项。

**upgrade 单元收尾：实际交付的范围**（§18.17–§18.30）。
- 交接（单元 1）：构建在清单中声明它接受的交接修订号（现为 3），未声明或声明了其他修订号的目标被拒绝，没有备用流程；安装程序的锁一直持有，由执行器核对；`alphaavatar upgrade` 与目标版本的 `install.sh` 共用一个执行器，在已有的 setup 环境上不再丢下裸 base；事务记录落盘，任一进程被杀后由目标版本自己的代码恢复。
- 配置兼容性检查与修复指引（单元 2）：配置从不被改写。先更新程序，目标版本没有的设置不纳入规划；安装并校验后逐个检查每个 bundle，结果为通过、配置待修复或未检查，未给出结论的检查绝不当作通过；只有无法从配置判断要安装什么时，升级才停在待完成（退出码 3），保留目标，修复后用同一条命令继续。被拒绝的每个设置定位到读取它的文件、行和引用该文件的 bundle；加载无法作为配置读取的文件本身被指出，附行号，绝不显示内容；覆盖值是它放入的每个节点的来源。
- 验证：离线测试；在 bwrap 沙箱中用真实安装包验证 v0.6.9 正式版自己的配置经新安装程序升级，以及构建之间的升级（配置兼容、含目标版本没有的设置、含无法读取的文件、值使要安装的内容无法确定，各自修复后继续；下载中断、Ctrl+C、执行器被杀，各自重试）；每次运行配置都没有被改动；最终提交的 CI 如上。

**不属于本单元，留给后续单元的**（继续登记，不写成已完成）：
- 管理 API 自己读取配置 YAML 的边界（`configuration/files.py` 的 `_check_text`，以及 `layout.py` 和 `configs/settings.py` 写入设置时）仍只捕获语法错误：`2026-13-01` 这类其 YAML 类型容纳不了的值会返回 500。按用户的安排，在 Setup 单元 B 复用公共解析边界时修复（§19）。
- `application_paths` 中无法解析的 `application.home` 覆盖值仍是普通的 `ValueError`；profile 在加载和定位之间变得不可读时按空映射处理，没有测试；索引形式的覆盖设置（如 `[0]`）只按序号显示。
- 这些升级状态在 App 中的页面（待修复、待完成、未检查、失败）已记录、未实现，属于 Setup 单元 C 的"升级后的配置修复"流程。
- Setup 的图形化编辑与 YAML 无损保存仍是已规划、未实现（CFG-01，§18.27–§18.28），属于 Setup 单元 A–C。
- 发布基础设施（发布仓库、Mac runner、签名、公证与 secrets）继续延期到发布准备阶段。

**文档。** Roadmap CFG-05（中英）改为 done（2026-12），说明改写为实际交付的范围、验证和最终提交的 CI，并写明不属于它、留给 Setup 的部分；每一轮的 CI 细节留在本日志。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-25-upgrade-close/`（README 说明各文件：各 run 的记录、Quality 安装作业日志、macOS bundle 日志、iOS 三次尝试的作业记录和第 3 次的日志）。

**下一步。** 开始 Setup 单元 A（第 19 节）。

## 19. Setup：表单读取、无损保存与恢复、App 的三条流程（2026-12-25 起）

**来由。** 4f25a882 收尾 upgrade 之后（§18.31），用户安排 Setup 分三个单元推进，每个单元完成必要验证后停在 review，收到复审结论后再进入下一单元：
- 单元 A，Host 读取与图形回填契约：先核对现有接口和已签收设计，复用已有能力，补齐所属模块声明的配置、可选实现、参数、凭据需求及依赖信息；实际已保存的配置，包括手改 YAML 后合法的自定义模型、服务器和实现参数；字段来自哪个 bundle/profile、对应文件修订，以及共用 profile 的实际影响范围。Host 的 Setup 和管理 API 只负责通用交互与编排，不把模型、服务商、凭据或启动配置的硬编码搬进新接口。
- 单元 B，草稿校验、无损保存与恢复：只改明确编辑的字段并写回所属文件；保留注释、表单外字段、旧字段和其他未改内容（保留原文不等于放宽运行时严格校验）；外部修改时保留双方未冲突的改动，重叠的交给用户决定并重新校验；无法安全保留时阻止图形保存并提供原文入口；配置与凭据的保存顺序、部分失败和结果未知有明确行为；在这个单元复用公共解析边界，修复已登记的管理 API YAML 解析分类问题。
- 单元 C，App 对齐已复审通过的设计：首次 Setup、已有配置的图形化编辑、升级后的配置修复三条流程。

进行单元 A 时，用户又要求把 `avatar-host/alphaavatar/host/configs` 按功能嵌套，和单元 A 一起完成（§19.2）；`host/workspace` 保留原名；然后更新 README。

### 19.1 单元 A：Host 读取与图形回填契约

**核对现有接口和设计（只读）。**
- 已有、直接复用：
  - 管理 API 按修订号读写单个文件原文（`configs.read`、`configs.write`，409 修订冲突），凭据只给名称和来源；
  - Setup CLI 的 `describe`：能力开关、模型与服务器、凭据需求和本机推理依赖，都由已安装包的 schema 标记和 factory 给出（CFG-04）；
  - `choices`：每个选择实现的设置，以及 catalog 或已安装的实现；
  - `origins`：设置所在的文件、键和行，引用某个 profile 的 bundle（§18.26–§18.30）；
  - `capabilities`：所选内容需要的包，以及当前环境缺少的部分；
  - `view`：遮蔽凭据的安全投影。
- 设计文件（Setup 页，由设计 agent 维护，本轮没有修改）：
  - C24：读取实际原文（Host、bundle、所属 profile、完整路径、当前修订）；保留合法的自定义值；不用默认值代替缺失的证据；表单读取用户的 YAML，包括列表之外的合法值，显示来源和受影响的 bundle。
  - C25：Host 支持的影响范围、共享引用仍待实现。
  - 设计复审 "Saved configurations"：读取真实 YAML 和修订；保留列表之外的自定义模型和服务器；与首次 Setup 使用相同的模块字段和校验；显示所属 bundle/profile 和受影响的全部 bundle。
  - 设计复审 "Configuration and installation"：选择、凭据、依赖和不可用的原因由各模块经 Host 给出；参数放在高级设置里。
  - 设计说明第 11 节：Host 汇总当前环境和可安装的实现，只有一项也显示列表，缺少描述时不退回写死的目录；第 18 节：配置来源按完整标识区分，不从目录名拼出选项。
- 缺口：表单需要的声明和实际值没有经管理 API 提供；没有字段到文件和行的对应；没有共用 profile 的影响范围；没有可选实现的安装状态。

**实现。**
- `tools/setup/describe.py` 新增表单模式（请求带 `form`）：按 start 的方式严格读取已有 bundle，记下加载读到的每个文件的字节。答复包括：
  - 每一节写在哪个文件（bundle 本身或 `profiles` 放进来的 profile），以及 schema 给的标题和层；
  - 每个文件和引用它的全部 bundle，以及无法读取、因而不知道是否引用它的 bundle（`unread_bundles`）；
  - 每个选择实现的设置：写下的值（不论是否在可选项中），这台 Host 提供的每个实现是否已安装、由哪个包安装（`choices.parts`），以及 Host 能否安装包（`installs`，只有安装包有 catalog）；
  - 加载后的配置，凭据已遮蔽，每个所选部分的 `init_config` 按其实现自己的设置类型显示（`view.describe_application` 新增 `settings`，否则它是不分类型、整体隐藏文字的映射）；
  - Host 与 Avatar 各部分以及每个所选部分自己设置的 JSON Schema；
  - 文件里写下的每个键：按配置中的路径、所在行，以及值是否为插值（加载时解析，写回时不能当作写下的值）；读取用的是加载读到的那份字节，合并键（`<<`）带进来的键不会盖过同级写下的键；
  - 能力开关、模型、服务器和凭据需求（沿用 `describe`）；
  - 所选内容需要的包和当前环境缺少的部分（`resolve_capabilities` 与 `missing_requirements`）。
- 管理服务新增 Setup 组件（`service/management/components/setup/`）和两个只读接口，权限都是 manage：
  - `GET /api/setup/parts`：每个选择实现的设置可选的实现，在 Host 进程中读取；
  - `GET /api/setup/bundles/{name}`：一个 bundle 的表单，在子进程中用这台 Host 自己的解释器运行 `describe`，环境是 Host 启动时的环境；读取前后各取一次文件修订，不一致则拒绝（`config_changed`，409，`details` 中给出现在的修订）；配置无法加载时拒绝，并按 `config check` 的方式给出出错设置的位置（`config_refused`，422）；每个文件附上读取时的修订，每个凭据需求附上它会从哪里读取（与 `GET /api/credentials` 用同一套判断）。
- 契约：两个接口、两个拒绝代码和答复模型（`api/schemas/setup.py`）；`contract.json` 重新导出，协议修订变为 9d5a7bf88564f8cb；App 的 `generated.ts` 由 `pnpm protocol` 重新生成，合约测试用的真实 Host 答复由 `ALPHAAVATAR_RECORD_FIXTURES=1 pnpm test:integration` 重新录制（15 个文件，变化只有协议修订、请求 ID、时间、修订号等每次录制都不同的值，以及 §18.29 之后设置文件问题带上的行号）。

**发现并修复的既有缺陷：管理服务运行子命令时只读到输出的第一块。** `commands.run_command` 用一次 `stdout.read(MAX_OUTPUT)` 读取，而 asyncio 的 `read(n)` 只返回当时已到达的数据。输出超过约 64 KB 的命令（`config check`、Doctor 的 JSON 报告，以及表单）被截断，然后被当作"不是 JSON"拒绝（`command_output`）。在 4f25a882 上复现：1 KB 和 60 KB 完整读到，70 KB 和 200 KB 都被拒绝。修复：读到输出结束，上限仍为 32 MiB，超出部分读出后丢弃（命令不会因管道写满而阻塞），保留的部分不是 JSON，照旧拒绝。表单的请求经 stdin 传入（`request`）。

**报告、未修复：App 集成测试中一项与 Host 的实际结果不符。** `pages.integration.test.tsx` 的 "show each real run's failure…" 预期 Avatar 启动停在 "construct Host"（`ValueError`），而 Host 报告的是 "check the credentials"（`MissingCredentials`），因为测试启动的 Host 没有任何凭据。在 4f25a882 的干净克隆中同样失败（失败点不同：Avatar 一行的文字在等到读回之前不符），与本单元无关。CI 不运行集成测试。其余 87 项通过。

**设计相关。** 只读核对的画框中，没有发现设计 agent 的缺陷。待定一项：设计说明第 18 节要求按 Host 提供的描述列出每一节可选的 profile，并且"不得从目录名拼出选项"；但目前没有任何模块声明哪些 profile 可以放在哪一节。单元 A 只给出每一节现在的来源和层，可选 profile 的列表需要先定下判定方式（例如能按该节 schema 校验通过的 profile），属于设计与工程共同的问题。

**测试**（离线，新增 10 项；另有分层检查对 3 个新文件自动各一项）。
- `tests/setup/test_describe.py`（2）：
  - 手改的 bundle 按原样读回：列表外的模型（`default` 为空、`custom` 为真）、自己的服务器、一个实现参数、一条注释、删掉的设置（值取默认，`written` 中没有它）、合并键（同级写下的键优先，行号是它自己的）、手动关掉的部分（值为空而 schema 默认不为空）；每个键的行号；每一节所在的文件和层；共用 voice profile 的两个 bundle；读不了的 bundle；部分设置的 JSON Schema；依赖项。
  - 写在文件里的凭据被遮蔽、在整个答复中都不出现；插值被标出，显示的是解析后的值。
- `tests/setup/test_choices.py`（1）：catalog 中的实现和已安装的实现都列出，各自说明是否已安装、由哪个包安装；安装包之外只列已安装的，都没有包。
- `tests/management/setup/test_forms.py`（5）：每个文件的修订与 `GET /api/configs` 一致，每个凭据给出来源，答复能通过 `SetupForm` 校验，不含凭据值；无法加载的 bundle 按设置定位拒绝，不显示值，文件不变；读取期间文件被保存则拒绝，给出现在的修订；不存在的 bundle 和不合法的名字。
- `tests/management/operations/test_operations.py`（1）：命令经 stdin 收到请求，输出远超一次读取时完整读到。
- `tests/management/test_host_service.py`（1）：经本机 socket 和网络入口的 HTTP：没有凭据的网络请求 401；两个接口 200，答复里实现设置的字段名是 `schema`；不存在的 bundle 404。
- 修复前（4f25a882 的干净克隆，测试为本轮）：可以收集的 4 项全部失败（表单键缺失、`run_command` 没有 `request`、接口 404）；`test_choices.py` 和 `test_forms.py` 因为 `parts`、`SetupForm` 不存在而无法导入。另在同一克隆中单独复现了输出截断（见上）。
- 变异（克隆，逐项改代码，只运行指定测试）：20 项全部被拦下，包括：部分的值取默认而不取文件，profile 的键不放在所在节下，行号从 0 计，合并键带进的键盖过同级的键，读不了的 bundle 不列出，共用 profile 只列本 bundle，部分设置不按类型显示，写下的键带上值，插值不标出，读取期间保存仍然答复，配置被拒按 Host 失败处理，凭据来源不读，修订不是读到的那份，不存在的 bundle 照样读，输出只读一次，请求不经 stdin，可选实现只列已安装的，安装状态取自 catalog，路由未注册，`schema` 字段换名。逐项检查了失败原因与变异对应。

**其他验证（本地）。**
- Host 的全部测试（`avatar-host/tests`）：1344 项全部通过（单元 A 之后 12 分 48 秒；§19.2 的目录调整之后再跑一次，12 分 44 秒），即 4f25a882 的 1331 项加本单元的 13 项；两次测试前后 `git status --porcelain --ignored` 的差别只有测试期间我编辑的文档，checkout 中没有 `__pycache__`。
- App：`pnpm protocol --check`、`pnpm typecheck`、`pnpm lint` 通过；`pnpm test` 1514 项通过（重新录制后，两处写死的设置问题文字补上了 §18.29 之后的行号）；`pnpm test:integration` 87 项通过、1 项失败（上述与本单元无关的一项）。
- ruff check、ruff format（1011 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（9d5a7bf88564f8cb）、`git diff --check` 都通过；check_docs：108 个文档，0 个问题。
- 文档站从克隆构建：站点测试 76 项通过，check-export 的 858 个地址都可访问；Roadmap 和 Host 指南的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据，可以联网）。
- 构建：UA `0.6.9-4f25a8829832-dirty.20261225151247`，由工作区（含 §19.2 的目录调整）构建，App 的 Web 导出用这次重新生成的协议；构建前后 checkout 不变（导出留下的 `avatar-app/dist/` 已删除）。
- 场景：用新安装程序安装，`config init reference`，关掉人脸识别后 `alphaavatar setup reference`；之后手工修改：打开人脸识别（它的本机推理包未安装），在空的 `init_config` 中写入列表外的 STT 模型 `my-transcriber`、自己的服务器、VAD 阈值 0.42 和一条注释；另加共用 voice profile 的 bundle `second` 和读不了的 `broken`；`alphaavatar host start`，经本机 socket 请求，再 `host stop`。
- 结果：
  - `GET /api/setup/parts`：200（0.24 秒），`installs` 为真，每个实现给出 catalog 中安装它的包；character 没有可选的实现，列表为空。
  - `GET /api/setup/bundles/reference`：200（1.95 秒，约 104 KB）：列表外的模型（`default` 为空）、服务器和阈值都按写下的读回；STT 模型在第 11 行，`prompt` 没有写下、取默认值；voice profile 列出 `reference` 和 `second`，`broken` 列为读不了；各文件修订与 `GET /api/configs` 一致；人脸识别为开，依赖项指出缺 `alpha-avatar-plugins-persona[face]`（insightface 未安装）；凭据只给来源（environment），答复中没有占位值。
  - `GET /api/setup/bundles/broken`：422 `config_refused`，定位 `configs/bundles/broken.yaml` 第 2 行"is not valid YAML"。
  - Host 正常停止；配置目录的每个文件前后逐字节相同。

**平台验证。** 本单元只改 Host 和 App 生成的协议类型，没有重跑平台或发布流程；本机无法执行 macOS/iOS 验证。

**未完成、不属于本单元。** 单元 B（草稿、无损保存、冲突与恢复、管理 API 解析边界）和单元 C（App 的三条流程）；每一节可选 profile 的列表（见上）；未安装的实现没有设置 schema，要先装上才能读到，属于单元 C 的按需补装。

### 19.2 `host/configs` 按功能嵌套（与单元 A 一起完成）

**来由。** 用户要求把 `avatar-host/alphaavatar/host/configs` 按功能嵌套，与单元 A 一起完成；`host/workspace` 保留原名；然后更新 README，中文 README 用中文。

**布局。**
- `configs/files/`：`names.py`（bundle 与 profile 的命名、在应用主目录中的路径、`check_inside`）、`reading.py`（解析边界：`ConfigReferenceError`、`ConfigFileError`、`parse_document`、`read_config`、`read_overrides`、`read_regular`）；
- `configs/loading/`：`selection.py`（选哪个配置）、`composing.py`（层与 profile 的合成）、`loader.py`（严格校验、加载与还原）、`origins.py`（每个设置按加载的合成方式读自哪里）；
- `configs/credentials/`：`needs.py`（配置读取哪些凭据）、`sources.py`（值从哪里来、填充、已存凭据文件）；
- `configs/diagnosis/`：`problems.py`（加上 `format_failure`）、`capabilities.py`；
- `configs/schemas/application.py`（`ApplicationConfig`）；`configs/settings.py` 读写放在一起（`read_settings` 移入）；`template.py`、`view.py` 不变；
- `host/workspace/resolution.py`（原 `configs/paths.py`：应用主目录如何选定），`workspace/__init__.py` 导出它的两个函数。
- 对外入口 `alphaavatar.host.configs` 导出的名字不变；不保留旧路径别名，直接导入子模块的地方全部改为新路径（53 个文件由脚本改写，5 处按模块对象使用的测试手工改，另有两处写在测试脚本字符串中的导入）。

**与提交给用户的布局不同的几处，原因。**
- `_with_profiles` 与 `profile_references` 仍在 `loader.py`：它们用的是 `loader` 内部的 `_mapping`，移走就要复制一份。
- `_document` 改为公开的 `parse_document`，`_NAMES` 改为 `NAMING`：`settings.py` 和后面的单元 B 都要用。
- 拆出的新文件按规则不写模块 docstring：`bundles.py`、`credentials.py` 原来的说明移进 `compose_profiles`、`check_bundle_name`、`load_environment`、`write_credentials_locked` 的 docstring。
- `credentials/sources.py` 在 `load_credentials` 里再导入 `default_credentials`，与拆分前一样在调用时读取（升级测试在子进程中替换它）。
- 测试：`tests/configs/` 下按功能分到 `loading/`（bundles、loading、origins、discovery）、`credentials/`、`diagnosis/`，`test_template.py`、`test_projection.py` 留在上层。`test_bundles.py` 没有拆：它的 16 个测试大多经 `config init` 一路走到选择和合成，共用同一组辅助函数，按测试拆开只会复制这些辅助函数，所以整体放在 `loading/`。

**文档。** `avatar-host/README.md` 与 `README-zh.md` 的包结构列出 `configs/` 的子目录、`workspace/` 的作用和管理服务的 Setup；中文版的注释改为中文。用户又要求其他包的中文 README 也改：avatar-agents、avatar-core、avatar-rtc 中文版结构块的英文注释都改为中文（avatar-app 原本就是中文）。配置指南（中英）的诊断示例模块路径改为 `alphaavatar.host.configs.loading.loader`；问题记录 O-39（中英）中的 `configs/loader.py` 改为 `configs/loading/loader.py`。工作流的路径过滤是 `host/configs/**` 和 `host/workspace/**`，新的子目录都在其中，不用改。

**验证。** 见 §19.1：调整之后 Host 全部测试 1344 项通过，静态检查、契约检查和文档站构建都在调整之后进行；真实安装包也由调整之后的工作区构建。目录调整只搬移代码、不改行为，没有另做变异检查。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-25-setup-unit-a/`（README 逐项说明）。本轮用完的沙箱、安装包、导出、克隆和备份都已删除。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B。用户推送后，按那个提交的 SHA 核对 CI；本单元的改动会触发 macOS bundle 和 iOS App，能否执行取决于是否分配到 runner。

### 19.3 03e84ddb 复审：表单的选择与环境读取、Host 会话后端的设置、共用 profile 的实际影响范围（2026-12-26）

**来由。** 用户推送单元 A 与 §19.2 的目录调整，提交为 03e84ddb。独立复审结论：Upgrade 收尾的结论保留；单元 A 还有三组 P2，修复后再次 review，暂不开始单元 B。另要求把 profile 候选的交接缺口记录清楚。

**03e84ddb 的 CI**（按它自己的 SHA 核对；证据 `ci/`）。
- Docs site（51915354732）：通过。
- Linux package（51915354426）：app、build、verify 三个作业都通过。
- macOS bundle（51915354411）：在 macos-15-arm64 上执行并通过；装进 Applications 后运行真实 Host 的测试（RealHostTests）通过。
- Quality（51915354464）：通过；离线测试 1941 项通过（16 分 43 秒），测试前后 checkout 比较通过；App 的单元、合约和 UI 测试 1514 项通过。
- iOS App（51915354369）：第 1 次尝试即分配到 runner 并通过（macos-26-arm64，Xcode 26.6）：为模拟器编译 07:36:37–08:14:40；从这份源码启动真实 Host，在 iPhone 17 Pro 模拟器中分别在 App 运行中和冷启动时打开邀请链接。
- 五项都按 03e84ddb 自己的 SHA 通过。

**问题与复现**（修复前的源码即 03e84ddb；回归测试在其上的结果见“测试”）。
1. 表单的子进程直接 `load_application(source, files=files)`：没有读取 .env 文件和已存凭据，也没有把它们传给加载。凭据只在 .env 或已存凭据中时（例如 MCP 服务器头部 `Bearer ${oc.env:GITHUB_PAT}`），正常启动能够加载，表单却返回 422 `config_refused`。
2. `SetupService.form()` 用读取前的快照判断 bundle 是否存在；`snapshot()` 把读取错误（如 `PermissionError`）也当作空快照，存在但不可读的 bundle 因此被报成 404 `not_found`。
3. 表单直接构造 `ConfigSource`，跳过了正常选择流程的 `check_inside`：通过链接指向应用主目录之外的 bundle 照样被读取。这是选择检查的缺失，与已登记的 O-39（检查与读取之间的时序竞态）不同。
4. `_own(avatar)` 只处理 Avatar 的实现，没有 Host 的会话后端：`host.rtc.init_config` 按不分类型的映射处理，`connection_mode`、`room_name`、`device_id` 等普通字符串都显示为 `[hidden]`，表单也没有它的设置 schema。
5. `referencing()` 按 profile 的逻辑名称汇总引用者：alpha 引用 `shared/voice`、beta 引用 `alias/voice`（`alias` 是指向 `shared` 的合法目录链接），两者读的是同一个文件，表单却只列出 alpha。`config check` 定位出错设置时用同一函数，“引用该文件的 bundle”也少列了 beta。

**修复。**
- 选择：从 `select_configuration` 抽出 `select_bundle(paths, target, settings)`，即 bundle 部分的标准选择（默认 bundle、不存在即拒绝、`check_inside`）；`select_configuration` 先判断是否为文件参数，再在 overrides 选定的主目录中调用它，行为不变。
- 环境：`load_environment(overrides, paths=None)` 可以直接给出主目录；不给时仍按 overrides 选定，行为不变。
- 子进程（`tools/setup/describe.py` 的 `_form`）：在请求所属的 Host 主目录中，先 `load_environment(paths=...)`（.env 文件，然后是该主目录的已存凭据，与 start 相同的读取和优先级：进程环境、.env、已存凭据，空值或空白视为未设置），再 `select_bundle`，最后 `load_application(source, (), settings, files=...)`，配置中引用的凭据按 start 的方式填入并对日志隐藏。读取不写任何文件、不改设置，进程环境的改动只在子进程中。
- 管理服务：`files.config_bytes(paths, kind, name)` 是 `configs.read` 原有的读取与分类（名称不合法或文件在所属目录之外为 `invalid_name`，不存在为 `not_found`，无法读取为 `unreadable`），`read_config` 改为调用它；`SetupService.form()` 读取前先用它分类，之后的快照里没有这个 bundle（期间被删除或变得不可读）时按 `config_changed` 拒绝。契约中 `setup.form` 的错误加上 `unreadable`，协议修订变为 cfb2185c5b126d7a。
- Host 会话后端：新增 `_hosted(config.host)`，按 `HostConfig.selections()` 找到每个选择会话后端的部分（类型为 `SessionConfig`），用已有的 `session_settings(backend)` 读取并校验其设置；表单的 `values` 中 `host.rtc.init_config` 按该类型显示（普通设置显示实际值，按键名判断为凭据的仍遮蔽），`settings` 中多出 `host.rtc.init_config` 一项，给出实现和 JSON Schema。没有写 LiveKit 专用的字段表。
- 共用 profile：`origins.profile_file(paths, name)` 给出一个 profile 名称实际读取的文件（解析路径上的链接）；`referencing()` 改为按实际文件汇总引用它的 bundle；表单、`locate`、`locate_file` 都按实际文件查找。显示仍用各 bundle 写下的逻辑名称（表单中文件的名称、`config check` 中的文件路径都不变），只是引用者按实际文件判断；目录链接仍是合法用法，没有禁止。
- 真实安装包中又发现一处（见下）：`referencing()` 经链接读取 bundle 时不做选择检查，指向主目录之外的 bundle 链接（start 拒绝选择它）也被算作读取该 profile 的 bundle。改为与选择一样先 `check_inside`，这样的 bundle 不再计入。

**profile 候选的交接缺口（记录，本轮不实现）。**
- 已有：
  - 各部分的 schema 用 `profile(layer)` 标记声明哪些部分可以由 profile 填写，以及它的层（`composing.layers()`、`profile_sections()`，共 12 个部分）；
  - `GET /api/configs` 列出主目录中所有 profile 的名称和修订；
  - 表单给出每个部分现在写在哪个文件（`sections`，附层）、每个文件的修订和实际读取它的全部 bundle（`files`），以及每个部分的 JSON Schema（`schemas`）。
- 缺少的契约：哪些 profile 可以填入某个部分，以及每个候选的适用信息（它选择的实现、需要安装的包、哪些 bundle 在用）。设计说明第 18 节要求 Host 提供这些，App 只显示，且不得从目录名拼出选项。
- 不能只靠校验判断：12 个可由 profile 填写的部分全部接受空 profile（`{}` 按默认值校验通过），所以“能按该部分的 schema 校验通过”会把同一个 profile 列为所有部分的候选。§19.1 中提到的这个判定方式因此不够，需要另外的声明。
- 后续补齐位置：
  - 声明由各模块给出，Host 不维护 profile 文件名清单，例如在部分的 schema 标记中声明它的 profile 须满足的约束；具体声明方式待定。
  - Host 据声明在 `host/configs` 中计算通用候选，由 Setup 的管理 API 答复。
  - App 只显示结果。
  - 设计文件的相应画框由设计 agent 修订。
- 这项契约须在单元 B、C 接入前补齐。当前表单只按原样读取每个部分的来源，不能写成已完整支持 profile 切换；Roadmap CFG-01 和 Host 指南已按此改写。

**本轮发现、只报告未修复。**
- 表单和 Setup CLI 的 `needs` 都只列出各部分声明的凭据（`configuration_needs`）和会话后端的凭据；MCP 服务器头部插值读取的凭据（如 `GITHUB_PAT`）不在其中，表单无法提示需要它、它从哪里读取。
- MCP 的 `servers` 是不分类型的映射，表单的 `values` 中它的每个字符串（包括 `url`）都显示为 `[hidden]`，目前无法回填 MCP 服务器。
- bundle 本身经链接共用（`bundles/b.yaml` 指向 `a.yaml`）时，表单中 bundle 文件的引用者只列出所选的 bundle；本轮只处理了 profile。
- 所选部分的包没有安装时（例如手工加上 MCP 服务器，而 setup 当时因为没有服务器而没装 MCP），表单子进程的严格加载报 `MissingCapabilities`；它不算配置本身的问题，服务因此返回 500 `internal`，表单读不到这个 bundle。在 03e84ddb 上同样如此。
- `GET /api/configs`（`files.list_configs`）逐个 `read_bytes()` 计算修订，没有处理读取错误：主目录中只要有一个 bundle 不可读，整个列表就返回 500。它还会把指向主目录之外的 bundle 链接列为 bundle，而 start 拒绝选择它。两处都是既有问题，代码本轮没有改动。
- 表单之外的 `describe` 请求（Setup CLI、upgrade 读取已有 bundle）仍直接构造 `ConfigSource`；它们的调用方是否都先按 start 的方式选择，本轮没有核对。

**测试**（离线；新增 7 个测试函数，共 13 项）。
- `tests/management/setup/test_forms.py`（真实子进程）：
  - 凭据只在 .env 文件中、只在已存凭据中、在 Host 环境中为空值而 .env 中有值，三种情况表单都能加载；答复中没有任何凭据值；读取前后所有文件逐字节不变。
  - 无法读取的 bundle 返回 `unreadable`，不再是 `not_found`。
  - 指向主目录之外的 bundle 链接返回 `invalid_name`；指向主目录内另一个 bundle 的链接照常读取，按选择时的名称显示。
- `tests/setup/test_describe.py`：
  - Host 会话后端的设置按其 schema 显示实际值，`settings` 中有它的实现和 JSON Schema，环境中的 LiveKit 凭据不出现在答复中；
  - 子进程自身的选择同样拒绝指向主目录之外的 bundle，不读取链接指向的文件；
  - 普通共用、经目录链接共用、互不共用三种情况，各自的表单列出实际读取该文件的 bundle；另有一个指向主目录之外的 bundle 链接读取 alpha 的 voice profile，三种情况下都不被列出。
- `tests/configs/loading/test_origins.py`：beta 经目录链接引用 alpha 的 voice profile，profile 中的设置出错、profile 文件本身无法解析，两种情况下 `config check alpha` 和 `config check beta` 都列出 alpha 和 beta。
- 修复前（生产代码取 03e84ddb，本轮修改和删除的生产文件按 03e84ddb 放回，测试为本轮最终版本）：12 项失败，原因都是对应的问题（422、`not_found`、越界链接未被拒绝、`[hidden]`、少列 beta、多列主目录之外的 bundle 链接）；1 项保持类用例通过（主目录内指向另一个 bundle 的链接）。
- 变异：14 项全部被拦下，逐项检查了失败原因：
  - 加载不传凭据读取的结果；
  - 不读 .env；
  - 环境读取忽略给定的主目录；
  - 子进程的选择不经检查；
  - 选择去掉 `check_inside`；
  - 服务不先分类；
  - 不可读报成不存在；
  - 表单不含 Host 的设置；
  - Host 设置的类型判断反转；
  - 引用者按逻辑名称汇总；
  - 引用者计入主目录之外的 bundle 链接；
  - `locate` 按逻辑路径查找；
  - `locate_file` 按逻辑路径查找；
  - 表单的文件按逻辑路径查找。
- 第一次变异有 2 项未被拦下：最初的用例同时存了凭据，`load_credentials` 已经按已存凭据的名称从 .env 填入，加载时传不传 `settings`、读不读 .env 都看不出差别。于是把用例拆成三种互不重叠的情况，并给子进程的环境加上 `HOME`，使“忽略给定主目录”的变异读到的是测试自己的空目录，而不是这台机器用户真实的应用主目录。

**其他验证（本地，都在 §19.4 的移动之后）。**
- Host 的全部测试（`avatar-host/tests`）：移动之后 1357 项通过（13 分 06 秒）；`referencing()` 的修复之后再跑一次，1357 项通过（13 分 09 秒）。`git status --porcelain --ignored` 前后比较：第一次只差测试期间我编辑的 App `generated.ts` 和本日志，第二次完全相同；checkout 中没有 `__pycache__`。
- 静态检查：ruff check、ruff format（1012 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（cfb2185c5b126d7a）、`git diff --check` 都通过；check_docs：108 个文档，0 个问题。
- App：`pnpm protocol` 重新生成 `generated.ts`（协议修订和 `setup.form` 的 `unreadable`），`--check`、typecheck、lint 通过；重新录制前 `pnpm test` 有 2 项因录制的答复带着旧协议修订而失败；`ALPHAAVATAR_RECORD_FIXTURES=1 pnpm test:integration` 重新录制 13 个文件（变化只有每次录制都不同的值和协议修订），87 项通过、1 项失败（§19.1 已报告的那一项）；之后 `pnpm test` 1514 项通过。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；Host 指南、Roadmap、编码规范和 Host 架构页的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）。
- 场景：用新安装程序安装，`config init reference`；setup 之前写入一个 MCP 服务器，头部读取只在 Host 工作目录 .env 中的 `GITHUB_PAT`，会话后端改为直接连接房间 `studio-7`、设备 `kitchen-display`；关掉人脸识别后 `alphaavatar setup reference`。之后另加：bundle `stored`，它的 MCP 服务器读取 `CODE_PAT`；bundle `second`，经指向 reference 目录的链接 `profiles/linked` 读取 voice profile；不可读的 `locked`；指向主目录之外文件的 `escape`；指向 `reference.yaml` 的 `alias`。然后 `host start`，经本机 socket 请求，最后 `host stop`。
- 第一次（`ur1`）把 MCP 服务器加在 setup 之后，setup 没有安装 MCP，表单返回 500（`MissingCapabilities`，见“只报告”）；调整顺序后第二次（`ur2`）结果都符合预期，只有 voice profile 的引用者里多了 `escape`，于是修复 `referencing()`（见“修复”），由最终工作区重新构建后再跑一次（`ur3`）。
- 最终安装包 `0.6.9-03e84ddbebab-dirty.20261226083518` 的结果：
  - `reference`：200；会话后端设置读回 `direct`、`studio-7`、`kitchen-display`，`settings` 中有它的实现和 JSON Schema；`GITHUB_PAT` 既不在 Host 的环境中，也没有存储，只在 .env 中；voice profile 的引用者为 `alias`、`reference`、`second`；`locked` 列为读不了；各文件修订与 `GET /api/configs` 一致（13 个文件）。
  - `stored`：存入 `CODE_PAT` 之前 422 `config_refused`，定位到 `tools.mcp.servers.docs.headers.Authorization`；经 `PATCH /api/credentials` 存入之后 200。
  - `second` 200（经目录链接）；`alias` 200；`locked` 500 `unreadable`；`escape` 400 `invalid_name`；`absent` 404 `not_found`。
  - 任何答复和 Host 日志中都没有凭据值；主目录中的配置文件前后逐字节相同，变化的只有凭据存储写入的设置和 Host 第一次启动写下的身份与操作记录。
- 每次构建前后 checkout 不变（导出留下的 `avatar-app/dist/` 已删除）；三个沙箱和两个安装包用完即删。

**平台验证。** 本轮改的是 Host、文档、工作流的路径过滤和 App 生成的协议类型；平台 CI 待推送后按新提交的 SHA 核对，与 03e84ddb 的结果分开记录；本机无法执行 macOS/iOS 验证。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-26-setup-unit-a-review/`（README 逐项说明）。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B。用户推送后，按那个提交的 SHA 核对 CI，与 03e84ddb 的结果分开记录。

### 19.4 `ApplicationConfig` 与 `HostConfig` 的位置（与 §19.3 一起完成）

**来由。** 用户指出 `configs/schemas/application.py` 和 `service/application/host_config.py` 的位置不符合已定的规则（`docs/coding-conventions.md`“数据类型、枚举和配置”：配置不属于 schema，配置对象留在其所有者处，被其他配置组合的以 `<主题>_config.py` 命名）。
- `ApplicationConfig` 在 4f25a882 是 `configs/application_config.py`。§19.2 调整目录时，我把它当作数据类型移进了 `configs/schemas/`，而规则正是拿它作反例：这是 §19.2 的错误。
- `HostConfig` 是 bundle 的整个 `host` 部分：由 `ApplicationConfig` 组合，由 `host/configs` 的加载器读取，又组合了 sessions、processes、execution、log、tools/doctor 各自的配置。放在 `service/application/` 中像是 application 服务私有的配置，而这个目录只读取其中的 health。规范原来的说法“Host 应用旁的 `host_config.py`”也含糊。

**调整**（用户确认后，与 §19.3 一起完成；用文件系统移动，不留旧路径别名）。
- `configs/schemas/application.py` → `configs/application_config.py`，并从 `configs/schemas/__init__` 去掉；`alphaavatar.host.configs` 照旧导出 `ApplicationConfig`。
- `service/application/host_config.py` → `configs/host_config.py`（`HostConfig`），与 `agents/configs/avatar_config.py` 对应。
- `HealthConfig` 拆出为 `service/application/health_config.py`，放在唯一读取它的 `health.py` 旁边，与 `session_config.py`、`process_config.py`、`execution_config.py` 的放法一致。
- 导入全部改为新路径：生产代码 16 个模块，测试 2 个；ruff 重新排序导入。
- iOS App 和 macOS bundle 工作流的路径过滤列的是运行中的 Host 加载的模块：其中的 `service/application/host_config.py` 改为 `health_config.py`，`configs/host_config.py` 已包含在 `configs/**` 中。`test_the_host_modules_a_running_host_loads_start_both_apple_bundle_checks` 核对通过。
- 文档：规范中英文第 48 行改为：`host_config.py`、`application_config.py` 在 `alphaavatar.host.configs`，只由 Host 某个部分读取的配置（如 `health_config.py`、`session_config.py`）留在该部分的目录中；Host README 中英文的结构树加上这两个文件。§19.2 的记录不改写，以本节为准。

**验证。** 只搬移代码、不改行为，没有另做变异检查。移动之前开始的一次 Host 全量测试在 31% 时停止（移动文件会让它的子进程测试失败）；全量测试、静态检查、App、文档站和真实安装包都在移动之后进行（§19.3）。

### 19.5 a0e00fe5 复审：缺包的读取、MCP 服务器的回填与凭据需求、bundle 文件本身共用的影响范围（2026-12-26）

**来由。** 用户推送 §19.3–§19.4，提交为 a0e00fe5。复审结论：原三组 P2 关闭，ApplicationConfig、HostConfig、HealthConfig 的迁移和 Apple 工作流路径过滤未发现新问题；单元 A 还需补齐三项 P2，暂不开始单元 B。profile 候选契约继续登记，作为 B、C 接入前的独立小单元，本轮不启动。进行中用户又确认了三点：插件自己读取的设置合并为一个通用声明 `settings()`（MCP 同时声明 `init_config` 和 `servers`），加载时同样校验 MCP 服务器，并迁移相应的共用测试样例；`read` 保持公开；凭据需求这轮保留由 `credentials(...)` 标记声明、Host 通用读取的做法。

**a0e00fe5 的 CI**（按它自己的 SHA；证据 `ci/`）。
- Docs site（51925914157）、Linux package（51925913637）：第 1 次即通过。
- Quality（51925913651）：第 1 次即通过；离线测试 1954 项通过（19 分 47 秒），checkout 比较通过；App 的测试 1514 项通过。
- iOS App（51925913643）：第 1 次即通过（macos-26-arm64，Xcode 26.6）：为模拟器编译 09:12:35–09:34:45；真实 Host，在 iPhone 17 Pro 模拟器中于 App 运行中和冷启动时打开邀请链接。
- macOS bundle（51925913720）：
  - 第 1 次在 macos-15-arm64 上执行，构建和安装通过；“装进 Applications 后运行真实 Host”这一步 10 分钟超时。上传的完整进度文件显示两个真实 Host 测试都已走到最后的 tear down，卡在第二个测试收尾时的 `supervisor.stop()` 或其后。
  - 排查：03e84ddb 及之前的提交这一步都通过，a0e00fe5 没有改 Host 的停止路径。在 Linux 上按测试的顺序（启动 Host、经 socket 读取、`host stop`、再启动、再读取、`host stop`、`host locate`）连续 8 轮 16 次，每次 0.7 秒内停下并退出，没有复现。
  - 第 2 次没有分配到 runner（runnerName 为空、0 个步骤，15 分钟后取消），属于未执行。
  - 第 3 次在 macos-15-arm64 上执行并通过：真实 Host 测试 10:01:18–10:02:08；打开 App、它自己连接这台电脑的 Host、退出后服务停止、再打开仍是同一个 Host，10:02:09–10:02:27。
  - 结论：a0e00fe5 的 macOS bundle 最终通过；第 1 次的卡住未能复现、原因不明，记录为偶发，以后若再出现，需要在收尾时拿到 Host 和 swift test 的进程状态。

**问题与复现**（修复前的源码即 a0e00fe5；回归测试在其上的结果见“测试”）。
1. 所选插件的包没有安装时（例如手工把 VAD 改成尚未安装的实现），表单子进程的严格加载报 `MissingCapabilities`，不算配置本身的问题，服务因此返回 500 `internal`。
2. MCP 的 `servers` 在 Agents 层是不分类型的 `dict[str, dict[str, Any]]`；每个服务器的 schema（`MCPServerConfig`：`url`、`headers`、`transport`、`instruction`、各项超时）只在 MCP 插件里，由 runner 启动时才校验。表单只能按不分类型的映射显示，每段文字都是 `[hidden]`。服务器头部读取的凭据（`${oc.env:NAME}`、`<NAME>`）也不在 `needs` 中，`needs` 只来自各部分声明的凭据（`configuration_needs`）。
3. bundle 文件本身经链接共用时（`beta.yaml` → `alpha.yaml`），alpha 的表单只报告 alpha；而更新 `alpha.yaml` 后 beta 也读到新内容。反过来，按 beta 的名称保存（`configs.write`，`write_text_atomic` 在链接所在目录写临时文件再 `replace`）替换的是链接本身，alpha 不受影响：两种修改的影响并不相同。

**修复。**
- 缺包的读取（只补读取契约，正常启动不变）：
  - `load_application` 和 `validate_application` 新增 `unserved`：给出时，没有已安装的包提供的选择记在其中，不拒绝；那些部分自己的设置和 `runtime.inference` 因此不校验（后者要按所有部分的 runner 判断）。start、`config check`、Doctor 都不传它，照旧拒绝。
  - `capabilities.unserved_parts` 给出每一项：所在设置、能力类型、实现、问题、是否没有任何已安装的包声明它（`missing`；否则是声明它的包加载不了）、能提供它的包（缺失时取 catalog 的要求；加载不了时取声明它的包及其未满足的依赖；都不知道时为空），以及这台 Host 的 Setup 能否安装这个包（`installs`，即是否在 catalog 的要求中）。
  - 表单新增 `unavailable` 列出这些选择；`settings` 中它们的 `init_config` 标为 `available: false`、`schema: null`，值按不分类型的方式显示（数字照常，文字遮蔽），不伪造 schema。
  - 能力开关的 `_uses` 改为按 `resolve_plugins` 已规划的 runner 计算，不再调用严格的 `plan_inference_runners`（缺包时会抛错）；配置完整时两者给出的 runner 相同。
- 插件自己读取的设置，合并为一个通用声明：
  - `AvatarModulePlugin.settings()` 不再带参数，按键给出部分中由插件自己读取的设置及各自的类型：`init_config` 用其设置模型；由它逐项读取的映射用 `dict[str, <每项的模型>]`。`read(key, value)` 按声明读取其中一项（pydantic `TypeAdapter`，每个类型只建一次）。原来的 `settings(init_config)` 和本轮先加的 `entries()` 都已删除，没有保留旧接口。
  - 11 个插件的 `settings(init_config)` 原本都是一行 `Model.model_validate(init_config)`，各自改成一行声明，`get_plugin`、`credentials` 中的读取改用 `read`。MCP 声明 `{"init_config": MCPSettings, "servers": dict[str, MCPServerConfig]}`：`MCPSettings` 没有字段、`extra="forbid"`，原来 `get_plugin` 中“不接受 init_config 选项”的检查删除，改由加载在 `tools.mcp.init_config.<键>` 处拒绝。
  - `resolve_plugins` 加载时校验每个已选插件声明的每项设置，出错时定位到所在部分（`tools.mcp.servers.docs`），错误中不带任何输入值；校验后的值按键保存（`PluginSelection.settings` 的键改为键元组，如 `("voice", "stt", "init_config")`）。随之改用这些键的地方：`settings_tasks`、`config check` 的摘要（一个部分的开关取自其实现读取的每个模型）、Doctor 场景摘要中语音实现的 `asked` 值、`config init`/setup 写 profile 时按实现声明的每个模型写出默认值（`template._implementation`；逐项读取的映射没有默认值可写）。
  - 行为变化：MCP 服务器现在在加载时校验，`config check` 和 start 会在启动前拒绝插件不接受的服务器（如 URL 中嵌入用户名和密码、远程用 http），定位到它的设置，不显示值；此前要到 runner 启动时才失败。只在 MCP 被创建（选中且有服务器）时校验。
  - 共用测试样例 `config_samples.CONFIG` 中故意带凭据的 URL（`https://user:<口令>@mcp.invalid/x?key=<值>`）因此被拒绝，改为只在查询参数中带凭据（插件允许，输出边界去掉查询参数）；`SECRETS` 去掉不再使用的 `url`。
  - Host 自己的会话后端插件（`SessionPlugin.settings`）属于另一类插件，这次没有改动。
- MCP 服务器的回填与凭据需求：
  - `setup_marks.SECRET`：值是凭据或可能含有凭据的设置，不论其中的键叫什么。`MCPServerConfig.headers` 带上它；视图（`view._model`）对带这个标记的字段遮蔽其中每段文字，保留键。否则像 `X-Region`、`X-Signature` 这类名字普通的请求头会按类型原样显示。
  - 表单按声明的类型显示每项设置（`view._settings`：模型按字段，映射逐项）：服务器的普通字段显示实际值，`url` 经输出边界去掉 userinfo、查询参数和片段；`settings` 中给出每项声明的位置、实现和 JSON Schema。
  - 凭据需求：`needs.setting_credentials(written)` 按 Agents 层 `MCPConfig.servers` 已有的 `credentials("Authorization")` 标记，在写下的配置中找出所在部分被选中时读取的凭据：所列键下文本中的每个 `${oc.env:NAME}`（给了默认值的不是必需），以及其中任何位置的每个 `<NAME>` 占位符；`purpose` 为读取它的设置的位置。`load_application` 新增 `credentials` 收集它们，表单把它们与各部分声明的凭据合并（`merged_needs`），服务照旧附上每个凭据的来源。
  - 为什么不经插件的 `credentials(section)` 声明：它拿到的是加载后的 section，那时 `${oc.env:NAME}` 已被插值成值，`<NAME>` 也已在校验时换掉，变量名都不在了；start 在插值之前填凭据，靠的也是这个标记。按用户的决定，“凭据统一由插件的 `credentials()` 声明，加载在插值之前就解析插件”登记为以后的独立改动。
- 共用文件的影响范围（按实际文件，bundle 和 profile 一样）：
  - `origins.references` 给出主目录中每个 bundle（与选择一样先 `check_inside`）读取的每个文件，按它写下的名称：它自己的文件，以及 `profiles` 中的每个 profile；`referencing` 改为基于它。
  - `origins.sharing(paths, path, found)`：`bundles` 为实际读取该名称所指文件的每个 bundle，修改那个文件对它们都生效；名称本身是链接时，`link` 给出它指向的文件在主目录中的名称（不在所属目录中时为空）和经这个链接读取的 bundle，按这个名称保存会替换链接，只影响它们。“经这个链接读取”沿链接逐级解析（`_passes`：链接指向链接时也算）；目录链接不算名称本身是链接，经目录链接保存会写进真实目录，影响所有读取者。
  - 表单的 `files` 每项为 `name`、`revision`、`bundles`、`link`。
- 契约：`SetupForm` 新增 `unavailable`；`PartSettings` 增加 `available`，`schema` 可为空；`FormFile` 增加 `link`（`FileLink`）；`NeededCredential` 的说明包括设置中引用的凭据。协议修订变为 afce8a96277378a4。

**本轮发现、只报告未修复。**
- 插件指南说带 `credentials(...)` 标记的设置读取的凭据会在 setup 的 05 Credentials 询问；实际 setup CLI 的需求只来自 `configuration_needs`，不包括 MCP 头部读取的凭据。这轮只把它们补进了表单。
- `avatar-agents/alphaavatar/agents/runtime/plugin/module.py` 中我写的 `entries()` docstring 在 17:37 被换成了一个字符 `≈`，时间在一次测试运行期间，不是我的脚本写的；我按原文恢复（这个方法后来在合并中删除）。若是编辑器自动保存所致，请留意。
- macOS bundle 第 1 次在收尾时卡住（见上），原因未查明。

**测试**（离线）。
- 新增（修复前在 a0e00fe5 的源码上失败）：
  - `tests/management/setup/test_forms.py`（真实子进程）：选择了未安装实现的 bundle 照常读取（不再是 500），该选择列在 `unavailable` 中、其设置标为不可用，文件逐字节不变；beta 链接到 alpha 的文件、gamma 链接到 beta、delta 的 voice profile 链接到 alpha 的：每个文件列出所有读取者，链接名称给出目标和经它读取的 bundle（链接的链也算），读取前后文件和链接都不变；然后按 alpha 的名称保存，beta、gamma 都读到新内容，按 beta 的名称保存，链接被替换、alpha 不变、gamma 读到 beta 的新文件。
  - `tests/setup/test_describe.py`：选择了未安装实现的 bundle：一项由 catalog 安装（`package`、`installs` 为真），一项没有包提供；它们的设置标为不可用，其余部分照常带 schema，未分类型的值中文字遮蔽；start 照旧拒绝；文件不变。MCP 的服务器按声明显示：`url`（去掉查询参数）、`transport`、`instruction`、`max_tools`，请求头不论名字一律遮蔽，`settings` 中有 `servers` 的声明和每项的 schema，MCP 的 `init_config` schema 没有字段；`GITHUB_PAT`、`CODE_PAT` 进入需求，`purpose` 为读取它的头部；MCP 关闭后两者都不再需要；任何凭据值都不在答复中。
  - `tests/configs/loading/test_origins.py`：插件不接受的服务器（URL 带用户名和密码）在加载时被拒绝，定位到 `tools.mcp.servers.docs` 及其文件和行，口令和请求头的值都不显示；MCP 被创建时，写在它 `init_config` 中的选项在加载时被拒绝，定位到 `tools.mcp.init_config.depth`。
- 修改（修复前同样失败）：凭据三种情况的用例改为同时检查 `needs` 中有 `GITHUB_PAT`、来源和读取它的头部；主目录内链接的用例改为期望 `["alpha", "linked"]` 和 `link`；共用 profile 的三种情况都检查目录链接下 `link` 为空。
- 迁移到新接口：`test_setup_marks.py`（检查每个声明的模型的标记，映射中每项的模型也在内）、`test_template.py`、`test_discovery.py` 的探针插件、语音插件的两个测试文件；`config_samples` 的 URL。
- 修复前（本轮修改的生产文件按 a0e00fe5 放回，测试为最终版本）：13 项失败，原因都对应问题（`KeyError: 'GITHUB_PAT'`、`['linked'] == ['alpha', 'linked']`、“Setup could not read the bundle”、`['alpha'] == ['alpha', 'beta', 'gamma']`、`MissingCapabilities`、`[hidden]`、`KeyError: 'link'`、`config check` 返回 0 而不是 2）；1 项保持类用例通过（指向主目录之外的链接被拒绝）。
- 变异：19 项全部被拦下，逐项检查了失败原因。初次运行中有 1 项（`config check` 摘要的开关不读声明的设置）因为指定的测试文件不对而未拦下，改指向 `tests/cli/test_check.py` 中检查摘要开关的测试后拦下。另外，第一版加在 `_validate` 中的 `unserved.clear()` 在严格加载下永远不起作用（有未知字段时一定拒绝），无法测试，已删除。

**其他验证（本地，都在合并 `settings()` 之后）。**
- 整个工作区的离线测试（仓库根目录的 `pytest`，与 Quality 相同）：1960 项通过（14 分 25 秒），即 a0e00fe5 的 1954 项加本轮新增的 6 项；测试前后 `git status --porcelain --ignored` 完全相同，checkout 中没有 `__pycache__`。合并之前开始的一次全量运行（结果会作废）在 22% 时停止，它的文件已删除。
- 静态检查：ruff check、ruff format（1012 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（afce8a96277378a4）、`git diff --check`、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。
- App：`pnpm protocol` 重新生成 `generated.ts`，typecheck、lint 通过；`ALPHAAVATAR_RECORD_FIXTURES=1 pnpm test:integration` 重新录制真实 Host 的答复，87 项通过、1 项失败（§19.1 已报告的那一项）；之后 `pnpm test` 1514 项通过。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；Host 指南、Roadmap、插件指南和 MCP 页的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）。
- 构建：`0.6.9-a0e00fe5016a-dirty.20261226105304`，由最终工作区构建；构建前后 checkout 不变（导出留下的 `avatar-app/dist/` 已删除）。
- 场景：用新安装程序安装，`config init reference`，关掉人脸识别后 `alphaavatar setup reference`（这时 MCP 没有服务器，setup 不装 MCP）。之后手工加上：一个 MCP 服务器（`url` 带查询参数、`transport: sse`、`instruction`，请求头 `Authorization: Bearer ${oc.env:GITHUB_PAT}` 和 `X-Region`，`GITHUB_PAT` 只在 Host 工作目录的 .env 中）；`beta.yaml` 链接到 `reference.yaml`，`gamma.yaml` 链接到 `beta.yaml`；`delta` 的 voice profile 是指向 reference 的 voice profile 的文件链接。`host start`，经本机 socket 请求；停下后再 `alphaavatar setup reference`（这次装上 MCP），再启动并请求。
- 结果：
  - MCP 未安装时：表单 200；`unavailable` 为 `tools.mcp.plugin`，实现 `default`，包 `alpha-avatar-plugins-mcp`，`installs` 为真；MCP 的 `init_config` 标为不可用；服务器按不分类型的方式显示，文字全部遮蔽。
  - 装上 MCP 之后：`unavailable` 为空；服务器按类型显示：`url` 为 `https://mcp.invalid/docs`（查询参数去掉）、`transport` 为 `sse`、`instruction` 为写下的值，两个请求头都是 `[redacted]`；`settings` 中有 `servers` 的声明和每项的 schema；`GITHUB_PAT` 列在需求中，`purpose` 为 `tools.mcp.servers.docs.headers.Authorization`，来源 `env_file`，没有存储。
  - 共用：reference 的 bundle 文件读取者为 beta、gamma、reference，`link` 为空；beta 的为同一组读取者，`link` 指向 `bundles/reference`、经它读取的是 beta 和 gamma；gamma 的 `link` 只有 gamma；delta 的 profile 链接指向 `profiles/reference/plugins/foundation/voice`，经它读取的只有 delta，voice profile 的读取者为 beta、delta、gamma、reference。
  - 各文件修订与 `GET /api/configs` 一致（13 个文件）；任何答复和 Host 日志中都没有凭据值；读取前后配置文件的内容和每个链接的目标都相同。
- 沙箱和安装包用完即删。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-26-setup-unit-a-review2/`（README 逐项说明）。另按用户要求查看了 `~/alphaavatar-candidates`（v0.6.8 开发候选包留下的验收记录，安装包早已删除，只剩 `.sha256`、`install.sh` 和 `acceptance/`，旧日志 2026-11-23 把它写作证据位置），判断已无用并删除；`~/alphaavatar-ci` 不存在。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B。用户推送后，按那个提交的 SHA 核对 CI，与 a0e00fe5 的结果分开记录。

### 19.6 1d40b994 复审：未安装的 RTC 后端、MCP 请求头中的 `${oc.env:NAME}`（2026-12-26）

**来由。** 用户推送 §19.5，提交为 1d40b994。复审结论：链接共用范围的 P2 关闭；MCP 普通字段回填、请求头遮蔽和 `settings()`/`read()` 合并方案保持不变；缺包读取和 MCP 凭据需求各还有一个遗漏，在单元 A 内补齐，暂不开始单元 B。另要求：a0e00fe5 的 macOS 第一次超时继续记录为“发生在测试收尾阶段，根因未定位”，Linux 未复现和第三次通过都不代表问题已修复；更正插件指南中 setup CLI 会询问 MCP 请求头凭据的承诺；profile 候选契约继续登记，本轮不启动。

**1d40b994 的 CI**（按它自己的 SHA；证据 `ci/`）。
- Docs site（51938144560）、Linux package（51938143838）：第 1 次即通过。
- Quality（51938143839）：第 1 次即通过；离线测试 1960 项通过（15 分 56 秒），checkout 比较通过；App 的测试 1514 项通过。
- iOS App（51938143949）：第 1 次即通过（macos-26-arm64，Xcode 26.6）：为模拟器编译 11:09:07–11:36:11；真实 Host，在 iPhone 17 Pro 模拟器中于 App 运行中和冷启动时打开邀请链接。
- macOS bundle（51938143899）：第 1 次没有分配到 runner（runnerName 为空、0 个步骤，15 分钟后取消），属于未执行；我重跑失败的作业，第 2 次在 macos-15-arm64 上执行并通过：真实 Host 测试 11:32:26–11:33:14，打开、退出、再打开 11:33:15–11:33:34。
- 五项都按 1d40b994 自己的 SHA 通过。

**a0e00fe5 的 macOS bundle**：第 1 次超时发生在真实 Host 测试的收尾阶段，根因未定位（§19.5）。Linux 上没有复现、第 3 次尝试通过，都不代表问题已修复；以后再出现时，需要在收尾时取得 Host 和 swift test 的进程状态。

**问题与复现**（修复前的源码即 1d40b994；回归测试在其上的结果见“测试”）。
1. `host.rtc.backend` 写成没有安装的后端时，加载先校验 Host 的设置：`session_plugin()` 找不到入口点，抛出普通 `ValueError`，在收集 `UnavailablePlugins` 的分支之前，表单因此返回 500 `internal`。已声明、但代码加载失败的后端也一样，导入错误直接抛出。表单之外，`_hosted()`、依赖计算（`resolve_capabilities` 解包 `(declared,) = entry_points(...)`）和凭据需求（`configuration_needs`、`default_credentials` 调用 `session_credentials`）都假定后端已安装。
2. 同一个请求头，`X-Token: <CODE_PAT>` 进入 `needs`，`X-Token: ${oc.env:CODE_PAT}` 不进入：`setting_credentials()` 的 `${oc.env:NAME}` 分支依赖 `credential_texts()`，只扫描 `credentials(...)` 标记所列的键（`Authorization`），而 `<NAME>` 分支遍历整个服务器配置。

**修复。**
- RTC 后端与 Avatar 部分一致：
  - `session_plugin()` 在没有任何包声明时，以及声明它的包加载失败时，都抛 Agents 的 `PluginError`（带 `missing`、`distribution`），没有声明时的提示文字不变。
  - 新数据类型 `configs.schemas.Unserved`（设置位置、能力类型、实现、错误）表示一个没有已安装的包提供的选择，Avatar 部分和会话后端共用。加载的 `unserved` 收集参数现在收集它：`_host()` 在 `validate_session_config` 抛出 `PluginError` 时记下 `host.rtc.backend`，不再校验后端自己的设置；Avatar 部分照旧。start、`config check`、Doctor 不传收集参数，照旧拒绝（现在是 `PluginError`，提示文字不变）。
  - `capabilities.unserved_parts` 改为读 `Unserved`：缺失时取 catalog 中 `host.rtc` 的要求，加载失败时取声明它的包及其未满足的依赖。
  - 表单：`_hosted()` 跳过不可用的后端；`settings` 中不可用部分的设置条目按设置所在的部分查找，Host 的和 Avatar 的都在内（`_section`）。
  - 依赖：`resolve_capabilities` 只为有包声明的后端列出依赖；没有声明时不再解包出错，由 `unavailable` 说明；声明了但加载失败的，仍按声明它的包列出，与 Avatar 部分一致。
  - 凭据需求：`configuration_needs` 中后端不可用时它读取的凭据不可知，不列出；`default_credentials` 跳过加载失败的后端，与它对 Avatar 实现的处理一致。
- MCP 请求头中的凭据（在模块声明与通用发现中补齐，Host 不维护请求头名单）：
  - 模块的声明已经有了：MCP 插件声明 `servers` 为 `dict[str, MCPServerConfig]`，其中 `headers` 带 `SECRET` 标记（值可能是凭据，不论键叫什么）。
  - `setting_credentials` 增加 `_declared_secrets`：对每个已选、已安装的部分，按其 `settings()` 声明的类型遍历写下的配置（`_secrets` 沿模型字段、映射、列表和可选类型），在带 `SECRET` 的字段的每段文字中找出 `${oc.env:NAME}`（给了默认值的不是必需）和 `<NAME>`（必需）；部分关闭或未安装时不找。原来按 `credentials(...)` 标记的两个分支保留，结果合并（`merged_needs`）。
  - 只影响表单的需求发现；start 填凭据的规则不变。配置指南对此有公开的约定：`Authorization` 之外的请求头中的 `${oc.env:NAME}`（如 `X-Region: ${oc.env:REGION}`）在 start 时按普通变量读取，环境中为空值时照样发送，日志显示其值；已有测试也这样检查。因此 `X-Token` 的变量在环境中设为空值、值只在 .env 中时，start 发送空值，而需求的 `source`（把空值视为未设置）会写 `env_file`；这一边界写进了 Host 指南，回归中没有把它当作正确的来源去断言。
- 文档：
  - 插件指南（中英）：`credentials(*keys)` 一行改为说明 setup 的 05 Credentials 并不询问这些凭据（setup 只问各部分 `credentials` 声明的凭据），start 把它们当作凭据填入、隐藏并要求有值，Setup 的表单把它们列在需求中；`SECRET` 一行加上表单把其中两种写法的引用列在需求中。
  - Host 指南（中英）：`unavailable` 包括会话传输；`needs` 包括 MCP 请求头中两种写法的引用，不论请求头叫什么，以及上述普通变量的边界。
  - Roadmap CFG-01（中英）：提交号与日志章节，不可用的选择包括会话传输，请求头的两种写法。
- 契约：答复模型没有变化，协议修订仍为 afce8a96277378a4，App 不需要重新生成。

**本轮发现、只报告未修复。**
- start 和 `config check` 对未安装的 RTC 后端只报 `PluginError` 及其代码位置，不说是哪个设置、也不给提示文字（修复前是同样只报 `ValueError`）；Avatar 部分未安装时，它们给出 `MissingCapabilities`，定位到设置并附 setup 安装它的命令。两者的诊断形式不同，这轮没有统一。

**测试**（离线）。
- 新增（修复前在 1d40b994 的源码上失败）：
  - `tests/setup/test_describe.py`：会话后端没有包声明（catalog 提供 `host.rtc` 的这个实现）、以及声明它的包代码加载失败两种情况：表单照常读取；`unavailable` 中是 `host.rtc.backend`，前者 `missing` 为真、附 catalog 的包、`installs` 为真，后者 `missing` 为假、`problem` 说明加载失败；会话后端的设置标为不可用、按不分类型显示（文字遮蔽、数字照常），其余部分照常带 schema；不列 `LIVEKIT_*` 凭据；依赖只在声明了的情况下列出声明它的包；文件逐字节不变；start 照旧拒绝（`PluginError`）。
  - `tests/management/setup/test_forms.py`（真实子进程）：会话后端未安装的 bundle 不再是 500，`unavailable` 中是它，设置标为不可用，文件不变。
- 修改（修复前失败）：
  - MCP 的表单用例改为交叉覆盖：`Authorization` 与 `X-Token`，各自用 `${oc.env:NAME}` 和 `<NAME>`，四个变量都进入需求，`purpose` 为读取它的请求头，都是必需；MCP 关闭后四个都不再需要；请求头不论名字都遮蔽，任何值都不在答复中。
  - 管理服务的凭据用例由 3 种扩为 11 种：凭据只在 .env、只在已存凭据、在环境中为空值而 .env 有值，三种来源，与四种请求头写法交叉；`X-Token` 的插值与“环境中为空值”这一组不在其中，原因见上。每种都核对来源和 `purpose`，答复中没有值，文件不变。
- 迁移：`tests/setup/test_choices.py` 中会话后端没有包声明时，期望的异常由 `ValueError` 改为 `PluginError`，提示文字不变。
- 修复前（本轮修改的生产文件按 1d40b994 放回，测试为最终版本）：6 项失败，原因都对应问题（未安装时 `ValueError`；加载失败时未处理的 `RuntimeError`；`KeyError: 'DOCS_TOKEN'`；服务层“Setup could not read the bundle”；两个 `X-Token` 插值的 `KeyError: 'GITHUB_PAT'`）；10 项保持类用例通过（`Authorization` 的两种写法、`X-Token` 的占位符、已安装会话后端的实际值与 schema 回填）。第一版用例让两种情况都装上加载失败的假包，1d40b994 在读取默认凭据时先被它的导入错误打断，“未安装”一例显示不出原因；改为只在“加载失败”一例中安装后重跑。
- 变异：13 项全部被拦下，逐项检查了失败原因：
  - 会话后端不可用仍拒绝；加载失败不包装成 `PluginError`；`_hosted()` 假定已安装；凭据需求假定已安装；默认凭据假定已安装；依赖计算假定已安装（解包）；不可用的设置条目不包括 Host 的部分；catalog 的包不查；
  - 不经插件声明找请求头凭据；不读 `SECRET` 标记；不进入映射的每一项；MCP 关闭时照样查找；只找占位符不找插值。

**其他验证（本地）。**
- 整个工作区的离线测试：1971 项通过（14 分 53 秒），即 1d40b994 的 1960 项加本轮新增的 11 项；测试前后 `git status --porcelain --ignored` 完全相同，checkout 中没有 `__pycache__`。
- 静态检查：ruff check、ruff format（1012 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（afce8a96277378a4，没有变化）、`git diff --check`、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。契约没有变化，App 没有重新生成或重新录制。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；插件指南、Host 指南和 Roadmap 的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。
- 对照：同一个未安装的会话后端，`config check` 在修复前只显示 `error: ValueError` 及其位置，现在只显示 `error: PluginError` 及其位置，都没有提示文字（`local/rtc-check/`）。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）。
- 构建：`0.6.9-1d40b994ef60-dirty.20261226114631`，由最终工作区构建；构建前后 checkout 不变。
- 场景：安装，`config init reference`，setup 之前写入两个 MCP 服务器：docs 的请求头 `Authorization: Bearer ${oc.env:GITHUB_PAT}`、`X-Token: ${oc.env:CODE_PAT}`，code 的请求头 `Authorization: Bearer <AUTH_PAT>`、`X-Token: <PLACE_PAT>`；关掉人脸识别后 `alphaavatar setup reference`。之后 .env 只留 `GITHUB_PAT`、`CODE_PAT`，`AUTH_PAT`、`PLACE_PAT` 经 `PATCH /api/credentials` 存入；另加 bundle `rtc-off`，与 reference 相同，只是它的 host profile 中会话后端为没有包声明的 `not_installed`。
- 结果：
  - reference：200；四个变量都在需求中，`purpose` 依次为 docs 的 `Authorization`、`X-Token` 和 code 的 `Authorization`、`X-Token`，都是必需；来源 `GITHUB_PAT`、`CODE_PAT` 为 `env_file`，`AUTH_PAT`、`PLACE_PAT` 为 `stored`；四个请求头都是 `[redacted]`。
  - rtc-off：200；`unavailable` 中是 `host.rtc.backend`（`not_installed`，`missing` 为真；这个 catalog 不提供它，所以 `package` 为空、`installs` 为假）；会话后端的设置标为不可用，按不分类型显示；其余部分照常带 schema；不列 `LIVEKIT_*` 凭据，也没有它的依赖。
  - `alphaavatar config check rtc-off` 退出码 2，报 `PluginError`：start 照旧拒绝。
  - 任何答复和 Host 日志中都没有凭据值；读取前后配置文件的内容和链接都相同。
- 沙箱和安装包用完即删。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-26-setup-unit-a-review3/`（README 逐项说明）。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B。用户推送后，按那个提交的 SHA 核对 CI，与 1d40b994 的结果分开记录。

### 19.7 4208e8d7 复审：表单报告的凭据来源与 start 实际读取的一致（2026-12-26）

**来由。** 用户推送 §19.6，提交为 4208e8d7。复审结论：RTC 缺包读取和 MCP 两种写法的需求发现通过，这两个 P2 关闭；还剩一个 P2：表单报告的凭据来源与 start 实际读取的不一致。复现条件：环境中变量为空或只有空白，.env 中同名变量有值，请求头为 `X-Token: ${oc.env:NAME}`。这时 start 照样读取环境中的空值，表单却写 `source: env_file`。要求：
- 保持 start 现有的读取语义；表单按实际引用规则和加载结果给出来源及是否有效，不能把“某处存有值”当成“运行时正在使用”；无法确定时不给出确定但错误的来源。
- 恢复被排除的组合：覆盖环境为空、只有空白、未设置、正常非空值四种情况，保留两个请求头和两种写法的交叉；核对实际解析结果与表单的来源一致；答复和日志中没有凭据值，读取不改配置。
- 需要新字段或状态时，同步契约、生成代码、测试和文档，不能只靠文档注明误报来关闭。
- 本轮不扩大为 `credentials()` 体系的重构，也不处理已登记的 RTC CLI 提示改进。

**4208e8d7 的 CI**（按它自己的 SHA；证据 `ci/`）。
- Docs site（51944005089）、Linux package（51944004722）：第 1 次即通过。
- macOS bundle（51944004723）：第 1 次即在 macos-15-arm64 上通过（11:54:40–11:57:37）。
- iOS App（51944004667）：第 1 次即通过（macos-26-arm64，Xcode 26.6；simulator 作业 11:59:41–12:37:20）。
- Quality（51944004718）：
  - 第 1 次：app、lint、build 通过（App 的测试 1514 项）；install 失败，离线测试 1 项失败、1970 项通过（27 分 07 秒）。失败的是 `tests/management/remote/test_access.py::test_a_configured_public_address_is_a_route_from_outside_with_or_without_a_gateway`：远程访问状态中的 `entries` 为空。
  - 第 2 次（我重跑失败的作业）：install 通过，离线测试 1971 项通过（26 分 37 秒），checkout 比较通过。第 2 次运行的仍是 4208e8d7 中未修复的测试，只是这次没有碰上那个时序，不代表问题不存在；原因和修复见下。
- 五项都按 4208e8d7 自己的 SHA 通过，Quality 在第 2 次。

**Quality 第 1 次失败的原因与处理。**
- 原因在测试辅助函数 `running()`：它只等到 `service.socket_path` 被赋值就开始请求。`socket_path` 在 `Listeners.start()` 一开始就赋值，之后才依次启动本地 socket、本地入口和网络入口；网络入口开始监听后，`listen` 和 `url` 才有值。runner 较慢时（这次离线测试用了 27 分钟，平常约 16 分钟），请求在网络入口监听之前就得到答复，`_configured()` 没有可列的路由，所以 `entries` 为空。
- 这是测试的时序问题，不是 Host 的：客户端通过运行文件找到 Host，运行文件在所有入口都开始监听之后才写出。
- 复现：只在测试进程中把网络入口的启动推迟 0.5 秒（替换 `Listeners._site`，见 `race/`），这个用例稳定失败（这次失败在下一行，`service.listen` 为 None）。
- 修复：`running()` 改为等到运行文件写出（或运行结束），最长 30 秒。同样推迟时 `test_access.py` 的 42 项全部通过，不推迟时也全部通过。只改了测试，与本轮的凭据范围无关。

**问题与复现**（修复前的源码即 4208e8d7；回归测试在其上的结果见“测试”）。
- start 有两条读取规则：
  - 作为凭据读取：各部分声明的凭据、默认凭据名和已存凭据名、`api_key_env`、设置中的 `<NAME>` 占位符、`Authorization` 请求头中的 `${oc.env:NAME}`（`credentials("Authorization")` 标记）。空值或只有空白都视为未设置，依次由 .env 和已存凭据补上。
  - 作为普通变量读取：其余的 `${oc.env:NAME}`，例如 `X-Token`。按环境中的原样读取，空值和空白照样发送（`load_env_file` 只补环境中没有的名字）。
- 表单的来源由管理服务另行计算：`files.credential_sources()` 按凭据的通用顺序判断（环境、.env、已存，空值视为未设置），不知道每个引用按哪条规则读取。所以普通变量的空值被写成 `env_file`；环境中设为空值、别处都没有时，表单写无来源，而 start 读取并发送的是环境中的空值。

**修复。**
- 来源改由读取表单的子进程给出，依据这次加载实际留下的值，而不是按规则推断：
  - 新函数 `configs.credentials.sources.credential_source(name, started, settings)`：在 `load_environment` 读取、配置按 start 的方式加载之后，取环境中这个名字的值，在进程开始时的环境、.env 文件、已存凭据中找出第一个存有这个值的来源。
  - 不论按哪条规则读取，比较的都是 start 实际会用的值：凭据的空值已被下一个来源替换，普通变量的空值保持原样。
  - 什么都没有读到时，来源为空、状态为 `unset`；读到的值不在任何来源中时，来源为空（不知道从哪里来，就不写来源）。
- 状态：新字段 `state`，取值 `set`（有值）、`blank`（空或只有空白）、`unset`（没有读到）。
- `_form()` 在 `load_environment` 之前保存进程开始时的环境；`form()` 为每个需求填上 `source`、`state` 和 `stored`（这个名字是否已存）。
- 管理服务不再自行计算需求的来源，`credential_sources()` 删除。`_sources()` 仍为 `/api/credentials` 列出 Host 知道的凭据（默认凭据名和已存凭据名，都按凭据规则读取），这部分不变。
- start 的读取规则没有改变。
- 契约：`NeededCredential` 增加 `state`，`source` 的说明改为“读到的值来自哪里”。协议修订由 afce8a96277378a4 改为 7a57a14b5f38d56d；`contract.json` 重新导出，App 的 `generated.ts` 重新生成；App 的契约答复从真实 Host 重新录制（13 个文件，改变的只有协议修订和每次录制都会变的值）。App 目前没有读取表单的 `needs`。
- 文档：
  - Host 指南（中英）的 Setup 表单一条：`needs` 每一项都按 start 读取它的规则给出 `source` 和 `state`，并说明凭据与普通变量的差别（普通变量的空值是来自 `environment` 的 `blank`），以及读到的值不在任何来源中时 `source` 为空；取代上一轮“空值照样发送”的边界说明。
  - Roadmap CFG-01（中英）：提交号、日志章节，以及每个凭据给出值来自哪里、是否有值。

**测试**（离线）。
- `tests/management/setup/test_forms.py`（真实子进程）：
  - 凭据用例改写为 5 × 4 = 20 种（原来 11 种，排除了一组）。五种情况：环境中有值；环境中为空、.env 有值；环境中只有空白、.env 有值；环境中没有、.env 有值；环境中没有、只有已存的。四种读取：`Authorization`、`X-Token` 各自用 `${oc.env:NAME}` 和 `<NAME>`。不再排除任何组合。
  - 每种都核对表单的 `source`、`state`、`stored` 和 `purpose`；在单独的进程中按 start 的方式加载这个 bundle，它发送的请求头等于表单所说来源中的值（`Authorization` 加上 `Bearer `）；答复中没有任何值；读取前后文件逐字节相同。
  - 新增：普通变量只在环境中设为空值、别处都没有时，bundle 照常加载、请求头为空，表单为 `environment`、`blank`，未存。
- `tests/configs/credentials/test_credentials.py` 新增 `credential_source` 的五种情况：环境中的值；空值被 .env 的值替换；空白保持原样；读到的值不在任何来源中；没有读到。
- 修复前（本轮修改的生产文件按 4208e8d7 放回，测试为最终版本）：26 项失败。
  - 真正的来源错误有三项：环境中为空、只有空白时的 `X-Token` 插值（`'env_file' == 'environment'`），以及只在环境中设为空的普通变量（表单没有来源，而 start 读的是环境中的空值）。
  - 另外 18 项只因 4208e8d7 的答复没有 `state`（`KeyError: 'state'`），在此之前的来源、`purpose` 和 `stored` 断言都通过。
  - `credential_source` 的 5 项因为函数不存在。
- 变异：8 项全部被拦下：先查 .env 再查环境；空白算作有值；只把空字符串算作 blank；不知道来源时写 environment；未设置写成 blank；进程开始时的环境在读取 .env 之后才保存；`stored` 恒为假；不为需求填来源。“先查 .env”第一版指向的用例没有拦下：那些用例中环境与 .env 的值不同，交换顺序后结果不变；改为指向两处值相同的单元用例后拦下。

**其他验证（本地）。**
- 整个工作区的离线测试，在最终工作树上：1986 项通过（15 分 54 秒），即 4208e8d7 的 1971 项加本轮净增的 15 项；测试前后 `git status --porcelain --ignored` 完全相同。
- 静态检查：ruff check、ruff format（1012 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（7a57a14b5f38d56d）、`git diff --check`、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。
- App：`pnpm typecheck`、`pnpm lint` 通过；测试 1514 项通过。重新录制时集成测试 87 项通过、1 项失败，就是 §19.1 登记的那一项（期望 `construct Host`，Host 报 `check the credentials`）。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；Host 指南和 Roadmap 的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）。
- 构建：`0.6.9-4208e8d7bc00-dirty.20261226123756`，由最终工作区构建；构建前后 checkout 不变。
- 场景：
  - Host 的环境中 `EMPTY_TOKEN`、`EMPTY_AUTH` 为空，`BLANK_TOKEN` 只有空白，`SET_PAT` 有值；.env 中这三个空的都有值；`PLACE_PAT` 经 `PATCH /api/credentials` 存入。
  - 三个 MCP 服务器：docs 的 `Authorization: Bearer ${oc.env:EMPTY_AUTH}`、`X-Token: ${oc.env:EMPTY_TOKEN}`；code 的 `Authorization: Bearer <SET_PAT>`、`X-Token: ${oc.env:BLANK_TOKEN}`；store 的 `X-Token: <PLACE_PAT>`。
  - 读取表单后，用这个包的 Python 按 start 的方式加载 bundle，把每个请求头实际发送的值与各来源比较，只记录来源名和状态。
- 结果：表单 200；5 个变量全部一致：`EMPTY_TOKEN`、`BLANK_TOKEN` 为 `environment`、`blank`；`EMPTY_AUTH` 为 `env_file`、`set`；`SET_PAT` 为 `environment`、`set`；`PLACE_PAT` 为 `stored`、`set`，已存。`purpose` 都是读取它的请求头。任何答复和 Host 日志中都没有凭据值；读取前后配置文件的内容和链接都相同。
- 第一次比较时我用错了 Python 的路径（setup 环境的 Python 在 `envs/<id>/bin/`），比较没有运行（退出码 127）；Host 已经停止，只重跑了比较这一步。
- 沙箱和安装包用完即删。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-26-setup-unit-a-review4/`（README 逐项说明）。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始 profile 候选契约、单元 B 或 C。用户推送后，按那个提交的 SHA 核对 CI，与 4208e8d7 的结果分开记录。

### 19.8 0f917b3d 复审：同一变量的两种引用读到不同的值时，表单按每处读取给出来源和状态（2026-12-26）

**来由。** 用户推送 §19.7，提交为 0f917b3d。复审结论：
- 保留 `test_access.py` 等待运行文件（`RUN_FILE`）的修改：运行文件在所有入口都开始监听之后才写出，客户端也是这样找到 Host 的，断言没有放宽。4208e8d7 第 2 次通过只是旧测试碰巧没有触发竞态，不算修复后的验证。
- 还剩一个 P2：同一变量混用两种引用时，来源和状态仍会误报。复现条件：
  - 自定义变量 `NAME` 在环境中为空或只有空白，.env 中有非空值。
  - `NAME` 不是默认凭据，也没有存入。
  - 同一个 bundle 的两个 MCP 服务器分别用 `X-Token: ${oc.env:NAME}` 和 `X-Token: <NAME>`，没有会提前补上它的 `Authorization` 插值。
  - 这时第一处读到空值，第二处读到 .env 的值；表单只看加载结束后的环境，又按变量合并用途，统一报 `env_file`/`set`。
- 要求：
  - 保持 start 的读取规则；来源和状态依据各处读取实际得到的结果，不能凭最终环境反推所有用途。
  - 无法统一描述时如实表达：不能仍统一标为 `set`，也不能只把 `source` 改成空、继续掩盖空值的用途。
  - 采用符合现有结构的最小改动，不为 MCP、请求头名称或具体变量设 Host 特例，不扩大成凭据体系的重构。答复的结构或语义改变时，同步协议、生成类型、真实 Host 契约样例和文档。

**基线。** HEAD 与 `origin/dev/v0.7.0` 都是 0f917b3d，开始时工作区干净（只有被忽略的文件）。

**0f917b3d 的 CI**（按它自己的 SHA；证据 `ci/`）。
- Docs site（51961739696）、Linux package（51961739244）：第 1 次即通过。
- Quality（51961739265）：第 1 次即通过。app（App 的测试 1514 项）、lint、build 通过；install 的离线测试 1986 项通过（19 分 37 秒），checkout 比较通过。这是 `test_access.py` 等待运行文件的修改第一次在 CI 中运行并通过。
- macOS bundle（51961739230）：第 1 次没有分配到 hosted runner（15 分钟后取消，没有执行任何步骤）；第 2 次（我重跑）在 macos-15-arm64 上通过（14:54:17–14:57:46）。
- iOS App（51961739217）：第 1 次和我重跑的第 2、3 次都没有分配到 hosted runner（GitHub 提示 macOS arm64 runner 容量不足），作业没有执行；第 4 次（我重跑）在 macos-26-arm64（Xcode 26.6）上通过（15:35:03–16:30:45）：为模拟器构建，启动真实 Host，App 运行中和冷启动时打开邀请链接。
- 五项都按 0f917b3d 自己的 SHA 通过：macOS bundle 在第 2 次，iOS App 在第 4 次。

**问题与复现**（修复前的源码即 0f917b3d）。
- start 加载时的读取顺序：
  1. `load_environment`：.env 按 setdefault 读入（环境中已设置的，空值也保持）；默认凭据名和已存凭据名按凭据规则补上（空值或空白视为未设置）。
  2. 加载器在插值之前补上 `Authorization` 插值的变量（`interpolated_credentials`）。
  3. OmegaConf 插值：其余的 `${oc.env:NAME}`（例如 `X-Token`）按环境中的原值读取。
  4. 插值之后补上占位符和 `api_key_env` 命名的变量（`configured_credentials`）。
  5. 校验时占位符读取补上后的值；各部分的凭据在运行时读取加载后的环境。
- 所以复现条件下，`X-Token: ${oc.env:NAME}` 在第 3 步读到空值或空白，`<NAME>` 在第 5 步读到 .env 的值。
- 修复前，`credential_source()` 只看加载结束后环境中的值（已被第 4 步补成 .env 的值），`setting_credentials()` 和 `needs()` 又按变量合并，两处读取统一报 `env_file`/`set`。

**修复。**
- `configs.credentials.needs.setting_credentials()` 不再合并，返回找到的每处读取，以及它是由插值读取（`${oc.env:NAME}`）还是插值后按名读取（占位符）。只有加载器调用它。
- 加载器 `_composed()` 为表单记录每处读取实际读到的值（`credentials` 参数，元素改为（需求，值）；start 不传，读取规则和顺序不变）：
  - 插值：在第 2 步之后、插值之前取环境中的值，即插值读到的值。
  - 占位符：在第 4 步之后取，即校验时读到的值。
  - 值只留在读取表单的子进程中，不写进答复或日志。
- `configs.credentials.sources.credential_source(name, value, started, settings)` 改为接收读到的值，不再自己读环境；比较规则不变（第一个存有这个值的来源，否则为空）。
- `tools.setup.describe.form()`：
  - 各部分声明的凭据取加载后环境中的值；设置中的引用取加载器记录的值。
  - 按（变量、来源、状态）分组，每组用 `merged_needs` 合并用途。
  - 一个变量的各处读取结果相同时仍只列一次；不同时，按每种来源和状态各列一次，`purpose` 列出得到它的读取位置。复现条件下得到两项：`environment`/`blank`（第一处）和 `env_file`/`set`（第二处）。
  - 没有新增字段或状态值，也没有针对 MCP、请求头或变量名的判断。
- `describe.needs()`（非表单的答复）不再接收 `named`，结果不变。
- 契约：结构不变，但答复的语义改变（一个变量可能列出不止一次）。按 `contract.py` 的约定（结构看不出的行为变化要递增），`SEMANTIC_REVISION` 由 10 升到 11，协议修订由 7a57a14b5f38d56d 变为 965e244416b69200。`contract.json` 重新导出，App 的 `generated.ts` 重新生成；App 的契约答复从真实 Host 重新录制（13 个文件，改变的只有协议修订和每次录制都会变的值）。`NeededCredential` 的说明写明一个变量按每种来源和状态各列一次。App 目前没有读取表单的 `needs`。
- 文档：
  - Host 指南（中英）的 Setup 表单一条：同一变量的几处读取得到不同的值时，按每种来源和状态各列一次，`purpose` 列出得到它的读取位置。
  - Roadmap CFG-01（中英）：提交号、日志章节，以及上面这一点。

**测试**（离线）。
- `tests/management/setup/test_forms.py` 新增 `test_one_variable_read_two_ways_is_said_of_each_use_as_that_use_reads_it`（真实子进程）：
  - 三种情况：环境中有值、为空、只有空白；.env 都有值；变量没有存入，也不是默认凭据。
  - 两个服务器：docs 用 `X-Token: ${oc.env:GITHUB_PAT}`，code 用 `X-Token: <GITHUB_PAT>`；没有 `Authorization` 插值。
  - 先在单独的进程中按 start 的方式加载，核对每个服务器实际发送的值等于预期来源中的值；再核对表单每一项的来源、状态和用途（不依赖顺序）、项数、未存、必需；答复中没有任何值；读取前后文件逐字节相同。
  - 环境中有值时两处读取相同，只列一次；为空或空白时列两项。
- `_reading()`、`_sent()` 改为可以写多个服务器、取指定服务器的请求头；原来的 20 种组合和只设空值的用例不变，照常通过。
- `tests/configs/credentials/test_credentials.py` 中 `credential_source` 的五种情况改为直接传入读到的值。
- 修复前（本轮修改的生产文件按 0f917b3d，测试为最终版本；证据 `prefix/`）：
  - 第一次运行时 `[set]` 也失败，原因只是用途的顺序：占位符先于声明为机密的文本中的插值被找到。这是测试的问题，改为不依赖顺序的比较后重跑。
  - 重跑：20 种组合和只设空值的用例通过（21 项）；新用例 `[set]` 通过，`[empty]`、`[blank]` 失败。失败之前，start 实际发送的值都核对通过（docs 发送空值或空白，code 发送 .env 的值）；表单只有一项，`env_file`/`set`，用途包括两个服务器。
  - `credential_source` 的 5 项因签名不同而失败（TypeError）。
- 变异：14 项全部被拦下（证据 `mutations/`）。
  - 本轮 6 项：只看加载结束后的环境（旧逻辑）；插值的值在补上 `Authorization` 插值的变量之前取；所有读取都当作插值；按变量合并为一项；每处读取各列一项；各部分的凭据取进程开始时的环境。
  - 上一轮的 8 项在新代码上重跑。
  - “插值的值在补变量之前取”第一次指向了环境中未设置的用例，只拦下 1/3：未设置时，.env 或已存的值在这一步之前已经写入（`load_env_file`、`load_credentials`），这一步只补空值或空白。改为指向空值和空白两个用例后都拦下。

**其他验证（本地）。**
- 受影响的测试（表单、凭据、describe）：108 项通过。
- 整个工作区的离线测试，在最终工作树上：1989 项通过（16 分 56 秒），即 0f917b3d 的 1986 项加新增的 3 项；测试前后 `git status --porcelain --ignored` 完全相同。
- 静态检查：ruff check、ruff format（1012 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（965e244416b69200）、`git diff --check`、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。
- App：`pnpm typecheck`、`pnpm lint` 通过；测试 1514 项通过。重新录制时集成测试 87 项通过、1 项失败，就是 §19.1 登记的那一项（期望 `construct Host`，Host 报 `check the credentials`）。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；Host 指南和 Roadmap 的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）。
- 构建：`0.6.9-0f917b3dbdf1-dirty.20261226153021`，由最终工作区构建（`build.sh --app <App Web 导出> --max-glibc 2.32 --allow-dirty`，uv 0.14.0）；构建前后 checkout 相同；App 的 Web 导出用完已删除。
- 场景：
  - Host 的环境中 `MIX_EMPTY` 为空，`MIX_BLANK` 只有空白；.env 中两者都有值；都不是默认凭据，也没有存入。
  - 四个 MCP 服务器：docs `X-Token: ${oc.env:MIX_EMPTY}`，code `X-Token: <MIX_EMPTY>`，store `X-Token: ${oc.env:MIX_BLANK}`，more `X-Token: <MIX_BLANK>`。
  - `alphaavatar setup` 后启动 Host，经 unix socket 读取表单（协议 965e244416b69200），停止 Host；再用这个包的 Python 按 start 的方式加载 bundle，把每个请求头实际发送的值与各来源比较，只记录来源名和状态。
- 结果：
  - 表单 200，两个变量共四项：`MIX_EMPTY` 为 docs 的 `environment`/`blank` 和 code 的 `env_file`/`set`；`MIX_BLANK` 为 store 的 `environment`/`blank` 和 more 的 `env_file`/`set`；都未存、必需。
  - 与 start 实际发送的逐项一致。
  - 答复、Host 日志和沙箱 HOME 中的其他文件（安装目录之外）都没有这两个值；读取前后配置文件的内容和链接都相同。
- 沙箱和安装包用完已删除。

**验证边界。**
- 本地测试、真实安装包和提交 CI 分开记录：本轮修复只在本地和真实安装包中验证过；上面的 CI 是 0f917b3d 的，不包含本轮修复。
- 两处读取都读到不在任何来源中的值时，它们的值即使不同，也会合为一项（来源为空）；这一项对两处都成立。
- App 尚未读取 `needs`；单元 C 显示表单时，要按变量名把同名的几项放在一起显示。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-26-setup-unit-a-review5/`（README 逐项说明）。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始 profile 候选契约、单元 B 或 C。用户推送后，按那个提交的 SHA 核对 CI，与 0f917b3d 的结果分开记录。

**提交、CI 与单元 A 收尾（2026-12-27）。** 用户推送本节为 107e642b，复审通过。按 107e642b 自己的 SHA 核对 CI（证据 `/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-profile-candidates/ci/`）：
- Docs site（51976691762）、Linux package（51976691308）：第 1 次即通过。
- macOS bundle（51976691329）：第 1 次即在 macos-15-arm64 上通过（16:44:14–16:48:24）。
- Quality（51976691333）：第 1 次即通过。app（App 的测试 1514 项）、lint、build 通过；install 的离线测试 1989 项通过（25 分 47 秒），checkout 比较通过。
- iOS App（51976691305）：第 1 次和我重跑的第 2 次都没有分配到 hosted runner（GitHub 提示 macOS arm64 runner 容量不足），作业没有执行；第 3 次（我重跑）在 macos-26-arm64（Xcode 26.6）上通过（17:24:06–18:01:47）：为模拟器构建，启动真实 Host，App 运行中和冷启动时打开邀请链接。
- 五项都按 107e642b 自己的 SHA 通过。

单元 A（Host 为表单读取配置）至此完成，提交依次为 03e84ddb（§19.1）、a0e00fe5（§19.3–§19.4）、1d40b994（§19.5）、4208e8d7（§19.6）、0f917b3d（§19.7）、107e642b（本节）。完成的范围：
- `GET /api/setup/parts`：每个部分在这台 Host 上可选的实现、是否已安装、由哪个包安装。
- `GET /api/setup/bundles/{name}`：按 start 的方式读取一个 bundle 供表单使用：先读取这台 Host 主目录的 .env 文件和已存凭据，按 start 的方式选择 bundle，再严格加载。答复包括：
  - 每个设置选择的实现；没有已安装的包提供的选择列出（附能提供它的包），不让表单被拒绝；
  - 每个所选部分自己读取的设置及其 JSON Schema（包括 Host 会话后端的设置和 MCP 的服务器）；
  - 加载后的配置（凭据已遮蔽）、每个写下的键及其行号；Setup 询问的能力、模型和服务器；
  - 各部分读取和设置中引用的凭据，每处读取的来源和状态；所选内容需要安装和缺少的包；
  - 每个部分写在哪个文件、每个文件的版本号、读取它的全部 bundle 和链接的影响范围；读取期间文件被保存时拒绝（`config_changed`），无法加载的 bundle 被拒绝并定位出错设置（`config_refused`）。
- 不属于单元 A：profile 候选（§19.9，独立的小单元）；草稿与保存（单元 B）；App 的页面（单元 C）。
- 已登记、本轮没有关闭的问题照旧保留：
  - App 集成测试期望 `construct Host`，Host 报 `check the credentials`（§19.1）；
  - a0e00fe5 的 macOS bundle 第一次超时，发生在测试收尾阶段，根因未定位（§19.5、§19.6）；
  - 管理 API 自己读取配置 YAML 时仍只把语法错误当作文本问题，留给单元 B（§18.31）；
  - start 和 `config check` 对未安装的 RTC 后端只报 `PluginError` 及其代码位置，不定位设置、不给提示（§19.6）；
  - O-37（`consolidation.item_ops` 在运行时不起作用）。

### 19.9 profile 候选契约（2026-12-27）

**来由。** 用户在 107e642b 上的复审通过，要求先收尾单元 A（§19.8），再推进 profile 候选契约这个独立小单元，完成验证后停在 review。
- 现在接口能给出每个部分当前引用哪个 profile，但回答不了“这个部分还能换成哪些已有的 profile”。本轮只补这项能力。
- 适用要求由配置所属的模块声明，优先复用现有的 schema、标记和模块声明；Host 依据声明和实际文件计算候选，给出文件身份、修订、适用信息和必要说明；App 以后只负责显示和选择，不按目录名、文件名或插件名猜测。
- 模块不维护 profile 文件名清单，Host 中不设按模块、服务商或字段写死的候选表；不能只凭“能通过 schema 校验”判定适用。一个 profile 合法适用于多个部分时，可以分别作为候选。
- 读取边界：当前来源照实际引用显示，不因筛选消失或被替换；不可读、内容非法、信息不足、实现未安装各有明确的处理规则，不把不确定当作确定适用，一个坏文件不拖垮整个列表；文件路径、符号链接和主目录边界复用现有规则；修订和共用影响复用已有能力；答复不含凭据值。
- 只提供选择所需的读取契约，不做切换后的保存、冲突恢复或 App 页面。

**现有声明能提供什么。**
- `profile(layer)` 标记：哪 12 个部分可以由 profile 填写，以及各自的层；它不说明一个文件属于哪个部分。
- 各部分的 schema 都是严格的（`extra=forbid`），所以每个部分能写的顶层设置都有声明。其中一些只有该部分才有（Host 的 `rtc`、`log` 等，运行时的 `engine` 等，语音的 `stt`、`tts`、`vad`，工具的 `deepresearch`、`rag`、`mcp`，视觉的 `enabled` 等，Memory 的 `maximum_memory_num`，Status 的 `action_topic`）；另一些多个部分都有（`plugin`、`init_config`、`vdb_config`）。
- `SELECTS` 标记和 `selections()`：哪个设置选择哪种能力类型的实现；`parts()` 给出每种类型在这里已安装和目录可安装的实现，以及能否关闭。
- 只看校验不够：12 个部分都接受空 profile；`context`、`loop`、`router`、`character` 的顶层设置完全相同（`plugin`、`init_config`）。实现名 `default` 同时属于 8 种类型。
- 结论：不需要新增声明，规则可以完全由上面这些现有声明给出。

**适用规则。**
- 第一步，看它写了什么（`configs.loading.composing.claimed_sections`）：profile 在某个部分的顶层写了只有该部分才有的设置，或者写了该部分选择实现的设置，且值是该类型已安装或可安装的实现（该部分可以关闭时也可以是 null），就表示它要填这个部分。
  - 空的、只写多个部分共有的设置的、或在共有设置下选择了这里不认识的实现的，不表示任何部分（`undetermined`）。
  - 写了多个类型共有的实现名（`plugin: default`）的，表示每个这样的部分。
- 第二步，按 start 的方式检查：对它表示的每个部分，把它放在这个 bundle 的该部分再加载。加载器为此新增只供表单使用的 `placed` 参数：不论 bundle 原来把这个部分直接写在自己文件中，还是引用了别的 profile，都换成这个 profile；start 不传，加载规则不变。
  - 结果：`loads`；`not_installed`（除了没有已安装的包提供的选择外都能加载，附 `unavailable`，它自己的设置未检查）；`unchecked`（加载因配置以外的原因失败，附失败类型）；这三种列入 `fits`。
  - `refused`（配置本身被拒绝）不算选项；一个部分都不能加载时，在 `refused` 中列出每个部分的拒绝，出错的设置按 `config check` 的方式定位到文件和行。
  - 每个 fit 附它在那里选择的实现（`selects`）和这些实现需要安装的包（`dependencies`，只算这个部分的）。
- 不能作为 profile 读取的（`unreadable`：无法读取、不是 UTF-8 或 YAML、不是映射、自己又引用 profile；能确定时附行号），以及通过链接指向主目录 profiles 目录之外的（`outside`：不读取，也不答复它指向哪里），各自标出原因，不影响其他 profile。
- 默认 bundle 的效果：源码中 `config init` 写出的 12 个 profile 各自只适用于自己的部分，包括写了 `plugin: default` 的 5 个，它们的其余设置只在自己的部分能加载；只写了 `plugin: default` 的 profile 在这 5 个部分中都能加载，分别作为候选。

**接口。** `GET /api/setup/bundles/{name}` 的答复新增 `profiles`，每项为一个 profile：
- `name`（`profiles/<name>`）、`revision`（服务读取前后核对的版本号；无法读取的为空）、`bundles` 和 `link`（与 `files` 相同的共用情况）；
- `fits`：`section`、`state`、`selects`、`unavailable`、`dependencies`、`detail`；
- `refused`：`section`、`problems`（`location`、`problem`、`file`、`line`）；
- `problem`：`kind`（`outside`、`unreadable`、`undetermined`）、`detail`、`line`。
- 示例（真实安装包中的一项，节选）：`{"name": "profiles/mine/loop", "revision": "sha256:d430…", "bundles": [], "link": null, "fits": [{"section": "loop", "state": "loads", "selects": {"loop.plugin": "realtime"}, "unavailable": [], "dependencies": [{"location": "loop.plugin", "requirement": "alpha-avatar-plugins-loop", "missing": []}, …], "detail": null}], "refused": [], "problem": null}`。
- 服务在启动读取子进程前后各读一次主目录中所有 profile 的版本号，读取期间任何 profile 被保存都按现有规则拒绝表单（`config_changed`）；每项的 `revision` 取读取前的值。
- 契约：协议修订由 965e244416b69200 变为 5f464d05f5575b20；`contract.json` 重新导出，App 的 `generated.ts` 重新生成，契约答复从真实 Host 重新录制（13 个文件，只有协议修订和每次录制都会变的值）。App 目前没有读取 Setup 表单。

**实现。**
- `configs/files/names.py`：新增 `profile_files()`，列出主目录中的所有 profile（与 `GET /api/configs` 同一规则：profiles 目录下名称合规的 `.yaml` 文件或指向文件的链接，不进入链接的目录）；管理服务列 profile 时也改用它。
- `configs/loading/composing.py`：`claimed_sections()`，以及缓存各部分顶层设置的 `_section_settings()`。
- `configs/loading/loader.py`：`placed` 参数。
- `tools/setup/describe.py`：`_selected()`、`_checked()`、`_refusal()`（只在一个部分都不能加载时才定位拒绝原因）、`_profiles()`；表单在算出凭据需求之后再检查 profile，因为检查时加载会补上配置引用的凭据。
- `service/management/components/configuration/files.py`：`profile_revisions()`；`setup/service.py`：读取前后核对版本号，给每项填上 `revision`。
- API：`LocatedProblem`、`ProfileFit`、`ProfileRefusal`、`ProfileProblem`、`ProfileChoice`，`SetupForm.profiles`。
- 文档：Host 指南（中英）的 Setup 表单一条；Roadmap CFG-01（中英）。

**测试**（离线）。
- `tests/configs/loading/test_profiles.py`：规则的 13 种情况：空的；只写多个部分共有的设置；共有设置下选择了不认识的实现；只有一个部分能关闭时写为 null；一种类型的实现；多种类型共有的实现；Host、运行时、视觉、语音、Memory 各自独有的设置；同时写了两个部分的设置；没有任何部分有的设置。
- `tests/management/setup/test_forms.py` 新增 6 个用例（真实子进程）：
  - 每个 profile 都按其版本号列出，与 `GET /api/configs` 一致；默认 bundle 的 12 个 profile 各自只适用于自己的部分；另一个 bundle 共用的 profile 列出两个 bundle；只写 `plugin: default` 的在 5 个部分都能加载；空的和只写共有设置的为 `undetermined`；`sections` 不变；答复中没有凭据值；读取前后文件逐字节相同。
  - 手工新建、修改的 profile 按当前内容重新判断：复制的 loop profile 适用于 loop；加入 loop 的实现不认识的键后被 loop 拒绝，定位到文件和行；改写成 Host 的设置后只适用于 Host；每次的版本号都是当时的。
  - 坏文件和链接：不是 YAML（附行号）、不是映射、自己引用 profile、无法读取（版本号为空）都是 `unreadable`；链接到主目录之外的是 `outside`，答复中没有它指向的路径；链接到主目录内的照常读取并给出链接；选择了没有安装的 TTS 实现的语音 profile 为 `not_installed`，依赖只列语音部分的；其余 profile 照常列出。
  - bundle 直接写在自己文件中的部分仍以 bundle 为来源，loop profile 放进去检查能加载；另一个部分（character）选择了没有包提供的实现时，loop 的候选仍为 `loads`；character 自己当前的 profile 看不出要填哪个部分（`undetermined`），`sections` 仍给出它是当前来源。
  - 引用凭据的 MCP profile：已存的凭据能加载；读取一个哪里都没有值的变量时被 tools 拒绝，定位到读取它的请求头，只给变量名；答复中没有任何值。
  - 读取期间保存了一个 bundle 没有引用的 profile：表单被拒绝（`config_changed`），`details` 中给出它现在的版本号。
- 我自己的测试先错了几处，都已改正：两条断言（`sections` 中还有 `avatar`；答复中本来就有主目录的路径，应检查的是外部文件的路径），以及 character 的预期（它选择的实现这里不认识，按规则应为 `undetermined`，不是 `not_installed`）。
- 修复前（生产文件按 107e642b，测试为最终版本）：`test_profiles.py` 因 `claimed_sections` 不存在而无法导入；表单用例 6 项失败、35 项通过，其中 5 项为 `KeyError: 'profiles'`，1 项为读取期间保存 profile 时没有拒绝。
- 变异：14 项全部被拦下：
  - 规则：校验通过就算适用；共有设置也算表明；任何选择都算表明；从不把 null 当作选择；
  - 检查：忽略 `placed`；放入 profile 时保留 bundle 中直接写的部分；把被拒绝的部分当作选项；把其他部分没有安装的选择算到候选头上；把其他部分的依赖算到候选头上；一个 profile 的拒绝让整个表单失败；
  - 读取：把无法读取的文件当作链接到外部；不检查链接；不给版本号；读取期间保存 profile 不拒绝。

**其他验证（本地）。**
- 整个工作区的离线测试：2008 项通过（19 分 22 秒），即 107e642b 的 1989 项加新增的 19 项；测试前后 `git status --porcelain --ignored` 完全相同。
- 静态检查：ruff check、ruff format（1013 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（5f464d05f5575b20）、`git diff --check`、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。
- App：`pnpm typecheck`、`pnpm lint` 通过；测试 1514 项通过。重新录制时集成测试 87 项通过、1 项失败，就是 §19.1 登记的那一项。
- 源码中默认主目录的 19 个 profile（39 次检查）读取一次表单约 3–4 秒。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；Host 指南和 Roadmap 的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。

**真实安装包验证**（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）。
- 构建：`0.6.9-107e642bb306-dirty.20261226174233`，由最终工作区构建；构建前后 checkout 相同；App 的 Web 导出用完已删除。
- 场景：`config init reference` 和 `alphaavatar setup reference` 之后，在 profiles 下加入：复制的 loop profile、只写 `plugin: default` 的、空的、不是 YAML 的、链接到主目录之外的、把 TTS 换成 `voiceai` 的语音 profile、读取 `<SANDBOX_PAT>` 的 MCP profile；启动 Host，经 API 存入 `SANDBOX_PAT`，读取 `GET /api/configs` 和表单（协议 5f464d05f5575b20）。
- 结果（表单 200，3.56 秒）：
  - 每项的版本号与文件的 SHA-256、`GET /api/configs` 一致；`sections` 仍是 reference 自己的 12 个 profile；读取前后配置文件的内容和链接都相同。
  - 复制的 loop profile 适用于 loop；`voiceai` 的语音 profile 适用于语音；只写 `plugin: default` 的在 5 个部分都能加载，persona 中附 `alpha-avatar-plugins-persona[face]` 缺少 `insightface`（该 profile 用 persona 的默认设置，人脸识别是打开的）。
  - MCP profile 为 `not_installed`：setup 没有安装 MCP，`unavailable` 给出 `alpha-avatar-plugins-mcp`，且这台 Host 的 Setup 能安装它。
  - 空的为 `undetermined`，不是 YAML 的为 `unreadable`（第 2 行），链接到外部的为 `outside`，答复中没有它指向的路径。
  - 存入的凭据值只出现在 Host 的私有凭据文件中，答复、Host 日志和沙箱 HOME 中其他文件都没有。
  - 与源码不同的一点：安装包中 `config init` 在 setup 安装插件之前运行，写出的 context 和 router profile 只有 `plugin: default` 和 `init_config: {}`，所以它们在 5 个有 `default` 实现的部分中都能加载，分别作为这 5 个部分的候选；status、memory、persona 的 profile 写了各自独有的设置，只适用于自己。这符合规则：它们在每个部分分别选择该部分自己的 `default` 实现；App 显示时会看到 router 的选项中有 context 的 profile。用户复审后的决定见下文“fd1bd2fc 复审”。
- 沙箱和安装包用完已删除。

**剩余限制，以及留给单元 B、C 的部分。**
- 只看顶层设置：只写了嵌套设置、没写区分部分的顶层设置的 profile（例如没有 `plugin` 的 loop profile）为 `undetermined`，补上 `plugin` 即可。
- 共有设置下选择了这里不认识的实现（既没有安装，目录也不提供）时，判为 `undetermined`，不归到任何部分。
- 只写多种类型共有的实现名、其余为默认值的 profile（如安装包中 `config init` 写出的 context 和 router profile）在每个这样的部分都是候选，在各部分分别选择该部分自己的 `default` 实现。用户复审确认保留这种跨部分候选，不重命名各类型的实现，也不调整 `config init` 的时机；单元 C 显示时须给出完整的 profile 路径、适用的部分和共用影响，App 不按文件名猜测归属。
- 检查针对的是这个 bundle：一个 profile 在别的 bundle 中能加载、在这里因跨部分的约束被拒绝，是可能的。
- 每个被表明的部分都完整加载一次 bundle：默认主目录约 3–4 秒；profile 越多，时间大致按比例增加。
- 本轮只读：选定 profile 后写回 bundle 的 `profiles` 引用、保存、修订冲突和恢复属于单元 B（保存时用什么形式接收所选的 profile，由单元 B 决定）；App 中显示候选、选择和说明属于单元 C；相应的设计画框由设计 agent 修订。

**证据**：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-profile-candidates/`（README 逐项说明）。

**下一步。** 停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B、C，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI，与 107e642b 的结果分开记录。

**fd1bd2fc 复审：候选检查之间的环境、版本扫描的路径边界（2026-12-27）。** 用户推送上文为 fd1bd2fc。单元 A 已完成的结论保持；profile 候选契约还有两项 P2，修复后停在 review，暂不开始单元 B、C。另外确认：`plugin: default` 的跨部分候选保留，不重命名各类型的实现，也不调整 `config init` 的时机；文档不写成“在各部分含义相同”，它们在各部分分别选择该部分自己的 `default` 实现；单元 C 须显示完整的 profile 路径、适用的部分和共用影响，App 不按文件名猜测归属。上文两处措辞已按此改正。

fd1bd2fc 的 CI（按它自己的 SHA；证据 `/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-profile-candidates-review/ci/`）：
- Docs site（51988371215）、Linux package（51988370774）：第 1 次即通过。
- Quality（51988370724）：第 1 次即通过。app（App 的测试 1514 项）、lint、build 通过；install 的离线测试 2008 项通过（19 分 55 秒），checkout 比较通过。
- macOS bundle（51988370694）：第 1 次没有分配到 hosted runner，作业没有执行；第 2 次（我重跑）在 macos-15-arm64 上通过（18:50:47–18:53:36）。
- iOS App（51988370691）：第 1 次没有分配到 hosted runner，作业没有执行；第 2 次（我重跑）在 macos-26-arm64（Xcode 26.6）上通过（18:45:42–19:38:01）：为模拟器构建，启动真实 Host，App 运行中和冷启动时打开邀请链接。
- 五项都按 fd1bd2fc 自己的 SHA 通过：macOS bundle 和 iOS App 在第 2 次。

P2-1：候选检查之间的环境污染。
- 问题：每个候选都在同一个子进程中调用 `load_application()`，加载时补上的凭据留在环境中，后面的候选会读到前面的。复现：Host 的环境中 `TOKEN` 为空，.env 中为 `INFO`；Host 候选写 `log.level: ${oc.env:TOKEN}`，单独加载时应被拒绝；先检查含 `<TOKEN>` 的 MCP 候选，环境被补成 `INFO`，Host 候选就被误报为 `loads`。读取表单时最先加载的当前 bundle 也会这样补上变量。
- 修复（`tools/setup/describe.py`）：
  - `_form()` 在 `load_environment()` 之后、加载当前 bundle 之前，保存一次环境（`prepared`），即 start 加载 bundle 之前的环境；
  - `_checked()` 先把环境换成它，再用同一份 settings 加载；结束时（加载成功、配置被拒绝或其他异常）把检查前的环境放回去。沿用仓库已有的做法（Avatar 加载时先换成 Host 的环境，`host.py`、`run.py` 保存后在 `finally` 中恢复），没有为 MCP、请求头或变量名设特例，也没有改动管理服务主进程的环境。start 的读取规则和顺序不变。
  - 第一版每次检查都从进程开始时的环境重新读取 .env 和已存凭据，结果正确，但每次 `load_environment()` 都要为默认凭据解析所有已安装的插件，读取一次表单从约 3 秒变成约 7 秒；改为只读取一次、保存那时的环境。这与重新读取的结果相同，而且整个表单只读取一次 .env 和已存凭据，各候选读到的一致。
- 测试（`test_forms.py`）：
  - 三种情况：先检查 MCP 候选；先检查 Host 候选；当前 bundle 自己也读取这个变量。每种都要求 MCP 候选为 `loads`、Host 候选被 host 拒绝并定位到 `host.log.level`，并在单独的进程中按 start 的方式加载这个 bundle、把候选放进去，结果一致（`loads`、`ValidationError`）。
  - 直接调用 `_checked()`：能加载、被拒绝、加载因其他原因失败（`unchecked`）三种情况下，检查后环境都与检查前完全相同；检查时环境是 start 加载 bundle 之前的那一份，不含进程在检查前另外持有的变量。
- 修复前（生产文件按 fd1bd2fc）：先检查 MCP 候选、当前 bundle 读取这个变量两种情况下，Host 候选都被报为 `loads`；先检查 Host 候选时正确，结果随顺序变化。直接调用的用例因为旧的 `_checked()` 参数不同，报为 `unchecked`。

P2-2：候选版本扫描越过路径边界。
- 问题：子进程把链接到主目录之外的 profile 标为 `outside`，但管理服务在读取前后核对版本号时（`profile_revisions()`），已经直接读取了外部目标，并把它内容的摘要填进 `revision`。
- 修复（`service/management/components/configuration/files.py`）：`profile_revisions()` 在读取前先按加载时的规则检查（`check_inside`），指向外部的不读取，版本号为空；与候选正文读取的边界相同。主目录内的链接、正常的版本核对和读取期间修改的检测不变。
- 测试（`test_forms.py`）：用审计钩子（`sys.addaudithook` 的 `open` 事件）记录读取表单时实际打开的每个文件：管理服务的读取（版本扫描）和表单自己的读取（在测试进程中调用 `describe._form()`）都没有打开外部目标，不论通过链接还是直接打开；主目录内的链接照常打开和核对；外链候选为 `outside`、`revision` 为空；答复中既没有外部路径，也没有外部内容的摘要。
- 修复前：外链候选的 `revision` 就是外部内容的摘要。另用同样的钩子单独跟踪版本扫描（`prefix/revision-scan-trace.txt`）：fd1bd2fc 的代码打开了外部目标，并给出了它的摘要；修复后没有打开，版本号为空，其余 12 个 profile 照常读取。

变异：19 项全部被拦下。本轮 5 项：
- 检查从进程当时持有的环境开始，而不是 start 加载 bundle 之前的环境；
- 那份环境在当前 bundle 加载之后才保存；
- 检查后不放回原来的环境；
- 两者都不做（即旧代码）；
- 版本扫描不检查边界。

第一项第一次指向了一个它影响不到的用例（每次检查仍会放回它补上的变量，前一个候选补上的不会带到下一个；会带进来的是当前 bundle 补上的），改为指向能区分的两个用例后被拦下；顺序造成的污染由第四项覆盖。另外上一轮的 14 项在新代码上重跑，都被拦下。

其他验证（本地）：
- 整个工作区的离线测试：2013 项通过（19 分 55 秒），即 fd1bd2fc 的 2008 项加新增的 5 项；测试前后 `git status --porcelain --ignored` 完全相同。
- 受影响的测试（表单、规则、describe）：75 项通过；读取一次默认主目录的表单约 2.7 秒。
- 静态检查：ruff check、ruff format（1013 个文件）、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（5f464d05f5575b20，答复结构没有变化，协议不变，所以不需要重新录制 App 的契约答复）、`git diff --check`、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；Host 指南和 Roadmap 的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。

真实安装包验证（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）：
- 构建：`0.6.9-fd1bd2fc8dee-dirty.20261226191429`，由最终工作区构建；构建前后 checkout 相同；App 的 Web 导出用完已删除。
- 环境隔离：
  - Host 的环境中 `TOKEN` 为空，.env 中为 `INFO`；reference 自己的 tools profile 用 `<TOKEN>` 读取它（读取表单时，当前 bundle 的加载会补上它）；
  - 候选为 MCP profile `mine/a-mcp`（`<TOKEN>`，以及经 API 存入的 `<SANDBOX_PAT>`）和 Host profile `mine/b-host`（`log.level: ${oc.env:TOKEN}`）。
  - 结果：表单 200；`mine/a-mcp` 为 tools 的 `loads`，`mine/b-host` 被 host 拒绝（`host.log.level`）。用这个包的 Python 按 start 的方式加载 bundle、分别把候选放进去：`loads` 和 `ValidationError`，与表单一致。
- 外链读取边界：
  - `mine/away` 链接到主目录之外；Host 在 `strace -f`（只跟踪 open 类调用）下运行，记录 Host 和它启动的子进程打开的每个文件，共 7 个进程、55748 次。
  - 结果：外部目标被打开 0 次，按链接名打开 0 次；主目录内的 profile 照常被 Host（版本扫描）和读取表单的子进程打开（如 `mine/b-host.yaml`）。答复中 `mine/away` 为 `outside`、`revision` 为空，没有外部路径和内容摘要。
- 读取前后配置文件的内容和链接都相同。存入的凭据值只出现在 Host 的私有凭据文件中，答复、Host 日志、调用记录和沙箱 HOME 中其他文件都没有。
- 沙箱和安装包用完已删除。

本轮发现、只报告未修复：管理服务读取表单前后对当前 bundle 文件的核对（`files.snapshot()`）同样不检查路径边界：bundle 自己引用的 profile 链接到主目录之外时，它会读取外部目标并算出摘要。表单随后被拒绝（`config_refused`），但读取已经发生；若读取期间有文件变化，`config_changed` 的 `details` 会带上这个摘要。`snapshot()` 也供 start、`config check` 的版本绑定使用，超出本轮点名的范围，没有改。

剩余限制：上文“剩余限制”各条照旧（`plugin: default` 的跨部分候选按用户的决定保留）；另外，检查只隔离环境变量。加载时其他进程内的状态（日志隐藏变量名的集合、已导入的插件）不会改变检查结果，没有隔离。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-profile-candidates-review/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B、C，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI，与 fd1bd2fc 的结果分开记录。

**96aee88c 复审：共享版本读取的路径边界（2026-12-27）。** 用户推送上文为 96aee88c。复审确认上一轮的两项定点修复（候选检查之间的环境、候选版本扫描的路径边界）通过，保留；单元 A 的完成状态保持；profile 候选单元等这组问题修复、复审，并且对应提交的 CI 通过后再收尾。本轮只补齐共享版本读取的路径边界，暂不开始单元 B、C。

96aee88c 的 CI（按它自己的 SHA，与 fd1bd2fc 分开记录；证据 `/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-shared-revision-boundary/ci/`）：五项都在第 1 次通过。
- Docs site（52077345050）、Linux package（52077344593）。
- macOS bundle（52077344594）：macos-15-arm64（07:49:46–07:53:09）。
- Quality（52077344675）：app（App 的测试 1514 项）、lint、build 通过；install 的离线测试 2013 项通过（27 分 23 秒），checkout 比较通过。
- iOS App（52077344632）：macos-26-arm64（Xcode 26.6，07:49:48–08:37:49），为模拟器构建，启动真实 Host，App 运行中和冷启动时打开邀请链接。

问题（复审确认，这些都在实际调用路径上，不只是未使用的旧代码）：
- Setup 读取表单之前就调用 `snapshot()`：当前 bundle 引用的 profile 链接到所属目录之外时，外部目标已经被打开并算出摘要；读取期间有文件变化时，`config_changed` 的结果会带出这个摘要。
- 配置检查即使拒绝配置，结果的 `files` 也是这份快照，不需要竞态就会带出外部摘要。
- `current_files()` 同样直接读取，运行中 Avatar 的状态检查会调用它。
- 我在核对调用方时另外发现，`list_configs()`（`GET /api/configs`）也会顺着链接打开外部目标、返回它的摘要；App 启动 Avatar 时，把列表中 bundle 的 revision 作为 `reviewed` 发给 Host。它不在复审点名的范围内，经用户同意一并修复。
- 上一轮记录说 `snapshot()` 也供 start 的版本绑定使用，这不准确：start 用的是加载自身记录的版本（`files_read()`），`snapshot()` 供配置检查、Doctor 和 Setup 表单使用，运行中 Avatar 的检查用的是 `current_files()`。

修复（`service/management/components/configuration/files.py`；复用加载的路径规则 `check_inside`，在读取之前判断，不是在答复末尾过滤）：
- `_inside()`：命名的 bundle、profile 的真实位置是否在所属目录内，规则与加载相同；只解析路径，不打开文件。
- `_current()`：一个文件现在的版本号。命名的 bundle、profile 先判断位置，在目录之外的不打开，记为 `outside`；按路径指定的文件在它所在的位置读取；已不存在或无法读取的记为 `missing`。
- `snapshot()`：命名的 bundle 在目录之外时返回空，与无法读取时相同，因为加载在这里就被拒绝，不会再读取任何文件；它引用的 profile 用 `_current()`。按路径指定的文件照旧读取。
- `current_files()`：按名称（`bundles/…`、`profiles/…`）记录的文件用所属目录的规则，按路径记录的照旧读取。
- `list_configs()`：经链接指向目录之外的 bundle、profile 不列出，也不打开。没有用占位值代替 revision，因为 App 会把它当成审阅过的版本发给 Host；要在列表中说明原因，需要新增字段、改变协议，留给单元 C 决定。
- `profile_revisions()`：改用 `_current()`，结果不变（目录之外和无法读取的都为 null）。
- 被拒绝的路径怎样表示：`outside` 和 `missing` 都不是 `sha256:` 开头的版本号。启动请求的 `reviewed` 只接受 `sha256:` 版本号，所以调用方不会把它们当成已读取、已核对的文件；运行中的 Avatar 把它们算作有变化（`restart_required`）。答复结构没有变化，协议仍是 5f464d05f5575b20。
- 主目录内的合法链接、普通文件修改、按路径指定配置文件的能力、启动时绑定已审阅版本，以及读取期间修改的检测，都不变。

测试：
- 新的辅助模块 `tests/support/opened_files.py`：用审计钩子（`open` 事件，`open()` 和 `os.open()` 都会触发，所有线程都记录）记录实际打开的文件。上一轮 `test_forms.py` 中自带的钩子改用它。
- `test_home.py`：
  - 命名的 bundle 或它引用的 profile 链接到目录之外（两种情况）：`snapshot()`、列表、`current_files()` 都没有打开外部目标（经链接和直接都没有），其他 profile 照常打开；`snapshot()` 中 bundle 为空、profile 为 `outside`，列表不列出它，`current_files()` 为 `outside`；三者结果中都没有外部内容的摘要，包括 start 之前读到的那个。
  - 主目录内的链接、按路径指定的文件（包括指向主目录之外的链接）和普通修改都照常：`snapshot()` 读取并给出版本号，列表列出内部链接，修改后版本号随之更新。
- `test_forms.py`：bundle 自己的 host profile 链接到目录之外。表单被拒绝（`config_refused`），管理服务读取前后的核对都没有打开外部目标。读取期间另有文件保存时（`config_changed`），`details` 中这个 profile 为 `outside`，没有摘要。
- `test_host_service.py`：真实的 `config check` 子进程拒绝这个 bundle（退出码 2）。结果的 `files` 中它为 `outside`，管理服务没有打开外部目标，结果中没有摘要。
- `test_avatar_service.py`：运行中的 Avatar 加载过的 voice profile，随后改为链接到内容相同的副本。副本在目录内时照常读取，没有变化；在目录之外时不打开，`restart_required` 为 true，`changed_files` 列出它。

修复前（生产文件按 96aee88c）：新增的 8 项和改写的 1 项中，6 项失败，其中运行中 Avatar 目录之外的用例还在拆卸时报错（断言失败后没有停止 Avatar，报告任务泄漏）；3 项通过，都是修复前也应通过的：内部链接与按路径指定的文件、上一轮的外链候选、运行中 Avatar 的目录内情况。失败的原因都是外部目标被打开、答复带出了外部摘要，或者运行中的 Avatar 把外链当作没有变化。

变异：31 项全部被拦下。本轮 12 项：
- 读取时不检查边界：快照中的 bundle、快照中的 profile、`current_files()`、列表中的 profile、列表中的 bundle；
- 先读取再判断（只过滤结果）；
- 把 `outside` 记为 `missing`；把被拒绝的 bundle 写进快照；扫描把 `outside` 当作版本号；
- 按路径指定的文件也套用 bundle 的边界（`current_files()`、`snapshot()` 各一项）；
- 拒绝所有链接，包括主目录内的。

前几轮的 19 项在新代码上重跑，也都被拦下；其中“版本扫描不检查边界”一项按新代码改写。第一次汇总时，脚本把参数中带空格的用例 ID 截断，误报 5 项未拦下；按完整 ID 重新核对各项日志，全部被拦下，脚本已改正（`summary.txt` 是第一次的汇总，`summary-exact.txt` 是改正后的）。

其他验证（本地）：
- 整个工作区的离线测试：2021 项通过（19 分 26 秒），即 96aee88c 的 2013 项加新增的 8 项。测试前后 `git status --porcelain --ignored` 完全相同，代码的 diff 也相同，与证据中的 `fixed/fix.diff`、`fixed/tests.diff` 一致。
- 受影响的测试（`tests/management`、`tests/configs`）：740 项通过。
- 静态检查：ruff check、ruff format（1014 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（5f464d05f5575b20，答复结构没有变化，不需要重新录制 App 的契约答复）、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；Host 指南和 Roadmap 的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。

真实安装包验证（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）：
- 构建：`0.6.9-96aee88c2bfc-dirty.20261227091320`，由修复后的工作区构建。用的是 `--max-glibc 2.32`，与此前在本机的构建相同：本机按自身的 glibc 2.32 编译源码包；第一次按默认的 2.28 构建，在平台下限检查处停止。构建前后 checkout 只有本日志不同（构建期间我在追加这一段）；App 的 Web 导出用完已删除。
- 场景：
  - `mine/away` 链接到主目录之外的 profile 副本，`away` 链接到主目录之外的 bundle 副本；两个副本各加了一行，摘要与主目录内的文件都不同；
  - `naming` 把 host 部分指向 `mine/away`；`mine/near` 链接到主目录内的 host profile；
  - 按路径指定的 `given.yaml` 是指向主目录之外 `explicit.yaml` 的链接；
  - Host 在 `strace -f -y`（只跟踪 open 类调用，记录每次实际打开的真实路径）下运行。
- 结果：
  - `GET /api/configs`：bundle 为 `naming`、`reference`，没有 `away`；profile 中有 `mine/near`（带版本号），没有 `mine/away`。
  - Setup 表单：`reference` 200，候选 `mine/away` 为 `outside`、版本号为空，`mine/near` 在 host 部分为 `loads`；`naming` 422 `config_refused`；`away` 400 `invalid_name`。
  - 配置检查（经 API）：`naming` 退出码 2，`files` 中 `profiles/mine/away` 为 `outside`；`away` 退出码 2，`files` 为空；`given.yaml` 退出码 0、有效，`files` 中它的版本号就是 `explicit.yaml` 的摘要，按路径指定的文件照常读取。
  - 调用记录：Host 及其子进程共 10 个进程、118397 次打开调用。两个外部副本被打开 0 次，`mine/away.yaml`、`bundles/away.yaml` 两个链接名也是 0 次；`mine/near.yaml` 7 次、`naming.yaml` 9 次、`given.yaml` 2 次（经链接打开的是 `explicit.yaml`），都照常打开。
  - 运行中的 Avatar：用这个包的 Python 和它自己的 start 加载启动 reference，成功（运行时用替身，沙箱中没有会话服务）。把 voice profile 改为链接到内容相同的副本：副本在目录内时 `restart_required` 为 false；在目录之外时为 true，`changed_files` 列出它。调用记录（2 个进程、12406 次）中外部副本被打开 0 次，目录内的副本经链接打开 1 次。第一次运行时沙箱中看不到证据目录里的探测脚本，这一步没有执行；拆成单独的脚本、先把探测脚本复制到沙箱的工作目录后重跑。
- 答复中没有两个外部副本的摘要。voice 的外部副本与主目录内的 voice profile 内容相同，所以它的摘要就是那个 profile 的正常版本号，出现在表单和检查中（读取时 voice 还是原文件）。拒绝 `naming` 的表单和检查，错误详情中照旧写出链接指向的位置（加载原有的信息），没有摘要。
- Host 读取前后、Avatar 核对前后（替身改的链接放回之后），配置文件的内容和链接都相同（18 个文件和链接）。经 API 存入的凭据值只出现在 Host 的私有凭据文件中；答复和命令输出中也没有 CI 的占位凭据值。
- 读取期间文件发生变化的情况无法在真实包中控制时机，没有复现，由上面的测试覆盖。
- 沙箱和安装包用完已删除。

本轮发现、只报告未修复：
- 按路径指定、位于 bundles 目录中的配置文件：检查和 Doctor 的结果按路径命名它，start 的记录按 `bundles/<name>` 命名它（原有）。用检查结果的 `files` 作为同一路径启动的 `reviewed` 时，名称对不上。
- 按路径指定、经 bundles 目录中的链接指向主目录之外的文件：start 照常加载（按显式文件的规则），但运行中 Avatar 的检查按 bundle 的规则把它记为 `outside`，`restart_required` 为 true。这是本轮修复带来的保守结果，外部目标不会被打开。如果改为按路径命名它，加载期间被改为指向外部的命名 profile 之后也会按路径的规则读取，所以保留按名称决定规则。
- 先检查位置再读取，两步之间链接被改为指向外部的竞态与加载本身相同，没有消除。
- 配置检查和 Setup 表单拒绝外链 profile 时，错误信息照旧写出链接指向的位置（加载原有的信息，与 CLI 相同），没有摘要。
- 列表不列出外链文件，但不说明原因；要说明原因需要协议字段，留给单元 C。

剩余限制：上文各条照旧。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-shared-revision-boundary/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B、C，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI，与 96aee88c 的结果分开记录；profile 候选单元在这组修复复审通过、对应提交的 CI 通过后收尾。

**6e91f512 复审：显式文件的身份、按部分目录选择 profile（2026-12-27）。** 用户推送上文为 6e91f512。复审确认一项 P2：`bundles/external.yaml` 是指向主目录之外合法配置的链接，用户按显式路径启动时，启动成功，但没有修改任何文件，状态就显示 `restart_required=true`，重新启动也消除不了。同源的还有上文已报告的问题：显式文件位于 bundles 目录中时，配置检查与启动记录的文件键不一致。同时，用户在对话中决定改变 profile 的布局，取代 fd1bd2fc 复审时“保留跨部分候选”的决定：
- 每个部分的 profile 放在自己的目录中，即 `<组>/<层>/<部分>/<名称>.yaml`，层取自各部分 schema 的声明；`config init` 把每个命名为 `main`。不用 plugin 的值命名，因为 12 个部分中只有 7 个有单一的 `plugin`，关闭时没有值，而且改了实现，文件名就过时了。
- Setup 只把 profile 作为所在目录对应部分的选项，去掉按内容判断部分的规则，保留按 start 方式的加载检查；加载不强制这个布局；不在任何部分目录中的 profile 仍列出并写明原因，但不作为选项。
- 不考虑兼容（快速开发中）：旧布局 `<组>/<层>/<部分>.yaml` 不再识别。

6e91f512 的 CI（按它自己的 SHA，与 96aee88c 分开记录；证据 `/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-explicit-file-identity/ci/`）：
- Docs site（52089938906）、macOS bundle（52089938414）、Linux package（52089938484）：第 1 次即通过。
- iOS App（52089938501）：第 1 次分到了 runner（macos-26），在“The App's dependencies”步骤失败。原始日志显示，corepack 从 registry.npmjs.org 下载 pnpm 10.26.2 的 tarball 时，TLS 连接被对方关闭（`SocketError: other side closed`），读到 0 字节。判断为一次下载失败，依据：96aee88c 以来工作流和 App 都没有改动；96aee88c 的 iOS 用同一个固定版本的 pnpm 安装成功；同一提交的 Linux package 的 App 作业 09:44 从同一份 lockfile 安装成功。所以只重跑了失败的作业，第 2 次：通过（macos-26-arm64，09:59:44–10:44:49，pnpm 10.26.2 的安装用了 2 分 46 秒）。
- Quality（52089938451）：第 1 次 build、lint、app（App 的测试）通过；install 的离线测试步骤超过了它的 30 分钟上限。到期时已结束 1523 项（共 2021 项），最后一项在 1801.6 秒才开始，没有卡住的测试。这一提交没有改动的测试文件，在这台 runner 上比 fd1bd2fc 那台慢 1.4–1.8 倍（Doctor 的会话测试 198→282 秒，macOS 校验 58→95 秒，清理 27→49 秒）；表单测试在最近两轮从 251 秒增加到 535 秒。整套测试在 fd1bd2fc 的 runner 上用了 19 分 55 秒，在 96aee88c 的上用了 27 分 23 秒，已经接近上限。为取得 6e91f512 自己的测试结果，重跑了失败的作业，第 2 次：同样在 30 分钟上限处停止，已结束 1380 项，最后一项在 1803.3 秒才开始（表单测试 614 秒，Doctor 的会话测试 297 秒）。两次运行中已经跑过的测试（约为全部的 75% 和 68%）都没有失败。6e91f512 的 Quality 因此记为失败（超时），没有它自己完整的测试结果。工作流的小修复在本轮源码中（`quality.yml`：这一步 45 分钟，作业 60 分钟），只能在下次推送后由 CI 验证。

修复一：文件按选择它的方式记录（`configuration/files.py`、`avatar/loading.py`）。
- `files_read(paths, source, files)` 接收这次加载的 `ConfigSource`：配置本身按选择它的方式命名，按名称选择的 bundle 为 `bundles/<名称>`，按路径指定的文件为这个路径，不论它位于哪个目录；profile 按名称命名（`profiles/<名称>`）。原来的 `_named()` 按所在目录命名，丢失了选择来源，现在只用于 profile（`_profile()`）。
- 名称就是之后读取它的规则（`current_files()`）：按路径记录的文件按显式文件的规则在原处读取，按名称记录的 bundle、profile 仍在读取前检查边界。命名路径被拒绝后不会改用显式读取，也没有隐藏重启提示。
- 配置检查的 `files`（`snapshot()`）本来就按这个规则命名，所以检查结果可以直接作为同一配置启动的 `reviewed`。
- 启动请求的说明（`StartAvatar`）写明了 `reviewed` 怎样命名文件。

修复二：按部分目录选择 profile（`configs/loading/composing.py`、`configs/template.py`、`tools/setup/describe.py`）。
- `profile_name(group, section, name=MAIN)` 给出 `<组>/<层>/<部分>/<名称>`，`profile_section(name)` 给出名称所在目录对应的部分（没有则为空），层都取自 `layers()`，没有写死任何部分。`claimed_sections()` 和 `_section_settings()` 已删除。
- `config init` 按 `profile_name()` 写出 `<bundle>/<层>/<部分>/main.yaml`，模板中 bundle 的注释也说明了这个布局。
- 表单的 `_profiles()`：先按 `profile_section()` 确定部分，不在任何部分目录中的为 `undetermined`，不作检查（Host 的版本扫描仍读取它，给出版本号）；其余照旧读取（`outside`、`unreadable`），再在这一个部分检查一次，能加载的进 `fits`，被拒绝的进 `refused`。表单不再需要各设置可选的实现。
- API 的说明（`ProfileChoice`、`ProfileProblem`、`ProfileRefusal`）按新规则改写。

契约：答复结构没有变化，但行为变了，按契约规则把 `SEMANTIC_REVISION` 增为 12，协议变为 511f5661b692a1f7。6e91f512 的路径边界（列表不列出、`files` 中的 `outside`、运行中 Avatar 算作有变化）也是结构不显示的行为变化，当时应该增加而没有增加，这次一并写进 12 的说明。已重新生成 App 的 `generated.ts`，并按 CONTRIBUTING 的做法从真实 Host 重新录制 App 的契约答复：变化的只有 profile 的名称、它们的版本号（每个 profile 头部的注释写着自己的引用名，内容随之变化）、协议和每次录制都不同的值。录制时集成测试 87 项通过、1 项失败，就是 §19.1 报告过的那一项（期望 `construct Host`，Host 报告 `check the credentials`），此前每次录制都是这个结果，在 4f25a882 上也失败，与本轮无关。

文档：配置指南（布局表、bundle 示例、按部分目录的说明、目录树和示例输出）、Host 指南（候选规则和 profile 名称示例）、应用主目录、Doctor、升级指南，中英文同步；App 中 profile 名称的示例注释；Roadmap CFG-01。

测试：
- `test_avatar_service.py`（经过真实加载链：选择、加载、`files_read()`）：`bundles/external.yaml` 链接到主目录之外的配置副本，或链接到主目录内的 bundle（两种情况）。按显式路径启动，记录中是这个路径，没有修改时不提示重启；修改目标后检测到变化。配置检查取得的修订用于显式路径启动，没有修改时能启动；检查之后修改，绑定的启动失败（`configuration_changed`）。指向外部时，按 bundle 名选择会在打开外部目标之前被拒绝，什么也不记录。
- 上一轮的回归仍在：已加载的命名 profile 后来改为指向外部时，仍报告变化，且不读取外部目标；内部合法链接和普通 bundle 照常。
- `test_profiles.py`：每个部分的目录（任意名称、多段组名）只属于该部分；缺少组名、只有部分名作文件名（旧布局）、另一层的目录，都不属于任何部分。取代按内容判断的测试。
- `test_forms.py`：每个 profile 只作为所在目录对应部分的选项。`plugin: default` 放在 context 目录中只是 context 的选项；Host 的设置放在 loop 目录中被 loop 拒绝，不会提供给 Host；空 profile 是该部分的默认值；不在任何部分目录中的（包括旧布局的名称）为 `undetermined`。其余候选测试改为把 profile 放在对应部分的目录中。环境隔离的三种情况改为用组名决定检查顺序：新布局下 `host/` 总排在 `plugins/` 之前，原来按文件名前缀排序的“先查 MCP”实际上先查了 Host，这是变异检查发现的（见下）。
- 其余测试中 `config init` 写出的 profile 名称都改为新布局，共 13 个文件。

修复前：
- 显式路径（生产文件按 6e91f512）：两种情况都失败。指向外部时，没有修改任何文件，就显示 `restart_required` 为 true，`changed_files` 为 `bundles/external`，即复审报告的问题；指向内部时，记录中没有它被启动时用的路径，即文件键不一致。另有 2 项拆卸时报错：断言失败后没有停止 Avatar。
- 布局（把 6e91f512 的 `composing.py`、`template.py`、`describe.py` 临时放回，测试后恢复，diff 前后一致）：表单测试和新建 bundle 的测试失败，因为 `config init` 写出的是旧名称；规则测试无法导入 `profile_name`。另用一个探测脚本直接读取表单：在 6e91f512 上，写着 `plugin: default` 的 profile 不论放在哪里，都是 context、status、router、memory、persona 五个部分的选项；修复后，放在 context 目录中的只是 context 的选项，不在任何部分目录中的为 `undetermined`。

变异：34 项全部被拦下。本轮 8 项：
- 显式文件按所在目录命名；bundle 不按名称命名；
- 不在部分目录中的也作为选项；忽略层，只看部分名；识别旧布局；组名可省略；`config init` 写旧名称；被拒绝的也列为能加载。

上一轮的 12 项（测试 ID 按新名称更新）和更早仍适用的 14 项在新代码上重跑。按内容判断部分的 5 项随规则一起删除，因为它们改的代码已经不存在。第一次运行中，“检查既不从 start 的环境开始、也不放回”一项没能让“先查 MCP”那个用例失败；原因是这个用例在新布局下实际先查了 Host，测试已改为用组名决定顺序，这 4 项环境隔离的变异重跑后都被拦下。

精简测试与按包运行（用户在本轮中的要求）：用户要求只保留有必要的测试，删除没有意义的（例如长度检查），并且每个包的测试只在这个包有改动时才运行。
- 合并（覆盖不变，次数减少）：
  - 表单的凭据来源测试，原来 20 个组合、1 个普通变量、3 个“一个变量两种读法”，共 24 次读取表单，每次还要另起一个进程按 start 加载；合并为一个主目录，每种组合一个变量和一个 MCP 服务器，读一次表单、加载一次，约 130 秒降到 6 秒。第 5 轮针对它们的 14 项变异在合并后的测试上全部被拦下。
  - 环境隔离从 3 个用例合为 2 个（一个主目录中两个 Host profile，分别排在 MCP 之前和之后；另一个主目录中 bundle 自己也读这个变量），按 start 加载的核对只做一次；21 秒降到 11 秒，4 项隔离变异都被拦下。
  - 表单测试文件从 49 项、227 秒降到 24 项、约 86 秒（本机）。
- 审查：5 个只读的子 agent 分组读完全部测试（Core、Agents、RTC 150 项；插件 212 项；Host 两组共 764 项；App 1401 项），按标准列出候选：只固定一个常量、默认值或写法而不检验行为；只核对数量或长度；只检查存在；与另一个测试重复；只测试测试工具。每个候选我都读过再删。
- 删除的整个测试（Python 11 项和 1 个参数用例）：测试框架 `--stress-seconds` 参数的解析；Doctor 测试辅助函数自己的测试；`SEMANTIC_REVISION >= 7` 的常量核对；策略表覆盖所有动作（参数化测试已覆盖）；`loopback` 属性（TLS 测试已覆盖）；仓库版本一致（`version.py check` 的测试和 lint 已覆盖）；podspec 版本（已并入命令测试，保留“检查确实读到 podspec”这一行）；安装脚本与执行器的交接常量（行为测试已覆盖）；CLI 升级的 .env 优先于已存凭据（目标端测试已覆盖）；表单中两个“未安装也能读取”的测试（describe 的测试已覆盖）；链接 bundle 测试中链接在内部的用例（链接共用的测试已覆盖）；persona 中与另一个测试步骤相同的 `cancelled-source` 用例。
- 删除的单条断言（约 30 处）：长度核对（host_id 32 位、pin 32 字节、指纹 64 位、revision 40 位和 sha256 64 位）、默认值核对（TTS 速度、Voice AI 的模型和语言、请求并发 4、健康检查绑定地址、中继的主机上限、存储格式版本）、示例文字和提示词、`--help` 的命令列表和已移除命令的退出码、本测试自己构造的数据的求和、恒等式（`layers()` 与 `profile_sections()`）、只检查文件存在或以 `{` 开头，以及与其他测试重复的几处（`start absent`、overrides 的 400、能力未安装的提示）。
- App 删除 15 项、精简 15 个参数用例（1514 项降到 1484 项）：只列出 fixture 文件名、只复述常量、只检查属性不存在、与其他测试同一路径重复的若干页面和流程测试；错误类型的用例按状态码各留一个（`kindOf` 只按状态码决定，两个代码例外）。
- 保留并说明理由：防止测试联网的 harness 自检（`owned_addresses`）、压力测试（`--stress-seconds` 下有意义）、App 的无障碍门槛和 SPKI 算法的独立校验（测试工具的测试，但前者是每个页面测试的门槛，后者是唯一独立于 Swift 的校验）、44 点触控目标、CLI 输出和终端颜色（用户读到的内容）、`ExecutionView` 的字段集合（保证执行视图不带配置）。
- 用户的后续决定：App 中设计样式数值的核对（如 hairline、填充色、主题常量）保留；其余改掉：
  - 只核对中文措辞的 12 个测试，改为每页检查“页面上没有残留英文”：新的 `tests/support/no-english.ts` 取页面上所有文字和无障碍标签，找出英文目录中、中文目录说法不同的文字（整段相同，或含有其中两个词以上的一句），测试自己放到页面上的数据（如测试外壳用英文写的路径 Access）除外。需要导航的测试改为用目录中的文字找按钮，不再写死中文。
  - 这个检查第一次运行就发现一个产品缺陷：开关组件（`src/components/controls/inputs.tsx`）把状态写死为英文 “On/Off”，中文界面下也显示英文（如偏好设置的两个开关）。经用户同意一并修复：目录新增 `controls`（中文“开/关”），开关读当前语言的文字；加了开关在中文下显示“开/关”的回归。
  - 原来几页测试都检查页面上没有“主机”（App 的用词是 Host），但这条规则在目录中已经被违反：语言页的说明写着“远程主机”，那一页没有这样的检查。改为一个检查整份中文目录的测试（函数消息中的文字也读），并把这句改为“远程 Host”。
  - `host-remote-access.test.tsx` 中 RA07 的标题承诺了读回，测试实际检查的是“结果不明、不当作已完成、只发送一次”，标题改为这样；读回由其他三个测试覆盖。
  - 修复前（把 6e91f512 的开关组件和中英文目录临时放回，测试后恢复）：中文的偏好设置页出现 “Off”，开关没有中文状态，目录检查指出 `zhHans.language.note`，3 项都失败。
- 按包运行：
  - 新的 `scripts/quality/test_scope.py` 从改动的文件推出要运行哪些包的测试，规则全部从声明和代码推出，没有写死包名：
    - 一个包本身改了，或者它的代码按 `pyproject.toml` 依赖的包（包括可选依赖）改了；
    - 它的测试导入的包改了，只影响导入者自己的测试，不再向下传递；
    - 代码中加载 entry point 的包（Agents、Host），任何插件改了都算；
    - 包之外的文件运行 Host 的测试，因为 Host 的测试读取工作流、打包、脚本、examples 和文档中的命令；agent 工作记录、Roadmap 和发布说明没有测试读取；
    - App 的文件和 Host 的契约运行 App 的作业；
    - 所有测试共用的文件改了、不是推送触发的运行，或者找不到对比基准时，运行全部。
  - `quality.yml` 新增 `scope` 作业，install 和 app 作业按它的结果运行或跳过，发布调用时没有基准，全部运行。CONTRIBUTING 中英文已写明。
  - 测试只保留一个：在一个小的仿造工作区上核对 10 种改动选中的包。原来那个只抄写工作流时限数值的测试已删除。8 项变异都被拦下：其中一项最初没有被拦下，因为仿造工作区中没有“测试导入了别的包、自己又被其他包依赖”的包，补上之后被拦下。
  - 例：只改 Host 时只运行 Host 的测试；改 memory 插件时运行 memory、persona（测试导入 memory）、Agents 和 Host 的测试；只改日志或 Roadmap 时不运行测试。

其他验证（本地）：
- 整个工作区的离线测试：精简前 2026 项通过（18 分 07 秒），精简后 1995 项通过（15 分 28 秒）。两次测试前后 `git status --porcelain --ignored` 都相同，代码的 diff 也相同。精简前的第一次运行有 1 项失败，是固定工作流时限的那个测试（已删除）。
- App：`pnpm protocol --check`、类型检查、lint、单元/契约/界面测试，精简前 1514 项通过，精简后 1484 项通过；中文措辞测试改写、开关和用词修复之后 1482 项通过。
- 变异：本轮修复 34 项、合并后的凭据测试 14 项、环境隔离 4 项、按包选择 8 项，全部被拦下。
- 静态检查：ruff check、ruff format（1015 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议导出检查（511f5661b692a1f7）、App 的 `pnpm protocol --check` 都通过；check_docs：108 个文档，0 个问题。
- 文档站从克隆构建：站点测试 76 项通过，858 个地址；配置指南和 Host 指南的新内容在中英页面中都已生成；alphaavatar-docs 的受跟踪文件没有改动；克隆已删除。
- 本轮改动了 Quality 工作流和 `scripts/quality/`，属于所有测试共用的文件，所以下次推送会运行全部测试；之后的提交按包选择。

真实安装包验证（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据）：
- 构建：`0.6.9-6e91f512a879-dirty.20261227112826`，由本轮修复后的源码构建（`--max-glibc 2.32`）；构建前后 checkout 相同，App 的 Web 导出用完已删除。之后只改了测试、工作流和 CONTRIBUTING，生产代码与构建时相同（diff 核对一致）。
- `config init reference` 写出的 12 个 profile 都在各部分的目录中，名为 `main`（如 `reference/plugins/foundation/context/main.yaml`）。这个包在 setup 之前写的 context 和 router profile 仍只有 `plugin: default` 和 `init_config: {}`，即上一轮在五个部分都成为选项的那两个；现在 Setup 表单中它们分别只是 context 和 router 的选项。另放了一个 `plugin: default` 在 context 目录中，只是 context 的选项；一个不在任何部分目录中的，为 `undetermined`。
- `bundles/external.yaml` 链接到主目录之外的配置（各有一行自己的内容）：
  - Host 在 `strace -f -y` 下运行（7 个进程、57343 次打开调用）：列表、表单和按 bundle 名的配置检查都没有打开外部目标（0 次，按链接名也是 0 次）；按名检查退出码 2，`files` 为空；列表中没有 `external`。
  - 另起一次 Host，按路径检查（沙箱主目录中的路径）：退出码 0、有效，`files` 中按这个路径记录，没有 `bundles/external`；外部目标经链接照常读取（显式文件的规则）。
  - 包自己的 start 加载和状态检查（探测脚本，运行时用替身；探测脚本用审计钩子记录它在不应打开外部目标的步骤中打开的文件）：按路径启动成功，记录中是这个路径，没有修改时 `restart_required` 为 false；修改目标后为 true，`changed_files` 列出这个路径；`config check`（包自己的命令）的修订用于绑定启动，能启动；检查之后修改，绑定的启动失败（`configuration_changed`）；按 bundle 名启动，在 `select application configuration` 阶段失败，什么也不记录，外部目标没有被打开；已加载的 voice profile 改为链接到外部副本后，`restart_required` 为 true，副本没有被打开（strace 中 0 次）。
- 读取前后、探测前后（探测自己改的链接放回之后），配置文件的内容和链接都相同（16 个文件和链接）。经 API 存入的凭据值只出现在 Host 的私有凭据文件中；答复和命令输出中没有 CI 的占位凭据值。
- 沙箱和安装包用完已删除。

剩余限制：
- 删除重复测试时，依据的是审查指出的覆盖测试，逐项读过，但不是每一项都另做了变异证明；合并的两组测试和按包选择做了变异证明。
- 按包运行后，没有涉及某个包的提交不会运行它的测试，它最后一次运行就是上一个涉及它的提交；按 SHA 核对 CI 时，要同时看 scope 作业写明运行了什么。
- 先检查位置再读取，两步之间链接被改为指向外部的竞态，与加载本身相同；拒绝外链 profile 时，错误信息照旧写出链接指向的位置；列表不列出外链文件但不说明原因（需要协议字段，留给单元 C）。
- 加载不强制目录布局：手写的 bundle 仍可以把某个部分目录中的 profile 用于另一个部分，Setup 不会这样提供。
- App 的页面集成测试那一项过时的期望（§19.1）仍未处理。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-explicit-file-identity/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B、C，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI，与 6e91f512 的结果分开记录；profile 候选单元在这组修复复审通过、对应提交的 CI 通过后收尾。

**247e158f 复审：scope 的比较规则、中文页面中的动态英文（2026-12-27）。** 用户推送上文为 247e158f。复审确认一项 P2：`scripts/quality/test_scope.py` 的 `changed_paths()` 不论两端的历史关系，一律用 `git diff base...head` 比较，推送回退到祖先提交时会跳过全部测试。另有一项 P3：App 中文页面的检查跳过消息函数，动态生成的英文检查不到。本轮的测试精简和性能优化保留；上一轮的显式文件身份和 profile 新布局维持原方案。

**247e158f 的 CI**（按它自己的 SHA；证据 `ci/`）。
- Docs site（52110053721）、Linux package（52110053248）、iOS App（52110053199，模拟器 12:46–13:24）：第 1 次即通过。
- Quality（52110053209）：第 1 次即通过。scope 写明 `Changed: 104 paths / Tests: every / App: yes`（工作流和 `scripts/quality/` 本身有改动）；离线测试 1995 项通过，用时 25 分 05 秒，在新的 45 分钟上限之内；App 的测试 1482 项通过。
- macOS bundle（52110053317）：
  - 第 1 次没有分配到 runner（runner 名为空，0 个步骤，15 分钟后取消），属于未执行。
  - 第 2 次在 runner 上执行。运行真实 Host 的那一步在 10 分钟时超时：13:15:59 打印 `Build complete!` 之后，直到 13:25:36 都没有输出。进度文件记录的最后一步是 “The Host started again: the same Host, read through the same link”，之后没有 tear down，即卡在最后一个测试的停止、读取、再启动、读取之间。这一步平时只要 39–63 秒（0f917b3d 至 6e91f512）。
  - 排查：247e158f 没有改 Host 的启动和停止路径，也没有改 `packaging/macos`（生产代码的改动只有配置加载、profile 布局、Setup 表单和契约）。在 Linux 上用开发环境重放这个测试中 Host 的一侧（启动、`host stop`、再启动），连续 5 轮：每轮约 1 秒启动，0.6 秒停下，启动进程以 0 退出，没有复现（`macos/`）。同一步在 a0e00fe5 第 1 次也卡在同一个测试的停止前后（§19.5）。结论：这是 247e158f 之前就有的偶发卡住，原因不明。§19.5 写过再出现时要在收尾时拿到进程状态，但工作流至今没有这样做；这需要修改 macOS 作业，超出本轮范围，只报告，没有改。
  - 第 3 次通过：真实 Host 测试 41 秒；打开、退出、再打开 17 秒。
  - 247e158f 的 CI 最终全部通过，其中 macOS bundle 是第 3 次。

**问题与复现**（修复前即 247e158f；证据 `prefix/`）。
1. scope 的比较。三点比较的是 head 与两者的共同祖先：回退到祖先提交时共同祖先就是 head，结果为空；改写历史时只得到新提交自己的改动，被撤掉的旧提交涉及的包不会运行测试。复现：在真实仓库的克隆中，B 在 247e158f（A）上改一个 Python 文件和一个 App 文件；以 B 为基准、A 为 head，输出 `Changed: 0 paths / Tests: none / App: no`，与复审结果一致。此外：
   - 基准由工作流中的 GitHub 表达式选择，推送和 PR 的区别没有测试能检查。
   - 这一步通过 `| tee` 输出，没有 pipefail。脚本失败时这一步照样成功，outputs 却为空，结果是 App 作业被跳过，离线测试运行全部。
   - 编写回归时又发现同一函数中的两个问题：`git diff --name-only` 默认跟踪重命名，文件移出某个包时只列出新路径，原来的包不运行测试；不加 `-z` 时，git 会给非 ASCII 路径加引号，路径以引号开头，匹配不到任何包，只运行 Host 的测试。
2. 中文页面的检查。英文目录中有 452 个消息函数，检查全部跳过。例如 Preferences 的 `languageDetail.failed()`（“Display changed · Not saved”）和 `note.unknown(names)`（“We can’t confirm whether Language was saved. …”），用真实文案测试时结果都为 `[]`。按猜测的参数调用函数也不可靠：接收名称列表的 6 个函数收到字符串时会抛出异常；另有分支由字面选择（`"start" | "stop"`）、日期对象或数量决定。

**修复。**
- scope（`scripts/quality/test_scope.py`、Quality 工作流）：
  - `base_of(event, payload)`：分支推送（`ref` 在 `refs/heads/` 下）取推送前的末端 `before`；pull request 取 `pull_request.base.sha`，它的 head 是 GitHub 生成的合并提交；其他运行没有基准，运行全部，包括推送的标签（发布经 `workflow_call` 运行 Quality）、手动运行和其他工作流的调用。
  - `changed_paths`：只有基准是 head 的祖先时（`git merge-base --is-ancestor`，checkout 中没有该基准时同样失败）才比较，用 `git diff --name-only --no-renames -z base head`，即 head 带来的改动；否则返回 None，运行全部。
  - 脚本参数改为事件名、事件 payload 文件和 head，输出中多一行 `Base:`。工作流这一步改用 `shell: bash`（带 pipefail），调用为 `"$GITHUB_EVENT_NAME" "$GITHUB_EVENT_PATH" "$GITHUB_SHA"`，去掉 `BASE` 表达式。
  - CONTRIBUTING（中英）写明比较规则以及运行全部的情形。
- 中文检查（`avatar-app/tests/support/no-english.ts`）：
  - 新增 `written(source)`，读取消息函数自己的源码：它的字符串，以及模板中占位符之间的部分，包括所有分支和占位符内的字符串。Jest 转换后的源码与原文一致；目录中的函数除 `listed` 的逗号和 “and” 之外，文字都写在函数自己的源码中。
  - 字符串和函数中多于一个词的文字作为短语，整句匹配只用于字符串。中文消息写法相同的文字不算残留英文（如 Host ID、AlphaAvatar Host）。曾试过按整个中文目录排除，探测表明没有短语需要它，已去掉。
  - 新测试 `tests/unit/no-english.test.tsx`，共 4 项：
    - 静态英文：Preferences 的标题。
    - 函数写出的英文：Preferences 的行说明（无参数函数）、保存失败说明（英文只在占位符内的字符串中），以及 Language 页的失败说明。最后这句不含任何静态短语，只有模板文字能检出它。
    - 函数围绕参数写出的英文：Preferences 的未确认说明（参数是列表）和行说明。
    - 中文：同样两种状态下的两个页面都为 `[]`；一个标签同时含两种语言写法相同的名称和个人自定的名称（“Studio Mac 上的 AlphaAvatar Host，” 加上中文目录的 `host.facts.identity.hostId`）。

**测试与证据。**
- scope 的回归（`test_ci_workflows.py`）建了一个真实的 Git 仓库，工作区与本仓库的结构相同，其中放着这个选择脚本。测试用 GitHub 的 shell、事件名和 payload、`GITHUB_OUTPUT` 和 `GITHUB_STEP_SUMMARY` 运行 scope 作业自己的命令，读出写入的 outputs，按工作流的 `if:` 判断 App 作业和离线测试作业是否运行，并运行离线测试那一步（`uv` 用替身记下收到的参数），核对交给 pytest 的目录。
  - 12 种情况：
    - 普通推送；PR 的合并提交对比其基准；只改日志和 Roadmap（不运行测试，App 否，离线测试作业跳过）；文件移出某个包；git 会加引号的文件名。
    - 以下都运行全部测试和 App：回退到祖先；在已推送的提交旁改写；PR 的基准不在合并提交之下；checkout 中没有的基准；新分支；推送的标签；手动运行。
  - 另 1 项：脚本失败时这一步失败，不写 outputs。
- 修复前：
  - scope：回归的第一种形式（247e158f 的接口，直接把 base 和 head 交给脚本）中，回退、改写和脚本失败 3 项失败，6 项通过。最终形式用事件驱动这一步，247e158f 的这一步接收不了。
  - 克隆中的复现与复审一致。
  - 中文检查：最终的 4 项中，两项动态英文失败，静态英文和中文页面两项通过。
- 修复后：工作流测试 61 项通过；同一克隆中，回退时运行全部测试和 App，正常推送仍按包选择；App 的 lint、类型检查、`pnpm protocol --check`、测试 1486 项通过（新增 4 项）。
- 变异：scope 11 项（不查祖先关系、回到三点比较、非祖先当作没有改动、祖先方向颠倒、跟踪重命名、按空白分割路径、标签当作分支推送、PR 不比较、去掉 pipefail，以及 App 和离线测试两个作业的条件），中文检查 8 项（跳过函数、丢掉模板文字、不按占位符分开、不读占位符内的字符串、不排除写法相同的文字（字符串、函数各一项）、忽略测试给的数据、单个词也当短语），全部被拦下。其中两项第一次没被拦下，都已补测试：丢掉模板文字时，行说明还能被静态短语 “Not confirmed” 匹配到，因此加入 Language 页的失败说明；函数中写法相同的名称没有任何中文页面显示过，因此标签改用中文目录的 `hostId`。
- 静态检查：ruff check、ruff format（1015 个文件）、`git diff --check`、`uv lock --check`、check_workspace、check_docs（108 个文档，0 个问题）都通过。生产代码没有改动，本地没有运行整个工作区；本轮改了 `scripts/quality/` 和 Quality 工作流，下次推送 CI 会运行全部测试。
- Linux 重放按安装包的方式用 `python -I` 运行 Host，`-I` 会忽略 `PYTHONDONTWRITEBYTECODE`，因此把字节码写进了源码树：60 个目录，时间都是重放进行时的 21:31:57；另有一个 19:52 的，也是本会话较早的运行写的，共 202 个 `.pyc`。已按列出的路径删除；之后再运行 docs 检查，没有写入字节码。checkout 中只有本轮的改动。

**剩余限制。**
- 测试判断作业的 `if:` 时，只认这两个作业所用的一种比较形式（`needs.scope.outputs.X ==/!= '…'`）；换成其他形式时测试的断言会失败，不会去求值。GitHub 自己怎样求值，只有 CI 能验证。
- PR 的 `base.sha` 是事件发生时的基准；基准分支之后又有提交时，比较中也包含这些提交（只会多运行，不会少运行）。
- 中文检查：组合文字中的单个英文词（如名称后的 “· Confirmed”）检查不到，能检出的只有多词短语和整句静态文字。函数在自身之外写出的英文（目前只有 `listed` 的逗号和 “and”）不读取。只有同一条中文消息写法相同时，名称才不算残留英文。
- macOS 真实 Host 测试的偶发卡住：已出现两次（a0e00fe5 第 1 次、247e158f 第 2 次），原因不明，Linux 上没有复现。建议（未做，等用户决定）：这一步失败时，在清理之前打印进程树（Host、`host` 命令和 `swift test`）以及 `host locate` 的结果，必要时用 `sample` 取调用栈。
- App 的页面集成测试那一项过时的期望（§19.1）仍未处理。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-scope-ancestry/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 B、C，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI，与 247e158f 的结果分开记录。

**ee876c22 的 CI 与 profile 候选单元收尾（2026-12-27）。** 用户推送上文为 ee876c22；独立代码复审通过 P2、P3。按用户的安排，等它自己的 CI 通过后收尾，然后直接开始单元 B（§19.10）。

ee876c22 的 CI（完整 SHA ee876c22594c599f8fe920bece9d14e657350873；证据 `/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-unit-b/ci/`）：
- Quality（52117191927）：第 1 次通过。scope 写明 `Changed: 8 paths / Tests: every / App: yes`（`scripts/quality/` 和 Quality 工作流本身有改动）；lint、build、App（1486 项）通过；离线测试 2008 项通过，用时 27 分 52 秒。同一步在测试前后各记录一次 `git status --porcelain --ignored` 并比较，没有差异。
- Docs site（52117192418）：第 1 次通过（CONTRIBUTING 有改动）。
- 没有触发：Linux package、iOS App、macOS bundle、macOS native。ee876c22 改动的 8 个文件（测试、Quality 工作流、`scripts/quality/`、CONTRIBUTING、本日志）都不在它们的路径过滤中。这几项记为未触发，不算通过；它们最近一次运行是 247e158f（§19.9 “247e158f 复审”）。

收尾的范围与验证边界：
- 显式文件的身份（6e91f512 复审，247e158f）：按路径指定的配置文件按这个路径记录和绑定，不论它在不在 bundles 目录中。验证包括离线回归、变异，以及真实安装包在沙箱中的关键链路（运行时用替身，加载和状态检查是包自己的代码）。
- profile 候选契约（fd1bd2fc 起，至 247e158f）：按部分目录选择 profile，`config init` 写 `main`；Host 读取版本号时不打开经链接指向目录之外的文件。验证同上。
- 本轮的 CI 与测试修复（247e158f、ee876c22）：Quality 的时间上限、精简测试、按包选择测试及其比较规则、App 中文页面的检查。按包选择只在真实 Git 仓库的回归中，以 GitHub 的方式运行工作流自己的命令验证过；GitHub 实际求值作业条件、选择部分包的推送，要等之后的提交在 CI 上运行才看得到。
- 仍未解决、继续登记：
  - macOS 真实 Host 测试的偶发卡住（a0e00fe5 第 1 次、247e158f 第 2 次），原因未找到，诊断随单元 B 作为 CI 维护处理；
  - 先检查位置再读取之间链接被改指向的竞态；
  - 拒绝外链时错误信息照旧写出链接目标；
  - 配置列表不说明为何不列出外链文件（需要协议字段，单元 C）；
  - 加载不强制目录布局；
  - App 页面集成测试那一项过时的期望（§19.1）；
  - 中文检查查不到组合文字中的单个英文词。

Roadmap CFG-01（中英）已改写：profile 候选单元已完成，写明各提交的 CI 结果和未解决的 macOS 卡住；保存属于单元 B，正在进行。

### 19.10 单元 B：Host 的保存、冲突与恢复（2026-12-27）

**来由。** ee876c22 的 CI 通过、profile 候选单元收尾之后（见上文），按用户的安排直接开始单元 B：Host/API 与契约先完成，App 的页面留给单元 C。依据：§19 单元 B 的定义；设计文件中的 C24、C25、Setup 设计说明（第 04–08、15、20 节）和“Saved configurations”“Repair after an update”两份设计复审（只读，没有修改设计文件）；以及 profile 目录契约。macOS 真实 Host 测试的偶发卡住作为这一期间的 CI 维护事项，单独记录（见本节末）。

**核对现有能力（只读）。**
- 已有、直接复用：
  - 操作的记录（`components/operations`）：请求 ID（`Idempotency-Key`）与读取位置（`AlphaAvatar-Journal`），操作在答复和开始工作之前已记录，按请求 ID 读回，Host 重启后仍在；Host 在操作进行中停止时为 `interrupted`。
  - 表单（单元 A）：按配置中的路径给出每个键（`written`）、每个部分所在的文件（`sections`）、每个文件的版本号和共用情况（`files`）、profile 候选。
  - 公共解析边界 `parse_document`；出错设置的定位 `describe_error`；共用情况 `references`/`sharing`；凭据的判断规则（`view.py`）。
- 缺少：按字段写回并保留其余内容的写入；从表单到所属文件的映射；保存的检查、影响范围与冲突信息；保存的操作记录（原文 PUT 没有请求 ID，C25 已注明）；管理 API 自己读取 YAML 时的类型错误分类（已登记）。

**实现。**
- 按字段写入（`host/configs/files/editing.py`，`edit_text`）：每项修改写在它的键所在之处，其余字符都不动。
  - 单行的值就地替换，保留这一行的注释；多行的值，或改后变成多行的，从键所在行起重写这一项（键的写法和这一行的注释保留）；新增的键放在所在映射的最后一项之后，与其他键对齐，路径上缺少的映射一并新增；删除的键连同它的各行一起删除，映射删空时写成 `{}`。
  - 按文件自己的写法：行尾（CRLF）、缩进步长、列表是否缩进；字符串会被读成其他类型时加引号（如 `'yes'`、`'8080'`）；多行文字写成 `|` 块。
  - 不能安全写入时拒绝（`UneditableError`，附行号，从不包含原文）：路径上的映射以内联方式书写、修改会涉及锚点或别名、键写了两次、键与冒号不在同一行时需要重写这一项；最后一道检查：写出的原文读回后，必须恰好是原文件加上这些修改（类型也须一致），否则拒绝。合并其他映射（`<<`）的映射可以新增自己的键；删除只由合并得到的键会被读回检查拒绝。
- 加载与定位读取将写入的内容：`read_config`、`compose_profiles`、`load_application`、`locate`、`describe_error` 新增同一个可选参数 `texts`（按文件经链接后的实际路径给出字节），使检查按保存后的内容加载，出错设置定位到将写入的原文中。只有保存的检查传入它；start 不传。
- 保存（`components/setup/saving.py` 与 `SetupService.review`/`save`；路由把请求转成组件自己的数据类型 `FormSave`，组件不导入 API 层）：
  - 按 bundle 的实际组成，把每项修改归到容纳该部分的文件（bundle，或 `profiles` 放在那里的 profile；profile 内的路径从部分之下开始）。
  - profile 选择：只能是该部分目录中、已存在的 profile，写成 `profiles.<section>`；同一次保存中不能再修改这个部分的设置；为 bundle 自己写着的部分选择 profile 时，须同时删除这个部分。
  - 版本号：bundle 的版本号总要给出，每个要写入的文件也要给出；不一致时 `revision_conflict`（409），`details` 列出被修改的文件和每个文件现在的状态，供重新读取表单、在修改重叠之处重新作出修改；Host 不做隐式合并。
  - 链接：经链接指定的文件写进它指向的文件，并按那个文件的名称给出，共用关系保持；有其他硬链接的文件拒绝写入（写入会使它与硬链接分开）。
  - 影响范围：读取任一将写入文件的每个 bundle（`reaches`），以及无法读取的 bundle（`unread_bundles`）；保存时影响到调用方没有显示过的 bundle 则拒绝（`impact_changed`，409）。
  - 检查：在子进程中按新一次 start 的方式加载（与表单相同，没有已安装包提供的选择保留并列出），无法加载时 `config_refused`（422），出错设置定位到将写入的原文。
  - 凭据：表单遮蔽显示的值原样发回时拒绝（`invalid_change`）；凭据的值（敏感键下的值，或 Host 已知的凭据值）拒绝（`credential_value`，422），凭据仍经 `PATCH /api/credentials` 单独提交，从不与文件的保存合在一起。
  - 写入：`setup.save` 操作。接受之前先检查是否是重复的请求（`Operations.repeated`：重复的请求直接答复原来的操作，不再按已改变的文件重新检查）；操作的 target 在写入之前记录每个文件写入前后的版本号，从不包含原文；写入时持有配置目录的锁，再核对一次版本号，逐个替换并刷到磁盘，bundle 最后写入；无法写入时 `config_unwritable`，附此前已写入的文件。Host 在保存中途停止时为 `interrupted`，按 target 中的版本号逐个文件判断：现在等于将写入的版本号的，已写入；仍是原版本号的，没有写入；其他的，此后被修改过。
  - 保存不会重启 Avatar：正在运行的 Avatar 由 `restart_required`/`changed_files` 说明它读取的内容已变化。
- 原文 PUT：`configs.write` 改为操作 `config.write`，可带请求 ID：先检查原文和版本号，target 记录写入前后的版本号，再在锁内核对并写入（刷到磁盘）。不能按“PUT 可以安全重试”处理：没有请求 ID 时，丢失的答复无法读回，与以前相同。
- 已登记的 YAML 解析分类（§18.31）：管理 API 写入原文时的检查（`_check_text`）、Host 设置（`layout.host_settings`）、`configs/settings.py` 写入设置时的读回，都改用公共解析边界：其 YAML 类型容纳不了的值（如第 13 个月）附行号拒绝，不再是未处理的 `ValueError`（API 返回 500）。`settings.py` 中那两处读回的是它自己写入的名称，实际不会出错，改用同一边界只为一致，没有为它们单独加测试。
- 契约：`SEMANTIC_REVISION` 13；新端点 `setup.review`、`setup.save`；`configs.write` 改为操作（202）；新增拒绝码 `invalid_change`、`config_uneditable`、`credential_value`（422）、`impact_changed`（409），操作错误码 `revision_conflict`、`exists`、`config_unwritable`；操作类型新增 `config.write`、`setup.save`。协议 120d6987510577ac。
- App（只迁移契约的使用者，页面留给单元 C）：重新生成 `generated.ts`；生成器支持 `minItems`（附测试）；`OperationAsk` 支持带路径参数的 `configs.write`、`setup.save`，去掉没有调用者的 `writeConfig`；`avatar-control` 的映射补上两种操作；单元测试与集成测试改用 `startOperation`；契约答复从真实 Host 重新录制。
- 文档：Host 指南（中英）的端点表、“已保存不等于正在运行”和新增的“保存表单”；Roadmap CFG-01、CFG-05（中英）。

**测试。**
- 按字段写入（`tests/configs/files/test_editing.py`，27 项）：每种修改写出的确切原文（就地替换保留注释、`{}` 展开、无值的键、多行变一行和一行变多行、列表按文件写法、新增键的位置、缺少的映射一并新增、删除、映射删空、需要加引号、删除不存在的键）；按文件写法（CRLF、缩进 4、带引号的键、只有注释、末尾无换行、合并映射新增自己的键而合并来的保持不变）；拒绝及行号（内联映射、别名、锚点、只由合并得到的键被删除、键写两次、路径经过标量、键与冒号不在同一行、不是映射、读回不一致）。
- 保存（`tests/management/setup/test_saves.py`，15 项）：
  - 手改文件（注释、列表之外的模型）的往返：表单读到手改的值；只改一项，文件只有这一行变化；target 记录前后版本号；再次读取表单得到新值，手改的值保留。
  - 版本号冲突：表单读取之后外部修改，拒绝并给出现在的版本号，外部修改保留；重新读取后保存成功；检查之后、写入之前被修改，写入失败，什么都不写。
  - 共用 profile：影响两个 bundle，只显示一个时拒绝，什么都不写；两个都显示时写入。
  - 链接：经链接写进指向的文件，链接仍是链接。
  - profile 选择：只写引用这一行；其他部分目录的、不存在的被拒绝；bundle 自己写着的部分单独选择被拒绝，同时删除时 bundle 恢复为引用形式。
  - 拒绝且什么都不写：敏感键下的凭据值、已存凭据的值、遮蔽值、`profiles` 作为设置、整个由 profile 提供的部分；有其他硬链接的文件；内联映射（给出文件和行号）。
  - 无法加载：出错设置定位到将写入的原文（前面新增三行 prompt，行号相应下移）。
  - 应答丢失：带请求 ID 的保存可按 ID 读回；同一请求再次发送答复同一操作，不再写入。
  - 重启恢复：保存写完第一个文件后 Host 停止（测试中让第二次写入停住，再用同一记录目录新建 Operations）：操作为 `interrupted`，按 target 判断第一个文件已写入、bundle 没有写入。
- 原文写入与 API（`test_host_service.py`）：带请求 ID 的原文保存答复操作，target 与结果的版本号一致；同一请求再次发送答复同一操作，即使文件已变化；基于旧版本号的不带 ID 的保存被同步拒绝（409）；表单经 API 检查、保存，按请求 ID 读回。
- YAML 分类：原文中第 13 个月附行列拒绝（`test_home.py`）；Host 设置中的第 13 个月附行号拒绝（`test_layout.py`）。
- 迁移：表单测试的构造参数；HTTP 原文保存测试改为等待操作结束；App 单元测试、集成测试改用 `startOperation`；生成器测试加 `minItems` 的一条。

**验证。**
- 修复前（ee876c22 的源码，在 worktree 中，证据 `prefix/`）：原文中第 13 个月、Host 设置中的第 13 个月都抛出未处理的 `ValueError`（API 返回 500）；契约中 `configs.write` 没有请求 ID，没有 `setup.review`/`setup.save`。
- 变异：28 项（按字段写入 11 项、保存 14 项、原文写入 2 项、Host 设置 1 项），全部被拦下，源文件按哈希核对已复原（`mutations/`）。编写测试时又发现并修复一个真实缺陷：同时写 profile 和 bundle 时，bundle 的字节被循环中 profile 的字节覆盖，导致误报冲突。
- 字节码：新写的 HTTP 测试第一次用了共用的 `channels` fixture，那里 Host 的环境为空，Setup 的子进程因此没有 `PYTHONDONTWRITEBYTECODE`，把字节码写进了源码树（147 个目录、573 个 `.pyc`，22:39 运行这项测试时，以及 23:14 全量测试中）。第一次全量运行前后的 `git status --porcelain --ignored` 相同，但这个列表只列出忽略的目录，看不到已存在的忽略目录中新写的文件，所以没有发现。已改为这项测试用自己的 Host，与已有的 Setup 测试一样设置环境；删除了这些文件（都只含 `.pyc`，都是本会话写的），并改为按 `.pyc` 的数量核对。
- 本地：整个工作区的离线测试第一次 2056 项通过（15 分 06 秒）；修正上面的测试之后重新运行，2056 项通过（16 分 17 秒），前后源码树中的 `.pyc` 都是 0 个，`git status --porcelain --ignored` 相同；App 的 lint、类型检查、`pnpm protocol --check`、测试 1486 项通过；集成测试 88 项中 87 项通过，失败的是 §19.1 已报告的过时期望；静态检查（ruff、format 1021 个文件、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议导出、check_docs 108 个文档 0 个问题）都通过；文档站从克隆构建：站点测试 76 项通过，858 个地址，中英 Host 指南和 Roadmap 都有新内容，alphaavatar-docs 的受跟踪文件没有改动，克隆已删除。
- 真实安装包（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据；证据 `real/`）：
  - 构建：`0.6.9-ee876c22594c-dirty.20261227151951`，由本轮的工作区构建（`--max-glibc 2.32`），构建前后 checkout 相同。
  - 安装、`config init reference`、`setup`；`config init` 在安装实现之前运行，所以各实现的 `init_config` 都写成 `{}`。在 stt 的 `init_config` 中手工写入一条注释和列表之外的模型。第一次探测按开发环境的 profile 编写，在手改这一步就停下了（`probe-first-try.out`）；改为按安装包实际写出的 profile 之后重新运行。
  - 经真实 Host 的 socket：表单读到手改的模型；检查只写入 voice profile，只影响 `reference`；带请求 ID 保存，按 ID 读回，结束为 `succeeded`，target 与结果的版本号一致；同一请求再次发送答复同一操作；表单再读，`language: zh`，手改的模型保留；文件中这次保存只新增了 `language: zh` 一行。外部修改之后，基于旧版本号的保存被拒绝（`revision_conflict`）。原文以 `config.write` 操作保存，同一请求再次发送答复同一操作；含第 13 个月的原文被拒绝（`invalid_config_text`，第 2 行第 8 列）。Host 重启后，按请求 ID 仍读回这次保存，`succeeded`。
  - 答复和命令输出中没有 CI 的占位凭据值。沙箱和安装包用完已删除。
  - 没有在真实安装包中验证 Host 在保存中途被杀死：时机无法在不改代码的情况下控制；这一点由离线测试中让第二次写入停住、再用同一记录目录重建操作来验证。

**macOS 真实 Host 测试的偶发卡住（CI 维护，单独记录）。** 247e158f 第 2 次和 a0e00fe5 第 1 次都卡在真实 Host 测试中 Host 停止、再启动前后，原因未找到。这次只增加诊断，没有修复，也没有提高时间上限：
- `RealHostTests.swift`：在 `setUp` 中记下这个测试自己的临时主目录；每次启动后按 `host locate` 记下 Host 的 pid；把停止、经链接读取、再启动、读取，以及 tear down 中的停止和删除主目录，各记为单独的一步。
- `packaging/macos/verify.sh realhost`：测试在 `REALHOST_LIMIT` 秒（420，构建加测试平时约一分钟，远在这一步 10 分钟的上限之内）后仍在运行时，先记录它在做什么再停止：测试进程树及其下的每个进程（各用 `sample` 取 3 秒调用栈，附打开的文件）、测试记下的 Host pid，以及测试记下的每个主目录中 `host locate` 的结果，即测试自己的 Host，不是安装目录的主目录；每条命令都有时限。
- `macos-bundle.yml`：进度那一步多显示几行，诊断存在时显示进程树；上传的证据加上诊断目录，仍在清理之前上传。
- 只在 Linux 上用替身（挂起的 `swift test`、记录调用的 `sample`、回答 `host locate` 的运行时 Python）验证了这段 bash 的逻辑：超过时限时写出诊断并停止全部进程，测试正常结束时与原来一样（证据 `macos/`）。Swift 改动没有在本地编译（这台机器没有工具链）；下一次推送会触发 macOS bundle 和 macOS native，由它们编译并运行。
- 卡住的原因仍未定位；第三次通过不代表已修复。

**剩余限制。**
- 冲突时 Host 不做合并：只给出被修改的文件和现在的版本号，由 App 重新读取表单，保留不重叠的修改、在重叠之处请用户决定（单元 C）。
- 按字段写入拒绝路径上的内联映射；在内联映射中就地替换单个值是安全的，但没有支持，作为可以放宽的限制保留。
- 替换整个列表或多行的值时，原值内部的注释随原值一起替换。
- 保存写入后，文件的权限变为 0600（与原文保存相同，来自原子写入的临时文件）。
- `config_unwritable` 只在写入时的 `OSError` 出现；没有测试模拟磁盘写满。
- 没有在真实安装包中验证中途被杀死的保存（见上）。
- App 的页面、草稿的安全存储、跨重启恢复请求身份属于单元 C；Host 只保存请求的哈希，target 中没有原文。
- 先检查位置再读取之间链接被改指向的竞态，与加载本身相同；拒绝外链时错误信息照旧写出链接目标；配置列表不说明为何不列出外链文件（单元 C）。
- App 页面集成测试那一项过时的期望（§19.1）仍未处理。
- macOS 真实 Host 测试的偶发卡住（见上）。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-27-unit-b/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 C，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI：本轮改动会触发 macOS bundle 和 macOS native（Swift 测试的改动由它们编译），以及 Linux package、iOS App（App 的协议文件）。

### 19.11 a00d58d6 复审：profile 的目录、写入的条件、关闭时的写入、请求的对象、凭据的声明、无损保存、递归别名，以及 App 的操作恢复（2026-12-28）

**来由。** a00d58d6（单元 B 与 macOS 诊断）的复审提出 7 项 P2，另有 App 操作恢复的接入缺口。本轮按复审逐项修复，不开始单元 C，不做桌面或真机核验。开始前核对：HEAD 与远端都是 `a00d58d6eab346ac29973370b8931c18d40b1f3f`，工作区干净。

**a00d58d6 的 CI（按这个提交的 SHA）。**
- Quality 52133697102：第 1 次通过。范围 `Changed: 59 paths / Tests: avatar-host/tests / App: yes`，选中 avatar-host 的测试 1464 项（17 分 16 秒），App 测试 1486 项。
- Linux package 52133697089、Docs site 52133697373、macOS native 52133697144：第 1 次通过。
- macOS bundle 52133697145：第 1 次通过；真实 Host 那一步 40 秒，新增的进度一直显示到 “tear down: done”。
- iOS App 52133697082：第 1 次没有分到 runner，15 分钟后被取消，不算通过；重新运行后第 2 次通过（simulator，2026-12-27 16:46–17:15 UTC）。

**修复。**
1. **profile 只能在它自己的目录中**（公共加载层，`configs/files/names.py` 的 `check_profile_place`）：解析链接之后，profile 的实际文件必须恰好位于名称所在的 `<组>/<层>/<部分>/` 目录，这个目录又须在真实主目录内。
   - 加载（`compose_profiles`）先查部分（其他部分目录中的 profile：“is not in voice's directory”），再查位置（文件或路径上某个目录的链接指向别处：“leads out of its directory by a link”），都在读取内容之前，作为 `profiles.<部分>` 处的配置问题报告，`config check` 照修复流程给出 bundle 的文件和行号。
   - 同一套规则用于所有读取方：start、`config check`、Doctor（都经加载），共用情况与影响范围（`origins._read_by`：加载会拒绝的引用不算读取者），配置列表与原文读写（`files._path`、`_inside`），表单的 profile 候选（`describe._profiles`），保存的读取（`saving._selections`、`plan_save`）。
   - 不限制引用所在的组：任何 Avatar 的 bundle 都可以按完整路径引用另一个 Avatar 的 profile；同一目录中的链接照旧支持。显式给出的 bundle 文件路径照旧，它的 `profiles` 引用服从同一规则。
   - 同一次保存中不同的 profile 名称解析到同一个实际文件时，整个保存被拒绝（`config_uneditable`），什么都不写；没有引入跨插件的配置合并。
   - 兼容性变更：此前加载不强制目录布局，手写的 bundle 可以为任何部分指定任何 profile，也可以经链接指向主目录内任何位置。现在这些引用会被拒绝，`config check` 指出位置和原因，由用户或 agent 手动修复；不会自动移动文件或改写引用。
2. **写入的条件**（`saving.plan_save`/`write_save`）：计划记下决定这次保存的每个文件（bundle、它写入的每个 profile、它选择的每个 profile），包括名称、名称所在的路径、解析后的实际路径和版本号（`SavePlan.watched`）。写入时持有配置锁，再核对一次：名称仍指向原来的文件、版本号未变（否则 `revision_conflict`），重新计算影响范围，须与计划相同（否则 `impact_changed`）。引用被改指、所选 profile 被修改、链接被改指，或新增读取它的 bundle，都会拒绝这次保存，旧目标和新目标都不写。
3. **关闭时的写入**（`operations.to_its_end`，用于 `setup.save` 和 `config.write`）：写入在线程中运行，等待被取消时不再放弃它，而是继续等到写入结束，操作按实际结果结束。Host 正常停止时不会再出现“记录为 `canceled`、文件仍在被写入”；被强制结束时照旧为 `interrupted`，按 target 逐个文件判断。
4. **请求 ID 包含对象**（`operations.requested`）：请求的哈希加入路径参数（`configs.write` 的 `kind`/`name`、`setup.save` 的 bundle 名称），与接口、请求体、调用者、读取位置一起；没有路径参数的接口哈希不变。同一 ID、同一请求体换了对象时 `request_conflict`，完全相同的重复请求答复原来的操作；记录中只有哈希，重启后读回的语义相同。契约中 IDEMPOTENT 标明 `compares_path`。
5. **凭据由模块的声明判断**（`view.declared`、`describe._declared`、`saving.check_declared`）：子进程按所属模块和所选实现的设置类型，为每个修改的文字给出声明：`secret`（标记为 `SECRET` 的设置，如 MCP 服务器的 `headers` 整体）、`untyped`（没有模型类型的映射）、`unknown`（没有已安装的包提供的部分）、`plain`。`secret` 下只接受引用凭据的文字（`${...}`、`<NAME>`），其他为 `credential_value`；`untyped`、`unknown` 下的文字除非是引用，否则为 `invalid_change`，原文件不变。没有新增请求头名单、MCP 特例或服务商特例；已有的关键字规则和已知凭据值的检查仍在，只作辅助。
6. **无损保存**（`editing.edit_text`）：值与已写着的相同（类型也相同）时什么都不写；映射设为映射时展开为逐个键的修改，新映射中没有的键作为隐含删除；整体重写含注释的值（列表、映射、多行文字）时拒绝（`config_uneditable`，附行号，改为编辑原文）；隐含删除带注释的键时拒绝；单独删除一个键照旧连同它的各行（包括注释）一起删除。
7. **递归别名**（`editing._recursive`）：编辑之前先用进入/离开的深度优先遍历检查，别名位于它的锚点所指内容之中时立即拒绝（`config_uneditable`），修改和删除都是如此，不再在遍历中无限循环，也不会留下仍在运行的检查线程。

**App 的操作恢复。**
- `HostOperations.ask()` 把 `params` 完整保存到快照和持久记录中，`resend()` 原样发送。
- 持久记录的格式支持 `configs.write` 和 `setup.save`，带可选的 `params`；记录版本仍为 3，没有 `params` 的旧记录照常读取。
- 请求体仍只在 SecretStore 中，不进普通记录；请求体不在时不盲目重发（已有逻辑，未改）。

**契约。** `SEMANTIC_REVISION` 14（请求的对象、写入进行到底、保存在锁内再核对、profile 目录规则）；协议 `fdff96d6d2cdbcfa`；App 的 `generated.ts` 重新生成；契约答复从真实 Host 重新录制（只有录制的 ID、配对码、时间和协议变化）。

**macOS 真实 Host 测试的看门狗。** `verify.sh` 的诊断有总时限（`DIAGNOSE_BUDGET`，120 秒），没来得及收集的写进 `skipped.txt`；停止测试改为先 TERM，等待最多 15 秒，仍在运行的再 KILL（`stopped`）。卡住的原因仍未找到；后来的通过不代表已修复。

**测试。**（数量、变异、修复前证据、真实安装包，见下）
- 新增的回归：
  - profile 的目录（`test_saves.py`、`test_bundles.py`）：同一目录中的链接写进它指向的文件，影响两个 bundle，链接仍是链接；链接到另一个组的目录时检查被拒绝（`config_uneditable`），什么都不写；`config check` 对经链接的组目录、其他部分目录中的 profile，都在 bundle 的 `profiles.voice` 那一行给出修复位置。
  - 重复的实际目标：context profile 是 voice profile 的链接，同时修改两者，整个保存被拒绝，什么都不写。
  - 写入的条件（`test_a_save_is_written_only_while_what_decided_it_holds`）：检查之后，bundle 的引用被改指、所选 profile 被修改、写入经过的链接被改指（仍在同一目录中）、新增读取它的 bundle，分别得到 `revision_conflict`、`revision_conflict`（列出那个 profile）、`revision_conflict`、`impact_changed`（列出两个 bundle），每次都核对三个文件的字节未变。
  - 关闭时的写入（`setup.save`、`config.write` 两种）：让写入停在配置目录中的文件上，同时关闭 Operations，0.3 秒后操作仍未结束；放行之后为 `succeeded`，文件的版本号等于 target 中将写入的版本号；用同一记录目录重建，读回仍为 `succeeded`。
  - 请求的对象：同一请求 ID、同一请求体换一个文件，`request_conflict`，那个文件不变；完全相同的请求答复原来的操作；重建 Operations（重启）后两者相同（`test_saves.py`）；经 HTTP 也是 409 `request_conflict`（`test_host_service.py`）。
  - 凭据的声明：MCP 服务器的请求头 `X-Custom` 中的新值为 `credential_value`，答复中没有这个值；引用凭据的 `<TOKEN>` 可以写入；没有模型类型的映射中的文字为 `invalid_change`；所选实现没有包提供时，它的设置中的文字为 `invalid_change`；文件都不变。
  - 无损保存：值与已写着的相同时没有要写入的文件，文件（含行尾注释）不变（`test_saves.py`）；编辑器按情形核对写出的原文或拒绝的行号：相同的映射、相同的列表、映射中改一个键、映射中去掉一个无注释的键、单独删除带注释的键、改动带注释的列表（拒绝，第 7 行）、映射中去掉带注释的键（拒绝，第 5 行）（`test_editing.py`）。
  - 递归别名：修改和删除都在 5 秒内拒绝于第 1 行（`test_editing.py`）；经保存的检查也是 `config_uneditable`，文件不变（`test_saves.py`）。
  - App（`host-operations.test.ts`，经 `HostOperations` 和持久记录，不只是 `HostClient.startOperation()`）：`configs.write` 和 `setup.save` 第一次发送、应答丢失、App 重启后读回、再次发送，路径参数都相同，请求体仍只在 SecretStore；没有 `params` 的旧记录照常读取并原样再次发送。
- 因新规则而改写的已有测试：此前用跨组链接或其他部分目录的 profile 作为“合法”的用例（`test_bundles`、`test_origins`、`test_home`、`test_avatar_service`、`test_forms`、`test_describe`、`test_saves` 的链接保存），都改为同一目录中的链接，跨组的情形改为断言被拒绝；`test_editing` 中“值是别名”的用例改为修改别名所在的键。

**验证。**
- 修复前（a00d58d6 的源码，在 worktree 中运行，每份输出都给出所用源码的路径；证据 `prefix/`）：
  - 递归别名：修改和删除都在 5 秒后仍在运行（`_indentless`）。
  - 注释：相同的映射、相同的列表、映射中改一个键、改动列表，都整体重写，注释丢失。
  - 经链接指向另一个组的 profile 照常加载；检查之后改指 bundle 的引用，保存写进 bundle 已不再读取的 profile；关闭时写入中的保存记录为 `canceled`，文件随后仍被写入，重启后读回仍为 `canceled`；同一请求 ID、同一请求体换一个文件，答复第一个文件的操作；名为 `X-Custom` 的请求头中的新值会被写入；同一次保存中同一文件的两个名称被计划为两个文件。
  - App：新测试失败（“An operation for a Host is not in a form it can be kept in”），其余 20 项通过。
- 变异：26 项（加载与读取 5 项、保存 6 项、关闭时的写入 2 项、请求的对象 1 项、凭据的声明 4 项、编辑器 5 项、App 3 项），全部被对应的测试拦下，源文件按哈希核对已复原（`mutations/`）。
  - 第一次运行中，第 02 项替换成的 `profile_path` 在那个模块中已不再导入，是因 `NameError` 失败的，不算拦下；改为用已导入的名称直接拼出路径，重新运行后由三项测试拦下。
  - 第 19 项（相同的值也写入）第一次只被编辑器的测试拦下：保存层的测试用的是 `null`，原地重写后原文相同。已改为带引号的值，重新运行后两处都拦下。
  - 第 23 项（不检查递归别名）使测试挂起，在时限处被截断，这正是这项测试要证明的情形。第一次运行时，时限只结束了 `uv`，它启动的两个 pytest 进程留了下来（是我启动的，已按 PID 结束）；脚本已改为结束整个进程组，重新运行（时限 120 秒）后没有遗留进程。
- 真实安装包（bwrap 沙箱：空 HOME，安装包只读挂载，只有 CI 的占位凭据；证据 `real/`）：
  - 构建：`0.6.9-a00d58d6eab3-dirty.20261227180836`，由本轮修复后的工作区构建（`--max-glibc 2.32`），App 的 Web 导出在 checkout 之外生成。构建前后 checkout 的列表只多了一个 `scripts/quality/__pycache__/`：那是构建期间我用 `python3 -I` 计算测试范围时写的（`-I` 不理会字节码的设置），不是构建写的；删除后与构建前相同。
  - 安装、`config init reference` 和 `other`、`setup reference`；在 stt 的 `init_config` 中手工写入一条注释和列表之外的模型。
  - 经真实 Host 的 socket：检查只写 voice profile，只影响 `reference`；带请求 ID 保存，按 ID 读回，`succeeded`，同一请求再次发送答复同一操作；同一请求 ID 和请求体换成 bundle `other`，`request_conflict`；表单再读，`language: zh`，手改的模型保留；同样的值再保存一次，检查没有要写入的文件；名为 `X-Custom` 的请求头中的新值被拒绝（见下）；外部修改之后，基于旧版本号的保存 `revision_conflict`；原文以 `config.write` 保存，同一请求再次发送答复同一操作，同一 ID 和请求体换成 loop profile，`request_conflict`。
  - Host 重启后：按请求 ID 读回保存，`succeeded`；同一 ID 换成 `other` 和 loop profile 仍是 `request_conflict`；完全相同的请求仍答复原来的操作。loop、tools profile 和 bundle `other` 在重启前后不变；loop profile 的修改时间与 `config init` 写的 context profile 相同，被拒绝的请求也没有写它。
  - 把 `other` 的 voice profile 改为指向 `reference` 的链接：`config check other` 退出 2，“repair it: configs/bundles/other.yaml line 32 profiles.voice leads out of its directory by a link”；之后恢复。
  - 文件中这次保存只新增了 `language: zh` 一行，此外只有外部追加的注释和原文写入追加的那行。
  - 答复和命令输出中没有 CI 的占位凭据值，也没有那个新值（只在为它写的请求体中）。沙箱、安装包和 App 的 Web 导出用完已删除。
  - 请求头那一项在安装包中是按“没有已安装的包提供的部分”拒绝的（`invalid_change`，“unknown setting”），不是按 MCP 的 `SECRET` 声明：这个环境中 setup 没有安装 `alpha-avatar-plugins-mcp`。按声明拒绝（`credential_value`）由离线测试覆盖（MCP 已安装）。
  - 需要控制时机的情形（Host 关闭时的写入、检查与写入之间引用的变化）没有在安装包中验证，由离线测试中让写入停住来覆盖。
- 本地：`avatar-host/tests`（本轮改动按 Quality 的范围规则选中的测试：`avatar-host/tests` 和 App）1485 项通过（15 分 31 秒），前后 `git status --porcelain --ignored` 相同，环境之外的 `.pyc` 前后都是 0 个；App 的 lint、类型检查、`pnpm protocol --check`、测试 1488 项通过；集成测试（从真实 Host 重新录制契约答复）88 项中 87 项通过，失败的仍是 §19.1 已报告的过时期望（“construct Host”与“check the credentials”）；静态检查（ruff、format 1021 个文件、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议导出 `fdff96d6d2cdbcfa`、check_docs 108 个文档 0 个问题、`verify.sh` 的 `bash -n`）都通过；文档站从克隆构建：站点测试 76 项通过，858 个地址，config、Host、App 的 Host 文档和 Roadmap 的中英两版都有新内容，alphaavatar-docs 的受跟踪文件没有改动，克隆已删除。

**本轮之外、只报告未处理的发现。** 在这个安装包中，`setup reference` 安装了 context、deepresearch、loop、memory、persona、provider、rag、router、status、voice 的插件包，但没有安装 `alpha-avatar-plugins-mcp`，尽管 bundle 选择了 `tools.mcp.plugin: default`，安装包中也有它的 wheel；表单把这个部分列为 `installed: false`，`dependencies` 中没有它，`unavailable` 为空。这是否是有意的（例如 MCP 没有配置服务器时不需要安装），没有查明。

**剩余限制。**
- 冲突时 Host 不做合并（单元 C 的 App 负责重新读取并请用户决定）。
- 按字段写入仍拒绝路径上的内联映射；含注释的列表、映射或多行值只能整体修改时被拒绝，改为编辑原文，没有做列表内部的逐项修改。
- 检查位置与读取之间链接被改指的竞态，与加载本身相同；写入时持锁再核对缩小了它，但锁只约束经 Host 的写入，不约束外部编辑。
- 声明为 `untyped`、`unknown` 的文字一律拒绝（除非是引用）：没有类型的映射（如嵌入模型的 `extra`）中写普通文字也只能编辑原文。
- 关闭时进行到底的是已开始的写入；Host 被强制结束时仍为 `interrupted`，需要按 target 判断。
- App 页面集成测试那一项过时的期望（§19.1）仍未处理。
- macOS 真实 Host 测试的偶发卡住：只加了诊断的总时限和 TERM 之后的有限等待与 KILL，原因未找到；之后的通过不代表已修复。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-28-review-a00d58d6/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 C，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI：按各工作流的路径规则，本轮改动会触发 Quality（`avatar-host/tests` 和 App）、Linux package（Host 的源码）、iOS App（App 的协议文件）、macOS bundle（`verify.sh` 和协议文件）和 Docs site（Roadmap 与文档）；macOS native 不会触发（没有改 Swift 源码）。

### 19.12 选择了实现的空闲部分照样安装（2026-12-28）

**来由。** §19.11 的真实安装包探测中，`setup reference` 没有安装 `alpha-avatar-plugins-mcp`，尽管 bundle 选择了 `tools.mcp.plugin: default`。用户要求查明原因；查明后，按用户的决定修改：只要 MCP 选择了实现（例如 `default`），就要安装。

**原因。** `config init` 为 MCP 写的是 `plugin: default`、`servers: {}`；`MCPConfig.idle` 在没有服务器时给出原因；`AvatarConfig.plugin_factories()` 跳过 `idle` 不为空的部分（§18.14 的 E 引入，本意是启动时不创建）。setup 的规划（`choices.bundle_requirements`）、解析（`resolve_plugins`）和表单都从 `plugin_factories()` 取部分，所以空闲的 MCP 既不被安装，也不算依赖或不可用，表单也拿不到它的设置类型。后果：手工添加服务器后，`config check`/start 报它不可用，要重新运行 setup；在表单中添加第一个服务器做不到（没有 MCP 的设置类型，§19.11 第 5 项的规则把其中的文字当作 `unknown` 拒绝）。

**修改。** 把“已选择”与“启动时创建”分开，通用规则，没有 MCP 特例：
- `AvatarConfig.implementations()`（新增）：每个选择了实现的部分，空闲的也在内；`plugin_factories()` 改为在它的基础上去掉空闲的部分，即启动时创建的部分。`section()` 移到这两个方法之前（被调用者在调用者之前，用户指出）。
- 按 `implementations()`：`resolve_plugins`（解析、按实现声明校验设置、规划 runner，并检查已安装）、setup 的安装规划、表单描述各部分自己的设置（`_own`）和未安装部分的设置条目（`_section`）、setup 第 1 步的部分计数。
- 仍按 `plugin_factories()`：创建（`ToolsConfig.get_tools`，原本就检查 `idle`）、凭据需求（`credential_needs`）、向量空间检查、bootstrap 的 runner 输入、Doctor 的服务和向量库、表单的模型选择。空闲的 MCP 自己规划的 runner 为空（`configure_inference_runners`）。
- Doctor 列出“去向未知的插件”时遍历全部解析结果，现在会含空闲的部分：跳过它们（空闲的部分启动时不创建，不连接任何服务）。
- 行为变化：空闲的 MCP 现在也要求已安装。此前由 setup 建立、没有装 MCP 的环境，`config check`/start 会报 `tools.mcp.plugin` 不可用，并给出 `alphaavatar setup <bundle>` 的修复命令；升级按目标版本的 `setup --plan` 规划，会一并安装。
- 文档：setup、config 指南（中英）说明 setup 照样安装没有服务器的 MCP；插件边界说明（`avatar-plugins/README`，中英）说明空闲部分仍算已选择：安装、解析、表单描述，启动时不创建、不读凭据、不打开存储、不启动 runner。
- 契约：结构不变，协议仍为 `fdff96d6d2cdbcfa`；这条行为变化（表单给出空闲部分的设置和依赖；没有安装时拒绝 bundle）并入本轮尚未推送的 `SEMANTIC_REVISION` 14 的说明，没有另升版本。
- 录制面板：CLI 输出页的 11 个安装包面板按 2026-12-23 的方式重新录制（见下）；页面导语（中英）注明这次录制；setup 指南中的面板块由 `cli_preview.py blocks` 重新生成，现有 bundle 的示意块包数改为 223。Roadmap CFG-01（中英）加了一句。

**测试。**
- `test_avatar_config.py`：空闲的 MCP 在 `implementations()` 中、不在 `plugin_factories()` 中；有服务器时两者都在；`plugin: null` 时都不在（改写原有的“空闲部分不选择任何实现”）。
- `test_choices.py`（裸 base 的规划）：config init 的 bundle 中 MCP 空闲，规划照样包含 `alpha-avatar-plugins-mcp`，并归于 `tools.mcp.plugin`。
- `test_describe.py`：config init 的 bundle 读成表单时，空闲 MCP 的 `servers` 按 MCP 自己的类型描述（含 `headers`），依赖中有它的包；选择了未安装实现的表单中，空闲的 MCP 也列为不可用，它的 `init_config` 以无类型条目给出。
- `test_capabilities.py`：已安装的包中，空闲的 MCP 选择了未安装的实现时，`config check` 拒绝并给出 `alphaavatar setup alpha` 和它的包；`bundle_requirements` 规划它。
- `test_isolation.py`（Doctor）：空闲的第三方 MCP 不列为去向未知的服务。
- 按新规则改写的已有测试：`test_entrypoint.py` 中裸 base 上 `config check` 列出的未安装部分加上 MCP；`test_discovery.py` 中表示“关闭”的 `tools.mcp.plugin=absent` 改为 `null`（原来靠空闲规则通过）。

**验证。**
- 修复前（本轮改动之前的工作区，证据 `prefix/before.txt`）：config init 的 bundle，setup 不规划 MCP 的包，表单的依赖中没有它，表单不描述它自己的设置；隐藏 MCP 的入口点（模拟未安装）时 `config check` 照常通过。改后（`work/after.txt`）四项都按新规则变化；空闲时 MCP 不读取凭据、不规划 runner，有服务器时读取 OPENAI_API_KEY（它的嵌入）并规划 `alphaavatar.mcp.vdb.lancedb`，与以前相同。
- 变异：7 项（`implementations` 跳过空闲部分、`plugin_factories` 不去掉空闲部分、解析、setup 规划、表单的 `_own` 和 `_section`、Doctor 的跳过），全部被对应的测试拦下，源文件按哈希核对已复原，没有遗留进程（`mutations/`）。setup 第 1 步的部分计数只影响显示，没有测试，由重录的面板（12 parts）核对。
- 本地：按 Quality 的范围规则，本轮相对 a00d58d6 的改动选中 avatar-agents、avatar-host 和 8 个插件包的测试以及 App。第一次运行 2015 项通过、2 项失败，即上面按旧规则写的两项（`work/suite-first.txt`；那次前后 checkout 的差异是我在测试期间重录面板改的 3 个文件）；改写后重新运行 2017 项全部通过（16 分 39 秒），前后 `git status --porcelain --ignored` 相同，环境之外的 `.pyc` 都是 0 个。App 这次没有改动（协议文件 `--check` 为最新），没有重跑 App 测试。静态检查（ruff、format 1021 个文件、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议导出、check_docs 108 个文档 0 个问题）都通过。文档站从克隆构建两次（第二次在 Roadmap 改动之后）：站点测试 76 项通过，858 个地址，setup、config、插件边界说明、CLI 输出页和 Roadmap 的中英两版都有新内容，alphaavatar-docs 的受跟踪文件没有改动，克隆已删除。
- 真实安装包（`0.6.9-a00d58d6eab3-dirty.20261227185155`，由本次改动后的工作区构建，构建前后 checkout 相同；构建自带的规划检查：默认 bundle 由 213 个包、773 MB 变为 217 个、774 MB，关闭 RAG 时由 86 个变为 95 个；证据 `real/`）：
  - bwrap 沙箱中安装、`config init reference`、`setup reference`：环境中有 `alpha_avatar_plugins_mcp`；`config check` 通过，MCP 为 `no server yet`，7 个 runner。
  - 经真实 Host 的 socket：表单中 MCP 为 `installed: true`，依赖中有它的包，`unavailable` 为空，`servers` 按 MCP 自己的类型描述；存入凭据 `DOCS_TOKEN`；添加第一个服务器，请求头 `X-Custom` 中的新值被拒绝（`credential_value`，按 MCP 的 SECRET 声明，§19.11 的安装包中这里还只能按“未知设置”拒绝）；改为引用 `<DOCS_TOKEN>` 后检查通过，带请求 ID 保存，`succeeded`；文件中只新增了这台服务器的几行；表单再读，请求头显示为 `[redacted]`。之后 `config check` 通过，MCP 为 `vdb: lancedb`，8 个 runner。
  - 第一次 Host 运行中我的脚本把请求 ID 写成了 24 个字符，保存在开始之前就被拒绝（`invalid_request`），文件未变；改正后在同一沙箱中重跑 Host 部分（`first-run/` 保留了第一次的答复）。
  - 答复和输出中没有占位凭据值、存入的凭据值或那个新值（只在为它们写的请求体中）。
  - 录制：11 个安装包面板在沙箱中重新录制（第一次尝试时脚本还按 2026-12-27 之前的 profile 布局找文件，在它自己的编辑处停下；改正路径后从头重录）。退出码都与原面板一致，作答规则全部用上；6 个与原面板相同，5 个只因这次改动而不同，已写回：check-bare（未安装的部分中多了 MCP 及其 setup 命令）、setup-first（12 parts、217 个包、774 MB）、setup-bundle、setup-cancel、setup-nocolor（223 个包、816 MB），以及新环境的 ID。
  - 沙箱、录制沙箱、安装包和 App 的 Web 导出用完已删除。

**本轮之外、只报告未处理的发现。** 单独运行 `tests/configs/loading/test_discovery.py` 时，teardown 报“Test changed process environment variables: ['LD_LIBRARY_PATH']”：persona 插件的 OpenCV 在测试中途才被导入（O-2）；在全量运行中由其他模块在收集时先导入，所以不出现。在 a00d58d6 的源码上单独运行同样出现，与本次改动无关。

**剩余限制。**
- 空闲的部分现在也要求已安装：此前由 setup 建立、没有装 MCP 的环境，在重新运行 `alphaavatar setup <bundle>` 之前，`config check` 和 start 会拒绝（修复命令随错误给出）。
- 没有在真实安装包中经 Host 启动 Avatar（需要真实的 LiveKit），只核对了 `config check`。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-28-mcp-idle-install/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布。

### 19.13 40fcfd3b 复审：所选 profile 的版本号、转义文字不是凭据引用，以及 session 的 `ParticipantId`（2026-12-28）

**来由。** 用户提交并推送了 §19.11–§19.12 的改动（40fcfd3b），复审提出剩余的 2 项 P2；同时要求按编码规范检查 `avatar-core/alphaavatar/core/session/runtime.py`，参与者的 ID 用 `ParticipantId` 而不是 `str`，`SessionSnapshot` 和 `PrimaryParticipantIdentityPolicy` 也一样；全部改完再测试。不开始单元 C，不做桌面或真机核验，不提交、不推送。

**40fcfd3b 的 CI（按这个提交的 SHA，`40fcfd3bfc4f1bd546c03afa20c8747ecc4d943e`）。**
- Quality 52241905949：第 1 次通过。范围 `Changed: 70 paths / Tests: avatar-agents/tests avatar-host/tests` 加 8 个插件包（context、loop、provider、voice、memory、persona、router、rag）的测试 `/ App: yes`：选中的测试 2017 项通过（19 分 41 秒），App 测试 76 组 1488 项通过。这是按范围规则选中的测试，不是整个 Python 工作区（avatar-core、avatar-rtc，以及 MCP、DeepResearch、Character、Status 插件的测试没有选中）。
- iOS App 52241905963：上次复审时仍在运行；本轮核对时已结束，第 1 次通过（simulator，06:44–07:35 UTC）。
- Linux package 52241905906、Docs site 52241906314、macOS bundle 52241905881：第 1 次通过；macOS bundle 的真实 Host 测试通过，进度到 “tear down: done”。macOS native 没有触发（没有改 Swift 源码）。
- macOS 真实 Host 测试偶发卡住的原因仍未找到；这次通过不代表已经解决。

**修改。**
1. **所选 profile 绑定表单给出它时的版本号**（`saving.plan_save`）：表单为每个 profile 候选给出读取时的版本号（`profiles[].revision`），保存时把它放进 `revisions`，按候选的名称（`profiles/<名称>`），与要写入的文件相同。计划时先核对每个所选 profile：没有给出版本号，拒绝（`invalid_change`，“the revision it was read at is not given”）；版本号已变（或已无法读取），与要写入的文件一起列为冲突，拒绝（`revision_conflict`，`details` 给出每个文件现在的状态）。通过后，这个已确认的版本号连同名称所在路径和实际路径放入 `watched`，写入时在锁内再核对一次（原有的保护）。此前计划时只读取所选 profile 现在的版本号放入 `watched`，不与请求比较：表单读取之后、计划之前的修改，以及完全不给版本号，都能通过。所属目录的限制、同一目录中的链接、多个 Avatar 按完整路径引用同一个 profile，都不变。
2. **转义文字不是凭据引用**（`view.names_credential`）：此前只检查文字中有没有 `${`，OmegaConf 中转义的 `\${...}` 加载后是普通文字、不读取任何变量，却被当成引用，可以写进模块声明为 `SECRET` 的设置（不论名称的 MCP 请求头），也让凭据名称的键下的这种文字躲过关键字规则（`holds_credential`）。现在按加载所用的 OmegaConf 语法识别（`credentials.needs.env_calls`，已用于凭据需求）：含有读取变量的插值（`${oc.env:NAME}`，带默认值的也算）才是引用；`\${` 是普通文字；`\\${oc.env:NAME}`（转义的反斜杠之后的插值）仍读取变量。`<NAME>` 占位符（单独，或在 `Bearer`/`Basic` 之后）不变。模块的声明仍是判断依据，没有请求头名单、MCP 特例或服务商特例；变量的优先级和默认值的语义不变。随之变化的一点：读取的不是变量的插值（如引用另一个设置的 `${a.b}`，或其他解析器）不再算凭据引用；仓库中的示例、文档和测试里只有 `${oc.env:...}`，也没有注册其他解析器。
3. **session 的参与者 ID 与编码规范**（不改行为）：`SessionRuntime` 的 `_participants`、`_identity_history`、`participants`、`primary_participant_id`，`IdentityPolicy.select`、`DefaultIdentityPolicy.select`，`SessionSnapshot.participants`，以及 Agents 的 `PrimaryParticipantIdentityPolicy.select`，都改用 `ParticipantId`。按规范：`SessionRuntime` 加上类的文档字符串；构造函数的字段按用途分组，每组一行注释（原来的 “participant -> user” 不准确）；只用于注解的 `Mapping`（以及 policy 模块中只用于注解的导入）放到 `TYPE_CHECKING` 下；`validate_sequence` 由 `schemas` 导出，不再从它的子模块导入；值与它的守卫写在一起，守卫之后的代码空一行。

**契约。** `SEMANTIC_REVISION` 15（所选 profile 的版本号；凭据引用按加载的语法识别）；协议 `b77bf7e373d38f5b`；App 的 `generated.ts` 重新生成；契约答复从真实 Host 重新录制，只有录制的 ID、配对码、时间、端口和协议变化。App 尚未构造 Setup 的保存（单元 C），没有其他改动。

**测试。**
- 新增 `test_a_profile_chosen_is_saved_only_at_the_revision_the_form_read_it_at`（经 `review` 和 `save`）：表单读取后、计划前候选被修改，`revision_conflict`（列出这个候选）；不给候选的版本号，`invalid_change`；每次都核对配置目录中所有文件的字节未变；候选未变时正常保存，bundle 引用它。“计划之后被修改”的保护仍由 `test_a_save_is_written_only_while_what_decided_it_holds` 覆盖（它的计划现在也给出候选的版本号）。
- 凭据引用（`test_what_a_text_s_module_declares_decides_whether_it_is_written`）：任意名称的请求头（`X-Any`）写入 `\${a-new-literal-key-0042}`，`credential_value`，文件不变；明文照旧被拒绝；`${oc.env:TOKEN}`、`<TOKEN>`、`Bearer <TOKEN>`、`Basic ${oc.env:TOKEN}`、`\\${oc.env:TOKEN}` 都能保存；答复（消息和 `result`）和日志中都没有新值，也没有已存凭据的值。关键字规则（`test_what_the_form_cannot_change_is_refused_and_nothing_written`）：`api_key` 下的 `\${sk-a-written-key}` 为 `credential_value`。
- 因新规则而改写：`test_saves.py` 的 `_asked` 像表单那样，为所选的 profile 给出表单中的版本号；写入条件那项测试的计划也一样。

**验证。**
- 修复前（`prefix/tests.txt`：本轮两项修复之前的工作区，已有新测试）：3 项失败、14 项通过。所选 profile 那项：候选在表单读取后被修改，检查照常通过（DID NOT RAISE）；转义的请求头被当成引用，检查通过（DID NOT RAISE）；`api_key` 下的转义文字通过了关键字规则，只是随后加载时被拒绝（`config_refused`：这个 stt 实现没有 `api_key` 设置），即关键字规则没有拦住它。修复后同一组 17 项全部通过（`work/tests.txt`）。
- 变异：7 项（不给版本号也通过、版本号变化也通过、所选 profile 不进锁内复核、任何 `${` 都算引用、按 `${` 前有无反斜杠判断转义、占位符不再算引用、认证方式之后的占位符不再算引用），全部被对应的测试拦下，每项都是断言失败，不是导入或名称错误；源文件按哈希核对已复原，没有遗留进程（`mutations/`）。
- 本地：按 Quality 的范围规则，本轮相对 40fcfd3b 改动的 28 个文件选中 avatar-agents、avatar-core、avatar-host、avatar-rtc 和 8 个插件包的测试，以及 App（因为改了 avatar-core；MCP、DeepResearch、Character、Status 插件的测试仍不在其中）：2084 项通过（16 分 59 秒），环境之外没有 `.pyc`；前后 `git status --porcelain --ignored` 只差这份日志（运行期间我在写它）。App：类型检查、lint、`pnpm protocol --check`、测试 1488 项通过；集成测试（从真实 Host 重新录制契约答复）88 项中 87 项通过，失败的仍是 §19.1 已报告的过时期望。静态检查（ruff、format 1021 个文件、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议导出 `b77bf7e373d38f5b`、check_docs 108 个文档 0 个问题）都通过。文档站从克隆构建：站点测试 76 项通过，858 个地址，Host 指南和 Roadmap 的中英两版都有新内容（转义文字按 `\${` 显示），alphaavatar-docs 的受跟踪文件没有改动，克隆已删除。
- 源码环境，经真实 Host 的接口（`source/`）：bwrap 沙箱，空 HOME，checkout 的 `.venv` 中的 Host，checkout 只读挂载；`config init reference`，再复制一个 voice profile（`quiet`）作为候选。经 socket：表单列出候选及其版本号；不给候选的版本号，检查和保存都是 `invalid_change`（422）；表单读取后在外部修改候选，检查和保存都是 `revision_conflict`（409，列出这个候选），配置目录中所有文件的哈希不变；重新读取表单后检查通过，带请求 ID 保存 `succeeded`，bundle 引用 `quiet`。存入凭据 `DOCS_TOKEN` 后，任意名称的请求头 `X-Any` 写入 `\${a-new-literal-key-0042}` 和明文都是 `credential_value`（422），`${oc.env:DOCS_TOKEN}`、`<DOCS_TOKEN>`、`Authorization: Bearer <DOCS_TOKEN>`、`Basic ${oc.env:DOCS_TOKEN}` 都检查通过，这些检查没有改动任何文件；`Bearer <DOCS_TOKEN>` 带请求 ID 保存 `succeeded`，再读表单时请求头为 `[redacted]`；之后 `config check` 通过。第一次运行在我的脚本处失败：系统的 `python3` 是 3.6，不支持字典的 `|`，请求体都没有写出，Host 对这些请求答复 400，什么都没写（`first-try-probe.txt`）；改正后在新的主目录中重跑。
- 真实安装包（`real/`）：`0.6.9-40fcfd3bfc4f-dirty.20261228074056`，由本轮改动后的工作区构建，构建前后 checkout 相同；构建自带的规划检查：默认 bundle 217 个包、774 MB，关闭 RAG 时 95 个。bwrap 沙箱（空 HOME，安装包只读挂载，只有 CI 的占位凭据）中安装、`config init reference`、关闭 Persona 的人脸识别（不下载模型）、`setup reference`（12 个 AlphaAvatar 包），再运行同一个 Host 接口的检查：每一步的答复与源码环境相同，之后 `config check` 通过。
- 两处都扫描了答复、Host 的输出和主目录中的日志：没有新值，也没有已存凭据的值；只有我写的请求体，以及按设计保存凭据的凭据文件中有它们。

**本轮之外、只报告未处理的发现。**
- `SessionRuntime.join()`：`generated` 不是 bool 时抛出的是 `ValueError`，消息却是 “Generated identity admission requires a user namespace”，与实际原因不符。唯一的调用方（`ParticipantRuntime.join`）总是传 bool，没有改。
- App 页面集成测试中 §19.1 的过时期望仍未处理。

**剩余限制。**
- 读取的不是变量的插值（如引用另一个设置的 `${a.b}`，或其他解析器）现在不算凭据引用，在保存凭据的设置中被拒绝，只能编辑原文；仓库中目前没有这样的用法。
- App 尚未构造 Setup 的保存（单元 C）：选择 profile 时须把表单给出的候选版本号放进 `revisions`。
- 锁只约束经 Host 的写入：持锁核对之后的外部编辑，与此前相同，仍不在保护之内。
- 没有在真实安装包中经 Host 启动 Avatar（需要真实的 LiveKit），只核对到 `config check`。
- macOS 真实 Host 测试偶发卡住的原因仍未找到。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-28-review-40fcfd3b/`（README 逐项说明）。

下一步：停在 review，不暂存、不提交、不推送、不打标签、不发布，也不开始单元 C，不做桌面或真机核验。修复提交推送后，按那个提交的 SHA 核对 CI。

### 19.14 21144148 的 CI、凭据引用的兼容性说明与单元 B 收尾（2026-12-28）

**来由。** 用户提交并推送了 §19.13 的改动（21144148），复审接受凭据引用的收窄（不恢复“含有插值就允许写入”，不加请求头或服务商特例），要求补齐兼容性说明，按 21144148 的 CI 收尾单元 B，然后直接开始单元 C。

**21144148 的 CI（按这个提交的 SHA，`211441480ce93c138f8b5c303b1994bae505d652`）。** 五个工作流都在第 1 次完成并通过；没有运行中、未执行或重跑的：
- Quality 52254351785：范围 `Changed: 29 paths / Tests: avatar-agents/tests avatar-core/tests avatar-host/tests` 加 8 个插件包（context、loop、provider、voice、memory、persona、router、rag）和 `avatar-rtc/tests` `/ App: yes`。选中的 Python 测试 2084 项通过（24 分 51 秒），前后 `git status --porcelain --ignored` 的比较通过；App 测试 76 组 1488 项通过。这是按范围规则选中的测试，不是整个 Python 工作区（MCP、DeepResearch、Character、Status 插件的测试没有选中）。
- iOS App 52254351799：simulator，08:17–08:57 UTC，邀请链接（App 运行中和冷启动）的检查通过。
- macOS bundle 52254351766：真实 Host 测试通过，进度到 “tear down: done”。
- Linux package 52254351851（app、build、verify）和 Docs site 52254352373 通过。
- macOS native 没有触发（没有改 Swift 源码）。
- macOS 真实 Host 测试偶发卡住的原因仍未找到；这次通过不代表已经解决。

**凭据引用的兼容性说明。** 先在源码中核对实际行为（`compat-check.txt`）：`api_key: ${a.b}` 经 `masked_credentials` 后为 `api_key: '[redacted]'`，原文不可编辑；`${oc.env:NAME}`、`<NAME>`、`Authorization: Bearer <T>` 和普通设置下的 `${a.b}` 都原样显示；OmegaConf 照旧把 `${a.b}` 解析为所引用的值。`names_credential` 只被原文的遮蔽（`masked_credentials`）和保存的检查（`_checked_value`、`check_declared`）使用，加载不用它。据此在 Host 指南中英两版新增“引用凭据的文字”一条：
- 敏感字段（模块标记为保存凭据的设置，以及凭据名称的键）的图形保存，接受实际读取环境变量的插值，以及 `<NAME>` 和认证前缀写法（`Bearer <NAME>`、`Basic ${oc.env:NAME}`）。
- `${a.b}` 仍是合法的一般配置插值，正常启动的解析规则没有改变。
- 影响不限于保存：已有的 `api_key: ${a.b}` 经原文接口读取时被遮蔽，整份原文 `editable=false`，并附 `problem`；表单在这里保存它为 `credential_value`。
- 客户端遵守返回的可编辑状态，说明原因并给出修复入口（在表单中把这个设置改为变量或占位符、把凭据作为凭据存储，或在 Host 上编辑文件），不说成整个配置无法启动，不用遮蔽后的原文强制覆盖；未修改的字段和其余原文都保留。

App 中相应的行为在单元 C 实现，说明写进 App 的文档（§19.15）。设计文件由设计 agent 修订，我没有改动；交给设计的说明见本轮报告。

**单元 B 收尾。** 单元 B（Host 的保存、冲突与恢复）按实际交付的范围完成：a00d58d6（§19.10）、40fcfd3b（§19.11–§19.12）、21144148（§19.13），每个提交的 CI 都按它自己的 SHA 核对通过。交付：`POST /api/setup/bundles/{name}/review` 与 `.../save`（`setup.save` 操作，每项写在它的键所在之处，其余字符保留；所选 profile 按表单给出的版本号；修订冲突、影响范围变化、写入前记录、锁内复核、写入进行到底）；原文保存为 `config.write` 操作；请求 ID 同时绑定目标；凭据文字按模块的声明和加载的语法判断；管理 API 的 YAML 解析分类。不属于单元 B、留给单元 C：App 的页面、草稿与合并、跨重启恢复的页面接入。Roadmap CFG-01 中英两版已按此更新。

证据：`/home/ecs-user/alphaavatar-ci-evidence/2026-12-28-unit-c/`（`ci/`：各工作流的运行与 job、Quality、macOS bundle 和 iOS 的日志；`compat-check.txt`）。

### 19.15 单元 C：已有配置的图形化编辑、保存与恢复、按需补装、升级后修复（2026-12-28）

**来由。** §19.14 收尾单元 B 后，按用户的安排直接开始单元 C：以已复审的设计原件（Setup 页的 04C「Edit & repair」四尺寸与 06C 320/200% 画框）、共享组件和最新 Host 契约为依据，完成 Setup 中已有配置的读取、回填、编辑、校验和保存；接通保存、冲突与恢复；无损编辑、依赖与生效的表达；升级后的配置修复；样式与验证。完成后停在 review。

**范围决定（用户）。** 核对时发现两处 Host 缺口：管理 API 没有安装依赖的操作；升级的最终结果只在 CLI 结束时输出，Host 读不到。设计也把这两处标为 “Host & App integration pending”“Target check and continuation data pending”。我向用户列出三种处理，用户选择**本单元一并补 Host 接口**：Host 新增按需补装的长操作（Linux 安装包；建新环境、切换 current，Host 重启后生效；可取消、可恢复），以及升级结果的持久记录和读取接口，App 再接入。进行中用户又要求 `avatar-app/src/services` 按功能嵌套布局，一并完成。

**Host 的修改。**
1. **按需补装**（`POST /api/setup/bundles/{name}/install`，操作 `setup.install`）：请求正文与保存相同（表单的修改；不考虑 `reaches`，不保存任何内容）。先按 `.../review` 的方式检查，再在子进程中运行新的 `tools/setup/additional.py`：按保存后的样子读取选择（`load_selections` 新增 `texts`），按 `alphaavatar setup` 的两段方式规划与安装（各部分，再按开启的能力安装本机推理依赖包；`describe` 的保存检查在 `requires` 时给出 runner 的需求），在新环境中检查（原生代码 `check_native`，以及按保存后加载这个配置包时不缺任何包），切换 `current`。不启用、不存储、不写配置；模型权重不是依赖包。子进程每行输出一条 JSON 报告（阶段；每个计划的字节数与正在处理的包），`run_command` 新增 `reports` 逐行读取；操作进度新增 `item`。取消发 SIGINT（子进程把 SIGTERM/SIGHUP 也当作中断），切换之前撤销它做出的一切；切换时才到达的取消以结果结束。同一时间只运行一个（`operation_in_progress`）；与 setup、upgrade、install.sh 共用安装锁。不是从带目录的安装包运行时拒绝（`install_unavailable`，422）。非发布构建按 `alphaavatar host start --artifacts DIR|URL`（亦可在 management 设置中写 `artifacts`）寻找自己的 wheel。新权限 `setup.install`（manage）。
2. **运行环境**：`GET /api/setup/parts` 新增 `environment`（`runs`、`current`、`restart_required`：安装切换了 current，Host 重新启动后才使用）；`Installation.runs()`、`running_state()`。
3. **升级结果的记录与读取**：`<prefix>/.upgrade.json`（格式 1，整体替换写入）：`upgraded`（附待修复的配置包及其出错设置：位置、部分、文件、行号；未检查的配置包及原因；`checked`）、`pending`（附无法规划的默认配置包）、`failed`、`stopped`，以及升级前、升级后与目标构建。由目标构建的执行器写；交接之前的失败由本命令（安装器）写，但若执行器或恢复步骤在本次运行开始后已写过则不覆盖；恢复步骤写（`checked` 为假）。读取 `GET /api/setup/upgrade`（不是记录时给出 `problem`，从不显示内容；链接、非常规文件、超出大小、字段不符都不算记录）。install.sh 在交接之前自己的失败不记录。
4. **含被拒设置的表单**：表单读取时，被拒绝的只是写下的值（当前版本没有的设置、不接受的值）时，逐项略去、以默认值代替，表单照常返回，并在 `refused` 中给出位置、原因、文件和行号（从不包括值）；其他拒绝（如必填而未写）仍为 `config_refused`，并列出被略去的设置。`load_application(refused=)`、`_leaving_out(every=)`、`refused_failures`。这让升级后、可映射到字段的问题能进入图形编辑。
5. **契约**：`SEMANTIC_REVISION` 16；协议 `55d5bb843c468b50`；新端点 `setup.install`、`setup.upgrade`；`OperationKind` 增加 `setup.install`；操作错误增加 `install_failed`；拒绝码增加 `install_unavailable`（422）。

**App 的修改。**
- **服务按功能嵌套**（用户要求）：`services/hosts/`（已保存的 Host），其下 `add/{pairing,nearby,this-computer}/` 与 `host/{connection（客户端、路线、身份；save-mode/）,operations,avatar,setup/{edit,file,repair},access/{remote,window/{home,recovery}}}`；根目录保留 `runtime.ts`、`app-runtime.ts`、`react.tsx`、`preferences/`。用脚本做文件系统移动并重写 119 个文件的相对导入（没有 git mv）；页面经 `services/react` 使用纯函数（层规则）；App 文档、两份 README、hosts 文档中的路径同步，中文的布局代码块改为中文。
- **长操作的跟踪**：`OperationTracker` 从 Avatar 控制中提出（读回、跟踪、重发仅在证明从未接受且正文仍在时、未知、停止跟踪），`HostAvatar` 改为使用它；拒绝时带上 Host 的 `details`；`cancel()` 与跟踪并行发出。`HeldOperation` 支持 `setup.install`。
- **编辑**（`services/hosts/host/setup/edit/`）：`form-model.ts` 按 Host 给出的 JSON Schema（Host、Avatar、各所选实现自己的）生成字段（文本、数字、整数、开关、选项；可自定义的选项），列表与无类型映射、未安装部分的设置转到原文；`draft.ts` 只记录本人改动的值（附改动时表单读到的值）和所选配置档（附表单给出的版本号），保存时按草稿自己的版本号，所选配置档的版本号放进 `revisions`；重新读取后合并（未重叠的保留、文件中已如此的去掉、重叠的和此后变化的所选配置档交给本人决定；任一侧为遮蔽值时不比较，交给本人）；遮蔽的值从不成为修改；`drafts.ts` 把草稿作为秘密保存（按已保存的 Host 与配置包）；`setup-editor.ts` 读取表单与可选部分、校验、保存、补装、取消、读回与停止跟踪，保存成功后删除草稿并重新读取。
- **原文**（`setup/file/original-file.ts`）：按 Host 显示的原文读取；只有 `editable` 时才基于版本号保存（`config.write`）；不可编辑时不发送任何内容。
- **修复**（`setup/repair/repair.ts`）：读取升级结果，按配置包运行 `config check`（长操作），结果按 `configuration` 与 `origins` 给出位置。
- **页面**：Setup 页增加已保存的配置（每个配置包的编辑入口，标出此设备上的草稿）与“升级后的配置修复”入口；编辑页（概览：模型、能力、实现、配置档、高级设置、凭据、原始文件、被拒设置；各自的编辑视图；冲突；校验与影响；补装；离开；请求的各状态），原文页，修复页；路由 `setup/edit`、`setup/file`、`setup/repair`。凭据需求按来源与状态逐项列出，从不按名称合并。界面文字中英两版（Figma 04C 中文画框的用词）。
- **Brand System**：页面操作区按 Settings · Actions：宽屏从阅读栏起点横排，上方 1 px 分隔线与 16 px 间距，主按钮至少 160、次按钮至少 128，间距 12，随文字增长、换行；手机满宽纵排。这是所有设置页共用的操作区，同步改了它的测试。

**本轮之外的发现（只报告）。**
- App 页面集成测试中 §19.1 的过时期望（`construct Host`）仍未处理。

**契约与录制。** App 的 `generated.ts` 重新生成；契约答复从真实 Host 重新录制，新增 `setup-form`、`setup-review`、`setup-parts`、`setup-upgrade` 四份（Host 的协议测试逐份按模型校验），其余只有录制的 ID、配对码、时间、端口和协议变化。

**测试。**
- Host：新增 `tests/management/setup/test_installs.py`（7 项：不安装包的 Host 拒绝；报告每个包与阶段、请求 ID 重发得到同一操作、不改任何配置文件；失败与配置被拒；立即取消与切换后才到达的取消；同时只运行一个；按保存检查）、`test_upgrades.py`（6 项：三种结果的读取与模型校验；链接、非 JSON、其他格式、多余字段都不算记录且不显示内容；不是安装包时为空）；改写表单测试为“被拒的值略去并定位，无法略去的仍拒绝”；`test_environment.py` 新增逐个包的字节进度与运行环境；升级的 CLI 与 install.sh 测试逐项断言结果记录（失败、待完成、已升级待修复、未检查、恢复），目录比较不计结果文件。
- App：`tests/unit/setup-editor.test.ts`（12 项：按 schema 的字段；只记录改动、遮蔽值不成为修改；保存的版本号与所选配置档；合并；此后变化的所选配置档交给本人；遮蔽值不比较；草稿作为秘密保存；保存后删除草稿；冲突后重新读取；重启后读回；正文丢失时为永久未知、停止跟踪；补装与取消）；`tests/screens/host-setup-edit.test.tsx`（23 项：四尺寸与 320 宽 200% 字号下的编辑页与修复页；凭据按来源分列；校验、影响与保存；被拒设置的映射与原文入口；冲突；离开；安装进度与取消；永久未知；保存后需要重启；原文的不可编辑与保存；中文无英文残留）；`tests/integration/setup.integration.test.ts`（7 项，真实 Host：手改的 YAML 回填、只改一项、其余字节不变；所选配置档的版本号与此后的修改；外部修改的合并与决定；应答丢失、重启后读回、Host 上只有一次保存；补装被拒与升级记录读取；含凭据值的原文只读、可编辑原文的保存；被拒设置的表单）；契约测试新增 Setup 四份答复；Shell 操作区、Avatar 控制（拒绝附 `details`）与 Setup 页的测试随之更新。

**验证。**
- 修复前（`prefix/`）：把 Host 改动过的 21 个源文件换回 HEAD 的版本、保留新测试运行，再按哈希复原：手改的配置包整体被拒（`config_refused`），现在表单略去并定位被拒设置；补装操作与 `artifacts` 不存在；进度没有 `item`。导入新名称的测试无法收集（新功能）。
- 变异：18 项（Host 10：进度的 `item`、取消、一次只运行一个、不安装包时拒绝、表单略去被拒的值、结果记录的校验、安装器不覆盖之后的记录、待完成的记录、恢复时的 `checked`、`restart_required`；App 8：遮蔽值不比较、文件中已如此的修改、此后变化的所选配置档、遮蔽值不成为修改、所选配置档的版本号、冲突后重新读取、正文丢失为永久未知、不可编辑的原文不保存），全部被断言拦下；第 11 项第一次漏检，补上“两侧都是遮蔽值”的用例后拦下。源文件按哈希复原。
- 本地：范围规则选中 `avatar-host/tests` 和 App：1511 项通过（16 分 06 秒），前后 `git status --porcelain --ignored` 相同，测试没有写入任何文件。但测试之前 checkout 中已有 187 个 `.pyc`（58 个 `__pycache__`）：18:52 我改探针脚本时用了不加引号的 heredoc，`$(alphaavatar host locate)` 在本机 checkout 中被展开执行（没有禁止字节码）。按时间与目录创建时间确认都来自那一次，清单存入证据（`local/pyc-from-locate.txt`），按清单删除；之后环境之外 0 个 `.pyc`，与测试后的列表相比只少了这 58 个目录（`local/checkout-final.txt`）。App：类型检查、lint、`pnpm protocol --check` 通过，单元与页面测试 78 组 1524 项通过；集成测试（真实 Host）95 项中 94 项通过，失败的是 §19.1 的过时期望。静态检查（ruff、format 1024 个文件、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `55d5bb843c468b50`、check_docs 108/0）都通过。文档站从克隆构建：站点测试 76 项通过，858 个地址，新内容中英两版都有，alphaavatar-docs 无改动，克隆已删除。
- 真实安装包（由本轮工作区构建的 A、B，bwrap 沙箱，空 HOME，安装包只读，CI 的占位凭据；经 Host 的 socket 调用）：
  - 补装：A 安装后 `setup reference`（关闭人脸识别）；草稿开启人脸识别，校验指出缺少 `insightface`；补装成功，新增 `insightface`、`ml-dtypes`、`onnx`（23.4 MB），`restart_required`；同一请求 ID 得到同一操作；此时 `setup.parts` 的 `runs` 仍是原环境、`current` 是新环境，校验照旧缺包；重启后运行新环境，校验不缺包，保存成功，`config check` 通过。进度按每个计划的全部包计数（每个包都要复制到这次运行的暂存目录并核对），不只是新增的三个。
  - 取消：新沙箱中，报告第一个包后取消：`canceled`，`current` 与各环境不变。
  - 升级结果（A → B）：错误的 SHA-256：安装器记为 `failed`（目标为空）；默认配置包的语音识别设置写成目标不接受的值：退出码 3，`pending`，定位到 `voice.stt.init_config.max_concurrent_requests`（第 10 行），A 的表单略去该设置并给出相同位置；修复后另一个配置包写错同一设置：`upgraded`，`other` 待修复（第 22 行），B 运行后读到这条记录，`other` 的表单同样给出位置。
  - 我自己的脚本有四处错误：上面的 `.pyc` 一处；另外三处已改正后重跑，第一次的结果保留在证据中：取消请求没带 Host 要求的正文 `{}`（被拒 400，那次安装照常完成）；沙箱看不到证据目录里的脚本；两个沙箱的 Host 用同一本机端口（改用空闲端口）。
- 未做：桌面与真机核验（按要求）；从 App 实际点击的端到端操作（页面测试与真实 Host 的服务层集成测试代替）。

**本轮之外的发现（只报告）。** App 页面集成测试中 §19.1 的过时期望（`construct Host`）仍未处理。

**剩余限制。**
- App 没有做（交付时我写成“不在本单元”，并不准确，见 §19.16）：首次设置新配置包，以及凭据的填写、存储与替换（只列出需求和状态）。这两项在 §19 开头的三单元计划和已复审的设计中都属于单元 C，Host 的接口也已就绪。另外，App 中继续升级（修复后在 Host 上再次运行同一条命令）和从 App 重启 Host（补装后需在 Host 上重启）都没有 Host 接口。
- 补装之前不显示下载大小和可用空间（没有规划接口），只在安装中按 Host 的报告显示；进度按整个计划计数。
- 自有服务器：保存其密钥的变量名由本人填写，App 不推导（推导规则属于 Host）。
- 原文编辑的未发送内容只保留在页面中，不跨重启保存；图形草稿跨重启保存。
- 表单只略去被拒的写下的值；无法略去的拒绝（如必填未写、文件不是 YAML）只能按给出的位置在原文中修复。
- install.sh 在交接之前自己的失败不记录升级结果；这台 Host 不是从安装包运行时（源码、macOS 应用）不提供补装与升级记录。
- 锁只约束经 Host 的写入；持锁核对之后的外部编辑不在保护之内。
- macOS 真实 Host 测试偶发卡住的原因仍未找到。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-28-unit-c/`（README 逐项说明：`ci/`、`compat-check.txt`、`prefix/`、`mutations/`、`local/`、`real/`、`work/`、`scripts/`）。本轮的沙箱、安装包、Web 导出、站点克隆和临时文件都已删除。

**下一步。** 停在 review：不暂存、不提交、不推送、不打标签、不发布，不开始下一单元，不做桌面或真机核验。用户推送后，按那个提交的 SHA 核对 CI：按路径规则会触发 Quality（`avatar-host/tests` 与 App）、Linux package（Host 的源码）、iOS App（App 的源码与协议）、macOS bundle（协议），以及 Docs site。

### 19.16 单元 C 交付后的复审讨论与单元 D 计划（2026-12-28）

**来由。** §19.15 交付后，用户逐项追问剩余边界：没有运行过 setup 的 Host 能否在 App 中设置、设计是否已经完成；升级是否按约定先完成再提示修复；App 不能输入 key 是否违背了之前的约定；主流服务商的 key 能否像现在的产品一样通过登录授权取得（App 和 CLI 都要），LiveKit 的 RTC 凭据能否这样取得。用户决定把需要补全的实现放进单元 D，并写入计划。本节只记录核对与计划，没有修改代码。

**核对结果。**
- **首次 Setup 漏做了。** §19 开头的三单元计划写明单元 C 是“首次 Setup、已有配置的图形化编辑、升级后的配置修复三条流程”；本轮的复审要求把单元 C 写成“已有配置的图形化编辑”，我按字面做了，开工时没有指出它与原计划的差异，交付时又把首次 Setup 写成“不在本单元”，Roadmap 中还写了“不在其中”（已改正）。设计文件 Setup 页已有完整的首次流程：01 区（Parts → Install → Capabilities → Models → Credentials → Check and enable → Enabled）与 04B 的 Installation、Models and voice、Recovery 各组。Host 所需的接口已有：`POST /api/configs/bundles`（如 `config init`）、表单、校验、保存、`setup.install`、`PATCH /api/credentials`、`PUT /api/configs/default`。没有运行过 setup、也没有配置包的 Host，App 目前只显示“没有找到配置包”。
- **凭据填写也漏做了。** 约定（§19 的 App Setup 交接“04 凭据”）：必填变量每个一项，输入遮盖（LiveKit URL 除外），列出读取它的部分；已有值的标“已设置，留空即保留”，不显示值；“存储到 Host（仅你可读）”；替换已存储的值单独确认，并说明其他配置包可能也在读取。设计也有对应画框（05 · Credentials、KeyAdded、E12、E13、E35、E36、F13、F16、F21）。存储位置：Host 应用主目录的 `settings/credentials-<id>.env`（`settings.yaml` 指定，只有 Host 的用户可读），与 `alphaavatar setup` 相同，整台 Host 共用，不在某个 Avatar 的工作区里；值从不返回给设备。App 只列出了需求和状态。
- **“不存储”在 App 中没有意义。** 约定里“存储到 Host”默认不选，是照 CLI：CLI 中填写而不存储的凭据只用于这次检查。`configs.check` 的请求只有目标与覆盖项，不能附带凭据，所以 App 中填写而不存储的 key，检查和以后的启动都读不到。需要用户决定（见下）。
- **装好的部分要等 Host 重启才能用。** 表单、校验、`config check` 和 Doctor 由管理服务以 `sys.executable` 的子进程运行（`components/configuration/commands.py` 的 `command`），即 Host 启动时的环境；Avatar 运行在 Host 进程中。补装切换 `current` 后，表单仍看不到新部分（§19.15 的真实安装包验证中，补装后、重启前校验仍报缺包）。设计的首次流程在安装各部分之后马上要选能力和模型，这些都来自新装部分的声明，因此会卡住。用户决定两项都补（通过 AskUserQuestion）：子进程改用同一基础包上的 `current` 环境；新增重启 Host 的操作。
- **升级流程符合约定。** 约定（2026-12-24）：先完成升级，不覆盖配置，再逐个检查配置包并提示修复（“已更新，配置待修复”，退出码 0）；只有目标版本无法确定要安装什么时（默认配置包中它不接受的现有设置的值、它不提供的选择、无法读取的文件）才是“升级待完成”（退出码 3，什么都不切换），修复后在 Host 上再次运行同一条命令。§19.15 的真实安装包验证覆盖了这三种结果。我在 §19.15 写的“App 中继续升级”只指“待完成”的最后一步。
- **发现我实现中的一个问题（未修改）。** “升级待完成”时，修复页的“检查配置包”由仍在运行的旧版本执行，通过时显示“配置校验已通过，这个配置包可以启动”和“去 Avatar”，没有说明新版本尚未检查、升级还要再次运行；页面顶部虽有说明，但单个配置包的“已通过”容易被理解为完成。
- **登录授权（只评估，未实现）。** 由服务商的官方文档核对：
  - OpenRouter：官方 OAuth PKCE，授权后得到这个用户的普通 key；localhost 回调支持任意端口（https://openrouter.ai/docs/guides/overview/auth/oauth）。
  - OpenAI：Sign in with ChatGPT 的套餐额度对开源项目开放，开源客户端注册不需要 client secret；得到的 token 只用于符合条件的 Responses API 请求，不是 API key（https://developers.openai.com/siwc/quickstart、https://developers.openai.com/siwc/token-sharing-open-source/sign-in）。我们调用的语音、向量、实时接口是否在内需逐项核对。
  - Anthropic：Claude.ai 订阅（Free、Pro、Max 等）的登录不允许用于第三方应用，也不允许代用户转发或保存这些凭据（https://code.claude.com/docs/en/legal-and-compliance）。允许的方式：Console 账号用 Anthropic 自己的 CLI 在自己的电脑上登录，SDK 自动读取（https://platform.claude.com/docs/en/manage-claude/authentication）；Claude Platform OAuth 的 Sign in with Claude 只有身份，Linked billing（beta）要求项目方有直接付费的 Console 组织、注册并经审核，请求在项目方组织中运行（https://platform.claude.com/docs/en/manage-claude/oauth-apps/linked-billing），不适合自托管。
  - Google Gemini：官方支持 OAuth，但需要用户自己的 Google Cloud 项目和同意屏幕，正式使用需经 Google 审核（https://ai.google.dev/gemini-api/docs/oauth）。
  - LiveKit Cloud（RTC 凭据，不是模型）：可以。`lk cloud auth --legacy-auth` 在浏览器中选择项目并确认后，CLI 收到 `Key`、`Secret`、`URL`（`livekit-cli` 的 `cmd/lk/cloud.go`：`/cli/auth` 取验证 token，浏览器打开 `/cli/confirm-auth?t=`，轮询 `/cli/claim`），正好是 `LIVEKIT_URL`、`LIVEKIT_API_KEY`、`LIVEKIT_API_SECRET`；没有终端交互时只打印链接并等待。新的 `lk cloud auth` 得到约 30 天、不续期的用户会话，再由 Cloud API（open beta，v0）`POST /v0/projects/{projectId}/keys`、`isServiceAccount: true` 生成长期的 key 与 secret（需要项目的 Admin 角色，secret 只返回一次；退出登录不吊销服务账号 key）。文档只把 `lk` CLI 列为登录方式，没有第三方的 OAuth 注册或设备授权；CLI 用的接口无需注册即可调用，但没有对外承诺（https://docs.livekit.io/reference/developer-tools/livekit-cli/auth/、https://docs.livekit.io/reference/api/projects/keys/、https://docs.livekit.io/reference/api.md）。自部署的 LiveKit 服务器没有这种登录。

**单元 D 计划（项目端）。** 按用户的安排开始，完成后停在 review。
- Host：
  1. 表单、校验、保存检查、`config check`、Doctor 与补装的子进程，在 `current` 是同一基础包上的环境时使用它的 Python（不同构建时仍用运行中的环境），首次流程在安装后即可继续；Avatar 仍在 Host 进程中，启动前需要重启。
  2. 重启 Host 的操作（`host.restart`）：先停止 Avatar（App 在 Avatar 运行时请本人确认），完整关闭后以启动时的参数与环境变量在 `current` 中重新执行自己；不是从安装包运行时拒绝；App 断开后自动重连并读回 `environment` 核对。CLI 可对应提供 `alphaavatar host restart`。
  3. 安装前的计划：包的数量、下载大小、所需与可用空间，两段安装分别给出（复用 `setup --plan`），供首次流程的“安装”一步显示。
  4. 凭据的登录授权：由插件在 factory 中声明（授权方式、授权地址、scope、得到的是 key 还是会过期的 token），Host 运行流程并存储结果，会过期的 token 由 Host 刷新，失效时在 Setup、Doctor 中提示重新登录；`GET /api/credentials` 给出来源与到期；CLI 的 `alphaavatar setup` 与 App 共用同一组 Host 接口。首个是 LiveKit Cloud（RTC 插件声明），其次 OpenRouter，再次 OpenAI 的开源套餐授权（只覆盖它允许的请求）；Claude 只支持用户在 Host 上用 Anthropic 自己的 CLI 登录，不做订阅登录；Gemini 以后再议。
- App：
  1. 凭据：编辑页与首次流程中按约定填写、保留、替换（确认并说明共用）、删除；填写的一律存储到 Host，没有“不存储”的选项；作为秘密随草稿保存；保存时先经 `PATCH /api/credentials` 存储，再保存配置；结果不明时重新读取 `GET /api/credentials` 核对，从不盲目重发。
  2. 首次 Setup：按设计的首次流程：新建配置包（名称与 Avatar ID）→ 各部分 → 安装计划与安装 → 能力 → 本机推理依赖 → 模型 → 凭据 → 校验并启用（校验、存储凭据、保存、`config check`、设为默认）→ 完成；各步的取消、待完成、失败、离开、结果不明与核对；已保存但未安装的配置包的“安装并启用”。
  3. 重启 Host 的入口：补装后与启动 Avatar 前需要重启时；Avatar 运行时确认；重启中、重连后核对、未恢复时的指引。
  4. 修正“升级待完成”时的检查结果：通过只表示当前版本接受这份配置，并提示在 Host 上再次运行升级命令。
  5. 插件声明了登录授权的凭据显示登录入口；等待浏览器确认、成功（存在哪台 Host）、取消、失败、过期需重新登录。
- 文档与测试：Host 指南（重启、子进程环境、安装计划、登录授权）、App 文档、Roadmap、本日志；单元、页面与真实 Host 集成测试；真实安装包上的首次 Setup、补装后继续、重启与凭据文件权限的验证；变异检查；登录授权以替身与可自动的部分验证，真实服务的授权按用户安排。

**单元 D 计划（设计端，由设计 agent 修改原件，我只同步工程要求）。**
1. 凭据页按用户的决定（App 中填写的一律存储到 Host）修订：去掉“存储到 Host”的选择和“后续使用时需确保 Host 可读取该密钥”的说明，改为写明将存在哪台 Host、仅 Host 的用户可读、替换会影响共用的配置包。
2. 登录授权：凭据行上的“用 〈服务商〉 登录”入口，等待浏览器确认，成功（拿到了什么、存在哪里；LiveKit 显示项目名称与地址），取消、失败、过期或被吊销后需要重新登录；只覆盖部分用途的授权（如 OpenAI 套餐只用于对话模型）要说明其余部分仍需 key。
3. 重启 Host：确认（运行中的 Avatar 与会话会结束）、重启中、已恢复（运行新环境）、未恢复的指引；入口在补装之后与启动 Avatar 之前；首次流程的“已启用”页增加“启动 Avatar 前需要重启 Host”的状态。
4. “升级待完成”时检查通过的文案（当前版本接受，新版本的检查在 Host 上再次运行升级命令时进行）。
5. 核对首次流程中“这台 Host 不能安装”（不是 Linux 安装包，如源码或 macOS 应用）时的状态是否已有画框。

**用户决定（2026-12-28）。** App 中填写的凭据一律存储到 Host（`settings/credentials-<id>.env`），不提供“不存储”，因此 `config check` 不增加接收凭据的参数。这个决定只涉及 App，CLI 的 `alphaavatar setup` 没有改变。

**待用户决定。**
1. LiveKit 的登录：在 Host 上调用官方 `lk` CLI（建议，需要按需安装 `lk`）；或先征得 LiveKit 同意后直接实现它的协议。
2. 登录授权是否全部放进单元 D，还是 LiveKit 进单元 D、其他服务商随后。

**未纳入单元 D 的剩余边界。** App 中继续升级（需要 Host 接口）；原文编辑的未发送内容跨重启保存；无法略去的拒绝（如必填未写）只能在原文中修复；install.sh 在交接之前的失败不记录升级结果；macOS 真实 Host 测试偶发卡住（原因未找到）；App 页面集成测试中 §19.1 的过时期望。

### 19.17 5fb8874a 复审：单元 C 的 7 项 P2 修复与后续计划修订（2026-12-28）

**来由。** 用户推送单元 C（§19.15–§19.16），提交为 `5fb8874ad617984e34081179348774068b58b9f1`。复审要求本轮先修复 7 项 P2，同时修订后续实施计划，并定下一条强制产品要求：整个流程必须让普通用户（包括老人、小孩等不会用终端的人）在 App 中完成；CLI 能完成的用户任务，App 不能缺少对应的完整流程；不能把执行命令、手改 YAML、自行重启 Host 当作普通用户的必经步骤或完成方案。进行中用户补充：单元 D 本轮先交付 LiveKit Cloud 授权与完整 Setup 流程，OpenRouter、OpenAI 等模型服务商的登录授权留到后续版本，不作为本轮验收或收尾条件；LiveKit Cloud 授权的设计由设计 agent 核对补齐，设计缺口以补齐后的原件为准。用户又问到 `ALPHAAVATAR_RECORD_FIXTURES`：尽量减少全局变量，确需使用时写进 `.env.template`。

**开始前的状态。** HEAD 与 `origin/dev/v0.7.0` 都是 `5fb8874a`，工作区干净（只有忽略的文件）。

**5fb8874a 的 CI（按完整 SHA）。**

| 工作流 | 运行 | 尝试 | 结果 | 说明 |
| --- | --- | --- | --- | --- |
| Quality | 52292863598 | 1 | 通过 | 范围 `Changed: 221 paths`，`Tests: avatar-host/tests`，`App: yes`；1511 项通过（18:43），checkout 前后比较在测试步骤中；App 78 组 1524 项 |
| Docs site | 52292864212 | 1 | 通过 | |
| Linux package | 52292863638 | 1 | 通过 | |
| iOS App | 52292863646 | 1 | 通过 | |
| macOS bundle | 52292863597 | 1 | 未执行 | 作业 `bundle` 一直没有分到 runner（没有 runner 名、0 个步骤），排队约 15 分钟后被取消，运行因此标为失败；不是测试失败。没有重跑，交用户决定 |

macOS native 没有触发。

**7 项 P2 的修复。**
1. **原文保存冲突后覆盖外部修改。** 原因：`original-file.ts` 重读后保留旧全文，却换用了新版本号。修复：编辑记着它所基于的文件（版本号与全文，`TextEdit.base`），保存只基于这个版本号；重新读取到更新的版本时，按双方共同的起点逐行合并（新的 `setup/file/merge.ts`：最长公共子序列找出双方都保留的行，之间的每一段按一方未改则取另一方、双方相同取其一、否则为重叠处理）：只有一方改动的行直接合并，并提示本人检查后再保存（`merged`）；双方改动不同的行逐处由本人决定（`merge`，全部决定之前不保存），或放弃自己的修改。页面说明冲突与合并；文件变为遮蔽时不合并、不保存。
2. **草稿写入与丢弃的竞态。** 修复：`SetupDrafts`（App 中唯一的实例）按每份草稿（Host 条目与配置包）把写入、删除和读取排成队列，一次一个、按请求顺序进行；保存进行中或结果未知时不修改草稿，保存成功后再删除。
3. **重读时沿用过时的冲突。** 修复：`rebase` 每次把已有的字段冲突和配置档冲突与修改一起按最新表单重新核对：文件回到草稿读取时的值则恢复为修改，文件已如草稿所设则去掉，其余冲突改为文件现在的值；决定后修改的基准是当时的值，保存绑定那次读取的版本号。
4. **终态摘要被显示为失败。** 修复：`operation-tracker.ts` 新增 `endedAs`：完整的操作或 Host 保留的终态摘要都给出真实结局。原文页按成功、失败、取消、中断分别显示，成功时放下编辑、避免重复提交，冲突时说明会合并；编辑器在只有摘要的成功时同样删除草稿（`setup-editor.ts` 有同样的问题，一并修复）。
5. **修成默认值被当作没有修改。** 修复：`setValue` 在设置的位置（或其上下）有 Host 拒绝并略去的值时，即使与显示的默认值相同也生成修改，文件中的非法值随之被写成这个默认值。
6. **配置档来源切换不完整。** Host 的规则：为配置包自己写着的部分选择配置档时，必须在同一次保存中删除这个部分；同一次保存不能再改这个部分的设置。修复：有未保存修改的部分不能切换；切换后在保存并重新读取之前，这个部分（包括它的模型和实现）不能编辑，页面说明原因；从配置包内写着的部分切换为配置档时，保存请求带上删除这个部分，校验页按行列出将从配置包中删除的设置（连同其中的注释），本人确认后才能保存（`save({ replacing: true })`）；选择“不用配置档”时说明保存后由配置包自己写、未写的读取默认值；切换不改动配置档文件本身。保存成功后重新读取，之后的编辑写进所选的文件。
7. **自有模型服务器控件无法保存。** 原因：`ProviderTaskConfig.extra` 声明为 `dict[str, Any]`，Host 的 `declared` 把其下的值判为 untyped。修复（所属模块 avatar-agents）：`extra` 改为 `ProviderTaskExtra`，声明各 backend 都读取的 `base_url`、`api_key_env`，其余设置（`api_key` 在内）仍是 backend 自己的，原样传给客户端（`given()`，读取方 `module.task_credentials`、langchain 的 LLM 与嵌入、OpenAI Responses 都改用它）；`ProviderTaskConfig.SERVER`、`SERVER_KEY` 声明服务器和密钥变量的位置，`server()` 标记新增 `key`（语音的两处改为 `key="api_key_env"`，`check_marks` 核对它是同级字段）。Host 的表单在 `models` 中给出 `server_path`、`key_path`，CLI 的 `alphaavatar setup` 和 App 都按它们写入，不再写死 `extra`、`base_url`、`api_key_env`。没有在 Host 增加字段、请求头或服务商名单。`config init` 写出的任务因此多了 `extra.base_url: null`、`extra.api_key_env: null` 两行，与语音设置的写法一致。
- 契约：`SEMANTIC_REVISION` 17，协议 `fca466de1cc27d98`；App 的 `generated.ts` 重新生成，契约答复从真实 Host 重新录制（16 个文件）。

**录制开关。** `ALPHAAVATAR_RECORD_FIXTURES`（Batch 1 起）只由 App 的集成测试工具读取，Host 和 App 运行时都不读；`.env.template` 是源码检出时 Host 运行用的环境变量（python-dotenv 加载），`pnpm test:integration` 不读它，写进去不起作用。按用户“尽量减少全局变量”的要求，改为专门的脚本 `pnpm test:integration:record`（`jest.record.config.js` 在每个测试文件之前加载 `tests/integration/support/record.ts`，调用 `recordAnswers()`）；`pnpm test:integration` 不写任何样本。验证：普通运行后样本的哈希与修改时间不变，录制脚本运行后写入。CONTRIBUTING 中英两版与契约测试的说明同步；历史日志保持原样。

**测试。**
- App：`tests/unit/setup-editor.test.ts` 新增 7 项（冲突每次重读都重新核对、决定绑定最新版本；被拒值修成默认值；切换的删除、锁定、确认；写入按顺序；快速修改后丢弃再重进，不论存储先完成哪个写入；保存进行中不修改草稿；只有摘要的保存成功后放下草稿），原有的“按自己的版本号保存”改为在另一个部分选择配置档（原用例构造的正是 Host 拒绝的组合）；新增 `tests/unit/original-file.test.ts`（4 项：合并规则；期间被保存时不基于新版本号保存旧全文、合并后基于新版本号保存；重叠逐处决定、再次被保存时按最新版本重新合并；只有摘要的成功放下编辑、不再请求）；`tests/screens/host-setup-edit.test.tsx` 新增 2 项（切换时锁定、列出删除的行、确认后才能保存；重叠逐处决定，摘要的成功与中断）；`tests/integration/setup.integration.test.ts` 新增 4 项（真实 Host：原文在 App 改 A、Host 上改 B，冲突后合并保存，A 和 B 及注释都保留；被拒值修成默认值，注释与其他行保留；配置包内写着的部分切换为配置档，确认后保存，其余内容和别处的注释保留、配置档文件不变，读回后在配置档中编辑；任务的自有服务器写在声明的位置）。
- Host 与 agents：`test_saves.py` 新增两个用例（任务的服务器、密钥变量可写），原“untyped 映射的文字”改为“backend 自己的设置”仍被拒绝；`test_setup_marks.py` 覆盖 `server(key=)` 与同级字段核对；`test_choices.py` 的一处断言改为按值判断（任务的 `extra` 现在总有两个声明的键）。

**验证。**
- 修复前（`prefix/`，把改过的源文件换回 `5fb8874a` 的版本运行新测试，再按哈希还原，26/26）：只换回 App 源码时，单元与页面测试 47 项中 12 项失败（覆盖 7 项中的 1–6），真实 Host 集成 11 项中 3 项失败（第 1、5、6 项）；只换回 Python 源码时，Host 的两个服务器保存用例被拒（第 7 项）。第一次两侧同时换回时，Host 的表单缺新字段，App 的新协议类型拒绝整个表单，10 项因此失败，不能作为证据，已拆开重跑；`test_setup_marks` 因旧的 `server()` 不接受 `key` 无法收集，单独排除。
- 变异（`mutations/`）：16 项中 15 项被拦下；第 1 项（保存改用读到的版本号而不是编辑的基准）未被拦下：每次读取都会先合并（或在文件遮蔽、尚有重叠时不能保存），保存时两者在现有逻辑下总是相同，属等价变异；真正挡住覆盖的是“读取后合并”，对应的第 2 项被拦下。源文件按哈希还原（10/10）。
- 本地：App 类型检查、lint、`pnpm protocol --check` 通过；单元与页面测试 79 组 1537 项通过；真实 Host 集成测试 99 项中 98 项通过，失败的仍是 §19.1 的过时期望；Python：按范围规则选中 Agents、Host、context、loop、provider、voice、memory、persona、router、RAG 和 App，2045 项通过（17:46），前后 `git status --porcelain --ignored` 相同，环境之外 0 个 `.pyc`（运行期间两份文件按 `ruff format` 只改了排版）。静态检查（ruff、format 1024 个文件、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `fca466de1cc27d98`、check_docs 108/0）都通过。文档站从克隆构建：站点测试 76 项通过，858 个地址，新内容中英两版都有，alphaavatar-docs 无改动，克隆已删除。

**本轮之外的发现（只报告）。** App 页面集成测试中 §19.1 的过时期望仍未处理；`host.contract.test.ts` 注释中的测试路径已过时（`tests/management/test_protocol.py`），顺手改为 `tests/management/api/test_protocol.py`。

**后续计划的修订（单元 D 起）。** 原则：CLI 能完成的用户任务，App 都要有完整流程；不以终端操作作为最终出口；多服务商登录授权是新增能力，与补齐已有 CLI 任务分开安排，未确认的方案不自行扩大。

CLI 与 App 的用户任务对照：

| 用户任务 | CLI | App 现状 | App 的完成路径 | 恢复 | 负责 |
| --- | --- | --- | --- | --- | --- |
| 新建配置包并首次设置 | `config init`、`setup` | 无（只显示“没有找到配置包”） | 新建 → 选择能力 → 查看安装计划 → 安装 → 模型和凭据 → 检查 → 启用 → 必要时重启并重连 → 启动 | 空间不足、取消、失败、断线、离开页面、App 重启、结果不明 | Setup 单元 D |
| 已有配置后续增加能力（App 中选择，或手改 YAML 已选） | `setup <bundle>` | 只有带草稿的补装 | 没有草稿也能从表单缺少的包直接查看安装计划并补装；安装后继续读取新能力的设置 | 同上 | Setup 单元 D |
| 凭据：填写、保留、替换、删除 | `setup` 询问并可存储 | 只列出需求与状态 | 一律存到所选 Host；替换确认并说明共用影响；删除；结果不明时按本次写入的依据确认，不凭“已设置”认定 | 同上 | Setup 单元 D |
| LiveKit Cloud 授权 | （LiveKit 的 `lk cloud auth`） | 无 | 在 Setup 的凭据一步授权，回到 Setup 继续，直到完成设置；令牌经核对能生成 key 才做，否则照常填写凭据 | 取消、超时、失败、过期 | Setup 单元 D |
| 设为默认配置包（启用） | `setup` 结束时 | 无 | 首次流程最后一步与 Setup 页 | — | Setup 单元 D |
| 检查配置包 | `config check` | 修复页按配置包检查，编辑页保存前校验 | Setup 页对任一配置包检查 | 长操作恢复 | Setup 单元 D |
| 重启 Host 以使用新装的环境 | `host stop` 再启动 | 无 | 说明运行中的 Avatar 和会话会结束 → 本人确认 → 重启 → 自动重连并核对环境 | 未恢复时的指引 | Setup 单元 D |
| 编辑已有配置 | 手改 YAML、`config check` | 已有（单元 C，本轮修复） | — | 已有 | 已完成 |
| Avatar 启动、停止 | `dev`、`start`、`stop` | 已有 | — | 已有 | 已完成 |
| 检查更新、发起升级、修复后继续、失败重试、结果恢复 | `upgrade` | 只有升级后的修复 | 检查可用版本 → 确认 → 升级（Host 交接给目标版本并重启）→ 修复配置 → 继续 → 结果 | Host 重启、断线、App 重启、失败后重试 | 升级部分 |
| Doctor | `doctor` | 无页面（Host 已有 `doctor.run` 操作） | 选择检查 → 运行 → 进度 → 结果 → 取消 | 长操作恢复 | Doctor 部分 |
| 清理旧环境与构建 | `cleanup` | 无 | 列出可清理项与占用空间 → 确认 → 清理 | 长操作恢复 | 升级部分 |
| 配对、设备、远程访问、中继 | `host pair`、`host devices`、`host relay` | 已有（Batch 2） | — | — | 已完成 |
| Host 自身的状态 | `host status`、`host locate` | 已有 | — | — | 已完成 |

用户决定（2026-12-28）：Setup 在 Batch 3 中是独立的一部分，单元为 A、B、C、D；单元 D 作为 Setup 的收尾，Setup 需要补全的实现和已知缺陷都放进单元 D，不再拆分。Doctor 和升级与 Setup 一样，各是 Batch 3 中独立的部分，单元各自编号，不接在 Setup 之后。模型服务商的登录授权仍留到以后的版本。

- **Setup 单元 D（Setup 收尾）：**
  1. 完整 Setup。Host：子进程改用同一基础包上的 `current` 环境；重启 Host 作为与 Avatar 启停同样独立的操作（`host.restart`，用户要求，2026-12-28：不限于安装包等特定运行环境，任何由 `alphaavatar host start` 运行的 Host 都可在 App 中重启；先说明运行中的 Avatar 和会话会结束、本人确认，完整关闭后以启动时的参数与环境重新启动，App 自动重连并核对；macOS 桌面应用管理的 Host 不需要）；安装前的计划（包数、下载大小、所需与可用空间）；凭据写入带请求 ID 并可读回本次写入的结果。App：首次使用与后续补装两条完整路径（含无草稿入口与手改 YAML 的情形），凭据的填写、保留、替换、删除与共用影响（一律存到所选 Host），启用，检查入口，重启并重连。
  2. LiveKit Cloud 授权与 Setup 衔接：按它公开的标准 OAuth 授权（下文做法（1）），授权后回到 Setup 继续，直到完成设置。实现时先用真实的 LiveKit 账号核对令牌能否生成 key：能用就做；不能用就不做这项授权，LiveKit 的凭据与其他服务一样填写，不改用其他做法，也不作为单元 D 的验收条件（用户决定，2026-12-28）。
  3. 已知缺陷与边界：原文编辑中未发送的内容跨重启保留；App 页面集成测试中 §19.1 的过时期望（与 Host 现在的答复核对后改正）；macOS 真实 Host 测试偶发卡住继续收集诊断。
  4. 验收：两条路径覆盖空间不足、取消、失败、断线、离开页面、App 重启和结果未知；真实安装包上验证“空改动补装”“安装后继续设置”、重启与重连；凭据结果未知时的确认依据。设计缺口以设计 agent 补齐后的原件为准。OpenRouter、OpenAI 等的登录授权不在单元 D，也不作为验收条件。
- **升级部分（Batch 3 中独立的一部分，单元另行编号）：** App 中的检查更新、发起升级、修复后继续、失败重试和结果恢复，Host 相应的接口（可用版本、作为操作的升级及交接与重启、进度、跨重启恢复）；纠正“升级待完成”时检查通过却说“可以启动”的问题（只改文案不能代替实现继续升级）；install.sh 在交接之前自己的失败记录进升级结果；旧环境与构建的清理（升级和安装留下的，Host 需要的接口与安全边界：不清理正在运行的环境）。
- **Doctor 部分（Batch 3 中独立的一部分，单元另行编号）：** App 的 Doctor 页（Host 已有 `doctor.run` 操作）：选择检查、运行、进度、结果、取消与恢复。
- **以后的版本：** 模型服务商的登录授权（OpenRouter、OpenAI 等），按插件声明，Host 运行并保存，App 与 CLI 共用。
- **每个部分都实现对应的设计页面**（用户要求，2026-12-28），以设计 agent 复审、补齐后的原件为准，四种尺寸、中英文、320 宽与 200% 字号都核对：Setup 单元 D 对应设计文件的 Setup 页（`02 — APP — Settings — Host — Setup`：首次设置的 01 区与 04B 的 Installation、Models and voice、Recovery 各组，凭据、LiveKit Cloud 授权、重启 Host、无草稿补装等补齐后的画框）；升级部分对应 `02 — APP — Settings — Updates` 页以及 Setup 页中升级与修复相关的画框；Doctor 部分对应 `02 — APP — Settings — Host — Doctor` 页。设计上的问题（缺画框、状态不全、与 Host 实际行为不符的表达）归设计 agent：实现中发现时记入交接合同交给它，按它补齐后的原件实现，不自行设计或修改画框。
- 每个单元完成后停在 review。

**LiveKit Cloud 授权（用户要求重新调研，2026-12-28）。** RTC 需要项目的服务器地址、API key 和 secret。核对结果：
- LiveKit Cloud 有标准的 OAuth 授权服务器，元数据公开（`https://api.livekit.cloud/.well-known/oauth-authorization-server`，以及 MCP 服务器的 `/.well-known/oauth-protected-resource/mcp`；未带凭据的请求得到 `401`、`WWW-Authenticate: Bearer realm="public-api", resource_metadata=…`）：授权地址 `/oauth/authorize`、令牌地址 `/oauth/token`、吊销地址 `/oauth/revoke`；授权码模式，必须 PKCE（S256）；公开客户端（`token_endpoint_auth_methods_supported: none`）；`refresh_token`；scope 为 `livekit` 与 `offline_access`；`client_id_metadata_document_supported: true`（客户端以自己托管在 HTTPS 地址上的元数据文档的地址作为 client_id，无需事先注册；没有动态注册的接口）。受保护的资源是 `https://api.livekit.cloud/mcp`。
- 文档只把它写成 AI 助手经 MCP 服务器使用（“opens a LiveKit sign-in page … approve the app”，服务器以本人的角色行事）；Enterprise 的工作区可以关闭 MCP，或只允许批准的客户端。文档没有写这个 OAuth 是否供其他应用使用，也没有写它的令牌能否调用 Cloud API 的 REST 接口（REST 文档只写 `lk cloud auth` 得到的会话令牌）；MCP 服务器不返回 API key 的 secret。
- 生成 key 与 secret 的 REST 接口有文档：`POST https://api.livekit.cloud/v0/projects/{projectId}/keys`（Admin 角色，secret 只返回一次，`isServiceAccount` 为真时不随创建者离开而失效）。
- 可选的做法：（1）AlphaAvatar 作为这个 OAuth 的客户端（项目托管客户端元数据文档；App 经回调、CLI 经本机回调完成授权，Host 换取并保存令牌），再用令牌列出项目、生成服务账号 key 存到 Host。标准、不依赖额外程序，App 与 CLI 共用；未验证：令牌能否调用 REST 接口。（2）在 Host 上调用官方 `lk` CLI（`lk cloud auth --legacy-auth` 直接得到所选项目的 key、secret 和地址；或新登录得到会话令牌后经 REST 生成 key），有文档，现在就可行，需要按需安装 `lk`。（3）直接实现 `lk` 内部的 `/cli/auth` 协议：没有对外承诺，不建议。
- 用户决定（2026-12-28）：按标准做法（1），不另向 LiveKit 征询；单元 D 中先用真实账号核对令牌能否生成 key，能用就做，不能用就不做这项授权（凭据照常填写），不改用（2）或（3）。证据见 `livekit/`（只读取公开元数据，没有登录或发送任何凭据）。

**交接合同（设计端，由设计 agent 修订原件；这里只列工程要求）。** Setup 单元 D：凭据存储的表达（一律存到所选 Host，写明哪台、仅 Host 的用户可读、替换影响共用的配置包，去掉“不存储”的选择）；LiveKit Cloud 授权的各状态（等待浏览器确认、成功显示项目与地址、取消、失败、过期）及回到 Setup 继续（令牌经核对能生成 key 才实现）；重启 Host（确认影响、重启中、已恢复、未恢复）；无草稿时的补装入口；配置档来源切换的确认（列出将删除的设置与行）。升级部分：App 中升级的各步、“升级待完成”时检查通过的文案、旧环境清理。Doctor 部分：核对现有的 Doctor 画框，缺的补齐。

**剩余限制。** 本轮只修复 7 项 P2，未开始 Setup 单元 D、升级部分和 Doctor 部分；单元 C 的其余边界见 §19.15–§19.16。真实平台（桌面、真机）未验证。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-28-review-5fb8874a/`（README 逐项说明）。

### 19.18 70c4181a 复审：单元 C 的 4 项 P2 修复（2026-12-29）

**来由。** 用户推送 §19.17 的修复，提交为 `70c4181a59ea262b97a702258eeccd43f4c9ba4c`。复审发现 4 项 P2，单元 C 暂不通过：先修复，暂不开始单元 D；同时更正上一轮报告的两处口径。单元 D 的范围不变：完整 Setup；LiveKit 按标准 OAuth，经真实验证能生成项目的 key 才实现，否则手填，不改用其他方案；OpenRouter、OpenAI 等的登录授权延期。设计侧的问题由用户另交设计 agent。

**开始前的状态。** HEAD 与 `origin/dev/v0.7.0` 都是 `70c4181a`，工作区干净。

**70c4181a 的 CI（按完整 SHA）。**

| 工作流 | 运行 | 尝试 | 结果 | 说明 |
| --- | --- | --- | --- | --- |
| Quality | 52324886445 | 1 | 通过 | 范围 `Changed: 66 paths`，测试目录 Agents、Host 与 8 个插件包，`App: yes`；Python 2045 项通过（20:37），App 79 组 1537 项通过 |
| Docs site | 52324885371 | 1 | 通过 | |
| Linux package | 52324884705 | 1 | 通过 | |
| macOS bundle | 52324884812 | 1 | 未执行 | 作业没有分到 runner（0 个步骤），约 15 分钟后取消，运行标为失败；未重跑 |
| iOS App | 52324884679 | 1 | 未执行 | 同上 |

macOS native 未触发。修复后的新 SHA 的 CI 要在用户提交后按那个 SHA 记录，不以本节代替。

**修复。**
1. **配置档冲突后“保留我的”丢掉选择。** 原因：`switching()` 只看待保存的选择，重新读取后留待决定的选择（`profileConflicts`）不在锁定范围内，这一部分仍可编辑；之后 `decideProfile("mine")` 先删去冲突再调用 `chooseProfile()`，后者因这一部分有修改而拒绝，选择就此丢失。修复：`switching()` 同时返回留待决定的选择（新函数 `undecided()`），设置、模型、实现各页因此锁定并说明原因（新文案 `switchUndecided`）；留待决定时也不能为这一部分另选来源；`decideProfile("mine")` 在这一部分有修改时原样返回，冲突保留，冲突页对此给出说明并停用“保留我的”。
2. **原文合并把相邻的独立修改并成一处冲突。** 原因：`merge3` 以“下一处双方都保留的行”划块，相邻或夹在真正冲突两侧的单方修改被并入同一块，只能整块二选一。修复：按共同起点分别求出双方的修改（相邻保留行之间的一段替换；替换前后行数相同时逐行算作各自的修改），只有真正重叠的修改才归为一处：双方都改了同一行、在同一处添加、或一方在另一方替换的行之间添加；紧挨着的修改、在对方替换段之前或之后添加的行都不算重叠。单方的修改直接采用，双方相同的取一次，其余才交给本人决定。
3. **原文回到编辑基线后旧冲突仍在。** 原因：`#over()` 在读到的版本等于编辑的基线时直接返回，留着上一次读取（R2）的比较。修复：每次读取都确定比较的对象：读到编辑基线的版本或文本被遮蔽时清除旧的比较、保留编辑；读到与现有比较相同的版本时保留已作的决定；其他版本重新合并。
4. **Provider extra 的显式 null 被删去。** 原因：`ProviderTaskExtra.given()` 用全局 `exclude_none=True`，`extra.temperature: null`、`extra.timeout: null` 不再传给后端，LangChain 客户端从旧版的 None/None 变成 0.1/30.0。修复：只略去本模块声明且为 null 的字段（`base_url`、`api_key_env`，null 表示服务商自己的），其余后端设置原样传递，包括显式 null；不按模型或服务商区分。

**更正上一轮报告的口径。**
- §19.17 第 6 项与上一轮的报告说校验页“按行列出将删除的设置（连同注释）”，不准确：`SwitchImpact` 显示的是这些设置所在的行范围（如“第 20–23 行”）、这一部分下一级设置的名称，以及“其中的注释一并删除”的通用说明，并不逐行显示设置和注释的原文。App 的 Hosts 文档（中英）已按实际改写。
- 上一轮报告开头把真实 Host 集成概括为“都通过”，不准确：那次是 99 项中 98 项通过，失败的是 §19.1 遗留的过时期望。

**测试（新增，均能在 70c4181a 上失败）。**
- App 单元：`original-file.test.ts` 新增 4 项（相邻修改与冲突两侧的独立修改；插入边界：对方修改行之前或之后、文件首尾、同一处相同或不同、对方替换段之间；写入被接收后版本冲突、失败回调自动读取 R2、外部恢复 R1、完成后重读 R1，比较清除、编辑保留并按 R1 保存；同一版本重读保留已作的决定）；`setup-editor.test.ts` 新增 2 项（草稿层：留待决定时锁定设置与来源，有修改挡住时冲突保留；控制器：选择配置档 → 目标配置档在别处被保存 → 重读产生冲突 → 稍后处理 → 编辑同一部分被拒 → 保留我的，选择以新版本号恢复）。
- App 页面：`host-setup-edit.test.tsx` 新增 1 项，页面接真实的草稿逻辑：冲突 → 稍后处理 → 打开这一部分只见说明、没有“Language”字段 → 保留我的 → 选择恢复。
- Python：`avatar-plugins-provider/tests/test_task_extra.py` 3 项（旧配置的 `temperature`、`timeout`、`max_retries` 为 null 时原样传给客户端；声明字段为 null 时用服务商自己的地址与变量；`given()` 的取舍）。

**修复前证据。** 新测试在未改动的 `70c4181a` 源码上运行：App 三个文件 55 项中 7 项失败（全部为新增项），原有 48 项通过；Python 3 项中 2 项失败（声明字段为 null 的一项在修复前后都通过，用来防止修复过头）。另用探针确认未锁定的语音部分会显示“Language”字段，页面测试对它的否定断言有意义。

**修复后的检查。**
- App：类型检查、lint、`pnpm protocol --check` 通过；单元与页面测试 79 组 1544 项通过（1537 + 新增 7）。
- 真实 Host 集成测试：99 项中 98 项通过，不是全部通过；失败的 1 项是 `pages.integration.test.tsx` 中 §19.1 遗留的过时期望（期望阶段为 “construct Host”，Host 现在报告 “check the credentials”），单元 D 处理。Setup 的集成测试（含原文合并的真实 Host 用例）都在通过之列。普通运行没有改写契约样本（运行前后的哈希相同）。
- Python：按 CI 的范围规则（Agents、Host 与 8 个插件包），2048 项通过（17:26，2045 + 新增 3）；运行前后 `git status --porcelain --ignored` 只差运行期间我改的文档，环境之外 0 个 `.pyc`。新测试文件运行期间按 `ruff format` 调整过排版。
- 变异检查 10 项全部拦下，源码按哈希还原：待决选择不计入锁定（`?? null`，只由新增的草稿、控制器、页面 3 项拦下）、另选来源不顾待决选择、受阻时删去冲突、不逐行拆分等长替换、对方替换段边上的添加算重叠、紧挨着的修改算重叠、读到基线版本保留旧比较、同一版本重新合并、`given()` 删去所有 null、`given()` 保留声明字段的 null。第一次把待决选择改为返回 `undefined` 的变异过宽（几乎所有编辑器测试都失败），已改为上述精确变异重跑。
- 静态检查：ruff、format（1025 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `fca466de1cc27d98`（未变）、check_docs 108/0 都通过。文档站从克隆构建：站点测试 76 项通过，858 个地址，Roadmap 与 App 的 Hosts 文档中英两版都有新内容，alphaavatar-docs 无改动，克隆已删除。

**提交与 CI（2026-12-28）。** 用户提交并推送为 `f44d5f52b870ee2634e49a611753f2e1d6dd40d1`，独立复审通过，4 项 P2 关闭。按完整 SHA，这次提交触发的 3 个工作流都在第 1 次通过：Quality（52338404820；范围 `Changed: 17 paths`，Agents、Host 与 8 个插件包，`App: yes`；Python 2048 项通过（32:49），App 79 组 1544 项通过）、Docs site（52338405782）、Linux package（52338404801）。macOS bundle、iOS App 与 macOS native 这次没有触发。证据在 `~/alphaavatar-ci-evidence/2026-12-29-unit-d/ci-f44d5f52/`。

**剩余限制。** 只修复这 4 项 P2；Setup 单元 D、升级部分和 Doctor 部分在此之后开始；§19.1 的过时期望仍在；桌面与真机未验证。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-28-review-70c4181a/`（README 逐项说明）。

### 19.19 Setup 单元 D：完整 Setup、凭据、安装计划与重启 Host（2026-12-28 至 2026-12-29）

**来由。** 用户确认 f44d5f52 的 4 项 P2 关闭（§19.18），要求等这次提交触发的 CI 全部通过并同步记录后，直接开始单元 D，完成后停在 review。范围：完整 Setup（新建、选择能力、安装计划、安装、模型与凭据、检查、启用、必要时重启重连、启动，并覆盖后续补装与中断恢复）；LiveKit Cloud 先用真实账号验证公开标准 OAuth 的令牌能否创建项目 key，能则实现完整授权，不能则保留手动配置，不改用 lk CLI 或内部协议，不阻塞单元 D；OpenRouter、OpenAI 等登录授权留后续版本；§19.1 的过时期望在单元 D 修正并重跑。设计侧的 P2（旧凭据入口绕过恢复核对）由设计 agent 修复，页面与写入流程对齐修复后的设计，统一处理同一 Host、配置、凭据与原请求的恢复状态。

**设计依据。** 设计文件 Setup 页的 04D（L、K、M、B、R、E、U 系列）、04B、01 区、C24、C25、单元 D 说明与 CLI × App 任务表，由一个只读的子 agent 整理到证据目录 `design/setup-frames.md`（按节点 ID，原文中英逐字）。实现以其中的状态与文案为准；C25 写明凭据、文件、检查与默认配置各自确认，因此凭据不随草稿保存，而是在凭据页逐项确认后立即写入（K 系列），我起初按 §19.16 的旧计划把凭据放进草稿，按 C25 改回。

**Host（契约 18，协议 `661fa0099855377a`）。**
1. 子进程使用新装的环境：`tools/setup/environment.interpreter()`，在安装包中 `current` 与运行中的 Host 同一基础包时用 `current` 的 Python；Setup 的读取（`describe`、`additional`）、`config check` 与 Doctor 的子进程都用它；`setup.parts` 也改在子进程中读取已安装的内容（原先在 Host 进程中读入口点，安装后仍是旧的）。Avatar 仍在 Host 进程中，要重启后才用新环境。
2. 重启 Host（`POST /api/host/restart`，操作 `host.restart`，权限 manage）：先用将要启动的 Python 运行 `alphaavatar --version` 核对，失败则什么都不停（`restart_unavailable`）；Avatar 运行或启动中时须给出 `stop_avatar`，否则 `avatar_running`；与 Avatar 绑定的 Host（`start`、`dev`）拒绝；有其他操作进行中拒绝。操作写下成功后 Host 完整关闭，`host start` 用 `current` 的 Python（任何基础包）以原参数与原环境在同一进程中 `execve` 重新启动。CLI 增加 `alphaavatar host restart [--stop-avatar]`，等到新的一次启动。macOS 桌面应用管理的 Host 不在范围内。
3. 安装计划（`POST /api/setup/bundles/{name}/plan`，与保存相同的请求正文）：在安装的子进程中按 `setup` 的规划给出当前环境是否已具备、第一阶段包数与下载量、本机推理最多增加的包数与下载量、所需与可用空间、机器缺少的条件、构建是否未发布；不安装任何内容。
4. 凭据写入改为操作（`PATCH /api/credentials` 202，`credentials.write`）：先记录再写入；target 与重复请求的比较只按名称，从不包含或哈希值；结果是写入后的凭据情况（名称与来源）；无法保存的值在接受前拒绝（`invalid_credentials`），删除未存储的凭据操作失败。
- 测试：`test_environment`（解释器选择）、`test_installs`（计划）、`test_host_service`（重启两项、凭据写入一项）、`tests/cli/test_host.py`（真实进程：`host restart` 后同一 PID、新的启动时间、重启操作可读回）。

**App。**
- 凭据页（`setup/credentials?bundle=`，K 系列）：控制器 `HostCredentials` 读取表单的 needs 与 `GET /api/credentials`，每次确认的修改经 `OperationTracker` 写入（先记录、按请求 ID 读回、从不重发）；结果未知且无法再查询时，只有本人要求才停止跟踪，并在这台设备上保留“结果未知”（`SetupDrafts.stopped`），直到重新读取并确认新的修改。页面：缺失、已设置（来源）、添加与确认（值隐藏）、管理（保留、替换并确认共用影响、删除并确认，安全操作在前）、已保存/已替换/已删除、拒绝、断线与待确认、结果未知与停止跟踪、只有摘要的四种结局。
- 安装计划与补装：编辑器新增 `plan()`（无修改的草稿也可，覆盖手工编辑选择了未安装部分的情形），总览中在表单报告未安装的部分时显示“安装已保存设置所选的内容”；计划页显示包数、下载量、本机推理、所需与可用空间，空间不足、机器不满足或构建未发布时不能发起安装。
- 新建与启用（`setup/new`，B 系列）：`BundleSetup` 控制器创建配置包（名称占用给出可用名称；答复丢失按配置列表核对），之后的功能、安装、模型、凭据在各自页面完成，再“检查并启用”：`config check` 作为操作，通过后才设为默认；设为默认失败只重试这一步，结果未知读取 Host 的默认配置核对；启用后若需要重启，提示先重启。
- 重启（`/settings/host/<id>/restart`，R 系列）：`HostRestart` 控制器经 `OperationTracker` 请求 `host.restart`，之后跟随连接：Host 的启动时间晚于操作结束才算回来，再读取 `setup.parts` 判断是否就绪（就绪、仍需重启、无法读取）；两分钟内没有回来说明尚未恢复并继续等待；答复丢失时在 Host 回来后按请求 ID 读回。Setup 首页在需要重启时显示入口；Avatar 的启动页在需要重启时先转到重启页，确认按钮也不会发出启动。
- 原文编辑未发送的内容保存在这台设备上（作为秘密，与草稿一样），App 重启后找回并与当时读到的文件合并；无法保存或读取时页面说明。
- 已持有操作的请求正文改为加随机数封存：普通存储中的摘要是随机数与正文一起的哈希，不再能由正文推出（凭据写入的正文含值）。
- §19.1 的过时期望：页面集成测试改为按 Host 现在的报告（“check the credentials”，指出 `LIVEKIT_URL`）核对。

**LiveKit Cloud。** 本轮没有做真实账号的验证：公开标准 OAuth 要求客户端以自己托管在 HTTPS 地址上的元数据文档作为 client_id，并需要账号所有者在浏览器中登录同意；两者都需要用户：托管文档（例如在文档站上发布）是对外发布，需要用户同意，浏览器授权也只能由账号所有者完成；验证时还要在其项目中实际创建一个 key（之后删除）。按用户的规定不阻塞单元 D：当前只保留手动填写（凭据页逐项填写 LiveKit 的地址、key 与 secret），登录授权的页面（L 系列）待验证通过后再实现。

**交付后的调整（2026-12-29）。**
- 按用户的意见，重启页 `RestartScreen.tsx` 从 `screens/settings/hosts/host/restart/` 移到 `screens/settings/hosts/host/`，控制器 `host-restart.ts` 同样从 `services/hosts/host/restart/` 移到 `services/hosts/host/`：重启针对 Host 本身，不是它的某个功能；两个只放一个文件的目录删除。
- 设计 agent 修复了“旧凭据入口仍漏接恢复判断”。子 agent 只读复核（证据 `design/credential-recovery-fix.md`）：画框都没有变，改动在单元 D 说明新增的三段和任务表第 07 行：各入口和保存前均核对原请求；按同一 Host、配置、凭据来源与名称、原请求与阶段匹配；停止跟踪后先读取当前状态，读取失败或 Host 不同时不写入；已有密钥不能证明上次写入，本人可保留（清除上次的写入意图）或确认新的操作；离开编辑、目标、权限、来源或修订变化后原确认作废。据此补齐：停止跟踪后立即重新读取 Host 的凭据；停止后打开相关密钥先显示“当前凭据状态”（KCurrent：保留当前密钥，或经 KConfirm 管理）或“当前没有保存密钥”（KEmpty → 填写）；`HostCredentials.keep()` 清除保留的“结果未知”；确认只对当时读到的密钥（来源、状态、是否存储）有效，重新读取后变化则作废并说明。所有凭据入口（Setup、编辑页、新建配置）都进入凭据页，因此编辑前与提交时都核对原请求（提交时有未结束的请求会先读回，不会发出新的）。凭据从不进入草稿，说明中“草稿 → 关联凭据 → 替换凭据 → 保存配置”的旧链路在 App 中不存在。

**检查。**
- App：类型检查、lint、`pnpm protocol --check` 通过；单元与页面测试 84 组 1572 项通过（新增：凭据控制器 2 项、凭据页 9 项、重启控制器 4 项、新建与启用控制器 2 项、新建与重启页面 8 项、编辑器计划 2 项、原文跨重启 1 项等）。
- 真实 Host 集成测试：用 `pnpm test:integration:record` 重新录制契约样本（13 个文件），10 组 99 项全部通过，包括修正后的 §19.1；再以普通方式运行一次，同样 99 项全部通过，契约样本的哈希前后相同。
- Python：Agents、Host、Provider 的测试 1705 项通过（16:56），前后 `git status --porcelain --ignored` 相同，环境之外 0 个 `.pyc`；此前 Host 管理、CLI、安装环境与凭据目录 828 项通过。
- 变异检查 12 项全部拦下，源码按哈希还原：App 8 项（正文摘要不加随机数、未到无法查询时停止跟踪、任何启动时间都算回来、回来不读取就算就绪、空间不足仍可安装、未通过检查也设默认、丢失的创建不核对配置列表、不恢复保留的原文编辑），Host 4 项（子进程不区分基础包、Avatar 运行时不要求确认、不核对将启动的 Python、凭据写入的 target 含值）。
- 静态检查：ruff、format（1025 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `661fa0099855377a`、check_docs 108/0 都通过。文档站从克隆构建：站点测试 76 项通过，858 个地址，Roadmap、Host 指南与 App 的 Hosts 文档中英两版都有新内容，alphaavatar-docs 无改动，克隆已删除。
- 真实安装包（本树构建，bwrap 沙箱）：
  - 第一阶段：A 安装后 `config init reference`（关闭人脸识别），不运行 setup；表单报告 12 个部分未安装；空修改的 `setup.plan` 给出 217 个包、773 MB、需要 3.3 GB（可用 32 GB）；空修改的 `setup.install` 成功（792 MB，新环境）。我的探针等待有上限，提前往下走，安装进行中请求重启被拒绝（`operation_in_progress`），符合预期；首次运行时探针的请求 ID 写成 24 个字符，被 Host 拒绝，已改正重跑，原始记录保留。
  - 第二阶段（同一沙箱）：手工在文件中打开人脸识别，表单报告缺少 `insightface`；空修改的计划与安装成功（3 个包，`restart_required`）；重启之前再读表单，已不缺任何内容（子进程使用 `current`）；`credentials.write` 成功，凭据文件权限 600，Host 的记录中没有这个值；`host.restart` 后同一进程在 1 秒内重新启动（PID 不变，启动时间更新），按请求 ID 读回为成功，Host 运行新环境，表单不缺任何内容。

**剩余限制。**
- LiveKit Cloud 登录授权未验证、未实现（见上），只能手动填写；验证需要用户托管客户端元数据文档并在浏览器中授权。
- 设计侧 P2（旧凭据入口绕过恢复核对）由设计 agent 修复；本轮的凭据入口都经恢复核对（`OperationTracker`），修复后的原件到达后再核对页面是否一致。设计中 M 系列的“已安装后继续选择能力与模型”、B 系列的“选择功能”页和 R 系列启动后的各状态，本轮以编辑页、Avatar 页的现有页面衔接，没有逐帧实现；凭据页的“共用范围”只能说出当前配置包与“其他用途可能未知”（Host 不提供跨配置包的读取方）；新建配置包时若 Host 还没有默认配置，Host 会把它设为默认（`config init` 的既有行为），与“检查通过后才更改默认配置”的文案不完全一致。这些作为设计与工程的待核对项，交设计 agent。
- 没有桌面与真机核验；macOS 桌面应用管理的 Host 不在重启的范围内。
- 升级部分与 Doctor 部分未开始；本轮未提交，新 SHA 的 CI 待提交后记录。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-29-unit-d/`（README 逐项说明）。

### 19.20 fb986d87 复审：单元 D 的 7 项 P2 修复与 LiveKit 验证准备（2026-12-29）

**来由。** 用户基于 fb986d87（单元 D 的提交）独立复审，单元 D 暂不收尾：修复 7 项 P2，设计侧的分工按修复后的原件对齐，LiveKit 验证方案调整为本机回调接收程序，补修复前失败、修复后通过的证据，完成后停在 review，不提交、不推送、不打标签、不发布，也不开始升级或 Doctor 单元。

**fb986d87 的 CI（按完整 SHA）。** 触发 5 个工作流：Quality 52365799204 第 1 次通过（Python 只选到 `avatar-host/tests`，1520 项；App 84 组 1574 项），Docs site 52365800455 与 Linux package 52365799235 通过；iOS App 52365799266 与 macOS bundle 52365799464 没有分到 runner（作业 0 个步骤，约 15 分钟后取消），等于没有执行，没有重跑；macOS native 未触发。这些通过的是 fb986d87 本身，不代表本轮的修复。

**修复（Host，契约 19，协议 `e44401acb6f7f2b3`）。**
1. 重启期间不接收新任务（第 5 项）：`Operations` 增加 `drain(reason)` 与 `admit()`；`host.restart` 在受理的同一把锁内（`started`）开始拒收，之后任何操作的受理都以 `host_stopping`（503）拒绝，直到重启结束；重启失败（预检失败等）时 `_restart_after` 恢复受理。“Avatar 在运行而调用方没有说停止”的判断移进受理检查（`_restart_check(stop_avatar)`），与其他操作的检查在同一把锁内进行，不再有先判断、后受理之间的空隙。
2. 环境未就绪时不启动 Avatar（第 6 项，Host 兜底）：`avatar.start` 的受理检查读取 `running_state()`，安装切换了 `current` 而 Host 尚未重启时拒绝（`restart_required`，409，details 为正在运行与 `current` 的环境）；不在安装包中运行（`running_state()` 为 None，macOS 桌面应用的 Host 属于这种）时不拦截，保持受管 Host 的既定边界。
3. 仅创建（第 7 项）：`create_bundle(..., create_only=True)` 从不设默认（`CreatedBundle.default_bundle` 可为 None）；`POST /api/configs/bundles` 增加 `create_only`（默认 false），CLI `config init` 的首建语义不变（还没有默认配置时设为默认）。
- 契约说明 19，`contract.json` 与 App 的 `generated.ts` 重新生成；13 个契约样本对真实 Host 重新录制。

**修复（App）。**
1. 检查归属（第 1 项）：本机记录的请求增加 `purpose`（`HeldOperation.purpose`，`HostOperations.ask`、`OperationTracker.ask` 透传）。每次设置有自己的 ID（`SetupFlow.id`），它的检查以 `setup.<ID>` 记录，`BundleSetup` 只接管这样的检查；Repair 只接管没有 `purpose` 的检查。检查通过时，把这次请求的 ID 与检查读取时每个文件的修订（结果的 `files`）一起保存到设置记录（`checked`）；启用前重新读取配置列表，任何一个文件的修订不同（`changedSince`）就不启用，显示“检查后已有修改”，要求重新检查；检查读取期间文件被改（`files` 为 null）同样不启用。
2. 终态释放与重新检查（第 2 项）：失败、只有摘要、立即拒绝的检查，“重新检查”先 `done()` 释放已显示的结束，再以新请求检查；结果未知且还能查询时只读回（`checkAsked`）；无法再查询时由本人停止跟踪（`stopCheck`），设置记录保留 `stopped`（结果未知），之后只有本人确认“开始新的检查”（`newCheck`）才发出新请求；存储无法读取时只读回。
3. 续接（第 3 项）：`SetupDrafts.flows(scope)` 按 Host 与配置包保存设置记录（ID、来源 new/existing、阶段 settings/credentials/check/restart/start、`checked`、`stopped`，作为秘密保存），`advance` 只向前；流程页 `setup/new?bundle=` 按记录续接（没有记录时为已有配置包新建一次设置，`begin` 只决定新建时从哪一步开始），Setup 首页列出“进行中的设置”。编辑页与凭据页带 `setup=1` 从流程打开：编辑页保存成功后“继续设置”进入凭据，任何安装成功后“继续设置”回到这次设置；凭据页“继续设置”进入检查；重启页带 `bundle` 从流程发起，就绪后“继续设置”回到流程，不再统一跳到 Setup 列表或通用的启动页。MCheck 是流程页的 `config check`（保存之后），不是编辑器的保存前校验或 `setup.save`。启用后读取是否需要重启（`RestartNeedReader`），需要则进入重启，不需要才提供“查看启动”，交给现有的 Avatar 页面（启动、未知、失败、运行都由它处理），设置随之结束。
4. 凭据的旧确认（第 4 项）：编辑与确认状态从页面移到 `HostCredentials`（`edit`、`setAside`、`wrote`）：发出写入时清除（输入的值随之丢弃），停止跟踪、保留现有密钥、写入结束释放时清除，重新读取时来源或状态变化则清除并说明（`setAside`）；之后读取恢复原样也不会再出现。页面只显示控制器的状态。共用范围：只说当前配置的引用和“其他用途可能未知”；有效来源是 environment 或 env_file 时，管理、替换、删除和确认都说明“这个配置从……读取，没有使用已保存的副本”，不再断言它在用存储副本。
5. 启动前环境未确认（第 6 项，App）：`RestartNeedReader` 区分读取中、读取失败、需要、不需要；Avatar 的启动确认在读取中或失败时禁用（失败时提供“重新读取”），需要时转到重启页；只有读到不需要才发出启动。
6. 仅创建（第 7 项，App）：`createBundle` 总是带 `create_only: true`；启用失败时按读取到的原默认配置说明，原来没有默认配置时说“目前还没有默认配置”。

**修复前失败的证据。**
- Host：4 项新回归（两个客户端在重启预检期间交错、重启未要求停止时不会停掉期间新启动的 Avatar、需要重启时拒绝启动、仅创建）放到 fb986d87 的源码上全部失败（前三项被受理为 202，最后一项 `create_only` 被拒为 400），修复后通过。
- App：按 fb986d87 的接口写的 3 个探针在原源码上失败，正好复现问题：第 1 项，Repair 对 home 的已通过检查让新建的 studio 成了默认；第 2 项，失败后“重新检查”没有发出新请求；第 4 项，替换确认后停止跟踪、重读未变时“替换共享密钥？”又出现。本轮的新测试在原源码上也全部失败（7 组 102 项中 23 项失败，其余为原有用例）。探针不进仓库，保存在证据目录。

**检查。**
- App：类型检查、lint、`pnpm protocol --check` 通过；单元与页面测试 84 组 1590 项通过（新增与改写：设置控制器 10 项、凭据控制器 1 项、流程页 3 项与重启返回、凭据页 3 项、Avatar 启动 1 项、`createBundle` 1 项、Setup 首页“进行中的设置” 1 项）。
- 真实 Host 集成：新增 `first-setup.integration`（仅创建且 CLI 首建仍设默认；本机为其他配置包发起的 Repair 检查不被接管、不启用；自己的检查通过后才启用；重新检查是新的请求）；页面集成测试在按下启动前等待环境读取。`pnpm test:integration:record` 11 组 101 项通过，重新录制 13 个样本；普通运行 11 组 101 项通过，样本哈希不变。
- Python：Agents、Host、Provider 的测试 1709 项通过（16:53）；运行前后 `git status --porcelain --ignored` 的差别只有运行期间我编辑的文档与一个 App 测试文件，环境之外 0 个 `.pyc`。
- 静态检查：ruff、format（1025 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `e44401acb6f7f2b3`、check_docs 108/0 都通过。文档站从克隆构建：站点测试 76 项通过，858 个地址，Host 指南、App 的 Hosts 与导航文档、Roadmap 中英两版都有新内容，alphaavatar-docs 无改动，克隆已删除。
- 变异检查 16 项全部拦下：App 12 项（接管任何检查、Repair 接管设置的检查、启用不核对修订、重新检查不释放旧结束、停止跟踪不保留未知、不保存设置记录、启用后不读重启需要、读取变化后保留编辑、停止跟踪后保留编辑、环境未确认仍可启动、创建不带 create_only、重启后回到通用启动），Host 4 项（重启不拒收、失败后不恢复、需要重启仍受理启动、仅创建仍设默认）。B9 第一次未拦下：发出写入时已清除编辑，停止跟踪时的清除没有单独的用例；在控制器测试中补上“停止跟踪会清除任何编辑”，重跑后拦下。

**LiveKit Cloud（未验证）。**
- 公开元数据重新读取：`https://api.livekit.cloud/.well-known/oauth-authorization-server` 支持以元数据文档为 client_id（`client_id_metadata_document_supported`）、PKCE S256、`token_endpoint_auth_method none`、吊销接口；公开的受保护资源文档只有 `/mcp`（`/v0` 的文档要求认证）。Cloud API 文档：`GET /v0/projects` 给出项目与服务器地址（`url`），`POST/GET/DELETE /v0/projects/{id}/keys` 生成、列出、删除 key（需要项目 Admin），secret 只在生成时返回一次。
- 元数据文件只在官网仓库工作区准备（`~/alphaavatar-web/public/oauth/livekit-client.json`，未提交、未发布），回调只有 `http://127.0.0.1:8765/callback`；从克隆本地构建并运行，该地址直接返回 200、`application/json`，内容与文件一致；本地服务与克隆已删除。
- 验证程序（证据目录 `livekit/livekit_oauth_probe.py`，只用标准库，在用户浏览器所在的电脑上运行）：先核对服务器元数据和元数据文档（不经跳转、client_id 与回调一致）；在本机 8765 端口自己接收回调，核对 state 与 iss，用户无需粘贴任何地址；换取令牌后列出项目，由用户在终端选择测试项目；创建 key 之前先说明清理步骤，之后无论成败都删除 key、核对已不在列表中、吊销刷新令牌与访问令牌并记录实际结果。成功标准是 key 出现在所选项目的列表中，并且用它的 key 与 secret 签出的访问令牌被该项目自己的服务器地址接受（RoomService ListRooms）；只拿到令牌或 key ID 不算。授权码、令牌、secret、服务器地址和项目 ID 只在内存中，从不打印、记录或写入结果文件。
- 用本机替身（不是 LiveKit）跑通 4 种情况：可用；API 拒绝令牌；服务器拒绝 key；回调的 state 不是本次请求的。都按预期判定，没有留下 key，令牌都已吊销，输出与结果文件中没有任何秘密。
- 官网发布、真实账号授权与创建测试 key 待用户另行确认；未验证之前只保留手动填写。

**与设计的分工和差异。** 旧凭据入口的恢复判断与 KReadFail → KStopHome 已由设计 agent 在原件中修复，不再沿用“只改了说明”的旧结论。凭据继续按 C25/K：单独确认、单独写入，不进入普通配置草稿。实现与原件之间仍待设计对齐的部分，记录在证据目录 `design/differences.md`：流程页（步骤列表与“进行中的设置”）、重启后返回未完成的设置、原来没有默认配置时的启用失败、检查的几种结局（只有摘要、立即拒绝、停止跟踪后开始新检查、检查后已有修改）、启动前环境未确认的提示、凭据共用范围在系统来源时的说法，以及同一 Host 上未结束的凭据修改会挡住其他密钥（比设计更严）。

**剩余边界。** 没有桌面与真机核验；LiveKit 未验证；升级与 Doctor 单元未开始；本轮未提交，提交后的 CI 按新 SHA 记录。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-29-review-fb986d87/`（README 逐项说明）。

### 19.21 950460a5 复审：检查与启用的修订竞态、设置记录的读写失败、启用结果未知，与设计对齐，LiveKit 验证包（2026-12-30）

**来由。** 用户把 §19.20 提交为 950460a5，基于它独立复审（契约 19，协议 `e44401acb6f7f2b3`），要求修复 C-R01–C-R03，完成代码与设计的对齐，调整 LiveKit 验证方案并交付可独立审查的验证包；修复和自查之后，授权提交官网仓库的 `public/oauth/livekit-client.json`（只含这一项），完成后停在 review。不做桌面或真机核验，不展开升级与 Doctor 单元。

**950460a5 的 CI（按完整 SHA）。** 触发的 5 个工作流都在第 1 次通过：Quality 52469119471（Python 只选到 `avatar-host/tests`，1524 项；App 84 组 1590 项）、Docs site 52469120146、Linux package 52469119564、iOS App 52469119538（simulator 作业 19 个步骤）、macOS bundle 52469119651（bundle 作业 15 个步骤）；macOS native 未触发。

**C-R01：检查与启用之间的修订竞态（Host，契约 20）。** `PUT /api/configs/default` 增加 `reviewed`（检查结果中的 `files`）：Host 在配置目录的写锁内取得这个 bundle 现在读取的文件快照（`files.snapshot`），与 `reviewed` 逐项比较（两边的文件都算，检查之后新增引用的文件也算），一致才在锁内设为默认；任何不同都拒绝（`configuration_changed`，409，`details.files` 列出变化的文件），默认配置不变。所有配置写入（原文写入、Setup 保存）都持有同一把锁，所以比较与设为默认之间不会插入写入。不给出 `reviewed` 时保持 CLI 直接选择默认配置的语义。App 启用时总是带上检查时的修订，收到 `configuration_changed` 则清除保存的检查结果，要求重新检查；客户端不再自己比较（去掉了 `changedSince`）。
- Host 回归：检查之后另一个客户端保存 bundle，带检查时的修订启用被拒绝、默认不变；少列一个文件同样被拒；空的或空值的 `reviewed` 为 400；重新检查后启用成功；不带修订时照旧设为默认。另一项：持有配置锁时，启用会等待，锁释放后才比较并提交。
- 真实 Host 集成：检查通过后由本地入口保存 bundle，`BundleSetup.enable()` 被 Host 拒绝（changed），默认仍是 home；重新检查后启用成功。

**C-R02：设置记录的读写失败。**
- “没有记录”和“读取失败”分开：读取失败时页面说明“无法读取这次设置的进度”，提供“重新读取”，不生成新的设置 ID、不写入，也不接管任何请求（它已发出的检查仍按原 ID 归属）；可读之后按原 ID 接管原检查。
- 保存失败传给调用方：`#save`、`#change` 返回是否已保存，失败时页面显示“这台设备无法保存这次设置的进度，依赖它的这一步没有执行”，依赖它的步骤都不执行：新设置未保存时不发出检查；阶段未保存时不发出检查；检查通过的结果未保存时不释放原请求（显示“无法保存这次检查的结果”，再试一次会重新接管同一请求并保存，不会再次检查）；启用意图未保存时不发出启用。改变阶段时先读取当前记录，读取失败则不写入。
- 编辑页和凭据页不再自己写设置记录：它们以 `from=settings` 或 `from=credentials` 回到流程页，由流程控制器越过已完成的那一步（只向前），保存失败由它显示；去掉了存储层的 `advance`。
- 停止跟踪：先保存 `stopped`（结果未知）与清除的检查结果，成功后才释放原请求；保存失败时原请求保留、仍显示“结果未知”；保存成功而释放失败时（本机记录写入失败），原请求在重新进入时仍被接管并先显示，可以再次停止；“开始新的检查”只在没有未释放的原请求时才清除未知结论并发出新请求。

**C-R03：启用结果未知的恢复。** 设置记录增加 `enabling`：发出启用之前先保存 `asked`，答复丢失时保存 `unknown`。重新进入（跨页面、跨 App 重启）时，只要记录中有 `enabling`，先只读 Host 当前的默认配置：是这个配置则视为已启用、进入重启或启动；是其他配置（或没有）则显示“`<名称>` 尚未启用：上次启用的请求没有得到确认，Host 现在的默认配置是 …”，由本人选择“设为默认”（带检查时的修订，安全）或“保留当前默认”（清除未知标记）；读取失败则保持“结果未知”，只提供查询状态。不会退回普通的“检查通过／启用”页面，也不会自动再发启用。

**与设计对齐。**
- MCheck → MChecked：检查通过后不再自动启用，统一显示“`<名称>` 检查通过”，选择“启用 `<名称>`”或“保留当前默认配置”；检查刚结束和重新进入都一样。保留当前默认时设置仍保留在“检查并启用”这一步，之后可以再启用。
- 依据：一个只读的子 agent 按节点 ID 逐字整理了设计 agent 本轮修订后的原件（证据 `design/setup-frames-update.md`，读取期间设计 agent 仍在修改，最后两次快照一致）。原件新增 BFlows、BSteps、BCheckFailed、BSummary、BRefused、BChanged、BEnd、BStopped、BRead、BReadFail、BNew、BStorage、BStoreFail、BNoDefault、BEnablePending、BEnableReadFail、RReading、RUnread、RReady、HStopping、HReturn、KWait，并改写了 B0、BCheck、BUnknown、MChecked、BDefault、RConfirm、ROk、KPending 等。原件中的 “C04–C07” 指上一轮复审的第 4–7 项（凭据旧确认作废、重启期间拒收新任务、启动前环境核对、仅创建），已在 950460a5 实现并关闭，不是 2026-11-29 日志里的工程合同编号。
- 流程页按原件重写：步骤列表（已完成、当前步骤与动作、重启“需要时再进行”、启动“稍后确认”，附说明），检查中、等待检查结果、检查未通过（查看设置／重新检查）、仅保留摘要、检查没有开始、检查后已有修改（重新检查／查看设置）、检查结果未知（停止跟踪）、尚未停止跟踪（保存停止失败时）、已停止跟踪（重新核对）→ 正在核对已保存的设置 → 开始新的检查吗？（开始新的检查／暂不检查，回到已停止跟踪）或无法核对设置（重新读取）；控制器新增 `readAgain()`、`notNow()`，新检查只在重新读取成功、且没有未释放的原请求时才发出。
- 启用：MChecked（启用／保持默认不变）；BDefault（设为默认／保留原默认配置）与 BNoDefault（重试启用／继续设置）按是否原有默认配置区分；启用结果未知先显示 BEnablePending（核对状态），读到其他默认配置、没有默认配置或读取失败都显示 BEnableReadFail，只能重新核对或稍后查看，不提供启用或保留，也不再自动发出启用（`keepDefault` 在启用未知时不清除未知标记）。
- 启用之后：正在确认启动条件、无法确认运行环境（重新读取）、需要重启、可以启动了（查看启动设置）。
- 本机记录：无法读取设置进度（重新读取／稍后查看），从不新建。
- 其他设备遇到 `host_stopping`：流程页显示“请求未受理”（重新连接），重新连接后显示“已连接……”（查看请求，即由本人重新确认）；编辑页、原文、凭据、Avatar 启停与重启页的拒绝说明改为同一句话（正在停止或重启，没有开始执行，重新连接同一台 Host 后再核对确认，不会自动重发）。
- 凭据等待范围：同一 Host 的凭据写入仍串行；待确认、结果未知与保存中的页面按 KPending／KWait 说明“这台 Host 上的其他凭据修改都需等待此请求结束”，并说明原因（同一台 Host 上的密钥依次写入）。
- 重启页：确认页改为“请先结束通话。恢复后继续原来的设置步骤。启动 Avatar 需另行确认。”；从设置发起的重启就绪后仍显示“继续设置”。
- 仍与原件不同的地方（交设计 agent，证据 `design/differences.md`）：Setup 首页直接列出进行中的设置（原件为单独的 BFlows 页，首页对应行被隐藏且只有英文）；步骤列表保留“停止这次设置”（原件没有）；从设置发起的重启就绪时显示“继续设置”（原件保留“查看启动”）；启用未知且读到其他默认配置时，按原件只能再次核对，没有其他出口；凭据等待写明原因；HStopping／HReturn 只在流程页按原件实现，其他页面用一句话说明。原件自身的不一致（版本戳、§17 与 §06 仍写待实现、C25 与笔记仍写“正常成功直接启用”、04B 第 06 步与相邻画框矛盾、按钮与中英文措辞差异、原型死路等）一并列出。

**修复前失败的证据。**
- Host：两项新回归放到 950460a5 的源码上都失败（带 `reviewed` 启用被当作未知字段拒绝为 400；启用没有等待配置锁）。
- App：按 950460a5 的接口写的 5 个探针在原源码上失败，复现问题：C-R01，检查之后被另一个客户端保存的配置仍被启用；C-R02，读不到记录时写入了带新 ID 的设置；保存失败时仍发出检查；保存“结果未知”失败时原请求仍被释放；C-R03，启用答复丢失后重新进入，回到普通的“检查通过”页。这一轮的新测试在原源码上也全部失败（3 组 34 项中 24 项失败）。探针不进仓库，保存在证据目录。

**检查。**
- App：类型检查、lint、`pnpm protocol --check` 通过；单元与页面测试 84 组 1602 项通过（设置控制器 17 项，流程页 14 项，凭据页、Setup 首页等按新措辞更新）。
- 真实 Host 集成：`pnpm test:integration:record` 11 组 101 项通过，重新录制 13 个样本（协议 `384ab96d5a8e6f15`）；普通运行 11 组 101 项通过，样本哈希不变。`first-setup.integration` 覆盖检查通过后由另一个客户端保存、启用被 Host 拒绝、重新检查后才启用。
- Python：Agents、Host、Provider 的测试 1711 项通过（16:57）；运行前后 `git status --porcelain --ignored` 相同，环境之外 0 个 `.pyc`。
- 静态检查：ruff、format（1025 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `384ab96d5a8e6f15`、check_docs 108/0 都通过。文档站从克隆构建：站点测试 76 项通过，858 个地址，Host 指南、App 的 Hosts 与导航文档、Roadmap 中英两版都有新内容，alphaavatar-docs 无改动，克隆已删除。
- 变异检查 13 项全部拦下，源码按哈希还原：Host 2 项（不比较修订、在锁外比较），App 11 项（启用不带修订、读不到记录时新建、保存失败当作已保存、先释放后保存停止、启用答复丢失不保存、重新进入不先读默认配置、检查通过后自动启用、未释放原请求时开始新检查、未重新读取就开始新检查、启用意图未保存就发出、未确认的启用提供启用按钮）。B20、B21 第一次未拦下（现有用例没有断言这两条），补上断言后拦下；控制器加入重新读取之后 B20 又未拦下（重新读取的限制先挡住了），在测试中先重新读取、再在原请求未释放时开始新检查，重跑后拦下。
- 我自己的一个失误：C-R01 的 Host 测试用的 Host 环境为空，其中的 `config check` 子进程在源码树中写下了 549 个 `.pyc`（Python 全范围测试前后都是 549，测试本身没有新增）。已让这个测试的 Host 带上 `PYTHONDONTWRITEBYTECODE=1`，删除了这批文件（只删 15:30 之后生成的），重跑后为 0。

**LiveKit Cloud（已用真实账号运行：NOT USABLE AS TESTED）。**
- 调整：授权请求和换令牌请求都带上公布的资源（从 `/.well-known/oauth-protected-resource/mcp` 读取的 `https://api.livekit.cloud/mcp`），不再作为失败后补试的参数；不预设这个令牌等同于 Cloud API 的会话令牌，预检还记录 Cloud API 在没有令牌时的应答（realm 等），也不猜测其他 audience 或调用内部接口。
- 结局分别记录：success、authorization_failed、permission_insufficient、api_rejects_token、key_create_failed、key_unusable、not_verified；判断分为 USABLE、NOT USABLE AS TESTED（API 不接受令牌、key 不可用）与 NOT VERIFIED（授权失败、权限不足、参数、网络、中断或答复丢失），都不写成“OAuth 不支持”。
- 清理：创建前生成唯一测试标记（key 的描述），并把定位它所需的信息写入本机状态文件（权限 600，只在本机，不回传）；创建答复丢失时按标记逐页查找，从不重发，找不到则保留状态文件；删除与列出核对分别记录，删除答复丢失或删除后仍在列表中时再删一次；回读失败或程序中断时输出待清理对象与控制台收尾步骤，`cleanup` 命令重新登录后按标记删除并核对。刷新令牌与访问令牌分别吊销，并各自再试一次（刷新被拒、访问返回 401），记录实际结果。
- 验证包：`livekit/livekit-oauth-check.tar.gz`（SHA-256 `29ea785766f63b61e93196267d4e3888ab0677c7751094f1a3b938a2e16e3905`），含验证程序、自测、README（中文，准确命令）与 `SHA256SUMS`；自测在本机替身上跑通 14 种情况，解包后重新校验并自测通过。
- 开发机上对真实 LiveKit 只读预检：授权服务器元数据（PKCE S256、元数据文档方式、iss 参数、吊销接口）与公布的资源都正常；元数据文档地址返回 404（尚未发布），预检判定 NOT VERIFIED。
- 官网仓库：按用户的授权，先从克隆本地构建并运行，`/oauth/livekit-client.json` 直接返回 200、`application/json`、没有跳转，内容与文件一致（文件 SHA-256 `740b119b7305b820feda4902474270e6aacfabf7cbb2de7821829b3273908f4c`，也与验证程序内置的内容一致）；然后只提交这一个文件：`215e4f6ddad5bda40b684760d963416b5d9e96fd`（说明 “update”）。之后用户说“推送官网仓库”，推送到 main（`e8ebfa0..215e4f6`）；约一分钟后线上 `https://www.alphaavatar.ai/oauth/livekit-client.json` 直接返回 200、`application/json`、没有跳转，内容与文件逐字节一致。随后在开发机上运行验证程序的公开预检：`PREFLIGHT OK`（授权服务器元数据、公布的资源、元数据文档都符合）；Cloud API 在没有令牌时返回 401，`realm="public-api"`，没有给出资源元数据文档，因此 `/mcp` 资源的令牌能否用于 Cloud API 只能在真实授权中确定。

- 验证包第二版：用户在 Mac 上的 Claude 审查第一版后停在运行之前，指出两处疑点和一个次要问题，都成立，已修改。（A）创建 key 只认 200 且字段名为 `apiKey`、`secret`：其他 2xx 或字段不同会被当成“没建成”，删掉清理记录还报清理已确认。现在任何 2xx 都当作 key 可能已建，按标记查找，从不重发。（B）删除确认只靠假定的列表字段：结构不同就永远“找不到”，误报已删除。现在列表必须是文档写的结构（`items`、`pageInfo.nextCursor`、`hasMore`），游标重复也视为读不到；只有先在列表中见过这个 key、删除后不再出现、再删一次答复 NotFound，或者已知 key ID 时删除答复 NotFound 且完整列表中没有它的标记，才算确认；从未见到、ID 也不知道时保留清理记录，由控制台确认。（次要）Python 3.9 的读超时是 `socket.timeout`，原来没有接住，可能跳过吊销：现在按 `OSError` 接住，清理中任何异常都不影响吊销。另外只在浏览器没有自动打开时才打印授权地址，并提示不要转发。用户要求 Mac 升级到 Python 3.13（之后 Mac、iOS 的验证也用这个版本），README 改为 Homebrew 安装 `python@3.13`、命令都用 `python3.13`，程序本身仍兼容 3.9。自测增加到 18 种情况（另加 201 且字段不同、列表结构不符、游标不起作用、删除超时），在 Python 3.13 与 3.9 下都通过；新包 SHA-256 `31cc3ef341cc312da88f3e3626ee1960457cd318a3d1af7a2b531922e3e0c1c3`，解包后校验与自测通过，公开预检仍为 `PREFLIGHT OK`。第一版保存为 `livekit-oauth-check-v1.tar.gz`，不要再用。
- 验证包第三版：Mac 上的 Claude 复查第二版，四点都确认做到，另指出一个小疑点，成立：任何 HTTP 404 都被当作 NotFound，而删除地址不对时也是 404；在“按 ID 确认”这条路径上，若列表恰好不显示描述、删除地址又恰好不对，会误判为已删除。现在 NotFound 按文档要求 HTTP 404 且错误代码为 5；“按 ID 确认”还要求这次或上次运行中删除这个 key 曾返回 2xx（记在本机清理记录中）。另外，只在 key 出现在所选项目的列表中、服务器又拒绝它时才判为 key 不可用，列表中找不到时判为没有结论。自测增加到 20 种情况（另加“从未见到且删除地址不对”“删除不存在的 key 返回 200”，两者都以清理未确认结束，经 `cleanup` 收尾），在 Python 3.13 与 3.9 下都通过；新包 SHA-256 `8c58689defe2fe1118d8694b3a31f5df5e76ad84d1f3ac7192e67b341478096c`，解包后校验与自测通过，公开预检 `PREFLIGHT OK`。第二版保存为 `livekit-oauth-check-v2.tar.gz`，不要再用。
- Mac 上的 Claude 复查第三版无疑点，端口释放后自测与预检通过；它另指出自测的“删除超时”实际没有超时：自测把整个进程的 `time.sleep` 换成了空函数，替身服务器的延时也随之失效。程序本身的处理有效（它用一个慢答的本机服务器在 3.13 与 3.9 上单独验证过）。已改为只替换验证程序自己的 `time`，替身的延时保持真实，并断言第一次删除确实以 status 0 结束；替身向已断开的连接写迟到的答复时忽略断开。验证程序 `livekit_oauth_check.py` 未变（SHA-256 `810ce5f08acf4aef26e4802add08dbbd9280cfeffffcf555f3d5c1dbf97c7212`，与第三版相同），只有自测与它的输出变了；第四版包 SHA-256 `34b7c9bfb94d104da22f4c0d4d302b1a9b5bdd58871521e434a0cc6d527dd678`，在 3.13 与 3.9 下自测通过。
- Mac 上的 8765 端口被一个 Remote - SSH 窗口的 VS Code 占用：我在开发机上运行自测时程序短暂监听开发机的 8765，VS Code 自动把 Mac 本地的 8765 转发了过来。停止这个转发不影响任何东西；验证期间我不再在开发机上运行自测。
- 测试项目：用户问普通用户会不会想到新建测试项目。不会：只有这次工程验证需要（程序会真的新建、删除 key，所以建议不动正在用的项目）。正式流程应在授权后列出账号中可用的项目：只有一个就直接问是否使用，多个让用户选，没有项目时提供新建（LiveKit 的接口支持，新建者是管理员），没有管理权限、新建失败（免费项目数用完、首次需验证银行卡）时说明并给出出路。用户决定直接用现有的 Demo 项目 `alpha_avatar_demo` 验证。
- 真实运行（Mac，用户本人的账号，Homebrew Python 3.13.18，第三版包，验证程序 SHA-256 `810ce5f0…7c7212`，`--project alpha_avatar_demo`，单次）：**NOT USABLE AS TESTED（api_rejects_token）**。授权成功（state、iss 一致），换令牌 200（Bearer，3600 秒，scope `livekit offline_access`，有刷新令牌）；第一个 Cloud API 请求 `GET /v0/users/me` 返回 401、代码 16（未认证），程序在此停止：没有列出项目、没有创建 key、没有写清理记录（`cleanup_confirmed` 为 true）。刷新令牌吊销 200，之后刷新被拒（400 `invalid_grant`）；访问令牌吊销 200，之后 401，但它吊销前就已被拒，这个 401 不能单独证明吊销生效。用户在控制台确认该项目没有 `alphaavatar-oauth-check-` 开头的 key。
- 与 LiveKit 文档一致，不是参数或网络问题：Cloud API 的每个接口都以 `lk cloud auth` 取得的用户会话令牌认证；公布的 OAuth 资源 `https://api.livekit.cloud/mcp` 属于给 AI 助手用的 MCP 服务器，文档写明它不返回 API key 的 secret。所以按公布的方式、在用户定的范围内（不用 lk CLI 或内部协议），App 无法通过登录取得项目的 key 和 secret；这不等于 LiveKit 不支持 OAuth，LiveKit 公布可用于 Cloud API 的授权方式后再验证。按约定 App 保留手动填写。
- Mac 上的 Claude 写给 reviewer 的报告（证据 `livekit/run/mac-report.md`）结论与结果文件一致，准确区分了吊销后的 401；两处不够精确：结果文件除状态码、错误码和是否外，还有公开的客户端地址、资源、scope、realm、回调地址与耗时（都不含秘密）；没有引用上面的文档依据。
- lk CLI 路线（只读文档，未运行，证据 `livekit/run/lk-cli-docs.md`）：用户问改用 `lk cloud auth` 登录、`lk app env --write` 写入 key 会不会简单。对用户可以和原设想的登录一样简单：Host 在无终端时运行 `lk cloud auth`，它打印登录链接并等待，App 在手机或 Mac 的浏览器中打开，确认后 Host 用 `lk project list --json` 列出项目让用户选，用 `lk project key create --description … --project … --json` 新建 key（文档写明 secret 只打印一次），存入 Host 的凭据，最后 `lk cloud auth --revoke`。`lk app env --write` 不合适：它面向开发者的应用目录，写 `.env.local`、按 `.env.example` 询问其他变量，并可能沿用已有的 key。风险：文档没有把 CLI 的输出和参数作为给其他程序用的稳定接口（大版本升级前提示迁移），需要固定版本并在每次升级时重新验证；每种 Host 都要带上 `lk`（macOS 应用、Linux 安装包；架构与许可证在这些页面上没写）；登录得到的是整个账号的 30 天会话，存在 CLI 配置文件中，要放进临时目录并用完即吊销（文档说已取得的短期令牌在吊销后仍有效到过期）；`key create --json` 是否含 secret 未写明，需实测；新建后中断时 secret 丢失，key 只能按描述找到并删除。这超出用户先前定的范围，是否验证由用户决定；我的建议是先做一个与这次同样方式的验证包，手动填写无论如何保留。
- 用户另问在 Mac 上配好 Host 后用手机连接是否要重新配置：不需要，配置包、默认配置和凭据（含 LiveKit）都在 Host 上，手机只需经邀请配对一次并由 Mac 批准；设备自己的凭据和已保存的 Host 按设备保存。进行中设置的步骤进度只保存在发起它的设备上（现有设计），手机上看不到；是否改为保存在 Host 上，留给用户决定（这套流程尚未在真机上验证）。
- Roadmap、设计交接与其他文档按用户要求暂未更新，等用户审阅这一结论后再改。

**剩余边界。** 没有桌面与真机核验；LiveKit 按公布的 OAuth 不可用（App 手动填写），lk CLI 路线是否验证待用户决定，Roadmap 与设计交接待用户审阅后更新；进行中设置的进度是否随 Host 保存待用户决定；升级与 Doctor 单元未开始；主仓库本轮未提交，提交后的 CI 按新 SHA 记录。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-30-review-950460a5/`（README 逐项说明）。

### 19.22 1bae6f9d 复审：启用长期未确认的出口、host_stopping 后的重连与复核、已启用但进度未保存、非法名称，与设计对齐，LiveKit CLI 验证包（2026-12-29）

**来由。** 用户把 §19.21 提交为 1bae6f9d，基于它复审（契约 20，协议 `384ab96d5a8e6f15`）：C-R01、C-R02 的原复现、检查后独立确认启用、设计 D-R01 已确认修复；要求修复两项 P2（启用长期未确认没有恢复出口；host_stopping 后跳过实际重连与复核）、两处实现问题（启用成功但下一阶段保存失败；非法配置名称退化为 500），统一五项产品行为并交设计同步原件，进度仍保存在本设备（跨设备续接另立需求）；同意增加一次限定范围的 LiveKit CLI 可行性验证，先完成验证包，不接入产品。同步中英文 Roadmap、日志和设计交接；主仓库停在 review，不做桌面或真机核验。

**1bae6f9d 的 CI（按完整 SHA）。** Quality 52500775814（Python 只选到 `avatar-host/tests`，1526 项；App 84 组 1602 项）、Docs site 52500776210、Linux package 52500775764、iOS App 52500775763（simulator 作业 19 个步骤）都在第 1 次通过；macOS bundle 52500775758 未执行：作业没有拿到 macOS runner（“The job was not acquired by Runner of type hosted even after multiple attempts”），15 分钟后取消，结论记为 failure，没有重跑；macOS native 未触发。

**非法配置名称（Host）。** 探针把四个非法名称（`../x`、`a b`、`-x`、300 个字符）送给每个带配置名称的接口：只有 `PUT /api/configs/default` 返回 500（`internal`），带不带 `reviewed` 都一样，原因是 `files.set_default` 在错误映射之外核对名称。现在名称不合规则时先拒绝为 `invalid_name`（400），默认配置不变；契约在这个接口的错误中声明 `invalid_name`（结构变化，协议变为 `55a4aec27c5207ed`，`SEMANTIC_REVISION` 仍为 20）。其他接口原本就返回 `invalid_name` 或 `invalid_request`。回归：四个名称、带或不带 `reviewed`，都是 400 且默认配置不变；在原 `files.py` 上 4 项失败。

**P2：启用长期未确认的出口（按设计 A 系列）。** 复现：启用意图写入后、请求发出前关闭 App，重开后默认配置仍是其他配置，只能反复核对或离开。现在（控制器 `bundle-setup.ts`，页面 `BundleSetupScreen.tsx`）：
- 读取中是 BEnablePending（核对状态／稍后查看）；读到其他默认或没有默认是 BEnableReadFail，说明这不能证明请求失败（重新核对／停止跟踪）；读取失败是 AUnavailable（重新读取／停止跟踪）。
- 停止跟踪先确认（AEnd：不会取消或重发，结果仍记为未知）；先保存 `enabling: "stopped"`，保存失败是 AStopFail（重试保存），记录保持 `asked`／`unknown`。
- 停止之后先读取 Host（AStopped → ARead；读取失败 AReadFail），离开再进入仍从这里开始，不自动读取。读到这个配置是默认（AActive：说明现状，不说明上次请求如何结束），由本人选择继续设置；读到其他默认（ACurrent）可以保留当前默认（设置保留，之后再启用），或经 AConfirm 确认后发出新的启用，仍带检查时的修订，由 Host 核对。新的启用被拒绝（修订变化、host_stopping、其他已知失败）时恢复原来的“停止跟踪、结果未知”，不把它说成原请求失败；新的检查也保留这一记录。从不自动重发。

**P2：host_stopping 后的重连与复核。** 原来按下重新连接后，凭旧的 reachable 立即显示“已确认是同一台 Host”，复核按钮直接调用 `onCheck`。现在由 `services/hosts/host/connection/reconnect.ts` 判断：只算在按下之后结束的那次核验；按下时已有核验在进行，那次的结果跳过，等下一次；连到 Host 且身份重新核验为已保存的那台，才算已重连（HReturn）；没连上或身份不符是 HReconnectFail；等待中（HConnecting）可以返回。`services/react.tsx` 的 `useReconnect` 按被拒绝的请求分别记住，换了请求就重新开始。复核按钮回到各自确认的地方：检查回到步骤页（BSteps，由本人再检查），启用回到选择（MChecked，或停止跟踪后的选择），新建回到名称表单，编辑页和原文页回到草稿，密钥回到密钥页，修复页回到配置列表，重启回到确认页并重新读取是否需要重启，Avatar 启动先重新读取运行环境；Avatar 页面上的启动／停止回到各自的确认页。同一套页面（`screens/settings/hosts/host/stopped.tsx`，文字在 `stopping` 组）用于设置、编辑、原文、凭据、修复、Avatar 启停和重启，原来各页的一句话说明已去掉。

**启用成功但下一阶段保存失败。** 原来状态停在 `enabled`，记录仍在检查阶段，页面落到 MChecked，又提供启用按钮。现在保持“已确认启用”（ASaveFail：重试保存／核对现状），核对只读（ARecover；读取失败 ARecoverFail）：读到这个配置是默认就保存进度、进入重启；默认已被改为其他配置时说明并保留现状（AChanged：保留当前默认／重新读取），从不改回，也不再提供启用。App 重启后记录只剩 `asked` 时，按原来的规则先只读核对。

**统一的产品行为。**
- Setup 首页直接列出本设备进行中的设置（“本机进行中的设置”，每行“<名称> · 继续设置”）。
- “保持默认不变”后设置保留在检查与启用这一步，之后可以再启用。
- “停止这次设置”只在步骤页提供，先确认（BDrop）：只结束本机引导，已保存的配置、凭据和 Host 的默认配置不变，不取消任何请求，其他设备不受影响；只在没有自己持有的检查、没有跟踪中的启用时提供（`canFinish`）；无法保存时是 BDropFail（继续设置／再次尝试停止）。步骤页在检查阶段只有“检查设置”和“停止这次设置”，按原件去掉了此前多出的“凭据”“选择功能”。
- 从设置发起的重启就绪后用“继续设置”回到原来的步骤，启动仍须满足条件并单独确认（原件 ROk 已同步）。
- 其他页面遇到 host_stopping：如上，一律经新的核验后回原页复核。

**与设计对齐。** 一个只读子 agent 在设计 agent 本轮修订后按节点 ID 逐字整理了原件（11:17 到 11:46 UTC 的五次快照一致，证据 `design/frames-after-1bae6f9d.md`）。原件新增 AUnavailable、AEnd、AStopFail、AStopped、ARead、AReadFail、AActive、ACurrent、AConfirm、ASaveFail、ARecover、ARecoverFail、AChanged、BDrop、BDropFail、HConnecting、HReconnectFail，改写了 BEnablePending、BEnableReadFail、HReturn、MChecked、BSteps、BFlows、ROk，LiveKit 的 L0 等改为手动填写，笔记加盖 `1bae6f9d · 契约 20 / 384ab96d5a8e6f15`，Review paths 8–13 写明 C-N01–C-N04 与 D-N01。我先按需求写了一版文字，原件到位后全部改为原件的中英文文字和按钮顺序（停止跟踪先确认、停止后先读取、停止设置的“继续设置”在前）。

**交设计 agent（原件仍与 App 不同，或原件自身不一致）。**
- Setup 首页的进行中行仍隐藏、只有英文（ZH 实例里没有这一行）；App 已直接显示，原件笔记也写直接列出。
- host_stopping 只画了“检查 Studio”一种；App 按页面填写请求名称（保存 alpha、为 alpha 安装、保存原文、修改密钥、检查配置、启动／停止 Avatar、重启 Host、启用／新建 <名称>）和“保留的内容”“下一步”，需要原件补画各页的版本或确认这一写法。HReturn 的第二个按钮在设置页面用“返回设置”，其他页面用“稍后查看”。
- 安装被拒绝后的复核：原件笔记说回到安装计划，App 回到编辑页的草稿（由本人再发起安装、看到计划）。
- 凭据等待的原因（同一台 Host 上的密钥依次写入）仍只在笔记中。
- 原件自身：Setup 笔记、实现入口和 Design Review 画框仍写 fb986d87 · 契约 18，索引画框仍是 292/146；04B 第 06 步与相邻画框仍不一致；“保持默认不变／保留当前默认／保留原默认配置”三种中文说法并存；06D 320 · 200% 的中文 BSteps 按钮仍是英文“[Check settings]”；AStopped 的英文用了直撇号。

**修复前失败的证据。**
- Host：探针结果（只有设为默认返回 500）与新回归在原 `files.py` 上 4 项失败。
- App：本轮新增和改写的测试放到 1bae6f9d 的源码上 18 项失败（同一筛选选中的另外 6 项是本轮没有改动的旧测试，照常通过），修复后 24 项通过；按 1bae6f9d 的接口写的 4 个探针在原源码上都失败：没有停止跟踪的出口；按下重新连接后凭旧状态显示“已确认是同一台 Host”；复核时直接再次发出检查；已启用但进度未保存时仍提供启用。改写的凭据页测试在原源码上也失败。探针不进仓库。

**检查。**
- App：类型检查、lint、`pnpm protocol --check` 通过；单元与页面测试 84 组 1617 项通过（设置控制器 23 项，设置页面 19 项，Avatar、凭据、编辑、原文、修复、重启各加 host_stopping 用例，Setup 首页按新文字更新）。
- 真实 Host 集成：协议变化后 `pnpm test:integration:record` 11 组 101 项通过，重新录制 13 个样本（协议 `55a4aec27c5207ed`）；普通运行 11 组 101 项通过，样本哈希不变。
- 静态检查：ruff、format（1025 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `55a4aec27c5207ed`、check_docs 108/0 都通过。文档站从克隆构建：76 项测试通过，858 个地址，Roadmap 中英两版有新内容，alphaavatar-docs 无改动，克隆已删除。
- 变异检查 20 项全部拦下，源码按哈希还原：Host 1 项（名称在错误映射之外核对）；重连 5 项（旧结果当作新核验、按下时进行中的核验算数、连到但身份未核验也算、复核时重发检查、复核按钮直接检查）；启用 9 项（未保存先停止、停止不先确认、停止后读到本配置自动启用、未读取就给出选择、新启用被拒绝丢掉原来的未知、保存失败当作已保存、已启用仍给出启用按钮、默认已变时改回、保留现状不保存）；停止设置 3 项（跟踪中也允许、不确认、保存失败不说明）；其他页面 2 项（编辑页复核时直接保存、启动复核时直接确认）。C3 第一次没有拦下（没有“连到但身份是另一台”的用例），补上后拦下。
- Python：Agents、Host、Provider 的测试 1715 项通过（17:05）；运行前后 `git status --porcelain --ignored` 中被忽略的文件相同（差别只是运行期间我写的文档），环境之外 0 个 `.pyc`。格式化新测试的参数行之后，Host 的三组相关测试重跑通过。

**我自己的一个失误。** 非法名称探针用了 `channels` 夹具（Host 的环境为空），探针调用 `/api/configs/check` 时，`config check` 子进程在源码树中写下 549 个 `.pyc`（与上一轮同一原因）。它们全部生成于探针运行的同一分钟（18:52），142 个缓存目录里没有别的文件；已逐一删除这些文件和变空的目录，复查为 0，`git status --porcelain --ignored` 与开始时相同。探针已删除，不进仓库。

**LiveKit。**
- OAuth 结论按用户的说法记为“本次公开 OAuth 路线测试不可用”，当前仍手动填写（Roadmap 中英两版）；官网元数据已发布，CLI 验证不需要重新发布。OpenRouter、OpenAI 的登录继续延期（Roadmap 原句不变）。
- CLI 可行性验证包第一版 `livekit-cli-check.tar.gz`（SHA-256 `2c8cd43b1d0c0842128fa7922e31947068a57ac8c48f2f14d2ffbec504081870`）：`livekit_cli_check.py`（`preflight`／`run`／`cleanup`，Python 3.13 标准库）、自测、Linux 隔离追踪脚本、README（中文，准确命令）、`SHA256SUMS`。依据 v3.0.2 的源码（commit `b4fd651a`）：
  - 只接受 v3.0.2 发布包里的 `lk`（三个构建的二进制 SHA-256 写在程序中），并核对它报告的版本；其他构建拒绝（`--allow-sha256` 可指定，结果记为非固定版本）。
  - `lk` 用 `os.UserHomeDir`（即 `$HOME`）定位 `~/.livekit/cli-config.yaml`；每条命令都在新的临时主目录（权限 700）中运行，环境只有 HOME、PATH、TMPDIR、XDG 目录、LANG、NO_COLOR、LK_NO_SKILLS_PROMPT，不传任何 `LIVEKIT_*`，没有终端；真实 `~/.livekit` 前后做哈希，结果写明是否不变。用 strace 追踪真实的 `lk` v3.0.2（linux_amd64）四条不登录的命令，都只访问它自己的临时主目录和系统目录，四份记录里没有一处真实主目录的路径；它还会在主目录中查找各编程助手的目录（`.claude`、`.codex` 等），隔离后只看到空的临时主目录。
  - 没有终端时 `lk cloud auth` 打印登录链接、自己打开浏览器并等待；程序读取它的输出但不打印链接（加 `--show-link` 才打印，并提示不要转发）。会话令牌按 LiveKit API 页面的读法从临时配置中读出，只在内存中，用来在退出后确认 Cloud API 是否拒绝它。
  - 先 `lk project list --json` 找到唯一同名项目，之后每条命令都用项目 ID 绑定；创建前把唯一标记写入本机状态文件；`lk project key create --json` 只发一次，要求 key 和 secret 都非空；只有 LiveKit 明确拒绝（权限、无效请求、未找到、未登录）且列表中没有标记才算未创建，其他情况一律按标记查找，从不重建。
  - 新 key 必须出现在列表中且是新的；程序自己用新 secret 签出短期令牌（HS256，只能列出房间），项目服务器 ListRooms 接受，用错误 secret 签出的令牌被拒绝，才算可用。
  - 收尾分别记录：删除（`--yes`）、删除确认（先列出过、删除后不在；或删除成功、再次删除答复未找到、列表中没有）、删除后服务器是否拒绝这把 key（secret 只保留到这一步）、`lk cloud auth --revoke`、之后 Cloud API 是否拒绝会话令牌。退出登录不使 CLI 已取得的短期令牌立即失效，也不删除 key，结果按此表述。会话无法吊销时保留临时主目录供 `cleanup` 再试，否则删除；收尾未确认时退出码 3，并给出 `cleanup` 与控制台步骤。
  - 自测（本机替身 `lk` 与 LiveKit 接口替身，不连接 LiveKit）：可用、登录失败、权限不足、创建失败、答复丢失但列出、答复不是 JSON、没有 secret、服务器拒绝、服务器什么都接受（对照不区分）、答复丢失且一直未列出、删除失败、吊销失败，后三种再经 `cleanup` 收尾；预检；拒绝开始（非固定版本、版本不对、遗留状态文件）；等待登录时中断。每种情况都核对：你的 CLI 配置不变且 `lk` 从未在你的主目录中运行、没有 `LIVEKIT_*` 传给它、输出与结果中没有任何 secret、会话令牌、登录令牌、key ID、项目 ID、服务器地址或邮箱。在 Python 3.13 下全部通过（约 3 分钟）；解包后校验、自测与用真实 `lk` 的预检（Cloud API 无令牌返回 401）都通过。
  - Mac 单机通过只证明第一阶段可行；正式采用前还要验证远程 Host 发起、另一台设备浏览器确认、回到 App 的完整路径。手动填写继续保留。
  - 验证包第二版：Mac 上的 Claude 审查第一版时确认了 7 点，另指出一个疑点，成立：创建失败时按错误文字里的关键词（permission、invalid、400、401、404 等）判断“LiveKit 明确拒绝”，范围太宽；例如网关返回错误页时 lk 报 “invalid character '<' …”，若此时 key 已建好但列表还没显示，程序会删掉状态文件并报收尾已确认，key 留在项目里。按 v3.0.2 的源码，lk 自己措辞的拒绝只有两种（403：“your account doesn't have access to this project or action”；401：“… to sign in again”），其他失败只是转述 LiveKit 或网络的原话。现在只有这两种拒绝、并且隔 3 秒共列出 4 次都没有测试标记，才认定没有建成；其他失败一律按未知处理，按标记查找，找到就删除，始终找不到就保留状态文件、以退出码 3 结束，由控制台确认（“key_create_failed”这一结局因此去掉）。另外两条加固建议也已采纳：`cleanup` 只使用或删除程序自己在系统临时目录中建的、属于当前用户、权限 700、含 CLI 配置的临时主目录，其他路径一律不用也不删；收尾提示中的 lk 路径改为相对路径，不再显示用户名。自测改为 18 种运行情况（新增“错误页且 key 已建好”“LiveKit 自己措辞的拒绝”“创建时登录被拒”“状态文件指向非本程序建的目录”），在 Python 3.13 下全部通过（约 4 分钟）；隔离追踪重跑仍只访问自己的临时主目录和系统目录；第二版包 SHA-256 `4a8c9c32bae3ab9e9bc7eccfd50fc04cef66d527e739a9ee89f2aacc0f2769c6`，解包后校验、预检与自测通过。第一版保存为 `livekit-cli-check-v1.tar.gz`，不要再用。Mac 上的 Claude 另说明的一点保持不变：运行要求 CLI 的会话令牌能通过 `/v0/users/me`（这是 LiveKit API 页面写明的用法，用来在退出后对比），不通过时在创建任何东西之前以 NOT VERIFIED 结束，这是验证程序的设计，不是对 CLI 路线的结论。
  - Mac 上的实际运行（第二版包，用户的 Mac，arm64）：Mac 上的 Claude 核对了包内 6 个文件、lk 发布包和 `lk` 的哈希，复查了第二版的四项修改，并在 lk 二进制中找到 REFUSED 两句的原文；预检通过（Cloud API 无令牌返回 401，本机没有 CLI 配置）。正式运行由用户在“终端”中输入 `run --lk ./lk --project alpha_avatar_demo`：VS Code 面板里以 `!` 开头的输入不会执行命令，所以没有用 `!`。登录页由 lk 打开，全程约 18.5 秒，结果是 `USABLE (success)`，收尾全部确认。结果文件逐步记录如下：
    - 登录后 Cloud API 接受会话（200）；3 个项目中只有一个叫 alpha_avatar_demo，且有服务器地址；创建前项目里有 1 把 key。
    - 创建只发了一次，答复中 key 和 secret 都非空；之后列表有 2 把，新 key 在列表中且是新的。
    - 项目服务器接受新 secret 签出的令牌（200，等了 1.3 秒），拒绝错误 secret 签出的令牌（401）。
    - 删除后列表回到 1 把，删除得到确认（先列出过，删除后不在）；服务器对这把 key 返回 401。
    - 吊销会话后 Cloud API 拒绝会话令牌（401）；临时主目录已删除；本机自己的 CLI 配置不存在，前后不变。

    状态文件已由程序删除，`~/.livekit` 不存在；用户在控制台确认 alpha_avatar_demo 没有新增 key，也没有描述以 `alphaavatar-cli-check-` 开头的 key。终端没有显示退出码，按程序逻辑应为 0。结论：在这个账号的 alpha_avatar_demo 项目上，lk v3.0.2 登录后建出可用 key 的路线在 Mac 单机可行，即第一阶段。这不是对 LiveKit 的一般结论；退出登录后，lk 已取得的短期令牌在过期前可能仍有效，程序没有逐一检查；退出登录不删除 key，测试 key 是单独删除并确认的。正式采用前还要验证远程 Host 发起、另一台设备浏览器确认、回到 App 的完整路径，App 仍手动填写（Roadmap 中英两版已改为“已在 Mac 上实际运行并通过”）。证据见 `livekit/mac-run-v2/`。
  - 验证包第三版，修正 Mac 上的 Claude 指出的问题。这些修改都不在上面已经跑通的成功路径上：
    - 自测在 macOS 上有 1 项失败（`refused_in_its_own_words: the console step printed`）。自测目录在 `/var/folders/…` 下，macOS 的 `/var` 是指向 `/private/var` 的链接：子进程的当前目录是解析后的路径，`--lk` 不是，于是收尾提示把 lk 显示成完整路径。现在比较前先解析 lk 所在目录和当前目录的链接。自测也让部分情况在经链接到达的目录中运行，Linux 上同样复现了这个问题。指定没有链接的输出目录后，第二版自测在 Mac 上全部通过。
    - 明确拒绝之后，原来只要求最后一次列表可读，前几次读不到也会删除状态文件。现在 4 次都必须读到列表且没有标记，否则按未知处理。
    - 明确拒绝（或在建 key 之前就结束）之后若退出登录失败，状态文件里只剩临时主目录；`cleanup` 退出登录后不删除这个文件，只写回 `home=None`，于是 `run` 一直拒绝开始，`cleanup` 每次还要重新登录。现在 `cleanup` 只在还有 key 要删除时才重新登录；没有 key 要删除时，只用保留的临时主目录退出登录，退出后删除状态文件。
    - 同类问题还有一处，也一并修正：`cleanup` 确认删除 key 后若退出登录失败，原来没有记下删除已确认，下一次 `cleanup` 会再删一次，得到“未找到”而判为未确认。现在一确认就记下 `key_gone`。
    - 收尾未确认时一律打印 `cleanup` 命令；原来只有 key 未确认时才打印。
    - LiveKit 用其他措辞拒绝创建时，按未知处理、以退出码 3 结束、由控制台确认：这是有意的保守处理，不改。
    - 自测增加 3 种运行情况：明确拒绝但前 3 次列表读不到、明确拒绝后退出登录失败、收尾删除了 key 但退出登录失败。共 17 种运行情况及其后续收尾，另有预检、3 种拒绝开始、非本程序建的目录、中断。
    - 这份新自测在第二版程序上失败 15 项，正好对应上面几处：经链接的路径、前几次列表读不到仍删除状态文件、只剩会话时状态文件不删除、确认删除后再删一次，以及只剩会话时不打印收尾命令。在第三版上全部通过（Python 3.13，约 257 秒）。
    - 隔离追踪重跑，结果与第二版相同。
    - 包 SHA-256 `72cf995dff14b87b495ac434286c8bb4a483a8a0de00d1eaaefd5bb75cba6d90`；解包后校验通过，用真实 `lk` 的预检通过。
    - Mac 上实际运行的第二版保存为 `livekit-cli-check-v2.tar.gz`，差异见 `livekit/v2-to-v3.diff`。
  - 第三版在 Mac 上的自测与预检：Mac 上的 Claude 核对了包和包内 6 个文件的哈希（与 `SHA256SUMS` 一致），`lk` 仍是固定的那一份；复查了 a、b、d 与新增的一处，没有疑点。自测不带参数运行，测试目录在 `/var/folders` 下，与 `selftest.log` 逐行一致，没有失败项，退出码 0；预检 `PREFLIGHT OK`，退出码 0。前后都没有 `~/.livekit`，也没有状态文件。没有运行 `run`，也没有登录：第三版只改了失败与收尾路径，第二版已跑通的成功路径不需要重跑。
  - 它另记了一处不阻塞的小问题，我核对源码属实，记下但不改：状态文件里保留的临时主目录如果已经认不出来（例如 macOS 定期清理了临时目录），而 key 已确认删除，`cleanup` 就不退出登录，结果记为 `session: null`、`cleanup_confirmed: true`，没有说明“原本有一个保留的主目录，但没认出来”。安全上没有影响：令牌只在那个目录里，目录不在，令牌也就不在，会话 30 天后自动过期。如需在结果中加一步记录“保留的主目录是否被认出”，要出第四版，并在 Mac 上再跑一次自测。证据见 `livekit/mac-selftest-v3/`。
- 官网的 OAuth 客户端元数据文档已删除（2026-12-30，用户同意删除并推送）。这份文档只为公开 OAuth 路线服务，而这条路线测试不可用；App 手动填写，CLI 验证也不用它，官网仓库里没有其他文件引用它。它还在的话，任何人都能用这个客户端 ID 发起授权，让 LiveKit 的确认页显示“AlphaAvatar”，所以删除。
  - 删除前，当时那次实测取得的令牌已全部吊销：刷新令牌吊销后再刷新返回 `invalid_grant`，访问令牌吊销后返回 401。
  - alphaavatar-web 提交 `799caf76c29de7cbab0d6ca04b0809affb6f1454`，只删除 `public/oauth/livekit-client.json`，已推送到 `main`，Vercel 状态为 success。
  - 线上地址删除前返回 200，推送约 50 秒后返回 404；首页和 `/demo` 仍返回 200。
  - Roadmap 中英两版的那一句改为“已从官网删除”。以后如果需要重新验证 OAuth，加回这一个文件即可。

**剩余边界。** 没有桌面与真机核验；LiveKit CLI 只验证了 Mac 单机第一阶段（第二版包实际运行，第三版在 Mac 上自测与预检通过），远程 Host 发起、另一台设备浏览器确认、回到 App 的完整路径没有验证；进行中设置的进度仍只保存在本设备（跨设备续接另立需求）；升级与 Doctor 单元未开始；主仓库本轮未提交，提交后的 CI 按新 SHA 记录。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-29-review-1bae6f9d/`（README 逐项说明）。

### 19.23 33f674ef 复审：启用成功后的去向、停止跟踪后重新检查、拒绝结果未能保存、重连按核验编号，LiveKit CLI 验证包第四版，LiveKit Cloud 登录接入 Setup（2026-12-30）

**来由。** 用户把 §19.22 提交为 33f674ef，基于它复审：修复四项 App 问题（P2 三项：启用成功后停在“已启用”不进入下一步；`enabling: stopped, checked: null` 没有重新检查的出口；已知拒绝未能保存时显示普通重试页；P3：把 `checkedAt` 当作检查完成，旧检查已发布身份、尚未读完状态时按下重连会提前判定）；CLI 验证包出第四版（区分无需、已确认、无法读取、未知，原子写入，恢复信息先于副作用保存，状态文件损坏不当作没有，加入修复前失败、修复后通过的离线故障回归）；实现完整的 LiveKit CLI 授权并接入 Setup（App 发起、所选 Host 运行、用户设备浏览器确认、回到 App 选项目、凭据保存到所选 Host、继续原 Setup），与设计 agent 按节点对齐，完成自动化与故障验证后给出真实授权步骤，停在 review。不做桌面核验，不请求桌面权限。

**33f674ef 的 CI（按完整 SHA）。** Quality 52562173661（Python 1530 项，App 84 组 1617 项）、Docs site 52562174387、Linux package 52562173336、macOS bundle 52562173513 都在第 1 次通过；iOS App 52562173512 未执行：没有拿到 runner，15 分钟后取消，结论记为 failure，没有重跑；macOS native 未触发。

**布局（用户决定）。** LiveKit 的登录作为会话后端的一部分，放在 `avatar-host/alphaavatar/host/service/sessions/livekit/cloud/`（`release.py` 固定版本与四个构建的哈希，`cli.py` 下载、核对与隔离运行，`session.py` 一次登录，`__init__.py` 的 `LiveKitCloud`）；管理服务的 `components/sign_in/` 只认通用契约（`configs/credentials/sign_in.py` 的 `SignInProvider`／`SignInSession`，数据类型在 `configs/schemas/sign_in.py`），由 `SessionPlugin.sign_ins()` 提供，管理服务、Agents、Core 里没有 LiveKit 的名字。`CredentialNeed` 移到 `avatar-agents/alphaavatar/agents/configs/schemas/credential_need.py`，`merged_needs` 移到 `configs/setup_marks.py`，`runtime/plugin` 不再导出它们，各插件与 Host 的引用一并迁移。`run/host` 不动；新增 `HostPaths.sign_in_dir`（`settings/host/sign-in/`），应用主目录布局中英两版已写明，CLI 缓存在 `cache/downloads/livekit-cli/<version>/`（`downloads/` 不再是预留目录）。

**I. 四项 App 问题。**
- 启用成功（含重试保存成功、停止跟踪后读到默认就是这个配置再继续）后，状态变为 `none`，进入重启或启动这一步；真实的保存失败仍停在“已启用”，只重新保存，从不重发启用。原来的单元测试和真实 Host 集成测试都按“停在 enabled”写，正是这个缺陷，已改为新的预期。
- `enabling: stopped, checked: null` 显示 ARecheck（检查设置／保持默认不变），保留上次启用的“结果未知”；检查通过后，必须明确发出新的启用。
- 已知拒绝未能保存显示 ARefuseSave（重试保存／稍后查看）；重试保存不发任何请求，保存成功后才提供检查、启用或保留默认。
- 重连按检查编号判断：`ConnectionView.checks {begun, ended:{number, from}}` 由监督器跨视图保留；只算按下之后开始、并且已经结束的检查，且身份在那次检查中核验（`identity.at >= ended.from`）。按下时正在进行的旧检查即使已经发布了身份，也不算数。

**II. CLI 验证包第四版。** 由一个 fork 完成；我核对了它的说明、源码要点（原子替换、`unreadable`、`--forget-session`）和证据。v4 包 SHA-256 `2cb43f7fc355cdc0cbd22827079f022075d922e73789f3040d9405d96f1ba0a7`。
- 收尾每项记为 not_needed、confirmed、pending、unreadable 或 unknown。认不出的临时主目录记为 unreadable，不再用新建的空目录顶替；`--forget-session` 是留有记录的出口。
- 状态文件整体原子替换：登录前先记下临时主目录，创建前先记下标记和项目；之后的写入失败不挡退出登录，并如实报告；读不出的状态文件不当作没有。
- 新的故障用例放在第三版程序上全部失败，在第四版上全部通过（Linux，约 262 秒）。用真实 lk v3.0.2 重做了隔离追踪，预检得到 401。
- 第四版只在 Linux 上自测过；在 Mac 上实际运行第四版之前，要先在 Mac 上跑一次自测。第二版在 Mac 上的通过只说明单机第一阶段；第三版在 Mac 上只做了自测与预检。
- fork 把源码放进了仓库的 `scripts/verification/livekit_cli/`；这类验证工具不进仓库，我核对哈希与包内一致后，把它移到证据目录 `livekit/source/`，仓库中没有引用它的地方。

**III. LiveKit Cloud 登录（已实现，自动化通过；真实远程流程未验证）。**
- Host：`credentials.sign_ins`（GET `/api/credentials/sign-in`：每种方式的服务名、要填写的变量、固定版本、是否可用及原因，以及先前的登录留下了什么）。`credentials.sign_in`（POST，`{method}`，带请求 ID，幂等，可取消）：先写恢复记录、建临时主目录（700），再登录；链接、账号、项目和当前已存的内容只在内存中，只给发起者读（`credentials.sign_in_step`）。项目只能选一次（`credentials.sign_in_choose`），确认与选择各有 15 分钟期限。创建前记下项目与描述 `AlphaAvatar Host · <操作 ID>`；key 只建一次；服务器、key、secret 在一次提交中写入已存凭据（`files.update_credentials`）。结束时：未保存的 key 删除；不知是否建成的 key 按描述查找，找到就删除，从不再建；临时登录退出，目录与记录删除，没清理完的保留，在 Host 启动时或按请求（`credentials.sign_in_cleanup`）再清理，只有本人在 `forget` 中列出才放弃。凭据修改一次只进行一项。secret 不进入操作记录、恢复记录、结果或日志（清理失败只记异常类型）。key 的类型是已登录账号的 API key（CLI 默认，不是服务账号）。`SEMANTIC_REVISION` 21，协议 `f7839eeab2bc8c86`。
- CLI：只用 v3.0.2 的四个官方构建，用 aiohttp 流式下载，边下载边算哈希，解包与核对放到线程中，不阻塞事件循环；每条命令都在登录自己的临时主目录中运行，环境只有隔离的几项，PATH 指向空目录，所以 Host 上不会打开浏览器，链接交给 App。
- App：凭据页按 Host 声明给出“也可以改为登录”分组；登录页（`setup/sign-in`）的控制器是 `credential-sign-in.ts`，页面按设计 C 系列逐页实现，中英文用原件文字。停止跟踪先保存“结果未知”，之后读取 Host 当前的凭据，确认新的操作后才重新开始；全程可以改为手动填写。
- 文档：`docs/cli/host(-zh).md` 新增“通过登录填写凭据”和三行 API，`docs/app/hosts(-zh).md` 增加登录页说明，`docs/layouts/application-home(-zh).md` 写明 `sign-in/` 与 `downloads/`，Roadmap 中英两版的 CFG-01 写明本轮状态。

**与设计对齐。** 一个只读子 agent 按节点逐字整理了 04E 的 43 个 C 系列编码，以及 ARecheck、ARefuseSave、MReview 和 07 的笔记（读取期间原件有改动，最后三次哈希一致，证据 `design/frames-livekit.md`）。页面文字全部改用原件；代码与设计的对应表、需要原件修订或确认的 10 点见 `design/handoff-33f674ef.md`，由用户转交设计 agent。要点：
- 没有 L0，入口是凭据页上的通用分组。
- 从 CStart 到 CLink 需要再按一次（浏览器只在用户手势中打开新页面）。
- CNone、CDenied 时 Host 已结束登录，所以没有“刷新”。
- CKey、CPartial、CRepair 不会出现（一次提交写入）。
- CUnused、CCleanup、CCleanWait、CKeyKeep 不采用：Host 自动删除本次新建、未保存的 key。
- 放弃先前登录的收尾没有画框。
- MReview 本轮未实现。
- key 类型待原件写明，并标为待验证。

**修复前失败的证据。** 用当前的测试在 33f674ef 的 App 源码上运行（`prefix.py` 换回源码，运行后按哈希复原），8 项失败：启用后停在 enabled、停止后没有重新检查的出口、拒绝未能保存时的重试不发请求、重连提前判定或忽略检查、`checks` 不存在。登录是新功能，没有修复前的版本。

**检查。**
- App：类型检查、lint、`pnpm protocol --check` 通过；单元与页面测试 86 组 1638 项通过（登录控制器 5 项，登录页 7 项，凭据页入口 1 项，Setup 页面与控制器的本轮用例）。
- 真实 Host 集成：协议变化后 `pnpm test:integration:record` 11 组 101 项通过，重新录制 14 个样本；普通运行 11 组 101 项通过，样本哈希不变；Host 的最后几处改动之后再运行一次，仍是 101 项通过，样本不变。
- 静态检查：ruff、format（1040 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `f7839eeab2bc8c86`、check_docs 108/0 都通过。
- 变异检查：App 11 项全部拦下（替换未单独确认、未说明就发起、取消／放弃／停止跟踪不确认、保留已存凭据却不结束登录、未确认删除说成已删除、停止跟踪先放下再保存、新操作不清除记录、当前凭据只看一项、只读部分变量也提供登录）。Host 17 项全部拦下：不知是否建成却再建、恢复记录未写就登录、标记未写就建 key、不退出登录、还有没清理完的就删记录、未保存的 key 留在项目、已保存的 key 结束时被删、任何人都能读步骤、选第二个项目、选未列出的项目、secret 写进恢复记录、Host 启动不清理、未列出也放弃、两项凭据修改同时进行、哈希不符的发布包被保留、哈希不符的 lk 被运行、写入报错但已提交时仍判为未保存。第一轮有 3 项没有拦下，都是测试缺口，已补上测试（其中一项也改了产品代码，见下）。源码按哈希复原。
- Python：修复下面两处问题后，Agents、Host、Provider、Voice、RAG 的测试 1811 项通过（约 19 分钟）；运行前后被忽略文件的清单与开始时相同，环境之外 0 个 `.pyc`。登录与 CLI 的测试共 30 项。
- 文档站从克隆构建：76 项测试通过，858 个地址，Roadmap、Host 指南、应用主目录的中英两版都有新内容；alphaavatar-docs 无改动，克隆已删除。

**全量 Python 测试查出的两处问题（已修复）。** 第一次运行 Agents、Host、Provider、Voice、RAG 的测试，1805 项通过，2 项失败：
- 管理组件出现依赖环（configuration → sign_in → configuration）。现在“同一时间只进行一项凭据修改”的那组操作由 HostService 传给配置组件（`changes=CHANGES`），配置组件不再引用登录组件。
- Host 一启动就构造登录服务并扫描会话插件，把 Agents 的插件加载和 LiveKit 适配器都带进了启动路径，拖慢启动，也超出了两个 Apple 构建检查的触发路径。现在登录方式在首次用到时才在线程中查找，失败了下次再试；`methods()` 改为异步，读取遗留记录也放到线程中。运行中的 Host 因 `setup_marks` 新加载的只剩 `agents/configs/schemas/`，已加入 macos-bundle.yml 和 ios-app.yml 的触发路径。

**变异检查补上的缺口。** 写入在提交之后报错，原来会判为“未保存”并删除其实已经保存的 key；现在以已存凭据为准，判为已保存、保留 key。写入期间收到取消，按 `to_its_end` 的规则先写完，结果为已保存。App 中，无论操作怎样结束，只要 `key: kept`，就显示为已保存。新增测试：提交之后报错（两种异常）、写入期间取消、每一次写下的恢复记录都不含 secret、发布包哈希相符但其中的 lk 哈希不符。

**我自己的失误。** 调整布局时，我对一个尚未纳入版本控制的新文件用了 `git mv`（失败），又用了 `git rm --cached`（也报错；`git diff --cached` 确认没有暂存任何内容），随后 `rm -rf` 删掉了 `components/sign_in/schemas/sign_in.py`。已按原内容在 `configs/schemas/sign_in.py` 重建，测试通过。以后只用文件系统移动，删除前先看清。另外，我查看命令帮助时没有设 `PYTHONDONTWRITEBYTECODE`，`alphaavatar host pair --help` 在源码树中写下 5 个 `.pyc`（都在同一秒）；已按路径删除这些文件和变空的目录，复查为 0，被忽略文件的清单与开始时相同。

**状态区分。** 已实现：上面 I、III 的全部内容。自动化通过：App 单元与页面测试、真实 Host 集成、Host 的替身 CLI 故障测试、流式下载测试、静态检查与变异检查。真实远程流程未验证：远程 Host 上的真实登录、用户设备浏览器确认、在 App 中选择项目、保存后的通话；key 在账号失去项目权限后的生命周期；iOS 与 macOS 上的页面。

**剩余边界。** 不在本轮：OpenRouter、OpenAI 的登录，本设备进度的跨设备续接，升级与 Doctor 单元，MReview。主仓库未提交，提交后的 CI 按新 SHA 记录。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-30-review-33f674ef/`（README 逐项说明）。

### 19.24 154e78a3 复审：登录流程的 8 项 P2（Host 三项、App 五项），与设计对齐（含 MReview），可读取的交付件（2026-12-30）

**来由。** 用户把 §19.23 提交为 154e78a3，基于它独立复审（契约 21，协议 `f7839eeab2bc8c86`）：上一轮四项 App 问题可以关闭；新登录流程还有 8 项 P2（H1 凭据读取失败当作未保存；H2 创建过程中取消丢掉恢复记录；H3 会话文件不可读当作未登录；A1 “重试退出”不发收尾；A2 收尾失败显示完成；A3 取消与收尾结果混在一起；A4 历史读取失败时仍可新授权；A5 放弃收尾的确认范围与提交范围不一致），并要求代码与设计对齐（新版信息卡、CKey 语义、自动补偿的条件、MReview、个人 key 的权限影响），回归要覆盖生产控制器与页面接线；验证包、真实运行步骤和交接文件要给出可读取的副本与完整 SHA-256。本轮不启动真实账号授权、不创建项目 key、不做桌面或真机核验。

**154e78a3 的 CI（按完整 SHA）。** Quality 52701274490（App 86 组 1638 项，Python 安装环境 2101 项）、Docs site 52701275255、Linux package 52701274558、macOS bundle 52701274443（bundle 作业 15 步实际执行）都在第 1 次通过；iOS App 52701274491 未执行：simulator 作业没有拿到 runner，0 步，15 分钟后取消，结论记为 failure；macOS native 未触发。

**Host（H1–H3）。**
- H1：`_stored()` 读不到已存凭据时返回“未知”（None），不再当作空集合。只有确认属于本次（描述带操作 ID）且确认未保存（读到凭据、其中没有它）的 key 才删除（`_key_ended`）。即时收尾、写入提交后报错（读不到时新错误码 `credentials_unknown`，收尾时再读一次：读到已保存则判为成功，读到未保存并删除则改为 `credentials_unsaved`）、Host 启动时的恢复都按这条规则；未知时 key 不删，记录（key ID、标记、项目）保留。
- H2：项目与标记在发出创建请求前写入记录，外层持有；从这时起 key 记为未知，直到应答说明。创建期间取消（CLI 被终止）不再当作没有创建：收尾按标记查找，找到并确认未保存就删除；还没列出就保持未知，记录保留，之后再查（Host 启动时的恢复中，列表读到且没有即确认）。CLI 自己说明拒绝的，才记为没有创建。
- key 未知时保留临时登录（新清理状态 `held`），因为只有它能查找和删除那把 key；key 处理完毕或本人放弃时再退出。
- H3：`CLIHome.state()` 区分 present、absent、unreadable（`configs/enums/SessionState`，协议 `SignInSession.state()` 取代 `signed_in()`）。读不出或看不懂的会话文件仍尝试退出，只有目录里不再有会话才算确认（CLI 说已退出但会话还在也不算）；否则记为 `unreadable`，目录和记录都保留。放弃时尽量退出，仍未完成的记为 `forgotten`（未经确认）。记录里看不懂的清理值整条记为不可读。
- 密钥类型：登录方式声明 `key_kind`（`personal`／`service`，枚举 `KeyKind`），LiveKit 为 `personal`；`credentials.sign_ins` 的每种方式带上它。收尾结果的每一条带项目名。契约 `SEMANTIC_REVISION` 22，协议 `83dd0f2a1dd7f60f`，App 的 `generated.ts` 重新生成。

**App（A1–A5）。**
- A1：`retryCleanup()` 先放下已显示的结束结果（写不下就停在 CStore，不发任何请求），再发出独立的收尾请求；从不重新登录或创建 key。CSession 的 [重试退出]、CKey 的 [核对保存结果]、各结束页的 [核对结果]／[核对原请求] 都走这条路。`SignInPage` 的“继续”只在结果已放下后才离开。
- A2：收尾只按结果逐条判断：失败、中断、结果缺失或只剩摘要一律是 CCleanFail（另加一行原因），不再把 `result: null` 当作空列表；全部确认是 CResolved；放弃是 CForgotten（标明未经确认）；单条遗留按情况是 CSignOut、CExited 或 CCleanFail，多条用 CLeft 的列表。
- A3：取消与它留下的内容分开显示：Host 说明有遗留时是 CCancelLeft（[核对结果] [查看先前登录]），只有 key 确认未创建且退出确认时才是 CCancelled；其他结束页在退出未确认时也加上遗留的行和核对入口。
- A4：控制器明确记录本机历史“读取中／读取成功／读取失败”（`history`），提供重新读取；读取中或失败时页面不提供连接或手动入口，控制器的 `start()` 也拒绝；有“结果未知”的记录时，必须先读取 Host 当前凭据（`newAction()` 在读到之前拒绝），再确认新操作。
- A5：按设计改为“全部列出、一并确认”：CLeft 列出每条记录（项目名与记录 ID 末 4 位），CForget 列出将放下的全部记录，确认后提交的正是页面列出的这些；控制器只接受页面显示过的记录。放弃之后（CForgotten）[读取当前凭据] 先在本机记下“先前操作结果未知”，再读取 Host 当前凭据，经 CCurrent／CReadOnly 到 CNew。
- 打开浏览器失败时显示 COpenFail（同一链接重新打开或用另一台设备），不再当作已打开；CStart 的按钮改为 [申请链接]，浏览器在下一页由本人点按打开。

**与设计对齐。** 只读读取了原件（设计 agent 本轮重排：04E 保留入口与确认页，状态页移到 05F，新增 CPrepare、COpenFail、CCancelLeft、CHistory、CHistoryFail、CLeft、CForget、CForgotten、CExited、CResolved，CKey、CNone、CDenied、CCleanFail、CSession、CSignOut 等改版）。登录页按新版信息卡实现：以配置名为题的分组、一张字段卡片（标签在上、值在下、行间分隔线）、卡外说明、页脚动作，原件带“›”的行在卡片内可点；中英文文字都换成原件。CReview／CReplace 的说明按 Host 声明的密钥类型给出（个人密钥：账号失去项目访问权限后可能失效）。对应表与 18 点差异见交接文件，由用户转交设计 agent。
- MReview：现有路径并不等价（被拒后回到编辑页时仍显示 Host 停止前读到的计划，安装按钮可用），本轮实现：安装被 `host_stopping` 拒绝时控制器丢弃旧计划；复核页“核对安装”列出已恢复的选择，[查看当前计划] 重新读取，读到当前草稿的计划之前不能安装（控制器的 `install()` 也只按为当前草稿读到的计划发起）。真实 Host 集成测试中“Host 不安装时被拒绝安装”一项相应改为：计划被拒绝，于是不发起安装。

**修复前失败的证据。** 用当前测试在 154e78a3 的源码上运行（`prefix.py`，运行后按哈希复原）：Host 登录测试 12 项失败（H1 三项、H2 三项、H3 三项和三项预期改变的旧测试）；App 五个相关测试文件 17 项失败，接线测试文件无法加载。另用一份只放在证据目录的测试，把 154e78a3 的页面按当时路由的方式接到当时的控制器上，复现了 6 个缺陷：重试退出不发请求、失败的收尾显示完成、取消显示“没有会话、没有 key”、历史不可读时仍发出新登录、放弃一条却提交全部、浏览器没打开也进入等待页。临时文件已按路径删除。

**检查。**
- App：类型检查、lint、协议核对通过；单元与页面测试 87 组 1651 项通过（登录控制器 7 项、登录页 8 项、接线 8 项、编辑器的 MReview 两项）。
- 真实 Host 集成：协议变化后 `pnpm test:integration:record` 11 组 101 项通过，重新录制 13 个样本（只有协议、合成 ID 和时间变化）；MReview 改动后普通运行 11 组 101 项通过，样本哈希不变。
- Host：登录与 CLI 的测试 54 项通过（新增 H1 六项、H2 三项、H3 四项、`held` 与放弃两项，CLI 主目录三态单元 11 项）。
- Python 全量（仓库根目录 pytest）：第一次 2184 项通过、1 项失败（`test_host_service.py` 中 API 层登录测试的预期答复缺 `key_kind`），改正预期后重跑 2185 项全部通过（约 19 分钟）；前后被忽略文件的清单与开始时相同，环境之外 0 个 `.pyc`。
- 静态检查：ruff、format（1042 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `83dd0f2a1dd7f60f`、check_docs 108/0 都通过。
- 文档站从克隆构建：76 项测试通过，858 个地址，Host 指南的新内容已出现；克隆已删除，alphaavatar-docs 无改动。
- 变异检查：Host 19 项、App 26 项全部拦下，源码按哈希复原。第一轮各有没拦下的（Host：恢复时只凭记录的 key ID 判为保留；App：结果未放下就离开、失败的收尾仍带结果列表、非取消结束的遗留），都是测试缺口，已补上测试后重跑拦下。

**交付件。** `delivery/`：验证包第四版（整包 SHA-256 `2cb43f7fc355cdc0cbd22827079f022075d922e73789f3040d9405d96f1ba0a7`，可读源码与中文操作指南在包内）、本轮从全新解包重跑的 Linux 自测（全部符合预期，退出码 0）、隔离记录、两轮的交接文件、下一步验收计划、上一轮的 SSH 工程步骤，以及 `SHA256SUMS`；打包为 `review-154e78a3-delivery.tar.gz`，已发给用户。第四版仍只在 Linux 上自测过，在 Mac 上实际运行前要先在 Mac 上自测。

**状态区分。** 已实现：上面的 Host 与 App 修复、设计对齐、MReview。自动化通过：上面的检查。真实远程流程未验证：远程 Host 上的真实登录、用户设备浏览器确认、回到原 App 选项目、保存、退出临时登录、用新凭据完成实际通话；key 在账号失去项目权限后的有效期；iOS 与 macOS 上的页面。下一步的验收计划见交付件 `next-real-run-zh.md`；SSH 隧道只作工程测试接入。

**剩余边界。** 不在本轮：OpenRouter、OpenAI 的登录，升级与 Doctor。ARecheck、ARefuseSave 仍是旧的单卡文字版式（不属于登录页面，已在交接中列出）。CUnused 不单独出现（Host 在同一次操作中删除确认未保存的 key）。主仓库未提交，提交后的 CI 按新 SHA 记录。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-30-review-154e78a3/`（README 逐项说明）。

### 19.25 2e350a83 复审：未知 key 的恢复与会话保留、混合收尾结果、验证包第五版、首次设置的 LiveKit 入口，与设计对齐（2026-12-30）

**来由。** 用户把 §19.24 提交为 2e350a83，基于它复审（契约 22，协议 `83dd0f2a1dd7f60f`）：H1、原 H3、A1–A5 与 MReview 可以关闭；还有三项 P2（P2-1 应答丢失的 key 经有限次查找为空就被当作已清理，`_recovered()` 把 `[]` 交给 `_key_ended()` 时因 `all([])` 为真而确认，会话一时读不出时又会退出查找所需的登录；P2-2 混合收尾结果中已放弃的项目，在放下结果、重试其他项或离开之前没有先可靠地记下未知；P2-3 验证包第四版的 `Home.session_token()` 对读取失败和确认没有给出同一个值），以及交互与设计对齐（`afterForgotten()` 与重新读取服务信息的竞态，混合结果、合法的空列表、`held` 的说明，ARecheck、ARefuseSave 的版式）。轮中用户补充：首次设置在凭据一步就要能连接 LiveKit Cloud。本轮不启动真实账号授权、不创建项目 key、不做桌面或真机核验。

**2e350a83 的 CI（按完整 SHA）。** Quality 52722842695（lint、scope、build、app、install 五个作业全部步骤执行）、Linux package 52722842555、macOS bundle 52722842657（bundle 作业 15/15 步执行）、Docs site 52722843275 都通过；iOS App 52722842722 未执行：simulator 作业没有拿到 runner，0 步，被取消，结论记为 failure。

**Host（P2-1）。**
- `_key_ended`：没有列出任何 key 时，只有应答给出过 key ID 的才可能确认（它已不在列表中，按删除已确认处理；已存凭据仍持有它则为保留）；应答丢失（记录中没有 key ID）时，无论即时收尾、按请求再次收尾还是 Host 重新启动后的恢复，都保持未知，记录保留，直到找到它或本人放弃。三条路径共用这条规则，`_recovered()` 不再因空列表确认。
- `_session_ended`：key 未知且本人没有放弃时，临时登录保持（`held`），无论会话文件此刻能否读取；只有确认没有会话才是“无需退出”。
- 契约 `SEMANTIC_REVISION` 23，协议 `2115eef742c9b457`，App 的 `generated.ts` 重新生成，真实 Host 的契约样本按新协议重新录制。
- 新增回归：应答丢失、始终查不到的 key 经两次重试和一次 Host 重启都保持未知，期间没有退出登录，放弃后才退出；key 未知时会话文件一时读不出，登录保持；列表为空时，应答给出 ID 的确认、没给出的保持未知；已存凭据持有、列表中不再有的 key 记为保留（这一项在 2e350a83 上同样被报告为已确认，属于同一个空列表缺陷）。

**App（P2-2、竞态、首次设置入口）。**
- 控制器收到含有已放弃项目的收尾结果时，立即把这些项目连同记录（项目名、记录 ID）写入本机的未知历史；放下结果、重试其他项、离开和放弃后的读取之前都先确保写入成功。写不下时保留原结果，不再发出任何请求，页面只提供重试保存。写入期间开始的历史读取，其旧结果不会覆盖新写入的内容。
- 竞态：`readCurrent()` 的变量名取自已记下的未知历史或最近一次读到的服务信息，不再要求服务信息此刻已读完，CForgotten 第一次点按 [读取当前凭据] 就会读取。
- 页面按新原件实现：CMixed（部分已放弃、其余待核对：[核对 Team] [查看放弃影响]，“Host · 返回设置”行）、CMixedDone（其余已完成而先前结果仍未知：只能先读取当前凭据或暂时离开，不再显示“已核对”）、CHeld（单条 `held` 记录：为继续核对而保留）、COne（只放弃一条时的确认页）、CEmpty（只有明确的 `cleanups=[]` 才显示“没有待处理的登录”，并说明这不能证明先前的 key 已删除或登录已退出）；结果缺失或只有摘要仍是 CCleanFail。
- ARecheck、ARefuseSave 改为字段卡片：标签与值分行，说明在卡片外。
- 首次设置（`setup/new?bundle=<名称>` 的凭据一步）：按配置所需凭据找到登录方式，与登录页使用同一个控制器（`CredentialSignIn`，方式可以先不指定）。尚未设置时显示 [连接 LiveKit Cloud] [手动填写]，连接直接打开登录页的说明步骤（CStart）；已有凭据时按 LCreds 显示可点的“更换项目”一行与 [使用现有凭据] [管理凭据]，更换走原有的确认替换流程，事先不清空；读取中、结果未知、请求待核对、本机记录读不出或先前登录有遗留时只提供 [核对 LiveKit Cloud]；已有凭据从不写成已登录。控制器的 `start()` 在有遗留或请求未结束时也拒绝。完成后回到同一次首次设置的检查步骤，Host、配置、功能和模型选择不变。

**验证包第五版（P2-3）。** `Home.session()` 区分有会话、确认没有、读不出三种情况。`run` 中授权成功、会话已写入但随后读不出时结果为 `not_verified`，不创建 key，会话记为待收尾、目录保留；退出登录时只有确认没有会话才是 `not_needed`，读不出时先用 CLI 退出再重读，确认没有才是 `confirmed`（记 `api_checked=false`），否则为 `unreadable`／`unknown` 并保留目录；`cleanup` 自己的登录同样处理。自测新增两种情况。第五版的自测对第四版程序运行：新增情况全部失败（退出码 1）；对第五版全部符合预期（退出码 0），从全新解包再跑一次同样通过（Linux，Python 3.13.13）；用真实 lk v3.0.2（linux_amd64，归档与二进制的 SHA-256 均与 Host 的固定值一致）重做隔离记录，通过。整包 SHA-256 `1a3eadcad350090c24fa955a02861dc0ef1d8eea9f323031f5cd3bfa5a9054a0`。第五版没有在 Mac 上运行过，在 Mac 上实际运行前要先在 Mac 上自测。

**修复前失败的证据。** 用当前测试在 2e350a83 的源码上运行（`prefix.py`，运行后按哈希复原）：Host 登录测试 5 项失败（P2-1 的四项新测试和一项预期改变的旧测试）；App 五个相关测试文件 22 项失败；竞态测试单独在 2e350a83 的控制器上失败。

**检查。**
- App：类型检查、lint、协议核对通过；单元与页面测试 88 组 1670 项通过（登录控制器 11 项、登录页接线 10 项、首次设置入口 13 项）。
- 真实 Host 集成：协议变化后 `pnpm test:integration:record` 11 组 101 项通过并重新录制样本；之后普通运行 11 组 101 项通过。
- Host：登录、Host 服务与会话测试 111 项通过。
- Python 全量（仓库根目录 pytest）：2189 项通过（约 19 分钟；之后新增的一项 Host 回归在上面的登录测试中通过）。
- 静态检查：ruff、format（1042 个文件）、`git diff --check`、`uv lock --check`、check_workspace、`version.py check`、协议 `2115eef742c9b457`、check_docs 108/0 都通过。
- 变异检查：Host 6 项、App 19 项全部拦下，源码按哈希复原。第一轮各有一项没拦下（Host：已存凭据持有、列表中不再有的 key 被当作已删除；App：写入期间开始的历史读取覆盖新内容），都是测试缺口，补上测试后重跑拦下。

**文档。** Host 指南（中英）：列表为空不能证明应答丢失的 key 已不存在；key 未知时即使会话文件暂时读不出也保持登录。App 的 Host 文档（中英）：混合结果先记下未知、空列表的含义、首次设置凭据一步的入口。

**状态区分。** 已实现：上面的 Host、App 修复，首次设置入口，验证包第五版，设计对齐。自动化通过：上面的检查。真实远程流程未验证：远程 Host 上的真实登录、用户设备浏览器确认、回到原 App 选项目、保存、退出临时登录、继续设置、实际通话；iOS 与 macOS 上的页面。下一步验收计划见交付件 `next-real-run-zh.md`；SSH 隧道只作工程测试接入。

**剩余边界。** 不在本轮：OpenRouter、OpenAI 的登录，升级与 Doctor。原件中首次设置的 L0 是一页单独的“设置 LiveKit”，App 把入口并入凭据一步（07A 第 31 条允许 L0 并入凭据分组）；与原件的其余差异见交接文件。主仓库未提交，提交后的 CI 按新 SHA 记录。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-30-review-2e350a83/`（README 逐项说明）。

### 19.26 按最新原件对齐首次设置五步、逐项检查进度、检查 → 启用 → 重启 → 启动，两项原型 P3（2026-12-31）

**来由。** 用户要求恢复实现，按 Figma 保存版本 2438794512695688451 与之后的最终原件完成截至目前的设计与代码对齐：Host 管理与完整 Setup 的五步（部件、安装、能力、模型、凭据），真实、动态、逐项的检查进度，检查、独立启用、必要时重启与唯一一次启动确认的接线，以及两项原型 P3；先完成修复、必要验证和独立复审，停在 review，不开始真实账号授权。基础：`dev/v0.7.0`，HEAD = origin = `dfc971e62710304a250ee6420375dae00897f2b5`，本轮全部改动未提交。

**dfc971e6 的 CI（按完整 SHA）。** Quality 52741235714（lint 13 步、build 11 步、scope 5 步、app 14 步、install 15 步，全部通过）、Linux package 52741235773、macOS bundle 52741235725、Docs site 52741236716 通过；iOS App 52741235775 未执行：simulator 作业没有拿到 runner，0 步，被取消，结论记为 failure，不能算通过。

**Host（契约 `SEMANTIC_REVISION` 24；协议最初为 `d261db27eb160d63`，两轮复审后为 `ea45d5efa5db3404`）。**
- 逐项检查：`config check --report` 按 JSON 行报告每一项（`{"check": …}`）、配置加载后给出总数（`{"checks": {"total": n}}`），最后给出答复（`{"result": …}`）；原有文本与 `--json` 输出不变。项目按配置实际生成：`configuration`、`storage`、每个 `part:<位置>`、`models`、`credentials`（只在报告模式下检查，按 start 的读取方式）。依赖：存储、部件、模型依赖配置；凭据依赖配置与全部部件；依赖未通过时为 `skipped`（`blocked`）。每项带 `kind`（目前只有 `validation`：只校验配置，不连接服务、不运行、不发起调用）、`reason`、`remedy`（`settings`／`install`／`credentials`）和 `sequence`。答复的错误仍取整体检查（配置、存储、模型、凭据）的第一个失败，CLI 的原有错误不变。
- 操作：`config.check` 运行时 `checks` 给出 `{total, sequence, items}`，按 `sequence` 忽略较旧的报告并保持首次顺序；结束后为空，检查项保留在结果的 `check.checks`。列表与 Host 状态用 `Operation.summary()`，不含 `result` 与 `checks`。
- 安装分阶段：`setup.plan`／`setup.install` 的正文带 `stage`（`parts`：只安装部件，不按能力的本机推理检查依赖；`whole`，默认：同原来）；操作目标带阶段；`whole` 的计划在当前环境已有部件时给出确切的本机推理依赖（`local_inference_exact`）。
- 展示名称：新增 `shown(title, purpose, use)` 标记（按语言），表单的部分、部件、能力开关和模型都带 `shown`；模型取路径上最近一层的名称。凭据需求新增 `service`（读取它的部件共同对应的唯一服务）和 `readers`（读取它的部件位置）；`merged_needs` 重复合并保持幂等（原来再次合并会重复“from OpenAI”）。
- 按用户要求：setup 标记的值改为枚举 `SetupMark`（`configs/enums/setup_mark.py`），模块常量一行一个赋值；两条规则写入 `docs/coding-conventions(-zh).md`，AGENTS(-zh) 相应行更新。按用户纠正：Persona 整体才是用户画像，profiler 只记录基础信息；profiler 的说明与展示名称改为“A user's personal details from the conversation…”／“基础信息”，Persona 的中文名称为“用户画像”。改名过程中发现 Host 的输出遮蔽会把 “Basic <词>” 当作授权信息遮蔽，名称因此避开 basic／bearer；遮蔽规则本身未改，作为现有行为报告。

**App。**
- 首次设置（`setup/new?bundle=<名称>`）按原件五步各成一页：01 部件（按层分组，逐部分选择 profile）、02 安装（先读计划，按 Host 报告的阶段、字节和当前项显示进度，可取消；Host 已有时直接继续）、03 能力（按模块名称显示开关，第二段依赖随选择重新计算，直接安装）、04 模型（只显示所选部件与已开启能力的模型，有改动时检查并保存）、05 凭据（05H 的 12 种状态，LiveKit 分组在前、组内操作，已有凭据显示“已配置”与可点的“更换项目”，从不写成已登录）。检查与启用不编号。进度按 Host 和配置保存在本机，离开、App 或 Host 重启后从同一步继续，进行中的安装或保存被重新接管。`from` 只接受 `credentials`（从凭据页或登录页返回后立即检查一次）。
- 检查页：清单与进度只来自操作的 `checks`（运行中）或结果的 `check.checks`（结束后）；Host 给出总数后才显示“已完成 n / N 项”和进度条，否则只显示当前阶段；没有任何计时器推进进度。再次检查时说明为什么全部重新检查；失败时列出需处理的项，按 `remedy` 回到对应步骤；通过时说明只是配置校验。
- 启动（05I）：启用之后从同一台 Host 读取运行环境与 Avatar 状态（RReading），需要重启时先重启，只确认一次启动（RStart，按检查读取的文件修订发出），按请求 ID 跟踪；结果未知时每次进入都先恢复原请求；停止跟踪须本人确认，先在本机保存 `startStopped`，保存失败则继续跟踪；停止后保留未知记录，重新读取同一台 Host，只有读到 Avatar 未运行且环境就绪才提供新的启动；读到正在运行时直接显示运行状态。
- P3-1：本机发起的重启尚未确认恢复时，Host 概览显示“正在重启”或“重启后正在核对”，Avatar 显示“Host 重启期间尚未确认”，不显示“已连接”或“Avatar 运行中 · 刚刚检查”；连接和 Avatar 运行分别核实（`restartShown`）。P3-2：检查页没有任何点按会隐藏或改变进度，显示只由检查数据决定。
- 本轮触及的测试中删去只固定常量或实现方式的测试；首次设置的 41 个不再使用的文案键删除。

**独立复审与修复。** 由一个新的 agent 只看代码复审（不提供我的结论），报告 2 项 P1、5 项 P2 和 13 项 P3，都由本轮改动引入；逐项对照代码核实后修复：
- P1-1：启动成功后先移除本机记录，页面在 `flow === null` 处显示“未能保存 · 重试”，重试会开始一次新的设置。改为先判断 `started`，直接显示 Avatar 运行状态。
- P1-2：失败检查的修复按钮只改阶段，检查仍被跟踪，页面停在失败页。`advance()` 先放下自己未通过（或通过但文件已变）的检查，再进入对应步骤。
- P2-1：Avatar 读到 `failed` 时页面提供启动，`start()` 却只接受 `stopped`。Host 只拒绝运行中的 Avatar，两处统一为 `stopped`／`failed`。
- P2-2：启动成功但移除记录失败时，页面按旧读数再次提供启动。改为无论保存结果都标记 `started`，`start()` 也拒绝已启动的设置；未能保存时显示提示和 [重试保存]。
- P2-3：启动因检查后文件被保存（`configuration_changed`）失败时只能“重新读取”，循环失败。改为回到检查、清除检查结果，按本人要求重新检查。
- P2-4：Avatar 页的跟踪器会接管设置自己发出的启动（可能替它放下结果未知的请求）。改为与 Repair 一样，不接管带 `purpose` 的请求；Host 会拒绝进行中的另一次启动，Avatar 页按 Host 读到的状态显示。
- P2-5：第 3 步把任何计划失败都当作“这台 Host 不安装依赖”并允许跳过。改为按表单的 `installs` 判断，其他拒绝提供 [重试]；第 2 步同样处理；被拒绝的计划随草稿变化重新计算。
- P3：安装与计划的空间核对一致（`_counted`）；有检查项失败或未运行时答复不再为有效；`configs.check` 只在请求带 `credentials` 时检查凭据（CLI `--credentials`）。否则升级后的修复页会把只缺凭据的配置包报为配置出错，与 CLI 的升级检查不一致。设置的检查带上 `credentials`。另外：`--json` 与 `--report` 互斥；摘要失败仍作为答复错误输出；补齐中英文本（`running` 阶段、拒绝代码、结束状态，“Credentials needed”）；`view.py` 改用 `SetupMark`；会话凭据的读取位置由 `HostConfig.selections()` 得出；触及文件中的元组赋值拆成一行一个；检查请求发出前显示“正在请求 Host 检查”；安装类修复按检查项范围回到第 2 步或第 3 步。
- 未改：概览接管重启请求时，追踪器会补发经 Host 核实从未收到的请求，这是“先记录再发送”的既有设计，完成的是本人已确认的那次发送。概览在 Host 已恢复但未运行 `current` 时保持“重启后正在核对”，Avatar 一行不显示旧状态。登录完成后直接检查、跳过第 5 步其余部分，列为设计问题（交接第 14 项）。
- 契约仍为 `SEMANTIC_REVISION` 24（本轮未提交，凭据开关并入 24 的说明），协议当时改为 `773dd709dff75e92`（第二轮后为 `ea45d5efa5db3404`，见下），`generated.ts` 重新生成，样本按新协议重新录制。

**第二轮独立复审。** 由新的 agent 只看代码复核上一轮的问题：P1、P2 全部已修复，没有阻断问题；另报告 1 项 P2、6 项 P3，核实后处理：
- P2-A：缺依赖包导致的检查失败（`MissingCapabilities`）不算配置错误，`checkOf` 把它归为“未说明结果”，用户到不了逐项失败页和“安装依赖”按钮。首次设置改为按答复中的检查项判断：答复列出检查项且无效时，按需要处理的检查显示，由修复方式回到对应步骤。“未说明结果”的页面增加 [返回凭据]。
- P3-1：启动成功后，持有的请求未能放下时（本机写入失败）也会移除设置记录，留下无人接管的请求。改为先标记已启动，只有请求已放下才移除记录；再次进入时重新接管并完成。停止跟踪时同样先显示“无读数”，再放下请求。
- P3-2：读到 Avatar 未运行、发出新的启动时，清除先前“结果未知”的记录（与 `drafts.ts` 的说明一致）。
- P3-3：检查 Host 部件时按 `HostConfig.selections()` 得出它的能力类型与入口组，不再假定是会话后端。
- P3-4：按刚写进编码规范的规则，安装阶段改为 `InstallStage`（`tools/setup/enums/`），检查原因改为 `CheckReason`（`configs/enums/check.py`）。API 中两者为枚举，协议改为 `ea45d5efa5db3404`，`SEMANTIC_REVISION` 仍为 24；App 改用协议中的 `InstallStage` 类型。
- 未改：概览接管经核实从未送达的重启请求时会补发（P3-5，追踪器“先记录再发送”的既有规则，重启页同样如此，列入交接）；本机旧格式的设置记录（阶段 `settings`）读不出时只能重新读取或稍后（P3-6，App 未发布，不做兼容）。

**检查（本地，针对未提交的改动；不是任何 SHA 的 CI）。**
- 复审前：改动过的 Python 包（Host、Agents、Memory、Persona、Voice、Loop、Tools）2000 项通过（19 分 22 秒）；真实 Host 集成录制与普通运行各 11 组 101 项通过。
- 第一轮复审修复后：Host 与 Agents 1752 项通过（18 分 56 秒）。
- 第二轮复审修复后（最终）：
  - Host 全量 1607 项通过；1 项失败，原因是 CI 路径测试发现新增的 `tools/setup/enums/` 不在 macOS bundle 与 iOS App 工作流的路径中。补上后该测试文件 61 项通过。两轮修复都没有改 Agents 和插件。
  - App：`pnpm protocol --check`、类型检查、lint 通过；单元与页面测试 89 组 1705 项通过；Web 构建成功（第一轮后构建，输出在临时目录，已删除）。
  - 协议 `ea45d5efa5db3404` 下，真实 Host 集成录制 11 组 101 项通过，之后普通运行 11 组 101 项通过；样本中不再有被遮蔽的展示文字。
- 静态检查：`uv lock --check`、check_workspace、ruff、format（1051 个文件）、`git diff --check`、`version.py check`、协议导出核对、check_docs（108/0）都通过。
- 文档站：从临时克隆构建（未提交的改动只在克隆中提交），76 项测试通过，check-export 检查 858 个地址；克隆已删除。构建之后只改了内部的 agent 日志，不发布到站点。
- 变异检查：Host 14 项、App 25 项全部拦下，源码每次按哈希复原。第一轮各有两项没拦下，都是测试缺口：
  - Host 侧：部件失败时答复用哪个错误；`--credentials` 的传递。
  - App 侧：Avatar 页的测试在接管前就断言；`checkAndSave` 中与 `save()` 重复的条件。该重复条件已删除，变异改为针对 `save()` 的条件。
  补上测试后重跑，全部拦下。
- 检出状态：`git status --porcelain --ignored` 仍是原有的 11 项忽略项，`.venv*` 与 `node_modules` 之外没有 `.pyc`。

**状态区分。**
- 已实现：上述 Host、App 改动与复审修复，以及文档（CLI config／host、App hosts／navigation、插件指南的 `shown`、编码规范、Roadmap CFG-01）。
- 自动化通过：上面的本地检查。
- 待真实验收：远程 Host 上的完整产品流程，即首次设置、LiveKit Cloud 登录与用户设备浏览器确认、回到原 App 选项目并保存、退出临时登录、继续设置、检查、独立启用、必要时重启、启动并完成实际通话；iOS 与 macOS 上的页面。
- 主仓库未提交；提交后的 CI 按新的完整 SHA 记录，未执行的作业不算通过。

**工程注记。** 新增 `tools/setup/enums/` 已加入 macOS bundle 与 iOS App 工作流的路径。概览接管重启请求时，会按追踪器规则补发 Host 确认从未收到的请求（第二轮 P3-5）。

**设计差异与新的设计问题。** 交接文件 `design/differences-zh.md` 共 17 条，包括复审带出的 4 条：登录完成后是否直接检查、检查后文件被改导致启动失败、启动成功但本机记录未移除、Avatar 页与设置中的启动。另有 3 项工程缺口：安装进度中的已安装包数、服务可达性检查、只重查受影响的检查项。

**剩余边界。** 已报告、未在本轮修改的现有问题：
- `docs/cli/config.md` 仍称没有模型的 loop 会在 `loop.init_config.model` 失败，但该字段已有默认值；
- Host 的输出遮蔽会遮住含 “Basic／Bearer <词>” 的展示文字；
- 契约 22、23 没有修订说明；
- 生产代码中仍有未触及文件的元组赋值。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-31-guided-setup/`（README 逐项说明；`local/` 为本地检查日志、最终差异与未跟踪文件，`ci/` 为 dfc971e6 的作业记录，`design/` 为交接文件，`scripts/` 为变异脚本）。

### 19.27 33403078 复审：配置档替换确认、来源切换与冲突、启动成功的收尾、登录后回到凭据、重新核对，安装计数、受影响项重查与服务可达（2026-12-31）

**来由。** 用户把 §19.26 提交为 33403078，基于它复审：
1. 首次设置的 `checkAndSave()` 无条件以 `replacing: true` 保存，绕过配置档替换的删除确认；
2. 第 1 步选择来源后没有保存和重新读取，后面各步对这个部件的修改被底层静默忽略，来源冲突没有处理入口；
3. 启动成功后先释放唯一的成功证据（持有的请求），再删除设置记录；
4. 登录完成后直接推进并发起检查；
5. 重启待核对页未接入“重新核对”，与设计对齐两种新页面，安装包计数、受影响项重查、服务可达检查要逐项落实，配置校验、服务可达、实际运行和通话分别表达。

开工时核对：`dev/v0.7.0`，HEAD = origin = `334030784ae662a846ddc7286ed4461ec113615d`，工作区干净；该提交的 149 个文件与上次交付（134 个修改加 15 个未跟踪文件）一致。33403078 的 CI 在排队，按惯例未逐个等待。

**Figma（只读）。** 读取了以下原件：
- 05F CReady／CSession：主操作为 [继续设置]，CSession 附 [重试退出]；
- 04D EProfile／ESwitch／EContinue：来源切换列出当前来源、新来源和影响；
- 05E RStale／RFail：[重新核对]，“只是重新连上不能确认成功”；
- 05D Conflict；
- 04B 五步与 05I 六种状态。

原件中没有“检查后文件被改导致启动被拒绝”和“启动成功但本机收尾失败”的页面；App 按下文实现，列入交接。

**修复与实现。**
- 第 1 项（App）：删除 `checkAndSave()`。第 1 步和第 4 步继续时先 `check()`，在 `SaveReview` 中核对保存：
  - 每个来源从哪里到哪里、影响（不再使用直接填写的设置、其他读取这个配置档的配置）；
  - 原文件中将删除或替换的行（含注释，凭据已遮蔽）。
  从配置本身删除内容时，必须打开“从配置中删除这些设置”的确认，确认只绑定这一份草稿（`confirmedFor === review.draft`，草稿一变就失效），与编辑页的保护相同。Host 为此在保存的检查答复中给出每个文件的 `removed`（`saving.removed_lines`：新旧文本都按 `masked_credentials` 遮蔽后比较）。
- 第 2 项（App）：第 1 步有来源变化时，[核对来源变化] → 检查 → 确认 → 保存；保存成功后由路由放下结果、重新读取表单，再进入第 2 步，后面各步改动的就是新的来源。
  - 有改动的部件不能换来源：显示原因，并提供 [放弃这部分的修改]（`SetupEditor.revertSection`）。
  - 较新的读取留下的来源冲突，在部件页面和步骤页都有 [保留我的选择]／[使用已保存的]（设置值冲突同样）。
  - 第 3、4 步中，来源尚未保存的部件，开关禁用（`Toggle` 新增 `disabled`）、模型不可打开，并说明原因。底层的锁定保护不变。
- 第 3 项（App）：`SetupFlow.started`。启动成功先把事实写入设置记录，再放下请求，最后在请求确已放下时删除记录。任何一步失败时：
  - 页面显示“Avatar 已启动 · 设置记录未清除”和 [重试收尾]，重试不向 Host 发出请求；
  - 写入失败时保留请求作为证据；
  - 重新打开时按 `earlier` 显示，并自动重试本机收尾；
  - `start()` 拒绝已启动的设置，Avatar 之后停止也不再提供启动；
  - Setup 首页显示“Avatar 已启动 · 本机收尾中”。
- 第 4 项（App）：登录完成（CReady／CSession 的 [继续设置]）回到 `setup/new?bundle=`，不带 `from`，停在第 5 步，重新读取凭据并处理其余所需凭据；只有凭据页自己的 [检查设置] 仍带 `from=credentials` 并检查。原有的未知结果、遗留登录和请求恢复保护不变。
- 第 5 项：
  - 重新核对：`HostRestart.recheck()` 重新核实连接（同一台 Host），在结果未知时读回原重启请求，并重新读取 `setup.parts`，从不发起新的重启。概览在重启未确认时有一行“Host 重启”通往重启页。
  - 安装包计数：`_create` 每装一个 wheel 报告一次（`installing`），子进程以 `ProgressUnit.PACKAGES` 上报，Host 按 `unit` 转发；App 显示“已安装的依赖包 128 / 213”、当前安装项和进度条。
  - 受影响项重查：每次检查结束，App 在设置记录中保存 `lastCheck`（文件修订、已安装环境、通过或沿用的部件检查项），下次检查作为 `keep` 发出。Host（`ConfigurationService._kept`）只在已安装环境相同、且该部件读取的文件（配置本身和它的 profile，由 `files.sources` 得出）修订未变时，把它作为 `--keep` 交给 CLI；该项为 `skipped`／`unchanged`，按通过计（`_stands`）。配置、存储、模型、凭据和服务每次都重查。页面显示“未变化”，并说明本次范围（只重查受影响项，或为什么全部重查）。
  - 服务可达：`config check --reach`／请求 `reach`。各部件通过 `AvatarModulePlugin.addresses(section)` 声明服务地址：STT 取实现的默认 `base_url` 参数，TTS 的 `address()` 由实现与插件共用。供应商后端通过 `ServedProvider.address` 声明（任务自有服务器优先），会话后端通过 `SessionPlugin.addresses(env)` 声明（LiveKit 取 `LIVEKIT_URL`，标记为 `secret`，从不显示）。
    - 探测：`reach.reach()` 只做 DNS、TCP（经环境代理时用 CONNECT）和 TLS 握手，不发请求、不带凭据；同一地址只探测一次，读取它的设置都列在 `locations` 中。
    - 检查项：`service:<第一个读取它的设置>`，`kind` 为 `reachability`，失败原因为 `unreachable`；修复方式为凭据（地址本身是凭据时）、设置（自有服务器）或无（供应商默认地址）。
  - 服务未能连接如实列出（“无法连接”和修复方式），但不改变配置校验的结论（`advisory`）：配置有效仍可启用，检查通过页另行提示“检查时有服务未能连接”。起初的实现会让检查失败；真实 Host 集成测试中，占位的 `LIVEKIT_URL` 因此无法通过检查，改为现在的做法，并列为待用户确认的产品决定。
  - 四项分开表达：检查行注明“配置校验”或“服务可达”；启动后的页面分别列出配置校验、检查时可达的服务数、Avatar 的启动情况、运行时报告的通话（`callsOf`：`active_executions`、最近一个 execution 的结束）。
- 编码规范：安装阶段为 `InstallStage`，进度单位为 `ProgressUnit`（`tools/setup/enums/`），检查原因为 `CheckReason`；不再用字面量比较。
- 契约 `SEMANTIC_REVISION` 25，协议 `51ef213a20393b5d`，App 的 `generated.ts` 重新生成；新增的 `tools/setup/enums/` 已在 macOS bundle 与 iOS App 工作流的路径中（33403078 已含）。

**文档。** 已更新以下文档（中英双语）：
- CLI：config（`--reach`、`--keep`）、host（review 的 `removed`、检查的 `reach`／`keep`／`environment`、安装进度的 `unit`）；
- App：hosts（第 1 步核对与确认、冲突与锁定、登录后回到凭据、检查范围与种类、启动收尾与四项事实、重新核对）、navigation（`from` 只用于凭据页的检查）；
- 插件指南（`addresses`、`ServedProvider.address`）；
- Roadmap CFG-01。
**独立复审。** 由一个新的 agent 只看代码和用户列出的五个问题，结论是没有阻断问题，另报告 3 项 P2、11 项 P3。处理如下：
- P2：
  - 请求因本机写入失败未能放下时，[重试收尾] 不起作用。改为先读回请求，结束后自动完成收尾，并补测试。
  - 第 3、4 步遇到冲突时没有入口，也回不到第 1 步。现在两步都显示冲突的处理入口，有待决定的内容时 [继续] 禁用并说明原因；来源未保存时提供 [返回 01 部件]；提示按部件名称显示。
  - 重新打开已启动的设置时，服务一行误写“没有声明地址”。现在从记录恢复连接数量，并区分“无法确定”与“没有声明”；Host 读不出各部件声明的服务时，单独列出一项失败（`services`）。
- P3，已改：
  - 删除行的行号：多行凭据遮蔽后不再错位（`masked_credentials(keep_lines=True)`）；
  - 服务失败项保留 `locations`，修复能回到对应的步骤；
  - 服务检查项 ID 冲突时加序号；
  - 自有服务器改由 `ServiceAddress.server` 声明，不再从标题字符串推断；
  - 名称解析有时间上限（另起线程），CONNECT 中给 IPv6 地址加方括号；
  - 安装计数只统计最终环境；
  - 沿用检查项的判断与结果中的文件改为同一次读取：两次读取之间有文件被保存时，结果的 `files` 置空；源码运行（无安装标识）时不沿用；
  - 启动后的页面：Avatar 一行按读到的状态显示；任何仍持有的启动请求都算未收尾；`callsOf` 把未结束的通话归为进行中；
  - 文案：“删除或替换的行”、全部重查的说明不再推测原因、“未变化”的说明收窄、部件按名称显示；
  - 文档中去掉了设计帧代号；`Reached` 移到 `configs/schemas/`。
  - 复审后用户指出：OpenRouter 的地址写了两份（目录里的 `address` 和连接用的 `OPENROUTER_BASE_URL`）。已删去后者，连接改用 `OPENROUTER.address`，测试改为核对客户端收到的正是目录声明的地址（provider 包 41 项通过）。
  - 用户追问 `providers(task)` 为什么不按 task 的 `provider` 过滤：它返回的是 setup 里这个 task 可以改选的服务商，范围由 `provider` 以外的设置决定；当前用的那一家由 `ServedProvider.find` 按名字找出。按用户决定，不新增方法，只改写 `providers` 的说明（插件 README 中英文同步）；`task_credentials` 改为传入 task，与可达检查一致，即所选服务商不能服务这个 task 时两者都什么也不要。新增 `test_task_providers.py`；把这一行改回不传 task，该测试失败。agents、provider 包及 Host 配置与 Setup 测试共 699 项通过。
  - 按用户决定，`addresses` 改名为 `remote_services`，部件工厂（`AvatarModulePlugin`）和会话后端（`SessionPlugin`、LiveKit）一起改。理由：这个方法声明部件自身运行时连接哪些远程服务，可达检查只是它的使用方，所以不按检查命名；也不用 `services`，因为这个词在项目里已指共享服务和管理服务。改动包括 4 个语音实现、`reach.py` 的调用和插件 README 中英文。
  - 用户指出：`agents/runtime/plugin/__init__.py` 转出 `.schemas` 的名字，不符合编码规范（数据类型从 `schemas` 子包直接导入）。已删去这几个名字的转出（`PluginSelection`、`ResolvedPlugin`、`ServedProvider` 以及本轮加的 `ServiceAddress`），16 个文件改为 `from alphaavatar.agents.runtime.plugin.schemas import …`。同样的转出原本就存在于 `agents/avatar/vision`、`core/session`、`host/configs`、`host/workspace`、`host/tools/doctor` 的 `__init__.py`，报告后按用户决定一并改掉：这五个 `__init__` 不再转出 `schemas`、`enums` 的名字（共 32 个），71 个文件里的 95 处导入改为直接从子包导入，绝对导入和相对导入都包括在内。改写由按语法树的脚本完成（脚本在证据目录外的临时目录，用后删除）。核对结果：改动前后，这些文件导入的名字没有丢失；五个 `__init__` 删掉的只有转出的数据类型；用模块方式导入的三处只用到非数据类型的名字，不受影响。
  - 第一次跑这 10 个包的测试，2199 项通过、7 项失败。原因是 5 处导入写在测试的字符串里，交给子进程执行，按语法树改写时没有覆盖到。改为从子包导入后，这 4 个测试文件共 140 项通过。随后按文本检查了仓库里的全部文件，没有其他遗留。
  - 最终结果：真实 Host 集成测试 11 组 102 项通过；静态检查、协议核对、文档检查通过；文档站本地构建 76 项测试通过，检查 858 个地址；检出状态不变。
  - 33403078 的 CI：iOS App、Linux package、Docs site 通过。
    - Quality 失败 1 项：`test_relay.py::test_once_linked_linking_again_starts_from_the_first_delay`，报 “No port to listen on”。这个测试停止中继后要在同一个固定端口重新监听，2.5 秒内这个端口一直被占用。本地连跑 3 次都通过，本轮也没有改动中继，判断为偶发失败，已报告，未改。
    - macOS bundle 被取消：任务一直没分到 runner，没有执行任何步骤，和此前 1bae6f9d、fb986d87 的情况相同。
  - 用户问首次 Setup 之后能否在 Setup 页修改配置、改完是否需要重启 Avatar。核对代码后回答：可以在编辑器里修改；保存不会重启 Avatar，下次启动才生效；新装的包要先重启 Host。核对中发现两处问题，按用户决定只登记、暂不修：KD-66（编辑器保存页没有去 Avatar 页的入口，`onAvatar` 未使用）、KD-67（`restart_required` 不对比保存在 Host 上的密钥）。
- P3，未改，已报告：
  - 值冲突的行仍显示设置路径；
  - 代理需要认证或使用 https 代理时会误报无法连接；
  - Host 不核对客户端给出的沿用列表是否真的通过过（不影响启动）；
  - 以凭据插值得到的 `base_url` 只显示主机名。

**检查（本地，针对未提交的改动，不是任何 SHA 的 CI）。复审修复后的最终结果。**
- Python：改动的包（Host、Agents、Voice、Provider）1857 项通过（19 分 20 秒）。
- App：协议核对、类型检查、lint 通过，单元与页面测试 89 组 1712 项通过；真实 Host 集成测试 11 组 102 项通过。
- 变异检查：Host 12 项、App 18 项全部拦下，其中包括本轮复审修复的 5 项变异。
- 静态检查：1055 个文件，全部通过。
- 文档站：76 项测试，检查 858 个地址。
- 检出状态：原有的 11 项忽略项，没有 `.pyc`。

**此前的检查记录（复审前）。**
- Python：改动的包（Host、Agents、Voice、Provider）1856 项通过，1 项失败：一个测试替身的签名缺少新参数，已改。之后服务未连接改为不影响结论，再跑触及的 Host 测试（管理服务、配置诊断、Setup、管理中的 Setup、CI 路径），409 项通过。
- App：`pnpm protocol --check`、类型检查、lint 通过；单元与页面测试 89 组 1710 项通过（不含最后补的两处测试，那两组 47 项另行通过）。
- 真实 Host 集成：
  - 协议 `51ef213a20393b5d` 下重录样本时，两项失败：新的路由测试按“Status”找部件行，实际名称是“Status events”；原有首次设置测试中，占位的 `LIVEKIT_URL` 让检查无法通过。
  - 前者改测试；后者改为服务未连接不影响结论（见上）。
  - 之后首次设置集成 2 项、页面集成 14 项通过。新的路由测试在真实 Host 上走完：第 1 步替换内联的 status → 核对页列出被删除的行（含注释）→ 未确认时不能保存 → 确认后保存并重新读取 → 文件改为引用配置档、原注释已删除 → 第 2–4 步 → 第 5 步；不带 `from` 重新打开时仍在第 5 步，没有发出检查。
- 变异检查：Host 10 项、App 15 项，源码每次按哈希复原。App 第一轮有 2 项没拦下，都是测试缺口：启动守卫（成功已保存、记录未清除、Avatar 已停止的情形）和第二次重新核对；补上测试后重跑，全部拦下。
- 静态检查：`uv lock --check`、check_workspace、ruff、format（1054 个文件）、`git diff --check`、`version.py check`、协议导出核对、check_docs（108/0）都通过。
- 文档站：从临时克隆构建，76 项测试通过，check-export 检查 858 个地址；克隆已删除。
- 检出状态：原有的 11 项忽略项，`.venv*` 与 `node_modules` 之外没有 `.pyc`。

**状态区分。**
- 已实现：上述五项、契约 25 和文档。
- 自动化通过：上面的本地检查。
- 待真实验收：
  - 远程 Host 上的完整流程：首次设置、LiveKit Cloud 登录与用户设备浏览器确认、回到原 App 选项目并保存、退出临时登录、回到第 5 步完成凭据、检查（含服务可达）、独立启用、必要时重启、启动并实际通话；
  - iOS 与 macOS 上的页面；
  - 真实网络和代理下的可达性结果。
- 待确认的产品决定：服务未连接时，是否应阻止启用（现在不阻止，只提示）。
- 33403078 的 CI 在开工时排队，未等待；提交后按新的完整 SHA 记录。

**设计。** 交接文件 `design/differences-zh.md`：本轮按原件实现的 4 项、需要补原件的 8 项（检查后文件改动的启动拒绝、启动成功但收尾失败、四项事实、检查项种类与未变化、安装计数标签、未保存来源的禁用状态、有改动部件的换来源、服务未连接的提示），上一轮仍有效的 13 项，以及工程侧的边界（MCP 服务器未声明地址，不检查）。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-31-review-33403078/`（README 逐项说明）。

### 19.28 a7c08e6e 复审：删除行按模块声明遮蔽、保存收尾后才进入下一步、启动成功的重试收尾、通话证据，服务连接失败需要处理，与设计对齐（2026-12-31）

用户提交并推送 a7c08e6e（本节以它为基线；当时工作区只有 KD-66／67 的 3 个文档文件，见 §19.27 末尾）。独立复审仍报告 4 项 P2，并要求按现行原件对齐服务连接与通话。本节的改动都未提交。

**四项 P2。**
- 删除行预览按模块声明遮蔽：
  - describe 子进程按已装环境，为复查要显示的每个文件给出应隐藏值的位置（只给位置，不给值）。判断规则与表单相同：声明为秘密（`SECRET`）、未定型的映射、没有已装包提供的部件设置。保存前的原文按当前配置判断（加载失败则全部隐藏），保存后的文字按保存后的配置判断。
  - `masked_credentials(..., hidden=)` 按位置遮蔽写在那里的值（引号、转义、多行块都按写法处理），行号和键名保留。
  - 复现：bundle 自己写的 MCP 服务器请求头 `X-Session` 带字面值，选择 tools 配置档后，复查的删除行原样显示这个值。
  - 回归：`test_saves.py` 新增一项；真实 Host 的路由测试中，页面显示该行已遮蔽，值在页面任何地方都不出现。
  - 同类问题：原文件文本页（`files.py` 的 `masked_credentials(text, known)`）也只按键名和已知凭据值遮蔽，从代码看同样会显示这种请求头。不在本轮四项之内，已报告，未改。
- 保存收尾失败时不提前进入下一步：
  - `SetupEditor.done()` 改为返回是否完成，即请求已在本机放下，且表单已重新读取。
  - `new.tsx` 的三处推进（保存后进入安装或凭据、安装后进入能力、能力安装后进入模型）和 `edit.tsx` 转入 Setup 都只在完成时推进。
  - 请求仍持有时显示 ProfileHold，[重试收尾] 读回后放下；表单未读出时显示 ProfileReload，读出后才继续。
  - 复现：放下保存请求的本机写入失败时，原来仍进入安装，并停在读取安装计划。
  - 回归：`setup-editor.test.ts` 新增一项；路由测试让放下那次写入失败，断言停在第 1 步，重试收尾后才进入安装。
  - 原写法“页面说‘这台设备未能保存你的选择’”对已保存成功的情况不准确，已改用 ProfileHold 的文案。
- 启动成功后的重试收尾：请求尚未读回时（`storage`、`accepted`、非 final 的 `unknown`），`finishStarted()` 先按操作、再按请求 ID 读回，读到成功后再放下请求和设置记录；不再次启动。
  - 回归：`bundle-setup.test.ts` 新增一项：离线重新打开后重试仍未知；连接恢复后重试即完成，启动只发过一次。
  - 曾另加“连接恢复时自动读回”，但变异检查表明没有测试覆盖，已删除，只保留经测试的按钮路径。
- 通话证据：
  - Host 报告的 execution 只说明进程状态（`running` 在子进程启动后就设置），没有参与者或媒体信息。
  - 因此删除 `callsOf`，启动后的页面一律显示“实际通话 · 尚未验证”。
  - 回归：页面测试逐一给出预留、分配前取消、已结束的 execution，都显示“尚未验证”。
  - 需要真实证据时，最小方案见设计交接第二节第 6 条，需另立工作。

**对齐。**
- 服务连接失败与部件检查失败一样需要处理，检查不通过；在这里无法核验的（`unverifiable`）和读不出服务声明的同样不通过。
  - 无法核验包括：代理需要凭据、经 HTTPS 或 SOCKS 等非 HTTP 代理、代理拒绝但没有说明原因。
  - 无法核验不给修复入口，App 显示“无法核验”，不说成无法连接。
  - 契约修订号 26，协议标识 `c33d831348ee775b`，契约录制文件按真实 Host 重新录制。
- 可达检查：
  - 依次尝试名称解析出的所有地址；
  - 代理的 CONNECT 应答读到首部结束为止（分片到达也能读出）；
  - 只有代理自己答复 502 或 504 才判为无法连接，其余都是无法核验。
- `remote_services`：MCP 声明设置中的每个服务器（`server=True`，按名称）；DeepResearch 声明 Tavily（`TAVILY_ADDRESS`，客户端也引用同一个定义）。搜索时随找随读的网页无法声明。
- 集成测试：首次 Setup 的测试 Host 原来会去连 api.openai.com 等外部服务。现在所有服务器都指向本机的监听，DeepResearch 关闭。
  - LiveKit 指向本机未监听的端口时检查需要处理，修复入口为凭据；指向监听后检查通过并保存结果。
- 设计：
  - 按原件实现 ProfileHold、ProfileReload、RRecord、RActive，以及 MChecked 的说明和“网络连接”的文字；
  - 仍不同的项：ServiceFix 中间页、BCheckFailed 的完整列表、“无法核验”无原件、RActive 的操作、通话证据；
  - 上一轮“需补原件”的 8 项和更早的 13 项逐项回读，每项写明当前状态，见交接文件 `design/differences-zh.md`。

**独立复审。** 由一个新的 agent 在这次改动的快照副本中只读代码复审，结论是没有阻断问题，另报告 3 项 P2、6 项 P3，以及一项范围外的 P2。逐项对照代码核实后处理如下：
- P2-1：请求在本机放不下时，页面不论请求是成功、失败还是未知，都显示“已保存”。
  - 修复：跟踪器的 `storage` 状态记下请求读到的结束方式（`ended`）；只有读到成功时才显示 ProfileHold，否则用中性文案。
  - 回归：页面测试、`avatar-control.test.ts`。
- P2-2：`format_failure` 丢掉了可达检查的原因。检查项和 CLI 只显示 “error: Unreachable” 和代码位置。
  - 修复：可达检查的两种失败都显示原因（原因从不含地址）；作为答复错误时带上服务名称，并给出检查网络、代理或地址的下一步。
  - 回归：`test_checks.py`。
- P2-3：没有读 `ALL_PROXY`。修复后按客户端的方式读取，SOCKS 代理判为无法核验。回归：`test_reach.py`。
- P3，已改：
  - 代理在 CONNECT 时重置连接，改判为无法核验；
  - 代理自己的域名解析失败时，文字说明是代理的域名；
  - 隐藏位置改为按 YAML 节点的行列给出。原来按键路径，会被输出清洗改写，原始键名和加载后的键名也可能不一致，从而失效变成显示；没有读到位置的文件，所有文字一律隐藏；
  - 没有读取到 Avatar 时，“Avatar 运行”写“已由这次设置启动”，不说正在运行；
  - 进入下一步的保存没有成功时，不清除待继续的记录；
  - MCP 服务器显示为“名称 · 主机”。
- P3，未改：MCP 服务器的修复入口仍在部件一步。它的服务器在引导步骤中不能编辑，只能改原文件。
- 范围外的 P2：原文件文本页（`configs.read`）仍只按键名和已知凭据值遮蔽，与前面报告的是同一问题，需要用户决定范围。

**检查（本地，针对未提交的改动，不是任何 SHA 的 CI）。复审修复后的最终结果。**
- Host：全部测试 1630 项通过。
- App：协议核对、类型检查（源码和测试）、lint 通过；单元与页面测试 89 组 1715 项通过；真实 Host 集成测试 11 组 102 项通过。
- 变异检查：Host 18/18、App 10/10 拦下。此前未拦下的“连接恢复时自动读回”，代码已删除。
- 静态检查、版本、协议、文档检查通过。
- 文档站本地构建：76 项测试，858 个地址。
- 检出状态：11 项忽略项，没有 `.pyc`。

**文档。**
- `docs/cli/config(-zh).md`：`--reach` 失败的含义、无法核验的情形，以及可连接只表示接受了连接。
- `docs/cli/host(-zh).md`：检查答复的结论、复查删除行的遮蔽规则。
- `docs/app/hosts(-zh).md`：推进条件、服务失败、通话尚未验证、重试收尾。
- `avatar-plugins/README(-zh).md`：MCP、DeepResearch 声明的服务。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-31-review-a7c08e6e/`（README 逐项说明，变异脚本，设计交接文件）。

### 19.29 c2c5115c 复审：带端口的 NO_PROXY、服务修复进入写着地址的设置、原文按模块声明遮蔽、代理应答完整才判定，设计清单合并（2026-12-31）

用户提交并推送 c2c5115c，它与 §19.28 交付的改动完全相同，本节以它为基线。开始时读到的 c2c5115c CI：文档站、macOS、Linux 包通过；iOS App 失败（据用户说明，是下载 pnpm 时 ECONNRESET，后续构建没有执行）；Quality 仍在运行。复审确认原四项 P2 已解决。本节的改动都未提交。

**一、带端口的 NO_PROXY。**
- 原来 `reach._proxy` 只按主机名调用 `proxy_bypass`。写成 `主机:端口` 的排除项因此被忽略：客户端直连，检查却走代理，代理答不出时判为无法核验，检查不通过。
- 修复：按连接服务的客户端（httpx 0.28）选择代理。
  - 每个 NO_PROXY 项是一条 URL 规则：IPv4、IPv6 和 localhost 不分协议，其余按 `*主机` 匹配；写了端口才比较端口，协议的默认端口视同未写。
  - 规则越具体越先匹配；`*` 表示全部直连。
  - 规则写法客户端读不出时判为无法核验。
- 回归：`test_reach.py` 用真实的 httpx 客户端和检查，分别连接本机的服务和本机的代理，对四种 NO_PROXY 写法比较两者走的路径，每种都一致。检查未通过就不能启用的规则不变。

**二、服务修复进入写着地址的设置。**
- 部件可以声明地址写在它的哪个设置（`ServiceAddress.setting`），检查项的位置就是这个设置：
  - MCP 为 `servers.<名称>.url`；
  - 语音的自有服务器为 `init_config.base_url`；
  - 任务的自有服务器为 `extra.base_url`。
- App 的 `repairAt` 依次判断：
  - 设置在某一步中：进入那一步；
  - 编辑页有输入这个设置的字段：进入编辑页并定位到该字段；
  - 都没有：进入它所在文件原文的那一行（例如 MCP 的 URL）；
  - 仍无法定位的才进入部件一步。
- 从设置打开的文件原文页（`setup=1`）保存、放下请求并重新读取后，回到这次设置，由本人重新检查。
- 原位置、配置和 Setup 进度都保留；没有针对 MCP 的专门跳转。按用户意见省去 ServiceFix 中间页。
- 回归：
  - `bundle-setup.test.ts` 用录制的表单覆盖每一种去处；
  - 首次 Setup 的集成测试：真实 Host 上的 MCP 服务器指向本机关闭的端口，检查项为 `service:tools.mcp.servers.docs.url`，按 Host 给出的表单定位到它的配置档和行；
  - 页面集成测试：从设置打开原文页，保存后回到设置。
- 发现并修正一个已有问题（第二项被它挡住）：值为 `null` 的凭据键（`api_key: null`）也被遮蔽。结果新建的 tools、memory、persona 配置档原文都不能编辑。
  - 修复：键名规则只作用于写成文字的值。
  - 回归：`test_home.py`。

**三、原文件文本页按模块声明遮蔽。**
- `configs.read` 由 describe 子进程给出要隐藏的位置（`read` 请求）：
  - bundle 按它自己判断；配置档按每个引用它的 bundle 判断；
  - 没有 bundle 引用它、bundle 读不出或加载失败时不给位置，只有凭据名称原样显示，其余文字一律遮蔽；
  - 凭据名称：只引用环境变量（`${oc.env:NAME}`，没有默认值）或 `<NAME>`，单独写或写在协议之后，在任何判断下都不遮蔽。
- 有被遮蔽的内容时，原文页不可编辑，并说明原因：按声明找到凭据时请改用凭据存储；判断不了时请在 Host 上编辑。占位文字因此不会被写回配置。
- 回归（`test_forms.py`）：
  - 字面的 `X-Session` 被遮蔽，不论键名是什么；
  - 引用凭据名称的请求头原样显示，文件仍可编辑；
  - 声明读不出时，什么都不显示，文件不可编辑。
- 代价：每次读取都启动子进程并加载 bundle，配置档约 1.5 秒。
  - App 只在原文页读取，每次读一个文件。
  - 真实 Host 的集成测试原来同时读取十几个配置档，超过了 App 10 秒的应答时限，已改为逐个读取，与 App 的读法相同。
- `setup_command` 移到 `configuration/commands.py`，供 Setup 和配置读取共用。

**四、代理应答完整才判定。** 只有在 ANSWER（8192）字节内收到完整的首部，状态行和每个首部行都合法，才按状态码判断 CONNECT；首部超长、没有结束、行不合法或状态码不合法都判为无法核验。回归：`test_reach.py` 四种情形。

**契约。** 修订号 27，协议标识 `9ca2310f49bfdc2f`，录制文件按真实 Host 重新录制。

**五、设计。**
- 按原件改了 App 文字：
  - BCheckFailed：“Studio 需要处理”“1 项需要处理”；有服务未能连接时，显示“请检查网络或修改服务器地址，然后重新检查。”，操作为 [修改服务器地址]；
  - RActive：“实际通话”，说明为“网络可达只说明能建立连接，未验证登录或实际调用。”
- 交接文件按最新原件重新核对：
  - RRecord、RActive 和 07A 的“本机收尾失败或设置未读回，回到原步骤重试”已覆盖结果不明和 Avatar 尚未读到的情形，原来的“缺原件”结论撤销；
  - RActive 的操作已一致（打开 Avatar）；
  - 两份旧清单（9 项和 13 项）合并为一份，每项写明状态和节点，不重复登记。
- 仍不同的项：
  - “无法核验”没有原件；
  - BCheckFailed 的“查看全部结果”、RActive 的“网络连接 · 详情”没有对应入口；
  - 文件原文这条修复路径没有原件；
  - 其余见交接文件。

**六、测试整理。**
- 删除只固定 Tavily 标题文字的断言，保留它不是可修复服务器这一行为断言。
- 页面测试的断言随新文字更新，并新增“修改服务器地址”调用修复的测试。
- `test_saves.py` 中两处调用原 `read_config` 签名的测试已迁移。
- `test_host_service.py` 的 `channels` 夹具原来没有禁止写字节码的环境，读取原文时启动的子进程因此写出了 576 个 `.pyc`。已补上，这些文件已删除。

**检查（本地，针对未提交的改动，不是任何 SHA 的 CI）。**
- Python：Host、Agents、Voice 的全部测试 1837 项。全量运行中有 2 项失败，都是上面迁移的旧签名调用；迁移后该文件 38 项通过，`test_host_service.py` 54 项通过。
- App：类型检查（源码和测试）、lint 通过；单元与页面测试 89 组 1716 项通过（含契约测试 8 项）。
- 真实 Host 集成测试：两次完整运行都是 11 组 103 项通过，第二次运行后检出状态不变。
- 契约录制文件来自最后一次录制运行：写录制文件的 host、operations、setup 三组全部通过。
- 录制运行中出现过的失败：
  - 第一次：同时读取配置档超时，已改为逐个读取（见第三项）；页面测试中一项启动失败的行仍显示“正在启动”。
  - 第二次：配对测试的地址不一致（localhost 与 127.0.0.1）。
  - 第三次：页面测试中一项找不到“管理访问已允许”的行。
  - 三项后来都没有复现：配对测试单独运行两次，9 项都通过；页面测试单独运行，15 项通过；两次完整运行也都通过。本轮没有改动配对、启动失败的显示和访问页。
- 变异检查：Host 11/11、App 4/4 拦下。
- 静态检查、版本、协议、文档检查通过。
- 文档站本地构建（克隆副本）：76 项测试，858 个地址。
- 检出状态：11 项忽略项，没有 `.pyc`。

**剩余问题。**
- 原文读取慢了约 1.5 秒（见第三项）。
- 第五项中仍不同的项待设计确认。
- 通话证据仍是工程缺口。
- 真实远程 LiveKit 登录授权验证，要等复审通过、最终 SHA 的相关 CI 通过之后再进行。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-31-review-c2c5115c/`（README、变异脚本、设计交接文件、本地日志）。

### 19.30 6fa4c7b1 复审：服务地址在可编辑字段中修复、无法核验按原因显示、全部结果与检查详情、编辑页打开原文保留设置上下文（2026-12-31）

用户提交并推送 6fa4c7b1，它与 §19.29 交付的改动完全相同，本节以它为基线。复审确认 NO_PROXY、代理应答和原文凭据遮蔽三项已通过复验，保留。

开始时读到的 6fa4c7b1 CI：Quality、文档站、Linux 包、iOS App 通过；macOS bundle 失败，原因是 15 分钟内没有分配到 macOS runner（“not acquired by Runner”），任务被取消，构建没有执行。本节的改动都未提交。

**一、服务地址在可编辑字段中修复（关闭 P2）。**
- 原因：MCP 的 `servers` 是由同一个模型给出条目类型的映射，App 的表单模型把它整体当作只能改原文的设置，地址没有字段。修复入口于是进入文件原文；文件含内联凭据时原文只读，只能在“表单中修复 → Servers → 同一只读原文”之间来回。
- Host 不用改：表单已明文给出 `servers.<名称>.url`，请求头整体遮蔽；按路径保存只改这一行，修订号检查、遮蔽值拒绝和凭据拒绝都已在保存路径中。本轮在真实 Host 上实测确认了这一点。
- App 的修复：
  - 通用表单模型（`form-model.ts`）：映射的 schema 为 `additionalProperties`、条目是带属性的对象时，按读到的值逐条显示已写的条目，每条是一组按条目 schema 给出的字段，标题用键名；整个映射另有一行进入原文（增删条目）。文本映射（如请求头）和遮蔽的整体仍不是字段。
  - `repairAt`：服务项（`reachability`）有可编辑字段时，返回 `{kind: "field", server: true}`；没有字段、服务商自己的地址或无法核验时返回 null，只给 [重新检查]，不进入文件原文或部件页。设置项被拒且没有字段时，仍进入原文的那一行。
  - 编辑页新增“修改服务器地址”视图（`server`，路由参数 `server=1`）：只显示这个地址、服务器名称（条目名）和保存位置；[查看修改] 进入已有的审阅和保存流程，审阅页的“返回编辑”回到这一页；[取消] 只撤回这一项改动，然后回到设置。
  - 保存后 [继续设置] 先放下请求并读回表单，再回到同一 Host、配置和 Setup，不自动重新检查。
- 回归：
  - `bundle-setup.test.ts`：每一种去处，包括有条目的 MCP 地址进入字段，没有字段、表单未读、无法核验时返回 null；
  - `host-setup-edit.test.tsx`：地址页的内容、只改地址、审阅后返回、取消；中文页面没有英文残留；条目映射的字段和遮蔽的请求头；
  - `test_saves.py`（Host，CI 会跑）：同文件写着 `X-Session` 时保存地址，只有那一行改变，凭据保留且不出现在任何应答中；遮蔽值回写被拒，文件不变；
  - 首次 Setup 集成测试（真实 Host）：地址错误＋同文件内联凭据。修复入口进入字段，保存后文件只改地址一行，页面状态和本机记录中都没有秘密；读回后重新打开的 Setup 仍是原来的检查结果，没有新的检查请求；之后的检查在修好的地址上通过；
  - 页面集成测试（真实 Host）：从 Setup 修复入口进入地址页，修改、审阅、保存、[继续设置] 回到设置，没有发出检查请求；
  - 保存失败、修订冲突和结果未知沿用已有的保护和测试（`setup.integration.test.ts` 等），本轮没有改动它们。

**二、四项 P3。**
- **“无法核验”按实际原因显示。** 失败项全是无法核验时，标题为“暂时无法核验连接”，说明为“当前连接方式暂时无法核验。请在“<Host>”上更换网络后重新检查。”，操作为 [重新检查] [返回设置]。原因混合时各写一句：
  - 自有服务器无法连接且有字段：请检查网络或修改服务器地址；
  - 服务商地址或没有字段的服务器：请检查“<Host>”的网络；
  - 需连接的服务读不出：状态为“无法读取”，不说成无法连接。
- **“查看全部结果”与“检查详情”。**
  - 检查失败页的列表末行为“查看全部结果”：按下列出全部检查项，再按“只看待处理项”恢复原来的列表；重新检查后回到只看待处理项。
  - 运行页的“网络连接 · 详情”打开检查详情：配置检查、网络连接（只确认能建立连接）、Avatar 运行，以及实际通话尚未验证；[返回检查结果] 回到运行页原来的状态，另有 [返回设置]。运行页和检查详情的副标题改为“<Host> · <配置>”。
- **编辑页打开原文时保留 `setup=1`**：从进行中的设置打开的编辑页，再打开文件原文仍属于这次设置。回归：页面集成测试。
- **设计差异清单**：按最新原件重新核对，撤销“无法核验缺原件”，统一最终节点、按钮、返回目标和中英文，见交接文件。

**契约。** 没有变化，仍为修订号 27、协议标识 `9ca2310f49bfdc2f`；本轮没有改 Host 代码，录制文件未重录。

**设计。**
- 一致或已撤销：
  - BUnverified（`6934:334879`）与 App 一致，“无法核验缺原件”撤销；
  - ServerAddress（`6920:276492`）→ EFieldsCheck → Save → ESaved 的去处一致，省略中间说明页；
  - “查看全部结果／只看待处理项”原位切换一致；
  - RActive 的“网络连接 · 详情”到 CheckScope（`6902:275760`）一致。
- 仍不同：
  - ServerAddress 的“保存位置”，App 写实际文件；
  - App 把 EFieldsCheck 和保存确认合成已有的审阅页，ESaved 的按钮不同；
  - 结果页展开后的“设置 · 详情”、MChecked 的“配置和模型 · 详情”未做；
  - 检查项点开说明：App 始终显示；
  - 文件原文从设置进入的路径；
  - 其余沿用上轮的项。

**检查（本地，针对未提交的改动，不是任何 SHA 的 CI）。**
- App（最终代码）：类型检查（源码和测试）、lint 通过；单元与页面测试 89 组 1718 项通过。
- 真实 Host 集成测试：
  - 全部集成测试完整运行一次：11 组 104 项通过；
  - 这次运行期间又改了运行页副标题和检查详情的一处中文文案，所以在最终代码上重跑了受影响的页面和首次 Setup 集成测试，18 项通过。
- Host：`test_saves.py` 39 项通过（含新增一项）；ruff 检查和格式通过。只改了 Host 的测试，没有跑 Host 全量测试。
- 变异检查：Host 2/2、App 11/11、路由 1/1（页面集成测试）拦下。
- 文档检查 108 篇，0 问题；文档站本地构建（克隆副本）：76 项测试，858 个地址；`git diff --check` 通过。
- 检出状态：11 项忽略项，没有 `.pyc`，没有未跟踪文件。

**剩余问题。**
- 第二项“设计”中仍不同的项待设计确认。
- 通话证据仍是工程缺口。
- 真实远程 LiveKit 登录授权验证，要等复审通过、最终 SHA 的相关 CI（含 iOS、macOS）实际执行并通过之后再进行。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-31-review-6fa4c7b1/`（README、变异脚本、设计交接文件、本地日志）。

### 19.31 25162a86 复审：单地址修复只提交这一项、核对页显示地址变化与凭据去向、两处“详情”接到检查详情（2027-01-01）

用户提交并推送 25162a86，它与 §19.30 交付的改动完全相同（差异的 SHA-256 一致），本节以它为基线。本节的改动都未提交。

**一、单地址修复只提交这一项（关闭 P2）。**
- 复审复现的问题：草稿中留有 `calendar.url` 的旧修改时，进入 `docs.url` 的地址页，检查和保存会把两个地址一起提交，与页面“其他设置保持不变”的说明不符；[取消] 用的是撤回，进入前已有的这个地址的草稿也会丢失。
- 编辑器（`setup-editor.ts`）可以只编辑一项设置（`only`，地址页的位置，由路由的 `server=1` 和 `focus` 给出）：
  - 检查和保存只包含这一项的修改（`onlyAt`），草稿中的其他修改保持原样；
  - 检查的结果绑定它所依据的草稿：草稿此后有任何变化，或文件被重新读取并合并，结果作废，必须重新检查才能保存；检查进行中草稿变了，答复也不采用；
  - [取消] 恢复进入页面时草稿中的这一项（`restore`、`putBack`）：此前已有的修改放回，没有就去掉，其他修改不变。
- 保存成功只放下这次发送的内容（`unsaved`），对整份草稿的保存也一样：
  - 依据是这台设备保存的请求正文（`HostOperations.body`），按路径和值逐项去掉已发送的修改和配置档选择；不论哪个页面接手结果，App 重启后也一样；
  - 其余修改随后合并到保存后的文件上（`rebase`），继续作为草稿保留，不算已保存；
  - 请求正文已不在这台设备上（会话已结束）时不放下任何内容，只靠合并去掉文件中已经如此的修改。
- 回归（真实控制器）：
  - `setup-editor.test.ts`：只检查和保存这一项、保存后其他修改保留且合并到新修订上；结果丢失、重启后由整份草稿的编辑页接手时仍只放下发送的内容；取消恢复进入时的草稿（有和没有旧修改两种）；检查后修改、检查中修改、文件重新读取后都不能保存；修订冲突只留下这一项待决定，其他修改保留；
  - 首次 Setup 集成测试（真实 Host）：同一服务器的另一项设置（`max_in_flight`）留有旧草稿，地址保存后文件只改地址一行，旧草稿仍在、合并到新修订上，文件中没有它；
  - 页面集成测试（真实 Host）：另一台服务器的地址留有旧草稿；本地址先有草稿，再次进入后修改并取消，恢复为进入前的草稿；然后修改、核对、保存、继续设置。文件只改这一行，另一台服务器的草稿仍在且未写入文件，页面和本机记录中都没有秘密，没有发出检查请求。

**二、核对页的地址信息（复用已有的审阅和保存页面，不增加确认次数）。**
- 地址页的核对页显示：当前地址、新地址、共用此设置的配置（这次保存影响的配置）、凭据“保存在<Host> · 不会显示”，并提醒保存后将通过新地址连接此服务，已保存的凭据也可能发送到这里。凭据值从不显示。
- 检查之后草稿有变化时，核对页显示“检查后有变化”，只给 [重新检查] [返回编辑]，不提供保存。
- 文件中的地址在填写之后已有变化时，按 AddressConflict 并排比较“你填写的地址”和“<Host> 上的最新地址”：[核对我的修改] 保留填写的地址并重新检查，[保留最新地址]，[稍后处理] 回到设置。其他设置的冲突不在这里决定，也不阻止这个地址的核对。
- 保存后仍有其他草稿时，已保存页说明“还有 n 项修改作为草稿保留在本机”。
- 地址页的说明按最新原件改为“只修改此地址。已保存的凭据保持不变，不会显示。”。
- 回归：`host-setup-edit.test.tsx`（地址页、核对页、检查后有变化、地址冲突、其他设置的冲突、保存后的草稿说明、中文页面没有英文残留）。

**三、两处“详情”接到检查详情。** 本轮会话列表里没有设计 agent 的会话，按 Figma 中最新原件和原型跳转核对：
- 检查失败页显示全部结果时，配置校验那一行为“设置 · 详情”；检查通过页第一行为“配置和模型 · 详情”。两处都打开与运行页相同的检查详情。
- 检查详情的内容按入口取值：配置检查的结果、当时的网络连接（全部可达为“可达 · 仅确认能建立连接”，否则为几个中几个）、检查不会启动的 Avatar 为“尚未验证”，以及尚未验证的通话。
- [返回检查结果] 回到原结果页，保留“查看全部结果”的展开状态；[返回设置] 回到 Setup 首页，与原件跳转一致。
- 回归：`host-setup-first.test.tsx`。
- 已通过的地址修复、无法核验、全部结果切换、网络详情和返回原 Setup 保持不变。

**四、测试整理。** 删去上轮一条只固定副标题写法的断言；上轮地址页的页面测试改写为行为测试，不再固定说明文案。

**契约。** 没有变化，仍为修订号 27、协议标识 `9ca2310f49bfdc2f`；本轮没有改 Host 代码。

**设计。** 合并清单见证据目录 `design/differences-zh.md`：
- 一致：两处“详情”、单地址只提交这一项、核对页的地址信息、地址冲突、地址页说明；
- 已接受（用户确认）：保存位置显示实际文件、合并审阅页面、检查说明直接显示；
- 仍不同：“检查后有变化”没有原件、已保存页的“未保存的修改”一行、保存后的读回页（AddressRead）、文件原文从设置进入的路径，以及沿用的旧项。

**检查（本地，针对未提交的改动，不是任何 SHA 的 CI；25162a86 的结果不用来证明本轮修复）。**
- App（最终代码）：类型检查（源码和测试）、lint 通过；单元与页面测试 89 组 1723 项通过。
- 真实 Host 集成测试，只跑受影响的四组（首次 Setup、页面、Setup 编辑、长操作）：最终代码上 34 项通过。修改过程中另跑过两次（18 项、16 项），均通过。
- 变异检查：
  - App 第一次 16/17 拦下。没有拦下的是保存时再比一次“检查所依据的草稿”的守卫：草稿每次变化都会作废检查，进行中的检查答复也不会套用到变化后的草稿，所以这个守卫走不到。已删去它和对应字段，没有为它补测试；
  - 删去后重跑 App 16/16 拦下；
  - 集成 2/2 拦下：路由不再限定这一项（页面集成测试）、保存后放下整份草稿（首次 Setup 集成测试）。
- 文档检查 108 篇，0 问题；`git diff --check` 通过；文档站本地构建（克隆副本，提交只在副本中，已删除）：76 项测试，858 个地址。
- 检出状态：11 项忽略项，没有未跟踪文件；虚拟环境之外没有 `.pyc`，本轮也没有新增。
- 没有改 Host 代码或测试，Host 测试本轮没有运行；没有做桌面或真机核验。

**剩余问题。**
- 设计中仍不同的项待设计 agent 确认。
- 通话证据仍是工程缺口。
- 本轮改动只涉及 App 的服务、页面、文案和测试，不在 iOS App、macOS bundle 工作流的路径过滤内；最终提交后这两个工作流需要手动运行，并核对运行的实际 SHA。
- 真实远程 LiveKit 登录授权验证，要等复审通过、最终 SHA 的相关 CI（含 iOS、macOS）实际执行并通过之后再进行。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-31-review-25162a86/`（README、变异脚本、设计交接文件、本地日志）。

### 19.32 a7f52003 复审：保存恢复时不误删未发送的草稿、地址冲突后的取消与保留最新地址、两处详情的内容（2027-01-01）

用户提交并推送 a7f52003，它与 §19.31 交付的改动完全相同（差异的 SHA-256 一致），本节以它为基线。本节的改动都未提交。

**一、保存恢复时不误删未发送的草稿（P2）。**
- 复审复现的问题：本机有两项修改，只保存其中一项；App 重开时读回保存成功的结果，草稿暂时读不出。编辑器把读取失败当作没有草稿，生成了空草稿；随后保存收尾按“放下发送的内容”处理这份空草稿，删掉了原记录，另一项未发送的修改丢失。
- 编辑器（`setup-editor.ts`）分清三种情况：
  - 尚未读取：`draft` 为 null；
  - 读取失败：`draft` 仍为 null，`kept` 为 `unreadable`。不显示、也不新建草稿，不写入、不删除原记录，提示保留到读取成功为止；
  - 确认没有草稿：才生成不含修改的草稿。
- 保存成功后的本机收尾（`SaveFinish`、`#finishSave`）：
  - 先读出草稿（读取失败即停），去掉这次保存发送的内容，把剩下的写回（不剩时删除记录）；写入失败也停；
  - 只有收尾完成，`done()` 才放下这次请求。未完成时请求保留，因为放下请求的依据就是请求正文；
  - 未完成期间不能修改草稿；Host 已保存的事实照常显示；
  - 重试（重新读取）只做本机收尾，不再发送保存请求。
- 页面：
  - 编辑页和设置步骤页在草稿读不出时显示“无法读取草稿”，只给 [重新读取]／[重试] 和返回；
  - 已保存页在本机收尾未完成时说明原因，只给 [重新更新草稿] 和返回设置，不提供继续设置或编辑。

**二、地址冲突后的取消与“保留最新地址”（P2）。**
- 复审复现的问题：已有地址草稿 → 本次修改 → Host 被另一端修改，产生冲突 → 取消 → 重开 → 选择“保留最新地址”，旧草稿仍可提交，核对页的“当前地址”也已过时。原因是取消直接放回进入前的修改（带着旧的依据值），而冲突还在，同一路径留下了两份矛盾的状态。
- 同一设置的修改、冲突和依据值统一处理（`draft.ts`）：
  - 抽出合并规则 `merged`，`rebase` 和取消共用；
  - 取消（`putBack`）先去掉这个位置的修改和冲突，再把进入前的输入按最新读取合并：依据值未变则保留，文件已经如此则去掉，否则留待决定；
  - 填写（`setValue`）和撤回（`revert`）同时去掉这个位置的冲突，新填的值以最新读取为依据；
  - 进入页面时记下的输入也包括待决定的冲突中本人的那一份；
  - “保留最新地址”放下先前的输入，不再有可提交的内容；
  - 核对页的“当前地址”取自表单最近一次读取（`formValue`），不再取修改记录里的依据值。

**三、两处详情的内容。** 入口和返回后保持展开状态上轮已通过，保留。内容按用户给出的项，取自这次检查的实际结果：
- 失败页“设置 · 详情”（分组“设置”）：配置、所需部件（全部通过时为“通过 · n 个部件”，否则列出需处理的部件）、所需凭据。
- 通过页“配置和模型 · 详情”（分组“配置和模型”）：配置、模型与依赖、网络连接。
  - 检查通过后请求随即放下，所以把配置和模型与依赖两项的结果随设置记录保存（`SetupFlow.checked.results`，旧记录读作 null）；
  - 没有结果的旧记录显示“未知 · 这台设备没有保存这项结果”，不当作通过。
- 运行页“网络连接 · 详情”的分组标题按最新原件改为“网络连接”。
- Figma 的 CheckScope 原件仍只有网络一版，两种详情的原件已列入设计差异清单待补。（§19.33 更正：此结论已撤销，Figma 已用条件状态覆盖。）

**四、回归。**
- 复现（证据目录 `scripts/repro.test.ts`，只用两个版本都有的接口）：在 a7f52003 上两项都失败——未发送的修改丢失；“保留最新地址”后旧地址仍被送去检查。在本节代码上两项都通过。
- 真实控制器（`setup-editor.test.ts`）：
  - 恢复成功结果时草稿读不出，以及草稿写不进，两种情况都不新建、不覆盖、不删除，请求保留；重试后只放下发送的内容，不再发送；
  - 打开时草稿读不出：不显示、不能修改，读取成功后恢复；
  - 冲突后取消、重开、保留最新地址、重新填写，同一设置始终只有一份状态；重开后立即取消，冲突原样保留。
- 页面：编辑页和设置步骤页的“无法读取草稿”；已保存页的收尾提示和操作；核对页的当前地址取自最近一次读取；两种详情的各行内容。
- 真实 Host：
  - Setup 编辑集成测试：两项修改、只保存一项且答复丢失，重启时草稿读不出，Host 的保存保留、原记录不变、请求保留；重新读取后只留下另一项修改，Host 只收到一次保存；
  - 页面集成测试：另一台服务器的地址留有旧草稿，本地址的旧草稿被再次修改后，Host 的文件被另一端改动，核对时冲突、返回编辑、取消；重开后比较、保留最新地址，没有可提交的内容；重新填写后核对页的当前地址为最新地址，保存只改这一行，其他草稿保留，返回原 Setup，没有自动检查；
  - 首次 Setup 集成测试：检查通过后，设置记录保存了配置和模型与依赖两项的结果。

**契约。** 没有变化，仍为修订号 27、协议标识 `9ca2310f49bfdc2f`；本节没有改 Host 代码。

**设计。** 合并清单见证据目录 `design/differences-zh.md`：本轮关闭两处详情的内容、地址冲突后的取消与保留最新地址；新增“无法读取草稿”“已保存但本机草稿尚未更新”和两种详情页缺原件（§19.33 更正：此结论已撤销，Figma 已用条件状态覆盖。）；其余仍不同的项重新登记。

**检查（本地，针对未提交的改动，不是任何 SHA 的 CI；a7f52003 的结果不用来证明本节修复）。**
- 复现：在 a7f52003 上 2 项都失败，在本节代码上 2 项都通过。
- App（最终代码）：类型检查（源码和测试）、lint 通过；单元与页面测试 89 组 1729 项通过。
- 真实 Host 集成测试，只跑受影响的三组：
  - Setup 编辑、首次 Setup 两组共 14 项通过；
  - 页面一组第一次有 1 项失败：测试按“我的 Mac”找冲突比较页的一行，而测试环境中 Host 名为“Host A”。改为按实际 Host 名查找后，17 项全部通过。
- 变异检查：
  - App 第一次 14/15 拦下。没拦下的是“填写时不去掉同一位置的冲突”，补了对草稿规则的直接测试后，单独重跑这一项被拦下；
  - 真实 Host 3/3 拦下：草稿读不出时照常收尾、取消时不按最新读取合并、通过的检查不保存结果。
- 文档检查 108 篇，0 问题；`git diff --check` 通过；文档站本地构建（克隆副本，提交只在副本中，已删除）：76 项测试，858 个地址。
- 检出状态：11 项忽略项，没有未跟踪文件，虚拟环境之外没有 `.pyc`。
- 没有改 Host 代码或测试，本节没有运行 Host 测试；没有做桌面或真机核验。

**剩余问题。**
- 设计清单中仍不同的项待设计 agent 确认，其中三项本轮新增：两种详情页、草稿无法读取、已保存但本机草稿尚未更新，都缺原件。（§19.33 更正：此结论已撤销，Figma 已用条件状态覆盖。）
- 通话证据仍是工程缺口。
- 本节改动不在 iOS App、macOS bundle 工作流的路径过滤内，最终提交后需手动运行这两个工作流，并核对运行的实际 SHA。
- 真实远程 LiveKit 授权和项目 key 创建，要等复审通过、最终 SHA 的相关 CI（含手动补跑的 iOS App、macOS bundle）实际通过之后再进行。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2026-12-31-review-a7f52003/`（README、复现与变异脚本、设计交接文件、本地日志）。

### 19.33 34702547 复审：“没有部件”只按实际结果判断，撤销“三项缺原件”的结论（2027-01-01）

用户提交并推送 34702547，它与 §19.32 交付的改动完全相同（差异的 SHA-256 一致），本节以它为基线。复审结论：§19.32 的两项 P2（保存恢复时误删未发送草稿、地址冲突后的取消与保留最新地址）已通过独立复审关闭，没有新增 P1/P2；契约仍为修订号 27、协议标识 `9ca2310f49bfdc2f`。本节只做两项 P3，改动都未提交。

**一、“没有部件”只按实际结果判断。**
- 原因：配置最初就加载失败时，Host 不会生成部件检查项；“设置 · 详情”把“没有部件检查项”当成了“没有部件”。
- 修复（`BundleSetupScreen.tsx` 的 `partsOf`）：没有部件检查项时，只有配置检查通过，才显示“没有部件”；否则显示“未检查”。有部件检查项时的显示不变。
- 回归（`host-setup-first.test.tsx`）：
  - 配置加载失败：所需部件、所需凭据都显示“未检查”；
  - 配置通过但没有部件：显示“没有部件”；
  - 正常的部件结果沿用已有断言。
- 变异检查 2/2：改回“一律没有部件”和改成“一律未检查”都被拦下。

**二、撤销“三项缺原件”的结论。** §19.32 和那一轮的差异清单写“无法读取草稿”“Host 已保存但本机草稿尚未更新”和两种检查详情缺原件，这不对：Figma 已用条件状态覆盖这三项。§19.32 中对应的三处已标注更正。最终节点、状态和返回目标如下（会话列表中仍没有设计 agent，经交接文件同步）：
- **两种检查详情**：都是 CheckScope（ZH `6902:275760`，EN `6902:275721`）的条件状态，由入口行设置变量 `Setup/Checks/Result details source`（通过为 0，失败为 1）和各行文案：
  - 通过页入口：MChecked 第一行（ZH `I6554:153615;6554:153585`，EN 在 `6554:153576` 内）；
  - 失败页入口：BCheckFailed 显示全部结果时的第一行（EN `6648:205606`）；
  - 返回：[返回检查结果] 按条件回到原结果页；[返回设置] 到 Setup 首页（ZH `6285:65446`，EN `6285:65298`）。
- **无法读取草稿、Host 已保存但本机尚未收尾**：都是 AddressRead（ZH `6950:278216`）的条件状态：
  - 保存后草稿读不出（状态 R，`Local draft needs reading`）：本机草稿 · 暂时无法读取，[重新读取] [暂时离开]；
  - 编辑前草稿读不出（`Reading draft before editing`）：标题“暂时无法读取本机草稿”；
  - 本机记录写不进（状态 L）：本机进度 · 记录尚未更新，[重试更新进度] [暂时离开]；
  - [暂时离开] 回到 Setup 首页。
- App 与这些状态的结构一致（同样的入口、条件和返回检查结果）。文案和个别返回目标与原件不同，按“不再扩大 Setup 改造范围”没有改，逐项登记在交接清单中待设计 agent 确认。本节没有为记录同步新增页面，也没有改契约。

**检查（本地，针对未提交的改动，不是任何 SHA 的 CI；34702547 的结果不用来证明本节修复）。**
- App：类型检查（源码和测试）、lint 通过。
- 受影响的页面测试和样式检查（`host-setup-first`、`app-pages`、`accessibility`）：3 组 66 项通过。
- 变异检查 2/2 拦下。
- 文档检查 108 篇，0 问题；`git diff --check` 通过。本节只改了内部日志，没有改发布的文档，所以没有构建文档站。
- 检出状态：11 项忽略项，没有未跟踪文件，虚拟环境之外没有 `.pyc`。
- 没有运行的：App 全量测试、集成测试、Host 测试（本节只改了一处显示判断和它的页面测试），以及桌面或真机核验。

**剩余问题。**
- 交接清单中的文案和返回目标差异待设计 agent 确认；通话证据仍是工程缺口。
- 最终提交后，iOS App、macOS bundle 两个工作流不在路径过滤内，需手动运行，并核对运行的实际 SHA、运行记录和执行结果；之后才开始真实远程 LiveKit 验证。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2027-01-01-review-34702547/`。

### 19.34 26c38cff 之后：交接与返回路径、最终 SHA 的 CI、真实远程验证中发现的两个缺陷（KD-68、KD-69）（2027-01-01）

用户提交并推送 26c38cff，它与 §19.33 交付的改动完全相同，本节以它为基线。复审结论：没有新增 P1/P2。本轮有三件事：
- 完成交接，核对返回路径；
- 核对最终 SHA 的 CI；
- 真实远程 LiveKit 登录授权验证。完整的端到端手动验证留到 0.7.0 收尾。

**一、交接与返回路径。**
- 代码已经符合规则，没有改代码：
  - 在进行中的 Setup 里，进入地址编辑、草稿读取或本机收尾页，返回同一 Host、同一配置原来的 Setup，保留所在步骤；其他入口返回该 Host 的 Setup 首页；
  - 返回不清除草稿、原请求或恢复记录，也不自动保存、检查、启用或启动。
- 交接清单在证据目录的 `design/handoff-zh.md`：
  - 关闭“P3 工程待修”和“缺原件”的旧表述；
  - 列出按钮与返回目标；
  - 请设计 agent 把“暂时离开”的目标改为按入口区分。

**二、26c38cff 的 CI（逐项核对了运行的 SHA、步骤和结果）。**

| 工作流 | 运行 | 触发 | 结果 |
| --- | --- | --- | --- |
| Quality | 53013216114 | 推送 | 成功：scope 5/5、build 11/11、lint 13/13、app 14/14；install 按范围跳过 |
| Linux package | 53013216144 | 推送 | 成功：app 10/10、build 10/10、verify 14/14 |
| macOS bundle | 53015264995 | 手动 | 成功：15/15 |
| iOS App | 53015261144 | 手动 | 成功：18/19，跳过的一步只在失败时运行 |

**三、远程验证的准备。**
- 沙箱：`/home/ecs-user/alphaavatar-livekit-sandbox/`，HOME、安装和存储的凭据都在其中，不读取真实 Host 的配置和现有凭据。
- Host：由 26c38cff 的 Linux 安装包安装，以 `host start --bind 0.0.0.0 --port 8193 --url https://8.219.221.140:8193` 运行，使用 Host 自己的证书。
- 接入方式（用户选择）：
  - 安全组临时放行 TCP 8193，只允许用户的 IP；
  - 用户的 Mac 从 26c38cff 构建 macOS 桌面 App（ad hoc 签名）；
  - 不用 SSH 隧道。
- 测试项目：用户指定的专用测试项目。到本节结束，还没有开始 LiveKit 登录，也没有创建 key。

**四、配对时发现的两个缺陷。**
- **KD-69，无法粘贴邀请。**
  - 现象：Mac App 只有状态栏菜单，没有菜单栏菜单。AppKit 只经由菜单项发送快捷键，所以文本框不响应 ⌘V 等快捷键。
  - 用户只能改用“输入详细信息”，手动填写地址和配对码。
- **KD-68，连不上公网 IP 上的 Host。**
  - 现象：App 显示 “Cannot reach 8.219.221.140:8193 · Nothing answered at its addresses”，失败很快。
  - 服务器上能看到 TCP 连接已经建立，但 Host 没有收到任何请求。
  - Mac 上的排查：系统代理全关；nc 连通；`curl -k` 返回 200；不加 `-k` 时报自签名证书。
  - 用 TransportProbe 复现（两个 bundle：App 自己的 ATS，和关闭 ATS 的对照）：
    - App 的 ATS 下，observe 和单用 URLSession 都失败；
    - 单用 URLSession 时，委托被调用，公钥也匹配（`asked: true`、`matched: true`），ATS 仍以 `NSURLErrorDomain -1200` 拒绝；
    - 关闭 ATS 后两者都返回 200，读到的公钥与邀请一致。
  - 结论：`NSAllowsLocalNetworking` 不覆盖公网 IP 地址。§117（App 批次 2 日志）依据 Apple 文档认为这个键覆盖“IP 地址”，这个说法在公网地址上不成立；KD-64 和 `docs/app/hosts*.md` 依据的正是它。已在 KD-64 中加了更正说明。
  - 我先前的推断（ATS 在公钥固定逻辑生效之前就拒绝）也不对：固定逻辑生效了，而且匹配。
- **用户的决定：** 不用域名或别的方式绕过，要找对任何普通用户都有效的办法；这已经属于缺陷，可以改代码，之后重新提交验证。

**五、修复（未提交）。**
- **KD-68：**
  - 直连路线上、由固定公钥判断或只观察的 HTTPS 交换，不论地址是 IP、本地名称还是 DNS 名称，一律改经 Network.framework，ATS 不管辖它。
  - `apple/NamedRoute.swift` 改为 `apple/DirectRoute.swift`（`DirectRoute`、`DirectExchange`）。`NamedRoute.takes` 删去：中继名称不经中继时，`refusal` 本来就会拒绝。
  - 地址不作为 SNI 发送（RFC 6066）。IPv6 地址在 Host 字段中加方括号；URL 的主机名如果带方括号，先去掉再连接。
  - URLSession 只保留三类：中继路线（`relay.invalid` 例外）、明文 HTTP，以及由系统信任判断的交换。ATS 键不变：明文 HTTP 到本地网络仍然需要 `NSAllowsLocalNetworking`。
  - 代价：每次固定公钥的直连请求都新建一次 TLS 连接，不再复用连接。按名称的路线从 KD-64 起就是这样。
- **KD-69：**
  - 应用启动时设置菜单栏（`AppDelegate.swift` 的 `makeMainMenu`）：应用菜单有隐藏和退出；编辑菜单有撤销、重做、剪切、拷贝、粘贴和全选。
  - 这些动作经响应链交给获得焦点的文本框。
- **测试（只在 macOS CI 运行）：**
  - `NamedRouteTests` 改为 `DirectRouteTests`，共 9 项，原 5 项。
  - 按名称的 3 项和 KD-64 的原因不变。
  - “地址仍走 URLSession”改为“地址走交换自己的连接”：Host 收到的请求带 `Connection: close` 和 `Accept-Encoding: identity`，Host 字段为 `127.0.0.1:端口`。
  - 新增四项：
    - 地址上公钥不对时，握手之后什么都不发送；
    - IPv6 地址：`relay_servers.py` 的 Host 入口同时在 `::1` 上监听，Host 字段为 `[::1]:端口`；
    - 去掉 `NSAllowsLocalNetworking` 的 bundle（模拟 App 的 ATS 对公网地址的处理），send 和 observe 按地址都能访问；
    - 在同一个 bundle 里单用 URLSession 复现原因。ATS 在回环地址上放行时，这一项跳过并写明原因：修复本身不依赖它。
  - 工作流的筛选条件改为 `RelayTransportTests|DirectRouteTests`。
- **文档与注释：**
  - `docs/bugs*.md`：新增 KD-68、KD-69，KD-64 加更正；
  - `docs/app/hosts*.md`：传输信任一段按现在的路由重写；
  - `docs/app/architecture*.md`：写明使用 Network.framework；
  - `app.config.ts`、`Info.plist`、podspec、`index.ts`：相应注释。
- **没有改的：**
  - D3（非中继的 URLSession 没有关掉系统代理，和注释不符）：修复后配对和固定公钥的请求都不经过它，所以只报告。
  - 界面把安全连接失败说成“没有应答”：同样只报告。
  - D4（Mac App 打开后本机 Host 没有运行）：原因还没查，之后只读诊断。

**检查（本地，针对未提交的改动）。**
- App：类型检查和 lint 通过。样式检查和相关测试（`app-pages`、`accessibility`、`native-transport`、`platform-transport`、`layers`）共 5 组 98 项，全部通过。
- 工作流测试：`test_ci_workflows.py` 60 项通过。未选 1 项，它测量运行中的 Host 加载哪些模块，与本次改动无关。
- 测试服务器脚本：
  - `relay_servers.py` 通过 ruff 检查和格式检查；
  - 在本机实际启动一次，`::1` 入口用 curl 访问返回 200，Host 字段记录为 `[::1]:端口`。
- 文档：
  - 文档检查 108 篇，0 问题；`git diff --check` 通过；
  - 文档站本地构建（快照提交 144aca4c，含本节全部改动）：测试 76 项通过，check-export 858 个地址。
- **没有运行的：**
  - Swift 编译：本机的 Swift 工具链已被清理，这一轮没有在 Linux 上做类型检查；
  - macOS 和 iOS 测试：只在 CI 上运行；
  - 桌面或真机核验。

**剩余问题。**
- 提交后：
  - 核对新 SHA 的 CI：Quality、Linux package、macOS native（含 `DirectRouteTests`）、macOS bundle、iOS App、Docs site。这次改了 `apple/`、`modules/` 和 `app.config.ts`，三个 Apple 工作流都会按路径触发；
  - 然后 Mac 从新 SHA 重新构建，粘贴邀请配对，再做 LiveKit 登录授权验证。
- 交接清单待设计 agent 确认。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2027-01-01-review-26c38cff/`：
- `mac/probe-results-zh.md`：探测结果原样；
- `mac/remote-pairing-findings-zh.md`：排查记录和更正；
- `kd68-kd69.diff`：本次改动。

### 19.35 2c43ea36 之后：KD-68、KD-69 真实验证通过，LiveKit 登录时发现 KD-70（2027-01-01）

用户提交并推送 2c43ea36，它与 §19.34 交付的改动逐字节相同。本节以它为基线。

**一、2c43ea36 的 CI（逐项核对了运行的 SHA、步骤和结果）。**

| 工作流 | 运行 | 结果 |
| --- | --- | --- |
| Quality | 53123455467，第 1 次 | 成功：lint 13/13、scope 5/5、build 11/11、install 15/15、app 14/14 |
| Linux package | 53123455526，第 1 次 | 成功：app 10/10、build 10/10、verify 14/14 |
| macOS native | 53123455482，第 1 次 | 成功：9/9。传输测试共 15 项：14 项通过，1 项跳过，0 项失败 |
| macOS bundle | 53123455474，第 1 次 | 成功：15/15 |
| Docs site | 53123455845，第 1 次 | 成功：20/20 |
| iOS App | 53123455605，第 2 次 | 成功：18/19，未执行的一步只在构建失败时运行 |

- **iOS 第 1 次失败：** 失败在安装依赖那一步，corepack 从 npm 下载 pnpm 10.26.2 时连接被对方关闭，没有编译任何内容。我只重跑了失败的作业。
- **macOS 跳过的一项：** 直连用例 9 项中 8 项通过。跳过的是“在回环地址上复现 KD-68 的原因”：CI 运行器是 macOS 15.8.3，即使去掉 `NSAllowsLocalNetworking`，ATS 也放行回环地址。所以公网 IP 上的拒绝只能由 Mac 上的探测证明。

**二、真实远程验证（Mac 用 2c43ea36 构建的 App，沙箱 Host 用 26c38cff 的构建；这次只改了 App 端）。**
- **探测（Mac Claude 运行）：** 用 App 自己的 Info.plist 访问 `https://8.219.221.140:8193/hello`：
  - observe 和 send（已固定公钥）都返回 200，公钥与邀请一致；
  - 单用 URLSession 的对照仍是 -1200。
  - 结论：KD-68 在公网 IP 上已修好。
- **配对：** 用户在 Add Host 粘贴邀请，⌘V 正常（KD-69）。App 显示的比较码 077299 与 Host 上唯一的待处理请求一致（代次相同，权限为 `manage`），批准后配对成功。
- **首次 Setup：** 第 1–4 步按默认选择完成。Host 上建了配置 `livekit-test`，两次 `setup.install` 都成功，没有设为默认配置。
  - 第 5 步显示 “LiveKit Cloud · Not set up”；
  - Host 上 LiveKit 三项凭据都没有存储，也不来自环境变量；
  - 登录方式 `livekit_cloud` 可用（CLI 3.0.2），没有待清理的遗留。
- **第一次登录：Open browser 没有反应（KD-70）。**
  - App 已经进入 “Check status” 的等待页，但浏览器没有打开。
  - 等待页上 “Reopen the same link” 一行同样没有反应。
- **批准之前取消：** 用户按 Cancel connection，App 显示 “Connection canceled · 8.219.221.140 · livekit-test”。Host 上的结果：
  - 操作 41bb9b1c 为 `canceled`；
  - 清理结果：key `not_needed`，临时登录 `not_needed`（还没批准，所以没有登录），临时目录 `confirmed`（已删除）；
  - 没有待清理的遗留，凭据仍然都没有存储。
- **还没有做的：** 批准登录、读取项目、中途离开后的恢复、保存到测试项目、回到第 5 步。所以至今没有创建任何 key。

**三、KD-70 的原因与修复（未提交）。**
- **原因：**
  - App 用 `Linking.openURL` 打开链接，在 Web 上就是 `window.open`。
  - Mac 应用的窗口没有设置 `WKUIDelegate`，导航策略又只允许 App 自己的协议，所以 `window.open` 被悄悄丢掉。
  - `window.open` 不报错，App 就当链接已经打开。
  - “另一台设备”用的是系统分享，在桌面窗口中也没有提供。所以在 Mac 上无法完成登录，安装帮助的链接也打不开。
- **修复：**
  - HostCore 的 `PageFiles.external`：只有带主机名、不带用户信息的 HTTPS 地址才交给系统浏览器，其他一律返回 nil。
  - `PageWindow` 设置 `uiDelegate`，并实现 `webView(_:createWebViewWith:for:windowFeatures:)`：按上面的规则用 `NSWorkspace` 打开链接，始终返回 nil，不在应用内新开窗口。两个窗口都适用。
- **测试：** `PageFilesTests.testOnlyAnHTTPSLinkLeavesForTheBrowser`，覆盖：
  - LiveKit 的批准页链接和大写的 `HTTPS` 都放行；
  - 拒绝：`http`、应用自己的两个协议、`alphaavatar://`、`file`、`javascript`、`data`、没有主机名、带用户信息，以及空值。
- **文档：**
  - `docs/bugs*.md` 新增 KD-70；
  - `docs/app/architecture*.md` 的“桌面应用的桥接”补一句：页面打开的链接在系统浏览器中打开，只限 HTTPS。

**检查（本地，针对未提交的改动）。**
- 文档检查 108 篇，0 问题；`git diff --check` 通过。
- 文档站本地构建（快照提交 189c83a8）：测试 76 项通过，check-export 858 个地址。
- **没有运行的：**
  - Swift 编译和 HostCore 测试：本机没有 Swift 工具链，要等提交后的 macOS native CI；
  - 桌面核验：改为提交后在真实验证中按 Open browser 确认。

**剩余问题。**
- 提交后：
  - 核对新 SHA 的 CI（macOS native 和 macOS bundle 会按路径触发）；
  - Mac 重新构建后，从第 5 步继续：批准登录、读取项目、中途离开后恢复、保存到测试项目、回到第 5 步；
  - 然后清理测试 key 和沙箱凭据。
- 仍然只报告、不修：
  - D3；
  - 界面对安全连接失败的说法；
  - 桌面上“另一台设备”的分享是否可用，未核实。
- 待诊断：D4（Mac App 打开后本机 Host 没有运行）。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2027-01-01-review-26c38cff/`：
- `ci-2c43ea36.txt`；
- `mac/rebuild-report-2c43ea36-zh.md`；
- `kd70.diff`。

### 19.36 e1034311 之后：LiveKit 登录授权完成与清理，发现 KD-71（2027-01-02）

用户提交并推送 e1034311，它与 §19.35 交付的改动逐字节相同。本节以它为基线。

**一、e1034311 的 CI（逐项核对了运行的 SHA、步骤和结果）。**

| 工作流 | 运行 | 结果 |
| --- | --- | --- |
| Quality | 53133405941，第 1 次 | 成功：scope 5/5、lint 13/13、build 11/11、install 15/15；这次没有改 App，app 作业按范围跳过 |
| Linux package | 53133405943，第 1 次 | 成功：app 10/10、build 10/10、verify 14/14 |
| macOS native | 53133405938，第 1 次 | 成功：9/9。HostCore 测试执行 86 项，0 失败，新增的 `PageFilesTests` 通过；传输测试 15 项，1 项按设计跳过（同 §19.35） |
| macOS bundle | 53133405937，第 1 次 | 成功：15/15 |
| Docs site | 53133406144，第 1 次 | 成功：20/20 |
| iOS App | 53133437382，第 1 次 | 成功：18/19。这次提交按路径不会触发它，由我手动在 dev/v0.7.0 上运行，核对了运行的 SHA |

**二、真实远程验证（Mac 用 e1034311 构建的 App，沙箱 Host 用 26c38cff 的构建）。**
- **KD-70 已验证：** 第 5 步按 Connect → Request link → Open browser，系统浏览器打开了 LiveKit Cloud 的批准页。
- **登录与保存（操作 edd3a152a4a155df，16:08:24–16:09:16 UTC）：**
  - 用户在浏览器批准，App 列出项目；
  - 用户选了指定的测试项目 alpha_avatar_demo，确认后保存到沙箱 Host；
  - Host 上操作成功，写入三项变量；
  - 清理结果：key `kept`（保存了），临时登录 `confirmed`（已退出），临时目录 `confirmed`（已删除）；
  - 没有待清理的遗留。
- **之后的一次配置检查（操作 78d2bb9deeffdadc，16:11:05 UTC，由这台 Mac 发起）：**
  - LiveKit 及其他服务的连通检查 4 项都通过；
  - 因为 `livekit-test` 需要的 OPENAI_API_KEY 和 TAVILY_API_KEY 没有设置，凭据检查没有通过。
  - 这超出了本轮范围（本轮不做检查）。具体是哪次按键发起的没有核实。
  - 按代码推断的路径：
    1. 用户按保存成功页的 Back to setup，这个按钮在 Setup 中打开的是配置的凭据页，不是第 5 步；
    2. 凭据页的主按钮 Continue setup 前往 `setup/new?from=credentials`，Setup 会立即开始检查（`navigation.md` 的规则）。

    所以检查是按键触发的，但按钮文字没有说会检查。已列入给设计的确认项；保存成功页的 Continue setup 回到第 5 步，不检查。
- **本轮没有验证的（留到 0.7.0 收尾的完整手动验证）：**
  - 批准之后再取消：临时登录的退出、这次新建 key 的删除；
  - 中途离开后回来，接着同一个请求；
  - 回到第 5 步时状态重新读取、之前的选择保留、不自动开始检查。
  - 批准之前取消的情况已在 §19.35 验证过。

**三、KD-71：按钮按下后不进入进行中状态。**
- **现象（用户发现）：**
  - 按下后页面或按钮的文字变成 “…ing”，但主按钮仍然可以点，没有进度条，其他按钮也都可以点；
  - 按 Back to setup 之后的 “Checking” 页面也是这样。
- **归属：**
  - **设计稿：** 对照了登录的 CPrepare、CWait、CLoading、CSaving、CStopping、CQuery 和第 5 步的 KeyReading、KeyWriting。这些进行中的状态帧都没有进度指示，等待页的主按钮 Check status 常亮。设计稿就是这样画的，所以页面层是设计的缺口，已交给设计 agent。
  - **实现（我的问题）：** 组件库 App / Host / Button 的 Loading 状态写明“不响应点击，显示操作名称，保持取消可用，阻止重复按下”，代码里的 `Button` 也支持 `busy`。但大多数页面和路由写成 `() => void request()`，把请求丢掉了，按钮拿不到它，所以从不进入 Loading。
- **修复（未提交，全 App）：**
  - `Button` 的 `onPress` 可以返回 promise。按下后到这个 promise 结束之前，按钮处于进行中：显示 `working` 给的文字，没有就用通用的 Working… / 正在处理…；有移动的进度条，不能再按。请求失败照旧交给发出它的一方处理。
  - 页面和路由共约 40 个文件，改为把请求交给按钮。页面内部吞掉请求的几处一并改了：登录的取消、停止跟踪、清理，Access 的撤销和邀请，配对的开始和撤回，远程访问的开关，Avatar 的启动和停止，以及 Setup 的前进、创建和删除。
  - 登录页用具体的说法：正在检查、正在读取、正在获取链接、正在打开、正在保存、正在取消。确认取消后，页面保持到 Host 回复为止。
  - 跟进类操作（`tracker.ask`、`check`）的 promise 会一直跟到操作结束，所以按钮在它发起的操作进行期间都处于进行中；页面换掉后按钮也就不在了。
  - `docs/app/architecture*.md` 写明了这条规则；`docs/bugs*.md` 新增 KD-71，并把 KD-70 标为已验证。
- **测试：**
  - 按钮的 3 项：进行中的文字、不能重复按、结束后恢复；没有给文字时用通用说法，中文界面也是；不返回 promise 的按下不会进入等待；请求失败后恢复。
  - 登录页 1 项：CSaving 的 Check status；CReview 的保存只发一次；确认取消时页面保持到 Host 回复；其他去路仍然可用。
  - 变异检查：让按钮不再等 promise，有 4 项失败；让取消先离开确认页，有 1 项失败。
- **检查：**
  - App：`pnpm typecheck`、`pnpm lint` 通过，`jest` 89 个套件、1733 项全部通过，`pnpm build:web` 通过；
  - 文档检查 108 篇，0 问题；`git diff --check` 通过。
- **待设计确认后再对齐：**
  - 进行中页面的页面级进度指示；
  - App 自动跟进时，Check status 还要不要作为主按钮；
  - Loading 时按钮上的用词；
  - 保存成功页的 Back to setup 目前打开配置的凭据页，不是第 5 步，请确认去向。

**四、测试 key 与临时登录的清理。**
- **测试 key：**
  - 用固定版本的 lk 3.0.2，在一个隔离的临时目录里另开一次 CLI 登录，由用户在浏览器批准；
  - 按 Host 写的描述 “AlphaAvatar Host · edd3a152a4a155df” 找到 1 个 key，核对它就是沙箱保存的那一个，然后删除（退出码 0）；
  - 项目里原来 2 个 key，删除后 1 个；带这个描述的 key 为 0，另一个 key 没有变化。
- **清理用的临时登录：** `lk cloud auth --revoke` 退出码 0，配置里已没有用户和会话令牌；临时目录已删除。
- **沙箱 Host：**
  - 用 Host 自己的写入删除了 LIVEKIT_URL、LIVEKIT_API_KEY、LIVEKIT_API_SECRET（操作 6d3e9b5a5a227bad 成功）；之后三项都是未保存，存储文件里也没有了，没有待清理的登录；
  - 用 `alphaavatar host stop` 停止，端口 8191、8193 已关闭；
  - 删除沙箱目录（5.5 GB）；真实的 `~/.bashrc`、`~/.profile` 没有被改过。
- **登录会话：**
  - 产品那次登录的临时会话，在保存 key 后由 Host 退出（`confirmed`）；
  - 删除 key 用的临时会话，由我退出并核对过。
- **Mac（Mac Claude 执行，我核对了报告）：**
  - 已删除：App、构建用的克隆（HEAD 为 e1034311，没有改动）、3 个构建日志、2 个探测脚本、Application Support/AlphaAvatar；
  - 钥匙串里服务名 AlphaAvatar 的 3 条条目已删除：配对凭据、livekit-test 的 Setup 进度、索引；
  - 这次装的 uv 0.14.0 和 node@24 已卸载，brew 同时移除了随 node@24 一起装的 13 个依赖；
  - 上面这些都是 2027-01-01 建的，没有读取或打印任何值。
- **我给 Mac 的消息有三处错误：**
  - 漏了 3 个 `-web.log`，已另发消息删除；
  - 第 4 步的通配符在 zsh 下没有匹配就整条报错，Mac Claude 改为逐个路径核对；
  - `pgrep AlphaAvatar` 匹配到了用户自己的 VS Code 远程会话（SSH 主机别名叫 AlphaAvatar），Mac Claude 没有动这些进程。
- **D4 的线索：**
  - Application Support 里有本机 Host 的 identity.key、operations/journal.json 和 run/host/host.lock，说明 App 自带的本机 Host 至少启动过一次；
  - 这些材料已随清理删除，D4 留到 0.7.0 收尾时在全新安装上诊断。
- **追加清理（Mac Claude 执行，我核对了报告）：**
  - Mac Claude 说 3 个 web 日志已删除。逐个文件的输出在它的上一条报告里，那条报告我没有看到。
  - ~/livekit-cli-check（95M）和 ~/livekit-oauth-check（384K）：2026-12-29 LiveKit CLI 验证留下的，按用户的确认删除。删除前核对过，两个目录里都没有 cli-config.yaml，2026-12-31 之后也没有改动。
  - ~/.livekit 不存在，所以 Mac 上没有残留的 LiveKit CLI 登录。
- **安全组：** 用户已删除为 8193 端口临时加的规则（2027-01-02 用户确认）。

**剩余问题。**
- KD-71 的页面层部分：等设计改完再对齐。
- 仍然只报告、不修：
  - D3；
  - 界面对安全连接失败的说法；
  - 桌面上“另一台设备”的分享是否可用，未核实。
- 待诊断：D4（Mac App 打开后本机 Host 没有运行）。

**证据。** `/home/ecs-user/alphaavatar-ci-evidence/2027-01-01-review-26c38cff/`：
- `ci-e1034311.txt`；
- `livekit-signin-e1034311.txt`（操作与清理的摘要，不含链接、地址、账号和任何值）；
- `lk_key_cleanup.py`；
- `kd71.diff`；
- `sandbox/`；
- `design/busy-states-handoff-zh.md`，以及合并了 26c38cff 交接的完整设计消息 `design/design-fixes-zh.md`；
- `mac/cleanup-message-zh.md`、`mac/cleanup-report-zh.md`、`mac/cleanup-followup-message-zh.md`、`mac/cleanup-followup-report-zh.md`。

### 19.37 171becca 之后：两项登录工程 P2，Settings 样式与交互对齐（2027-01-02）

起点：用户把 §19.36 的 KD-71 提交为 171becca（逐字节相同），远端同为 171becca。设计独立复审通过，五组 P3 关闭；依据合并交接第 3 版（第 1–12 节，证据目录 `design/handoff-v3-zh.md`）和最新 Figma 原件。本轮不做桌面或真机核验，不重新发起 LiveKit 授权，不创建测试 key。证据：`~/alphaavatar-ci-evidence/2027-01-02-settings-alignment/`。

**P2 一：跟踪中断后按原请求恢复（KD-72）**
- 根因：追踪器在核对到“从未受理”时会把同一请求重新发出，对登录就是重新登录；跟随失败只标为 `stale`，页面照旧显示进行中；请求没有记下发起来源和配置。
- 修复：`OperationTracker` 新增 `resend` 选项，登录页设为不重发，从未受理记为 `refused`/`never_accepted`（CNotReceived，再连接须本人发起）。登录请求的 `purpose` 记为 `sign_in.<来源>.<配置>`，`CredentialSignIn.origin` 以它为准。页面：`reading` 为“正在核对原请求”（只可暂离），`accepted` 且 `stale` 为“跟踪已中断”（核对原请求或暂离），`unreadable` 为“未能读取结果”（只重读），`no_answer` 为“核对原请求”；登录步骤读取失败时也只重读步骤。网络恢复、步骤更新、请求有响应都不当作终态。
- 测试：屏幕测试覆盖各页和“不调用登录、取消、保存”；页面测试用假 Host 走跟随中断、从凭据管理重开后仍按原来源返回、请求丢失后核对到从未受理且不重发（假 Host 改为按请求 ID 作答，原来对任何请求都答最后一个操作）。

**P2 二：终态先做本机收尾，再按来源实际返回（KD-73）**
- 根因：终态按钮“返回设置”只调用 `done`（放开记录、不导航），或打开凭据页；凭据页 Setup 模式的“继续设置”走 `from=credentials` 立即检查；放开本机记录失败进入 `storage`，重试会重新向 Host 读原操作；放开时没有等待状态。
- 修复：`OperationTracker.done` 放开时标 `settling`；写入失败时保留原终态（`storage.finishing`），`check`/`done` 只重写本机记录。登录终态页（CReady、CSession、CCancelled、CCleanDone、CBrowserCancel、CResolved、CEmpty）只有“返回凭据”，顶部返回相同：`finish()` 先放开（含“放开的记录保留为未知”），再按来源导航，首次设置回 `setup/new?bundle=`（第 5 步重读凭据，不检查），凭据管理回凭据页。收尾中为 CUpdating（只可暂离），失败为 CLocal（重试本机收尾；成功后返回，或接着做它原来为之放开的清理）。凭据页在 Setup 中“继续设置”先放开已显示的写入，再回第 5 步、不检查；单独打开时才是“检查设置”。第 5 步直接检查的按钮改为“使用现有凭据并检查”“继续并检查”。Setup 首次启动成功后本机收尾失败同样只重写本机记录（`bundle-setup.ts`）。
- 测试：屏幕、页面、控制器和凭据页测试；Avatar、Setup 编辑器、Setup 启动的旧测试按新规则改（收尾失败后不再读 Host）；真实 Host 集成测试新增“从凭据页继续设置不发起检查”（17/17 通过）。

**变异检查**（每次改一处，跑相关测试，再还原）：恢复重发 → 页面测试 1 项失败；`check` 不走本机重写 → 2 项失败；来源不取自原请求 → 1 项失败；终态顶部返回不收尾 → 1 项失败；跟踪中断页去掉 → 3 项失败；凭据页“继续设置”改回立即检查 → 单元和屏幕测试未发现，真实 Host 集成测试 1 项失败（新加的路由级检查）。

**Settings 样式与交互**
- 字体：对照 TTF 的 name、OS/2 表（Geist Regular 400、Medium 500、SemiBold 600，PostScript 名与加载别名一致），没有 `fontWeight` 叠加。普遍粗体来自组件样式：行名、信息标签、开关标签用 SemiBold，侧栏和路径用 Medium。改为：组名与按钮 Medium，侧栏、功能名、行名、字段 Regular 16/24，路径、状态、说明 Regular 14/20；主内容约 90%，辅助文字 72%（`colors.content`、`textSecondary`）。
- 密度：`PageHeading` 标题与副标题间距 4，副标题 14/20；新增 `Stack`，组间和标题到首组宽屏 20、紧凑 16（原来标题自带 24 再叠加容器间距）。信息行不再为箭头预留空位。
- 图标：`assets/icons/destinations/`（16 个，Figma 7016:3542 导出 SVG，在临时虚拟环境用 cairosvg 转 1x/2x/3x）；侧栏和 Settings 首页行使用，22×24 位置，间隔 12。
- 导航反馈：`feedback`（悬停 4.5% + 6.5% 边，按下 8% + 16% 边，当前 10%，降低透明度时不透明 #1D202A/#252932/#2A2D36）；路径、上级链接、Back to app、侧栏行共用 `useNavigationFace`；焦点为 2 px #2563EB 内环。侧栏两侧 24，行内 12、图文 10、行间 8；Back to app 为整行。路径每段左右 8、至少 44，整体左移 8 使首字与副标题对齐；上级链接左右 12、最小宽 128。紧凑目录按钮：平板最小 120、内距 16，手机 104、12，200% 字号 128、10，文字与箭头 8。
- 动效：`motion` 补齐 120/80/160/220/260/160/240/180 和 0.97、3.5%；按钮按下时按钮面缩到 0.97、文字反向缩放保持原大小，禁用、进行中或减少动态效果时不缩放。
- 进行中：`ActivityMark`（Figma 7047:801052 的读取、处理、等待、中断、读取失败、未知；`assets/icons/activity/`），放在标题行尾；读取和处理有脉动，减少动态效果时换成静态标记。已接入登录各页、Host 重启、Setup 的 Avatar 启动与启用；跟随中的页面去掉“检查状态”类主按钮，只在中断或未知时手动核对。
- 窗口（`PageWindow.swift`）：`fullSizeContentView`、透明标题栏、隐藏可见标题（窗口菜单和辅助功能仍有）、底色 #02040B；内容下限主窗 640×440、授权窗 416×360，`setFrameAutosaveName` 恢复的过小尺寸放大到下限。标题栏高度经 `alphaavatarFrame` 和 `{type: "frame"}` 告诉页面，根布局（`WindowInsets`）并入安全区的顶部，侧栏和页头从它下方开始，顶部空白带留给系统拖动。App 网页没有加最小宽度。
- 选择器：模型字段选供应商只打开它的模型，选定模型时一起写回该字段；未选模型就离开，原值不变；勾选按字段自己的路径计算（新增测试）。
- 访问权限（KD-74）：读取失败时不提供批准、拒绝、吊销、邀请；请求过期后不提供决定；凭据被拒进入“这台设备已无访问权限”（无列表、无控件，只有“查看 Host 列表”）；验证失败为“再次验证”；页面按 Host 身份重建。
- 测试清理：材质测试中只固定色值的断言改为检验行为（降低透明度时不透明、边与阴影保持、Web 上按表面模糊）。

**仍存在的差异**（明细见证据目录 `design/differences-zh.md`）
- 工程，未做：共享弹出选择面板（424/414/354、搜索、无结果、键盘漫游与 Esc、滚动与返回位置）、自定义输入与自有服务器的暂存确认、候选请求版本；访问权限的角色改由新鲜读取判断、读取中与重试、提交前重读、本机服务能力、返回到实际入口、中文界面里的服务端英文与设备时区时间；其余页面（配对、访问权限修改、安装、检查、Doctor、更新）的页面级指示；悬停 120 ms 的颜色过渡和选中面移动动画；液态材质层；App 图标打包（需设计的 AppIcon 压缩包）；原生窗口的双击与拖动、全屏、失焦外观只在 macOS 上可验。
- 设计与契约：设计要求设备管理者的远程访问只读，Host 的权限表把 `REMOTE_WRITE` 给了 `pair`（`security/access.py`）；App 未单方面收紧，请用户决定改设计还是改 Host 契约。

**检查**：`pnpm typecheck`、`pnpm lint` 通过；jest 90 套、1740 项全部通过（新增 `task-model-choice.test.tsx` 和访问权限 3 项）；`pnpm build:web` 通过，产物已删；真实 Host 集成测试 17/17。未做桌面、真机和 Swift 编译（AppKit 代码只在 macOS CI 编译）。提交后按最终 SHA 核对 CI，iOS App、macOS bundle、macOS native 未自动触发则手动运行。

### 19.38 ad7a96fc 复核之后：登录收尾剩余两项 P2，访问权限保护与远程访问只读，Settings 选择面板、进行中、材质与图标（2027-01-02）

起点：用户把 §19.37 提交为 ad7a96fc，远端同为 ad7a96fc，工作区干净。独立复审结论：KD-72 通过；KD-73、访问权限保护和部分 Settings 未完成；ad7a96fc 的 Quality 在 App 类型检查失败。依据合并交接第 3 版；本轮给出的交接链接需要登录（401），未取得更新版本。App 图标包 `/home/ecs-user/AlphaAvatar-AppIcon.zip` 与设计给出的 SHA-256 一致。证据：`~/alphaavatar-ci-evidence/2027-01-02-ad7a96fc-review/`（请求原文、差异清单、`changes.diff`）。本轮不做桌面、真机或真实账号核验。

**更正 §19.37**：§19.37 记的“`pnpm typecheck` 通过”不准确，当时只运行了 `tsc --noEmit`，没有运行测试工程（`tsc --noEmit -p tests`），所以 `tests/screens/host-setup-first-sign-in.test.tsx:229` 仍传已删除的 `inSetup`、缺 `onLeave`，CI 因此失败。本轮已改正该调用，并按 `pnpm typecheck` 完整运行。

**P2：暂时离开后旧页面仍会导航（KD-73）**
- 根因：登录页的 `finish()` 在本机收尾完成后无条件调用 `onFinished`；全 App 的路由都是“等异步结束再跳转”，没有判断发起的页面是否还在。
- 修复：登录页记下“当前显示的这一页”，离开（暂时离开、卸载、换成另一个控制器，也就是换 Host）即失效，之后的结束回调不再导航；`useNavigate` 统一规则：发起时的路径已不是当前路径，或页面已卸载，跳转一律不执行（`navigation.tsx`）。已开始的本机收尾照常完成。
- 测试：页面测试 3 种离开方式（暂时离开、关闭、换成另一 Host 的登录）；导航规则测试 4 项；两处变异检查各有失败。

**P2：收尾失败后的已知终态跨重进恢复（KD-73）**
- 根因：`storage.finishing` 只在追踪器内存里；离开、重建控制器或重启后按原请求向 Host 读，Host 离线时变成结果未知。
- 修复：`HeldOperation.concluded`：收尾开始时先把可信终态写进本机已有的请求记录（Host 的终态摘要 `EndedOperationView`、拒绝码或不可再知的原因，加上页面收尾的去向 `then`，以及页面声明保留的少量结果 `keep`），再放开记录。登录只保留清理所放开记录的编号和项目名，不保留服务器地址（LIVEKIT_URL 按凭据处理）、key 或 secret。重进时 `#recover` 见到 `concluded` 直接进入 `storage.finishing`，不读 Host；重试只重写本机记录。登录的本机收尾顺序改为：写终态 → 保存被放开记录的“结果未知” → 放开请求；原来内存里的 `#after` 改由记录携带。
- 测试：页面测试“已保存 → 放开失败 → 以凭据管理入口重启、Host 离线 → 再失败一次 → 重试成功 → 按原来源（首次设置）返回”，断言没有任何与原请求有关的 Host 调用、记录里没有服务器地址；Setup 启动的同类单元测试（旧测试按新规则重写）。变异：去掉 `concluded` 的接管 → 2 项失败。
- 离开不打断本机收尾：追踪器的排队原来会丢弃页面离开后才轮到的步骤，写终态和放开请求之间离开时，放开就不会发生；改为这两步（`conclude`、`done`）一经发起就做完，不随离开取消。页面测试“写终态时关闭页面：终态写完、请求也放开，页面不导航”，变异检查 1 项失败。
- 边界：本机存储完全不可写时终态留不下来，重进后按原请求读回，不当作已知。

**访问权限（KD-74）**
- 已打开的表单和确认：`HostAccess` 发送前 `#confirmed()`：只在读取当前有效（`ready`、`current`、审核未结束）时发送；距上次确认超过 10 秒先重读；请求已过期（`expired`）或 Host 不再列出（`gone`）时不发送；失败时记为 `not_current`，什么也不写。页面上表单的“创建邀请”、吊销确认的“吊销”在读取失败后不再出现，并显示“上次确认”的说明。变异：去掉控制器检查 → 2 项失败；去掉表单检查 → 1 项失败。
- 角色：去掉 `AccessPort.allowed`（本机保存凭据的 `pair`），页面先显示读取中，以 Host 的读取为准（403 即受限）。
- 重试：`retry()` 在读取失败后显示读取页，直到 Host 答复。
- 文案与时间：`problem` 改存代码（HostError 的 code 或 kind，否则 `unreachable`），由界面按语言说明；邀请无可用地址改为 `no_route`/`local_only`/`unreadable` 三种原因（英文界面可带 Host 原话，中文不引用）；时间改用 `clockTime`/`dateTime`，不随设备区域设置。
- 测试：控制器 3 组新测试（表单打开后读取失败、过期与不再列出与超时重读、撤权），页面 2 项（邀请表单、吊销确认），旧测试按新规则改（无码的请求夹具补上当前码，时间格式、错误文字）。

**远程访问只读（KD-75，契约修订 28）**（由分支代理完成，主线复核）
- Host：`REMOTE_WRITE` 改为 `Requirement.OWNER`（修改和按请求编号读回都只允许 Host 本机用户）；`SEMANTIC_REVISION` 28，协议 `6fab8c1afe77ef00`；`contract.json`、`generated.ts` 与真实 Host 录制的契约夹具重新生成。
- App：设备端 `HostRemoteAccess` 去掉修改、读回、`mayChange`；`HostClient.changeRemote` 删除；`AccessPort.changeRemote` 对设备为 null；`AccessSwitch` 在没有修改能力的端口上不接管旧的远程修改记录；远程访问页只读；邀请页“允许本网络设备”只在 Host 电脑的应用里提供，设备端只读。
- 文档：`docs/cli/host(-zh).md`、`docs/app/hosts(-zh).md`、`docs/app/navigation(-zh).md`。
- 检查：Host `tests/management/api`、`security`、`remote` 183 项通过；ruff 通过；两项协议检查为最新；App 相关 10 套 345 项通过。Swift 的本机用户路径未改，未运行 Swift 测试。

**Settings**
- 共享选择面板 `components/controls/picker.tsx`（`PickerField`、`PickLevel`）：位置与尺寸（6、424、414、上方展开、手机 354 居中、两侧 16），行高 44/48，8 项起有搜索，读取中、失败只重读候选、空列表、搜索无结果、不可用原因、原值已不再提供；Esc、点外部、返回、关闭不改值并把焦点还给字段；上下、Home、End、Enter、空格，字母键进入搜索；多级（供应商 → 模型，返回上一级）；自定义值点“使用”或回车才写入。用于选项字段、Setup 询问的设置（含声音）和模型；第 4 步的选择直接在步骤页中选，只有服务器地址有自己的页。文本字段改为确认后写入（回车或离开字段），`Field` 增加 `onDone`。
- 候选有效性：`SetupEditor.read`、`plan` 按请求版本只采用最新结果（测试与变异）。
- 进行中：`trackedActivity`（`screens/settings/hosts/host/page.ts`）统一标题标记；已有总量或检查清单时不叠加。接入：修复、原文、引导各步、凭据、编辑器的请求页、Avatar 页（跟随时不再有“检查”按钮，中断时才有）、访问权限（读取、失败、处理中、等待对方设备、未知）、配对（读取、处理、等待批准、中断、未连上）。Doctor 和更新在 App 里没有页面。
- 动效：`useFaceTransition`：网页上底色与边的变化 120 ms，减少动态效果时立即变化；用于导航反馈、按钮、选择面板和紧凑页头。侧栏选中面 `SelectionFace`：一个面放在当前目的地后面，按组记住上次位置，切换时 220 ms 移动，减少动态效果时直接到位；当前行此时不再画自己的底色。
- 降低透明度：`theme.opaqueFaces`；按钮的默认、悬停、按下（改底色，不叠半透明层）、进行中都不透明；紧凑页头的目录、上一页、返回 App 按钮在各状态不透明、按下不改透明度，目录菜单项改用导航反馈（含不透明）。
- App 图标：`avatar-app/assets/app-icon/AppIcon-1024.png`（包内 `Apple/AppIcon-1024.png`，不透明 1024 方图）作为 `ios.icon`，iOS App 工作流在 prebuild 后检查生成的图标集含 1024 图；`packaging/macos/Resources/AlphaAvatar.icns`（包内 `Legacy/AlphaAvatar.icns`）由 `build.sh` 放进包内，`Info.plist` 的 `CFBundleIconFile`，`bundle_info.py check` 检查图标存在且为 icns（新增测试；verify、notarize 测试的假包按 `build.sh` 补上图标）。

**仍存在的差异**（明细见证据目录 `design/differences-zh.md`）：访问权限的本机服务能力检测与返回到实际入口；配置来源仍为页内单选、缺少上游选择的单独状态、iOS 硬件键盘；关闭“自有服务器”仍立即写回；Doctor 与更新的页面；选中面 3.5% 拉伸、菜单退出与上下文切换的淡化；液态材质层与 Floating；图标在 Dock、切换器、Finder 的实际显示与原生窗口行为待真实环境。

**检查**：`pnpm typecheck`（含测试工程）与 `pnpm lint` 通过；jest 91 套、1749 项全部通过；真实 Host 集成测试 11 套、106 项全部通过；`pnpm build:web` 通过，产物已删；Host `tests/management/api`、`security`、`remote` 183 项通过，macOS 打包测试 31 项通过（`test_macos_bundle_info`、`test_macos_verify`、`test_macos_notarize`），ruff 通过；两项协议检查为最新（`6fab8c1afe77ef00`）；文档检查 108 篇 0 问题，文档站从带本轮改动的克隆本地构建通过（测试 76 项，check-export 858 个地址来自 859 个文件，克隆已删）；`git diff --check` 通过。未做桌面、真机、Swift 编译和真实账号。提交推送并经独立复审后，按最终完整 SHA 核对 CI，iOS App、macOS bundle、macOS native 未自动触发则手动运行。

### 19.39 fcbc9198 复核之后：KD-76 收尾覆盖未知历史，共享选择面板与自有服务器，Access 本机入口，Settings 视觉与动效（2027-01-02）

起点：用户把 §19.38 提交为 fcbc9198，远端同为 fcbc9198，工作区干净。复审结论：新的 P2（KD-76），以及 Settings 已明确的工程差异本轮须完成。依据合并交接第 3 版与 Figma 原件（只读；本轮读取的节点见差异清单）。本轮由主线与两个分支代理并行完成：主线做 KD-76 与共享选择面板、自有服务器及全部同类入口；一个分支做 Access 本机入口与来源返回、本机远程访问的进行中标记；另一个分支做正文起始间距、材质与动效、降低透明度与减少动态效果的状态。主线读过两个分支的结果并整合、运行全部检查。证据：`~/alphaavatar-ci-evidence/2027-01-02-fcbc9198-review/`（请求原文、合并差异清单、`changes.diff`）。本轮不做桌面、真机或真实账号核验。

**KD-76：恢复收尾时覆盖未知历史**
- 根因：`#keepLetGo()` 把仍在读取的本机记录当成没有记录，先写入只含本次放开记录的新记录；`#historyWrites` 又使之后读到的旧记录作废，于是其他记录和凭据名称丢失。
- 修复：`#historyNow()` 读到底才返回（读取中等待当前读取；失败再读一次；仍失败返回“未读”，不当作没有记录）；`#keepLetGoNow()` 只在读到后合并，保留其他记录、凭据名称和开始时间；未读时不写、不放开，结果与原请求保留，重试时再读。
- 测试：已有 A、B，B 的清理终态已写下、收尾未完成，重启后 Host 离线：慢读时不写入，读完后 A、B 都在并返回原来源；读取失败时不写入、请求仍在，可读后合并放开；确认没有记录时只写入 B 及本页的凭据名称。均断言没有与原请求有关的 Host 调用。改回旧逻辑 2 项失败。旧测试“读取中放开时立即写入”按新顺序改写，保留“旧读取不会写回旧记录”的不变量。

**共享选择面板与自有服务器**（原件 7061:345550、7061:345537、7047:701008、7047:701075、7047:702104–702161、6841:261691）
- `picker.tsx` 重做：字段是组内的一行；面板为标题、提示、候选、底部“取消”；读取中、失败（重新读取）、空列表（及其去处）、无匹配（清除搜索）、原值不可用（重新选择）、缺少上游（去选上游）各为“说明＋一个动作”；“自定义输入”“自有服务器”是列表中的行，打开编辑面板（“使用此值／取消”），输入、失焦、关闭、Esc、点外部都不写入，必填与检查通过后才可使用，最后一个字段回车等于使用；手机键盘出现时面板位于键盘之上并留出高度；进入 240 ms、退出 180 ms（`usePresence`），关闭中不接受点按、不被读出，每次打开是新的面板。
- `fields.tsx`：选项字段、文本字段（编辑面板）、询问的设置（含声音与自定义）、任务模型（供应商只浏览，选定模型才写回；自有服务器从供应商列表进入，地址、模型名称、存放密钥的变量一起使用；之后选供应商的模型即改回其服务）、服务器设置（“供应商服务”与“自有服务器”都是列表中的选择，不再有直接清空的开关）、配置来源（不可选的写明原因）。`part` 让一项任务显示为供应商与模型两个字段，模型字段在供应商未提供时显示“请先选择供应商”。`useShownForm` 与 `PickSourceProvider`：表单重新读取或失败时页面保留上次读到的内容，各面板说明并只重读表单，期间开关与文本禁用。
- 页面：第 1 步配置来源在层级页上直接选择（有待决定或本次已改的部分仍进入自己的页）；第 4 步全部字段在各部件的组里，只有一个模型的部件显示为两行；已有配置编辑的概览直接使用面板，来源页保留共享影响、切换说明与删除核对。
- 测试：选择面板 18 项（含键盘高度、两字段上游、原值不可用、自有服务器与服务器设置）；Setup 屏幕测试和真实 Host 集成测试改为面板路径（新增一项重新读取时的真实状态）。变异：失焦即写入 2 项失败，不保留上次表单 1 项失败，去掉上游状态 1 项失败。
- 偏离原件：自有服务器面板多一栏“存放密钥的变量”（契约 `key_path` 需要），列入差异清单待设计确认。

**Access**（分支完成，主线复核）
- 本机访问入口原来不等应用答复、一律转到概览，13 个路由同样：`local-host.devicesAndAccess()` 返回 `opened`/`failed`/`unavailable`，新页面 `LocalAccessScreen` 显示正在打开、已打开（可再次打开）、失败（重试）、这里无法打开（浏览器或 iOS），不自行跳转；本机远程访问与中继页不再固定转到概览，中继页回到打开它的页面。
- 远程设备入口本来就回访问页，未改。Host、原生所有者路径与 App 对“设备只读、本机用户可改”一致（Swift 未编译）。
- Host 电脑应用里的远程访问页与附近访问页加上读取、等待本人验证、发送、未知、失败标记；只有结果未知时提供“核对原修改”。
- 测试：路由 7 项、远程页 10 项；相关 15 套 462 项、集成 31 项通过；变异 3 项失败。
- 仍有差异：本机入口的“返回”固定回概览。

**Settings 视觉与动效**（分支完成，主线复核；原件 7057:374044、7057:374085，交接 §3–5、§10、§12.3）
- 正文起始：宽屏 24、手机 16，横向仍为布局的边距；底部安全区只加一次。
- 不透明：次要按钮与紧凑导航常态 #121620、悬停 #1D202A、按下 #252932，边线按原件；按钮、图标按钮、链接、整行入口、字段、开关在降低透明度时各状态都不透明，按下不改透明度。
- 材质与动效：紧凑页头用 Floating（白 4.5%、模糊 24）；液态层只在网页上以光照和深度绘制，不折射，iOS 与降低透明度时不画；菜单退出 180 ms；路径、上级链接、上一页、返回 App 后内容淡入 160 ms；侧栏选中面 220 ms（触屏 260），最多 3.5% 拉伸；减少动态效果时只淡入、不移动不拉伸。
- 测试：样式检查 4 项新增，不固定色值；`app-pages`、`materials` 53 项；变异 4 项失败。
- 仍有差异：对话框关闭没有退出过渡。

**Doctor 与更新**：Roadmap v0.7.0（APP-02、CFG-01）把 App 的 Doctor 页面与更新（检查、开始、修复后继续、重试、恢复结果）列为 Batch 3 各自的部分，尚未交付；没有用空页面代替，不计入 Settings 完成。

**仍存在的差异**（明细见证据目录 `design/differences-zh.md`）：自有服务器面板多出的变量栏待设计确认；本机访问入口的返回固定回概览；对话框关闭无退出过渡；液态折射未做；iOS 硬件键盘未处理。待真实环境：原生窗口行为、图标实际显示、材质在 WebKit 与 iOS 上的渲染、手机软键盘位置、Swift 所有者路径。

**检查**：`pnpm typecheck`（含测试工程）与 `pnpm lint` 通过；jest 91 套、1779 项全部通过；真实 Host 集成测试 11 套、106 项全部通过；`pnpm build:web` 通过，产物已删；文档检查 108 篇 0 问题；文档站从带改动的克隆本地构建通过（测试 76 项，check-export 858 个地址），克隆已删；`git diff --check` 通过。Host 与打包代码本轮未改，未运行 Python 测试。未做桌面、真机、Swift 编译和真实账号。提交推送并经独立复审后，按最终完整 SHA 核对 CI，iOS App、macOS bundle、macOS native 未自动触发则手动运行。

### 19.40 2b15ffb9 复核之后：KD-77 切回供应商后残留密钥变量，本机访问的来源返回，部件选择与字段名称，动效、对话框、iOS 硬件键盘与原生材质（2027-01-03）

起点：用户把 §19.39 提交为 2b15ffb9，远端同为 2b15ffb9，工作区干净；核对 2b15ffb9 与 fcbc9198 的差异即上轮的改动。复审结论：新的 P2（KD-77），KD-76 源码复核通过；本机访问的来源返回、选择入口与文案、动效与键盘、材质降级本轮须完成。依据合并交接第 3 版（只读，Figma 本轮未改）。证据：`~/alphaavatar-ci-evidence/2027-01-03-2b15ffb9-review/`（请求原文、合并差异清单、变异结果、集成测试输出、`changes.diff`）。本轮不做桌面、真机或真实账号核验。

**KD-77：切回供应商服务后残留自有服务器的密钥变量**
- 根因：`TaskModelEditor.choose()` 与 `ServerEditor` 改回供应商服务时只清 `server_path`，`key_path` 不变。服务器专属的 `ALPHAAVATAR_SERVER_KEY_*` 因地址已空而校验失败；普通自定义变量则继续被当作供应商凭据。同类问题：自有服务器面板把当前的变量（可能是供应商自己的自定义变量）预填为服务器的变量；换成另一个供应商时，为原供应商设的变量也会带过去。
- 修复：`form-model.ts` 的 `serviceKey`：变量跟随密钥的接收方，回到表单读到的同一服务时取表单为它读到的值，否则为空（供应商自己的变量）；两个编辑器在接收方改变时（离开自有服务器、换供应商）一起写地址、模型与变量，同一服务下不动变量；面板只在当前就是这台服务器时预填变量。页面从表单传入读到的值（`readOf`、`readKey`）。只改目标字段，不碰已存储的密钥。
- 已核实的 Host 规则：`api_key_env` 可为空（空即供应商自己的变量）；自有服务器留空会把供应商密钥发给它，所以 App 仍要求填写，说明改写，不再称“契约必填”；不据此认为无认证服务可运行；未改协议。输入方式列为待设计确认（建议由 Host 按地址命名，与 CLI 一致）。
- 测试：屏幕 5 项；新的真实 Host 集成测试 `setup-fields.integration.test.tsx` 3 项（先确认原样切回被 Host 拒绝在 `loop.init_config.model`，再经选择面板切回，Host 检查通过并保存；普通变量切回后不再被读取，改读 `OPENAI_API_KEY`；语音服务器同样），渲染真实的编辑器。原有“只清地址”的期望改为三项一起写。变异：去掉变量写入，集成 3/3、屏幕 8 项失败；恢复旧预填 2 项失败。

**本机访问的来源返回与当前项**
- 原来本机入口一律以替换进入、不知道来源，“返回”固定回概览；`LocalAccessScreen` 没有把自己的入口交给外壳，进入后侧栏和紧凑目录中的“访问权限”消失；13 个路由各自传入同一个入口。
- 现在：`paths.hostAccess(id, from)` 与 `Navigate.here` 记下打开它的页面（路径与参数，含配置与 Setup 阶段），`backTo` 只接受本 Host 的页面（不是访问或远程访问本身），否则回概览；外壳与概览为本机 Host 自己带上来源，13 个路由和页面不再传入口；本机访问页各状态都保留当前项，点它再次请求应用（未答复时不重复）；新增“返回”在各状态可用；离开后到达的答复只更新已卸载的页面，不跳转（`still()` 也拦住离开后的跳转）。中继页按来源返回保持不变。
- 测试：来源返回 6 种来源、两种布局四种状态的当前项、请求中离开后答复不跳转、概览入口带来源；变异 3 组各自失败。

**同类选择入口与普通用户文案**
- 已有配置编辑中部件实现的整页候选列表改为 `PartEditor`（共享面板：只列本项候选、当前打勾、选定一次、取消恢复焦点、读取状态、原值不可用、可关闭的部件有“关闭”）；名称用模块的本地化名称，简短用途作提示；设置路径与安装包放进面板的“显示详情”（Geist Mono）。
- 模型字段在编辑概览中按部件分组、用模块名称（与首次 Setup 共用 `modelGroups`、`named`），不再以路径作标签；各模型面板的详情给出路径。首次 Setup 没有部件实现的选择（第 1 步选配置来源）。
- 添加 Host 的配对方式、安装位置纳入控件清单：两项互斥、需要比较的短列表，按交接保留页内比较，与语言页同一组件。
- 测试：部件选择 2 项，编辑概览与首次 Setup 的标签期望更新。

**动效、对话框与键盘**
- 侧栏选中面：每页各画一条侧栏，原来新页面从上一页面的目标开始；现在 `drawnFace` 记录当前实际绘制的位置、高度、拉伸和透明度（只有最后显示的面写入），新的一面从那里转向最新目标，不排队、旧动画不补完。测试：A→B 途中切 C。
- 对话框接 `usePresence`：进入 240 ms、退出 180 ms，途中反向从当下转回；关闭即不接受按压、系统返回和读屏，淡出时保留最后的内容，结束只移除；减少动态效果时只淡出；焦点恢复沿用 Modal。`useEntrance` 随之删除，`usePresence` 的 `show`/`hide` 跨渲染不变。测试 2 项，变异 2 项各自失败。
- iOS 硬件键盘：React Native 只在 Android 上给视图按键事件，新增原生模块 `modules/alphaavatar-keys`（`UIKeyCommand`：方向键、Home、End、回车、空格、Esc；`wantsPriorityOverSystemBehavior = false`，输入框的输入、光标和输入法优先；面板打开时成为第一响应者，输入框正在编辑时不抢）。选择面板把这些按键与网页的按键走同一处理，移到的行画焦点环并滚入视野，回车或空格选择。其他平台为普通视图；原生侧没有该模块时也退回普通视图。Swift 未编译（本机的 Swift 工具链已在之前清理），按 Expo 与 UIKit 的现有写法逐项核对；iOS App CI 会首次编译它。测试 1 项（以替身发送按键）。

**原生材质**
- `material()` 原来只在 Web 加背景模糊，iOS 用半透明填充而不采样后方。按交接 §5 的降级顺序，新增 `samplesBackdrop()`：不采样时（iOS）所有表面为不透明 #121620，保留边线、阴影、文字与焦点；液态层同样只在采样处绘制。控件自身底色画在不透明表面上，不采样，保持原取值；降低透明度仍是用户自己的设置，与减少动态效果互不影响。中途曾把控件底色也改为不透明，这偏离了原件的控件取值（测试指出），已改回只作用于表面。窗口下限与紧凑目录尺寸未改，网页没有新增最小宽度。

**Doctor 与更新**：仍为 Roadmap v0.7.0（APP-02、CFG-01）中 Batch 3 各自的部分，未交付，没有用空页面代替，不计入 Settings 完成。

**仍存在的差异**（明细见证据目录 `design/differences-zh.md`）：已批准降级（液态折射、iOS 不透明表面）；待设计确认（自有服务器的密钥输入方式）；未实现（Doctor、更新页面）；待真实验收（iOS 硬件键盘的实际体验与 Swift 编译、原生窗口、图标、WebKit 与 iOS 上的材质、软键盘位置、Host 电脑应用修改远程访问的路径、完整端到端）。

**检查**：`pnpm typecheck`（含测试工程）与 `pnpm lint` 通过；jest 91 套、1795 项全部通过；真实 Host 集成测试 12 套、109 项全部通过（新增 `setup-fields` 3 项）；`pnpm build:web` 通过，产物已删；文档检查 108 篇 0 问题；文档站从带改动的克隆本地构建通过（测试 76 项，check-export 858 个地址），克隆已删，文档仓库的受控文件无改动；`git diff --check` 通过；检出目录（含被忽略的文件）与开始时相同。Host 与打包代码本轮未改，未运行 Python 测试。新 Swift 模块未编译（本机没有可用的 Swift 工具链），只按 Expo 与 UIKit 的写法逐项核对；未做桌面、真机与真实账号。中途一次误用 prettier 改写了 `picker.tsx` 的格式，已从 HEAD 重建并只重做本轮改动。提交推送并经独立复审后，按最终完整 SHA 核对 Quality、Linux、Docs、iOS App、macOS bundle、macOS native，未自动触发则手动运行。
