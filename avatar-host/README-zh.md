# AlphaAvatar Host

`alpha-avatar-host` 启动 AlphaAvatar，管理共享推理，并监督 Avatar 执行实例。
交互连接归会话后端管理；Agents、Core 和 RTC 不依赖 Host。
运行服务不需要 App。

## 📦 包结构

```text
alphaavatar/host/
├── main.py             # 公开的 alphaavatar 命令。
├── version.py
├── cli/                # 命令（dev/start/stop、host、config、setup、upgrade、cleanup、doctor）、参数和输出呈现。
├── configs/            # 严格加载 Host/Avatar 配置。
│   ├── files/          # bundle 与 profile 的命名、在应用主目录中的路径、读取每个文件。
│   ├── loading/        # 选择、合成、校验和还原配置；每个设置读自哪里。
│   ├── credentials/    # 配置读取哪些凭据，以及它们的值从哪里来。
│   ├── diagnosis/      # 配置被拒绝时说明什么，以及缺少哪些包。
│   ├── schemas/        # 数据类型。
│   ├── host_config.py  # bundle 的 host 部分，由其中各部分的配置组成。
│   ├── application_config.py  # 加载后的配置：Host、Avatar 及其路径。
│   ├── settings.py     # 用户设置：默认 bundle 和已存凭据。
│   ├── template.py     # 按 schema 生成 bundle 和 profile。
│   └── view.py         # 安全的配置视图和摘要。
├── workspace/          # 应用主目录：它的路径、如何选定、它的目录；Workspace 的连续性。
├── log/                # 控制台、JSONL、预览和可选的事件诊断。
├── service/            # 运行中的 Host。
│   ├── management/     # 最外层：操作、Avatar 的运行、配置与 Setup、配对、远程访问、管理 API。
│   ├── application/    # 启动引导、共享服务、健康状态和信号。
│   ├── execution/      # 托管执行实例的归属和结束策略。
│   ├── processes/      # 执行子进程、IPC 和有界清理。
│   └── sessions/       # 连接接入、模式和后端选择。
│       └── livekit/    # 原生调度、连接和 Character 传输。
└── tools/              # 按需运行，与服务并列。
    ├── doctor/         # 静态与运行时诊断。
    ├── setup/          # 安装规划和环境。
    ├── upgrade/        # 检查通过后把安装切换到另一个构建。
    └── cleanup/        # 删除 current 不使用的环境和构建。
```

[启动概览](../.github/assets/avatar-host/start-up-flow.png) ·
[包概览](../.github/assets/avatar-host/relationships.png)

这些图是概念性的。
Host 在父进程中持有执行句柄；Engine、Runtime 及其会话适配器在执行子进程中组装。

## 运行

使用仓库的 Python 3.13 环境和你已配置的供应商凭据：

```bash
alphaavatar --help
alphaavatar --version
ENV_FILE=.env.dev alphaavatar dev examples/agent_configs/mm/pipeline_openai_tools.yaml
alphaavatar start examples/agent_configs/mm/pipeline_openai_tools.yaml
alphaavatar host start   # 只运行管理服务，供 App 连接、配置和启动
```

`dev` 默认使用 DEBUG 和一个可用的健康检查端口；它不监视也不重新加载代码。
`start` 默认使用 INFO 和 8081 端口；同一主目录已有 `host start` 运行的 Host 时会复用它（[host](../docs/cli/host-zh.md)）。
帮助／版本命令不会启动模型，也不需要 RTC 凭据。
每个命令接受一个 bundle 名称、一个 YAML／JSON 文件，或不带参数以使用默认 bundle；配置覆盖在其后以 `key=value` 形式给出。

创建一个 bundle（连同其 profile，按 Avatar 归属、再按功能放在 `configs/profiles/my-avatar/` 下，见[应用主目录](../docs/layouts/application-home-zh.md)；若尚未设置默认 bundle，则将其设为默认），并可选择在不启动任何内容的情况下检查它：

```bash
alphaavatar config init my-avatar --avatar-id my-avatar
alphaavatar config check my-avatar voice.tts.init_config.speed=1.2
alphaavatar doctor my-avatar          # installation, configuration, a diagnostic session
alphaavatar dev                       # the default bundle
```

`start` 和 `dev` 在启动前运行相同的校验。
所有命令和 bundle 布局见 [docs/cli](../docs/cli/)。
Python 入口位于 `alphaavatar.host.configs`（`select_configuration`、`load_application`、`check_application_paths`、`validate_plugin_settings`、`create_bundle`、`read_settings`、`describe_summary`、`describe_application`、`describe_error`、`format_failure`、`output_scrubber`）；Doctor 的报告来自 `alphaavatar.host.tools.doctor.diagnose`（异步），或者用 `prepare` 和 `Diagnosis.run` 先运行静态检查。

## 配置

将现有的 Avatar 设置保留在顶层，并在其旁边添加 Host 设置：

```yaml
host:
  rtc:
    backend: livekit
    init_config:
      connection_mode: dispatch
  log:
    events: false
    conversation:
      content: dev
      file_content: false
```

