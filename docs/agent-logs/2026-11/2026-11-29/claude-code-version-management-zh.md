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
  - 2026-11-29 补记：用户推送本批（`a674cad6`）后，这条链路验收通过（[文档站日志](../2026-11-26/claude-code-docs-site-zh.md) §4"主仓推送"），第三批文档自动发布完成。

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
- **PyPI 上已有的旧版本保持原样。** 仓库里的 `PYPI_API_TOKEN`、`TEST_PYPI_API_TOKEN` 两个 secret 已不再使用；第二轮的处理见 §6。
- **用户 review 并推送本批后：** 跟进文档站最后一项验收，即主仓推送 → Actions → Hook → 构建 → 上线 → 部署检查。这批说明会改到 `CONTRIBUTING`、`AGENTS` 和插件 README，都在 Docs site 工作流的触发路径内。已通过，见 §0。

## 6. 第二轮：review 修复与 pre-commit 钩子（基于 `a674cad6`）

用户已提交第一轮（`a674cad6`）。本轮的改动留在工作区，供用户 review。

### 6.1 P2：`set`／`sync` 写入前的检查不完整

- **问题：** 写入前只用正则确认每份副本有一行 `__version__ = "…"`，AST 检查要到逐个写入时才做。review 复现了两种情况：
  - 排在后面的版本文件有语法错误：`set` 先改了 `VERSION` 和前面的包，然后才失败，留下混合版本；
  - 文件里同时有双引号和单引号两次赋值：`set` 只改双引号那一行，返回成功，留下旧赋值，之后 `check` 仍失败。
- **修复（`scripts/maintenance/version.py`）：**
  - `_copy` 读取一份副本，算出替换后的文本，再用 AST 检查：解析原文和替换结果，要求文件恰有一行 `sync` 所写的形式，且替换后 `__version__` 只被赋值一次、值就是目标版本；
  - `_plan` 对所有副本做完这些检查、算好全部新文本，`sync` 和 `set` 才开始写入。`set` 也先排好计划，再写 `VERSION`；
  - `check` 用同一套规则：形式不对、`set` 无法写入的副本，即使值相同也会报出来，发布前就能发现。
- **只保留必要的条件：** 起初我还单独加了一条"AST 中只赋值一次"。变异测试表明，"替换结果恰好只赋值一次、值就是目标版本"已经推出了这一条，所以删掉。剩下的两个条件，各有测试在改坏后失败。
- **测试（`avatar-host/tests/test_release_version.py`，共 20 项）：**
  - `test_nothing_is_written_unless_every_copy_can_be`：坏的副本都放在排序靠后的包里，包括单引号、两次赋值、版本行在字符串里、语法错误、没有 `__version__` 五种。`sync` 和 `set` 都要失败，整个目录的文件逐字节不变，`check` 也要指出这份副本；
  - `test_the_check_names_a_copy_only_its_form_keeps_set_from_writing`：单引号副本的值与 `VERSION` 相同时，`check` 仍要报出；
  - 原来的 `test_a_copy_sync_cannot_write_is_said_not_rewritten` 已并入上面两项。

### 6.2 pre-commit 钩子

- **`.pre-commit-config.yaml` 新增 `sync-version`：**
  - 提交改动了 `VERSION`、某个 `version.py` 或任一 `pyproject.toml` 时，运行 `version.py sync`；
  - 写入了副本时，pre-commit 让这次提交停下，用户把写入的文件加进暂存区后再提交。
- **运行环境：** `language: python`，即配置里 `default_language_version` 指定的 Python 3.13。
  - 不用 `uv run`：CONTRIBUTING 让 pre-commit 装在 `.venv-quality` 下，钩子里 `uv run` 找的却是 `.venv`；
  - 也不用 `python3`：系统 Python 可能低于 3.11，没有 `tomllib`。
- **文档：** 中英 CONTRIBUTING 的"版本"一节写明了钩子，以及新的写入前检查。

### 6.3 Roadmap（中英两版）

