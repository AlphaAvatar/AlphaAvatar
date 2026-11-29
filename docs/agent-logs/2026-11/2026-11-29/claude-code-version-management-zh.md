# 统一版本管理（CFG-02）— Claude Code 日志

- 分支：`dev/v0.7.0`，基线 `74cbe137`，等于远端最新。日期为 CST，2026-11-29。
- 基线工作区：只有上一批未提交的文档站日志 `docs/agent-logs/2026-11/2026-11-26/`，保留不动。
- 依据：
  - Roadmap CFG-02：一个版本来源、构建标识、向用户展示组件版本，减少各包、CLI、Web／App 和发布产物之间的重复维护；
  - 用户本批的任务；
  - 本批进行中用户补充：以后不再发布到 PyPI，相关代码可按需删除。
- 范围：
  - 只做 CFG-02；RUN-22（插件、Provider、配置 schema、运行时协议的兼容检查）不在本批；
  - 版本值沿用现有约定：开发期间保持上一个发布版本，发布准备时才改，所以仍是 0.6.9，不提前标记 v0.7.0；
  - 改动留在工作区，不暂存、不提交。

## 0. 文档站收尾（AlphaAvatar-docs）

- **`349fb69`：** 改正 README 中"Deploy Hook 请求会取消旧部署"的说法，改为实测结果：
  - Actions 取消的是运行，不是 Vercel 上已经请求的构建；
  - 本项目的构建按请求顺序逐个进行、逐个上线；
  - 排队中的请求，其 Publish 运行可能在前一个请求的部署上以 `Served` 结束；
  - 是哪次请求的部署，只有 Vercel 的部署记录能说明，而 Publish 刻意不持有 Vercel 凭据。
- **未改动：** 保留已验收的 `Served` 方案，不向 Actions 增加 Vercel token。
- **线上验证：** 推送后的 Publish 运行 46191917316 成功，线上 `build.json` 的 `site` 为 `349fb69`。
- **阶段状态：** 实现与现有部署验收已完成，主仓正常更新触发的链路待验。

## 1. 现状（基线 `74cbe137`）

- **各包版本：** 16 个包各有一份 `version.py`，值都是 `0.6.9`。hatch 的动态版本从包内这份文件读取，sdist 会把它打包进去。
- **依赖与锁文件：**
  - 包之间的依赖都没有版本约束；
  - `uv.lock` 只把工作区成员记为可编辑源码，不记它们的版本。
- **谁在读写版本：**
  - **改版本只能靠手工或 `release.sh`：** `scripts/maintenance/release.sh` 会把命令行给的版本写进 16 个文件，再逐包构建并上传 PyPI。
  - **`make release` 不核对版本：** 它只推送 tag，不看 tag 与包版本是否一致。
  - **Linux 安装包读的是 Host 的版本：**
    - `packaging/linux/build.sh` 读 Host 的 `version.py`；
    - 发布构建时只核对 tag 是否等于 Host 版本，其他 15 个包不核对。
  - **PyPI 发布流程的核对：** `.github/workflows/publish-pypi.yml` 用内嵌的 Python 只核对所选那一个包。
  - **`check_workspace.py` 不比较各包：** 只检查每份 `version.py` 有且只有一个合法的 `__version__`，不比较各包是否一致。
- **展示：**
  - `alphaavatar --version` 输出 `AlphaAvatar 0.6.9`。这一行被精确比对：`install.sh` 会比对，用户已安装的 Host 在 `upgrade` 时也会比对目标构建的输出。
  - Doctor 的 `packages.alphaavatar` 检查展示 AlphaAvatar 各包是否来自同一版本，混用时给出警告。
  - 插件把各自的 `__version__` 作为组件版本注册；Host 的版本用于日志横幅和 LiveKit 注册。
- **构建信息：**
  - Linux 安装包的 `share/alphaavatar/manifest.json` 记录以下字段：
    - `id`：`版本-提交前 12 位`，有未提交改动的构建再加 `-dirty.<UTC 时间>`；
    - `version`、`commit`、`release`（发布 tag）、`packages`（每个包的版本）、`uv_lock_sha256`。
  - `catalog.json` 列出每个 wheel 及其 SHA-256，`SHA256SUMS` 覆盖发布的每个文件。
  - 发布时 manifest 也放在压缩包旁边，供 `upgrade` 在下载前读取。
- **已有的兼容版本：** 都与发布版本无关。
  - Host 进程间通信 `IPC_VERSION = 2`；
  - setup 计划和 catalog 的 `FORMAT = 1`；
  - Memory SQLite 的 `SCHEMA_VERSION = 3`；
  - `docs/manifest.yaml` 的 `schema: 2`。

## 2. 方案

- **唯一来源：** 仓库根目录的 `VERSION`，内容是一行 `X.Y.Z`，表示一个 `vX.Y.Z` 标签所发布的系统版本。
  - 选纯文本文件，是为了让 shell（`build.sh`、Makefile）、Python 和以后的 Web／App 都能直接读取。
  - 格式只允许 `X.Y.Z`：`upgrade --version`、`install.sh --version` 和发布标签都只接受这种形式。
