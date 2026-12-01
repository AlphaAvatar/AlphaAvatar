# Host 管理基础 — Claude Code 日志

- 基线：
  - 主仓库远端 `dev/v0.7.0` 的 `ba087560`；开始时工作区干净；远端 CI（Quality、Linux package、Docs site）全绿。
  - 日期为 CST，2026-11-29 起。
- 目标：App 在没有有效 Avatar 配置、Avatar 未启动或启动失败时，仍能连接 Host，完成配置、凭据管理、Doctor、启动和故障修复。复用现有的配置、CLI、Doctor 和进程管理，统一调用入口、状态和操作进度。
- 范围：本阶段只做后端接入基础，App 页面随后开发。改动留在工作区，供用户 review。

## 1. 现状

- **一次命令即一个进程：** `alphaavatar start` 在一个进程里依次完成以下步骤（`cli/commands/run.py`）：
  - 读取 `.env` 和已存凭据，写入进程环境变量；
  - 选择并加载配置，校验插件和已安装能力；
  - 准备应用目录和 Avatar 工作区；
  - 按配置启用日志；
  - 构造 `AvatarHost` 并运行到收到信号。

  配置错误时进程以 2 退出，没有任何入口可供修复。
- **`AvatarHost` 的所有权：**
  - 会话后端、`ExecutionManager`、`ProcessSupervisor`（执行子进程）和共享的 `InferenceRuntime` 都归 `AvatarHost` 所有；
  - 只读的 `HealthServer` 提供 `/live`、`/ready`、`/status`，默认监听 `127.0.0.1:8081`，无鉴权；
  - `AvatarHost` 只能运行一次，Host 的配置（`host` 段）来自 Avatar 配置本身。
- **进程级状态：**
  - 凭据通过 `load_environment` 和 `fill_configured` 写入 `os.environ`，从不覆盖已有值；执行子进程和推理进程以 spawn 方式继承环境变量；
  - `HostLog` 一个进程只启用一次，文件日志写在 Avatar 工作区。
- **配置与凭据：**
  - bundle 和 profile 是应用目录下的 YAML 文件；默认 bundle 和凭据文件由 `settings/settings.yaml` 指向；
  - 改写设置时先取锁，凭据每次写成新文件，再由一次设置替换提交（`configs/template.py`、`configs/credentials.py`）；
  - 可以新增或合并凭据，但不能删除单个凭据。
- **检查与诊断：** `config check --json` 输出配置摘要或带定位的问题列表；`doctor --json` 输出完整报告（`Report.to_dict()`）。外部服务的授权要么由终端里的人确认，要么由配置项 `host.doctor.external_services` 给出。
- **Figma 设计（文件 `WuFvjjtdGfjuVLSPXl6Rfr`，APP 页）：** 交接说明中与后端相关的部分：
  - H00–H08：首次使用与 Host 管理、接口依赖 C01–C11、配对 H05、服务控制 H07；
  - C20–C28：Doctor 报告、指标、可用性、目录、保存与凭据、操作诊断、状态转换。

  设计明确声明其中的接口名都是"待开发确认的提议"。

## 2. 缺口

- **没有常驻入口：** 没有有效配置时，Host 根本起不来；Avatar 失败后进程退出，失败原因只在终端里。
- **没有远程管理入口：** 只读的健康检查服务没有鉴权，也没有写操作；没有设备配对和授权。
- **配置、凭据只能在本机操作：**
  - 配置要手工编辑文件，或运行 `config init`／setup；
  - 凭据只能新增，不能删除单个；
  - 也没有不返回值的凭据状态视图。
- **长操作没有统一记录：** Doctor、配置检查和启动都只是一次命令，没有操作 ID、进度、取消和终态。

## 3. 生命周期与接口决定

- **管理服务在 Host 进程内、最外层：** 按要求不新增独立的管理进程。
  - `HostService` 持有操作注册表、`AvatarService`（同一时间最多一次 Avatar 运行）、设备与配对、HTTP 接口；
  - `AvatarHost` 仍由 `AvatarService` 在同一进程、同一事件循环中运行，会话、执行子进程和共享推理的所有权不变。
- **耗时操作不阻塞事件循环：**
  - 加载配置放进工作线程；
  - 配置检查和 Doctor 作为子进程运行 CLI 命令本身（`config check --json`、`doctor --json`），与 CLI 共用同一套实现；
  - 子进程使用 Host 启动时的环境变量，因此会读到最新的 `.env` 和已存凭据，而不会继承上一次 Avatar 运行填入的值；
  - 子进程运行在独立的会话中，取消时先发 SIGINT（这两个命令收到后会输出已完成的部分），宽限期过后再对整个进程组发 SIGKILL。
- **进程级状态：**
  - 每次启动 Avatar 前，先把进程环境变量恢复到 Host 启动时的样子，再按 start 的方式加载，避免已删除或已替换的凭据残留；
  - 替换环境变量与整体读取环境变量（构造 `Redactor`）共用一把锁；
  - `HostLog` 支持再次启用：每次 Avatar 运行使用自己的日志配置和工作区日志文件，两次运行之间恢复为管理服务的默认设置；横幅只输出一次。
- **每个应用主目录一个 Host：**
  - 运行中的 Host 一直独占 `run/host.lock`，并把本地 socket 写进 `run/host.json`；
  - 判断是否有 Host 在运行以锁为准，不看运行文件；锁文件从不删除（删除会让两个 Host 同时运行）。
- **CLI 归属：**
  - `host start`：只启动管理服务，一直运行到被停止；
  - `start`：已有 Host 时请求它启动 Avatar 并在前台跟随，Ctrl+C 或 SIGTERM 只停止这个 Avatar；没有 Host 时在本进程起一个 Host，随其 Avatar 结束，并沿用 start 的退出码（0、1、2、130）；
  - `stop`：停止 Avatar，Host 继续运行；
  - `host stop`：停止 Host；
  - `dev`：保持原样，只运行运行时，不带管理服务；
  - 一个 Host 已在运行时再执行 `host start`，以 3 退出并指出正在运行的那个。
