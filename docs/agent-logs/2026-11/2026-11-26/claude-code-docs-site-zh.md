# 文档站 docs.alphaavatar.io 与自动发布 — Claude Code 日志

- 仓库：
  - 网站代码在 `AlphaAvatar/AlphaAvatar-docs` 的 `main`：Next.js 16 静态导出，由 Vercel 构建。
  - v0.7.0 的文档内容来自本仓库 `dev/v0.7.0`。
  - 日期为 CST，2026-11-26 至 2026-11-29。
- 依据：
  - Roadmap DOC-01（文档组织）、DOC-02（Roadmap 页面）；
  - 设计来源是 Figma 的 Docs 页；
  - 用户分批下达任务，每批经用户和 review 审核后才进入下一批。
- 范围与方式：
  - 本仓库的改动由用户提交；
  - 文档站的改动按用户要求直接提交到 `main`，并在生产环境验证，不用 Preview；
  - 第三批只做文档自动发布，不涉及 App、Host 或版本发布。

## 1. 架构与约定

- **版本：**
  - 只在 `site.config.ts` 的 `versions` 中配置，可以是标签或分支，不为每个版本开网站分支；
  - 第一个版本 `v0.7.0` 读 `dev/v0.7.0`；`main` 和 `v0.6.9` 没有 `docs/manifest.yaml`，不能发布。
- **固定一个提交：** 每次构建把每个 ref 固定到一个提交（`pnpm sources`，快照放在 `.cache/snapshots/<sha>`）。HTML、Markdown、搜索、Roadmap、`llms.txt`、sitemap 和 `build.json` 都读这一个提交。
- **发布哪些文档：** 由 `docs/manifest.yaml`（schema 2）决定，包括四个 section、嵌套 group，文档以 `group` 归属。
- **本仓库的检查：** `scripts/docs/check_docs.py` 校验以下几项：
  - 清单是否完整；
  - 链接与锚点；
  - 中英文档的对应和标题一致；
  - Roadmap 时间线与 release notes 的日期是否一致；
  - 终端代码块与录制面板是否一致。
- **网站侧规则：** 网站如何读这些文档，写在 AlphaAvatar-docs 的 README，本仓库不重复。

## 2. 各轮提交

