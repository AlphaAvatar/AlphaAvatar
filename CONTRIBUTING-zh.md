# 为 AlphaAvatar 做贡献

## Python 3.13 开发环境

开发目标是标准 CPython 3.13，而不是 free-threaded 解释器。
`.python-version`、所有包的 `requires-python` 声明、Ruff、mypy 和 CI 都使用这一目标。
根目录的 `pyproject.toml` 负责工作区策略和开发工具；每个发行包各自负责其运行时依赖、入口点和打包的资源。
共享的 `alphaavatar` 命名空间不得添加根级 `__init__.py`。

### 迁移现有的 Python 3.11 检出

停止 Host 并等待资源清理完成。
保留可用的环境和工作区备份；不要为了让新安装成功而删除它们。
在单独的 worktree 或检出中应用源码改动，然后使用新的虚拟环境：

```bash
uv python install 3.13
uv lock --python 3.13
git diff -- uv.lock
UV_PROJECT_ENVIRONMENT=.venv313 uv sync --all-packages --locked --python 3.13
uv pip check --python .venv313/bin/python
.venv313/bin/alphaavatar --help
.venv313/bin/alphaavatar --version
```

审查后，将解析器生成的锁文件与元数据一起提交。
绝不要只修改锁文件的 Python 头部、用 `--frozen` 接受过期的锁文件，或删除失败的功能来声称完整安装已通过。
起初保留现有的第三方版本固定；只更新已证实不兼容的依赖，然后重新进行解析、安装和相关功能检查。
`uv sync --all-packages` 是集成环境；仅用于 lint 的环境刻意与之不等价。

用新环境，针对你打算使用的服务运行所选配置。
在更新服务可执行文件之前，验证启动、一次真实的 dispatch 与交互、启动期间和工作进行中的取消，以及正常关闭。
仅凭元数据、导入和 wheel 检查，无法验证模型、音频、工具效果、RTC 或 AIRI 浏览器。
保留旧的检出／环境以便回滚；恢复代码不会撤销外部工具产生的效果，也不能替代工作区备份。

### 不加载模型的可重复检查

使用已提交的锁文件和 uv 0.14.0 或更新版本。
CI 使用 uv 0.14.0。
质量工具有自己的环境，因此检查代码不会卸载或替换运行时依赖：

```bash
UV_PROJECT_ENVIRONMENT=.venv-quality uv sync --locked --only-group lint --no-install-workspace
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync python scripts/quality/check_workspace.py
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff check .
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff format --check .
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync pre-commit validate-config
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync python scripts/docs/check_docs.py
uv lock --check
```

`scripts/docs/check_docs.py` 检查 [docs/manifest.yaml](docs/manifest.yaml)、其中所列文档的相对链接和锚点，以及[路线图](docs/ROADMAP/README-zh.md)的结构及其两种语言版本。
新文档须列入清单，否则检查失败。