- **访问与授权：**
  - 本地 Unix socket 位于私有目录，访问者即本机用户，拥有全部权限；
  - 网络监听默认 `127.0.0.1:8091`，不需要令牌的只有 Host 身份查询和配对；其余需要配对设备的令牌，并具备路由要求的权限（`manage` 或 `pair`）；
  - Host 自身的停止只允许本机用户；
  - 监听非回环地址时必须配置 TLS；
  - 由 `start` 启动的 Host 打不开网络端口时只告警，继续以本地 socket 运行，保持 start 原有的启动条件。
- **配对（对应 Figma H05）：**
  - 一次性配对码 10 分钟内有效，新建会使上一个及其未决请求失效，连续输错 10 次也会失效；
  - 设备用自己的密钥发起请求，两端显示指纹供核对；
  - 批准与拒绝在同一把锁下原子完成，过期后批准会失败；
  - 批准后令牌只交付一次，持久化时只存哈希，文件权限 0600；
  - `host pair` 是无界面服务器的首台设备入口。
- **配置与凭据（对应 C24／C25）：**
  - 文件按原文读写，版本号为 SHA-256，保存时必须带上读取时的版本号，冲突返回 409 和当前版本号；
  - 保存只检查是否为 YAML 映射，有效与否以 `config check` 为准；
  - 正在运行的 Avatar 记录它读取的每个文件的版本号，文件保存过新版本时标记 `restart_required`（已保存不等于正在运行）；
  - 凭据从不返回值，只给出来源（environment、env_file、stored，与加载顺序一致）；
  - 保存与删除凭据在同一次提交中完成：写新的凭据文件，再替换一次设置，失败时什么都不改；
  - 含有已存凭据值的配置文件，显示时遮蔽该值，且不能通过 API 保存。
- **操作（对应 C20／C26／C27）：**
  - 状态为 queued → running →（cancel_requested）→ succeeded、failed 或 canceled；请求取消后，要等工作真正结束才算 canceled；
  - 每次变化递增 revision，可以用 `?wait=` 长轮询；
  - 支持 `Idempotency-Key`；
  - 同一时间只允许一次 Avatar 启停、一次 Doctor；
  - 已结束的操作按结束时间保留最近 64 个；
  - Doctor 结果是现有的完整报告（`Report.to_dict()`），附带读取的配置文件版本号；被取消时保留已完成部分；外部服务的授权由 App 传入 `authorize`。

## 4. 实现

- **新增 `avatar-host/alphaavatar/host/service/management/`：**
  - `operations.py`：操作注册表和 `ManagementError`；
  - `commands.py`：子进程执行器、配置检查与 Doctor 操作；
  - `avatar.py`：`load_avatar`（start 的加载步骤，`dev` 也复用它）和 `AvatarService`；
  - `configs.py`：配置文件、凭据和遮蔽；
  - `devices.py`：配对与设备；
  - `config.py`：`management` 设置；
  - `server.py`：v1 路由、访问控制、错误映射、CORS；
  - `service.py`：`HostService`；
  - `client.py`：CLI 通过本地 socket 访问 Host；
  - 数据类放在 `schemas/`（operation、command、avatar、pairing），枚举放在 `enums/`（operation、avatar、pairing），遵循新补入编码规范的这一条。
- **新增 `cli/commands/host.py`**：`host start|status|stop|pair|devices`、`stop`，以及已有 Host 时的 `start`（`attach`）。
- **修改：**
  - `cli/app.py`：新命令；帮助中的命令顺序为 dev、start、stop、host……
  - `cli/commands/run.py`：拆成 `_start` 和 `_develop`，加载步骤改用 `load_avatar`；
  - `log/runtime.py`：支持再次启用；
  - `configs/credentials.py`：新增 `env_file_values`，`write_credentials` 支持 `remove`（§9 中按规范改名为 `write_credentials_locked`）；
  - `configs/template.py`：抽出 `_settings_lock` 和 `_replace_settings_locked`，新增 `store_credentials`；
  - `workspace/application.py`：新增 `run_dir`。
- **编码规范：**
  - 用户要求"数据类型放 `schemas/`、枚举放 `enums/`"，原文档没有写，已补入 `docs/coding-conventions.md`（中英两份）和 AGENTS §18 第 9 条；
  - 已写的代码按规范调整了顺序（私有在前、被调用者在前、`__init__` 分组注释、分区字符串），例如 `operations.py`、`commands.py`、`devices.py`、`server.py`。
- **文档（中英两份）：**
  - 新增 `docs/cli/host*.md`；
  - 更新 `start`、`dev`、CLI 索引、应用主目录布局（`run/`、`settings/management.json`）、Host README、AGENTS §3／§5／§21／§22、`docs/manifest.yaml`；
  - Roadmap 中 CFG-01、APP-02 改为 in-progress，只写已完成的 Host 侧部分。
- **测试中发现并修正的问题：**
  - 已结束的操作原来按创建顺序清理，长时间运行的 Doctor 刚结束就可能被清掉，客户端取结果会得到 404；现在按结束时间清理；
  - Host 停止时被取消的子进程命令原来会落为 failed，现在落为 canceled；
  - `host start` 重复启动原来会先打印横幅再报错，现在先检查。

## 5. 验证

### 5.1 验收重点