- **CFG-02：** planned → in-progress。说明写清 Python 包、CLI 和 Linux 安装包已统一（`VERSION`、`version.py`、manifest 和 Doctor），Web／App 的版本尚未开始（WEB-09、APP-01）。整项仍包括 Web／App，所以不标为 done。
- **DOC-02：** in-progress → done（2026-11）。文档站的 Roadmap 页面由中英两版路线图生成，每次推送后重新发布。
- **DOC-01：** 仍是 in-progress。说明补上文档站已上线的部分（清单中的公开文档，中英两种语言，v0.7.0 取自 `dev/v0.7.0`），AlphaAvatar-web 和基于新 UI 的更新仍未开始。
- **顺带发现（未改）：** `README-zh.md` 的 Roadmap 徽章链接的是英文版 `docs/ROADMAP.md`。中文 Roadmap 的 DOC-02 说明按现状写成"链接到英文版"。

### 6.4 验证

| 项 | 结果 |
| --- | --- |
| 改动前的工具（`a674cad6`） | 新增的 6 项全部失败，其中包括 review 复现的两种情况 |
| 变异测试：去掉"恰有一行 `sync` 所写形式" | 1 项失败（单引号副本的 `check`） |
| 变异测试：去掉替换结果检查 | 2 项失败（两次赋值、版本行在字符串里） |
| 本地 clone 中的真实仓库（叠加本轮改动） | 在排最后的 `avatar-rtc` 版本文件末尾加语法错误，或加一行单引号赋值，`set 0.7.1` 都以 1 退出，除这份文件外没有文件改动；后一种情况 `check` 也以 1 退出 |
| 钩子（clone 中，用 `.venv-quality` 的 pre-commit 安装） | 只提交 `VERSION`（0.7.0）：钩子写入 16 份副本，提交停下；`git add -u` 后再提交成功，共 17 个文件；`check` 通过 |
| 本仓库检查 | 版本检查（0.6.9，16 个包一致）、`sync` 无改动、`check_workspace`、`uv lock --check`、ruff（802 个文件）、`git diff --check`、`check_docs`（99 份文档，0 个问题）、`pre-commit validate-config` 均通过 |
| 测试与钩子 | 版本工具和 Doctor 包检查测试 25 项通过；对改动文件运行 pre-commit，全部通过（含新钩子） |
| `a674cad6` 的 CI | Quality（build、lint、install）、Linux package、Docs site 均成功 |

### 6.5 其他事项

- **文档站第三项验收：** 通过，见 §0 和文档站日志。本机 Vercel CLI 已登出。
- **PyPI secret：** review 建议清理。`dev/v0.7.0` 上已没有工作流引用它们；`main` 上的 `publish-pypi.yml` 仍引用，但只能手动触发。我删除这两个 secret 的操作被权限拦下，留给用户处理。PyPI 上的 token 本身仍然有效，需要在 PyPI 账户中撤销。
- **开发版本：** 继续沿用现有约定。

## 7. 第三轮：review 修复（基于 `9d38ea74`）

用户已提交第二轮（`9d38ea74`）。本轮的改动留在工作区，供用户 review。

### 7.1 Roadmap 的新链接让文档站构建失败

- **问题：** 第二轮在中英 DOC-01 的说明里链接了 `https://docs.alphaavatar.io`。根地址按语言 307 跳转，而文档站要求站内链接直接返回 200，所以 Vercel 构建失败，线上仍停在 `a674cad6`。`9d38ea74` 的 Docs site 运行 46249447880 一直停在"等待线上提供"这一步。
- **原因：** 第二轮我只跑了本仓库的 `check_docs.py`。它不做文档站导出后的地址检查，我也没有在本地构建文档站。
- **修复：** 链接改为 `https://docs.alphaavatar.io/en/v0.7.0` 和 `https://docs.alphaavatar.io/zh-CN/v0.7.0`。
- **验证：** 用 `ALPHAAVATAR_SOURCE` 指向本地 clone，在 AlphaAvatar-docs 中运行 `pnpm build`：
  - 在 `9d38ea74` 上以 1 退出，报错与 Vercel 一致：`/ leads to /en/v0.7.0 by 307, and 2 file(s) name it`；
  - 叠加本轮改动并在 clone 中提交后通过：74 项测试，`check-export` 检查 774 个地址。
- **以后：** 改到会发布的文档时，交付前都在本地构建一次文档站，链接到文档站的改动尤其如此。

### 7.2 版本赋值校验漏掉的其他形式

