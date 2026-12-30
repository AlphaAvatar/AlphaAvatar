# 应用数据目录布局

AlphaAvatar 在一台机器上保存的内容分属三个根目录：**应用主目录**、**应用缓存**，以及每个 Avatar 各自的 **Avatar 工作区**。除非另行配置，应用缓存和各工作区都位于应用主目录之内。本页说明每个根目录如何选定、应用主目录存放什么，以及哪些目录按需创建、哪些是预留的；另外两个根目录见 [Avatar 工作区](avatar-workspace-zh.md)和[模型与缓存](models-cache-zh.md)。

Linux 包的程序文件不在其中任何一个目录下：安装程序把它们放在 `~/.local/lib/alphaavatar`，把 `alphaavatar` 命令放在 `~/.local/bin`。升级不会写入应用主目录，清理也从不删除应用主目录及其缓存（[setup](../cli/setup-zh.md)、[upgrade](../cli/upgrade-zh.md)、[cleanup](../cli/cleanup-zh.md)）。

## 三个根目录

| 根目录 | 存放 | 设置方式 | 默认位置 |
| --- | --- | --- | --- |
| 应用主目录 | bundle、profile、设置和已保存的凭据；默认还包括缓存和各 Avatar 工作区 | `application.home`，或 `ALPHAAVATAR_HOME` | 按平台而定，见下文 |
| 应用缓存 | 已下载的模型文件 | YAML 中的 `application.cache_root` | `<application-home>/cache/` |
| Avatar 工作区 | 单个 Avatar 的用户、记忆、会话、日志和临时文件 | YAML 中的 `avatar.workspace_root` | `<application-home>/avatars/<avatar_key>/` |

每个路径都必须是绝对路径，且不含 `..`；YAML 中的相对路径或字面量 `~` 会被拒绝。`application` 只接受 `home` 和 `cache_root`。修改根目录不会移动任何内容：请把它指向已有的目录，或先把数据复制过去。Host 会拒绝旧的设置 `avatar.work_dir`、`AVATAR_WORK_DIR` 和 `ALPHAAVATAR_MODEL_CACHE`。

## 选择应用主目录

应用主目录按以下顺序确定：

1. 在命令行以配置覆盖项给出的 `application.home`，或命令所加载的配置文件中设置的 `application.home`；
2. 环境中的 `ALPHAAVATAR_HOME`；环境中未设置或为空时，取 `ENV_FILE` 指定的 `.env` 文件中的值；
3. 服务账户所在平台的数据目录：

| 平台 | 默认应用主目录 |
| --- | --- |
| Linux | `$XDG_DATA_HOME/alphaavatar/`，或 `~/.local/share/alphaavatar/` |
| macOS | `~/Library/Application Support/AlphaAvatar/` |
| Windows | `%LOCALAPPDATA%/AlphaAvatar/`，或 `~/AppData/Local/AlphaAvatar/` |