| 验收点 | 证据 |
| --- | --- |
| 空配置或错误配置时，管理服务仍可用 | `test_with_no_configuration_…`：空主目录下两个通道都能应答，网络上未鉴权只能看到身份。CLI 子进程测试：在没有任何配置的主目录里运行 `host start`，`host status` 正常 |
| 保存配置、检查凭据、执行 Doctor、启动 Avatar 的完整路径 | 对真实 Host 进程手动走一遍（临时主目录）：经 API 新建 bundle → 读取 → 用过期版本号保存得到 409 → 保存成功 → 无效 YAML 得到 422（给出行列）→ `config check` 操作成功（带文件快照）→ 保存凭据，响应只含来源 → 删除未存的凭据得到 422 → Doctor 操作成功、报告完整 → 启动 Avatar 失败，阶段为 construct Host（本机没有 LiveKit 服务）→ 改用另一个 bundle 重试，失败阶段为 select application configuration。凭据值在任何响应和 Host 日志中出现 0 次。替身运行时的单元测试覆盖启动成功、运行和停止 |
| 重复启动不会创建重复 Host，冲突有明确结果 | `test_one_host_runs_per_home`（`HostRunning`，旧 Host 退出后可以再启动）；CLI 测试中第二次 `host start` 以 3 退出并给出 pid；重复启动 Avatar 得到 409 `avatar_running`，Avatar 未运行时 stop 得到 409 `avatar_not_running`，启动进行中得到 `operation_in_progress` |
| Avatar 启动失败或运行中退出后，仍可查询原因并重试 | 加载失败（`configuration`，含 `problems` 和下一步）、运行中失败（`run Host`，`runtime`）、运行时意外结束，三种情况都可以查询原因并成功重试；CLI 测试：在已有 Host 上 `start demo` 以 1 退出并显示 "Cannot construct Host"，之后 `host status` 仍然可以查到这个失败 |
| 停止 Avatar 不会结束管理服务，也不会误清理无关资源和持久工作区 | `test_stopping_the_avatar_leaves_the_home_and_workspace_as_they_were`：停止前后主目录的文件列表一致，工作区数据保留；只停止 Avatar 时 Host 继续运行；Host 停止后 `socket_root` 中不留下 socket 目录 |
| 长操作期间管理接口仍然响应，成功、失败、取消都有明确终态 | `test_the_api_answers_while_a_start_loads` 和服务层同名测试：加载阻塞时，`GET /v1/avatar` 在 0.5 秒内返回 `starting`；操作测试覆盖 succeeded、failed、canceled，以及取消前的 `cancel_requested`；子进程收到 SIGINT 后保留输出，不响应时被 SIGKILL；启动前取消会停止运行时 |
| 远程管理入口落实授权，凭据不出现在响应或日志中 | 网络通道未鉴权返回 401，只有 `manage` 的设备访问 `pair` 路由返回 403，设备访问 Host 停止返回 403，吊销后返回 401；令牌只交付一次，文件中只存哈希且权限为 0600；配置文件中嵌入的凭据值会被遮蔽且不可保存 |

### 5.2 测试与检查

- **新增测试（43 项）：**
  - `tests/management/`：operations 7 项、avatar_service 7 项、devices 6 项、configs 11 项、host_service 8 项；
  - `tests/cli/test_host.py` 3 项（真实 CLI 子进程）；
  - `tests/test_host_log.py` 新增 1 项（再次启用日志）。
- **变异测试：** 去掉网络通道的鉴权、让令牌可重复交付、让由 `start` 启动的 Host 总是以 0 退出，三处改坏后都有测试失败；按创建顺序清理已结束操作的旧逻辑，也会使对应测试失败。
- **`avatar-host` 全部测试：** 修改 `test_entrypoint` 的期望之前，755 项中只有它失败。原因是 `start` 现在会创建 `run/`，帮助里也多了新命令。已改为新的期望，并在应用主目录文档中写明 `run/`。
- **完整离线测试**（`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`）：1294 项通过，414 秒。之后又补了 CLI 辅助函数的类型标注和 docstring，不改变行为，并重跑管理服务、host CLI 和日志测试，46 项通过。
- **仓库检查：** 版本检查、`check_workspace`、`uv lock --check`、ruff（829 个文件）、`git diff --check`、`check_docs`（101 份文档，0 个问题），以及对改动文件运行 pre-commit，全部通过。
- **文档站：** 用包含本轮全部改动的固定快照（在本地 clone 中提交）构建 AlphaAvatar-docs：74 项测试通过，`check-export` 检查了 786 个地址。

## 6. 与 Figma 交接说明的对应，以及尚未覆盖的部分

| 设计中的依赖 | 本阶段 |
| --- | --- |
| C01 Host 身份与能力 | 部分：ID、API 与 AlphaAvatar 版本、URL、TLS、指纹、是否开放配对；构建、主目录、Avatar 和运行中的操作需要 `manage`。平台、架构、功能和角色列表尚未提供 |
| C02 桌面安装桥 | 未做（属于 App／平台交付） |
| C03 配对与鉴权（H05） | 已做：配对码的生成、过期与失效，待决请求，原子的批准与拒绝，双方指纹，权限范围，无界面服务器用 `host pair` 完成首台设备配对，吊销。尚未做：按 IP 限流、`last_seen` 持久化、设备改名 |
| C04 目录与 schema（C24） | 未做：字段 schema、provider／model／位置目录、依赖关系、来源映射。目前只能按原文编辑文件 |
| C05 带版本号的保存与凭据（C25） | 已做：`base_revision` 和冲突、凭据的保留／替换／删除在一次提交中完成、已保存与正在运行的区分（`restart_required`）。尚未做：保存前对未保存草稿做校验，配置保存的幂等键 |
| C06 Doctor 报告（C20–C23） | 部分：完整报告即现有的 `Report.to_dict()`，附带配置文件版本号；可取消并保留已完成部分。尚未做：报告与尝试的 ID 关联、单项重试、报告持久化 |
| C07 操作诊断（C26） | 部分：操作 ID、类型、阶段、错误码、可取消、终态。尚未做：下载、校验、安装等按阶段的记录和恢复动作 |
| H07 服务控制 | 已做：停止 Avatar 与停止 Host 分开，停止 Host 只允许本地用户。没有独立的控制器，所以 Host 停止后无法远程再启动 |
| C08–C11 | 未做：会话运行时信号、RTC 与客户端媒体、远程更新与恢复（`upgrade`／`cleanup` 尚未开放为 API）、任务／审批／文件 |

## 7. 后续（App／平台交付）

- **App 页面：** 连接、配对、配置表单、凭据、Doctor 报告、启停和故障修复的界面（APP-01、APP-02、UI-01）。目录与 schema（C04）完成前，App 只能按原文编辑文件。
- **平台：**
  - 桌面安装桥（C02）；
  - 服务单元或系统控制器：Host 停止后远程再启动（H07）需要一个独立于运行时的控制器；
  - TLS 证书的签发与分发；
  - 局域网发现。
