# v0.7.0 · 配置与版本、新 Web／App UI、安装配置启动引导、文档与 Roadmap、Demo 稳定性

- **发布**：in-development · 分支 `dev/v0.7.0`
- **摘要**：统一 CLI、Web 与 App 的配置和版本来源；在 Web 和 App 中落地新 UI 及安装、配置、启动引导；整理文档并在文档站提供本 Roadmap；让 Demo 稳定、可重复部署。
- **顺序**：统一配置与版本管理 → 设计／Web／App 新 UI → 安装、配置和启动引导 → 文档与 Roadmap → Demo 稳定性及体验验收。
- **验收路径**：打开 Web／App → 引导安装或连接 Host → 图形化配置并保存 → Doctor 诊断 → 启动和交互 → 查看状态、定位问题及完成更新。
- **未定**：App 在各平台首次以什么形式交付（APP-01）；是否提供 TUI 或 Agent 配置作为可选入口（APP-02）。
- **计划**：avatar-app 的批次、STT 补丁和工作顺序，最后统一进行一次完整的人工验收：[v0.7.0 交付计划](#pn-v070-plan)。

| ID | 事项 | 状态 | 优先级 | 日期 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `CFG-01` | **统一的配置体验** — 在已有的 bundle、profile 和 Host 配置服务上，统一 CLI、Web、App 的配置体验与文档。图形化入口复用现有的配置、校验和凭据逻辑，保留手动编辑配置文件的方式。 | in-progress | — | — | 共享的配置服务已经就绪：Host 的管理 API 基于版本号读取和保存 bundle 与 profile、选择默认 bundle、执行 `config check`、保存凭据且从不返回其值，CLI 和 App 共用（[host](../../cli/host-zh.md)）；App 的 Setup 页面以只读方式显示正在运行的配置。图形化编辑与保存属于 Batch 3（[计划](#pn-v070-plan)）。跟踪 O-37（`consolidation.item_ops` 在运行时不起作用）；修复方案未定 |
| `CFG-02` | **版本管理** — 统一系统版本号管理：明确的版本来源、构建标识和组件版本展示，减少各 Python 包、CLI、Web／App 及发布产物之间的重复维护。 | in-progress | — | — | Python 包、CLI 和 Linux 安装包：根目录 `VERSION`，由 `scripts/maintenance/version.py` 写入每个包并核对；构建标识见安装包 manifest 和 Doctor（[版本](../../../CONTRIBUTING-zh.md#版本)）。App 的版本也来自 `VERSION`，由同一个脚本写入 `avatar-app/package.json` 并核对。官网的版本展示在 WEB-09 接入官网时核对；那个仓库的状态不在此记录。相关：RUN-22 |
| `CFG-04` | **修复并更新 alphaavatar setup 引入的 hardcode 问题** — 配置结构、默认值、实现选择、模型选项、凭据、依赖和资源需求，由所属的配置模块、Agents 或插件声明；Setup 只保留通用的交互和编排；config check、Doctor、启动和升级读取同样的声明，保持一致。 | in-progress | — | — | Batch 3 的 Setup 单元 1（[日志](../../agent-logs/2026-12/2026-12-20/claude-code-batch3-zh.md) §18.13–§18.15）。已在源码中：schema 用标记声明 Setup 问什么、怎么问（设置选择哪个实现、开关、值的选项或自行输入、自有服务器、各段写入哪个 profile、部分读取的凭据），每个标记都按其字段校验，Host 的标记还核对它选择实现所用的入口点组；每个部分（包括会话传输）都从 `alphaavatar.<type>` 下已安装的实现中选择；语音的模型和音色属于各实现自己的设置；向量存储和凭据按类型和标记识别；先按 catalog 安装各部分，再按开启的能力的 runner 声明安装本机推理依赖包，setup 和升级相同，模型权重仍由 runner 准备；config check 的摘要和 Doctor 的服务清单读取同样的声明。尚未完成：本轮的复审，以及对应提交的 CI。Setup 的管理 API 和 App 的 Setup 页面不属于本事项，也尚未交付（Batch 3，[计划](#pn-v070-plan)） |
| `UI-01` | **基于新设计的产品 UI** — 基于新设计，统一 Web 和 App 的视觉规范与交互流程，覆盖首次使用、配置、连接、运行状态和故障诊断。 | in-progress | — | — | App 的共享组件以及 Batch 1、Batch 2 的页面按当时的设计实现：首次使用、Host 与连接、连接详情、设备与访问、远程访问、Host 窗口。Batch 2 阶段 5 已批准范围内的开发及代码审查完成：品牌视觉的材质与动效、减少透明度与减少动态效果（系统设置或 App 自己的设置）、每个控件的键盘焦点、无障碍与对比度的自动检查、紧凑页头，以及按最新设计实现的偏好设置、连接详情、共用布局、添加 Host、配对、邀请与审批、远程访问、访问首页与已配对设备、这台 Mac 的访问，只涉及 App 已有能力的展示和导航。这些设计需要的新权限、新数据或新增产品行为单独列出，等待决定，不属于其中。真实设备上的最终效果在最后的验收中核对。其余页面随各自的批次补齐（[计划](#pn-v070-plan)）。设计进度不在此记录 |
| `WEB-09` | **AlphaAvatar-web 新 UI** — 将新 UI 引入 AlphaAvatar-web，完善 Demo 的连接、语音／视频交互、状态展示和错误反馈。 | planned | — | — | 独立仓库；排在 Batch 4 之后（[计划](#pn-v070-plan)）：官网的设计页面与响应式布局、品牌样式、安装／文档／版本入口、新 Demo（avatar-app 的 Web 版本，共用其实现），以及新 Demo 就绪后迁移旧入口。相关：WEB-07 |
| `APP-01` | **avatar-app 新 UI 与首批平台** — 将新 UI 引入 `avatar-app`，明确 Web、桌面、iOS 的首批交付范围，以及各平台支持的本地 Host／远程 Host 连接方式。 | in-progress | — | — | 已实现（Batch 1、Batch 2）：`avatar-app`，用 TypeScript 和 React Native（Expo），覆盖 Web、iOS 和 macOS 桌面应用；版本来自 `VERSION`；经过真实 Host 测试的 Host 管理 API 客户端；已保存的 Host 与其秘密（保存在钥匙串中，Web 上加密保存在 IndexedDB 中）；按状态轴监督连接；通过邀请、扫码、链接或附近发现配对，Host 自己的 TLS 证书按公钥信任；设备与访问；从网络之外访问，经直连路线或由各设备自行允许的可选端到端加密中继（[hosts](../../app/hosts-zh.md)）。尚未完成：管理（Batch 3）与交互（Batch 4）页面，以及交付的 App。验收：每次改动都有自动化测试和 CI；真实设备与网络上的完整人工端到端验收尚未进行（App 第一批日志 §54.10、KD-63） |
| `APP-02` | **安装、配置和启动引导** — 在 App 中引导用户完成 Host 安装或连接、首次配置、凭据填写、Doctor、启动／停止和升级。优先完成图形化流程。 | in-progress | — | — | 已实现（Batch 2）：在 Host 所在电脑上经图形化首次授权连接，即 macOS 桌面应用的 Host 窗口（首台设备的请求、恢复、设备与访问、这台 Mac 的访问），之后在 App 中邀请、审批、管理设备。Batch 3：首次配置、凭据、Doctor、启动与停止、升级；Batch 4：交互（[计划](#pn-v070-plan)）。Host 侧：`alphaavatar host start` 在没有任何 Avatar 配置时运行管理服务；Doctor 以及 Avatar 的启动和停止都作为操作运行，提供进度、结果、取消和失败反馈（[host](../../cli/host-zh.md)）。Batch 3 于 2026-12-20 开始，先做这些操作的恢复与幂等：Host 在应答前记录每个操作，记录在重启后仍保留；一个请求 ID 对应一个调用者的一次请求，应答丢失时按它读回；App 在发送前先记下请求，之后只读回，除非 Host 的记录证明它从未被接受，否则不重发（[Batch 3 日志](../../agent-logs/2026-12/2026-12-20/claude-code-batch3-zh.md)）。尚未在真实服务上验证：通过管理服务启动的 Avatar 在真实 LiveKit 服务上的启动、会话和停止，以及用 Linux 安装包运行 `host start` 并与真实设备配对；人工验收尚未进行。TUI 和 Agent 配置作为可选入口评估 |
| `DOC-01` | **文档组织** — 整理 AlphaAvatar、AlphaAvatar-web 和 AlphaAvatar-docs 的文档，统一安装、配置、架构、开发和部署导航；按实际落地的新 UI 更新 README、截图和示例。 | in-progress | — | — | 文档组织和发布已经就绪：本仓库的[文档清单](../../manifest.yaml)和本路线图；AlphaAvatar-docs 的[文档站](https://docs.alphaavatar.io/zh-CN/v0.7.0)以中英两种语言发布清单中的公开文档，版本 v0.7.0 取自 `dev/v0.7.0`，每次推送后重新发布。内容随实际实现更新；AlphaAvatar-web 的文档和交付 UI 的截图随之补上 |
| `DOC-02` | **Roadmap 页面** — 在文档站建立独立的 Roadmap 页面，以仓库中的路线图（中英两版）为唯一维护来源，仓库保留清晰入口，统一展示规划、进行中和已完成的事项。 | done | — | 2026-11 | 文档站的 [Roadmap 页面](https://docs.alphaavatar.io/zh-CN/v0.7.0/roadmap/)由 `docs/ROADMAP/` 目录（总览和每个里程碑各一个文件，中英两版）生成，每次推送到 `dev/v0.7.0` 后重新发布；README 的 Roadmap 徽章链接到英文总览 |
| `VOI-03` | **有界并发的完整语音段转录** — 对完整的语音段有界并发地转录，并按原始语音顺序组装结果。 | implemented | — | — | Batch 2 与 Batch 3 之间的独立补丁（[计划](#pn-v070-plan)）：ChatGPT 编写了方案和初版生产代码；Claude 测试验证、补充回归测试、定位问题并修复（[日志](../../agent-logs/2026-12/2026-12-19/claude-code-stt-concurrency-zh.md)）。已实现：`openai_segment` 对同一音频源最多同时转录 `voice.stt.init_config.max_concurrent_requests` 个片段（默认 4），每个结果保留所属片段；Turn 的文本和模型输入保持说出的顺序；Doctor 测量多片段的输入，不把同时进行的请求相加（[doctor](../../cli/doctor-zh.md)）。通过 RTC 显示的用户字幕同样按说话顺序发出：转录仍然并发，字幕按顺序从 Core 读取，每条带有其语音的媒体时间（[RTC](../../../avatar-rtc/README-zh.md)）。代码审查已通过（2026-12-20）。已用真实服务自动验证（日志 §10–§12）：对真实 STT 服务的并发请求及超出上限后的排队、真实配置和多段录音下的 Doctor、真实 Host 经真实 LiveKit 房间，以及经 Core 和 RTC 在真实房间中逆序到达的终稿。`bb8f3aff`、`47d975ed`、`ea270d72` 的 CI 均已通过。完整的人工端到端验收在 v0.7.0 最后进行。不是 VOI-02 的滚动提交流式 STT（v0.7.1） |
| `OPS-01` | **Demo 部署** — 优化 Demo 部署：配置、健康检查、日志、更新和故障恢复，部署可重复，日常演示稳定。 | planned | — | — | 在官网与新 Demo 整合（WEB-09）之后完成，作为版本交付的收尾（[计划](#pn-v070-plan)） |
| `QA-02` | **v0.7.0 的 Agent 测试** — 把基于 Agent（Claude、Codex 等）的缺陷查找和测试扩展到新 UI、配置生成、Host 连接、安装引导和 Demo 部署，贯穿开发和验收。 | in-progress | — | — | 贯穿开发，不只在最后进行：每次改动都由 Agent 独立 review，回归测试先在被审查的提交上证明失败，每次推送都跑 CI。部署和最终验收在各自的步骤中进行 |

<a id="pn-v070-plan"></a>
## v0.7.0 交付计划：avatar-app 的批次与顺序（APP-01、APP-02、CFG-01、UI-01、WEB-09、VOI-03、OPS-01、QA-02）

v0.7.0 按这个计划交付，2026-12-17 确定（[App 第二批日志 §124](../../agent-logs/2026-12/2026-12-06/claude-code-avatar-app-batch2-zh.md)）。各事项的状态见它们所在的行。

**长期批次。** 编号保持不变；插入的工作不会让后续批次重新编号。

| 批次 | 原计划 | 范围 | 版本 |
| --- | --- | --- | --- |
| Batch 1 | P0 | App 基础、Host 连接与配对基础、状态页面、整体联调 | v0.7.0 |
| Batch 2 | 新增 | 普通用户的设备连接：图形化首次授权、邀请与审批、设备管理、扫码与链接、外网访问、连接恢复，以及相关页面的对齐 | v0.7.0 |
| STT 补丁 | 不占批次编号 | 完整语音段的有界并发转录，按原始语音顺序组装（VOI-03） | v0.7.0 |
| Batch 3 | P1（原 Batch 2） | Setup、配置原文编辑与安全保存、默认 bundle、凭据、Doctor、Avatar 启停、更新；先做长操作的恢复与幂等 | v0.7.0 |
| Batch 4 | P2（原 Batch 3） | 会话加入、会话凭证、运行时信号、Web 与 iOS 的音视频交互 | v0.7.0 |
| Batch 5 | P3（原 Batch 4） | 能力描述与上报、本机能力接入、按能力选择执行来源 | v0.8.0 及以后 |
| Batch 6 | P4（原 Batch 5） | 设备内 runtime、纯设备运行、能力放置与调用 | 以后的版本 |
| Batch 7 | P5（原 Batch 6） | 多节点的发现、信任、协作与切换 | 以后的版本 |

Batch 2 的阶段 5（四种尺寸、品牌视觉、无障碍、安装与升级，以及相应的证据整理）是 Batch 2 内部的阶段，不是长期的 Batch 5；后者是以后版本中的能力接入与调度。

Batch 2（含阶段 5）已批准范围内的开发及代码审查完成（2026-12-19）；完整人工验收属于第 8 步。设计需要的新权限、新数据和新增产品行为继续单独列出，不属于 Batch 2。在那之前尚未测试：真实设备、原生动态字号与读屏、真实网络、已部署的中继、两个已发布版本之间的升级、签名公证、TestFlight。

**工作顺序。**

1. 当前的修复、文档和 CI 收尾。
2. Batch 2 阶段 5：实现、设计对齐和自动化检查。
3. STT 补丁（VOI-03）。
4. Batch 3：管理功能。
5. Batch 4：实时交互。
6. AlphaAvatar-web：官网与新 Demo（WEB-09）。
7. Demo 部署与版本文档收尾（OPS-01、DOC-01）。
8. v0.7.0 的开发全部完成后，按里程碑的验收路径统一进行一次完整的人工端到端验收。

AlphaAvatar-web 不占批次编号，也不会让任何批次重新编号。它的范围是官网的设计页面与响应式布局、品牌样式、安装／文档／版本入口、新 Demo 接入，以及新 Demo 就绪后迁移旧入口。AlphaAvatar-web 承担官网；交互 Demo 使用 avatar-app 的 Web 版本，共用其实现。

**验收。** 人工验收放在最后（第 8 步）。开发期间，每次改动仍然运行单元测试、集成测试、自动化构建、代码 review 和 CI。真实设备、真实网络尚未测试的内容保留记录（见各事项的说明和[缺陷记录](../../bugs-zh.md)），不作为中间步骤的人工验收门槛。

**STT 补丁。** ChatGPT 编写方案和初版生产代码；之后由 Claude 测试验证、补充回归测试、定位问题并修复。它对完整语音段有界并发地转录，并按原始语音顺序组装结果；它不是 VOI-02（v0.7.1）的[滚动提交流式 STT](../v0.7.1/README-zh.md#pn-rolling-stt)，两者分别保留。