- **review 复现：** 标准版本行后再加一行 `__version__: str = "0.6.8"` 或 `__version__ += ".post1"`，`set 0.7.0` 和随后的 `check` 都成功，实际运行版本却是 `0.6.8` 或 `0.7.0.post1`。原因是 `_held` 只统计 `ast.Assign`。
- **我另外发现的同类漏洞：** Hatchling 默认从版本文件中第一处匹配 `(?i)^(__version__|VERSION) *= *(['"])v?(.+?)\2` 的地方读包版本，见 hatchling 1.32.4 `version/core.py`。如果 `__version__` 那一行前面有一行 `VERSION = "0.6.8"`：
  - 旧工具的 `set 0.7.0` 和 `check` 都成功，运行时版本是 0.7.0；
  - 构建出的 wheel 却是 `alpha_avatar_rtc-0.6.8`。
- **修复（`scripts/maintenance/version.py`）：** 一份副本只有同时满足以下三条才可写入，写入前对全部副本逐一检查：
  - 代码中只出现一次 `__version__` 这个名字（`_named`，用 tokenize 统计）。带注解、增量、解包、import、写在代码块里的赋值，以及对它的读取，都会让次数超过一次；
  - Hatchling 默认模式的第一处匹配（`HATCH`，与 hatchling 的 `DEFAULT_PATTERN` 逐字相同）就是那一行 `__version__ = "…"`；
  - 替换结果中 `__version__` 只被赋值一次，值就是目标版本（上一轮已有）。
- **删掉的条件：** 上一轮的"恰有一行 `__version__ = "…"`"现在已被前两条推出，所以删掉。
- **局限：** 这是静态检查，`globals()`、`setattr`、`exec` 这类动态赋值查不到。
- **测试（共 23 项）：** `UNWRITABLE` 新增三种情况：带注解、增量、另一行版本在前。原来的"版本行在字符串里"改成 `__version__ = ("0.6.8")`，让它只被替换结果检查拦下。
- **文档：** 中英 CONTRIBUTING 的"版本"一节写明了完整的形式要求。

### 7.3 验证

| 项 | 结果 |
| --- | --- |
| 改动前的工具（`9d38ea74`） | 带注解、增量、另一行版本在前三种情况都报 `DID NOT RAISE`，即旧工具照样写入；其余失败只是错误信息的措辞变了 |
| 变异测试：不要求只出现一次 `__version__` | 2 项失败（带注解、增量） |
| 变异测试：不要求 Hatchling 读的就是这一行 | 1 项失败（另一行版本在前） |
| 变异测试：去掉替换结果检查 | 1 项失败（版本行在字符串里） |
| 真实仓库（`9d38ea74` 的 clone，改 `avatar-rtc` 的版本文件） | 旧工具：三种情况下 `set 0.7.0` 和 `check` 都以 0 退出，运行版本分别为 0.6.8、0.7.0.post1、0.7.0，第三种的 wheel 为 0.6.8。新工具：三种情况都以 1 退出，其他文件都没被改动 |
| 本仓库检查 | 版本检查、`sync` 无改动、`check_workspace`、`uv lock --check`、ruff、`git diff --check`、`check_docs`（99 份文档，0 个问题）均通过；版本工具与 Doctor 包检查测试 28 项通过；对改动文件运行 pre-commit，全部通过 |
| 文档站本地构建（本轮全部改动） | 见 §7.1 |

## 8. 第四轮：review 修复（基于 `cfe6f8e4`）

用户已提交第三轮（`cfe6f8e4`），其文档站构建成功，线上内容快照已更新到 `cfe6f8e4`。本轮的改动留在工作区，供用户 review。

### 8.1 版本行不一定是真正的赋值

- **review 复现：** 文件先在字符串里写一行示例 `__version__ = "0.6.8"`，再写真正的 `__version__ = "0.6.9"`。`VERSION` 为 0.6.9 时，`check` 通过，运行时版本是 0.6.9，Hatchling 1.32.4 构建出的 wheel 却是 0.6.8。
  - 原因：两个正则都先匹配到字符串里的示例行，而 tokenize 只统计真正的代码。