- **后端仍缺：**
  - 目录与 schema（C04）、保存前的草稿校验；
  - Doctor 报告的持久化、ID 关联和单项重试；
  - 把升级和清理开放为操作（C10）；
  - 事件流（目前用长轮询）；
  - 按 IP 限流，设备 `last_seen` 持久化；
  - Doctor 的 `test_stores` 同意尚未开放（目前只开放 `authorize`）。
- **需要真实服务才能做的验证：**
  - 在真实 LiveKit 服务上走一遍启动 → 运行 → 会话 → 停止；
  - 在 Linux 安装包中运行 `host start` 并配对一台真实设备。

## 8. 第二轮：review 修复（基于 `806e57b3`）

用户已提交第一轮（`806e57b3`）。review 指出九处问题和一处 URL 公告问题，逐一修复如下；改动留在工作区。

| 问题 | 修复 | 回归测试 |
| --- | --- | --- |
| P1：取消 Doctor 后再停止 Host，子进程可能继续运行 | `run_command` 把停止和回收子进程放进独立任务，用 `wait_for_cleanup` 等待：第二次取消也要等子进程回收后才结束 | `test_a_canceled_command_is_reaped_even_when_canceled_again_while_it_stops`：子进程收到 SIGINT 后 1 秒才退出，期间关闭 Host，之后该进程已不存在（`os.kill(pid, 0)` 报 `ProcessLookupError`） |
| 取消启动后 Avatar 永久停在 `starting` | 加载后不再读文件（见第 7 条）；`_start` 外层统一兜底：运行时还没跑起来就结束时，无论是取消、拒绝还是意外异常，都把这次运行收尾 | `test_a_start_canceled_while_loading_ends_its_run_and_a_new_start_runs` |
| 旧 CLI 的 Ctrl+C 停止后来的 Avatar | 停止可以带 `run`，不是这次运行时返回 409 `avatar_changed`；启动操作的 `target` 带上 `run`；CLI 只停自己那次运行；启动阶段中断时核对取消响应，等待终态，就绪后再按 Run ID 停止 | 服务层 `test_a_stop_for_one_run_never_stops_the_next`、HTTP 409、CLI `test_start_on_a_host_stops_only_its_own_run_and_sends_an_absolute_file`（参数化：被替换时什么都不停，并如实说明） |
| 换码后旧请求仍能获得授权 | `new_code` 与审批共用 `_deciding` 锁；审批写盘后重新核对请求，期间配对码失效（输错次数到上限、过期）就撤回写入并拒绝 | `test_a_new_code_waits_for_an_approval_being_kept_and_leaves_it_valid`、`test_an_approval_its_code_lost_while_it_was_kept_is_refused` |
| 配置中只写在文件里的凭据明文返回 | 新增 `configs/view.py` 的 `written_secrets`，与加载结果中凭据的识别共用同一套敏感键规则，但不包括插值、`*_env` 和 `<NAME>` 占位；读取时遮蔽这些值并标为不可编辑 | `test_a_credential_written_only_in_the_file_is_masked_too` |
| CRLF 文件读出后无法保存 | 读取、保存、快照和变更检测一律按原始字节计算；加载器也改为读字节再解码 | `test_a_crlf_file_saves_over_the_revision_it_was_read_at` |
| 快照不一定是实际加载的内容 | `load_application(files=...)` 和 `compose_profiles` 记录实际读到的每个文件的字节，`LoadedAvatar.files` 由此计算，覆盖项选中的 profile 也在其中；检查和 Doctor 在运行前后各取一次快照，不一致时 `files` 为 null、`files_changed` 为 true | `test_the_files_a_load_read_are_what_it_records_overrides_included`（真实加载器、`profiles.voice` 覆盖）；`restart_required` 测试改用加载时记录的文件 |
| 复用 Host 时相对路径解析错位置 | CLI 在发出请求前把文件参数转为绝对路径；接口拒绝相对路径（400） | HTTP 与 CLI 测试 |
| Host 重启期间误用旧 socket | Host 拿到锁后先删除旧运行文件；关闭时先删运行文件再拆监听；客户端只接受进程仍存活、socket 存在的运行文件；`host stop` 等待时把过渡状态当作仍在停止 | `test_a_run_file_a_killed_host_left_is_never_taken_for_the_next`；CLI `host stop` 测试 |
| 把监听地址当连接地址公告 | 新增 `management.url`；`listen` 与 `url` 分开；绑定 `0.0.0.0`／`::` 且未设置时 URL 为未知 | `test_clients_are_told_the_url_that_reaches_the_host_not_where_it_listens`（含用 openssl 生成证书、绑定 0.0.0.0 的情况） |

- **数据类型：** `LoadedAvatar` 放在 `schemas/avatar.py`。
- **文档：** 中英 `host` 文档写明了 `management.url`、`run`、绝对路径、按原始字节计算的版本号、`files_changed`，以及配置原文中凭据的遮蔽。
- **测试：** 管理服务和 host CLI 的定向测试共 55 项，全部通过。

## 9. 整个 Host 包按编码规范整理

用户要求把 `avatar-host/alphaavatar/host` 全部代码按编码规范检查并修正。

### 9.1 规范本身的补充（中英两份规范、AGENTS §18 第 9 条）

- **数据类型与枚举：** 数据类型放在 `schemas/`，枚举放在 `enums/`。这条是用户要求的，原文档没有写，本阶段补入。
- **配置不属于 schema：** 配置模型，以及由它们构建的配置对象（如 `ApplicationConfig`），都留在所有者处。这是用户指出的。
- **配置文件的命名：**
  - 只服务于本目录的配置（例如某个 processor 的配置）就叫 `config.py`；
  - 被其他配置组合、或需要与其他配置区分的，命名为 `<主题>_config.py`，参照 `alphaavatar.agents.configs`；
  - 其他包由用户自行维护。

### 9.2 方法

- **审查：** 先分四路只读审查（cli／log、configs／workspace、service 运行时、tools），逐项核对规则 1–8，列出位置和改法。
- **修改：** 再按依赖顺序分五路修改，修改对象互不重叠：
  - 第一阶段：cli／log、configs／workspace；
  - 第二阶段：service 运行时、Doctor、setup／upgrade／cleanup。
