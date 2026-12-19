# Claude Code：STT 有界并发转录的测试验证与 Doctor 多段测量修正（VOI-03，2026-12-19）

Batch 2／3 之间的 STT 补丁（[Roadmap VOI-03](../../../ROADMAP/v0.7.0/README.md)）。方案和初版生产代码由 ChatGPT 负责；本记录是初版之后的正式测试、回归、定位和修复。Batch 2 已关闭，其记录不再追加；Batch 3 尚未开始，将使用自己的日志。

## 0. 基线与范围

- **基线**：本地与远端都在 `a94a53553ca7f8cc6886a930376c335e0266f490`（`dev/v0.7.0`），开始时工作区干净；已重读编码规范。
- **初版来源**：
  - `9b090bf7`：ChatGPT 的初版，由用户应用。包括 `openai_segment.py` 的有界并发，以及 `voice_config.py` 的 `voice.stt.max_concurrent_requests`。同一提交还带有 Batch 2 收尾记录与 Roadmap 改动，那部分属于 Batch 2 日志。
  - `a94a5355`：只按编码规范在 `engine.py`、`perception/runtime.py`、`coordinator.py` 三处加空行，没有行为变化。
- **ChatGPT 对推送代码的验证**：并发、生命周期、Router 和配置的定向验证 88 项通过；正式的 `test_openai_segment.py` 原样为 21 passed / 11 failed。我在本机原样运行为 18 passed / 14 failed。差别来自旧测试依赖调度顺序（见 2.3），本身就说明这些用例不稳定。
- **本轮范围**：
  - STT 正式测试迁移与真正的并发回归；
  - Doctor 多段测量与离线样本；
  - 相关文档、Roadmap 与本日志；
  - 用户中途追加：`avatar-host/tests` 按功能嵌套（2.6）。
- **边界**：不提交、推送、发布或部署；不启动 Batch 3；不做桌面核验、系统授权或攻击性验证。

## 1. 初版实现的核对（保留）

- **有界并发**：每个音频源一个流，固定 `max_concurrent_requests` 个请求消费者，默认 4。
- **有界排队**：请求队列 `request_queue_size` 默认 8；放不下的那一段报 `request_queue_full`，只影响这一段。
- **单段隔离**：失败、超时只结束自己那一段；`flush` 只清掉尚未提交的缓冲段，不影响进行中的请求。
- **排空与关闭**：
  - `end_input` 让已接受的请求全部完成，流再自然结束；
  - `aclose` 共享同一个关闭任务；调用方被取消时，清理仍完成后才把取消传出（`wait_for_cleanup`）；关闭会结束进行中的请求。
- **身份与 generation 隔离**：结果保留 segment 身份。Router 为每个 source generation 建自己的流并按 `(source, generation, segment)` 分派，旧 generation 迟到的结果只回到它自己的段。
- **模型输入按说出顺序**，由三个所有者分别保证：
  - 轮次判断的 `InputWindow.text` 按片段开始顺序拼接；
  - Engine 按观测的 `time_range.start` 排序后组成 Turn 文本；
  - Context 渲染按片段开始时间排序。
- **RTC 字幕的顺序与此无关**：通过 RTC 显示的用户字幕（`LiveKitUserTranscriptOutput`）在每段转录到达时发送，也就是按完成顺序，后一段的字幕可能先于前一段出现。本轮没有改变这一点，也不把它写成已解决；Voice README 已说明。
- **结论**：生产代码的并发部分没有发现阻断缺陷，保留初版结构。

## 2. 发现的问题与修改

### 2.1 配置模板缺 `voice.stt.max_concurrent_requests`（实际缺陷）

- **现象**：`test_template` 要求每个 profile 写出 schema 的每个公开设置，初版只加了 schema 字段。该测试在 `a94a5355` 上失败，CI 中也失败（第 4 节）。
- **修复**：Host 的 `configs/templates/plugins/foundation/voice.yaml` 与 `examples/agent_configs/roles/demo.yaml` 各加一行 `max_concurrent_requests: null  # openai_segment: requests at once per source; null: 4`。

### 2.2 Doctor 需要的时间点由生产者记录

- **新增字段**：`stt.request` 日志增加四项。
  - `started_time_ns`：请求开始的单调时钟时间；记录本身的时间即请求结束。
  - `request_limit`：插件允许的同时请求数。
  - `running_at_commit`、`waiting_at_commit`：该段提交时正在进行、正在排队的请求数。
  - 计数在请求开始时加一，在 `finally` 中减一。
- **白名单**：Core 日志字段白名单（`core/log/events.py` 的 `_FIELDS`）同步加入这四项。
- **测试抓到的问题**：白名单之外的字段会让 `log_event` 抛错。由于抛错发生在 `_transcribe` 的 `finally` 中，已经发出终稿的段会被再报一次失败。补字段时测试直接抓到了这一点，加入白名单后消失。

### 2.3 旧测试的串行假设（迁移，不是生产缺陷）