- **§7.2 的判断是错的：** 第三轮我认为"恰有一行 `__version__ = "…"`"已被其他条件推出，于是删掉了它，review 指出的正是删掉后放过的情况。我当时只考虑了 `set`、`sync` 写出的结果，没有考虑 `check` 按文件现状判断，而 Hatchling 读的是现在的文件。
- **只恢复这一条还不够：** 如果示例行在前，真正的赋值写成 `__version__ = ("0.6.9")`，正则只匹配到示例这一行，唯一性条件照样成立，`check` 仍会通过，wheel 仍是 0.6.8。
- **修复（`scripts/maintenance/version.py`）：** 用 `_assignments` 取得真正的赋值语句（原来的 `_held` 只取值），可写入的条件改为同时满足：
  - 代码中只出现一次 `__version__`，且这一次就是顶层的普通赋值；
  - 文件中恰有一行 `__version__ = "…"`（按 review 建议恢复）；
  - 这一行就是那条赋值语句所在的行（新增）；
  - Hatchling 默认模式的第一处匹配就是这一行。

  满足这四条时，运行时版本、包元数据和 `sync` 写入的都是同一行，所以"替换结果检查"可以由它们推出，已删除。这次删除有两方面的依据：
  - 这个推论对 `check` 读到的文件现状同样成立；
  - 每个保留下来的条件，都有测试在它被去掉时失败。
- **顺带：** 先用 AST 解析、再用 tokenize 统计，这样语法错误报为 `SyntaxError`，而不是 tokenize 自己的错误。
- **测试（共 27 项）：**
  - `UNWRITABLE` 新增"示例在前"（review 的例子）、"示例在后"；原"版本行在字符串里"改名为"字符串里的版本行是唯一一行"；
  - 原来的单引号检查测试改为参数化的 `test_the_check_names_a_copy_in_another_form_though_it_runs_as_version`，覆盖三种运行版本等于 `VERSION` 但形式不对的副本：单引号、示例在前、字符串里的版本行是唯一一行。
- **文档：** 中英 CONTRIBUTING 写明这一行必须是真正的语句，而不是字符串里的示例。第三轮留下的一行过长的英文段落已重新换行。

### 8.2 验证

| 项 | 结果 |
| --- | --- |
| 改动前的工具（`cfe6f8e4`） | 4 项失败：示例在前（`sync`／`set` 和 `check` 两处）、示例在后、字符串里的版本行是唯一一行（`check`） |
| 变异测试：允许多次出现 `__version__` | 2 项失败（带注解、增量） |
| 变异测试：允许多行 `__version__ = "…"` | 1 项失败（示例在后） |
| 变异测试：不要求这一行就是赋值（即只恢复唯一性） | 2 项失败（字符串里的版本行是唯一一行，两处） |
| 变异测试：不要求 Hatchling 读的就是这一行 | 1 项失败（另一行版本在前） |
| 真实仓库（`cfe6f8e4` 的 clone，改 `avatar-rtc` 的版本文件，用 uv 0.10.0 构建 wheel） | 示例在前：运行时 0.6.9，wheel 0.6.8；`cfe6f8e4` 的 `check` 以 0 退出，只恢复唯一性和新工具都以 1 退出。字符串里的版本行是唯一一行：运行时 0.6.9，wheel 0.6.8；`cfe6f8e4` 和只恢复唯一性的 `check` 都以 0 退出，只有新工具以 1 退出 |
| 本仓库检查 | 版本检查、`sync` 无改动、`check_workspace`、`uv lock --check`、ruff、`git diff --check`、`check_docs`（99 份文档，0 个问题）均通过；版本工具与 Doctor 包检查测试 32 项通过；对改动文件运行 pre-commit，全部通过 |
| 文档站本地构建（本轮全部改动，在 clone 中提交） | 通过：74 项测试，`check-export` 检查 774 个地址 |

## 9. 收尾

- 第四轮由用户提交为 `ba087560`，review 通过；远端 CI 全绿（Quality、Linux package、Docs site）。
- 统一版本管理（CFG-02）的后端部分到此收尾：Python 包、CLI、Linux 安装包和发布流程都以根目录 `VERSION` 为唯一来源，由 `scripts/maintenance/version.py` 同步和检查。
- Web／App 的版本展示随 App 开发进行（WEB-09、APP-01），Roadmap 中 CFG-02 仍为 in-progress。