- **自查：** `service/management/` 和 `cli/commands/host.py`、`run.py` 由我自己复查。
- **配置文件改名：** 最后统一完成。
- **对外格式不变：** 凡是对外的序列化格式，改动前后都做了逐字节对比：
  - Doctor 的 `--list --json`、静态报告，以及三份经替身生成的完整会话报告（数字、ID、路径归一化后比较）；
  - setup 计划：19 份输出，含计划 ID、`plan.json` 原文和键的顺序；
  - IPC 的 `ProcessLaunch` 和 `ProcessMessage`：所有消息类型和结果取值；
  - 健康检查的 `/status`。

### 9.3 主要改动

- **数据类移入 `schemas/`：**
  - `cli`：`Span`、`Option`、`Line`；
  - `configs`：`ConfigSource`、`Settings`、`Problem`、`Need`、`Capabilities`、`Change`、`CreatedBundle`；
  - `workspace`：三个路径类；
  - `service/execution`、`service/processes`、`service/sessions`（含 `SessionMode`）、`sessions/livekit`（`LiveKitAccess`）；
  - `tools/doctor`：`Budget`、`Plan`、`TurnObservation`，以及传输记录（`_Queue` 改为公开的 `AudioQueue`）；
  - `tools/setup`：`Plan`、`Artifact`、`Credential`、`Part`、`Shown`；
  - `tools/upgrade`：`Source`、`Upgraded`；
  - `tools/cleanup`：`Entry`、`Survey`。
- **改为枚举（`StrEnum`，序列化值不变）：**
  - 执行状态；
  - 进程消息类型与结果：保留空串成员，IPC 版本不变；
  - 会话类型；
  - Doctor 的触达类型、服务类型、步骤结果、轮次结束、输出终态、句子覆盖／内容／丢失、证据来源、帧类型；
  - setup 的向量库；
  - upgrade 的版本比较结果。
- **配置的归属：**
  - `ApplicationConfig` 放在 `configs/application_config.py`；
  - `ExecutionPolicy` 放在 `service/execution/execution_config.py`；
  - 共享配置改名为 `host_config.py`、`log_config.py`、`process_config.py`、`session_config.py`、`livekit_config.py`、`doctor_config.py`；
  - `service/management/config.py`（只在本目录使用）和 `cli/commands/config.py`（`config` 命令）保留原名。
- **方法改名：**
  - `HostLog` 的 `_write_locked`、`_consume_datagrams`；
  - timeline 的 `_consume_*`；
  - process 的 `_spawn_done`、`_consume_messages`；
  - dispatch 的 `_consume_messages`；
  - Doctor 传输的 `_consume_outputs`；
  - `write_credentials_locked`、`prune_credentials_locked`；
  - `Capabilities.missing()` 改为函数 `missing_requirements()`；
  - 内联 lambda 形式的任务完成回调统一改为 `_observe`。
- **顺序、分组与分块：**
  - 各模块按"定义在使用之前、私有在公共之前、生命周期最后"重排，功能分区一律用分区字符串标出；
  - 字段较多的 `__init__` 按用途分组并加注释；
  - 有行为的类补上一行 docstring；
  - 多行块之间加空行；
  - 文档中指向移动后文件的链接同步更新。

### 9.4 未改，留给用户决定

- 配置模型中面向 YAML 的选项 `Literal`，如日志级别、颜色、`connection_mode`、`ExecutionPolicy` 的 `on_*`。
- 报告状态 `STATUSES` 改为枚举（约 47 处调用）。
- 只用于类型标注的导入移入 `TYPE_CHECKING`：只修正了 sessions/manager.py 和 livekit/dispatch.py 两处不一致。
- 私有的可变工作记录 `_Execution`、`_Offer`。
- 带校验逻辑或会形成循环依赖、因而保留原处的类：setup 的 `Model`／`Transcription`／`Synthesis`／`Selection`、`Sources`，Doctor 的 `Speech`／`Task`。
- 检查项 ID、场景名、provider 名做成枚举。
- agents 和各插件包中的 `config.py`：按规则核对，插件中的配置都只服务本插件或本 processor 目录，外部引用只有测试，不需要改名。

### 9.4a 以 config 命名的模块只放配置定义

- **规范补充（用户要求，中英两份规范与 AGENTS §18）：** 以 `config.py` 或 `<主题>_config.py` 命名的模块定义配置，除此之外只放处理这些配置的逻辑；其他处理操作不放进去，包含这类操作、或不定义任何配置的模块，按它做的事情命名。
- **`avatar-agents/alphaavatar/agents/utils/vdb/config.py` 改名为 `backend.py`：** 用户指出这个文件不是配置文件：它不定义任何配置，而且除了补全配置的 `snapshot_vdb_config`，还包含与配置无关的处理，即后端选择 `vdb_backend`、依赖包名 `vdb_requirement`、嵌入来源 `vdb_embeddings`、LanceDB 目录 `lancedb_directory`。agents、Host、memory／persona／mcp 插件中的 17 处引用随之迁移，`docs/bugs-zh.md` 中的两处路径也一并更新。
- **Host 的配置模块都定义了配置：** 例如 `livekit_config.py` 定义 `LiveKitConfig` 和 `LiveKitCredentials`，同时包含处理它们的 `websocket_url()`、`from_env()`，符合规范，不需要改。我一度按"只放定义"的理解把后两者拆了出去，用户更正规则后已撤回，文件与 `1f927190` 一致。

### 9.5 验证

- **各路定向测试：** 改动前后结果一致。
  - cli／log：215 项；
  - configs／workspace：589 项，另有 80 项补充；
  - service 运行时：456 项；
  - Doctor：139 项；
  - setup／upgrade／cleanup：360 项。
- **完整离线测试**（包含第二轮 review 修复和本次整理）：1307 项全部通过，420 秒。
- **仓库检查：** 全部通过。
  - 版本检查、`check_workspace`、`uv lock --check`；
  - ruff 的 check 与 format（867 个文件）；
  - `git diff --check`、`check_docs`（101 份文档，0 个问题）；
  - 对全部改动文件运行 pre-commit。