- **各包的副本：** 每个包的版本文件里的 `__version__` 都是 `VERSION` 的副本，由工具写入，不再手工维护。
  - 副本必须留在包内：sdist 里没有仓库根目录，hatch 若从包外读版本，sdist 就无法单独构建。
  - 组件版本目前与系统版本同步（lockstep）。各组件独立版本和兼容检查属于 RUN-22。
- **派生关系：**
  - `alphaavatar --version` 读 Host 的副本；
  - `build.sh` 读 `VERSION`；
  - manifest 的 `version` 来自 `VERSION`；
  - 发布标签必须是 `v` + `VERSION`。
- **构建标识：** 沿用 manifest 的 `id`。
  - 新增 `archive`：基础包压缩文件的文件名，便于从一次安装追溯到具体的发布产物；
  - `build.sh` 核对它构建出的每个 AlphaAvatar wheel、以及基础包里的每个 AlphaAvatar 包，版本都等于 `VERSION`；
  - Doctor 的 `packages.alphaavatar` 给出当前运行的构建 ID 和发布标签。
- **`--version` 不变：** 仍只输出一行 `AlphaAvatar X.Y.Z`。用户已安装的 Host 在 `upgrade` 时会逐字比对目标构建的这一行，多加任何内容都会让从 0.6.9 升级失败。
- **不再发布 PyPI**（用户本批补充）：删除 PyPI 发布流程和 `release.sh`；它们各自读写版本，是要消除的重复维护。

## 3. 改动

- **新增 `VERSION`（`0.6.9`）和 `scripts/maintenance/version.py`：** 只用标准库，有三个命令：
  - `check [--tag vX.Y.Z]`：逐个指出不一致的副本、格式不对的 `VERSION` 和不符的 tag，退出码 1；
  - `sync`：只改写每个版本文件中的 `__version__` 那一行；
  - `set X.Y.Z`：先写 `VERSION`，再同步每份副本。
  - 按字节读取 `VERSION`，所以 CRLF 会被拒绝。shell 读取时会保留 `\r`，构建 ID 会因此损坏。
  - 任何一份副本无法写入时，`sync` 和 `set` 都什么也不写，不会留下 `VERSION` 和部分副本已改、其余未改的状态。
- **`scripts/quality/check_workspace.py`：**
  - 去掉对各包 `__version__` 的解析，交给新工具，只保留一处规则；
  - `VERSION` 和工具本身改动时，必须触发安装包构建，所以 `.github/workflows/linux-package.yml` 的推送路径也加上了它们。
- **`.github/workflows/quality.yml`：** 每次推送运行 `version.py check`；由 release 调用时（tag）加 `--tag`。
- **`packaging/linux/build.sh`：**
  - 改读 `VERSION`；
  - Python 就绪后立即运行检查（发布时带 tag），取代原来只比对 Host 的那一行；
  - manifest 增加 `archive`；
  - 断言构建出的 wheel 数量等于成员数，且各 wheel 和基础包里的 AlphaAvatar 包版本都等于 `VERSION`。
- **`Makefile`：**
  - `VERSION` 读自文件；
  - `check-release` 先运行 `version.py check --tag`；
  - 删除 `dry-run`（依赖 `release.sh`）、TestPyPI 目标、`TYPE` 和 PyPI 说明；
  - 去掉不再使用的 `PYTHON`。
- **Doctor：** `doctor.py` 新增 `_build()`，用 `Installation.running()` 读取当前运行的安装包的 manifest，`packages.alphaavatar` 的通过、警告、失败三种结果都附上构建 ID 和发布标签；读不到 manifest 时什么也不加。
  - 最初只在通过时附上。端到端运行时发现：只装了基础包时，Doctor 报的是失败，而用户排查问题时恰恰最需要构建 ID，于是改为三种结果都附上。
- **删除：** `.github/workflows/publish-pypi.yml`、`scripts/maintenance/release.sh`，以及只含旧 PyPI 发布目标的备份 `Makefile.bak`。
- **维护说明：**
  - `CONTRIBUTING(-zh).md` 新增"Versions／版本"一节：来源、派生、各种版本号的含义、命令；发布流程去掉 PyPI，改为 `version.py set` → 准备说明 → `make release`；构建一节写明 wheel 由 sdist 单独构建；
  - `AGENTS(-zh).md` §20 用版本来源和"不发布到 PyPI"取代两条 PyPI 说明，§21 增加"版本、构建标识或发布"的路线；
  - 5 个插件的中英 README（memory、persona、router、deepresearch、rag）把 `pip install` 改为 `alphaavatar setup` 和源码 `uv sync` 两种安装方式。
- **测试：**
  - `avatar-host/tests/test_release_version.py`：15 项，覆盖真实仓库一致、副本不一致、只改一行、`set`、非法版本、单行与 CRLF、tag、无法写入的副本、命令的退出码与输出；
  - `avatar-host/tests/doctor/test_packages.py`：5 项，覆盖安装包外、发布构建、提交构建、manifest 读不出，以及包来自多个版本时的警告也带构建 ID。