LiveKit 需要 `LIVEKIT_URL`、`LIVEKIT_API_KEY` 和 `LIVEKIT_API_SECRET`。
模型和工具供应商需要各自的凭据。
远程服务要求 TLS。

| 连接模式 | 行为 |
| --- | --- |
| `dispatch` | 使用 `avatar.name` 注册，并等待匹配的显式 dispatch。由分配提供房间。会话结束后 Host 仍保持可用。 |
| `direct` | 需要 `room_name`，可选择 `device_id`，并在其唯一的执行结束后退出。它仍然需要 LiveKit。 |

远程参与者的 `session_type` 元数据选择 `chat`、`agent`、`audio` 或 `video`；默认为 `video`。
这与连接模式和 `dev/start` 无关。

日志显示时间、级别、源码位置、PID 和内容。
`dev` 预览已提交的用户输入和已记录的助手文本；`content: off` 隐藏这些预览，`content: all` 在两个命令中都启用它们。
JSONL 文件保存在解析后的 Avatar 工作区的 `.logs/host/` 下；除非设置 `file_content: true`，否则不包含对话文本。
控制台捕获和供应商追踪有各自的保留策略。
分享之前，检查所有日志中是否含有个人数据。

`host.log.events=true` 配合 DEBUG 启用采样的 Core 事件元数据和缺口诊断。
这些日志保留来源流的身份和序号；它们不是无损记录，也不是全局有序的重放日志。
不要记录原始媒体或凭据。

## 启动流程

从准备配置到 Avatar 接入会话的顺序：

```mermaid
flowchart TD
    subgraph prepare["准备"]
        setup["alphaavatar setup<br/>Linux 包：安装 bundle 所需的能力，检查后设为默认"]
        init["alphaavatar config init<br/>创建 bundle 与 profile，不安装任何东西"]
        check["alphaavatar config check 或 doctor<br/>可选：同样的校验，不启动"]
    end

    prepare --> dev["alphaavatar dev"]
    prepare --> start["alphaavatar start"]
    prepare --> hoststart["alphaavatar host start<br/>只运行管理服务"]

    start -- 已有 Host 在运行 --> socket["经本地 socket 请求启动"]
    start -- 没有 Host 在运行 --> own["在本进程运行 Host 与管理服务"]
    hoststart --> app["已配对的 App 经网络请求启动"]
    socket --> avatar["管理服务的 Avatar 组件<br/>一次一个运行"]
    own --> avatar
    app --> avatar

    avatar --> load
    dev -- 不经过管理服务 --> load

    subgraph load["加载配置"]
        env["环境、.env、setup 存储的凭据"] --> select["选择配置：文件、bundle 或默认 bundle"]
        select --> parse["读取 host 段与 Avatar 配置<br/>校验 host.rtc"]
        parse --> plugins["校验插件设置"] --> caps["检查已安装的能力"]
        caps --> paths["准备应用主目录与 Avatar 工作区"]
    end

    load --> host["构造 AvatarHost<br/>按 host.rtc 创建会话后端"]
    host --> serve["健康检查 → 共享推理 → 会话后端开始服务"]
```

- `start` 和 App 的启动请求都由管理服务的 Avatar 组件执行，进度依次为 `loading`、`starting`、`starting inference`、`starting session`、`running`。`dev` 不经过管理服务。
- 启动失败时会报告失败的阶段；图中各步对应的阶段名依次为：`load environment`、`select application configuration`、`load application configuration`、`validate plugin settings`、`check the installed capabilities`、`prepare application paths`、`construct Host`、`run Host`。

### 选择 RTC 与接入会话

```mermaid
flowchart TD
    rtc["host.rtc.backend<br/>目前只支持 livekit"] --> creds["读取 LIVEKIT_URL、LIVEKIT_API_KEY、LIVEKIT_API_SECRET"]
    creds --> mode{"host.rtc.init_config.connection_mode"}
    mode -- "dispatch（默认）" --> register["以 avatar.name 注册<br/>持续接受匹配的显式 dispatch"]
    register --> job["每个分配预留一个执行<br/>房间由分配提供"]
    mode -- direct --> room["加入 room_name 指定的房间<br/>只运行这一个执行"]
    job --> child
    room --> child

    subgraph child["执行子进程：每个会话一个"]
        connect["建立连接，加入房间"] --> type["读取参与者元数据中的 session_type"]
        type --> assemble["组装 SessionRuntime、AvatarRuntime 与 AvatarEngine<br/>通过 socket 使用共享推理"]
        assemble --> attach["按会话类型创建输入输出适配器"]
        attach --> order["依次启动：输出 → Engine → 输入"]
    end

    child -- "direct：执行结束后" --> ended["这次 Avatar 运行结束"]
```

- dispatch 模式下 Host 一直保持注册，最多同时运行 `host.processes.capacity`（默认 5）个执行，会话结束后 Host 仍然可用。
- `host.rtc` 在加载配置时校验；LiveKit 凭据在构造 AvatarHost 时读取，缺少时在 `construct Host` 阶段失败。
- `session_type` 决定输入输出：`chat` 和 `agent` 不收发音频，`audio` 收发音频，`video`（默认）另加视频输入。
- 每个会话在自己的执行子进程中组装；共享推理由 Host 持有，子进程只连接它。