- **文档站：** 用与工作区完全一致的快照构建（在本地 clone 中同步了改动和删除，文件列表与工作区逐一比对一致）。74 项测试通过，`check-export` 检查了 786 个地址。

## 10. 第三轮：review 修复（基于 `1f927190`）

用户已提交 §8、§9 的改动（`1f927190`）。review 确认上一轮的八项修复有效，规范整理也没有引入实质回归；另指出两处 P2 未修完整。本轮修复如下，改动留在工作区。

| 问题 | 修复 | 回归测试 |
| --- | --- | --- |
| 内联凭据仍可能明文返回：上一轮用解析后的值在原文中做字符串替换，值写成转义（`-`）或多行块（`\|-`、`>`）时匹配不到 | `configs/view.py` 新增 `masked_credentials`，取代 `written_secrets`：<br>- 用 `yaml.compose` 取得每个值在原文中的起止位置，按位置遮蔽整个值；<br>- 遮蔽对象：敏感键下的值，以及解析后含有已知凭据的任意值；<br>- 已知凭据在注释等处的字面副本照旧替换；<br>- 原文不是 YAML 时，按行遮蔽敏感键的值；<br>- 遮蔽后仍是合法 YAML。<br>管理侧拆出 `known_secrets`，`read_config` 改为接收已知凭据的列表。 | `test_a_credential_is_masked_where_it_is_written_however_it_is_written`：参数化转义、`\|-`、`>` 和 Bearer 头四种写法，确认遮蔽后其他设置原样保留；`test_a_known_credential_is_masked_under_any_key_and_in_a_text_that_is_not_yaml` |
| 文件型配置的检查和 Doctor 快照漏掉 profile | `snapshot` 对文件参数与 bundle 一样，读取 YAML 或 JSON 中的 `profiles` 引用并合并 `profiles.<节>=` 覆盖项 | `test_a_configuration_file_s_snapshot_holds_the_profiles_it_names`（YAML 与 JSON）；`test_a_check_says_its_files_changed_when_a_profile_changes_as_it_runs`（检查运行期间修改 profile，`files_changed` 为 true） |

- **变异测试：** 去掉按位置遮蔽，6 项失败；让文件型快照只记录主文件，3 项失败。
- **完整离线测试：** 1315 项全部通过（420 秒），包含 §9.4a 的 vdb 改名。
- **仓库检查：** 全部通过。
- **文档站：** 用与工作区完全一致的快照构建，74 项测试通过，检查了 786 个地址。
- **review 对待定规范项的建议：** 固定的状态与策略适合做成枚举；provider 名等可扩展标识保留字符串；纯类型依赖放入 `TYPE_CHECKING`；带行为或校验逻辑的类按职责放置，不必机械搬迁。已记录，留待用户决定。

## 11. 第四轮：review 修复与命名检查（基于 `7d8f5afb`）

用户已提交 §10 的改动（`7d8f5afb`）。review 确认转义、多行凭据和 YAML／JSON 文件快照已修好，vdb 改名没有遗漏，另指出三处 P2。本轮改动留在工作区。

### 11.1 review 修复

| 问题 | 修复 | 回归测试 |
| --- | --- | --- |
| YAML 解析失败时仍可能明文返回凭据：上一轮的按行降级遮蔽漏掉多行值和 flow mapping | 去掉降级遮蔽：解析不了就无法确定凭据的位置，`read_config` 不再返回原文，改为返回 422 `config_not_yaml`，附出错的行列和文件版本号，仍可在这个版本号之上整体保存替换内容 | `test_a_text_that_is_not_yaml_is_refused_never_shown`（多行块后接坏的 flow、坏的 flow mapping、坏的 sequence）；API 层：`test_conflicts_and_bad_requests_answer_with_their_code` 读取坏文件，得到 422，响应不含凭据 |
| 遮蔽删掉 `&key`、保留 `*key`，返回的文本出现 `undefined alias` | 遮蔽时保留值前的锚点和标签（`&key`、`!!str`），只替换值本身；别名指向同一个节点，引用处不用改 | `test_a_masked_value_keeps_its_anchor_so_its_aliases_resolve` |
| 带引号的覆盖项 `profiles.host="demo/other"` 不在快照里 | 从加载器中抽出 `_with_profiles`（加载用）和 `profile_references`（快照用），两者都按 OmegaConf dotlist 解析覆盖项，快照不再手工拆分 | `test_a_quoted_profile_override_is_in_the_snapshot_as_loading_reads_it`：以加载器实际读取的文件为准，与快照比较 |

变异检查：解析失败时返回原文，3 项失败；去掉锚点，1 项失败；改回手工拆分覆盖项，1 项失败。`docs/cli/host.md` 与 `host-zh.md` 补充了 `config_not_yaml` 的说明。

### 11.2 改名

- **`service/management/configs.py` 改为 `home.py`（用户要求）：** 它以 config 命名，却不定义配置，内容是应用主目录中配置文件和已存凭据的读写操作。`tests/management/test_configs.py` 随之改为 `test_home.py`。
- **两次误改，已撤回：** 用户随后要求"再全局检查一下 avatar-host"，举例 `cli/commands/host.py`。我把它理解成命名检查，把 `cli/commands/host.py` 改成了 `management.py`，`cli/commands/config.py` 改成了 `configuration.py`。用户指出要查的是函数规范（见 11.5），两处都已改回原名，现在 `cli/` 与 `tests/cli/` 和 `7d8f5afb` 完全一致；`config.py` 保留原名是用户的决定。
- **发现但未改，待用户决定：** `configs/template.py` 的名字是默认 bundle 模板，但它还包含设置提交（`_settings_lock`、`_replace_settings_locked`、`_set_default`、`set_default_bundle`）和本阶段加入的 `store_credentials`。建议把这些设置写入挪到 `configs/settings.py`，`template.py` 只保留模板和 bundle 创建。

### 11.3 AGENTS.md 回查

按约定，AGENTS 只放简介和引用目录，细节放在对应文档。本阶段加入的内容中：

- §18 第 9 条原本写的是完整的 schemas／enums／config 规则，现改为一句指向 `docs/coding-conventions.md#data-types-enums-and-configuration` 的引用；
- 编码约定中对应的标题改为"数据类型、枚举和配置"，§22 对该文档的描述也加上这一项；
- §21 路由行去掉了模块清单；
- §5 的 Host management 行缩短。