- **`test_openai_segment.py` 的问题**：
  - 测试服务按请求到达顺序分配回答；
  - 读到最后提交那一段的终态就停止读取，漏掉较早但尚未完成的请求；
  - 按日志位置推断 segment；
  - 计时与连接复用的断言默认一次一个请求。
- **改法**：
  - 每段音频用段号填充，服务从 WAV 数据（第 44 字节起）读出段号，按段回答、按段设门控、记录到达与应答顺序；
  - `settled()` 按 `segment_id` 收齐所有目标段的终态；`requests()` 按 `segment_id` 关联插件日志；
  - 只有确实验证连接复用和串行排队的用例显式设为一路（`one_at_a_time`），并在用例中说明；其余用例按默认四路运行。
- **`avatar-host` 的 `test_transcript_deadline.py`**：两个用例在 `a94a5355` 上失败，CI 也失败。
  - 原因一：按请求到达顺序分配回答，同时发出的两个请求可能拿错答案；
  - 原因二：假设下一段的请求排在迟到请求之后。
  - 改为按片段音频分配回答，并先等迟到终稿实际到达 Router，再断言它没有进入任何 Turn；原来的断言在并发下可能在终稿到达前就通过。

### 2.4 Doctor 的多段测量（`tools/doctor/measure.py`）

- **原问题**：`nodes()`、`segments()` 按 `recorded_time_ns` 取最后到达的终稿，并把它所在片段的 VAD close 当作 `input.vad_close`。并发下这一段可能是较早说出、较晚完成的段，其 VAD close 早于最终语音。在 `a94a5355` 的 `measure.py` 上用同一合成时间线验证：
  - `input.vad_close` 被并入下一行（“VAD close came out of order”）；
  - `input.final_transcript` 从最终语音起算 500 ms；
  - 没有说明这其实是前一段在拖尾。
- **修复**：
  - **三个时刻分开**：音频时序中最后说出的段（按片段关闭记录的语音结束时间，没有时按提交时间）；最后完成的必要段；整组必要转录齐备的时刻（即最后完成者的终稿）。
  - **chain 的节点**：`vad_close` 取最后说出的段；`final_transcript`（标签仍为 Final transcript）是全部必要转录齐备的时刻。`input` 总耗时仍是从最终语音到齐备的实际等待，不把重叠的请求相加。
  - **拖尾说明**：较早的段最后完成时，`input.final_transcript` 的 note 写明是第几段、比最后说出的段晚多少。
  - **新指标**：`stt_transcripts`（必要转录数）、`stt_requests_at_once`（按插件记录的开始与结束，最多同时进行数）、`stt_slot_wait`（提交时额度已满的段等待空闲请求的最长时间；没有这种段时为 0 并注明）、`stt_last_spoken` 与 `stt_trailing`（两者相加正好是 `input.final_transcript`）。
  - **缺数据不猜**：插件不记录请求开始或提交时情况的，同时进行数与额度等待都写“not measured”。
  - **逐段字段**：每个场景新增 `transcriptions`（JSON），按说出顺序给出每段的语音、关闭、提交、请求开始、终稿、请求结束（均从最终语音起、同一单调时钟），以及队列等待和提交时前面的请求数。
  - **报告**：CLI 新增分组 “STT, across the Turn's transcripts”；原分组 “STT, the Turn's final” 保留，就是最后完成的那份转录的请求。`scripts/quality/doctor_compare.py` 加入新行。

### 2.5 Doctor 的离线样本与替身（`tests/support/doctor_doubles.py`）

- **原盲区**：两段有声区间只隔 0.2 秒，不足以形成两个 VAD 片段；STT 替身固定延迟返回，也绕过真实插件的队列。所以之前既没有验证跨段并发，结果摘要也没有覆盖多段。
- **补充**：
  - `speech`：可给出多段有声区间，中间的停顿足以关闭片段。默认值与原样本逐字节相同，已有的单段和两句完整性测试不变。
  - `real_stt`：不替换 `openai_segment`，由测试进程在 loopback 上提供转录服务。
  - `WholeTurnRunner`：窗口包含样本的每一段有声区间时才结束这一轮，使多个片段属于同一输入。
- **新场景**（`tests/doctor/test_session.py`，经 CLI、诊断子进程、真实 VAD 片段和真实插件）：
  - **A 慢 B 快、前段拖尾**：第一段的回答等第二段应答之后再晚 0.3 秒，用事件门控而不是墙钟阈值。证明第二个请求在第一个应答之前发出并完成，两句都在转录中且按说出顺序；同时进行数为 2，`stt_trailing > 0`，note 指出第 1 段拖尾，各行相加关系成立。
  - **超过并发上限**：`max_concurrent_requests: 1`。第二段提交时额度已满，`running_at_commit == request_limit == 1`，它的请求在第一个结束后才开始；同时进行数为 1，`stt_slot_wait > 0` 并注明。