| 日期 | 本仓库 | AlphaAvatar-docs | 内容 |
| --- | --- | --- | --- |
| 11-26 | — | `1583031`、`09bc705` | 第一批：外壳、文章页、首页、section 与 release 索引、搜索、版本和语言菜单、回退提示、404；review 修复跨语言链接、搜索摘要、导航 id |
| 11-27 | `95fab6d2` | `5d582bf` | 新首页和 overview 页；Roadmap 时间线与 Mermaid；所有公开文档补齐中英两版 |
| 11-27 | `92a0171d` | `973d56b` | manifest schema 2：四个 section 各有自己的导航树；Roadmap 卡片、筛选和详情；CLI 页由 `docs/cli/cli-output.json` 生成 |
| 11-27 | `51e81aeb` | `9d52dc4` | 三种代码块（```` ```terminal NAME ```` 显示录制面板）；临时重定向；根 README 不再发布 |
| 11-27 | `67d08ad0` | `8bb6641` | 未知语言按纯文本显示；复制失败时说明剩下怎么做；Doctor 录制重做 |
| 11-28 | — | `1d56081`、`49cc5c4` | HTML 文档有自己的地址；`pnpm check:export` 按主机的实际规则检查；页面地址与主机提供的地址一致；Roadmap 先显示视图 |
| 11-28 | — | `9f5ccdd`、`fbac832` | Roadmap 视图打开慢时提供重载或完整内容；报告离站的重定向；bypass secret 只发给被检查的部署 |
| 11-28 至 11-29 | `74cbe137` | `6dde275` … `b8e34a4` | 第三批：自动发布（§3） |

## 3. 自动发布（第三批）

### 3.1 流程

**触发：** 本仓库的 `.github/workflows/docs-site.yml` 在两种情况下运行：
- `dev/v0.7.0` 上 `docs/**`、任何 Markdown／HTML／图片有改动（`docs/agent-logs/**` 除外）；
- 手动运行。

它调用 AlphaAvatar-docs 的 `publish.yml@main`，只传 secret `DOCS_DEPLOY_HOOK_URL`。

**Publish 的四步：**
1. 在推送的提交上运行 `check_docs.py`，有问题就停。
2. 读线上 `build.json` 记下当前部署，最多读 3 次，读不到就不发请求。然后 POST Deploy Hook，记录 Vercel 接受的任务；任务被接受不等于已部署。
3. 等待线上换成另一个部署，且包含 `main` 及推送的提交或更新的提交：
   - 结果只记为"网站已提供目标内容"（`Served`），不声称是本次请求的构建；
   - 30 分钟后超时；
   - 期间 Vercel 报告的失败部署只作诊断，不当成本次结果。
4. 按线上部署的提交和部署 ID 重建 `out/`，对线上运行 `pnpm check:export`。

**其他入口：**
- 文档仓库推送 `main` 时，Vercel 自己构建，Publish 只等待和检查。
- 手动重试：在 AlphaAvatar-docs → Actions → Publish → Run workflow。

**构建本身：**
- `vercel.json` 的构建命令是 `sh scripts/vercel-build.sh`。Vercel 的镜像没有 pip，缺 PyYAML 时用 dnf 安装 `python3-pyyaml`。
- `pnpm build` 依次运行：sources → generate → test → typecheck → lint → next build → check:export。sources 这一步会对实际取到的快照运行它自带的 `check_docs.py`。
- 任何一步失败，旧站点保持不变。

**`build.json` 的字段：**
- `site`：网站提交；
- `deployment`：部署 ID，来自 `VERCEL_DEPLOYMENT_ID`；
- `versions`：每个版本的 ref、内容提交和提交时间。

### 3.2 review 修复

- **构建检查它实际取到的快照，而不只是部署后检查（`904374a`）：**
  - 检查时设置 `GIT_CEILING_DIRECTORIES`。否则 git 会看到 `.cache` 外层的文档仓库，"未列入清单"的检查会静默通过。
- **测试不依赖真实页面数量和生产 manifest 的顺序（`e554c36`、`888b281`）：**
  - 改用独立 fixture，按"相对一致版本新增的问题"判断。
- **相对路径的 `PYTHON` 按构建目录解析（`22e3a94`）。**
- **`checkout` 先 fetch 再切换：** 等待期间网站可能已在服务新推送的提交。
- **失败部署无法归属到某次构建：** GitHub 的记录只写提交，不写由谁触发，所以只报告，不判定。
- **线上已是目标 SHA 时不能直接判定成功（`37cf4e3`）：** 要求换成另一个部署。
- **请求前读取失败时不发请求，结果只记为 `Served`（`b8e34a4`）：** 另一个在途部署看起来与本次请求的部署一样，无法区分。

### 3.3 实测的平台行为

- **Vercel 的地址规则：**
  - 在 `vercel.json` 的重定向之前，先做斜杠规则：`/x` → 308 `/x/`；最后一段像文件名时，`/x.v/` → 308 `/x.v`。
  - 导出的 `X.html` 在 `/X` 提供，`.html` 地址本身返回 404。
- **构建排队：** 本项目一次只构建一个。
  - 两次 Git 推送相隔 12 秒，按推送顺序先后上线。
  - 两次 Hook 请求同样按请求顺序构建和上线。Vercel 没有取消先到的构建，这与其文档"同一 Hook 的旧部署会被取消"的说法不同。
  - 两种情况都没有出现旧构建覆盖新构建。
- **预览与部署地址：** 都受 Vercel 保护（302 到登录页）。预览的成败可以从 GitHub commit status 读到，日志读不到。
- **部署记录：**
  - Vercel 写到 GitHub 的部署记录在构建完成时才创建，只有部署 URL，没有部署 ID，也没有触发来源。
  - Vercel 自己的部署记录有 `meta.deployHookId`（登录 CLI 后可读），但没有 Hook 任务 ID。所以任务与部署的对应方式是："该 Hook 在任务被接受后创建的第一个部署"。
- **构建环境：** 构建时提供 `VERCEL_DEPLOYMENT_ID`，Next.js 不读这个变量。

## 4. 验证

- **每轮本地检查：**
  - 测试（最终 74 项）、typecheck、lint；
  - 完整构建 112 页，`check:export` 检查 774 个地址；
  - 本仓库 `check_docs.py`：99 份文档，0 个问题。
- **变异测试：** 以下每处改坏后都有测试失败：
  - 不 fetch；
  - 失败时提前结束等待；
  - 不解析 `PYTHON` 路径；
  - 不设 git 上限；
  - 吞掉检查失败；
  - 不要求换成新部署；
  - 请求前不重试；
  - 把读取失败当成"无部署"；
  - 把 `Served` 写成 `Deployed`。

真实链路：

| 项 | 结果 |
| --- | --- |
| Git 推送连续构建 | `e554c36`、`22e3a94` 相隔 12 秒推送，按顺序上线；Publish 运行 46145091820 被取消，46145108554 成功 |
| 失败路径 | 用隔离的 Preview 分支：对照分支构建成功；把一个 release 日期改得与 Roadmap 不一致后构建失败，生产不受影响；分支已删除 |
| Hook 与 secret | 用户授权 Vercel CLI 登录后，创建 Hook `docs-content`（分支 `main`）；URL 只经管道写入两个仓库的 `DOCS_DEPLOY_HOOK_URL`；本轮运行日志中 Hook URL 出现 0 次 |
| 手动重试 | 运行 46188284762：任务 `5gqgMBZgd7dbFg1Yis9q` → 部署 `dpl_9TD7J5HQMLj5xXKTcerhq17ayWc1`（由该 Hook 创建，READY 并上线）；网站 `b8e34a4`、内容 `74cbe137`；774 个地址通过 |
| 连续触发 | A（46188613616）：任务 `KSDULFSz0l1wKy8Ox1zj` → `dpl_ELzRQs8oRrWTZtqjFXgRgsMTdnEb`。B（46188657751）：任务 `PzMThQkRu2OJY6hsIODQ` → `dpl_4PDZarEn3ZXQX25mgAVW8jDx84Ux`。Actions 取消了 A 的运行，但 A 的构建继续；B 排队，A 上线后才构建；最终线上为 B。B 的运行在 A 的部署上线时就以 `Served` 结束；B 自己的部署上线后另行检查，774 个地址通过 |
| 跨仓调用 | 重跑本仓库运行 46141612243（第 2 次尝试）：任务 `1ClTEZ9EtDNpEnJxiXHj` → `dpl_FzCxuu1RnCvuNAE6dMmZLcRBP4ZZ`，上线并通过检查。单独记录，不算作推送验收 |
| 主仓推送（第 3 项） | 用户推送 `a674cad6` → 本仓库 Docs site 运行 46240172513 成功。Hook 任务 `VnwKaPxRb6hte7XOnqlJ` 于 07:55:43.118Z（UTC）被接受，请求前线上为 `dpl_7VizE41WYzEHs6dgxCLUbQuvHqxb`；此后由该 Hook 创建的第一个、也是唯一一个生产部署 `dpl_4sGcMFT3FoN2icZMEDCwbXgrfwg4` 创建于 07:55:43.939Z，07:57:09 READY 并上线。运行 07:57:26 以 `Served` 结束，部署检查通过线上 774 个地址；线上 `build.json` 的 `deployment` 即该部署，内容为 `a674cad6`。日志中 Hook URL 出现 0 次 |

## 5. 未完成

- **第 3 项验收（2026-11-29 通过）：** 见 §4 的"主仓推送"一行。三项验收全部通过，第三批文档自动发布完成。
- **待用户决定：** 是否给 Publish 一个 Vercel token，让它自己把请求和部署对应起来。代价是 Vercel token 不能设成只读。
- **本机 Vercel CLI 登录：** 第 3 项通过后已登出，本机不再保存 Vercel token。
- **Roadmap 说明（已改）：** 在 CFG-02 第二轮中更新，DOC-02 标为 done（2026-11），DOC-01 写明文档站已上线的部分，见[版本管理日志](../2026-11-29/claude-code-version-management-zh.md) §6。