## Host 连接与 RTC 连接

dispatch 模式示意。箭头从发起连接的一方指出：

```mermaid
flowchart TD
    subgraph device["用户的设备"]
        manager["App 或 CLI"]
        client["交互客户端<br/>例如浏览器前端"]
    end

    subgraph hostproc["Host 进程"]
        mgmt["管理服务"]
        subgraph run["Avatar 运行"]
            backend["会话后端"]
            inference["共享推理"]
        end
    end

    child["执行子进程，每个会话一个<br/>房间连接与输入输出适配器"]
    trusted["可信的后端<br/>签发房间令牌，发出 dispatch"]
    livekit["LiveKit 服务器"]

    manager -- "Host 连接：本地 socket，或网络加已配对设备的凭据" --> mgmt
    mgmt -- "启动、停止" --> run
    backend -- "控制连接：WebSocket /agent，注册 avatar.name" --> livekit
    backend -- "每个分配启动一个" --> child
    child -- "socket" --> inference
    child -- "RTC 连接：以 agent 身份加入房间" --> livekit
    client -- "请求房间令牌" --> trusted
    trusted -- "把 avatar.name dispatch 到房间" --> livekit
    client -- "RTC 连接：用房间令牌加入同一房间" --> livekit
```

- **方向：** Host 连接由设备连向管理服务：本地 socket；本机入口（默认 `http://127.0.0.1:8091`），供这台电脑上的浏览器使用；或者设置后才有的网络入口（回环地址之外使用 TLS）。RTC 这边，Host 的控制连接和房间连接都由 Host 主动连向 LiveKit，客户端同样连向 LiveKit；Host 不为 RTC 监听任何端口。
- **互相独立：** Host 连接不传媒体，RTC 连接不经过管理服务。配对设备的凭据只用于管理 API，RTC 参与者的身份来自房间令牌，两者目前没有关联；管理 API 不签发房间令牌，也没有加入会话的接口。`dev` 没有管理服务，只有 RTC 这一侧。
- **生命周期：** 断开 Host 连接不影响 Avatar 和它的会话（App 断开或忘记一台 Host 也是如此；吊销设备属于 Host）；通过 Host 连接停止 Avatar，会结束它的执行和会话，Host 继续运行。客户端断开 RTC 连接，只释放这个会话的适配器，何时结束执行由 Host 策略决定，房间不会被删除。控制连接断开时，先结束受影响的作业，再重新注册，不重放模型或工具工作。

Host 连接中设备一侧的内容（App 保存的 Host、在发送凭据之前核对 Host 的身份、配对、访问管理、断开／忘记／吊销，以及结果未知的操作）见 [App 中的 Host](../docs/app/hosts-zh.md)；Host 的命令、身份和管理 API 见 [host](../docs/cli/host-zh.md)。

## 运行时边界

Host 先启动输出，再启动 Engine 和输入。
断开会话会释放其适配器；何时结束其执行由 Host 策略决定。
共享推理只在执行子进程收尾之后才关闭，InferenceRuntime 始终是其 runner 进程的唯一所有者。
Ctrl+C／SIGTERM 请求有序关闭；重复按 Ctrl+C 不会放弃清理。

音频会话通过 `TranscriptSynchronizationProcessor` 使用由播放驱动的字幕。
PCM 按供应商的原生节奏流式传输；字幕发布和网络发送不会控制音频捕获的节奏。
只提供 PCM 的供应商使用估计的逐词时间，并用实测的音频时长加以修正。
LiveKit 播放反馈测量的是本地音频队列，而不是远端的扬声器。

健康检查路径为 `/live`、`/ready` 和 `/status`。
它们不做身份验证，默认绑定到 `127.0.0.1`；只有在受网络访问控制保护时，才显式设置 `host.health.bind`。
`/status` 报告就绪状态、runner 启动状态以及最近执行的 ID 和状态码；它不返回任何配置或凭据。
执行监督需要 POSIX。
进程组并不是能完整约束所有后代进程的沙箱；需要约束脱离的浏览器进程的部署，需要外部 cgroup／容器。
每个执行只支持一个附着。
重新附着、持久执行恢复和睡眠／唤醒尚未实现。
失去控制连接时，会先结束受影响的作业，再重新注册；不会重放模型或工具工作。
断开连接不会删除房间。

## 更多信息

[部署](../docs/DEPLOY-zh.md) · [开发](../CONTRIBUTING-zh.md) ·
[Host 管理服务](../docs/cli/host-zh.md) · [App 中的 Host](../docs/app/hosts-zh.md) ·
[Avatar 工作区](../docs/layouts/avatar-workspace-zh.md) ·
[模型缓存](../docs/layouts/models-cache-zh.md) ·
[Character 设置](../avatar-plugins/perception/avatar-plugins-character/README-zh.md)