### 2.6 `avatar-host/tests` 按功能嵌套（用户中途要求）

- **原则**：对应 Host 包的功能；`doctor`、`setup`、`upgrade`、`cleanup` 沿用“每个 Host 命令的测试在 `tests/<command>/`”的既有规则；`cli`、`configs`、`packaging`、`fixtures` 不变。
- **移动**：

| 原位置 | 新位置 |
| --- | --- |
| `test_health.py`、`test_local_sockets.py`、`test_host_lifecycle.py` | `application/`（后者改名 `test_lifecycle.py`） |
| `test_transcript_deadline.py`、`test_transcription_order.py`、`test_turn_admission.py`、`test_turn_participants.py` | `execution/` |
| `test_host_log.py` | `log/` |
| `test_release_version.py` | `version/` |
| `config_samples.py`、`configured_chain.py`、`doctor_doubles.py`、`gateway_doubles.py`、`large_samples.py`、`management_doubles.py`、`upgrade_samples.py`，以及 `test_large_samples.py` | `support/` |
| `management/test_protocol.py` | `management/api/` |
| `management/test_avatar_service.py` | `management/avatar/` |
| `management/test_home.py` | `management/configuration/` |
| `management/test_devices.py` | `management/devices/` |
| `management/test_local_entry.py` | `management/entries/` |
| `management/test_operations.py` | `management/operations/` |
| `management/test_first_authorization.py`、`test_local_operations.py` | `management/pairing/` |
| `management/test_remote_access.py`、`test_remote_mapping.py`、`test_remote_relay.py`、`test_remote_relay_config.py` | `management/remote/test_access.py`、`remote/mapping/test_mapping.py`、`remote/relay/test_relay.py`、`remote/relay/test_relay_config.py` |
| `management/test_identity.py`、`test_security.py`、`test_tls.py` | `management/security/` |

- **保持在 `management/` 顶层**：`test_host_service.py`、`test_layers.py`、`test_layout.py`，它们覆盖整个管理服务。
- **配套改动**：
  - `pyproject.toml` 的 pytest `pythonpath` 由 `avatar-host/tests` 改为 `avatar-host/tests/support`，辅助模块仍按模块名导入，包括 Doctor 诊断子进程和推理 worker；
  - 层级加深的测试修正按文件定位的仓库根（`parents[N]`），大样本清单路径随 `large_samples.py` 修正；
  - `docs/bugs(-zh).md` 的 KD-17 改为新路径。
- **暂存**：用 `mv` 而不是 `git mv`，没有暂存任何改动。

### 2.7 新增的媒体顺序回归

- **端到端**（`execution/test_transcription_order.py`）：用配置链和真实插件，转录服务按片段音频回答并门控。第二段的请求在第一段未应答时发出并先完成，Router 的终稿顺序为“第二、第一”；Turn 文本、轮次判断得到的转录和模型输入都按说出顺序。
- **Context 单元**：转录按完成顺序发布（后一段先发布），模型输入仍按说出顺序（`test_turn_history.py`）。

## 3. 验证