中英两份同步修改。

### 11.4 过程中的失误

改名时用了 `git mv`，它会把改动暂存。发现后立即用 `git restore --staged` 撤回，之后的移动都用 `mv`，`git diff --cached` 为空。

### 11.5 函数规范：守卫之后空一行

用户指出，像 `if status != 202: … return 1` 这样的守卫与之后继续执行的代码之间应空一行，并建议在编码约定中加入 few-shot 样例。

- **规则：** 写入中英两份编码约定的"函数体"一节。产生值的语句与其后的守卫是同一个代码块；越过守卫继续执行的代码开始下一个代码块，前面空一行；守卫之后只剩结束同一判断的那一行 `return`／`raise`／`continue`／`break` 时，不拆开。规则后附四组先错后对的例子：值与守卫、循环、一个判断、注释。
- **全局修改：** 用一个只看 AST 的脚本（放在仓库外）找出所有"守卫后直接接着非守卫语句"的位置，共加了 274 个空行：`avatar-host/alphaavatar/host` 237 处（49 个文件），`avatar-host/tests` 37 处（17 个文件）。改动只有空行：与 `7d8f5afb` 比较时用 `git diff --ignore-blank-lines` 忽略空行，剩下的只有本轮 review 修复和 `home.py` 改名涉及的文件。`ruff format --check` 通过。
- **验证：** 完整离线测试 1320 项全部通过；仓库检查（workspace、锁文件、ruff、`git diff --check`、文档检查、pre-commit）全部通过；文档站用与工作区完全一致的快照构建，74 项测试通过，检查了 786 个地址。
- **其他包：** core、agents、plugins、rtc 按同一规则还有 1058 处（257 个文件），未改动：本轮范围是 avatar-host，其他包由用户自行维护。

## 12. 第五轮：独立小批整理（基于 `bffd73e9`，2026-11-30）

`bffd73e9` 的 review 通过，三处 P2 关闭。review 采纳了剩下的两项整理建议，作为独立小批完成，对外的字符串格式不变。

### 12.1 设置写入移入 `configs/settings.py`

- **新模块 `configs/settings.py`：** 设置文件的写入都在这里。`commit_default` 原为 `template.py` 的私有函数 `_set_default`，由 bundle 创建和 `set_default_bundle` 共用，所以改为公开，`replace` 改用关键字参数传入。`store_credentials`、`set_default_bundle`，以及私有的 `_settings_lock`、`_replace_settings_locked` 也移到这里。`create_directories`（原 `_directory`）同样在这里，bundle 创建也调用它。
- **`template.py`：** 只保留默认 profile 模板、profile 修改，以及 bundle 的渲染与创建（`taken`、`create_bundle`）。读取设置仍由 `bundles.read_settings` 负责。
- **调用方：** `cli/commands/setup.py` 和 `service/management/home.py` 改为从 `configs.settings` 导入。
- **行为不变：** `test_concurrent_inits_never_both_become_the_default` 原来只替换 `template.read_settings`。现在创建 bundle 时，第二次读取发生在 `settings` 模块，所以测试两处都替换。去掉后一处替换，测试失败（已确认）。

### 12.2 固定状态与策略改为枚举

| 位置 | 原来 | 现在 |
| --- | --- | --- |
| `cli/render.py` 的 `STATUSES` | 以 `"OK"`、`"PASS"` 等字符串为键 | 以 `ReportStatus`（`cli/enums/report.py`）为键；`label`、`status`、`row` 的参数也用它 |
| 六个命令中的状态 | 56 处字符串：doctor 12、host 19、upgrade 8、setup 6、cleanup 6、config 5 | `ReportStatus` 成员；Doctor 的 `CheckStatus` 用 `ReportStatus(...)` 转换 |
| `log/log_config.py` | `level`、`third_party_level`、`color`、`conversation.content` 为字符串 `Literal` | `LogLevel`、`ColorMode`、`ConversationContent`（`log/enums/output.py`）；`use_color` 与日志运行时的比较也改用它们 |
| `service/execution/execution_config.py` | `on_session_end`、`on_control_loss` 为 `Literal["finish_execution"]` | `ExecutionAction`（`service/execution/enums/policy.py`） |
| `service/sessions/livekit/livekit_config.py` | `connection_mode` 为 `Literal["dispatch", "direct"]` | `ConnectionMode`（`service/sessions/livekit/enums/connection.py`） |
| `service/processes/schemas/ipc.py` | `log_level` 为 `Literal["INFO", "DEBUG"]` | `Literal[LogLevel.INFO, LogLevel.DEBUG]`，与 `ProcessResult.outcome` 的写法一致 |

- **未改：** setup 第 5 步摘要里的 `PASS` 是摘要文字，不进状态列，保持字符串；provider 名等可扩展标识按 review 建议保留字符串；`management/home.py` 的 `KINDS = ("bundles", "profiles")` 属于种类（也是 API 路径的一部分），不在这次点名的状态与策略之内，列为待定。
- **对外格式核对：** 用一个放在仓库外的脚本，分别在 `bffd73e9` 的 Host 包副本和工作区上运行，比较以下输出：
  - 两组 Host 设置（默认值、各项都设置）的启动 payload、`describe_application`、`describe_summary`；
  - 八种非法设置的 `describe_error`，以及 `config check` 的文本和 `--json` 输出（包括退出码）；
  - 进程启动消息的 JSON。

  以上全部逐字节一致。不同之处都在不对外的文本中：pydantic 原始异常字符串里的错误类型从 `literal_error` 变为 `enum`（提示语本身相同）；模型的 `repr`；进程启动消息收到非法 `log_level` 时的报错文字（列出枚举成员）。

### 12.3 只用于类型标注的导入移入 `TYPE_CHECKING`