## 4. 验证

| 项 | 结果 |
| --- | --- |
| 版本检查、`check_workspace.py`、`uv lock --check` | 通过：0.6.9，16 个包一致；锁文件不变 |
| ruff check、ruff format --check、`git diff --check`、pre-commit（改动文件） | 通过；hook 没有改动文件 |
| `check_docs.py` | 99 份文档，0 个问题 |
| 新增测试 | 20 项通过 |
| 变异测试 | 以下五处改坏后都有测试失败：只看"有一个版本"不比较值、`sync` 重写整个文件、按文本读 `VERSION`（放过 CRLF）、Doctor 不带构建标识（按最终代码重跑：3 项失败）、`set` 不先确认每份副本可写 |
| 独立构建（uv 0.10.0，按 CI：`--no-sources`、锁文件的构建约束） | 16 个 wheel、16 个 sdist。每个 sdist 解压到仓库外的空目录后单独构建 wheel，16 个都成功，与工作区构建的文件一致；所有 wheel 的 `METADATA` 和 sdist 的 `PKG-INFO` 版本都是 0.6.9；48 个文件 `twine check` 全部通过 |
| 改版本 | 在仓库的本地 clone 中运行 `set 0.7.0`：只改 `VERSION` 和 16 份副本；`check`、`check --tag v0.7.0` 通过，`--tag v0.6.9` 失败；`uv lock --check` 通过；构建出 `alpha_avatar_host-0.7.0`，`METADATA` 为 0.7.0 |
| `build.sh` 拒绝不一致 | 在 clone 中把 memory 的副本改成 0.6.8，或用标签 `v0.7.0` 发布：都在 Python 就绪后、构建开始前失败，并指出原因 |
| `make check-release` | 在 `dev/v0.7.0` 上：版本检查通过（`v0.6.9`），停在"必须在 main 上"；命令行传 `VERSION=0.7.0` 时，版本检查失败 |
| 完整的发布模式构建 | 成功，约 65 秒；manifest 和 `SHA256SUMS` 正确（见下） |
| 安装后的 Doctor | `packages.alphaavatar` 附上了这次构建的 ID 和标签（见下） |
| 离线全量测试（`PYTHONDONTWRITEBYTECODE=1 ALPHAAVATAR_MODEL_OFFLINE=1`） | 1238 项通过，422 s。它在 Doctor 最后一次修改（三种结果都带构建 ID）之前运行，之后重跑 `avatar-host/tests/doctor`、`avatar-host/tests/cli` 和新增测试，221 项通过 |

**完整构建与安装（在本地 clone 中进行，不动工作区）：**

- **构建：** 在 clone 中打标签 `v0.6.9`，运行 `build.sh --release v0.6.9 --max-glibc 2.32`（本机不是 manylinux）。
  - 包括新的 wheel 版本断言和 `--version` 冒烟检查，全部通过；`SHA256SUMS` 校验通过。
  - manifest：`id` 为 `0.6.9-8bb445b33614`，`commit` 是 clone 的 HEAD，`release` 为 `v0.6.9`，`archive` 为 `alphaavatar-0.6.9-linux-x86_64.tar.gz`，与实际文件名一致；三个基础包都是 0.6.9。
  - 压缩包里的 manifest 与旁边发布的那份逐字节相同。
- **安装后的 Doctor：** 用最新改动重新构建，再用 `install.sh --file` 装进临时前缀（独立的 `HOME` 和 `ALPHAAVATAR_HOME`）。
  - `alphaavatar --version` 仍是 `AlphaAvatar 0.6.9`。
  - `doctor --no-metrics` 的 `packages.alphaavatar` 为 `FAIL`，摘要是 `The Host's requirements are not all installed; build 0.6.9-35c8f105877b (v0.6.9)`。失败是因为基础包未运行 setup，属于预期；构建 ID 与 clone 的 HEAD 一致。

## 5. 取舍与遗留

- **`--version` 保持一行：** 构建标识放在 Doctor 和 manifest 中展示，原因见 §2。
- **开发构建仍用上一个发布版本：** 这是现有约定，靠构建 ID（提交）区分。是否改用 `0.7.0.devN` 这类开发版本号，需要另行决定。
- **wheel 和 sdist 不记录源码提交：** 它们只随 Linux 安装包和 GitHub Release 发布，由 manifest、catalog 的 SHA-256 和 `SHA256SUMS` 追溯到提交。
- **PyPI 上已有的旧版本保持原样。** 仓库里的 `PYPI_API_TOKEN`、`TEST_PYPI_API_TOKEN` 两个 secret 已不再使用，是否删除由用户决定，我没有动。
- **用户 review 并推送本批后：** 跟进文档站最后一项验收，即主仓推送 → Actions → Hook → 构建 → 上线 → 部署检查。这批说明会改到 `CONTRIBUTING`、`AGENTS` 和插件 README，都在 Docs site 工作流的触发路径内。