- **离线测试**（`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：
  - 全仓库 `uv run --no-sync pytest -p no:cacheprovider`：1787 passed（8 分 12 秒）。242 个警告与 `a94a5355` 的 CI 相同，不是新增。之后按格式重排的两个测试文件单独重跑，73 passed。
  - 目录调整后 `avatar-host/tests` 单独运行：1227 passed。
  - 稳定性：`test_openai_segment.py` 连续 3 次 46 passed；Doctor 的两个多段场景连续 3 次通过。
- **检查**：
  - `uv lock --check`、`scripts/quality/check_workspace.py`（16 个成员一致）、`ruff check .` 通过；
  - `ruff format --check .`：975 个文件，两个测试文件格式化之后通过；
  - `scripts/docs/check_docs.py`：108 份，0 个问题；`git diff --check` 通过；
  - 文档站从带本轮改动的本地克隆构建（已删除的文件在克隆中同样删除）：76 个测试通过，check-export 858 个地址，文档站仓库没有改动。
- **在旧代码上的失败证据**：
  - **串行实现**（`90e27cb0` 的 `openai_segment.py` 置于 `PYTHONPATH` 之前）：新增插件测试中 5 个失败，都是等不到后一个请求发出而超时：后一段先完成、默认四路及第五段排队、队列满、`end_input` 排空、关闭两次或被取消。失败、超时、flush、两个音频源这 3 个隔离用例在串行实现上也通过，因为它们描述的行为在两种实现下都成立。
  - **配置链**：媒体顺序端到端用例在 `90e27cb0` 的生产代码上失败；按片段音频分配回答的两个截止期限用例在 `90e27cb0` 上通过。
  - **`a94a5355` 本身**：模板用例、两个截止期限用例和 `test_openai_segment.py` 的 11 个旧用例失败，与该提交的 CI 一致（第 4 节）。
  - **旧 `measure.py`**：同一合成时间线（第 1 段慢、第 2 段快）上，`input.vad_close` 被并入下一行，拖尾没有说明。新的测量与 Doctor 场景用例依赖新增字段，在旧代码上直接失败。
- **清理**：早先几次 `python -I` 检查忽略了 `PYTHONDONTWRITEBYTECODE`，在工作区留下 17 个未纳入版本控制的 `__pycache__`，已删除；之后的检查都加 `-B`，最终没有残留。

## 4. CI

- **`a94a53553ca7f8cc6886a930376c335e0266f490` 自己的运行**（交接时查询一次，push 触发，尝试 1）：
  - Quality 50486850815 **失败**：install 作业第 9 步 “Run deterministic offline tests” 为 14 failed、1751 passed，正是本轮处理的模板 1 项、截止期限 2 项和 `test_openai_segment.py` 11 项；
  - Linux package 50486850787、macOS package 50486850791、iOS App 50486850782 通过；
  - Docs site 按路径规则未触发；Release 只在 `v*` 标签上运行，未触发。
- **`9b090bf7` 的运行**：Quality、Linux、macOS、iOS 被 `a94a5355` 的推送按非 main 分支的并发规则取消，属于新推送造成的取消；Docs site 50486596062 通过。
- **本轮修改**：尚未提交，没有自己的 CI。

## 5. 未验证项

- **真实服务**：没有运行真实 OpenAI 转录服务的并发测量（速率限制、真实延迟、服务端对 4 路并发的行为）。离线受控结果只证明插件、Router、Doctor 的行为，不代表真实服务的时延。
- **字幕顺序**：RTC 字幕按完成顺序送达，尚未解决（见第 1 节）。
- **完整验收**：真实设备与网络、完整人工端到端验收，留到 v0.7.0 最后。

## 6. 状态与下一步

- 本轮修改停在审查。
- 审查通过、提交并核对对应提交的 CI 之后，再进入 Batch 3：先处理长操作的恢复与幂等前提，再做 Setup、配置原文编辑与安全保存、默认 bundle、凭据、Doctor、Avatar 启停和更新；Batch 3 使用自己的日志。

## 7. db95db9 复核修复（2026-12-19）

### 7.0 开始状态与范围

- **基线**：`db95db9fb17eb7d7333549f4befa58924d8da9ef`（第 0–6 节的内容，由用户提交）。本地与远端一致，工作区干净。
- **复核结论**：独立日志和测试目录调整没有阻断问题；还有两个 Doctor 的 P2，先修复，再关闭这轮 STT/Doctor 收尾。复核方复跑 73 项 STT/Doctor 正式测试通过；Host 全链路测试受复核环境的 Unix socket 权限限制，没有独立复跑全部 1787 项。

### 7.1 P2：真实的额度等待被报告为 0

- **原因**：`stt_slot_wait` 只看 `running_at_commit`，忽略排在前面的待执行任务（`waiting_at_commit`）。连续提交五段、默认四路时，请求 worker 还没调度到，五段记录的 running 都是 0，但第五段前面已有四个排队，仍须等待空位。复核方复现：第五段排队 410 ms，`stt_slot_wait` 却为 0，并称没有等待。
- **修复**：
  - 一段提交时，前面的请求（进行中的加上排在它之前的）达到插件的同时上限，才算等待空位。
  - 四个字段（`queue_ms`、`request_limit`、`running_at_commit`、`waiting_at_commit`）任一缺失都记为未测量，不当作 0。
  - note 改为 “committed behind as many requests as run at once” 和 “none waited: fewer requests than run at once were ahead of each”。
- **回归**：
  - 合成时间线：五段集中提交，前四段 running 0、waiting 0–3，第五段 waiting 4 → 410 ms 并注明；三个字段各自缺失时均为未测量。
  - 插件：五段在一次突发中提交，没有让出事件循环，日志记录为 (0,0)…(0,4)；第五段的请求在一个请求结束后才发出。这证明生产者如实记录了复核方的场景。
  - Doctor 真实链路场景的 note 文字同步。

### 7.2 P2：部分时序证据缺失时误判终段和拖尾

- **原因**：`_spoken()` 把无法排序的段排除，再取剩余段中的最后一个当作终段，并且混用两种证据（语音结束时间和提交时间）。复核方复现：实际顺序 A→B，B 的 close 与 commit 记录缺失，报告把 A 标为终段，并把 B 描述为“前段拖尾 450 ms”。InputTrace 本身允许丢记录，所以这个分支必须覆盖。
- **修复**：
  - 说出的顺序只用一种证据，所有段都有才用：优先每段关闭记录的语音结束时间，其次每段的提交时间。
  - 任何一段缺失时顺序为未知：最后说出的段、它的 VAD close、`stt_last_spoken` 与 `stt_trailing` 都为未观测（“its segments' speech order was not recorded”），`input.vad_close` 并入下一行；整体转录齐备的时刻（Final transcript）与 input 总耗时保留。
  - `transcriptions` 中的位置和 `last_spoken` 为 None，`came_last` 仍按终稿时间给出。
  - 只有一段时，它的顺序自明。
- **回归**：B 的 close 与 commit 都缺失时如上；只缺 close 时，按每段的提交时间排出顺序，B 仍是终段。

### 7.3 RTC 字幕的顺序（方案待定，本轮不改代码）

- **确认**：复核方确认用户字幕出口（`LiveKitUserTranscriptOutput`）按结果到达顺序发送。文本属性没有媒体时间，legacy 字幕的 `start_time` / `end_time` 都是 0，客户端仅凭现有消息无法可靠恢复语音顺序。Turn 和模型输入的说话顺序保证没有延伸到 RTC 字幕。
- **用户决定**：不登记缺陷，要修复；本轮先完成两个 P2，修复方案另行给出。修复不放在 App 侧，而在 Host/RTC 侧。
- **现有客户端**：本仓库 App 的交互页面仍是占位。外部 Demo（AlphaAvatar-web）用 `useSessionMessages`，它只保留文本、接收时间和发送者，丢掉文本流的属性，并按首次收到的时间排序。所以只给 RTC 消息加字段，现有 Demo 不会改变显示。
- **改动**：没有修改 AlphaAvatar-web。Roadmap VOI-03 与 Voice README 仍说明字幕按到达顺序发送。

### 7.4 文档

- `docs/cli/doctor(-zh).md`：`stt_slot_wait` 的定义（前面的请求包括排队的；缺字段不当作 0）；说出顺序的证据，以及顺序未知时终段为未观测。

### 7.5 验证

- **测试**：
  - `avatar-host/tests/doctor/test_measure.py`：33 passed；
  - Doctor 目录加 CLI 的 Doctor 与渲染测试：136 passed（含经真实链路的多段场景）；
  - `test_openai_segment.py`：连续 3 次 47 passed；
  - 全仓库 `uv run --no-sync pytest -p no:cacheprovider`：1794 passed（8 分 15 秒）。
- **检查**：`uv lock --check`、`check_workspace.py`、`ruff check .`、`ruff format --check .` 通过；`check_docs.py` 108 份，0 个问题；`git diff --check` 通过；文档站从带本轮改动的本地克隆构建，结果见交接。
- **在 db95db9 上的失败证据**（该提交的 `measure.py` 置于 `PYTHONPATH` 之前）：新增的 6 个测量用例中 5 个失败。
  - 集中提交：报告 0 并称“none waited”；
  - 三种缺字段：报告 0，或旧的说明文字；
  - B 的 close 与 commit 丢失：把 A 当作终段。
  - 只丢 close 的那一个在旧代码上也通过，因为提交时间仍能排序。
- **清理**：没有残留的 `__pycache__`；AlphaAvatar-web 没有改动。

### 7.6 CI

- **`db95db9fb17eb7d7333549f4befa58924d8da9ef` 自己的运行**（交接时查询一次，push 触发，尝试 1）：Quality 50499111125、Linux package 50499111142、macOS package 50499111116、iOS App 50499111103、Docs site 50499111466 全部通过；Release 未触发（只在 `v*` 标签上运行）。复核时 Quality 和 iOS 仍在运行，现已完成并通过。
- **本轮修改**：尚未提交，没有自己的 CI。

### 7.7 状态

- 两个 P2 已修复并补回归，停在审查。
- RTC 字幕顺序：修复方案已提交给用户，待确认后实施。
- 第 5 节的未验证项不变：真实服务的并发测量，以及完整的人工验收。

## 8. RTC 字幕按说话顺序（1d653ce5 之上，2026-12-20）

### 8.0 开始状态与范围

- **基线**：`1d653ce5f3f29bdc33d3374d4127edb9b5a10dea`（第 7 节的两个 Doctor P2，由用户提交并推送；复核 80 项相关测试通过）。本地与远端一致，工作区干净。
- **确认的方案**：
  - Core 提供按语音顺序读取转录的能力，RTC 消费这个有序接口；
  - STT 保持并发，原始结果照常立即写入 Core；
  - 不发送占位字幕，不修改客户端或 alphaavatar-web，不开始 Batch 3。

### 8.1 Core：按说话顺序读取转录（`core/perception/transcripts.py`）

- **待定状态**：`AwaitedTranscripts`，由 `PerceptionRuntime` 在同一把锁下随发布更新。
  - 当前 generation 的每个已关闭片段（`SPEECH_SEGMENT`）开始等待转录；
  - 等待在以下情况结束：为它发布 `TRANSCRIPT_SEGMENT` 或 `TRANSCRIPT_UNAVAILABLE`；更新的 generation 出现（`source_retired`）；该 generation 被 `SPEECH_CANCELLED` 取消（`source_cancelled`）；超过 1024 条上限（`capacity`）。
  - 不使用 `active_speech_segments`：语音活动在片段关闭时就已结束。
- **读取方**：`TranscriptReader`，`PerceptionRuntime.transcript_reader(consumer_id, hold_sec=5.0, max_held=64)`。
  - **订阅起点**：创建时文本流的末尾；创建前已在等待的片段仍排在前面。
  - **一致的读取**：每次读取在运行时的锁下读取文本流的新记录并核对待定状态。发布与状态更新在同一把锁下完成，所以“A 已不在等待”时 A 的结果一定已在本次读到的记录中。
  - **交付**：某个终稿所在的 generation 仍在等待更早的片段时，它被暂存；读取循环照常摄取 A、B 及后续结果。A 结束后，交付 A，并连续交付其后已就绪的结果。
  - **排序依据**：原始语音片段的媒体区间，即其单调时钟上的开始与结束；同一 generation 的片段不重叠。不依据转录返回顺序、UUID 字符串或不同流的游标。
  - **隔离**：按会话（每个运行时一份）、语音来源和 generation 分开；不同来源和 generation 互不等待。
  - **异步等待**：文本流的通知、待定状态的变化通知（结束而没有转录记录时），以及最早一组暂存结果的期限，三者先到者唤醒。不轮询，不忙等，不跨 await 持锁；唤醒用的 future 与读取在同一次加锁中登记，不会漏掉通知。
  - **推进**：暂存超过 `hold_sec` 或超过 `max_held` 时，越过仍在等待的片段，原因写入读取结果的 `skipped` 和输入追踪（`perception.transcript_skipped`，原因 `hold_expired`、`capacity`）。这不是 STT 请求失败。之后才到的那段终稿记为 `late`，不再插入；已交付片段的重复结果记为 `duplicate`；文本流缺口记为 `stream_gap` 并附 `missed_count`。原始流和追踪照常保留这些结果。
  - **关闭**：只释放自己对文本流的读取，不关闭共享运行时，也不影响其他读取方；重复关闭只释放一次；关闭后再读会报错；读取被取消时状态保持完整。
- **媒体原点**：`PerceptionRuntime.started_at` 是会话的媒体原点；`RuntimeTimeRange.offsets_ms()` 在单调时钟上给出距原点的整毫秒数。

### 8.2 生产者的终态上报（Router 的 `speech_transcription.py`）

- **检查结果**：原来只有当前、未取消 generation 的 `final_empty`、`error`、`rejected`、`closed_without_final` 会发布 `TRANSCRIPT_UNAVAILABLE`。以下各种结束只写进追踪，没有通知 Core：
  - flush（`cancelled`）；
  - 非正常关闭：generation 退役，或 `input_rejected`、`commit_rejected`、`frame_gap`、`processing_error`；
  - 输入缺口、`stale`、已退役或已取消 generation 的任何结束；
  - 停止时的结束。
  这样有序读取会一直等到期限才推进。
- **修复**：除终稿外，每种结束都发布 `TRANSCRIPT_UNAVAILABLE`。
  - 原来就发布的那部分保持不变：带 STT 的提示，`affects_input=True`；
  - 其余（被丢弃的语音）为 `affects_input=False`，`system_notice_code=None`。
  - Core 的 `transcript_unavailable` 新增 `affects_input`（默认 True），轮次判断只忽略 `affects_input=False` 的记录，所以模型侧处理不变。
  - 不能用 `system_notice_code=None` 区分，因为 `STTBase.fallback_code` 默认就是 None，表示“不提示”，原本就会进入轮次判断。

### 8.3 RTC：消费有序接口并携带媒体时间（`rtc/livekit/transcript/user.py`）

- **读取**：`LiveKitUserTranscriptOutput` 改为读取 Core 的转录读取方（新增 `hold_sec`，默认 5），在启动时创建，关闭时只关闭自己的读取方。跳过记录在 debug 日志中。发送队列先进先出，两种协议依次发送，顺序由 Core 保证。
- **时间**：每条字幕的媒体区间只算一次，来自原始语音片段的 Core `time_range`，即距会话媒体原点的整毫秒数（单调时钟，来源切换 generation 时不变），存入待发送项，两种出口共用。
  - B 即使等 A 之后才发送，仍保留 B 自己的语音时间。
  - **legacy**：`start_time` / `end_time` 不再固定为 0。锁定版本 `livekit` 1.1.2 的 `TranscriptionSegment` 为整数字段，协议为 `uint64`，未规定单位；JS 客户端 2.18.6 原样转成数字。单位由本契约规定为毫秒，并写入 RTC README。
  - **文本流**：新增 `alphaavatar.media_start_ms`、`alphaavatar.media_end_ms`，以及 `alphaavatar.media_origin_unix_ms`（原点的墙钟时间）；原有的会话、来源、generation、片段身份不变。
- **没有改动**：没有发送任何占位文本，没有修改客户端或 alphaavatar-web，没有引入客户端重排。

### 8.4 测试

- **Core**（`avatar-core/tests/test_transcript_reader.py`，15 项，事件门控，用“循环运行后读取仍未返回”判断暂存）：
  - B 先完成时原始流已有 B，有序读取暂不交付，A 完成后交付 A、B；
  - 多段逆序完成，按顺序连续交付；
  - 前段失败、空结果、拒绝、取消、关闭无终稿、stale（参数化）之后，后段继续，不产生占位；
  - 越过期限后迟到的 A 不倒插，原始流与追踪仍有它；
  - 流缺口、容量上限、其他来源与 generation 切换、取消 generation、订阅起点；
  - 多个读取方互不影响，重复关闭、关闭后读取、读取被取消；重复结果。
- **Router**（`test_speech_transcription.py`）：
  - 每种非终稿结束都进入 Core，`affects_input` 与提示和原来一致，被丢弃的语音为 False，轮次判断只接收原来那一种；
  - Router → Core → 有序读取方：B 先完成时交付 A、B；A 的请求失败时交付 B，并说明 A 为 `error`。
- **RTC**（新建 `avatar-rtc/tests/test_user_transcript.py`，并加入 pytest 的 `testpaths`；此前 RTC 包没有任何测试）：用房间测试替身检查实际发送内容。
  - 两种协议的文字顺序、片段身份和媒体区间一致；
  - B 等待 A 后才发送，仍保留 B 原来的语音时间；
  - 前段没有文字时只发送后段。
- **既有保证**：配置链上的 Turn 与模型输入顺序、截止期限、Doctor 测量等用例都在全量运行中通过（见 8.5）。

### 8.5 验证

- **定向测试**：
  - Core 读取方 15 项连续 3 次通过；
  - Router 的转录测试 20 项连续 3 次通过；
  - RTC 2 项通过。
- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1814 passed（8 分 14 秒），比上一轮多 20 项，即本轮新增的 Core 15、Router 3、RTC 2；配置链的 Turn 与模型输入顺序、截止期限和 Doctor 测量用例都在其中。
- **检查**：
  - `uv lock --check`、`check_workspace.py`、`ruff check .`、`ruff format --check .`（978 个文件）通过；
  - `check_docs.py` 108 份，0 个问题；`git diff --check` 通过；
  - 文档站从带本轮改动的本地克隆构建：76 个测试通过，check-export 858 个地址，文档站仓库没有改动。
- **修复前的失败证据**（1d653ce5 的生产代码置于 `PYTHONPATH` 之前）：
  - 用同一个房间替身驱动当时的 `LiveKitUserTranscriptOutput`：B 先完成时，两种协议都先发送 B（“plus three?”）再发送 A（“What is two”），legacy 的 `start_time` / `end_time` 都是 0。
  - 新的 RTC 测试在旧代码上失败（没有 `started_at`）；Router 的终态测试失败（没有 `affects_input`，被丢弃语音的结束没有发布）；Core 读取方测试无法导入（接口不存在）。
- **清理**：没有残留的 `__pycache__`；AlphaAvatar-web 没有改动。

### 8.6 CI

- **`1d653ce5f3f29bdc33d3374d4127edb9b5a10dea` 自己的运行**（交接时查询一次，push 触发，尝试 1）：
  - Quality 50507565790、Linux package 50507565826、macOS package 50507565804、Docs site 50507566212、iOS App 50507565800 全部通过（iOS 第一次查询时仍在运行，交接前再查一次已完成）；
  - Release 未触发。
- **本轮修改**：尚未提交，没有自己的 CI。

### 8.7 未验证项与状态

- **离线证据**：Core、Router 和 RTC 的上述测试都是离线测试替身，RTC 用房间替身而不是真实 LiveKit 服务。
- **真实服务**：没有在真实 LiveKit 房间、真实 STT 服务和外部 Demo 上验证字幕显示，留到 v0.7.0 最后的人工验收。
- **状态**：停在审查；不开始 Batch 3。

## 9. c5a274f 复核修复（2026-12-20）

### 9.0 开始状态与范围

- **基线**：`c5a274f364329a7fb950252e525718d18bda45ca`（第 8 节的内容，由用户提交）。本地与远端一致，工作区干净。
- **复核结论**：方案方向符合约定，确认 3 个 P2 和一处规范收尾。复核方本地定向 70 项测试、Ruff、格式与 diff 检查通过，边界缺陷由额外复现确认；完整 1814 项没有复跑（Host 部分受其环境的 Unix socket 限制）。
- **保留**：STT 并发、原始转录流及时发布、RTC 独立有序消费、两种出口共用同一段原始语音的媒体时间，没有占位字幕，也没有修改客户端。
- **边界**：不开始 Batch 3；不暂存、提交、推送、发布或部署。

### 9.1 P2：已结束的转录被后来的关闭事件重新加入等待

- **原因**：A 的首帧被拒绝或请求提前报错时，Router 先发布了 `TRANSCRIPT_UNAVAILABLE`；随后 A 的 speech close 才发布，`AwaitedTranscripts.observe()` 又把 A 加入等待，而 Router 不会再发布终态。正常完成的 B 因此要等满默认 5 秒。复核方经实际 Router → Core 链路复现。
- **修复**：
  - `AwaitedTranscripts` 保留一份有界（1024）的已结束片段记录；
  - 终稿、不可用转录、来源退役、取消和容量结束都记入；
  - 已结束的片段不会再因为之后的关闭而进入等待，事件的先后顺序不再影响结果。
- **回归**：
  - Core：A 的不可用转录先于 A 的关闭发布，B 立即交付，A 只报告自己的结束（`rejected`），没有 `hold_expired`；
  - Router：segment-a 的首帧被拒绝（`missing_segment_start`）后它才关闭，segment-b 的终稿在 60 秒期限内立即交付。

### 9.2 P2：释放前段字幕延长了后段已经开始的等待期限

- **原因**：期限按 generation 记录（`_held_since`）。A、B、C 中 C 先完成，A 随后完成并被释放时，清除了整个 generation 的计时，C 等待 B 的期限重新开始。复核方实测 `hold_sec=0.2` 时 C 约 0.33 秒才释放。
- **修复**：
  - 每个暂存的终稿记下自己被暂存的时刻，截止时间为该时刻加 `hold_sec`，其他段的释放不改变它；
  - 越过等待段时，只越过截止已到的终稿之前的那些等待段；
  - 等待超时取最早被暂存的那个终稿；
  - 时间改用运行时自己的时钟（`PerceptionRuntime.clock`），测试可以控制，不依赖墙钟阈值。
- **回归**：用可控时钟，`hold_sec=10`。C 在 0 秒暂存；8 秒时 A 完成，只交付 A；11 秒时 C 按自己的截止交付，B 记为 `hold_expired`。

### 9.3 P2：关闭读取方不会结束已挂起的 `read()`

- **原因**：没有新事件时，`close()` 之后读取任务仍然永久等待，它在共享状态中的唤醒等待器和对文本流的等待也没有释放。RTC 先取消任务再关闭，所以避开了这个问题，但 Core 公共接口的关闭语义不完整。
- **修复**：
  - 读取方记下本次读取的唤醒 future；
  - `close()` 在锁下把它移出共享状态并唤醒；
  - 挂起的读取醒来后以“已关闭”报错结束，并取消它对文本流的等待；
  - 读取方一次只服务一个读取。
- **回归**：挂起的读取在关闭后立即以“closed”报错结束；共享状态中没有残留的等待器，也没有残留的读取任务。

### 9.4 规范收尾

- `TranscriptSkip`、`OrderedTranscripts` 移入 `core/perception/schemas/transcript.py`，由 `perception.schemas` 导出；`perception` 包只导出 `TranscriptReader`。测试改为从 `schemas` 导入。

### 9.5 修复前的失败证据

用同一个脚本，经公开接口，分别在 c5a274f 的代码（置于 `PYTHONPATH` 之前）和本轮代码上运行：

| 场景 | c5a274f | 本轮 |
| --- | --- | --- |
| A 先结束、后关闭，B 已完成 | B 没有交付（只给出 A 的 `rejected`） | 立即交付 B |
| A/B/C，C 先完成，`hold_sec=0.2` | C 在 0.30 秒才释放 | C 在 0.20 秒释放 |
| 挂起的读取被关闭 | 1 秒后仍在等待 | 以 RuntimeError 结束 |

新的测试文件从 `perception.schemas` 导入类型，在 c5a274f 上无法收集，所以用上面的脚本作为行为证据。

### 9.6 验证

- **定向测试**：Core 读取方 18 项、Router 转录 21 项、RTC 2 项，共 41 项，连续 3 次通过。
- **全仓库**（`uv run --no-sync pytest -p no:cacheprovider`，`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1818 passed（8 分 13 秒），比上一轮多 4 项（Core 3、Router 1）。
- **检查**：
  - `uv lock --check`、`check_workspace.py`、`ruff check .`、`ruff format --check .`（979 个文件）通过；
  - `check_docs.py` 108 份，0 个问题；`git diff --check` 通过；
  - 文档站从带本轮改动的本地克隆构建：76 个测试通过，check-export 858 个地址，文档站仓库没有改动。
- **清理**：没有残留的 `__pycache__`。

### 9.7 CI

- **`c5a274f364329a7fb950252e525718d18bda45ca` 自己的运行**（交接时查询，push 触发，尝试 1）：
  - Quality 50512069009、Linux package 50512069039、macOS package 50512069012、Docs site 50512069409 通过；
  - iOS App 50512069072 仍在运行；
  - Release 未触发。
- **本轮修改**：尚未提交，没有自己的 CI。

### 9.8 状态与未验证项

- 三个 P2 与规范收尾已修复并补回归，停在审查；不开始 Batch 3。
- **未验证**：真实 LiveKit 房间、真实 STT 服务和外部 Demo 的字幕显示，留到 v0.7.0 最后的人工验收。