- **方法：** 用 ruff 的 TC 规则（TC001 应用、TC002 第三方、TC003 标准库，并把 `pydantic.BaseModel` 设为运行时求值的基类），在 `avatar-host/alphaavatar` 中找出 60 个文件里只用于类型标注的 135 处导入。用 ruff 的修复把它们移入 `if TYPE_CHECKING:`，再排序、格式化。`view.py` 原来写的是 `typing.TYPE_CHECKING`，统一为 `from typing import TYPE_CHECKING`。
- **只在检查时临时启用：** 这些规则没有写进 ruff 配置。
- **验证：** 导入 Host 的全部 156 个模块，16 个 pydantic 模型都能完整解析（`__pydantic_complete__`），没有模型因为类型被移走而缺定义。
- **范围：** 只改包代码，tests 中的 44 处未改。

### 12.4 验证

- **测试：** 完整离线测试 1320 项全部通过。
- **仓库检查：** workspace、锁文件、ruff、`git diff --check`、文档检查（101 份文档，0 个问题）全部通过。对本轮改动的文件运行 pre-commit，全部通过。
- **pre-commit 全量运行：** `--all-files` 时，end-of-file-fixer 会给 `.github/banner_dark.svg` 和 `banner_light.svg` 补上文件末尾的换行。这两个文件自 `d0176b74` 起就缺少结尾换行，与本轮无关；已恢复原样，留给用户决定。
- **清理：** 检查脚本写下的字节码已删除，暂存区为空。本轮没有改动会发布的文档，所以没有构建文档站。

## 13. 收尾：TC 检查与两个 SVG（基于 `a12816ea`，2026-11-30）

`a12816ea` 的 review 通过，未发现阻塞问题。review 对 §12 留下的三个待定项给了建议，按建议处理如下。

- **TC 检查只在 avatar-host 启用：**
  - 根目录 `pyproject.toml` 的 ruff `select` 加入 `TC`，并用 `per-file-ignores = { "!avatar-host/alphaavatar/**" = ["TC"] }` 只对 Host 的包代码生效。Host 的 tests 和其他包不检查，tests 中的 44 处和其他包都保持原样。
  - `pydantic.BaseModel` 设为运行时求值的基类，模型字段用到的类型保留运行时导入。
  - 用标准输入喂示例代码核对：放在 Host 包路径下，TC001（只用于标注却在运行时导入）和 TC004（放进 `TYPE_CHECKING` 却在运行时使用）都会报出；放在 Host tests 或 core 路径下不报；pydantic 字段用到的 `Path` 不报。
  - `CONTRIBUTING.md` 与 `CONTRIBUTING-zh.md` 在 TID251 之后各补一句 TC 的说明。
- **`KINDS` 保留元组：** 按 review 意见，它目前作为路径白名单即可，未改。
- **两个 SVG：** 用 end-of-file-fixer 给 `.github/banner_dark.svg`、`banner_light.svg` 补上结尾换行，改动只有这一处。它与本阶段的代码无关，可以单独提交。
- **验证：**
  - `ruff check .`、`ruff format --check .`、workspace、锁文件、`git diff --check`、文档检查（101 份文档，0 个问题）全部通过。
  - `pre-commit run --all-files` 退出码为 0，不再改动任何文件。
  - 本轮没有改动代码，未复跑完整测试。
  - CONTRIBUTING 会发布到文档站，所以用与工作区一致的快照构建了一次：74 项测试通过，检查了 786 个地址。构建时要用 `PYTHON` 指定项目的 Python 3.13，本机的 `python3` 是 3.6，不支持 `:=`，第一次构建因此在文档检查一步失败。

## 14. 阶段收尾（2026-11-30）

### 14.1 远端提交与 CI

- **远端 `dev/v0.7.0`：** `21190a84b85a25f1bceabb49a7ebf5cbd8f4524f`（2026-11-30 03:20 CST，§13 的改动），与本地 HEAD 一致，开始本轮时工作区干净。
- **本阶段的提交：** `806e57b3`、`1f927190`、`7d8f5afb`、`bffd73e9`、`a12816ea`、`21190a84`，基线为 `ba087560`。
- **`21190a84` 的 CI（时间为 UTC），全部成功：**

| 工作流 | 运行 | 任务与结果 | 时间 |
| --- | --- | --- | --- |
| Quality | [46300313412](https://github.com/AlphaAvatar/AlphaAvatar/actions/runs/46300313412) | lint、build、install 均成功；install 中的确定性离线测试 1320 项通过（11 分 55 秒） | 2026-11-29 19:20:14 → 19:37:19 |
| Linux package | [46300313379](https://github.com/AlphaAvatar/AlphaAvatar/actions/runs/46300313379) | build、verify 均成功 | 19:20:14 → 19:24:52 |
| Docs site | [46300313845](https://github.com/AlphaAvatar/AlphaAvatar/actions/runs/46300313845) | publish 成功 | 19:20:15 → 19:23:02 |

### 14.2 完成情况

- **已完成：**
  - 本阶段的实现（§1–§7）；
  - 三轮 review 修复（§8、§10、§11）：`806e57b3`、`1f927190`、`7d8f5afb` 的 review 问题均已修复；`bffd73e9`、`a12816ea` 的 review 通过，未发现阻塞问题；
  - 代码整理（§9、§11.5、§12、§13）。
- **Host 重构范围到此为止：** 后续 App 开发中发现的后端缺口，先列入 App 的计划报告，不直接改 Host。

### 14.3 尚未完成的真实验收

以下两项都没有做过，不能视为已通过：

1. 在真实 LiveKit 服务上，通过管理服务启动 Avatar，建立会话，再停止。
2. 用 Linux 安装包运行 `alphaavatar host start`，并与一台真实设备配对。

§7 列出的后端缺口（目录与 schema C04、事件流、Doctor 报告持久化、远程再启动的控制器等）仍然有效，安排在 App 的后续批次中处理。

### 14.4 Roadmap

APP-02 的说明中补充了上面两项尚未完成的真实验收。各事项状态不变：

- CFG-01、APP-02 仍为 `in-progress`：Host 侧已完成，App 侧尚未开始；
- APP-01 仍为 `planned`。

App 第一批的计划见 `docs/agent-logs/2026-11/2026-11-30/claude-code-avatar-app-batch1-zh.md`，review 通过之前不改 Roadmap 中 App 事项的状态。