设置从不决定应用主目录。命名 bundle 属于存放它的那个应用主目录：bundle 若设置了 `application.home`，必须指向同一个目录。见[选择配置](../cli/config-zh.md#选择配置)。

## 应用主目录的内容

```text
<application-home>/
├── configs/
│   ├── bundles/<name>.yaml        # 可直接启动的配置。
│   └── profiles/
│       └── <avatar_name>/         # 一个 Avatar 的 profile，按功能分，每个部分一个目录：
│           ├── agent/             #   它的 Agent（runtime/main.yaml）
│           ├── host/              #   它的 Host（host/main.yaml）
│           └── plugins/           #   它的插件：foundation/、perception/、tools/，其下是各部分
├── settings/
│   ├── settings.yaml              # default_bundle、已保存凭据的文件名、用户偏好。
│   ├── credentials-<id>.env       # 模型及其他服务的凭据，仅你本人可读。
│   └── host/                      # Host 自己的文件；仅你本人可读。
│       ├── settings.yaml          # Host 的管理设置（management:）。
│       ├── identity.key           # Host 的身份密钥：Host 本身。
│       ├── identity.json          # 它签名的身份文档的序号。
│       ├── management.json        # 已配对的设备，以及首台设备能否请求。
│       ├── management.key、.crt   # 不在回环地址且未设置 tls 时，Host 自己的 TLS 密钥和证书。
│       ├── operations/            # 它的长操作，在 Host 重启后仍保留。
│       └── sign-in/               # 进行中、或尚未清理完的服务登录。
├── run/
│   └── host/                      # 正在运行的 Host 的锁和运行文件；仅你本人可读。
│       ├── host.lock
│       └── host.json
├── cache/                         # 应用缓存，除非 application.cache_root 将其移到别处。
│   ├── models/                    # 已下载的模型文件。
│   ├── downloads/                 # Host 运行的程序，按固定版本下载。
│   ├── providers/                 # 预留。
│   ├── diagnostics/               # 预留。
│   └── avatars/                   # 预留。
└── avatars/
    └── <avatar_key>/              # 一个 Avatar 工作区，除非 avatar.workspace_root 将其移到别处。
```

`<name>`、`<avatar_name>`、`<id>` 和 `<avatar_key>` 代表实际名称：bundle 的名称、存放一个 Avatar 的 profile 的目录、一个随机标识，以及 Avatar ID 适合用作文件名的形式。

- **bundle 与 profile** 由 `alphaavatar config init` 和 `alphaavatar setup` 写入，也可以手动编辑；见 [config](../cli/config-zh.md#bundle-与-profile)。profile 先按 Avatar 归属，再按功能嵌套。`<avatar_name>` 是创建这个 Avatar 的配置时使用的名称，也是它的 bundle 的名称（setup 会询问，不另行输入时为 `avatar`；`config init <name>` 直接给出）：每个 Avatar 有自己的目录，没有所有 Avatar 共用的固定目录。目录中每个部分有自己的目录，存放它的 profile：`agent/runtime/`、`host/host/`，以及每个插件部分一个目录，放在 `plugins/foundation/`、`plugins/perception/` 或 `plugins/tools/` 下（如 `plugins/foundation/voice/`）；`config init` 把每个部分的 profile 命名为 `main`（如 `plugins/foundation/voice/main.yaml`），Setup 只把 profile 提供给它所在目录对应的部分。bundle 用 profile 在 `profiles/` 下的完整路径（不带 `.yaml`，如 `alice/plugins/foundation/voice/main`）指定它，配置列表和管理 API 也用这个完整路径：两个 Avatar 的 voice profile 不会混淆，一个 bundle 也可以指定另一个 Avatar 的 profile 来共用。
- **设置**：`settings.yaml` 指明默认 bundle 和已保存凭据所在的文件，并保存你的偏好；`config init` 和 setup 会写入它。只有在 setup 中同意保存所输入的凭据后，才会有凭据文件；命令还会从哪里读取凭据，见[凭据](../cli/config-zh.md#凭据)。
- **Host**（[host](../cli/host-zh.md)）把自己的文件与你的设置分开，放在 `settings/host/` 中：`settings.yaml` 保存它的 `management` 设置；`identity.key` 是它的身份：丢失或更换后它就是另一个 Host，每台设备都要重新配对，所以备份时与其他文件一起保留；`identity.json` 保存它签名的身份文档的序号；`management.json` 保存与它配对的设备（每台设备只保存凭据的哈希），以及首台设备能否仍在这台电脑上不带配对码请求；`management.key` 和 `management.crt` 是它在回环地址之外监听、又没有设置 `management.tls` 时使用的 TLS 密钥和证书（换了密钥时，身份对新公钥签名后，已配对的设备会跟随）；`operations/` 保存它的长操作（每个一个文件，含结果，保留最近结束的 64 个；之后最多再记 1024 个的结束情况；以及记录的当前位置），这样应答丢失的请求在重启后也能读回（[host](../cli/host-zh.md#管理-api)），无法读取的文件会改名为 `<name>.unreadable` 放在一边。`sign-in/` 为每次登录服务来填写凭据（[host](../cli/host-zh.md#通过登录填写凭据)）保存一条不含任何秘密的记录（所选项目、它创建的 key、这个 key 是否已保存、它的临时会话），登录进行期间还保存登录运行所在的目录：两者都在没有需要清理的内容后删除；已结束的登录未能清理的内容会一直列出，直到清理完成或你选择放下。`run/host/` 保存正在运行的 Host 持有的锁，以及 `host.json`，它指明 Host 的本地 socket（在别处的一个私有短路径），Host 停止时删除。锁文件会保留。
- **早先的布局**把 Host 的文件直接放在 `settings/`（`management` 设置写在 `settings/settings.yaml` 中）和 `run/` 下。Host 启动时把它们移动一次，内容保持不变：仍是同一个 Host，已配对的设备无需重新配对。符号链接移动后仍是链接，指向原来的位置（相对链接会按新目录改写）；指向这些文件中另一个的链接，改为指向那个文件的新位置。它从不覆盖：同一个文件在两处而内容不同，或者两处都有 `management` 设置而值不同，Host 会停下并报错，指明两处，由你保留其一。仍在运行的旧布局 Host（升级前启动的）持有 `run/host.lock`：新 Host 不会在它旁边启动，`alphaavatar host stop` 能停止它。这个锁文件会保留，由运行中的 Host 持有。
- **缓存**把模型文件保存在 `models/` 下，把 Host 按固定版本运行的程序保存在 `downloads/` 下，每个程序下载时都按其公布的哈希核对（登录 LiveKit Cloud 时运行的 LiveKit CLI 在 `downloads/livekit-cli/<version>/`）；与应用主目录的其他内容不同，它可以清除后重新下载。移动、复用和清理缓存见[模型与缓存](models-cache-zh.md)。
- **Avatar 工作区**保存无法重新下载的私有数据；见 [Avatar 工作区](avatar-workspace-zh.md)。

## 按需创建与预留目录

`start` 和 `dev` 会在 Host 启动前创建上图中除 Host 自己的目录以外的所有目录，以及 Avatar 工作区自身的目录；Host 第一次启动时创建 `settings/host/` 和 `run/host/`；`config init` 和 setup 会创建它们要写入的内容。文件只有在有内容写入时才会出现：`models/` 为空表示尚未下载任何模型，某个目录存在也不能证明相应功能已经运行过。

**预留**目录会被创建，但当前版本不使用：缓存中的 `providers/`、`diagnostics/` 和 `avatars/`。工作区有自己的预留目录，列在其[目录说明](avatar-workspace-zh.md#各目录的内容)中。不要把其他文件放进这些目录。

## 备份

先停止 Host。把应用主目录的 `configs/` 和 `settings/` 与所需的工作区一起保存，并像保护其他机密一样保护凭据文件。缓存无需备份：其中的内容可以重新下载。