推送到 `dev/v0.7.0` 的文档会发布到[文档站](https://docs.alphaavatar.io/zh-CN/v0.7.0)：**Docs site** 工作流运行这项检查，触发文档站重新构建，并等待线上提供这次推送的内容。
文档站的 [build.json](https://docs.alphaavatar.io/build.json) 给出线上实际使用的提交；重试和新增文档版本见[文档站仓库](https://github.com/AlphaAvatar/AlphaAvatar-docs#publishing)。

`scripts/quality/check_workspace.py` 在不导入运行时的情况下检查包元数据、依赖关系、入口点文件、许可证和锁文件策略。
其 `--metadata-only` 模式在编写期间有用，但会明确跳过源码／锁文件校验；它不是发布关卡。
解析器层面的时效性仍需要 `uv lock --check`。
这里的任何命令都不会悄悄把不可用的工具或空的测试集当作检查成功。

Ruff 在依赖组、`required-version` 和 pre-commit 中固定为 **0.12.9**。
保持 100 列格式和紧凑的导入；尾随逗号不会强制展开。
未启用 unsafe fix。
提交前检查安全修复和格式化的结果：

```bash
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff check --fix .
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff format .
git diff --check
git diff
```

保留现有的 E501 和 B904 例外；不要添加整体的 F/I/B/UP 排除来掩盖迁移失败。
vendored 的 `third_party` 代码、生成的环境和工作区数据被排除在外，但 `.github` 没有被整体排除。
TID251 拒绝静态导入 `livekit.agents`；依赖／锁文件检查也会拒绝已移除的 Agents SDK。
TC 要求仅用于类型标注的导入放在 `TYPE_CHECKING` 下，目前只检查 Host 的包代码（`avatar-host/alphaavatar`）；Pydantic 在运行时读取模型字段的类型，这些导入保留在运行时。
这并不是对动态导入字符串或任意第三方代码的安全分析。

仓库的 `/tests/` 目录目前仅保存在本地。
存在时，用运行时环境运行维护中的本地测试；pytest 退出码 5 表示没有收集到测试，而不是回归测试通过。
质量工作流运行安装／导入／构建检查，但不会声称并不存在的已提交测试集已通过。

### 安装本地 commit 和 push hook

提交了 `.pre-commit-config.yaml` 并不会安装 Git hook。
在每个检出中运行：

```bash
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync pre-commit install \
  --hook-type pre-commit --hook-type pre-push
```

commit hook 修复／检查暂存的文件。
只读的 push hook 对整个工作区运行 Ruff lint 和格式检查，即使只改动了配置文件也是如此。
它们不构建发行包，也不调用模型服务。
CI 仍是权威：本地 hook 可以被绕过，也不会随提交带到另一台机器上。

修改 lint 策略或 Python 语法目标后，对完整基线统一对齐一次：

```bash
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff check --fix .
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff format .
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff check .
UV_PROJECT_ENVIRONMENT=.venv-quality uv run --no-sync ruff format --check .
git diff --check
git diff
```

显式审查 PEP 695 类型别名和泛型声明；不要在 hook 中添加 `--unsafe-fixes`。
未改动的文件不会被只检查暂存文件的 commit 检查注意到，却可能在全树 CI 检查中失败。
诊断 hook 安装问题时，检查 `git config --show-origin --get core.hooksPath` 以及实际生效的 hook 目录中的 hook 文件；没有配置 `core.hooksPath` 本身并不是错误。

### 构建所有发行包

构建工具与运行时环境和 lint 环境相互独立：

```bash
UV_PROJECT_ENVIRONMENT=.venv-build uv sync --locked --only-group build --no-install-workspace
(
  set -e
  constraints="$(mktemp)"
  trap 'rm -f "$constraints"' EXIT
  uv export --locked --only-group build --no-emit-workspace --no-hashes \
    --output-file "$constraints" > /dev/null
  uv build --all-packages --no-sources --build-constraints "$constraints"
  UV_PROJECT_ENVIRONMENT=.venv-build uv run --no-sync twine check dist/*
)
```

build 组中的 Twine 7 和 packaging 26.1 及以上版本的读取器支持 Core Metadata 2.5。
在已提交的锁文件中保持元数据写入器与读取器相互兼容。
隔离构建使用从该锁文件导出的约束；仅在 `.venv-build` 中安装固定版本的 Hatchling，并不能约束隔离的 PEP 517 构建。
wheel 构建成功不能代替 `twine check`。
不要为了让发布通过而编辑产物元数据或跳过校验。

每个发行包都包含根目录 Apache-2.0 `LICENSE` 的副本，以及自己的 README、`pyproject.toml`、命名空间源码和现有的包资源。
会检查许可证副本是否与原件偏离。
`--no-sources` 用于验证构建不依赖 uv 的可编辑工作区覆盖；它不能证明所有运行时依赖都可以安装。
`uv build` 从每个包的 sdist 构建它的 wheel，所以每个包只凭自己 sdist 里的内容构建，版本文件也在其中。
审查发布产物时使用干净的输出目录。

### 网络与安装失败

区分 DNS 错误、TCP 连接失败、TLS 验证失败和解析器冲突。
连接 GitHub 失败并不表示仓库或依赖版本不存在。
使用该环境经批准的网络／代理配置。
不要禁用 TLS 验证，也不要把猜测的 IP 地址写入永久的 Git／DNS 设置。
没有出站连接的容器，无法通过修改包约束来修复。

离线工作时，使用事先填充好的 uv 缓存，或包含所需 Python 3.13 产物的受控包镜像。
不要用语法检查代替运行时安装的结果。
记录失败的命令和阶段，但不要公开代理凭据、访问令牌或环境文件。

## 插件开发

插件包按职责分组：

| 层 | 包位置 | 职责 |
| :--- | :--- | :--- |
| Foundation | `avatar-plugins/foundation/` | 供其他插件使用的共享服务组件。 |
| Perception | `avatar-plugins/perception/` | 用户理解、记忆、身份和交互。 |
| Tools | `avatar-plugins/tools/` | 研究、文档访问和外部操作。 |

添加或移动包之前，先阅读[插件布局与边界](avatar-plugins/README.md)。

公共命名空间保持在 `alphaavatar.plugins.<plugin>` 之下。
不要把层名称写入 Python 导入或 YAML 插件选择中。
处理器专属的配置、提示词、模型规格和业务逻辑由其所属处理器维护。

消费者管理自己的任务、流和请求状态；`FoundationRuntime` 管理共享服务组件。
插件注册不得初始化模型。
根据当前生效的配置选择推理 runner，并在 runner 初始化过程中解析模型文件。

包的改动必须保持工作区成员、`[tool.uv.sources]`、依赖元数据和 `uv.lock` 一致；新成员的版本文件写入 `VERSION` 的值（见[版本](#版本)）。
提交前审查锁文件的变化，然后验证：

```bash
uv lock --check
uv sync --all-packages --locked
```

在根目录的插件目录中更新简明的能力描述和准确的状态。
已有插件链接到其 README；计划中的插件不得使用占位链接，也不得暗示已有实现可用。

## App 开发

`avatar-app/` 是 Web 和 iOS 客户端：TypeScript + React Native（Expo），是一个独立的 pnpm 项目，`pnpm-lock.yaml` 随代码提交。它不是 uv 工作区成员。

```bash
corepack enable                # 按 avatar-app/package.json 中写明的版本提供 pnpm
cd avatar-app
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test && pnpm build:web
```

Quality 工作流的 `app` 任务运行同样的检查。`pnpm test:integration` 让管理面客户端对着真实的 Host 运行：Host 来自本仓库的 `.venv`，运行在临时应用目录中；它不需要配置、模型或付费服务，也不写任何样本。Host API 有变化时，运行 `pnpm test:integration:record`：它运行同样的测试，并重新记录契约测试所用的应答；之后检查这些样本的改动。

管理协议只有一个来源：Host 的协议模型（`avatar-host/alphaavatar/host/service/management/api/`）。修改之后，先在仓库根目录导出契约，再从它生成 App 的类型和校验：

```bash
uv run --no-sync python scripts/protocol/export.py   # api/contract.json 及其修订
cd avatar-app && pnpm protocol                        # src/protocol/generated.ts
```

两份产物都提交到仓库；Quality 工作流分别以 `--check` 运行它们，任何一份过期都会失败。行为发生变化、而契约结构上看不出来时，递增 `api/contract.py` 中的 `SEMANTIC_REVISION`。

构建 iOS 版本需要一台 Mac，装有 App 所用 Expo SDK 支持的 Xcode（SDK 58：Xcode 26.4 或更新）、CocoaPods、Node 和 pnpm。`pnpm ios` 根据 `app.config.ts` 生成原生工程（`ios/` 不提交，其中包括 App 自己的模块：`modules/alphaavatar-transport`，即它的 Host 传输层；`modules/alphaavatar-keys`，即硬件键盘的按键）并运行开发构建；Expo Go 无法加载它。可以用 Personal Team 或付费的 Apple Developer 账号签名。在真机上，要打开开发者模式；开发构建从 Mac 上的 Metro 加载代码，所以 iPhone 要与 Mac 在同一网络，再经同一网络或安全的远程地址（`alphaavatar host pair --url`）访问 Host。扫码需要真机的相机：模拟器没有相机，App 在那里改为提供邀请链接、地址和配对码。模拟器也没有本地网络隐私设置（TN3179）：首次使用时的提示、允许和不允许，都要在 iPhone 上验证。

原生模块（`modules/alphaavatar-transport`）的 Swift 代码按使用方分在两处。`apple/` 是 iOS App 与 macOS 桌面应用共用的部分：证书公钥固定的传输层、SPKI 公钥指纹、身份签名验证和网络路径。`ios/` 只属于 iOS 模块：Expo 模块注册（包括共用传输层所用的记录类型）和本地网络检查。在 iOS 上，模块根目录的 podspec（`AlphaAvatarTransport.podspec`，由 `expo-module.config.json` 的 `podspecPath` 指定）同时编译两处。在 macOS 上，`packaging/macos/AlphaAvatar`（SwiftPM）通过 `Sources/AlphaAvatar/Shared` 编译 `apple/`，它是指向该目录的链接：只有一份代码，没有复制。只有两端都用到的文件才放进 `apple/`，放进去后两端都会编译它。两者的改动会触发哪些检查，见 [CI 检查](#ci-检查)。

iOS App 工作流（`.github/workflows/ios-app.yml`）在 `macos-26` 上运行，按路径选定 Xcode 26.6 并核对其版本，从不依赖镜像的默认版本。它生成原生工程（`expo prebuild`），核对它声明的内容（相机和本地网络的用途说明、没有麦克风、`alphaavatar` 链接方案），不签名地为 iOS 模拟器编译；prebuild、CocoaPods 和 `xcodebuild` 的日志完整保留，连同构建的结果包（`build.xcresult`），不论构建成功与否都作为 `ios-ci` 产物上传，失败时列出其中的错误。随后它在运行器的回环地址上从本源码启动一个 Host，把 App 安装到与 SDK 运行时一致的模拟器中，并分别在 App 运行时和冷启动时打开 Host 生成的邀请链接。这台模拟器在选定 Xcode 之后立即启动，让它首次启动的后台工作与 App 的编译同时进行；冒烟测试使用同一台模拟器（`SIMULATOR_UDID`），App 在编译完成后才安装和首次启动。每项屏幕检查的耗时用单调时钟计算，截图和文字识别都计入其中，并且每次都只给剩余的时间；App 生命周期命令最多一分钟。iOS 在用其他 App 的链接方案打开 App 之前会先询问（"Open in AlphaAvatar?"），用户点过一次"打开"后，它会把这个回答记为该方案的许可：工作流事先为 `alphaavatar` 写入这项许可（`simctl spawn … defaults write com.apple.launchservices.schemeapproval`，Apple 没有公开说明这项设置），App 显示的内容从屏幕上识别出来（macOS 的文字识别），由 `avatar-app/scripts/ios-smoke-screen.sh` 判断，先看这个询问：只要它还在，不论屏幕上还有什么，检查都失败，并保留截图和识别出的文字（`tests/ci` 用录下的和编写的屏幕文字，按工作流自己的方式运行这项检查）。然后逐项核对：各条路线都无应答时，页面说明无法访问 Host；第二条路线是 Host 的链接，会进入发送任何请求之前的确认页（说明没有路线被丢弃），之后 Host 上没有任何请求。某项检查失败时会被记录，其余检查继续执行，所以不论前面结果如何，冷启动和 Host 上的请求都会被检查；作业在最后失败。截图或文字识别失败时，不论它输出了什么，这项检查都失败，错误信息被保留。App 的生命周期命令（启动、打开链接、终止）失败时，会和它所服务的检查一起记录，这项检查记为受阻，绝不算通过：终止失败后的"冷启动"不会被当作冷启动。为了诊断失败，还保留以下证据：构建时设置 `ALPHAAVATAR_DIAGNOSTICS=1`（Info.plist 中的 `AlphaAvatarDiagnostics`），App 会把每次路线尝试（类型、路线、预算、开始和结束）和每个原生请求（URLSession 的会话和任务、`resume`、`cancel`、完成回调和 `URLSessionTaskMetrics`）记入系统日志，用编号彼此关联；Host 以 `ALPHAAVATAR_HOST_ACCESS_LOG=1` 运行；抓取到 Host 网络入口的连接（不含内容）；并保留各项检查的时间线、运行器负载和模拟器的网络日志。所有时间都用墙上时钟（自纪元起的毫秒数），因为不同进程的单调时钟无法比较；其中都不含链接的查询参数、配对码或凭据。截图、识别出的文字和 App 的日志只作为证据保留。它不签名，也不上传：为 iPhone 归档和上传 TestFlight 属于 [iOS 发布](#ios-发布)；验收需要真实的 iPhone（它的相机和本地网络隐私设置）。

## CI 检查

每次推送都会在 GitHub 的 Ubuntu runner 上运行 Quality：lint 和格式检查、各发行包的构建、整个工作区的离线测试，以及 App 的协议检查、类型检查、lint、测试和 Web 构建。
其他检查只在需要时运行，按各自依赖的内容触发：

| 工作流 | Runner | 触发条件 |
| --- | --- | --- |
| Quality（`quality.yml`） | GitHub，Ubuntu | 每次推送和 pull request；每次发布 |
| Linux package（`linux-package.yml`） | GitHub，Ubuntu | 安装包包含或用来构建它的内容；每次发布 |
| macOS native（`macos-native.yml`） | GitHub，macOS | 桌面应用的 Swift（`packaging/macos/AlphaAvatar`），以及它与 iOS 共用的传输层（`modules/alphaavatar-transport/apple`） |
| macOS bundle（`macos-bundle.yml`） | GitHub，macOS | 应用包的打包逻辑和 Swift、运行时的包和锁文件、App 的平台桥接（`src/platform`）、协议和原生配置，以及运行中的应用加载的 Host 模块 |
| iOS App（`ios-app.yml`） | GitHub，macOS | 原生模块、App 的平台桥接、协议、原生配置、依赖和资源、冒烟检查的脚本，以及运行中的 Host 加载的 Host 模块 |
| Docs site（`docs-site.yml`） | AlphaAvatar-docs | 文档站发布的文档 |

macOS native 编译并测试 Swift：HostCore 的测试，以及共用传输层经中继、按名称的连接。
macOS bundle 构建开发版应用包（ad hoc 签名），并用 `packaging/macos/verify.sh` 按用户使用的方式检查：安装后自检，其运行时能运行真实的 Host；打开后，窗口中的 App 自行连接本机的 Host；退出再打开，Host 和记录不变。
iOS App 检查见上文。
两个 Apple 检查所列的 Host 模块是测量得到的，不是推测：`avatar-host/tests/packaging/test_ci_workflows.py` 按 macOS 应用和 iOS 检查的方式启动 Host，发出它们的请求，取得它加载的每个模块；任一工作流漏列时，Quality 失败。它还按 GitHub 的规则，用代表性的改动核对各工作流的路径过滤。
只改 App 的页面和逻辑，或 Host、Agents、插件的其他部分，不会触发任何 Apple 检查，由 Quality 在 Ubuntu 上检查。
日常检查不使用 Developer ID 签名、不公证、不上传构建，也不需要发布用的 Mac：正式发布的构建属于 [Release 工作流](#-发布流程)。

Quality 的离线测试有 45 分钟，在整个作业的 60 分钟之内。
每个测试的开始和结束都会即时写出（`ALPHAAVATAR_TEST_PROGRESS`，由 `conftest.py` 读取）：即使运行被中途结束，也能看出进行到哪里、当时在哪个测试，以及耗时最长的测试文件（`scripts/quality/test_progress.py`，写在作业摘要中；文件本身是 `pytest-progress-<sha>` 产物）。
测试运行超过 300 秒时，会输出所有线程的调用栈。
正常结束的运行会列出最慢的十个测试（`--durations=10`）。

Quality 只运行这次改动涉及的包的测试（它的 `scope` 作业，`scripts/quality/test_scope.py`）：包本身改了，或者它的代码按 `pyproject.toml` 声明（包括可选依赖）所依赖的包改了，或者它的测试导入的包改了；代码中会加载 entry point 的包（Agents、Host），任何插件改了都算。
包之外的文件会运行 Host 的测试，因为 Host 的测试读取工作流、打包、脚本、examples 和文档中写明的命令；但 agent 工作记录、Roadmap 和发布说明没有任何测试读取，不运行测试。App 的文件和 Host 的契约会运行 App 的作业。
改动指这次运行的 head 带来的内容：分支推送与该分支推送前的末端比较，pull request 的合并提交与它的基准比较，而且只在该末端或基准是 head 的祖先时才比较。
无法判断时运行全部测试：新分支、回退或改写了历史的推送、checkout 中没有的基准、推送的标签（发布）以及不是由推送触发的运行；所有测试都会读到的文件（工作区的 `pyproject.toml`、`uv.lock`、`.python-version`、`conftest.py`、`tests/`、`scripts/quality/` 和 Quality 工作流）有改动时也是如此。
scope 作业的摘要写明对比基准和运行了什么；被它跳过的作业对这个提交没有运行，相应包最后一次运行，是最近一次涉及它们的提交的那次。

等待 runner 却一直没有分配到，或者被取消的检查，并没有运行，不算通过。

## 代码约定

遵循[编码约定](docs/coding-conventions.md)：模块和类的排列顺序，以及它们使用的命名。

## 版本

仓库根目录的 `VERSION` 是 AlphaAvatar 的发布版本，即一个 `vX.Y.Z` 标签所发布的版本。
其他带有版本号的地方都由它派生，并和它核对：

| 载体 | 位置 | 方式 |
| --- | --- | --- |
| 每个包（组件版本） | 版本文件（`[tool.hatch.version] path`）中的 `__version__`，由 Hatchling 写入 wheel 和 sdist 的元数据 | 由 `scripts/maintenance/version.py sync` 复制；文件在包内，所以 sdist 能单独构建 |
| CLI | `alphaavatar --version` 输出 `AlphaAvatar X.Y.Z`，即 Host 包的版本 | 同一份副本；只有一行，`install.sh` 和已安装 Host 的 `upgrade` 会逐字比对 |
| App | `avatar-app/package.json` 顶层的 `version`，由 `app.config.ts` 交给 App（iOS 版本号和 Web 构建），原生模块的 podspec 也从它读取（`package['version']`） | 与各包的副本一样，由 `scripts/maintenance/version.py sync` 写入，并一同检查；`check` 也会指出自带版本号的 podspec。iOS 构建编号（`ALPHAAVATAR_IOS_BUILD_NUMBER`）和构建标识（`ALPHAAVATAR_BUILD_ID`）在构建处设置 |
| Linux 安装包的一次构建 | `share/alphaavatar/manifest.json`，发布时也放在安装包旁边：`version`；构建 ID `id`（`<版本>-<提交前 12 位>`，有未提交改动时再加 `-dirty.<UTC 时间>`）；`commit`；`release`（标签，没有则为空）；`archive`；每个包的版本 | `packaging/linux/build.sh` 读取 `VERSION` 并运行检查；它构建和装入的任何包不带这个版本，构建就失败 |
| 一次发布 | `vX.Y.Z` 标签 | 必须是 `v` + `VERSION`：`make release`、标签的 Quality 检查和 `build.sh --release` 都拒绝其他标签 |

`alphaavatar doctor` 的 `packages.alphaavatar` 会说明 AlphaAvatar 各包来自哪个发布版本，来自多个版本时给出警告，并给出当前运行的安装包构建。

下面这些数字不是发布版本，只随各自描述的对象变化：

- **管理协议修订**：Host 契约（`api/contract.json`）的哈希。App、CLI 和 Host 把它与发布版本一起精确比较：`GET /hello` 给出 Host 的，每个 `/api/` 请求携带客户端的（`AlphaAvatar-Version`、`AlphaAvatar-Protocol`）。发布版本相同而修订不同，是来自不同源码的开发构建。构建 ID 从不参与比较。
- **协议和格式版本**：只在对应格式发生不兼容变化时改变。包括 Host 进程间消息（`IPC_VERSION`）、setup 的计划和 catalog（`FORMAT`）、Memory 数据库（`SCHEMA_VERSION`）、`docs/manifest.yaml` 的 `schema`。插件包、Provider 集成、配置和运行时协议的兼容检查属于 Roadmap RUN-22。
- **文档站**（AlphaAvatar-docs）：文档版本（如 `v0.7.0`）以其描述的发布线命名；`build.json` 记录每个版本所用的本仓库确切提交（内容快照），`deployment` 是 Vercel 对这次网站构建的部署 ID。两者都不是 AlphaAvatar 的发布。

两次发布之间，`VERSION` 保持上一个发布版本；之后提交的构建由构建 ID 区分。
发布准备时设置下一个版本，CI 负责检查：

```bash
uv run --no-sync python scripts/maintenance/version.py set 0.7.0   # 先写 VERSION，再写每份副本
uv run --no-sync python scripts/maintenance/version.py check       # 检查标签时加 --tag vX.Y.Z
```

`check` 会指出以下问题：与 `VERSION` 不一致、或不是 `sync` 所写形式的每份副本（这种形式是：文件中只有一行 `__version__ = "X.Y.Z"`，它是唯一提到 `__version__` 的语句，而不是字符串里的示例，也是 Hatchling 读取包版本的那一行，即其默认模式的第一处匹配）；不是一行 `X.Y.Z` 的 `VERSION`；`--tag` 给出的标签对应其他版本；`s.version` 不是 App 的 package.json 版本的原生模块 podspec。
`set` 和 `sync` 在写入前会检查每一份副本，只要有一份无法写入，所有文件都保持原样。
Quality 工作流在每次推送时运行 `check`；由 Release 工作流调用时，还会核对标签。

只修改 `VERSION`，不要手工修改副本：`sync` 会把 `VERSION` 的值写入每一份。
commit hook `sync-version`（[与其他 hook 一起安装](#安装本地-commit-和-push-hook)）会在提交改动了 `VERSION`、版本文件或 `pyproject.toml` 时运行它；
它写入了副本时，这次提交会停下，把它写入的文件加进暂存区后再提交一次即可。

---

## 🧩 发布流程

一次发布就是一个带有 Linux 安装包和 macOS 版 AlphaAvatar 的 GitHub Release。
AlphaAvatar 的 Python 包不再发布到包索引；之前已发布到 PyPI 的保持原样。
iOS App 单独手动发布（[iOS 发布](#ios-发布)），GitHub Release 不等待它。
所有发布，包括 iOS App，都从 `main` 进行。
推送 `vX.Y.Z` 标签会运行以下流水线：

```text
push v* tag
    ↓
The tag is on main
    ↓
Quality checks (lint, build, install)
    ↓                          ↓                             ↓
Linux package                  macOS package                 Generate Release Notes
  built in manylinux_2_28,       on the release Mac:           docs/releases/vX.Y.Z.md
  installed and set up on a      HostCore's tests; built,      + GitHub's PR changelog
  clean Ubuntu 24.04             Developer ID signed,
                                 notarized; installed, opened,
                                 replaced and upgraded
    ↓                          ↓                             ↓
Create GitHub Release (after all three)
  a draft with the notes → attach both packages' files → download them from the
  draft and check names, sizes and SHA-256s → publish
```

标签所在的提交不在 `main` 上时，什么都不会构建：第一个作业做这项核对，其余作业都等它通过。
Quality 拒绝不是 `v` + `VERSION` 的标签，也拒绝没有全部带上 `VERSION` 的包；只有当标签指向正在构建的提交时，Linux 包作业才会构建，macOS 作业在构建前也做同样的核对。
两个安装包都通过之前，不会公开任何内容：这时才创建草稿，草稿中的文件核对通过后才发布。
macOS 安装包只在[发布用的 Mac](#发布用的-mac)上运行。这台 Mac 离线，或者缺少签名身份、公证凭据或正式的 Bundle ID，macOS 作业都会失败，发布保持未公开状态：不会为了发布而跳过任何步骤。
问题解决后，重新运行失败的作业：同一个提交和标签，已经构建好的安装包保留（产物保留 30 天）。
已发布的 Release 会保留其文件：一旦公开，重新运行不会改变任何内容。

Release 的文件包括 Linux 安装包的（`install.sh`、包及其 `.sha256`、清单、wheel 和 `SHA256SUMS`）和 macOS 安装包的（`AlphaAvatar-<id>-macos-arm64.zip`、`alphaavatar-macos-arm64.manifest.json`，以及它的校验和文件 `alphaavatar-macos-arm64.SHA256SUMS`）。

### 1. 在 `main` 上准备发布

使用 CPython 3.13 和已提交的锁文件。
确保 `main` 是最新且干净的，且质量工作流通过。
推送标签前设置版本，并准备好人工撰写的发布说明：

```bash
git switch main
git pull --ff-only origin main
uv run --no-sync python scripts/maintenance/version.py set 0.7.0
make prepare-release
# Edit docs/releases/v0.7.0.md and update README.md as needed.
git add VERSION docs/releases/v0.7.0.md README.md
git add -u  # each package's version file
git commit -m "release: prepare v0.7.0"
make release
```

`make release` 发布 `VERSION` 中的版本。它先检查：每个包都带有这个版本，且 `v0.7.0` 在本地和 `origin` 上都不存在；然后推送分支和标签。之后 GitHub Actions 运行上图所示的各阶段：核对标签在 `main` 上、质量检查、Linux 包、macOS 包、发布说明和 Release。
`make release` 本身既不修改版本，也不构建任何内容。
也可以在确认现有的本地 `vX.Y.Z` 标签指向预期的源码提交后推送该标签。
工作流会把 `docs/releases/vX.Y.Z.md`（如果存在）与 GitHub 配置的 PR 变更日志（`.github/release.yml`）合并。
重新运行发布作业会保留现有的 GitHub Release，而不会覆盖其说明。

### 2. 验证结果

确认 GitHub Actions 完成了六个发布阶段，并且 `https://github.com/AlphaAvatar/AlphaAvatar/releases/tag/vX.Y.Z` 包含预期的人工撰写说明和生成的说明，以及两个安装包的文件，并且每个清单的 `version` 和 `release` 都指向这次发布。
macOS 作业的摘要会说明这台 Mac 检查了什么：已公证并装订、被更新构建替换，以及从最近一个带 macOS 构建的早先版本升级（或者说明还没有这样的版本：这要读到发布列表才能确认；GitHub 三次都没有回答这项查询时，作业失败，而不是跳过升级检查）。

在 `main` 上修改 `.github/workflows/release.yml` 不会追溯修复旧的、由标签触发且已失败的运行。
之前创建的 GitHub Release 仍会保留。

### 发布用的 Mac

正式发布的 macOS 安装包在项目自己的一台 Mac 上构建、签名、公证和检查，这台 Mac 是 self-hosted runner（`.github/workflows/macos-release.yml`）。
只有 Release 工作流会用到它，日常检查不需要它在线。
第一次发布前需要准备：

- 一台 Apple 芯片的 Mac，装有 Xcode 命令行工具（`swift`、`codesign`、`ditto`、`notarytool`、`stapler`）、`git` 和 `python3`；Node 和 uv 由工作流自己准备。
- 给 runner 单独使用的 macOS 用户账户，并保持登录：检查会把 AlphaAvatar 安装到它的 `~/Applications`，在它的会话中打开，使用它的 Application Support，并在运行期间把一个钥匙串加入它的搜索列表。应用、它的 Application Support 或 Host 的主目录已经存在时（主目录以 `host locate` 给出的为准，由 `ALPHAAVATAR_HOME` 或 `ENV_FILE` 指定的 `.env` 文件选择，检查随后把它交给应用），有 Host 正在为这个主目录运行，或者有 AlphaAvatar 应用正在运行时，作业拒绝开始。无论以何种方式结束，都会删除本次创建的内容和加入的钥匙串；只停止为本次创建的主目录运行的 Host，从不停止其他 Host。本次的进程仍在运行，或无法读出是否有进程在运行时，应用、它的 Application Support 和这个主目录一项都不删除，并给出警告；这些内容删除之前，下一次运行会拒绝开始。
- 为本仓库注册的 self-hosted runner（Settings → Actions → Runners），以该账户运行（`./svc.sh install`，作为该会话的 LaunchAgent），标签为 `self-hosted`、`macOS`、`ARM64` 和 `alphaavatar-release`。不要把这些标签用在由 pull request 触发的工作流中。
- 仓库 secrets：`MACOS_DEVELOPER_ID_P12`（Developer ID Application 证书及其私钥，base64 编码的 `.p12`）、`MACOS_DEVELOPER_ID_PASSWORD`、`MACOS_DEVELOPER_ID_NAME`（`Developer ID Application: …`），以及用于公证服务的 App Store Connect API 密钥：`MACOS_NOTARY_KEY_P8`（`.p8` 文件的内容）、`MACOS_NOTARY_KEY_ID`、`MACOS_NOTARY_ISSUER`。仓库变量 `MACOS_BUNDLE_ID`：正式发布的 Bundle ID，不能是开发用的 `ai.alphaavatar.app.dev`。

不需要事先手动构建一次：第一次发布的作业会先检查这台 Mac、标签和凭据，再做其他事，并列出缺少的内容。

### iOS 发布

iOS App 手动发布，在 Actions → iOS release → Run workflow 中启动（`.github/workflows/ios-release.yml`；该文件进入默认分支后才会出现在这里）。
与所有发布一样，它从 `main` 进行：必须从 `main` 启动运行，所选提交也必须在 `main` 上；否则什么都不会构建。
输入包括提交的完整 SHA、它带的版本（即它的 `VERSION`，App 的 `package.json` 必须一致）、build number（大于该版本之前上传过的任何构建），以及是否上传。
各阶段彼此分开：

1. **模拟器**：对该提交运行 iOS App 检查，不签名。
2. **真机归档**：为 iPhone 归档（Release），由 Xcode 用 App Store Connect API 密钥为 App Store 分发签名，导出为 `.ipa`，并按输入核对（版本、build number、Bundle ID、分发签名，且没有开启诊断），作为本次运行的产物保留。
3. **TestFlight**，只在选择时进行：把 `.ipa` 上传到 App Store Connect，在 `testflight` environment 中进行，可以要求人工批准。

提交 App Store 审核和正式上架仍在 App Store Connect 中完成。
第一次发布前需要：仓库 secrets `APP_STORE_CONNECT_KEY_P8`、`APP_STORE_CONNECT_KEY_ID` 和 `APP_STORE_CONNECT_ISSUER_ID`（该密钥的角色要允许 Xcode 管理分发签名）；仓库变量 `IOS_BUNDLE_ID`（已为团队注册，并在 App Store Connect 中有对应的 App，不能是开发用的 `io.alphaavatar.app.dev`）和 `IOS_TEAM_ID`；以及 `testflight` environment。
缺少任何一项，运行都会在构建前失败；不会跳过任何步骤。
