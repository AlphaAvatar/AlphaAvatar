# avatar-app 第一批 — Claude Code 日志

- **范围：** App 基础框架 → 连接 Host → 配对授权 → 展示连接状态和 Avatar 状态。没有有效配置、Avatar 未启动或启动失败时，App 仍能连接并管理 Host。
- **起点：** 远端 `dev/v0.7.0` 的 `21190a84`，CI 全绿（Host 阶段的收尾见 `2026-11-29/claude-code-host-management-zh.md` §14）。日期为 CST，2026-11-30 起。
- **核对过的依据：**
  - 仓库：`avatar-app/`、Roadmap（APP-01、APP-02、CFG-01、CFG-02、ARCH-01、EXE-01–09、RTC-10）、`docs/cli/host.md` 和 `service/management/` 源码、`agents/runtime/`（capability、plugin、inference）、`scripts/maintenance/version.py`、`.github/workflows/`；
  - 同一生态的其他仓库：`AlphaAvatar-web`、`AlphaAvatar-docs` 的 `package.json`；
  - Figma 文件 `WuFvjjtdGfjuVLSPXl6Rfr` 的 APP 页：H00–H08、C27、C28，`App / Behavior` 中的 E00–E40 和 S00–S03，以及 Setup／Host 两组界面的四种尺寸。
- **现行入口：**
  - §13：第一批的现行计划（§13.14 列出第 1–8 步）；§14–§16：v0.8.0 的生命周期语义、Reflection 与 Dream 的设计和编号清单，与中英 Roadmap 一致；§17：剩余决策；
  - §19–§21：第 1、2 步（第四至六轮）；§22–§24：第 3 步 Host 列表与安全存储（第七至九轮）；§25–§27：第 4 步连接监督与各条状态轴（第十、十一轮及收尾）；§28–§29：第 5 步可信连接与配对（第十二、十三轮），Mac／iPhone 验收步骤在 §28.8；§51：第 6 步页面（第三十五轮）；§52–§53：第 6 步的两轮 review 修复（第三十六、三十七轮）；§54：第 7 步整体联调与记录（第三十八轮）；§55–§60：第 7 步的六轮 review 修复（第三十九至四十四轮）。
- **历史记录：** §0–§11 是第一版计划的原文，已被取代，保留不改；§12 是第二轮的修订说明，§12.1 列出被取代的第一版决定；§18 是第三轮的修订说明。
- **批次编号（2026-12-17 起）：** §3.4 的 P0–P5 已按[第二批日志 §124](../../2026-12/2026-12-06/claude-code-avatar-app-batch2-zh.md) 的长期批次表重新对应：P0 为 Batch 1，新增 Batch 2，P1 为 Batch 3，P2 为 Batch 4，P3 为 Batch 5，P4 为 Batch 6，P5 为 Batch 7；§3.4 原文保留。现行计划见中英 Roadmap 的 [v0.7.0 交付计划](../../../ROADMAP/v0.7.0/README-zh.md#pn-v070-plan)。
- **之后：** 第 5 步此后的 review 修复与 App／Host 联合重构同轮进行，记录在 [App／Host 联合重构](../../2026-12/2026-12-01/claude-code-app-host-refactor-zh.md) 日志中（§30 起）。联合重构（R1–R6 与应用主目录布局调整）已在 `48ec20f7` 收尾（该日志 §50），尚未完成的后续事项见该日志 §50.3。
- **下一步：** 第 6 步"页面"已收尾：实施 `8afedbad`（§51），review 修复 `27ef195a`（§52）、`293660e0`（§53），review 通过、CI 全绿。第 7 步"整体联调与记录"：`7ac68822`（§54）、review 修复 `87de03ec`（§55）、`59582743`（§56）、`34c79cf0`（§57）、`ffdaa0eb`（§58）、`fd7e52c4`（§59）；§60 的提交为 `ca3ada26`（Quality 成功）。第一批按批次表收束，§54.10 中未完成的真实平台验收保留；原第 8 步（配对审批）并入第二批，记录在 [avatar-app 第二批](../../2026-12/2026-12-06/claude-code-avatar-app-batch2-zh.md)（§61 起）。
- **拆分说明：** 原为单一日志 `2026-11/2026-11-30/claude-code-avatar-app-zh.md`，2026-12-01 按批次拆成两份：[avatar-app 第一批](../../2026-11/2026-11-30/claude-code-avatar-app-batch1-zh.md)（§0–§29）和[App／Host 联合重构](../../2026-12/2026-12-01/claude-code-app-host-refactor-zh.md)（§30 起）。章节原文与编号不变，跨日志的引用按编号查找。


## 0. 摘要

- **App 不以 Host 为中心：** App 把每个运行 AlphaAvatar 的地方都当作一个"节点"。第一批只实现一种节点，即通过管理 API v1 连接的 Host；状态模型和接口边界都不假定"必须连接远端 Host"，以后可以接入设备内的 runtime 和其他设备。
- **各层分开，状态分开：** UI、状态、管理面、实时媒体、运行时事件和模型执行各在一层，互不阻塞。Host 连接、授权、Avatar 运行和能力可用这几种状态分别表达、分别更新，一种状态出问题不会冒充另一种。
- **统一 runtime 是逻辑上的：** 统一的是能力契约和所有权规则，不是同一份 Python 代码。现有 Python Host 不能原样运行在 iOS 上（见 §3.2）。设备端 runtime 的实现方式要先做可行性验证，本计划不提出重写后端。
- **技术选型建议：** TypeScript + React Native（Expo）。Web 版本经 react-native-web 输出，iOS 版本是原生应用，桌面外壳放到本地安装那一批再定。理由见 §4.1；这一项需要你们决定。
- **第一批拆成 8 个小步骤：** 每一步都有交付物、测试和真实 Host 联调标准（§9）。发现的后端缺口有 10 项，只列出、不修改（§7）。

## 1. 现状核对

### 1.1 仓库与已有选型

| 项 | 现状 |
| --- | --- |
| `avatar-app/` | 只有 `README.md`、`README-zh.md`，没有任何代码；不是 uv 工作区成员；README 在 docs manifest 中公开发布（`/architecture/app`） |
| App 的技术选型 | 仓库、Roadmap 和 Figma 都没有记录 App 用什么框架。Roadmap APP-01 写明"首批交付哪些平台"待定 |
| 同一生态已用的技术 | `AlphaAvatar-web`：Next.js 15.5、React 19、Tailwind 4、TypeScript、`livekit-client`、`@livekit/components-react`（旧 Demo 用 `livekit-server-sdk` 在服务端签发房间令牌）。`AlphaAvatar-docs`：Next.js 16 静态导出、pnpm、TypeScript、Geist 字体 |
| 设计系统 | Figma 变量（`brand-canvas`、`brand-primary`／`secondary`、`surface/card`、`border/brand-default`、`brand/blue/400`）；间距 4/8/12/16/24/32/48，圆角 8/12/16/full，控件最小高度 44；字体 Geist，源码用 Geist Mono |
| 版本 | 根目录 `VERSION`（当前 `0.6.9`），由 `version.py` 写入并检查每个 Python 包的副本；Web／App 版本尚未接入（CFG-02） |
| 官网 | `AlphaAvatar-web` 保持官网职责，不复用旧 Demo。Figma H00 也写明：旧 Demo 路由的移除属于实现工作 |

已经确定、本计划沿用的选型：TypeScript、React、pnpm、Geist 和 Figma 变量、LiveKit 作为现有的 RTC 后端、Host 管理 API v1。

### 1.2 Host 管理接口（第一批用到的部分）

接口来自 `docs/cli/host.md` 和 `service/management/server.py`。

- **通道：**
  - 本地 socket：只供本机的 CLI 使用，App 不用。
  - 网络监听：默认 `127.0.0.1:8091`。监听非回环地址时必须配置 TLS（或者回环地址前面有 TLS 代理）。
- **鉴权：**
  - 请求带 `Authorization: Bearer <token>`。
  - 不需要令牌的只有 `GET /v1/host`，以及设备发起和查询配对请求的两个路由。
  - 设备的权限范围是 `manage`（配置、凭据、Doctor、Avatar、操作）和 `pair`（配对码、配对决定、设备列表）。
  - 停止 Host 只允许本机用户。
- **身份：**
  - `GET /v1/host` 返回 `host_id`、`api`（当前为 1）、`version`、`url`、`tls`、`fingerprint` 和 `pairing.active`。
  - 有 TLS 时，指纹取证书叶子 DER 的 SHA-256 前 16 位十六进制；没有 TLS 时取自 `host_id`，不具备密码学意义，只出现在回环连接上。
- **配对（设备一侧）：**
  1. `POST /v1/pairing/requests`，请求体为 `code`、`device_name`、`device_key`（16–256 个字符，由设备生成的秘密）和 `scopes`，返回请求 ID 和设备指纹。
  2. `GET /v1/pairing/requests/{id}`，带 `X-Device-Key` 头，返回 `state` 和 `device_id`；批准后令牌只交付一次。
  - 配对码 10 分钟有效。新建配对码会使旧码及其未决请求失效，连续输错 10 次也会失效。配对码和未决请求只存在内存中，Host 重启后就没了。
- **状态：**
  - `GET /v1/host/status`（`manage`）：身份、`started_at`、`build`、`management`（含 `origins`）、`avatar`、正在运行的操作。
  - `GET /v1/avatar`（`manage`）：`state` 为 `stopped`、`starting`、`running`、`stopping` 或 `failed`，另有 `run`（加载了什么、读取的每个文件的版本号、失败的阶段与原因）、运行时的 `status`、`restart_required` 和 `changed_files`。
  - `GET /v1/configs`（`manage`）：bundle、profile 和默认 bundle。
- **错误：** 返回 `{"error": {"code", "message", "details"}}`，状态码为 400、401、403、404、409、422 或 503（`host_stopping`）。
- **浏览器跨域：** 只对网络通道生效，按 `management.origins` 精确匹配。预检请求返回 204，`Max-Age` 为 600；允许的请求头为 `Authorization`、`Content-Type`、`Idempotency-Key`、`X-Device-Key`。
- **长操作：** Avatar 启停、配置检查和 Doctor 都作为操作运行，可以用 `?wait=` 长轮询；`Idempotency-Key` 防止重复提交。第一批不发起这些操作。

### 1.3 Figma 已确认的设计

- **范围（H00）：** Web、桌面和 iOS 上是同一个完整 App。
  - Web：安装指引 + 连接，浏览器里不安装 Host；只有浏览器安全策略和 Host 都允许时，才做本地发现。
  - 桌面：在支持的平台上提供本地安装和服务桥（C02）；远程配对和连接受 Host 能力与角色限制。
  - iOS 首个版本：先做远程连接，不提供本地安装。
  - 试用：同一个 App 连接开发机上的 Host，不做 Demo 页面或 Demo 模式。
- **连接状态（H01）：** reachable → authenticated → compatible → configured → Avatar ready → media connected，每一项都要能单独观察。
  - 连接断开时，正在进行的执行标为 unknown，等 Host 应答后再查询，不承诺执行可以持久恢复。
  - 切换 Host 不会转移会话，也不会隐式停止旧 Host 上的工作。
- **状态覆盖（H04）：**
  - Host 入口：D00／M00 空状态、E00 发现中、D10 已配置／未配置／无效／不可达、E01 重试、E02 鉴权失败、E03 配对码过期、E04 等待批准。
  - 连接与媒体：E01、E02、E17、D14、E18、M07、E29、E32 各自代表不同原因。
  - 完成与否以 runtime 的应答为准，不由客户端乐观猜测。
- **配对（H05）：**
  - 设备上报的名称不可信，两端都显示指纹供核对。
  - 批准只代表设备获得授权，连接就绪是另一个状态。
  - 拒绝、过期或失效时，已授权的设备不受影响。
- **本地推理（H06）：** 移动端的"本地推理"指的是所选 Host 上的推理，iOS 首个版本不在 iPhone 上安装 runner。这与 ARCH-01 的纯设备端运行方向需要在术语上区分（§11 第 9 项）。
- **服务控制（H07、S00–S03）：** 停止的 runtime 不能自己启动。远程启动需要独立的、有授权的控制器；没有控制器时只显示操作说明，不提供假的"启动"按钮。
- **组件与布局（H03、C28）：**
  - 8 个组件族：Button、Status、Notice、Field、Host/option Item、Diagnostic row、Navigation item、Desktop header；
  - 四种尺寸：Large 1920×1200、Laptop 1440×900、Tablet 1024×1366、Mobile 390×844；小屏改为堆叠和滚动，不删减内容；
  - 键盘与无障碍：Tab 顺序、2 px 焦点环、对话框锁定焦点；
  - 只在有上报时显示确定的进度；减少动效时只去掉动画，不去掉状态更新。
- **第一批用到的界面（四种尺寸都有）：**
  - Setup：D00 选择运行位置、D01 浏览器连接、D03 配对远程 Host；移动端为 M00、M01；
  - Host：D10 Host 列表、D11 Host 详情；移动端为 M17、M05；
  - Host 端的配对管理：P00–P11；移动端为 MP00–MP11；
  - 行为说明中的 E00–E04、E17、E21、E22、E32。

### 1.4 runtime 现状

- **Host：**
  - Python 3.13，POSIX 进程管理；
  - 每个应用主目录一个 Host（`run/host.lock` 上的 flock）；
  - 每个会话一个执行子进程（spawn），共享推理进程池（`InferenceRuntime`，每种推理方法一个串行的 spawn 进程池，通过本地 socket 通信）；
  - 会话传输目前只有 LiveKit：dispatch 模式下以 `avatar.name` 注册，等待显式分派。
- **"能力"现有三种含义，都在进程内，由配置选择：**
  1. 插件选择：入口点 `alphaavatar.<type>`，由 `AvatarModulePlugin` 校验设置并声明需要的推理 runner；
  2. 推理方法：`INFERENCE_METHOD`，例如 `alphaavatar.voice.vad.silero`、`alphaavatar.router.turn_taking.smart_turn_v3`、`alphaavatar.persona.face.analysis`、`alphaavatar.router.addressing.semantic.qwen3_0_6b`；由 `plan_inference_runners` 根据已校验的配置得出 worker 计划；
  3. 面向模型的语义能力：`AvatarCapabilityName`，例如 `memory.retrieval`、`persona.speaker_recognition`，由 `AvatarCapabilityRegistry` 注册和调用。

  三者都没有跨节点描述、发现或协商。
- **本地模型：** 走 ONNX Runtime（CUDA 或 CPU），包括 Silero VAD、Smart Turn v3、人脸分析、说话人向量与属性；Qwen3-0.6B 用于语义寻址。LLM、STT、TTS 主要通过 Provider 插件调用远程服务（OpenAI 兼容接口可以指向自建服务器）。
- **Core 契约：** 观测、标注、Turn、Output 都与传输无关，带完整的来源引用和代次。这是将来跨节点传递事件的基础。

## 2. 架构方向

本节是第一批和之后各批的设计依据，不是附录。

### 2.1 分层与解耦

| 层 | 职责 | 线程／执行位置 | 第一批 |
| --- | --- | --- | --- |
| UI（页面、组件） | 按状态快照渲染，发出用户意图；不发起 I/O，也不出现平台分支 | JS 主线程，只做渲染 | 实现 |
| 应用状态（store、状态机） | 保存当前快照；纯函数状态机做状态转换；可测、不依赖平台 | JS，同步且很短 | 实现 |
| 服务（连接监督、配对流程、轮询调度） | 管理异步工作：发起请求、超时、取消、退避，结果写回 store | JS 事件循环，全部异步 | 实现 |
| 管理面客户端（Host API v1） | 有类型的请求与响应、错误映射、校验 Host 的应答 | 经平台 HTTP 适配器 | 实现 |
| 平台适配（端口） | HTTP（含 TLS 固定）、安全存储、前后台、网络变化、随机数；以后还有媒体、设备探测、本地 runtime | Web 实现与原生模块分开 | HTTP、存储、生命周期、网络 |
| 实时媒体面 | 采集、RTC 上下行、播放；音频不经过 JS 线程 | 原生媒体引擎（iOS）或浏览器 WebRTC | 只留接口，不实现 |
| 运行时事件面 | 会话、Turn、输出、播放截止等运行时信号（C08） | 节点推送，App 合并为快照 | 不做（Host 尚无事件流） |
| 模型执行 | 推理在节点上执行：Host 进程、远程 provider，或者以后的设备内原生线程和加速器 | 永远不在 UI 线程 | 不涉及 |

分层的三条规则：

1. **管理面和媒体面分开。** 管理面是请求、应答和操作；媒体面是 RTC。媒体失败不会被当作鉴权失败（C09），鉴权失败也不会让媒体层去重试。
2. **状态是多条独立的轴。** 连接、授权、兼容、配置、Avatar、媒体、能力，每一条各自变化，界面按组合显示。这与 Figma H01 的"每一项都要能单独观察"一致。
3. **页面不直接访问平台。** 平台差异只出现在 `platform/` 的适配器里；页面只读 store、只调用服务。

### 2.2 异步、取消、背压、重连与资源释放

- **不阻塞：**
  - 渲染从不等待网络；
  - JS 线程上没有长时间的同步计算；
  - 媒体与推理放在原生线程或节点上；
  - 生成设备密钥这类小计算可以在 JS 中完成；以后较重的工作（音频分析、本地模型）放进原生模块。
- **每个异步工作都有唯一的所有者和 `AbortSignal`：**
  - 所有者是一个 Host 连接、一次配对流程或一个页面会话；
  - 所有者销毁时（切换 Host、忘记 Host、退出页面、应用进入后台）立即中止它名下的请求和定时器；
  - 每个请求都有超时，见 §5.4。
- **背压：**
  - 同一资源同时只有一个请求在途（single-flight）；
  - 状态类数据只保留最新的快照，丢弃中间状态，绝不排队；
  - 轮询间隔随状态调整：过渡状态（`starting`、`stopping`、配对等待）1–2 秒，稳定状态 5 秒，页面不可见或应用在后台时暂停；
  - 以后接入事件流时，状态类事件仍然按最新值合并，有序事件（转写、输出）放进有界队列，溢出时报告缺口而不是静默丢弃，与 Core 的"暴露缺口"原则一致。
- **重连：**
  - 指数退避加抖动：1、2、4、8、16 秒，上限 30 秒，抖动 ±20%；
  - 回到前台、网络变化或用户点击重试时立即尝试；
  - 重连之后先查询状态，再决定下一步。会改变状态的请求（POST、PUT、PATCH）从不自动重发；结果未知时，先查询操作或版本号（Figma E15、H07）。
- **资源释放：**
  - 切换 Host：中止旧 Host 的全部请求，停止它的轮询，不停止它的 Avatar；
  - 忘记 Host：删除令牌和固定的证书；
  - 进入后台：暂停定时器；回到前台：重新核对所有状态。

### 2.3 统一 runtime 与能力契约

**逻辑上的统一 runtime：**

- 统一的是这几样：
  - 契约：Core 的观测、Turn、Output，Host 管理 API，推理请求的语义；
  - 所有权规则：一次运行由一个节点负责；
  - 能力的描述与选择方式；
  - 用户看到的状态语义。
- 不要求每个平台运行同一份代码。
- Python Host 是这套契约在 Linux／macOS 服务器和桌面上的实现。以后的设备内 runtime 实现同一套契约，可能嵌入 Python，也可能是原生实现，见 §3.3。

**节点（node）：**

- 一个运行着 AlphaAvatar runtime、可以提供或使用能力的地方，例如手机上的 App 进程、桌面 Host、服务器 Host。
- 每个节点有身份（今天的 `host_id`）、版本、它所在的设备，以及与其他节点之间的信任关系（今天的配对令牌和权限范围）。

**能力描述（后续扩展，第一批只保留类型和 `unknown`）：**

```text
capability     能力类型：沿用现有的插件类型、推理方法名和面向模型的能力名，例如 vad、stt.segment、
               llm.loop、embedding、alphaavatar.persona.face.analysis、memory.retrieval
implementation 插件名、模型 ID 与修订版本
node           提供它的节点；placement：this_device | peer_node | provider_api
contract       契约版本（RUN-22 的版本与兼容检查）
requirements   内存、存储、加速器（cpu、cuda、metal、ane、npu…）、所需网络（none、lan、internet）
egress         数据是否离开本设备、发给谁、哪些类别（音频、转写、图像、记忆）
state          unknown | available | degraded | unavailable，以及原因代码和可读的原因
limits         并发上限；时延与吞吐只用实测值（Doctor），不用估计值
```

**发现：**

- 本设备：探测资源与加速器、已安装的模型文件、电量与温度、网络类型。
- 已配对的节点：通过管理 API 上报。这需要扩展 C01，例如在 `/v1/host` 中加入平台和能力，或新增 `/v1/capabilities`。
- 局域网发现（Bonjour／mDNS）放在后面，而且要遵守平台权限。

**选择：**

- 由负责这次运行的节点（run owner）做出，输入为：
  - 配置：用户的选择和约束，例如"语音转写必须留在本机"；
  - 授权与数据外发策略；
  - 能力描述与当前状态；
  - 网络状况。
- 结果是一份"放置计划"：每种能力对应一个有序的候选列表。它是 `plan_inference_runners` 的推广：从"本节点启动哪些 worker"扩展到"这种能力由谁提供"。
- 资源、网络或可用性变化时重新计算，并加滞回，避免来回切换。

**调用：**

- 沿用现有契约：
  - 本节点上的推理 runner 协议；
  - Provider 插件调用远程模型服务；
  - RTC 传输媒体。
- 跨节点调用（例如手机负责运行时调用服务器上的大模型）需要新的节点间传输，但保持请求语义：
  - 请求 ID 包含 `run_id`、`turn_id` 和调用 ID；
  - 取消从运行的所有者传出；
  - 提供方不自行重试；
  - 会改变状态的工作不自动重放（AGENTS §13）。

**所有权：**

- **运行与会话：** 一次 Avatar 运行和它的会话、Turn、上下文、输出记录，由且只由一个节点负责。其他节点只提供按请求计的能力，不持有 Turn 状态，也不写这次运行的历史。
- **持久数据：** Memory、Persona 和工作区由 Avatar 工作区所在的节点负责。其他节点通过它访问，不做双写。多设备之间的数据同步是另一项工作，本计划不涉及。
- **任务与资源：** 谁创建谁关闭（AGENTS §5）。借用的共享服务不随借用方关闭。

**能避免的问题：** 同一个 Turn 被两个节点各执行一次，或者断线后两边都以为自己是所有者。

### 2.4 三个场景

**场景 A：手机独立运行（纯设备端，后续阶段）**

- **所有者：** 手机上的设备内 runtime。
- **能力：** 全部在本机：
  - 麦克风、摄像头、播放；
  - VAD 和 Smart Turn：ONNX 模型，可以走 ONNX Runtime 的 CoreML 执行提供者；
  - STT：本机模型或系统语音识别；
  - LLM：小模型；
  - TTS：本机合成；
  - Memory：本地 SQLite。
- **断网时：** 不受影响。
- **资源变化：**
  - 温度过高或电量低：降级，例如换更小的模型、关闭视觉，界面同时提示"已降级：原因"；
  - 内存不足：模型加载失败，对应能力标为 `unavailable` 并给出原因，不假装可用。
- **复用的部分：** Core 契约、能力名、Smart Turn 和 VAD 的 ONNX 模型。
- **新增的部分：** 设备内 runtime、能力探测、放置计划。这些都不在第一批。

**场景 B：手机使用本地能力，同时调用服务器上更强的模型**

- **B1（不需要新的运行时机制）：**
  - 服务器 Host 是所有者，手机是界面和媒体客户端（LiveKit）。手机可以提供本地预处理能力，例如本机 VAD，用于更快的打断提示或减少上行流量，这些结果作为输入证据交给所有者。
  - 服务器的更强模型通过现有的 Provider 配置使用。
  - 服务器不可达时，手机显示"Host 不可达，状态未知"，本地采集暂停上行；重连后先查询状态，不恢复中断的执行（与 Figma E01、H01 一致）。
- **B2（后续）：**
  - 手机是所有者，服务器作为对等节点提供 `llm.loop`、`embedding` 等能力。
  - 服务器断开时：
    - 正在进行的请求以失败结束；
    - 纯生成可以按策略改用本机小模型重新生成，界面提示"已改用本机模型"；
    - 带工具副作用的调用不自动重放，由用户或策略决定。
  - 数据外发：哪些类别（音频、转写、图像）发给服务器，要经过授权，并在界面上标明去向（§2.6）。

**场景 C：手机、电脑和服务器共享能力，其中一个节点断开**

- **分工：** 电脑上的 Host 负责运行（它持有 Avatar 工作区）。服务器提供大模型：今天通过 Provider 配置，以后可以作为对等节点。电脑自己提供 GPU 上的 STT、TTS 和本地文件工具。手机提供界面、麦克风和摄像头。
- **服务器断开：**
  - 电脑上的 `llm.loop` 变为 `unavailable`，有本地候选时切换，没有就暂停生成；
  - 感知和 Turn 接收照常进行，用户看到"模型不可用"，而不是整个 Avatar 停止。
- **手机断开：**
  - 电脑按会话策略处理（今天 `on_control_loss`／会话结束时都是 `finish_execution`）；
  - 手机重连后查询运行状态，不在本机重建会话。
- **电脑（所有者）断开：**
  - 手机显示"Host 不可达"，执行状态记为未知；
  - 不把会话转移到服务器；转移需要 EXE-01 的执行生命周期，不能隐式进行（Figma E22）。

**三个场景复用与新增的部分：**

| | 复用的现有契约 | 后续扩展 |
| --- | --- | --- |
| 管理与信任 | 管理 API v1、配对与令牌、权限范围、操作模型 | 能力共享的权限范围（例如分开"使用能力"和"提供能力"） |
| 能力 | 插件类型、推理方法名、`AvatarCapabilityName`、`plan_inference_runners`、Provider 插件 | 能力描述、节点上报（C01）、放置计划、节点间调用 |
| 运行时 | Core 契约、AvatarRuntime 生命周期、取消与清理规则、不重放有状态工作 | 设备内 runtime、执行生命周期独立于连接（EXE-01） |
| 媒体 | LiveKit 后端 | App 的媒体客户端，iOS 上用原生实现；会话加入接口（C08／C09）；WebRTC 后端（RTC-10） |

### 2.5 资源变化、断网、远端不可用时

| 情况 | 继续运行 | 暂停 | 可以切换 | 用户看到的 |
| --- | --- | --- | --- | --- |
| 本机资源紧张（温度、电量、内存） | 采集、轻量能力 | 重模型、视觉 | 切到更小的模型或远端候选（需要授权） | 能力标为 `degraded` 并给出原因 |
| 断网 | 本机能力（A） | 依赖远端的能力 | 改用本机候选 | 每种能力各自的状态；不笼统显示"离线" |
| 远端节点不可用（B2、C） | 所有者节点及其本机能力 | 由该节点提供的能力 | 有序候选中的下一个 | 能力标为 `unavailable`，并说明改用了哪个候选 |
| 连接的 Host 不可达（第一批就会遇到） | Host 自己（App 看不到） | App 的管理请求 | 无 | E01：不可达，状态未知，显示上次看到的时间；不显示旧状态为当前状态 |

状态一致性的规则：

- 能力状态由提供方或所有者上报，App 不自己推测；不知道时显示 `unknown`（Figma H06：未检查不等于不支持）。
- 切换只发生在安全的边界上，例如两个请求之间、两个 Turn 之间，不在一次工具调用中途切换。
- 每次切换都在运行时状态中留下记录，界面和日志看到的是同一份。

### 2.6 数据离开设备的授权与边界

- **配对只授权管理，不授权数据处理。**
  - 今天的 `manage` 和 `pair` 管的是配置、Avatar 和设备；
  - 以后让一个节点替另一个节点处理音频、图像或记忆，需要单独的授权（新的权限范围），并按数据类别确认。
- **数据去向要标明。** 能力描述的 `egress` 写明发给谁（哪个节点、哪个 provider）、哪些类别。今天由配置决定、发给远程 provider 的数据，界面也应标明去向（与 C24 的位置信息一致）。
- **私有数据留在所有者那里：** Memory、Persona 的读取在所有者节点上进行，沿用已接受的身份和所有权检查（AGENTS §11、§15）。其他节点得到的只是请求所需的部分。
- **令牌与密钥：** 设备令牌只存在设备的安全存储中，绑定这台设备，不跨设备同步。Provider 的 API 密钥只在 Host 上，App 永远拿不到它的值（现有接口已经保证）。

## 3. 现状与目标之间的差距

### 3.1 能力分类

| 能力 | 已经实现 | 需要平台适配 | 仍待设计 |
| --- | --- | --- | --- |
| 管理面：身份、状态、配对、设备、操作 | Host API v1 | 各平台的 HTTP 与 TLS 固定、跨域、令牌存储 | 事件流；能力上报（C01） |
| 配置、凭据、Doctor、启停 | Host API v1 | App 页面（后续批次） | 目录与 schema（C04）；Doctor 报告的持久化与单项重试 |
| 交互会话 | Host 侧的 LiveKit 后端 | App 媒体客户端：Web 用浏览器 WebRTC，iOS 用原生实现 | 会话加入接口、运行时信号与播放截止（C08、C09、H07） |
| 服务控制与远程启动 | Host 侧已把停止 Avatar 和停止 Host 分开 | 桌面安装与服务桥（C02） | 独立的控制器（H07） |
| 局域网发现 | 无 | 平台权限（iOS 本地网络、Bonjour） | 发现协议与可信度 |
| 能力描述与协商 | 进程内的插件、推理和语义能力 | — | ARCH-01 |
| 设备内 runtime | 无 | — | 实现方式（§3.3） |
| 多节点协作 | 无 | — | 节点间调用、信任、调度 |

### 3.2 当前 Host／runtime 在各平台的实际限制

| 平台 | 今天能做什么 | 限制 |
| --- | --- | --- |
| Web | 只能当客户端 | 浏览器不能运行 Python runtime，也不能安装 Host；受跨域、混合内容、证书和本地网络访问限制（§6）。以后可以用 WASM 或 WebGPU 提供少量本机能力，但不能负责运行 |
| 桌面 Linux | 运行完整的 Host（Linux 安装包） | 当前是本阶段的主平台 |
| 桌面 macOS | 从源码运行 Host | 没有 macOS 安装包，安装与服务桥（C02）需要新增 |
| 桌面 Windows | 只能当客户端 | Host 依赖 POSIX 进程管理（AGENTS §2） |
| iOS | 只能当客户端 | Host 不能原样运行在 iOS 上：执行子进程、spawn 推理进程池和进程组信号在 iOS 上都不可用；Unix socket 进程间通信与 flock 的单实例语义没有意义；aiohttp 服务和 Python 依赖中的二进制包需要逐个确认是否有 iOS 版本；系统会在后台挂起应用 |
| 纯设备端 | 不能 | 本地模型现在通过 Python runner（ONNX Runtime CUDA／CPU）执行，LLM、STT、TTS 主要依赖远程服务 |

### 3.3 设备内 runtime 的路径（需要先验证，不提出整体重写）

- **路径一：嵌入 CPython。** CPython 3.13 把 iOS 列为 tier 3 平台（PEP 730）。
  - 做法：嵌入 Core、Agents 中纯 Python 的部分；把进程模型（执行子进程、推理进程池、`ProcessSupervisor`）换成进程内或线程内的实现；模型推理交给原生模块（CoreML、Metal）。
  - 风险：二进制依赖（pydantic-core、numpy、onnxruntime 等）是否有 iOS 构建；内存占用和启动时间。
- **路径二：原生实现同一套契约。** 用 Swift 或 C++ 实现，前提是契约可以独立于语言描述，例如由 pydantic 模型生成 JSON Schema。
  - 风险：两套实现要长期保持一致。
- **先做的验证（不在第一批）：**
  - 在 iOS 上嵌入 Python 3.13，测量导入 `alphaavatar.core` 与 `alphaavatar.agents` 的可行性、内存占用和启动时间；
  - 逐个核对依赖的 iOS 构建；
  - 把 Silero VAD 和 Smart Turn 的 ONNX 模型放在 CoreML 执行提供者上跑，测时延。

  有了数据再决定走哪条路径。两条路径都需要可以独立于语言描述的契约，这一步可以先做。

### 3.4 分阶段路径

| 阶段 | 内容 | 前提 |
| --- | --- | --- |
| P0（第一批） | App 框架、节点与端口边界、连接并配对 Host、显示连接状态和 Avatar 状态 | 现有 API v1 |
| P1 | 管理功能：按原文编辑配置（D20）、凭据、Doctor、Avatar 启停；之后在 C04 的基础上做配置表单 | 现有 API；Host 侧补 C04 |
| P2 | 交互：App 作为 Host runtime 的媒体客户端，iOS 用原生媒体 | Host 侧补会话加入接口与运行时信号（C08、C09） |
| P3 | 能力描述与上报；客户端的本机能力（例如本机 VAD）作为输入证据交给 Host | C01 扩展、ARCH-01 定稿 |
| P4 | 设备内 runtime（按 §3.3 的验证结果）、纯设备模式、放置计划、节点间调用 | 契约可以独立于语言描述 |
| P5 | 多节点：发现、信任、调度，以及断开时的切换 | EXE-01 执行生命周期 |

## 4. 技术选型与项目结构

### 4.1 选型建议（需要决定）

- **选型的约束：**
  - Web、桌面、iOS 是同一个 App；
  - 移动端优先，实时语音要低时延、全双工；
  - 以后要接入原生加速器上的设备内 runtime；
  - iOS 要求后台音频、音频会话控制和钥匙串；
  - 沿用 TypeScript 与 React 生态。
- **建议：TypeScript + React Native（Expo，新架构）。**
  - 页面：Expo Router；
  - Web：react-native-web 输出静态 SPA；
  - iOS：原生应用（Expo dev build）；
  - 原生能力：Expo Modules（Swift），例如钥匙串、TLS 固定、以后的媒体与设备内 runtime。
- **理由：**
  1. 移动端的实时媒体需要原生音频栈（AVAudioSession、后台音频、蓝牙路由、回声消除）。LiveKit 有 React Native SDK（`@livekit/react-native`，原生 WebRTC），媒体不经过 JS 线程。
  2. 设备内 runtime 和加速器只能用原生代码实现。React Native 的原生模块可以在原生线程上运行，由 JS 发起并接收事件。
  3. 一套组件代码覆盖 iOS 和 Web（以后还可以加 Android），平台差异集中在原生模块和带平台后缀的文件里。
- **备选：Tauri 2 + React DOM。**
  - 优点：Web 与桌面共用 DOM 和 CSS，桌面外壳轻量，Rust 侧适合做本地安装桥。
  - 缺点：iOS 上界面和媒体都跑在 WKWebView 中，后台音频和音频会话需要自己写 Swift 插件，LiveKit 没有对应的官方插件；Linux 用的 WebKitGTK，WebRTC 支持有限（需要验证）。
  - 不建议用作移动端的主方案。
- **桌面外壳：** 放到桌面安装与服务桥（C02）那一批再决定（Tauri 2 或 Electron）。在此之前，桌面用户在浏览器中使用 Web 版本。这样桌面不会成为任何运行模式的中心。
- **其他选择：**
  - 状态：Zustand 存快照，状态转换写成纯 TypeScript 的状态机函数，不引入大型状态机框架；
  - 校验：用 zod 或 valibot 在协议边界校验 Host 的应答；
  - 测试：jest-expo + Testing Library；以后的端到端测试，Web 用 Playwright，iOS 用 Maestro；
  - 包管理：pnpm，与文档站一致；Node 版本在 `package.json` 的 `engines` 和 `packageManager` 中固定。

### 4.2 建议的目录树

```text
avatar-app/
├── README.md, README-zh.md      # 范围与边界；脚手架落地时更新
├── package.json                 # version 由 version.py 从根目录 VERSION 写入并检查
├── pnpm-lock.yaml
├── app.config.ts                # Expo 配置：名称、版本（读 package.json）、iOS bundle ID、权限说明
├── tsconfig.json, eslint.config.mjs, jest.config.ts
├── src/
│   ├── app/                     # 应用入口与路由（Expo Router），只做组装
│   │   ├── _layout.tsx          # 注入 store、平台适配器、主题
│   │   ├── index.tsx            # 首次使用（D00/M00）或进入上次选择的 Host
│   │   ├── hosts/index.tsx      # Host 列表（D10/M17）
│   │   ├── hosts/add.tsx        # 添加并配对（D01/D03/M01）
│   │   └── hosts/[hostId]/index.tsx   # Host 详情与状态（D11/M05）
│   ├── features/                # 按功能划分的页面组件与视图模型，不做 I/O
│   │   ├── onboarding/          # D00、D01、M00
│   │   ├── hosts/               # 列表、详情、切换确认（E22）
│   │   ├── pairing/             # 设备一侧的配对（D03/M01、E02–E04）；以后加 Host 一侧的 P00–P11
│   │   └── status/              # 连接、授权、Avatar、能力几种状态的展示
│   ├── ui/                      # 设计系统：tokens（Figma 变量）、8 个组件族、四种尺寸的布局
│   ├── state/                   # store 与纯状态机：Host 列表、连接各轴、配对、能力快照
│   ├── services/                # React 之外的异步工作：连接监督、配对流程、轮询调度、退避
│   ├── protocol/                # Host API v1 的类型、应答校验、错误码；不做 I/O
│   ├── clients/                 # 管理面客户端：有类型的调用，带取消与超时，经 HttpTransport
│   ├── nodes/                   # 节点端口：第一批只有 RemoteHostNode；以后加 LocalRuntimeNode
│   ├── session/                 # 实时会话控制器与 MediaEngine 端口（P2 开始；第一批不建目录）
│   ├── device/                  # 设备能力探测（P3 开始；第一批只有平台与网络类型）
│   └── platform/                # 平台适配器：*.web.ts / *.native.ts
│       ├── http/                # Web 用 fetch；原生用带证书固定的 HTTP 模块
│       ├── secure-store/        # 钥匙串；Web 用 IndexedDB 加不可导出的 WebCrypto 密钥
│       ├── lifecycle/           # AppState、页面可见性
│       └── network/             # 网络变化
├── modules/                     # Expo 原生模块（Swift）：TLS 固定的 HTTP（第一批）；以后有媒体、设备探测、本地 runtime
└── tests/
    ├── unit/                    # 状态机、退避、校验器、错误映射（假时钟）
    ├── contract/                # 从真实 Host 记录的应答样本，逐个校验
    ├── integration/             # 管理面客户端对接工作区里启动的真实 Host（alphaavatar host start）
    └── ui/                      # 页面与组件在四种尺寸下的测试
```

### 4.3 各部分的职责

| 部分 | 职责 | 不做的事 |
| --- | --- | --- |
| 应用入口（`app/`） | 路由、注入依赖、按选择的 Host 跳转 | 业务逻辑、网络请求 |
| 页面与组件（`features/`、`ui/`） | 按快照渲染、发出意图、在四种尺寸下布局、无障碍 | 读写平台 API、等待网络 |
| 状态管理（`state/`） | 快照与状态转换；各条状态轴分开 | 副作用 |
| 服务（`services/`） | 连接监督、配对流程、轮询、超时、取消、退避，把结果写回 store | 渲染 |
| Host 管理客户端（`clients/`） | 每个路由一个有类型的调用，统一映射错误 | 决定什么时候重试（由服务决定） |
| 实时会话（`session/`，P2） | 会话控制：输入、输出、播放截止各自独立；`MediaEngine` 端口 | 第一批不实现 |
| 协议类型（`protocol/`） | Host API v1 的请求与应答类型、校验器、错误码；容忍未知字段 | I/O |
| 节点（`nodes/`） | `RuntimeNode` 端口只包含第一批用到的方法：身份、状态、Avatar、配对 | 为未来猜测出来的方法 |
| 平台适配（`platform/`、`modules/`） | HTTP 与 TLS 固定、安全存储、生命周期、网络；以后有媒体、设备探测 | 让页面写平台分支 |
| 设备能力（`device/`） | 平台、网络类型；以后有资源与加速器探测 | 第一批不做资源探测 |
| 测试（`tests/`） | 单元、契约、集成、UI 测试，联调脚本 | — |

### 4.4 跨平台共享与原生实现

- **跨平台共享的 TypeScript：** `protocol`、`clients`、`state`、`services`、`nodes`、`features`、`ui`。Web 版本经 react-native-web 渲染同一套组件。
- **按平台分开实现的适配器：**
  - HTTP：Web 用 `fetch`；iOS 用原生 URLSession 加证书固定（Expo Module）；
  - 安全存储：iOS 用钥匙串（`expo-secure-store`）；Web 用 IndexedDB 加不可导出的 WebCrypto 密钥；
  - 生命周期：iOS 用 `AppState`；Web 用 `visibilitychange`；
  - 网络变化：iOS 用 NetInfo；Web 用 `online`／`offline` 事件，可信度较低。
- **只能原生实现的部分（后续）：**
  - iOS 媒体引擎，即 LiveKit 原生 SDK 与音频会话；
  - 设备探测：加速器、温度、电量；
  - 设备内 runtime 与模型执行；
  - 桌面外壳中的本地安装与服务桥。

## 5. 页面、连接与状态流程

### 5.1 页面与 Figma 的对应

四种尺寸共用同一套页面和字段：Large、Laptop、Tablet 用 D 编号的设计，Mobile 用 M 编号的设计。

| 流程 | Large／Laptop／Tablet | Mobile | 第一批的内容 |
| --- | --- | --- | --- |
| 首次使用 | D00 选择运行位置、D01 浏览器连接 | M00 连接 Host | "远程 Host"和"安装指引"可用；"本机安装"属于 C02，第一批显示为本平台暂不支持并附安装指引链接，不显示为可用 |
| Host 列表 | D10 | M17 | 每个 Host 一行：名称、远程或本机、Host 版本、合成状态（见 §5.2） |
| 添加并配对 | D03 | M01 | 地址、配对码、设备名称；核对 Host 身份与指纹；E04 等待批准；E03 过期；E02 被拒绝 |
| 连接失败 | E01、E02 | 同上 | 不可达、鉴权失败分开显示；E21（Host 已停止）在无法和不可达区分时合并为"不可达（可能已停止）"（§7 第 7 项） |
| Host 详情与状态 | D11 | M05 | Host 运行状态、Avatar 状态、当前配置及版本号、App 与 Host 的版本和兼容性；启停、Doctor 和更新的按钮不在第一批，所以不显示 |
| Avatar 未就绪或失败 | E17、E28（只读） | ME17、ME28（只读） | 显示阶段、原因和 Host 给出的下一步；第一批不提供重试启动 |
| 切换 Host | E22 | 同上 | 第一批没有媒体会话，所以切换时不需要确认；会话接入后才启用确认 |
| 浏览器限制 | E32 | — | 第一批用于跨域和混合内容导致的连接失败（§6） |
| Host 端的配对管理（可选的第 8 步） | P00–P11 | MP00–MP11 | 只有设备持有 `pair` 时显示 |

### 5.2 三组状态分别表达

| 状态组 | 取值 | 来源 |
| --- | --- | --- |
| **Host 连接** | `unknown`、`checking`、`reachable`、`unreachable`（附上次看到的时间）、`incompatible`（`api` ≠ 1 或应答不合规）、`identity_changed`（`host_id` 或证书与记录不符） | `GET /v1/host`，以及传输层的结果 |
| **授权** | `unpaired`、`pairing`（请求 ID 与状态）、`authorized`（权限范围）、`rejected`（401：吊销或失效） | 配对流程，以及每个需要鉴权的请求 |
| **Avatar** | `unknown`（未连接或未授权时一律为它）、`stopped`、`starting`、`running`、`stopping`、`failed`（阶段、代码、原因）；另有配置情况：是否有默认 bundle、`restart_required` | `GET /v1/avatar`、`GET /v1/configs` |
| **能力** | 每项为 `unknown`、`available`、`unavailable` 并附原因。第一批只有：管理（`manage`）、配对管理（`pair`）、Avatar 运行时（`running`）；Host 没有上报的能力一律不显示 | 权限范围、Avatar 状态；以后来自 C01 |

- **列表中的合成状态**按优先级取第一个满足的：identity_changed > 不可达 > 授权被拒 > 不兼容 > Avatar 失败 > 未配置（Figma 的"Set up"）> 运行中（"Ready"）> 已停止。
- **详情页**把各条轴分别列出，不只显示合成后的状态。
- **旧数据**一律标明"上次看到"，不显示为当前状态。

### 5.3 第一批使用的接口

| 接口 | 用途 |
| --- | --- |
| `GET /v1/host` | 每次建立或恢复连接时先调用：确认身份、API 版本、TLS、配对是否开放 |
| `POST /v1/pairing/requests` | 发起配对，请求 `manage`（是否同时请求 `pair` 见 §11） |
| `GET /v1/pairing/requests/{id}` | 每 2 秒轮询配对状态，批准后取得令牌 |
| `GET /v1/host/status` | Host 详情；用 `started_at` 判断 Host 是否重启过 |
| `GET /v1/avatar` | Avatar 状态；过渡状态 1 秒轮询一次，稳定状态 5 秒一次 |
| `GET /v1/configs` | 有没有默认 bundle，用来判断"未配置" |
| 可选：`POST /v1/pairing/codes`、`GET /v1/pairing`、`POST .../approve`、`.../reject`、`GET /v1/devices`、`DELETE /v1/devices/{id}` | Host 端的配对管理（第 8 步） |

第一批不调用启停、保存配置、凭据、Doctor 和操作相关的接口。

### 5.4 超时、取消、重连等情况的处理

| 情况 | 处理 |
| --- | --- |
| 超时 | 身份查询 5 秒；需要鉴权的读取 10 秒；配对请求 10 秒。超时算作 `unreachable`，进入退避 |
| 取消 | 每个 Host 连接持有一个 `AbortController`，离开配对页面时中止配对轮询。Host 上没有撤回配对请求的接口，请求会在到期后自然失效（§7 第 3 项） |
| 重连 | 按 §2.2 退避；成功后先查身份，再查状态 |
| 令牌失效或吊销 | 401：授权标为 `rejected`，停止需要鉴权的轮询，只保留身份探测；显示 E02，提供"重新配对"；新配对成功后才替换旧令牌 |
| 权限不足 | 403：只表示对应的能力不可用，不当作连接错误。例如没有 `pair` 就不显示配对管理 |
| Host 重启 | `started_at` 变化，或者配对请求、操作返回 404：重新读取全部状态；重启前的配对请求已失效，提示获取新的配对码 |
| Host 身份变化 | 同一地址返回的 `host_id` 与记录不同，或证书与固定的不符：标为 `identity_changed`，不再向这个地址发送令牌，要求用户确认并重新配对 |
| 切换 Host | 中止旧 Host 的请求和定时器；旧 Host 上的 Avatar 不受影响；新 Host 从身份查询开始 |
| 前台与后台 | 进入后台时暂停轮询；回到前台时立即核对状态。第一批不在后台运行任何工作 |
| 配对中途应用被杀掉 | `device_key` 和请求 ID 存在安全存储中，重启后继续轮询。令牌只交付一次，如果在收到令牌之后、存储之前应用被杀掉，只能重新配对（§7 第 3 项） |

## 6. 平台接入限制

| 限制 | 实际情况 | 第一批的处理 |
| --- | --- | --- |
| 浏览器跨域 | Host 只对 `management.origins` 中列出的来源返回跨域头，这个设置只能编辑 `settings/settings.yaml`，`host start` 没有对应参数 | 开发环境把 `http://localhost:8081` 加入 `origins`；在 E32 中显示要加入的来源；补充文档 |
| 跨域失败无法和网络错误区分 | 浏览器里两者都表现为 `fetch` 抛出 TypeError | 失败时同时列出两种可能的原因（不可达；来源未加入 `origins`） |
| HTTPS 页面访问 `http://127.0.0.1` | Chromium、Firefox 把回环地址当作可信来源，不算混合内容；Safari 的行为需要实测。Chrome 的本地网络访问限制（公网页面访问回环或局域网地址时向用户请求授权）以当前版本的实测为准 | 第一批的 Web 版本在本机开发服务器上运行；正式的托管来源在后续批次决定（§11 第 4 项） |
| 远程 Host 的证书 | Host 监听非回环地址时必须用 TLS。浏览器只接受它本身信任的证书，自签名证书会让 `fetch` 直接失败，网页也读不到证书来核对指纹 | Web 连接远程 Host 时要求浏览器信任的证书，例如通过反向代理；文档中说明 |
| 原生端的证书固定 | iOS 默认要求系统信任的证书。可以在 URLSession 中自定义信任评估：首次连接时计算叶子证书 DER 的 SHA-256，前 16 位十六进制与 Host 显示的指纹比对，用户确认后保存完整摘要 | 第 5 步：原生 HTTP 模块 |
| iOS 本地网络权限 | iOS 14 起，访问局域网设备时系统会弹出授权，需要 `NSLocalNetworkUsageDescription`；以后做 Bonjour 发现还需要 `NSBonjourServices` | 在 Expo 配置中写好说明文字；被拒绝时显示原因和系统设置的入口 |
| 令牌存储 | iOS：钥匙串，取 `AfterFirstUnlockThisDeviceOnly`，不随 iCloud 同步。Web：没有真正安全的存储，用 IndexedDB 保存由不可导出的 WebCrypto 密钥加密的令牌，这只能防止直接读取磁盘，不能防止脚本注入（XSS）；配合严格的 CSP。桌面外壳以后用系统凭据库 | 第 3 步实现；Web 的策略待决定（§11 第 6 项） |
| 前台与后台 | iOS 应用进入后台不久就会被挂起，JS 定时器和网络连接都会停止；Web 的后台标签页会被限制定时器 | 进入后台时暂停，回到前台时核对状态；后台音频留到 P2，届时需要 `UIBackgroundModes audio` |
| iOS 不能运行 Host | 与 Figma H00、H06 一致 | 第一批的 iOS 版本只能当客户端；"本机"选项不出现 |

## 7. 后端与平台接口的缺口

以下缺口只列出，不修改 Host。

| # | 缺口 | 证据 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| 1 | 跨域来源只能写在设置文件里 | `server.py` 的 `_cors` 读 `config.origins`；`host start` 只有 `--bind` 和 `--port` | 第一次用 Web 版本时要手工编辑 Host 的设置 | 为 `host start` 加 `--origin`，或在 `host pair` 的输出中提示；属于本机用户的操作，不开放为 API |
| 2 | 没有状态推送 | `/v1/avatar`、`/v1/host/status` 都不支持 `?wait`，只有操作支持 | App 只能轮询；间隔越短，负载越大 | P2 之前加入事件流（SSE 或 WebSocket），或者让这两个路由支持 `revision` 加 `?wait` |
| 3 | 配对请求：没有长轮询，不能撤回，令牌没有确认 | `poll()` 只读当前状态；没有撤回的路由；令牌在第一次读取时清除 | 只能每 2 秒轮询；E04 的"取消配对"只能停止轮询，Host 上请求仍处于待决状态；客户端在收到令牌后崩溃，只能重新配对 | 加 `?wait`、设备一侧的撤回、令牌交付后的确认 |
| 4 | 设备不能查询自己的信息 | `/v1/devices` 需要 `pair` | 只持有 `manage` 的设备，只能依靠配对时记下的权限范围；吊销只能通过 401 发现 | 加 `GET /v1/devices/self`（设备 ID、权限范围、配对时间） |
| 5 | 显示的指纹只有 64 位；没有 TLS 时取自 `host_id` | `devices.fingerprint`、`host_fingerprint` | 64 位供人工比对足够；用于证书固定时，App 要自己保存完整摘要；没有 TLS 的回环连接不能凭指纹确认身份 | 在 `/v1/host` 中给出完整的 SHA-256，供客户端固定证书 |
| 6 | 身份中没有平台、功能和能力 | `identity()` 的字段（C01 部分完成） | App 只能按 API 版本和权限范围决定显示什么 | 按 C01 补充 `platform`、`features`；能力上报与 ARCH-01 一起设计 |
| 7 | "已停止"和"不可达"无法区分 | Host 停止后不再监听；没有控制器（H07） | E21 只能合并成"不可达（可能已停止）" | 等独立的控制器（S00–S03） |
| 8 | 没有会话加入接口 | LiveKit 的 dispatch 需要服务端签发房间令牌；旧 Demo 用 `livekit-server-sdk` 签发；管理 API 中没有对应的接口（C08、C09） | 交互批次的前提；App 不能持有 LiveKit 的密钥 | 由 Host 签发会话令牌（带分派和 `session_type`），P2 之前完成 |
| 9 | 兼容性只有一个整数 | `api: 1` | 以后升级到 v2 时，App 无法知道 Host 支持的范围 | 给出 `api` 的支持范围，或按功能声明 |
| 10 | 监听所有地址且没有设置 `url` 时，地址未知 | `host.md`：`0.0.0.0` 时 `url` 为未知 | 用户要自己输入地址 | 文档说明；以后通过发现机制解决 |

## 8. 版本、构建与检查

- **版本来源：**
  - App 只有一个版本来源，就是根目录的 `VERSION`。扩展 `scripts/maintenance/version.py`：除了 Python 包，也写入并检查 `avatar-app/package.json` 的 `version`。`app.config.ts` 从 `package.json` 读版本，iOS 的 `CFBundleShortVersionString` 由它生成。这样 `version.py check` 一并覆盖 App，不新增第二个来源。
  - iOS 的构建号（`CFBundleVersion`）是构建身份，不是版本，由 CI 运行号生成；与 Linux 包清单一样，同时记录 git SHA。
  - 注意：`VERSION` 现在是 `0.6.9`，App 在发布 v0.7.0 时随 `version.py set` 一起变化，与 Python 包相同。
- **兼容性：** App 与 Host 按 `api`（管理 API 版本）判断兼容，产品版本只用于显示（D11："App x · Host y · compatible"）。
- **仓库检查：**
  - `check_workspace.py` 不变，App 不是 uv 成员；
  - 新增 App 的检查：`pnpm --dir avatar-app install --frozen-lockfile`、`typecheck`、`lint`、`test`；
  - CI：在 `quality.yml` 中加一个 App 任务，并按路径过滤；集成测试放在已经装好 Python 工作区的 install 任务之后，对 `alphaavatar host start` 起的真实 Host 运行；
  - pre-commit：先不加 Node 的钩子，由 CI 检查；需要时再加。
- **iOS 构建：** 第一批只要求在本地用 Expo dev build 跑模拟器和真机。签名、TestFlight 和 CI 上的 iOS 构建放在后续批次。
- **文档：** 脚手架落地时更新 `avatar-app/README*.md`（会发布，需要构建文档站）、AGENTS §3 的 App 一行和 §21 的路由；CONTRIBUTING 补充 App 的检查命令。

## 9. 第一批的实施步骤

每一步单独提交 review。

| 步骤 | 交付物 | 必要的测试 | 真实 Host 联调标准 |
| --- | --- | --- | --- |
| 1. 框架与工具 | Expo 工程（TypeScript strict）、pnpm、lint、typecheck、jest；`version.py` 接入 App；CI 任务；README | `version.py check` 能发现 App 的版本不符；CI 全绿；Web 和 iOS 模拟器都能打开空壳，不显示假数据 | — |
| 2. 协议与管理面客户端 | `protocol/`（API v1 类型与校验器）、`clients/`、Web 的 HttpTransport、错误映射 | 每种错误码与传输错误的映射；未知字段可以容忍；契约测试使用从真实 Host 记录的 `/v1/host`、`/v1/host/status`、`/v1/avatar` 应答 | 集成测试：对着临时主目录中的 `alphaavatar host start` 读取身份；用 CLI 的 `host pair --approve` 完成一次配对；读取状态 |
| 3. Host 列表与安全存储 | `state/` 中的 Host 列表；安全存储（钥匙串，Web 用 IndexedDB 加 WebCrypto）；忘记 Host | 令牌不出现在日志和状态快照中；忘记 Host 后存储中没有残留 | — |
| 4. 连接监督与状态各轴 | `services/` 中的连接监督：轮询、退避、取消、前后台、重启与身份变化的判断 | 用假时钟测试：退避序列、single-flight、切换 Host 时中止请求、401 停止轮询、`started_at` 变化后重新读取、`host_id` 变化后不发令牌 | 运行中重启 Host → App 识别为重启并恢复；`host devices --revoke` → App 显示 E02；停止 Host → 不可达，再启动后恢复 |
| 5. 设备一侧的配对 | D03/M01、E02–E04 的流程；iOS 的 TLS 固定 HTTP 原生模块 | 配对状态机：过期、拒绝、失效、Host 重启后 404、应用中途重启后继续；指纹计算与 Host 一致（用测试证书） | Web：对本机 Host 完成配对。iOS：真机通过局域网对使用自签名 TLS 的 Host 完成配对，核对指纹，固定证书；更换证书后 App 拒绝连接 |
| 6. 页面 | D00/M00、D01、D10/M17、D11/M05、E01/E02/E17/E28/E32；ui tokens 与组件族；四种尺寸的布局 | 页面测试：每种状态组合显示正确的原因和下一步；四种尺寸的快照；键盘与焦点；没有上报的能力不显示 | 空主目录（没有配置）：能连接、能配对，显示"未配置"；无效配置：用 `alphaavatar start <bad>` 制造失败，App 显示阶段与原因；运行中的 Avatar 显示 running |
| 7. 整体联调与记录 | 联调脚本和清单，结果写进日志 | 完整的 App 检查通过；Host 侧全部测试不受影响 | 两个 Host（两个主目录、两个端口）之间切换互不干扰；iOS 前后台切换后状态正确；所有页面在四种尺寸下与 Figma 对照 |
| 8.（可选）Host 一侧的配对管理 | P00–P11/MP00–MP11（需要 `pair`） | 生成、批准、拒绝、过期、失效、生成失败；没有 `pair` 时不显示 | 一台 App 批准另一台 App 的配对请求 |

## 10. 后续批次如何接入

- **配置：**
  - 先用现有的 `GET`／`PUT /v1/configs/...` 和版本号做按原文编辑（Figma D20），冲突显示 D15/M12。
  - Host 侧完成 C04（目录、字段 schema、位置、依赖、来源映射）后，再做配置表单（D04–D06）。
  - 表单的草稿状态放在 `state/`，保存流程遵循 H01 的 `config.save`：已保存不等于正在运行。
- **凭据：** 使用 `GET`／`PATCH /v1/credentials`，按 E12、E13、E35、E36 的规则保留、替换或删除，值永远不显示。
- **Doctor：** `POST /v1/doctor` 作为操作，用 `?wait=` 长轮询；报告按 C20–C23 渲染。`authorize` 由用户在 App 中给出。单项重试和报告持久化要等 Host 补上。
- **启停：** `POST /v1/avatar/start|stop` 作为操作，带 `Idempotency-Key`。结果未知时先查询操作，不重复提交（E17、E27、E28）。服务控制（S00–S03）等独立的控制器。
- **交互主界面：** 需要 §7 第 8 项（会话加入）和 C08（运行时信号、播放截止）。`session/` 实现 `MediaEngine` 端口：Web 用 `livekit-client`，iOS 用 LiveKit 原生 SDK。输入暂停、播放停止、模型执行三者互不影响（H01、H07）。
- **设备内 runtime 与能力：** 按 §3.4 的 P3、P4，在 `nodes/` 中加入 `LocalRuntimeNode`，在 `device/` 中加入资源探测。Host 列表（D10）中的"本机"作为节点出现，与远程 Host 并列，但只在它确实存在时出现。

## 11. 需要你们决定的事项

1. **App 框架：** 建议 React Native（Expo）加 react-native-web；备选 Tauri 2 加 React DOM（§4.1）。
2. **第一批的平台：** 建议 Web 加 iOS。桌面外壳放到本地安装（C02）那一批；不做 Android，但不排除以后支持。
3. **桌面外壳：** Tauri 2 还是 Electron，在 C02 那一批决定。Linux 上的 WebRTC 支持是主要差别。
4. **Web 版本的托管来源：** 例如独立的 HTTPS 站点，或者以后由 Host 自己提供（可以避开跨域和混合内容，但不能是唯一的方式）。这会影响 `origins`、证书和本地网络访问。
5. **配对时请求的权限范围：** 只请求 `manage`，还是同时请求 `pair`；第 8 步（Host 一侧的配对管理）是否放在第一批。
6. **Web 的令牌存储：** 用 IndexedDB 加 WebCrypto 长期保存，还是只在会话期间保存（关闭页面后需要重新配对）。
7. **后端缺口的排期（§7）：** 建议 1、3、4 在第一批联调前后做（都很小）；2、8 在 P2 之前做；5、6、9 随 C01 和 ARCH-01 一起做。按约定，这些都需要你们确认后才改 Host。
8. **设备内 runtime 的可行性验证（§3.3）：** 是否在第一批之后安排；先做哪条路径。
9. **Figma 术语：** H06 中的"本地推理"指的是所选 Host，与 ARCH-01 的设备端运行需要区分为"本机"和"Host"两个概念。是否在进入 P3 之前更新设计。
10. **CI 上的真实 Host 集成测试：** 在 install 任务之后启动 `alphaavatar host start`，让 App 客户端对着它跑测试，会增加 CI 时间。是否接受。

## 12. 第二轮修订（2026-11-30）

- **起因：**
  - 第一版计划的 review 指出 6 个问题；
  - 用户确定了技术方向；
  - 更新 v0.8.0 的生命周期语义；
  - 明确修订旧笔记中 Reflection 与 Dream 的设计。
- **基线：** 远端 `dev/v0.7.0` 的 `30a9f6ab`（第一版计划已提交），开始时工作区干净。
- **范围：**
  - 只做规划和文档；
  - 第一批仍限定为基础框架、连接 Host、配对授权和状态展示，v0.8.0 的内容作为后续的架构依据；
  - 不创建脚手架、不安装依赖、不写功能代码、不扩大 Host 重构；
  - 不暂存、不提交、不推送。

### 12.1 被取代的第一版决定

第一版的原文（§0–§11）保留不改，以下决定以现行计划为准：

| # | 第一版位置 | 原来的决定 | 现行决定 | 见 |
| --- | --- | --- | --- | --- |
| 1 | §2.3 调用 | 跨节点调用的请求 ID 包含 `run_id`、`turn_id` 和调用 ID | 每次调用有独立的 `invocation_id`；`run_id`、`turn_id`、语音段引用、`dream_id` 只在适用时作为关联字段；VAD、Turn 提交前的 STT 和后台工作不绑定 Turn | §13.4 |
| 2 | §2.3 能力名、§2.4 B2 | 服务器作为对等节点提供 `llm.loop` | 区分远端模型推理与委托执行，并写明 Turn、上下文、工具授权和输出各归谁；整体移交执行所有权属于 v0.8.0 的 EXE-14 | §13.4、§14.6 |
| 3 | §5.1、§5.2、§9 第 6 步 | 没有默认 bundle 就判断为"未配置" | 按事实显示配置情况：运行中的配置来源、bundle 数量、是否设了默认 bundle、最近一次失败；按显式配置运行而没有默认 bundle 是正常状态，并补充对应的验收 | §13.10、§13.14 |
| 4 | §1.2 的结论、§6、§7 第 5 项、§9 第 5 步 | 原生端计算叶子证书的指纹，与 Host 指纹比对，作为 Host 的身份 | 把 TLS 终端证书的信任与 Host 应用身份分开：前者看 TLS 由谁终止（Host 本身或前置代理），后者看 `host_id` 和 Host 指纹；直接 TLS 时可以核对两者一致，前置代理时不要求一致 | §13.10、§13.11、§13.12 |
| 5 | §0、§3.2 的 Web 行 | Web "只能当客户端……不能负责运行" | 当前 Web 版本只实现客户端；浏览器中的 runtime 作为以后的可行性验证项，不提前排除 | §13.7 |
| 6 | §8 iOS 构建 | 只写了"本地用 Expo dev build 跑模拟器和真机" | 写明构建环境、开发签名和真机条件；商店分发、TestFlight 和正式的 iOS CI 放到后面 | §13.13 |
| 7 | §4.1、§11 第 1 项 | 技术选型是建议，待决定 | 已确定：TypeScript + React Native／Expo；Web 通过 react-native-web 共享适合的代码；iOS 的平台适配用 Swift；Host、Core、Agents 保持 Python | §13.9 |
| 8 | §3.3、§11 第 8 项 | 设备内 runtime 的两条路径并列，先验证再选 | 优先验证嵌入 Python、复用可移植核心的路径，并列出依赖、进程模型、启动时间、内存和实时性的验证项；只有未通过的部分才考虑原生实现 | §13.8 |
| 9 | Roadmap 规划说明（不是日志） | Dream 产生的内容全部通过 Memory 提交路径写入，不建立 Dream 自己的存储 | Reflection 是承载 Dream 的独立插件，有自己的处理流程和存储。修改记忆仍然走 Memory 的写入路径，但这不再是 Dream 产物唯一的去处 | §15；中英 Roadmap 已改 |

### 12.2 本轮改动的文件

- `docs/ROADMAP.md`、`docs/ROADMAP-zh.md`：
  - v0.8.0 的摘要、顺序和待定事项；
  - 编号清单：原有的 EXE-01–09、RFL-01、QA-05 补充了说明，新增 EXE-10–15 和 RFL-05–09，状态都是 `planned`；
  - 规划说明"执行生命周期"中的标识与规则；
  - 新增规划说明"Reflection 与 Dream"；
  - 长期清单中 RFL-02、RFL-04 的说明。
- 本日志：加入开头的阅读说明，以及 §12–§17。

### 12.3 第二轮的检查

- `scripts/docs/check_docs.py`：101 份文档，0 个问题。它检查中英 Roadmap 的里程碑、编号、状态、优先级和日期是否一致，以及摘要的长度和链接。
- `git diff --check`：通过。
- 文档站：用与工作区一致的快照（在本地 clone 中提交）构建 AlphaAvatar-docs，指定 `PYTHON` 为项目的 Python 3.13。74 项测试通过、0 项失败；`check-export` 检查了 786 个地址；生成的 Roadmap 页面包含 EXE-10–15 和 RFL-05–09。
- 本轮没有改动代码，所以没有运行测试。暂存区为空。

## 13. 现行计划：avatar-app 第一批（第三轮更新）

### 13.1 摘要

- **范围不变：** App 基础框架 → 连接 Host → 配对授权 → 展示连接状态和 Avatar 状态。没有有效配置、Avatar 未启动或启动失败时，App 仍能连接 Host。
- **技术方向（已确定）：**
  - App 用 TypeScript + React Native（Expo）；
  - Web 通过 react-native-web 共享适合的代码；
  - iOS 的平台适配用 Swift；
  - Host、Core、Agents 保持 Python。
- **节点边界：** App 把运行 AlphaAvatar 的地方当作节点，第一批只实现"通过管理 API v1 连接的 Host"这一种。状态和接口不假定必须连接远端 Host。
- **分层与状态：** UI、状态、管理面、实时媒体、运行时事件和模型执行分层，互不阻塞。传输信任、Host 身份、授权、Avatar 运行、配置情况、能力可用这几种状态分别表达。
- **跨节点工作：** 每次调用有独立的调用标识。远端只做模型推理，还是受托执行一个子任务，所有者不同。所有权整体移交是 v0.8.0 的另一项机制。
- **设备内 runtime：** 优先验证嵌入 Python 的路径，验证项见 §13.8。本计划不重写后端，也不宣称现有 Host 已能运行在 iOS 上。
- **架构原则：**
  - 移动／设备端优先，全解耦、模块化、低延迟、无阻塞、纯异步、全双工实时；
  - 同一套 runtime 按设备资源、网络和加速器选择能力在哪里执行；
  - 设备既可以调用能力，也可以提供能力。
- **Web：**
  - 主要用于 Demo 和偶尔使用；
  - 使用完整 avatar-app 的 Web 版本，与其他平台共享业务实现，不另写 Demo 代码；
  - Demo 沿用原来的部署方式，运行时在开发机上（§13.16）；
  - `AlphaAvatar-web` 保持官网职责，不复用旧 Demo。
- **v0.8.0：** 持久执行、多设备连续使用、Reflection 与 Dream，作为后续的架构依据（§14–§16），第一批不实现。

### 13.2 现状要点

§1 的事实核对仍然有效，以下只列本计划依赖的要点。

- **`avatar-app/`：** 只有中英两份 README，会发布到文档站（`/architecture/app`）；不是 uv 工作区成员。
- **同一生态已用的技术：** TypeScript、React、pnpm、Geist 字体；Figma 变量与组件族（H03）；官网用 `livekit-client`。`AlphaAvatar-web` 保持官网职责，不复用旧 Demo。
- **Host 管理 API v1（第一批用到的部分）：**
  - 无需令牌：`GET /v1/host`（`host_id`、`api`、`version`、`url`、`tls`、`fingerprint`、`pairing.active`），以及设备发起和查询配对请求；
  - 需要 `manage`：`GET /v1/host/status`、`GET /v1/avatar`、`GET /v1/configs`；
  - 需要 `pair`：配对码、配对决定和设备列表。
- **Host 指纹：** 配置了 `management.tls` 时，取自证书叶子 DER 的 SHA-256；否则取自 `host_id`。用前置 TLS 代理时，Host 本身不持有证书。
- **Avatar 运行记录：** 包括 `target`（bundle 名或绝对路径，空表示默认 bundle）、`overrides`、`source`、`state`、`phase`、`failure`、读取的文件版本号、`restart_required`。
- **Figma：**
  - H00：同一个 App 覆盖 Web、桌面和 iOS；iOS 首个版本只做远程连接；
  - H01：各项连接状态要能单独观察；
  - H04、H05、H07：状态覆盖、配对、服务控制；
  - 四种尺寸的 D00–D11、M00–M17、P00–P11、MP00–MP11，以及 E00–E32。
- **runtime：**
  - "能力"现有三种含义：插件选择、推理方法、面向模型的语义能力，都在进程内，由配置选择；
  - 本地模型走 ONNX Runtime；LLM、STT、TTS 主要通过 Provider 插件调用远程服务；
  - Host 依赖 POSIX 进程管理（执行子进程、spawn 推理进程池）。

### 13.3 分层与异步

第一版 §2.1 和 §2.2 仍然有效，要点如下：

| 层 | 职责 | 第一批 |
| --- | --- | --- |
| UI（页面、组件） | 按状态快照渲染，发出意图；不做 I/O，不写平台分支 | 实现 |
| 应用状态 | 快照与纯函数状态机 | 实现 |
| 服务 | 连接监督、配对流程、轮询；请求、超时、取消、退避，结果写回 store | 实现 |
| 管理面客户端 | 有类型的 Host API v1 调用，统一映射错误，校验应答 | 实现 |
| 平台适配 | HTTP（含证书信任策略）、安全存储、前后台、网络；以后有媒体、设备探测、本地 runtime | HTTP、存储、生命周期、网络 |
| 实时媒体面 | 采集、RTC、播放；音频不经过 JS 线程 | 只留接口 |
| 运行时事件面 | 会话、Turn、输出、播放截止等信号 | 不做（Host 尚无事件流） |
| 模型执行 | 在节点上执行，永远不在 UI 线程 | 不涉及 |

- **所有权：** 每个异步工作只有一个所有者，并带有 `AbortSignal`；所有者销毁时，它名下的请求和定时器一并中止。
- **背压：** 同一资源同时只有一个请求在途；状态类数据只保留最新的快照；轮询间隔按状态调整，应用在后台时暂停。
- **重连：** 按指数退避加抖动重试；回到前台或网络变化时立即重试；会改变状态的请求不自动重发，结果未知时先查询。
- **资源释放：** 切换 Host、忘记 Host、进入后台时释放各自持有的资源。

### 13.4 统一 runtime、跨节点调用与所有权

**逻辑上的统一 runtime：**

- 统一的是这几样：
  - 契约：Core 的观测、Turn、Output，管理 API，推理请求的语义；
  - 所有权规则；
  - 能力的描述与选择方式；
  - 用户看到的状态语义。
- 各平台的实现可以不同：Python Host 运行在 Linux 和 macOS 上；设备内 runtime 优先嵌入 Python（§13.8）。

**节点：** 一个运行着 runtime、可以提供或使用能力的地方。节点有身份、版本、所在的设备，以及与其他节点之间的信任关系（今天是配对令牌和权限范围）。

**能力描述**（后续扩展；第一批只保留类型，默认 `unknown`）：

```text
capability     能力类型，沿用现有名称：插件类型、推理方法名、面向模型的能力名；
               远端模型推理记为 llm.generate，委托执行记为 loop.run（两者不同，见下）
implementation 插件名、模型 ID 与修订版本
node           提供它的节点；placement：this_device | peer_node | provider_api
contract       契约版本（RUN-22）
requirements   内存、存储、加速器（cpu、cuda、metal、ane、npu…）、所需网络
egress         数据是否离开本设备、发给谁、哪些类别
state          unknown | available | degraded | unavailable，以及原因
limits         并发上限；时延与吞吐只用实测值
```

**跨节点调用的标识**（修订第一版的第 1 项决定）：

```text
invocation_id  每次调用唯一，由调用方生成；重试时生成新的 invocation_id，并用 attempt_of 指向上一次
caller         调用方节点，以及发起这次调用的工作
idempotency_key 只用于会改变状态的调用
correlation    可选，按工作的性质填写：
               run_id      调用属于某次执行（Loop run、Dream run、定时 Context 的 run）时
               turn_id     只在工作属于一个已提交的 Turn 时，例如为这个 Turn 生成回复、执行它的工具调用
               source、segment 感知工作所处理的源（带代次）或语音段
               input_id、revision  turn-taking 评估所针对的输入
               context_id、episode_id、dream_id  后台工作
deadline       调用方给出的截止时间
```

| 工作 | 关联字段 | 不绑定 Turn 的原因 |
| --- | --- | --- |
| VAD | 源与代次（`PerceptionSourceRef`） | 在 Turn 之前持续运行在音频流上；一个片段的边界不是 Turn 的边界 |
| Turn 提交前的 STT | 语音段（`PerceptionSegmentRef`） | 转写时 Turn 还不存在；转写结果日后由 Turn 的输入成员关系关联 |
| turn-taking 评估 | `input_id`、`revision` | 评估的对象是一个提议中的输入，不是已提交的 Turn |
| 为 Turn 生成回复 | `run_id`、`turn_id` | 属于已提交的 Turn |
| 工具调用 | `run_id`、`call_id`，以及适用时的 `turn_id` | 工具结果按 `call_id` 配对，不按工具名 |
| 记忆整理、索引、嵌入 | `context_id`、`episode_id`，或者都不填 | 后台工作 |
| Dream 的阶段 | `dream_id`、`run_id` | 后台工作，可能跨多个 Episode |

- **取消：** 调用方按 `invocation_id` 取消，提供方停止并释放资源；取消之后到达的结果由调用方丢弃。提供方不自行重试。

**远端模型推理与委托执行**（修订第一版的第 2 项决定）：

| | 远端模型推理（`llm.generate`） | 委托执行（`loop.run`） | 执行所有权移交（v0.8.0 EXE-14） |
| --- | --- | --- | --- |
| 例子 | Provider 指向服务器上的模型服务（今天就能做） | 把一个有界的子任务（例如一次深度检索）交给另一个节点的 Loop；与 AGX-01 的子 Agent 相近 | 一个正在运行的 Context 整体迁到另一个节点 |
| Loop 由谁执行 | 所有者 | 所有者执行外层 Loop；受托节点执行子任务自己的 Loop | 移交之后由新的所有者执行 |
| Turn 的接收与提交 | 所有者 | 所有者 | 新的所有者；移交在安全点进行 |
| 上下文与历史 | 所有者组装；远端只拿到这一次请求的输入 | 所有者给出子任务需要的上下文快照；子任务的过程记录在受托节点；结果交回所有者，由所有者写入历史 | 通过权威存储访问（EXE-13），或者随移交迁移 |
| 工具授权 | 所有者；远端只返回工具调用的提议，由所有者核对、授权和执行 | 所有者授出受限的权限（工具清单、数据类别、时限），受托节点在这个范围内执行并记录 | 新的所有者沿用原授权；需要重新确认的项目要重新确认 |
| 输出 | 所有者经 OutputRuntime 发布 | 所有者发布；受托节点不直接向用户输出 | 新的所有者 |
| 失败时 | 请求失败；纯生成可以按策略重新生成，工具调用不自动重放 | 子任务失败或超时交回所有者处理；有副作用的步骤不自动重放 | 原所有者被租约隔离，不能继续写入 |

**所有权小结：**

- **运行时状态与会话：** 一次 Avatar 运行和它的会话、Turn、上下文、输出记录，由且只由一个节点负责。
- **任务：** 委托出去的子任务归受托节点执行，但它的结果、授权范围和对外输出归委托方。
- **持久数据：** 归 Avatar 工作区所在的节点（v0.8.0 EXE-13）。
- **资源：** 谁创建谁关闭；借用的共享服务不随借用方关闭。

### 13.5 三个场景

- **A：手机独立运行（后续阶段）。**
  - 所有者是手机上的设备内 runtime；采集、VAD、Smart Turn、STT、小模型、TTS、本地存储都在本机。
  - 断网时不受影响。资源紧张时降级并提示原因；模型加载失败时，对应能力标为 `unavailable`。
  - 需要先完成 §13.8 的验证。
- **B：手机使用本地能力，同时调用服务器上更强的模型。**
  - B1（现有机制即可）：服务器 Host 是所有者，手机是界面和媒体客户端。手机的本机预处理（例如 VAD）作为输入证据交给所有者，按源和语音段关联，不绑定 Turn。
  - B2（后续）：手机是所有者，服务器只做远端模型推理（`llm.generate`），Turn、上下文、工具授权和输出都留在手机。服务器断开时，正在进行的请求以失败结束；纯生成可以按策略改用本机模型重新生成，并提示用户；工具调用不重放。
  - 服务器也可以受托执行有界的子任务（`loop.run`），结果交回手机。
- **C：手机、电脑、服务器共享能力，其中一个节点断开。**
  - 分工：电脑上的 Host 是所有者（持有 Avatar 工作区）；服务器提供模型推理；电脑提供 GPU 上的 STT、TTS 和本地文件工具；手机提供界面与采集。
  - 服务器断开：只影响 `llm.generate`，有候选就切换，没有就暂停生成；感知和 Turn 接收照常。
  - 手机断开：电脑按会话策略处理（今天是 `finish_execution`）。v0.8.0 之后，执行可以继续，另一台设备重新接入（EXE-12）。
  - 电脑断开：手机显示不可达、状态未知；不把会话隐式转移到服务器，移交是 EXE-14 的机制。

| | 复用的现有契约 | 后续扩展 |
| --- | --- | --- |
| 管理与信任 | 管理 API v1、配对与令牌、权限范围、操作模型 | 能力共享的权限范围；Host 应用身份密钥（§13.12 第 5 项） |
| 能力 | 插件类型、推理方法名、`AvatarCapabilityName`、`plan_inference_runners`、Provider 插件 | 能力描述、节点上报（C01）、放置计划、`invocation_id` 调用 |
| 运行时 | Core 契约、AvatarRuntime 生命周期、取消与清理规则、不重放有状态的工作 | 设备内 runtime；v0.8.0 的执行生命周期 |
| 媒体 | LiveKit 后端 | App 媒体客户端（iOS 原生）；会话加入接口（C08、C09）；RTC-10 |

### 13.6 资源、网络、远端变化与数据外发

- **资源紧张：** 采集和轻量能力继续；重模型和视觉暂停或换更小的实现；能力标为 `degraded` 并给出原因。
- **断网：** 本机能力继续；依赖远端的能力暂停或切换到本机候选；每种能力分别显示状态，不笼统显示"离线"。
- **远端节点不可用：** 它提供的能力变为 `unavailable`，换到有序候选中的下一个，并说明改用了什么。
- **连接的 Host 不可达**（第一批就会遇到）：显示不可达、状态未知和上次看到的时间；旧状态不当作当前状态显示。
- **状态一致：**
  - 能力状态由提供方或所有者上报，App 不推测，不知道时显示 `unknown`；
  - 只在安全边界切换，不在一次工具调用中途切换；
  - 每次切换都在运行时状态中留下记录。
- **数据外发：**
  - 配对只授权管理，不授权数据处理；替其他节点处理音频、图像或记忆需要单独的授权，并按数据类别确认；
  - 能力描述中的 `egress` 写明数据发给谁、哪些类别；
  - 私有数据在所有者节点上按已接受的身份读取（AGENTS §11、§15）；
  - 设备令牌绑定设备，不跨设备同步；Provider 的 API 密钥只在 Host 上。

### 13.7 差距与平台限制

| 平台 | 当前 | 以后的可能（需要验证） | 限制 |
| --- | --- | --- | --- |
| Web | 第一批只实现客户端 | 浏览器中的 runtime：在 WASM 上运行 CPython（例如 Pyodide）承载可移植核心；模型用 WebGPU、WebNN 或 ONNX Runtime Web；放在 Worker 里，不阻塞界面。作为验证项保留，不提前排除 | 只在页面或 Worker 存活时运行；没有原始 socket；后台标签页会被限制定时器；存储有配额；受跨域、混合内容、证书和本地网络访问限制（§13.11） |
| 桌面 Linux | 运行完整的 Host（Linux 安装包） | — | — |
| 桌面 macOS | 从源码运行 Host | 安装包与服务桥（C02） | 尚无 macOS 安装包 |
| 桌面 Windows | 只能当客户端 | — | Host 依赖 POSIX 进程管理 |
| iOS | 只能当客户端 | 嵌入 Python 的设备内 runtime（§13.8） | 现有 Host 不能原样运行：没有子进程，spawn 推理进程池、进程组信号、Unix socket 进程间通信和 flock 单实例都不适用；后台会被挂起 |
| 纯设备端 | 不能 | 按 §13.8 验证 | 本地模型现在经 Python runner（ONNX Runtime CUDA／CPU）执行；LLM、STT、TTS 主要依赖远程服务 |

**分阶段路径：**

- **P0（第一批）：** App 框架、节点与端口边界、连接并配对 Host、状态展示。
- **P1：** 管理功能：按原文编辑配置、凭据、Doctor、启停；之后在 C04 的基础上做配置表单。
- **P2：** 交互：App 作为媒体客户端，iOS 用原生媒体。前提是 Host 侧有会话加入接口和运行时信号（C08、C09）。
- **P3：** 能力描述与上报；客户端的本机能力作为输入证据。
- **P4：** 设备内 runtime（按 §13.8 的结论）、纯设备模式、放置计划、`invocation_id` 调用。
- **P5：** 多节点协作，依赖 v0.8.0 的执行生命周期与 EXE-12–14。

### 13.8 设备内 runtime：优先验证嵌入 Python

- **路径：** 在 iOS 应用中嵌入 CPython 3.13（PEP 730 把 iOS 列为 tier 3），复用 Core、Agents 中可以移植的部分。模型推理与音频在 Swift 或原生库中执行，Python 只负责编排。
- **形式：** 这是第一批之后单独的验证（需要 review 同意），产出验证报告，不产出生产代码。
- **不通过时：** 只对不满足的部分考虑原生实现，例如热路径上的 VAD 帧处理，不整体重写。

| 验证项 | 内容 | 方法 | 判断依据（验证前确认具体数值） |
| --- | --- | --- | --- |
| 依赖 | 导入 `alphaavatar.core`、`alphaavatar.agents` 以及所选插件所需的全部包，逐个确认有没有 iOS 构建。重点：pydantic-core（Rust）、numpy、onnxruntime 的 Python 绑定、PyYAML 与 aiohttp 的 C 扩展、tiktoken（Rust）、lancedb（Rust）、Persona 用到的 torch（fbank）、openai/httpx | 从 `uv.lock` 和 `python -X importtime` 得到导入闭包，用 CPython 的 iOS 构建方式逐个编译 | 没有 iOS 构建的包都有替代：纯 Python 回退、换实现，或者移到原生层 |
| 进程模型 | 执行子进程改为进程内；推理进程池改为线程或原生队列（ONNX Runtime 推理时释放 GIL）；不需要进程组信号、Unix socket 和 flock；失去进程隔离后，runner 失败不能拖垮 runtime；取消改为协作式 | 在 macOS 上先用"无子进程"模式装配 AvatarRuntime，再到 iOS 上运行 | 生命周期、取消和清理的规则（AGENTS §7）在单进程中仍然成立；runner 失败可以被观察并恢复 |
| 启动时间 | 冷启动分段计时：解释器、导入、配置校验、模型加载、runtime 就绪。界面不等它：runtime 在后台线程启动，界面先显示"本机 runtime 启动中" | 在目标机型上，冷启动、热启动各测多次 | 界面可交互的时间不受影响；runtime 就绪时间可以接受 |
| 内存 | 解释器、导入后的常驻内存、每个模型的增量、峰值；后台时的内存 | Xcode Instruments | 在目标机型的内存上限（jetsam）以下留有余量 |
| 实时性 | asyncio 事件循环延迟的 p50 和 p99：从音频帧到达到 VAD 结果，从语音段结束到 Turn 决定；推理线程与事件循环之间的 GIL 争用；音频采集与播放回调不进入 Python，Python 只收到帧批次；发热降频后的表现 | 用固定样本重放，并在真机上测量 | 与桌面 Host 上同样样本的时延差在可以接受的范围内；Turn 决定不受推理线程拖累 |
| 能耗与发热 | 持续对话时的耗电和温度 | 真机长时间运行 | 温度状态变化时，能够按 §13.6 降级 |
| 分发合规 | 解释器和全部 Python 代码随应用打包，不在运行时下载可执行代码；包的体积 | 审查构建产物 | 符合应用商店的规则；体积可以接受 |

### 13.9 技术方向与项目结构

- **已确定：**
  - App：TypeScript + React Native（Expo，新架构）与 Expo Router；
  - Web：react-native-web 输出静态 SPA，与 iOS 共享适合共享的代码。不适合用 react-native-web 的个别部件（例如文件选择、部分无障碍行为）用 `.web.tsx` 单独实现，但仍挂在同一套状态和服务之下；
  - iOS：平台适配用 Swift（Expo Modules），包括钥匙串、证书信任策略，以及以后的媒体、设备探测和设备内 runtime；
  - Host、Core、Agents 保持 Python，不变。
- **桌面外壳：** 在本地安装与服务桥（C02）那一批决定。在此之前，桌面用户使用 Web 版本；桌面不是任何运行模式的中心。
- **其他：**
  - 状态：Zustand 存快照，状态机写成纯 TypeScript 函数；
  - 协议校验：zod 或 valibot，脚手架落地时定下一个；
  - 测试：jest-expo + Testing Library；以后的端到端测试，Web 用 Playwright，iOS 用 Maestro；
  - 包管理：pnpm，Node 版本固定在 `engines` 和 `packageManager` 中。

**目录树：**

```text
avatar-app/
├── README.md, README-zh.md      # 范围与边界；脚手架落地时更新
├── package.json                 # version 由 version.py 从根目录 VERSION 写入并检查
├── pnpm-lock.yaml
├── app.config.ts                # Expo 配置：名称、版本、iOS bundle ID、权限说明；原生工程由它生成，不提交 ios/
├── tsconfig.json, eslint.config.mjs, jest.config.ts
├── src/
│   ├── app/                     # 应用入口与路由（Expo Router），只做组装
│   ├── features/                # onboarding、hosts、pairing、status：页面组件与视图模型，不做 I/O
│   ├── ui/                      # tokens（Figma 变量）、8 个组件族、四种尺寸的布局
│   ├── state/                   # store 与纯状态机
│   ├── services/                # 连接监督、配对流程、轮询、退避
│   ├── protocol/                # Host API v1 的类型、校验器、错误码
│   ├── clients/                 # 管理面客户端
│   ├── nodes/                   # 节点端口：第一批只有 RemoteHostNode
│   ├── session/                 # P2 开始：会话控制与 MediaEngine 端口（第一批不建）
│   ├── device/                  # 平台与网络类型；P3 开始加入资源探测
│   └── platform/                # *.web.ts / *.native.ts：http、secure-store、lifecycle、network
├── modules/                     # Swift 的 Expo Modules：证书信任策略下的 HTTP（第一批）；以后有媒体、设备探测、runtime
└── tests/                       # unit、contract、integration（对真实 Host）、ui（四种尺寸）
```

**共享与原生：**

- 跨平台共享：`protocol`、`clients`、`state`、`services`、`nodes`、`features`、`ui`。
- 平台适配器：
  - HTTP：Web 用 `fetch`；iOS 用 Swift 的 URLSession，配合证书信任策略；
  - 安全存储：钥匙串；Web 用 IndexedDB 加 WebCrypto；
  - 生命周期：AppState；Web 用 `visibilitychange`；
  - 网络：NetInfo；Web 用 `online`／`offline` 事件。
- 只能原生实现（后续）：媒体引擎、设备探测、设备内 runtime；桌面外壳的安装桥。

### 13.10 页面、连接与状态

**页面与 Figma 的对应**（四种尺寸共用同一套页面和字段；Large、Laptop、Tablet 用 D 编号的设计，Mobile 用 M 编号的设计）：

| 流程 | Large／Laptop／Tablet | Mobile | 第一批的内容 |
| --- | --- | --- | --- |
| 首次使用 | D00、D01 | M00 | "远程 Host"和"安装指引"可用；"本机安装"（C02）在本版本不可用，附安装指引，不显示为可用 |
| Host 列表 | D10 | M17 | 每个 Host 一行：名称、远程或本机、Host 版本、合成状态，以及配置提示 |
| 添加并配对 | D03 | M01 | 地址、配对码、设备名称；分开核对"TLS 证书"和"Host 身份"；E04 等待批准，E03 过期，E02 被拒绝 |
| 连接失败 | E01、E02 | 同上 | 不可达和鉴权失败分开显示；"Host 已停止"（E21）无法与不可达区分时，合并为"不可达（可能已停止）" |
| Host 详情 | D11 | M05 | 分别列出各条状态轴；当前运行的配置来源；版本与兼容性；启停、Doctor、更新的按钮不在第一批，不显示 |
| Avatar 未就绪或失败 | E17、E28（只读） | ME17、ME28（只读） | 阶段、原因和 Host 给出的下一步 |
| 切换 Host | E22 | 同上 | 第一批没有媒体会话，切换时不需要确认；这里的切换只是换一个要管理的节点，与 v0.8.0 的切换交互设备（EXE-12）不是一回事 |
| 浏览器限制 | E32 | — | 跨域、混合内容、证书导致的连接失败 |
| Host 一侧的配对管理（可选的第 8 步） | P00–P11 | MP00–MP11 | 只在设备持有 `pair` 时显示 |

**各条状态轴：**

| 状态轴 | 取值 | 来源 |
| --- | --- | --- |
| 链路 | `unknown`、`checking`、`reachable`、`unreachable`（附上次看到的时间） | 传输层的结果 |
| 传输信任 | `plain_loopback`（只用于回环地址，包括 SSH 端口转发）、`system_trusted`（系统或浏览器信任的证书）、`pinned`（证书的公钥与用户确认过的 SPKI 固定值一致，仅原生端）、`untrusted`（证书不受信任，或公钥与固定值不符） | TLS 握手与本地记录 |
| Host 身份 | `new`（尚未配对）、`matches`（经当前可信的连接确认，与记录的 `host_id` 一致）、`changed`（经当前可信的连接确认，同一地址返回了别的 `host_id`）、`unverified`（传输不可信，只能显示上次记录的身份） | 可信连接上的 `GET /v1/host` 与本地记录 |
| 兼容 | `compatible`、`incompatible`（`api` ≠ 1，或应答不合规） | `GET /v1/host` |
| 授权 | `unpaired`、`pairing`、`authorized`（权限范围）、`rejected`（401：吊销或失效） | 配对流程与每个需要鉴权的请求 |
| Avatar | `unknown`（未连接或未授权时一律为它）、`stopped`、`starting`、`running`、`stopping`、`failed` | `GET /v1/avatar` |
| 配置情况（事实，不是一个"已配置／未配置"的判断） | 运行中的配置来源；bundle 数量；默认 bundle 有没有设置；最近一次失败的阶段与原因；`restart_required` | `GET /v1/avatar` 的 `run`、`GET /v1/configs` |
| 能力 | 第一批只有：管理（`manage`）、配对管理（`pair`）、Avatar 运行时（`running`）；Host 没有上报的能力一律不显示 | 权限范围与 Avatar 状态 |

**配置情况的显示规则**（修订第一版的第 3 项决定）：

| 事实 | 显示 | 不显示为 |
| --- | --- | --- |
| Avatar 正在运行，`run.target` 是一个文件路径，没有默认 bundle | "运行中 · 配置：文件 `<路径>`"；另起一行"未设默认 bundle：不带配置启动时需要指定" | "未配置" |
| Avatar 正在运行，使用一个非默认的 bundle | "运行中 · 配置：bundle `<名称>`" | — |
| Avatar 正在运行，使用默认 bundle | "运行中 · 配置：bundle `<名称>`（默认）" | — |
| Avatar 已停止，有 bundle 且设了默认 | "已停止 · 默认 bundle `<名称>`（尚未检查是否有效）" | "已配置、有效" |
| Avatar 已停止，有 bundle 但没有默认 | "已停止 · 有 N 个 bundle，未设默认" | "未配置" |
| Avatar 已停止，没有任何 bundle，这次 Host 运行中也没有启动记录 | "未发现 bundle（也可能使用应用主目录之外的配置文件）" | "未配置" |
| 最近一次启动在配置阶段失败 | "上次启动失败：配置 · 原因"，以及 Host 给出的下一步 | "配置无效"（是否有效以检查结果为准，检查放在后续批次） |

- **列表中的合成状态**按优先级取第一个满足的：Host 身份变化 > 传输不受信任 > 不可达 > 授权被拒 > 不兼容 > Avatar 失败 > 运行中 > 启动中／停止中 > 已停止。配置情况作为第二行提示，不参与这个优先级。
- **旧数据**一律标明"上次看到"，不显示为当前状态。

**TLS 证书信任与 Host 应用身份**（修订第一版的第 4 项决定；第三轮统一为 SPKI 公钥固定）：

- **两种部署方式都要支持：**
  - 直接 TLS：Host 配置了 `management.tls`，证书由 Host 自己提供；
  - 前置 TLS 代理：Host 只监听回环地址，代理终止 TLS，`management.url` 指向代理。

  两种情况下，客户端看到的都是"TLS 终端"的证书，它不一定属于 Host。
- **传输信任按 TLS 终端判断：**
  - 证书受系统或浏览器信任：只做常规校验（证书链与主机名），不固定。代理按期续签证书，或者换公钥重新签发，都不受影响。
  - 证书不受信任（例如自签名）：只有原生端可以继续。App 从证书中取出公钥信息（SubjectPublicKeyInfo，即 SPKI），计算它的 SHA-256，显示为"TLS 公钥指纹"。用户与证书持有方提供的值核对并确认后，App 把这个摘要保存为固定值（pin）。Web 端无法放行，只能说明原因。
  - 回环地址上的明文 HTTP：只用于本机上的 Host，包括通过 SSH 端口转发访问开发机（§13.16）。
- **固定值的比对：** 之后每次建立连接，都把对方证书的 SPKI 摘要与固定值比对。
  - 同一公钥重新签发的证书（续期，或者改了有效期、主题）：SPKI 不变，固定值仍然匹配，不需要用户确认。
  - 更换了公钥：SPKI 不同，属于固定值变化。传输标为 `untrusted`，App 不发送令牌，也不调用需要鉴权的接口。用户核对新的公钥指纹并确认后，App 才替换固定值。
- **Host 身份按 `host_id` 判断，与 TLS 由谁终止无关：**
  - 配对时，只在传输可信（`system_trusted`、`pinned` 或 `plain_loopback`）时读取 `GET /v1/host`，显示"Host 指纹"，供用户与 `alphaavatar host pair` 显示的值核对；
  - 配对成功后保存 `host_id`；
  - 之后每次建立连接，先确认传输可信，再核对 `host_id`：一致为 `matches`；不一致为 `changed`，不再发送令牌；
  - 传输不可信时，Host 身份标为 `unverified`。界面只显示"上次记录：<名称>（`host_id`）；当前连接无法确认"，不说"身份未变"。不可信连接上收到的 `/v1/host` 应答不作为身份依据。
- **两个指纹的关系：**
  - Host 指纹由 Host 计算：直接 TLS 时取自证书 DER 的 SHA-256，否则取自 `host_id`。它只用于配对时的人工核对，App 判断身份不依赖它。
  - 直接 TLS 时，App 可以对同一张证书按同样的算法计算。结果与 Host 指纹一致，就注明"证书由 Host 提供"。
  - 前置代理时两者无关，界面分别标明。
  - 同一公钥重新签发证书后，Host 指纹会变（它取自整张证书），固定值不变。App 只更新显示，不当作身份变化（§13.12 第 5 项）。
- **剩余的风险：** Host 身份目前没有密码学凭据，`host_id` 是公开的值。所以 Host 身份依赖传输可信，前置代理本身也能看到令牌。建议见 §13.12 第 5 项。

**第一批使用的接口：**

| 接口 | 用途 |
| --- | --- |
| `GET /v1/host` | 每次建立或恢复连接时先调用：身份、API 版本、TLS、配对是否开放 |
| `POST /v1/pairing/requests`、`GET /v1/pairing/requests/{id}` | 发起配对；每 2 秒轮询，批准后取得令牌 |
| `GET /v1/host/status` | Host 详情；用 `started_at` 判断 Host 是否重启过 |
| `GET /v1/avatar` | Avatar 状态与运行记录（配置来源、失败）；过渡状态 1 秒轮询一次，稳定状态 5 秒一次 |
| `GET /v1/configs` | bundle 列表与默认 bundle，作为配置情况的事实 |
| 可选（第 8 步）：配对码、配对决定、设备列表与吊销 | Host 一侧的配对管理 |

**超时、取消、重连等情况的处理：**

| 情况 | 处理 |
| --- | --- |
| 超时 | 身份查询 5 秒，需要鉴权的读取 10 秒，配对请求 10 秒；超时算作不可达，进入退避 |
| 取消 | 每个 Host 连接一个 `AbortController`；离开配对页面时中止轮询。Host 上没有撤回配对请求的接口，请求会到期自然失效 |
| 重连 | 按指数退避；成功后依次核对传输信任、Host 身份，再读取状态 |
| 令牌失效或吊销 | 401：授权标为 `rejected`，停止需要鉴权的轮询；显示 E02 与"重新配对"；新配对成功后才替换旧令牌 |
| 权限不足 | 403：只表示对应的能力不可用，不当作连接错误 |
| Host 重启 | `started_at` 变化，或者配对请求、操作返回 404：重新读取全部状态；重启前的配对请求已失效 |
| Host 身份变化 | `host_id` 不一致：标为 `changed`，不发送令牌，要求用户确认并重新配对 |
| 证书变化 | 同一公钥重新签发：固定值仍匹配，照常连接。公钥更换：传输标为 `untrusted`，Host 身份标为 `unverified`，不发送令牌，由用户核对新的公钥指纹后重新确认 |
| 重定向 | 在任何平台上都不跟随：设备密钥、配对码、令牌和请求体都不能到达 Host 地址所指向的另一个地址。Web 与 Node 的 `fetch` 以 `redirect: "manual"` 在跟随之前停下；React Native 的 `fetch` 会自行跟随，所以 iOS 上 Host 调用只走 Swift 传输层（第 5 步），它在 URLSession 跟随之前拒绝。App 显示"该地址重定向到 <来源>"，由用户确认新的地址，再从身份核对开始 |
| 切换 Host | 中止旧 Host 的请求和定时器；旧 Host 上的 Avatar 不受影响 |
| 前台与后台 | 进入后台时暂停；回到前台时立即核对状态；第一批不在后台运行任何工作 |
| 配对中途应用被杀掉 | `device_key` 和请求 ID 存在安全存储中，重启后继续轮询；如果在收到令牌之后、存储之前被杀掉，只能重新配对 |

### 13.11 平台接入限制

| 限制 | 实际情况 | 第一批的处理 |
| --- | --- | --- |
| 浏览器跨域 | Host 只对 `management.origins` 中的来源返回跨域头，这个设置只能编辑设置文件 | 开发环境把 `http://localhost:8081` 加入 `origins`；E32 中显示要加入的来源 |
| 跨域失败与网络错误 | 浏览器中两者都表现为 `fetch` 抛出 TypeError | 失败时同时列出两种可能的原因 |
| HTTPS 页面访问 `http://127.0.0.1` | Chromium、Firefox 把回环地址视为可信来源；Safari 的行为与 Chrome 的本地网络访问授权，以当前版本的实测为准 | 第一批的 Web 版本运行在本机开发服务器上，经 SSH 端口转发访问开发机上的 Host（§13.16）；Demo 的托管方式在 P2 之前确定 |
| 浏览器中的 TLS | 只接受浏览器信任的证书；自签名证书会让 `fetch` 直接失败，网页也读不到证书 | Web 连接远程 Host 时要求受信任的证书（Host 直接提供或通过代理）；文档说明 |
| 原生端的 TLS | iOS 默认要求系统信任的证书；可以在 URLSession 中自定义信任评估：系统信任的证书照常校验，不受信任的证书按 SPKI 固定值比对（§13.10） | 第 5 步：Swift 模块 |
| iOS 本地网络权限 | iOS 14 起访问局域网设备时系统会请求授权，需要 `NSLocalNetworkUsageDescription`；开发版本从 Mac 上的 Metro 加载代码也受它影响 | 在 Expo 配置中写好说明；被拒绝时显示原因和系统设置的入口 |
| 令牌存储 | iOS：钥匙串，`AfterFirstUnlockThisDeviceOnly`，不随 iCloud 同步。Web：IndexedDB 加不可导出的 WebCrypto 密钥，只能防止直接读取磁盘，不能防止脚本注入；配合严格的 CSP | 第 3 步。Web 主要用于 Demo 和偶尔使用，所以默认只在本次浏览器会话中保留令牌；"在此浏览器记住"是用户主动选择的选项，选中时才用 IndexedDB 加 WebCrypto 长期保存 |
| 前台与后台 | iOS 应用进入后台不久就会被挂起；浏览器的后台标签页会被限制定时器 | 进入后台时暂停，回到前台时核对状态；后台音频在 P2，届时需要 `UIBackgroundModes audio` |
| 浏览器中的 runtime | 尚未验证（§13.7） | 第一批不涉及，也不排除 |

### 13.12 后端与平台接口的缺口

只列出，不修改 Host。与第一版 §7 相比，第 5 项改写，第 11、12 项为第四轮新增（§13.17）。

| # | 缺口 | 证据 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| 1 | 跨域来源只能写在设置文件中 | `_cors` 读 `config.origins`；`host start` 只有 `--bind`、`--port` | 第一次使用 Web 版本时要手工编辑设置 | 给 `host start` 加 `--origin`，或在 `host pair` 的输出中提示；只供本机用户使用 |
| 2 | 没有状态推送 | `/v1/avatar`、`/v1/host/status` 不支持 `?wait` | 只能轮询 | P2 之前加入事件流，或让这两个路由支持 `revision` 加 `?wait` |
| 3 | 配对请求：没有长轮询、不能撤回、令牌交付没有确认 | `poll()`；没有撤回的路由；令牌在第一次读取时清除 | 每 2 秒轮询；"取消配对"只能停止轮询；客户端在收到令牌后崩溃，只能重新配对 | 加 `?wait`、设备一侧的撤回、交付后的确认 |
| 4 | 设备不能查询自己的信息 | `/v1/devices` 需要 `pair` | 只持有 `manage` 的设备只能依靠配对时记下的信息 | `GET /v1/devices/self` |
| 5 | Host 应用身份没有密码学凭据 | Host 指纹在直接 TLS 时取自证书，否则取自公开的 `host_id`；前置代理时客户端无法从 TLS 确认 Host 身份 | Host 身份依赖 TLS 终端可信；代理能看到令牌；同一公钥重新签发证书也会改变 Host 指纹 | Host 持有自己的身份密钥对，`/v1/host` 对客户端给出的随机数签名；App 固定这把公钥，Host 身份就与 TLS 由谁终止无关。Host 指纹改为取自身份公钥或证书的 SPKI，并在应答中给出完整的摘要 |
| 6 | 身份中没有平台、功能和能力 | `identity()` 的字段（C01 部分完成） | 只能按 API 版本和权限范围决定显示什么 | 按 C01 补充；能力上报与 ARCH-01 一起设计 |
| 7 | "已停止"和"不可达"无法区分 | 没有控制器（H07） | E21 只能合并显示 | 等独立的控制器 |
| 8 | 没有会话加入接口 | dispatch 需要服务端签发房间令牌；管理 API 中没有（C08、C09） | 交互批次的前提 | 由 Host 签发会话令牌，P2 之前完成 |
| 9 | 兼容性只有一个整数 | `api: 1` | 升级到 v2 时，App 无法知道 Host 支持的范围 | 给出支持范围，或按功能声明 |
| 10 | 监听所有地址且没有设置 `url` 时，地址未知 | `host.md` | 用户要自己输入地址 | 文档说明；以后通过发现机制解决 |
| 11 | 局域网入口没有自动 TLS | 监听非回环地址必须配置 `management.tls`（证书和密钥文件）；Host 不会自己生成 | 普通用户无法在不运行证书命令的情况下让 iPhone 连上 Mac 上的 Host | Host 首次监听局域网地址时自动生成并保存自签名证书和密钥（0600），SPKI 摘要放进邀请 |
| 12 | 没有连接邀请 | `host pair` 只在终端显示 URL、配对码和指纹；没有二维码或链接，也没有邀请格式 | 用户要手动输入地址和配对码 | Host 生成 §13.17 所述的邀请（二维码与深链），内容只含入口、有期限的配对信息和身份校验材料 |

### 13.13 版本、构建与 iOS 开发构建

- **版本：**
  - 只有一个来源，就是根目录 `VERSION`。扩展 `scripts/maintenance/version.py`，同时写入并检查 `avatar-app/package.json` 的 `version`；`app.config.ts` 从这里读，并生成 iOS 的 `CFBundleShortVersionString`；
  - iOS 构建号（`CFBundleVersion`）是构建身份，不是版本，同时记录 git SHA；
  - App 与 Host 按 `api` 判断兼容，产品版本只用于显示。
- **仓库检查与 CI：**
  - 新增 `pnpm --dir avatar-app install --frozen-lockfile`、`typecheck`、`lint`、`test`，放进 `quality.yml` 中按路径过滤的 App 任务；
  - 集成测试放在已装好 Python 工作区的任务之后，对 `alphaavatar host start` 起的真实 Host 运行（是否接受这部分 CI 时间待决定）；
  - 这些检查都在 Linux 上运行，不需要 iOS 构建。
- **iOS 开发构建（第一批）：**
  - **构建环境：**
    - 一台 Mac，装有所选 Expo SDK 支持的 Xcode、命令行工具和 CocoaPods，以及 Node、pnpm。当前的开发服务器是 Linux，不能构建 iOS，所以 iOS 构建和真机步骤要在你的 Mac 上执行；
    - 用 `expo prebuild` 根据 `app.config.ts` 生成原生工程，不提交 `ios/`；用 `expo run:ios` 构建到模拟器或真机；
    - 不使用 Expo Go，因为它加载不了自定义的 Swift 模块；EAS 云构建不是必需的。
  - **开发签名：**
    - 在 Xcode 中登录 Apple ID，用 Personal Team（免费）或付费的 Apple Developer Program 账号签名；
    - bundle ID 用开发专用的，例如 `io.alphaavatar.app.dev`（待定）；
    - 第一批不需要特殊的 entitlement（钥匙串用默认的访问组，不用推送、后台模式和 App Groups），所以 Personal Team 就够。代价是描述文件 7 天过期，需要重新签名，设备数量也受限制。
  - **真机条件：**
    - iPhone 的系统版本不低于所选 Expo SDK 的最低要求，写进 `app.config.ts`；
    - 开启开发者模式（iOS 16 起需要）；用 Personal Team 时，还要在设置中信任开发者证书；
    - 开发版本运行时，从同一局域网内 Mac 上的 Metro 加载代码，所以手机、Mac 和 Host 要在同一局域网；
    - Host 监听局域网地址时必须用 TLS（直接 TLS 或代理）；需要授权本地网络权限。
    - 开发机只开放 SSH（§13.16），iPhone 不能直接访问开发机上的 Host。真机联调用 Mac 上从源码运行、带 TLS 的 Host，或者给开发机增加一个 TLS 入口；后者会改变现有部署，待决定（§17）。
  - **模拟器：** 与 Mac 共享网络，可以连接 Mac 本机回环地址上的 Host；Mac 用 SSH 端口转发后，也可以连接开发机上的 Host。适合日常开发。
  - **后置：** TestFlight、App Store 分发、签名证书的管理，以及在 macOS runner 上的 iOS CI。
- **文档：** 脚手架落地时，更新 `avatar-app/README*.md`（会发布，需要构建文档站）、AGENTS §3 的 App 一行和 §21 的路由；CONTRIBUTING 补充 App 的检查命令与 iOS 开发构建的条件。

### 13.14 第一批的实施步骤

每一步单独提交 review。iOS 一栏的联调在你的 Mac 和 iPhone 上进行，结果记进日志。

| 步骤 | 交付物 | 必要的测试 | 真实 Host 联调标准 |
| --- | --- | --- | --- |
| 1. 框架与工具 | Expo 工程（TypeScript strict）、pnpm、lint、typecheck、jest；`version.py` 接入 App；CI 任务；README | `version.py check` 能发现 App 的版本不符；CI 全绿；Web 和 iOS 模拟器都能打开空壳，不显示假数据 | iOS：在 Mac 上 `expo run:ios` 构建到模拟器，并用开发签名装到真机 |
| 2. 协议与管理面客户端 | `protocol/`、`clients/`、Web 的 HttpTransport、错误映射 | 每种错误码与传输错误的映射；容忍未知字段；用从真实 Host 记录的应答做契约测试 | 集成测试：对临时主目录中的 `alphaavatar host start` 读取身份；用 `host pair --approve` 完成一次配对；读取状态 |
| 3. Host 列表与安全存储 | Host 列表、钥匙串与 Web 存储、忘记 Host | 令牌不出现在日志和状态快照中；忘记 Host 后没有残留 | — |
| 4. 连接监督与各条状态轴 | 轮询、退避、取消、前后台、重启、身份变化、证书变化 | 用假时钟测试：退避序列、single-flight、切换 Host 时中止请求、401 停止轮询、`started_at` 变化后重新读取、`host_id` 变化或证书不符时不发令牌 | 运行中重启 Host，App 识别为重启并恢复；`host devices --revoke` 后显示 E02；停止 Host 后显示不可达，再启动后恢复 |
| 5. 设备一侧的配对与传输信任 | 以连接邀请（扫码或打开链接）为主、手动地址为兜底的配对流程：D03/M01、E02–E04；Swift 的 HTTP 模块：系统信任的证书照常校验，不受信任的证书按 SPKI 固定值比对，并在 URLSession 跟随重定向之前拒绝 | 配对状态机：过期、拒绝、失效、Host 重启后 404、中途重启后继续；邀请的解析与过期；SPKI 摘要和 Host 指纹的算法各自与参考实现一致（测试证书）；直接 TLS 时注明证书由 Host 提供，代理时分开显示；传输不可信时 Host 身份为 `unverified`；真机上对 301/302/303/307/308 跳到另一个地址时，目标收不到设备密钥、配对码和令牌 | 普通用户路径：Mac 与 iPhone 在同一 Wi‑Fi，扫码、确认、在 Mac 上批准、保存并自动重连，全程不用 SSH、YAML 或证书命令（需要 §13.12 第 11、12 项）。另外：同一公钥重新签发证书，照常连接；换公钥，App 不发送令牌，身份只显示上次记录，确认新的公钥指纹后才恢复；前置代理续签受信任的证书，照常连接。Web 经 SSH 端口转发对开发机上的 Host 配对，只是开发者的验证方式 |
| 6. 页面 | D00/M00、D01、D10/M17、D11/M05、E01/E02/E17/E28/E32；tokens 与组件族；四种尺寸的布局 | 每种状态组合显示正确的原因和下一步；四种尺寸的快照；键盘与焦点；没有上报的能力不显示 | 见下面的配置情况验收 |
| 7. 整体联调与记录 | 联调脚本、清单与结果 | App 的全部检查通过；Host 侧的测试不受影响 | 开发机上运行 `alphaavatar host start`（只监听回环地址），经 SSH 端口转发，用 Web 版本走完首次使用、配对和状态展示；两个 Host（两个主目录、两个端口）之间切换互不干扰；iOS 前后台切换后状态正确；四种尺寸与 Figma 对照 |
| 8.（可选）Host 一侧的配对管理 | P00–P11/MP00–MP11（需要 `pair`） | 生成、批准、拒绝、过期、失效、生成失败；没有 `pair` 时不显示 | 一台 App 批准另一台 App 的配对请求 |

**配置情况的验收（第 6、7 步）：**

1. 空主目录，`alphaavatar host start`：能连接、能配对；显示"未发现 bundle"，不显示"未配置"。
2. 同一个 Host 上，`alphaavatar start /abs/path/config.yaml`（显式配置，没有默认 bundle）：Avatar 显示为运行中，配置来源是这个文件，另有"未设默认 bundle"的提示；列表中的合成状态为"运行中"。
3. 用一个非默认的 bundle 启动：显示 bundle 名，不标"默认"。
4. 用一个会在配置阶段失败的配置启动：显示"上次启动失败：配置 · 原因"和下一步，不断言配置"无效"。
5. Avatar 运行期间保存了它读取过的文件：显示 `restart_required`。

能运行的 Avatar 需要可用的 LiveKit 服务（例如本机的 LiveKit 开发服务器）和配置所需的凭据。这与 Host 阶段尚未完成的真实 LiveKit 验收（Host 日志 §14.3）是两回事，App 的这一项只验证状态显示。

### 13.15 后续批次与 v0.8.0 的衔接

- **管理功能（P1）：**
  - 配置：先用现有的 `GET`／`PUT` 按原文编辑（D20），冲突显示 D15/M12；C04 完成后再做表单（D04–D06）；
  - 凭据：`GET`／`PATCH /v1/credentials`；
  - Doctor：`POST /v1/doctor` 加 `?wait=`；
  - 启停：`POST /v1/avatar/start|stop` 加 `Idempotency-Key`，结果未知时先查询。
- **交互（P2）：**
  - 需要会话加入接口和运行时信号；
  - `session/` 实现 `MediaEngine`：Web 用 `livekit-client`，iOS 用 LiveKit 原生 SDK；
  - 输入暂停、播放停止、模型执行三者互不影响。
- **v0.8.0 之后：**
  - 会话只是接入执行（EXE-01）。换设备时，原 Episode 仍活跃就沿用，已结束就新建 Episode 并保留 `context_id`（EXE-12，§14.6）。App 的会话层按"接入／断开"设计，不把会话结束等同于 Avatar 停止；
  - 数据归权威存储（EXE-13），App 不在本地保存另一份 Memory 或 Reflection 数据；
  - 执行所有权的移交（EXE-14）只出现在 runtime 之间，App 只显示它的状态和结果。
- **设备内 runtime（P4）：** 按 §13.8 的结论，在 `nodes/` 中加入 `LocalRuntimeNode`，并加入设备探测。Host 列表中的"本机"只在 runtime 确实存在时出现。

### 13.16 Web 的用途与部署

- **用途：** 主要用于 Demo 和偶尔使用。
  - 使用完整 avatar-app 的 Web 版本，与其他平台共享业务实现，不另写 Demo 代码；
  - `AlphaAvatar-web` 保持官网职责，不复用旧 Demo；旧 `/demo` 的停用随 WEB-09 处理。

**现有部署**（2026-11-30 在开发机上只读核对）：

| 项 | 现状 | 依据 |
| --- | --- | --- |
| 运行时 | Host 和 Avatar 运行在开发机上。`DEPLOY.md` 给出的方式是 systemd 服务 `alphaavatar-demo`，或前台脚本 `examples/scripts/start_alphaavatar_demo.sh`；两者都运行 `alphaavatar start examples/agent_configs/roles/demo.yaml`，读取 `.env.demo` | `DEPLOY.md`、脚本；`.env.demo` 中有 LiveKit 和模型的变量，只看了变量名。核对时没有 Host 在运行，`/etc/systemd/system/` 下也没有安装这个服务单元 |
| RTC | LiveKit Cloud（`wss://…livekit.cloud`）；Host 以 dispatch 模式，按 `avatar.name` 注册 | `.env.demo` 与官网 `.env.local` 中 `LIVEKIT_URL` 的主机后缀，只看了后缀 |
| 入站入口 | 开发机有公网地址，但只监听 22 端口（SSH）。没有反向代理（没有安装 nginx 或 caddy），没有 TLS 证书，也没有对外的 HTTP 服务。Host 主动连出到 LiveKit，不需要入站端口 | `ss -ltn`、`which nginx caddy` |
| 前端与令牌 | 旧 Demo 是官网的 `/demo` 页面。官网 `www.alphaavatar.ai` 托管在 Vercel，由它的 `/api/demo-session` 用 LiveKit 凭据签发房间令牌，并带上分派到 `NEXT_PUBLIC_AVATAR_NAME` 的设置 | DNS 解析到 Vercel；`app/api/demo-session/route.ts` |

**部署计划**（沿用现有架构）：

- **运行时：** 仍在开发机上，用 `DEPLOY.md` 的 systemd 服务或现有脚本启动；RTC 仍用 LiveKit Cloud 的 dispatch，不开新的入站端口。
  - 唯一的变化：为了让 App 能管理，常驻的入口改为 `alphaavatar host start`，再在它上面启动 Demo 的 Avatar。服务单元的 `ExecStart` 相应改为 `host start`，这与 `docs/cli/host.md` 的建议一致。
- **第一批（管理：连接、配对、状态）：**
  - Host 的管理接口只监听开发机的 `127.0.0.1:8091`，不对外开放；
  - 用 `ssh -L 8091:127.0.0.1:8091` 转发到自己的电脑；Web 版本运行在本机的开发服务器（`http://localhost:8081`）上，并把这个来源加入 Host 的 `management.origins`；
  - 浏览器和 Host 都在回环地址上，所以不需要 TLS，也不会被当作混合内容拦截。但 `http://localhost:8081` 与 `http://127.0.0.1:8091` 仍是不同的来源，跨域照常存在：由 Host 的来源白名单 `management.origins` 放行，前面一步已经把这个来源加了进去；
  - Mac 上的 iOS 模拟器可以用同样的转发；iPhone 真机见 §13.13。
- **Demo（交互，P2 之后）：**
  - 前端换成 avatar-app 的 Web 版本（静态 SPA）。访客只使用交互，不使用管理接口。
  - 有两件事要在 P2 之前确定（§17），它们都会改变或扩展现有部署，所以这里只列出，不擅自决定：
    - Web 版本由哪里提供：原来的前端在 Vercel，开发机上没有 HTTP 入口；
    - 访客的会话令牌由谁签发：原来由官网的接口签发，现在不复用它。按 §13.12 第 8 项应由 Host 签发，但那需要一个访客能访问到的入口。
- **不做的：**
  - 不写 Demo 专用的代码；
  - 管理接口不对公网开放；
  - 不在开发机上新增反向代理、证书或域名，除非上面的决定需要。

### 13.17 普通用户的连接方式（配对实施前完成的设计）

**原则：** 安装 App 之后，连接只走产品流程，不要求使用者执行 SSH、编辑 YAML 或运行证书命令。SSH 只是开发者联调的方式（§13.16），不是普通用户的默认方式。

| 场景 | 用户的流程 | Host 一侧 |
| --- | --- | --- |
| 个人设备连接 Host | 扫码或打开连接邀请 → App 显示 Host 的名称、地址和指纹，由用户确认 → 发起配对，等待 Host 一侧批准 → 保存连接，之后自动重连。手动输入地址作为兜底 | 生成邀请（二维码或链接），提供可达的入口；局域网自动发现以后再加 |
| 异地 Host | 与上面相同 | 先准备一个可达的安全入口（见下） |
| 公开 Demo | 打开链接 → 进入完整 App 的体验入口 → 取得有限的会话交互凭证 → 交互 | 签发有限的会话凭证；访客不配对，也不获得 Host 的管理权限 |

**连接邀请（二维码或链接）的内容：**

- **包含：**
  - 可达的入口：Host 管理 API 的 URL；同时有多个地址时，附上备选地址；
  - 有期限的配对信息：一次性配对码、过期时间和代次，沿用 Host 现有配对码的规则（10 分钟、新码使旧码失效）；
  - 身份校验材料：`host_id` 和 Host 指纹；入口使用不受系统信任的证书时，还有 TLS 公钥的 SPKI 摘要。这样 App 扫码时就拿到固定值，用户不必手动核对一长串指纹；
  - 邀请格式的版本。
- **不包含：** 长期管理令牌、设备令牌、Provider 密钥或任何凭据。
- **形式：** App 的深链 `alphaavatar://pair?…`（App 已注册 `alphaavatar` scheme），同样的内容也显示为二维码。给 Web 版本用的链接把这些内容放在 `#` 之后，不会出现在服务器的访问日志中。
- **有效期：** 邀请随配对码一起过期；配对码被使用、被拒绝或被新码替换后，邀请也随之失效。
- **边界：**
  - 二维码不能代替网络连通、TLS 和授权：扫码之后，App 仍要连上入口、通过传输信任和 Host 身份的核对（§13.10），再等待批准；
  - 入口不可达时就显示不可达，不因为拿到了邀请就认为能用；
  - 拿到邀请的人可以发起配对请求，但仍要 Host 一侧批准，两端也都显示设备指纹，所以邀请只应私下分享（与 Figma P02 一致）。

**首条真机验收路径：Mac 与 iPhone 在同一 Wi‑Fi**

- Host 运行在 Mac 上（目前从源码运行；还没有 macOS 安装包）。
- 要让普通用户走通这条路径，Host 需要自己做到下面三件事，目前都还不能（§13.12 第 11、12 项）：
  1. 局域网入口的 TLS：监听局域网地址必须有 TLS，又不能要求用户运行证书命令，所以由 Host 自动生成自签名证书和密钥并妥善保存（文件权限 0600），把 SPKI 摘要放进邀请；
  2. 生成邀请：`alphaavatar host pair`（以及以后 App 中的 P02）输出二维码和链接；
  3. 选出可达的局域网地址作为邀请中的入口，多个网卡时列出备选。
- **验收：**
  - iPhone 上的 App 扫码，显示 Host 的名称和指纹；在 Mac 上批准；App 保存连接；
  - 之后关闭再打开 App、Host 重启、Mac 休眠后唤醒，App 都能自动重连；
  - 全程使用者没有执行 SSH、编辑 YAML 或运行证书命令。

**异地 Host 的安全入口**（建议；本轮不改任何网络入口）：

| 方案 | 做法 | 部署影响 |
| --- | --- | --- |
| 前置 TLS 反向代理加域名证书 | Host 只监听回环地址；反向代理终止 TLS（例如能自动申请证书的 Caddy），`management.url` 指向它 | 需要域名和 DNS、在安全组中开放 443 端口、一个常驻的代理进程；证书受系统信任，Web 版本也能用 |
| Host 直接 TLS 加自签名证书 | Host 监听公网地址并持有自己的证书，邀请中带 SPKI 摘要 | 需要开放端口；浏览器不信任自签名证书，所以 Web 版本不能用，只适合原生 App |
| 外连隧道或叠加网络 | 例如 Cloudflare Tunnel 或 Tailscale：Host 主动连出，不开放入站端口 | 依赖第三方服务；与开发机"只开放 SSH"的现状相容；证书由服务提供 |
| SSH 端口转发 | 只用于开发者联调 | 不作为普通用户的方式 |

开发机目前只开放 SSH，选哪一种列为待决定事项（§17）。

**公开 Demo：**

- 访客打开链接，进入完整 App 的体验入口（Web 版本），不需要配对，也不获得 Host 的管理权限。
- 访客拿到的是有限的会话交互凭证：只能加入交互会话，有有效期，也限制次数或时长；不能读取配置、凭据或 Doctor。
- 凭证由谁签发、Web 版本托管在哪里，仍是 §17 第 3 项。Host 侧需要一个会话加入接口（§13.12 第 8 项），可以按 Demo 的策略签发。
- Demo 会话结束只结束这一次接入，不等于 Avatar 停止（v0.8.0）。

**对第一批步骤的影响：**

- 第 1、2 步（本轮）不受影响。
- 第 4、5 步（连接监督与配对）实施前，先确定邀请的格式以及 Host 侧如何配合。第 5 步的验收以邀请流程为主，手动地址为兜底。
- 局域网自动发现（Bonjour）、通用的发现与穿透系统不在第一批。

## 14. v0.8.0：执行生命周期语义

这是后续批次的架构依据，不在第一批中实现。Roadmap 的规划说明"执行生命周期"与本节一致。

### 14.1 标识

| 标识 | 含义 | 边界 | 现状 |
| --- | --- | --- | --- |
| `avatar_id` | 持续存在的 Avatar 身份 | 跨 Episode、会话、Context 不变 | 已有 |
| `episode_id` | Avatar 一次活跃、清醒的运行周期 | 按 §14.3 的条件结束；不由单个用户断开直接结束 | 已有，但没有这一生命周期 |
| `session_id` | 一次交互接入 | 结束不等于 Avatar 停止 | 已有，现在也兼作感知与推理的执行域（EXE-01 要把两者分开） |
| `context_id` | 一项持续工作的上下文 | 继续同一任务时不变，可以跨会话和 Episode | 已有，但不持久 |
| `parent_context_id` | 派生任务所来自的 Context | 只在派生时设置 | 已有字段 |
| `run_id` | 一次实际执行 | 一个 Context 或 Dream 可以有多次；每次恢复都是新的一次，关联到上一次 | 今天只标识一次 Loop Run（EXE-04 扩展） |
| `dream_id` | 一次 Dream | 不与 Episode 绑定；跨多次 run；可以处理多个 Episode 的材料；运行 Dream 不创建 Episode | 正式引入（EXE-07） |
| `invocation_id` | 一次跨节点调用（§13.4） | 每次调用、每次重试各一个 | ARCH-01 的后续部分，不在 v0.8.0 |

**执行关联：**

- 一条记录说明哪个 Context 或 Dream 的哪次 run 在什么时候执行，并写明关联的种类：首次执行、继续、恢复或移交。
- 记录中的 `episode_id` 是执行发生时所在的 Episode，**可以为空**，例如 Avatar 休眠时运行的 Dream。
- 它与 Dream 所处理材料的来源 Episode 是两回事，后者记在 Dream 的材料引用中（§15.5）。
- Context 与 Episode 之间是多对多的关系，由这些记录连接，不在 Context 上记一个"当前 Episode"。

### 14.2 Context 的继续与派生（EXE-10）

| | 继续同一个未完成任务 | 派生新任务 |
| --- | --- | --- |
| `context_id` | 保留 | 新建 |
| 关联 | 新增一条执行关联，指向下一个 Episode，种类为"继续" | `parent_context_id`，或者一条明确的来源关系（来源可以是 Context、Turn、`dream_id` 或记忆记录），种类为"派生" |
| 历史 | 同一份历史继续累积 | 新的历史；只通过关联引用来源 |
| 权限 | 沿用原有授权；按策略需要重新确认的，到时再确认 | 不自动继承工具授权，按策略重新授予 |
| 恢复 | 从这个 Context 最新的检查点恢复 | 独立恢复 |
| 例子 | "明天接着整理这份资料" | Dream 发现一项需要跟进的事，创建一个提醒任务（来源为 `dream_id`） |

两者都不叫"继承 Context"，否则恢复、权限和历史追踪会混在一起。

### 14.3 Episode 的结束条件（EXE-02）

三个条件同时满足时，Episode 才结束：

1. **有效交互已经超时：** 在配置的时间窗内，没有被接受的用户输入，也没有接入会话上的有效活动。只是连接还在，不算有效交互。
2. **没有待处理的输入：** 没有已接收但尚未接纳的输入，没有仍在转写截止时间内等待的语音段，也没有等待接纳的 Turn。
3. **没有必须继续、尚未到安全暂停点的工作：** 例如一个正在进行、带副作用的工具调用。标记为"必须继续"的任务要先到安全点。

Episode 结束时：

- 正在运行、已到安全点的 Context 暂停（留下检查点）或进入等待；
- 定时 Context 保持等待；
- 按配置评估 Dream 是否可以运行。评估不等于必须启动，Dream 也不必在下一次唤醒前完成。

### 14.4 定时 Context（EXE-11）

- **等待时：** 等待定时触发的 Context 持久保存，状态为"等待"，带有触发条件；它不让当前 Episode 保持开启。
- **触发时：**
  - Avatar 清醒时，在当前 Episode 中运行；
  - 否则先唤醒（EXE-06），进入新的 Episode。
  - 两种情况都新增一条执行关联。
- **区分：** Context 存在不等于正在运行。界面和状态要分清"等待中"和"运行中"。

### 14.5 后台工作与抢占（EXE-15）

- **适用范围：** 交互之外的工作，包括定时 Context、Dream、记忆整理和索引，共用一套 runtime 机制：
  - 优先级：前台交互 > 必须继续的工作 > 定时 Context > Dream 及其他整理工作；
  - 预算：时间、模型调用的 token 与费用、能耗；
  - 抢占：新的有效输入到达时，runtime 向后台工作发出信号；后台工作在下一个安全点让出，并留下检查点。这是协作式的，一个模型调用可以取消，带副作用的步骤要等它完成；
  - 平台执行时段：桌面和服务器上随时可以运行；手机上只在系统给出的时段内运行（§15.8）。
- **边界：** runtime 只负责什么时候运行、何时让出，不知道后台工作在做什么。业务逻辑和存储留在各自的所有者那里，例如 Reflection 插件。

### 14.6 多设备连续使用：三种机制

| | 切换交互设备（EXE-12） | 跨设备的持久数据（EXE-13） | 移交执行所有权（EXE-14） |
| --- | --- | --- | --- |
| 场景 | 在手机上说到一半，换到电脑上继续 | 在另一台设备上查看同一个 Avatar 的记忆和反思结果 | 手机上运行的长任务交给服务器继续 |
| 移动的 | 只有接入：旧会话断开，新会话接入同一个执行 | 不移动执行；其他设备按版本访问权威存储 | 一个 Context 或 Dream 的执行 |
| 不变的 | Context 及其 `context_id`、执行的所有者、全部数据；Episode 视情况沿用或新建（见下） | 执行的所有者 | 数据的权威存储 |
| 标识 | 新的 `session_id`；原 Episode 仍活跃时沿用 `episode_id`，已结束时新建，并为 Context 新增执行关联；参与者身份要重新建立 | 记录的版本号 | 新的 `run_id`，关联到上一次；租约的 epoch 加一 |
| 一致性 | 尚未播放的音频不在新设备上重放；文本历史保留；新设备接入后才接收它的输入 | 带版本号写入，冲突时返回当前版本（与配置 API 的做法一致） | 在安全点留下检查点；旧所有者的租约失效，它之后的写入因 epoch 过期而被拒绝 |
| 触发 | 用户换设备 | 读取或修改数据 | 用户或策略明确要求；或者租约到期且策略允许。单纯断开连接不会移交 |
| 不包括 | — | 复制和离线合并 | 同时由两个节点执行 |

**换设备与 Episode（EXE-12）：**

- **原 Episode 仍活跃**（短间隔切换，§14.3 的结束条件尚未同时满足）：
  - 新会话接入同一个执行，沿用原来的 `episode_id`；
  - 进行中的 Turn 正常完成，它的输出交给接入后的设备；尚未播放的音频不在新设备上重放。
- **原 Episode 已结束**（超时后重新接入）：
  - 创建新的 Episode；
  - 暂停或等待中的 Context 保留原来的 `context_id`，新增一条指向新 Episode 的执行关联（种类为"继续"），从检查点继续；
  - 已完成的 Turn 不重放。
- 两种情况都不移动数据，也不移交执行所有权。

App 第一批的"切换 Host"只是换一个要管理的节点，与这三种机制都不同。

## 15. v0.8.0：Reflection 插件与 Dream

这是对旧笔记的明确修订：Reflection 是承载 Dream 能力的独立插件，有独立的处理流程和持久化存储。取消"Dream 产物必须全部通过 Memory 保存"的旧约束。Reflection 可以借用 runtime 的通用执行机制（EXE-15），但反思业务和自身的存储逻辑都留在插件中。插件放在感知插件层，各平台都支持运行 Dream（第三轮已确定）。

### 15.1 边界与目录

- **插件包：**
  - 放在感知插件层：`avatar-plugins/perception/avatar-plugins-reflection/`（已确定），与 Memory、Persona 同层；
  - 独立维护配置、Provider、Prompt、Schema、生命周期、处理流程和持久化存储；与 Memory、Persona 等模块只通过明确的接口协作，各自维护自己的数据；
  - 通过入口点 `alphaavatar.reflection` 发现；
  - 命名空间沿用插件规则，由包名得出，不写死。
- **公开契约：**
  - 放在 `alphaavatar.agents.reflection`（目前是空包），包括结果类型、读取接口和面向模型的能力名；
  - 其他模块只依赖这一层，不依赖插件的内部。

```text
avatar-plugins-reflection/alphaavatar/plugins/reflection/
├── config.py          # ReflectionConfig：开关、触发条件、预算、每个阶段的 provider 与模型、存储设置
├── factory.py         # AvatarModulePlugin：校验设置、创建 runtime；登记和配置检查时不加载模型
├── namespace.py       # 由包名得出的命名空间
├── runtime.py         # ReflectionRuntime：生命周期、接入 runtime 的后台工作、持有存储
├── dream/
│   ├── triggers.py    # 判断 Dream 是否可以运行
│   ├── selection.py   # 按游标选材，按所有者过滤
│   ├── pipeline.py    # 分阶段执行
│   └── checkpoint.py  # 阶段检查点与恢复前的核对
├── prompts/           # 有版本的 Prompt 文件
├── schemas/           # 各阶段输出的数据类型（结构化任务的 Schema）
├── enums/
├── interfaces/        # 适配 Memory、Persona、Context、执行记录的读取接口与写入路径
└── storage/
    ├── store.py       # 权威存储
    └── migrations/    # 按版本向前迁移
```

### 15.2 配置、Provider、Prompt、Schema 与生命周期

- **配置：** 写在 Avatar 配置的 `reflection` 节，由插件的 `ReflectionConfig` 严格校验，内容包括：
  - 是否启用；
  - 触发条件：Episode 结束、材料阈值、时间窗、空闲条件、是否接受明确的请求；
  - 预算：单次 Dream 的时间、token、费用上限；
  - 各阶段使用的 provider 和模型；
  - 存储的保留期。

  校验错误指向具体的设置（AGENTS §6）。
- **Provider：** 通过 Provider 插件执行结构化任务，不使用实时 Loop 的流式后端。模型在每个阶段分别配置，可以用远端模型推理（§13.4）。
- **Prompt：** 放在插件的 `prompts/` 中，带版本号；每个结果都记下所用 Prompt 的版本，便于复现和迁移。
- **Schema：** 各阶段的输出是插件 `schemas/` 中的数据类型，结构化任务按它校验。对外的结果类型放在 `alphaavatar.agents.reflection`。
- **生命周期：**
  - `ReflectionRuntime` 是 `LifecycleComponent`，随 Avatar 的执行启动，不随某个会话启动或结束；
  - 停止时，让运行中的 Dream 在安全点暂停并留下检查点，再关闭存储；
  - 部分初始化失败时，由它自己负责清理。

### 15.3 Dream 流程

```text
eligible → queued → running(阶段 k) ⇄ paused → completed
                      ↘ cancelled | failed | superseded
```

1. **触发：** 以下任一情况只让 Dream 成为"可以运行"，然后排队等待后台时段：
   - Episode 结束；
   - 自上次 Dream 以来新的记忆提交或 Turn 达到阈值；
   - 到了时间窗；
   - 资源空闲，例如设备在充电、连着 Wi-Fi、温度正常；
   - 明确的请求。

   同一类 Dream 同一时间只有一个在运行；重复的触发合并。
2. **选材：**
   - 每种来源都有游标：Memory 的提交序号、Turn 与输出记录、工具结果、执行失败记录；
   - 材料可以跨多个 Episode；
   - 只选所有者允许处理的材料，按用户分开；
   - 批量大小和 token 预算有上限；
   - 选中的材料以"引用加版本"记入存储。
3. **执行：**
   - 分阶段进行，例如：收集、分析、综合、提出修改、写入；
   - 每个阶段是一个可以重试的单位，模型调用带有自己的 `invocation_id`；
   - 在 runtime 的后台工作中以低优先级运行。
4. **检查点：**
   - 每个阶段结束时写入；较长的阶段按块写入；
   - 内容包括：阶段与游标、阶段的部分输出、材料集合的摘要、所用 Prompt 与模型的版本。
5. **暂停与取消：**
   - 新的有效输入到达时，Dream 完成当前不可分割的一步。模型调用可以直接取消，之后重做；带副作用的写入要等它完成。然后留下检查点，进入 paused。
   - 以下情况会取消 Dream：材料失效（例如用户删除了被引用的记忆）、用户关闭 Reflection、预算用尽。
6. **恢复：**
   - **Schema 兼容是前提：** 节点必须支持这个 Dream 当前的存储 Schema 和检查点 Schema。不支持就拒绝恢复：交给兼容的节点，或者先经过明确的迁移（有版本、有记录）再恢复。不能用"重做阶段"绕过这项检查。
   - **材料：** 核对引用的材料仍然存在、版本仍然可以接受，通过后从检查点继续；否则重新选材。
   - **Prompt 或模型变化：** 与 Schema 兼容分开处理。按策略决定沿用原来记录的版本继续，还是用新版本重做受影响的阶段。重做是这个阶段的一次新尝试，有新的记录，不改变 Schema 兼容的结论。
   - 每次恢复都是新的 `run_id`。
7. **写入：**
   - 结果写入 Reflection 自己的存储；
   - 向 Memory 或 Persona 提出的修改，经由它们自己的写入路径提交；
   - 每一项写入都带有 `dream_id`、阶段和条目组成的幂等键，恢复后不会重复写入。

### 15.4 自有存储

- **位置：**
  - Avatar 工作区中的一个 SQLite 权威库；
  - 路径加入 Agents 的 `WorkspacePaths`，例如 `data/reflection/`，并按插件命名空间区分；
  - 插件不自己拼路径（AGENTS §17）；工作区布局文档同步更新。

| 内容 | 主要字段 |
| --- | --- |
| Dream | `dream_id`、种类、触发原因、状态、创建与结束时间、所有者节点与租约 epoch、插件／Prompt／模型版本、预算使用 |
| 材料引用 | `dream_id`、来源类型（记忆、Turn、输出、工具结果、执行记录）、来源 ID 与版本或摘要、所有者、`episode_id`、`context_id` |
| 检查点 | `dream_id`、`run_id`、阶段、序号、游标、部分输出、写入时间 |
| 结果 | `result_id`、`dream_id`、种类（洞察、总结、模式、建议）、内容、置信度、所有者、证据引用、状态（有效、已被取代、已撤回）、版本 |
| 关联 | 结果与结果（取代、由…推导）、结果与材料、结果与 Episode／Context／run |
| 修改提议 | `proposal_id`、目标模块、内容、状态（待处理、已接受、已拒绝）、目标模块返回的记录 ID |
| 元数据 | Schema 版本、迁移记录 |

- **材料：** 只引用并记下版本，不复制原文；需要复现时按引用回读。若原始记录已被删除，结果标记为"证据已移除"，按策略撤回或重新推导。
- **查询：**
  - 按所有者、种类、时间、Episode 或 Context、证据查询；
  - 面向模型的读取沿用 Memory 的规则：按类型和所有者判断，不按 scope（KD-49 的结论）；
  - 一个结果所依据的材料若来自多个所有者，只有能看到全部证据的人才能看到它。
- **迁移：**
  - Schema 按版本向前迁移，迁移前先备份；
  - 插件版本与 Schema 版本的兼容关系写在插件中；
  - 需要时提供与 Memory 导出类似的 Markdown 投影，它只是派生结果，不是权威数据。
- **保留：** 检查点在 Dream 结束后按保留期清理；结果与关联长期保留，直到被撤回或删除。

### 15.5 `dream_id` 与 Episode、Context、`run_id`

- **一个 `dream_id` 对应一次 Dream，**从可以运行到终态。
- **与 run：** 它的每次执行或恢复是一个 `run_id`，由执行关联记录连接（EXE-04）。
- **与 Episode：** 不与 Episode 绑定，也不为运行 Dream 而创建 Episode。要区分两种关系：
  - 材料来源的 Episode：记在材料引用中，可以有多个；
  - 执行发生的 Episode：记在每次 run 的执行关联中，可以为空。Avatar 休眠时运行的 Dream 就没有所属的 `episode_id`。
- **与 Context：**
  - Dream 本身不创建 Context；
  - 它提出的后续工作是新的 Context，以 `dream_id` 为来源关系派生（EXE-10）；
  - 它读取的 Context 历史以引用记录。
- **与 Memory：** 经 Memory 接受的记忆可以用现有的 `MemoryScopeKind.DREAM`（scope `dream:<dream_id>`）归组导出，并保留证据。scope 只决定导出目录和整理分组，不决定谁能读取。

### 15.6 与 Memory、Persona、Context 等模块的接口和数据归属

| 模块 | Reflection 读取 | Reflection 写入或提出 | 归属 |
| --- | --- | --- | --- |
| Memory | 按提交序号的游标读取已提交的记录，在所有者检查下进行 | 通过 Memory 的提交路径提出新记忆或修订，附带证据和 `dream_id` 来源 | 被接受的记忆归 Memory；Reflection 只保存提议和返回的记录 ID |
| Persona | 在身份与所有者检查下读取画像快照 | 提出画像修改，由 Persona 按自己的规则决定是否应用 | 画像归 Persona |
| Context | 读取规范的历史记录（Turn、输出、工具结果），不改动 | 不写历史；Context 在准备查询时读取 Reflection 的结果（运行时上下文注入，CTX-02） | 历史归 Context；结果归 Reflection |
| 执行记录与追踪 | 读取失败与重试记录 | 不写 | 归 runtime |
| 规划、行为（尚不存在） | — | 以后读取 Reflection 的结果（RFL-04） | — |

- **只写自己的存储：** Reflection 从不直接写其他模块的存储，其他模块也不直接写 Reflection 的存储，只通过 `alphaavatar.agents.reflection` 中的读取接口访问它。
- **私有数据：** 读取与展示都沿用来源数据的所有者检查。用户重新绑定身份，不授权读取另一个用户的反思结果（AGENTS §15）。

### 15.7 多设备访问与恢复

- **权威存储：** 一个 Avatar 只有一个权威的 Reflection 存储，位于它的工作区所在的节点（EXE-13）。其他设备通过那个节点读取，v0.8.0 中不做复制。在不是工作区节点的设备上运行 Dream 时，检查点和结果通过 EXE-13 的带版本访问写入权威存储；连不上权威存储就延后执行，不在本地另存一份。纯设备模式下，设备本身就是工作区所在的节点。
- **Dream 的所有者：**
  - 同一时间只有一个节点执行某个 Dream，凭的是记在存储中的租约，包括所有者节点、epoch 和到期时间；
  - 在另一个节点恢复时，要等租约到期或被明确交出，取得新的 epoch 后才能继续（EXE-14）；
  - 持有过期 epoch 的写入一律拒绝。
- **版本与兼容：** 每个 Dream 记下存储 Schema、检查点 Schema、插件、Prompt 和模型的版本。节点不支持 Dream 当前的存储或检查点 Schema 时，拒绝恢复，交给兼容的节点，或者先经过明确的迁移，不能用重做阶段绕过。Prompt 或模型的变化按 §15.3 第 6 步单独处理。
- **权限：**
  - 设备访问反思数据，既要有设备的权限（以后的能力共享权限，§13.6），也要通过所查数据的所有者检查；
  - 配对得到的 `manage` 不自动包含读取用户私有反思结果的权利。

### 15.8 各平台运行 Dream（已确定：所有平台都支持）

- **不预先禁止：** 产品设计上不禁止手机或 Web 运行 Dream。
  - 有设备内 runtime 的平台，在本机执行 Dream；
  - 只有客户端的平台，通过它连接的 runtime 使用 Dream。
- **服从平台限制：** 实际执行服从平台的资源与生命周期限制，依靠检查点、暂停、恢复和延后执行。不承诺任何平台都能在后台常驻。
- **不是第一批的内容：** 这不意味着第一批要实现各平台的设备内 runtime。

| 平台 | 限制 | 处理 |
| --- | --- | --- |
| 服务器、桌面上的 Host | 常驻；笔记本可能休眠 | 按计划随时运行；休眠前在安全点暂停，醒来后恢复 |
| iOS，有设备内 runtime 时（P4 之后） | 进入后台不久就被挂起。BackgroundTasks 的处理任务由系统决定何时运行，可能被推迟，也可能被提前终止，终止前只给很短的时间；刷新任务的时间很短。较新的系统还有由用户发起、显示进度的继续处理任务，需要按目标版本核对 | 在前台空闲时和系统给出的时段内运行；步骤拆小，频繁留下检查点；系统要求结束时，几秒内完成检查点并暂停；跨启动恢复；需要大模型的阶段可以用远端推理 |
| iOS，只有客户端时 | 不在本机执行 | 由连接的 Host 运行 Dream；App 只显示状态和结果 |
| Web，有浏览器 runtime 时（若验证可行） | 只在页面或 Worker 存活时运行；后台标签页受限；页面随时可能关闭 | 在页面空闲时运行短步骤；`visibilitychange`、`pagehide` 时尽快留下检查点并释放租约；页面关闭就算中断，下次打开时恢复，或者租约到期后由兼容的节点按 EXE-14 接手 |
| Web，只有客户端时（现在） | 不在本机执行 | 由连接的 runtime 运行 |

- **借用 runtime 的部分：** 时段、优先级、抢占信号、预算，由 EXE-15 提供。
- **留在插件中的部分：** 拆分步骤、检查点的内容和恢复前的核对。

## 16. v0.8.0 编号实现清单

与中英 Roadmap 的 v0.8.0 一节一致，状态都是 `planned`。新增的编号是 EXE-10–15、RFL-05–09。

| ID | 内容 | 验收要点 | 依赖 |
| --- | --- | --- | --- |
| EXE-01 | 执行生命周期与连接分离：感知与推理从会话移到执行，会话只接入 | 会话断开后执行和它的 Context 仍在；同一执行可以再次接入 | RUN-19、RUN-28 |
| EXE-02 | Episode 管理：§14.3 的三个结束条件 | 三个条件逐一缺失时 Episode 都不结束；全部满足时结束，并按 §14.3 处理 Context | EXE-01 |
| EXE-03 | 持久化 Context 及其状态 | Host 重启后 Context 及其状态仍在；"存在"与"运行"分开 | EXE-01 |
| EXE-10 | Context 的继续与派生 | 继续时保留 `context_id` 并新增执行关联；派生时使用新的 `context_id` 与来源关系；权限和历史按 §14.2 分开 | EXE-03、EXE-04 |
| EXE-11 | 定时 Context | 等待中的 Context 不阻止 Episode 结束；触发时在当前或新的 Episode 中运行 | EXE-03、EXE-06 |
| EXE-04 | 执行关联与执行层 `run_id` | 每次执行、恢复、移交都是新的 run，并关联到上一次；trace 能把它们串起来；执行关联的 `episode_id` 可以为空 | — |
| EXE-15 | runtime 中的后台工作 | 新的有效输入在安全点抢占后台工作；预算用尽即停止；业务代码不在 runtime 中 | EXE-05 |
| EXE-05 | 暂停与恢复 | 在安全点暂停并留下检查点；从检查点恢复的结果与不暂停时一致 | EXE-04 |
| EXE-06 | 基础的唤醒与休眠 | 休眠时不接收新的 Turn，但会响应唤醒和定时触发 | EXE-02 |
| EXE-07 | Dream 与 `dream_id` | Dream 不随 Episode 结束而必须启动；新的有效输入让它暂停；能处理多个 Episode 的材料；运行 Dream 不创建 Episode，休眠时的 run 没有 `episode_id` | EXE-15、RFL-01 |
| RFL-01 | Reflection 插件，位于 `avatar-plugins/perception/avatar-plugins-reflection/`：承载 Dream，自有流程与存储 | 插件可以独立启用和关闭，关闭后其他模块不受影响；配置错误指向具体的设置；与其他模块只通过接口协作 | — |
| RFL-05 | Reflection 存储 | §15.4 的内容齐全；按所有者查询；Schema 迁移前后数据一致；证据删除后结果被撤回 | RFL-01 |
| RFL-06 | Dream 流程 | 在每个阶段被抢占后都能恢复；材料失效时重新选材；恢复后不重复写入；不支持当前存储或检查点 Schema 的节点拒绝恢复；Prompt、模型变化时的阶段重做单独记录 | RFL-05、EXE-15 |
| RFL-07 | Reflection 接口 | 只经所有者的接口读取，只经所有者的写入路径提出修改；被接受的记忆归 Memory；Context 能读到结果 | RFL-05 |
| RFL-08 | 跨设备的 Reflection | 两个节点争用同一个 Dream 时只有一个能写；过期 epoch 的写入被拒绝；不兼容的节点交出 Dream，不自行重做；读取沿用所有者检查 | EXE-13、EXE-14 |
| RFL-09 | 各平台运行 Dream | 有设备内 runtime 的平台在本机运行，只有客户端的平台通过连接的 runtime 使用；iOS 后台任务被终止、Web 页面关闭之后，Dream 都能在之后恢复或被兼容的节点接手（设备内 runtime 和浏览器 runtime 存在之后验收） | EXE-15、P4 |
| EXE-12 | 切换交互设备 | 短间隔切换：沿用 `episode_id` 和 `context_id`，不产生重复的 Turn；超时后重新接入：新的 `episode_id`，保留 `context_id`，新增执行关联，从检查点继续；两种情况下未播放的音频都不重放 | EXE-01、EXE-02 |
| EXE-13 | 跨设备的持久数据 | 其他设备按版本读写权威存储，冲突时得到当前版本；不包括复制 | EXE-03 |
| EXE-14 | 移交执行所有权 | 在安全点移交；移交之后旧所有者的写入被拒绝；断开连接本身不触发移交 | EXE-04、EXE-05 |
| EXE-08 | 会话创建等待 | `session_ready` 的耗时下降，口径与 Doctor 一致 | — |
| EXE-09 | 停机后的恢复 | Host 停止后，Context、Dream 和检查点都能恢复；不重放有副作用的工作 | EXE-03、EXE-05、RFL-05 |
| QA-05 | v0.8.0 的 Agent 测试 | 覆盖以上各项的取消、抢占、恢复和移交路径 | — |

## 17. 剩余决策（现行）

已经确定的事项不再列出：技术方向、Reflection 的位置、所有平台都支持 Dream、Web 的用途与 Demo 的部署方式、按 Web 用途定下的令牌存储默认做法（§13.11），以及普通用户的连接方式和首条真机验收路径（§13.17）。

1. **第一批的平台：** 建议 Web 加 iOS；桌面外壳放到 C02 那一批，在 Tauri 2 和 Electron 之间选。
2. **异地 Host 的安全入口：** 前置 TLS 反向代理加域名证书、Host 直接 TLS，还是外连隧道（§13.17）。开发机目前只开放 SSH。
3. **Demo 的 Web 版本由哪里提供，访客的会话凭证由谁签发（P2 之前）：** 开发机上没有 HTTP 入口，原来的前端和令牌接口都在 Vercel 上的官网（§13.16）。
4. **配对时请求的权限范围：** 只要 `manage`，还是同时要 `pair`；第 8 步是否放在第一批。
5. **iOS 开发签名：** 用 Personal Team 还是付费账号；开发用的 bundle ID（目前的 `io.alphaavatar.app.dev` 是占位）。
6. **后端缺口的排期（§13.12）：**
   - 建议 11、12（局域网自动 TLS、连接邀请）以及 1、3、4 放在第 5 步之前；
   - 2、8 在 P2 之前；
   - 5（Host 身份密钥与指纹算法）、6、9 随 C01 和 ARCH-01 一起做。

   改 Host 前都需要你们确认。
7. **CI 中的真实 Host 集成测试：** 第 2 步的集成测试目前只在本地运行（`pnpm test:integration`），是否接受把它放进 CI 而增加的时间。
8. **嵌入 Python 的验证（§13.8）：** 什么时候做；目标机型；各项的判断数值。
9. **Figma 术语：** H06 的"本地推理"需要区分"本机"和"Host"，是否在 P3 之前更新设计。
10. **v0.8.0：**
    - EXE-13 是否只做"一个权威存储加远程访问"；
    - 新增编号的拆分粒度是否合适。

## 18. 第三轮修订（2026-11-30）

- **基线：** 远端 `dev/v0.7.0` 的 `cc49ce8b`（第二轮已提交），开始时工作区干净。
- **做法：** 现行计划（§13–§17）就地更新；第一版原文（§0–§11）和第二轮的修订说明（§12）保留。第二轮的检查结果从 §17.1 移到 §12.3，内容不变。
- **review 的四处修复：**
  1. **换设备与 Episode：** 原 Episode 仍活跃时沿用它；已结束时创建新的 Episode，保留 `context_id`，并新增执行关联。见 §14.6，EXE-12 的验收覆盖短间隔切换和超时后重新接入。
  2. **Schema 兼容：** 不支持 Dream 当前存储或检查点 Schema 的节点，拒绝恢复，交给兼容的节点，或者先经过明确的迁移；不再用重做阶段绕过。Prompt、模型变化时的阶段重做单独处理。见 §15.3、§15.7，以及 RFL-06、RFL-08。
  3. **证书固定：**
     - 统一为 SPKI 公钥固定；
     - 同一公钥重新签发证书不算固定值变化，更换公钥才需要重新确认；
     - 传输不可信时，Host 身份只显示上次记录（`unverified`），不说"身份未变"。

     见 §13.10、§13.11、第 5 步，以及 §13.12 第 5 项。
  4. **Dream 与 Episode：** Dream 的执行记录可以没有 `episode_id`；区分执行发生的 Episode 与材料来源的 Episode；运行 Dream 不创建 Episode。见 §14.1、§15.5，以及 EXE-04、EXE-07。
- **三项已定的决定：**
  - Reflection 放在 `avatar-plugins/perception/avatar-plugins-reflection/`（§15.1，RFL-01）；
  - 所有平台都支持运行 Dream，服从平台的限制（§15.8，RFL-09）；
  - Web 主要用于 Demo 和偶尔使用；Demo 沿用原来的部署方式。先只读核对了开发机上的入口、转发、TLS 和运行方式，再写部署计划（§13.16）。
- **核对中发现：** 开发机没有 HTTP 入口和 TLS，原来的前端和令牌接口都在 Vercel 上。所以 Demo 前端由哪里提供、访客令牌由谁签发，仍是待决定的事项（§17 第 3 项）。iPhone 真机联调的 Host 也因此列为第 2 项。
- **改动的文件：**
  - 本日志：§13–§18，以及开头的阅读说明；
  - `docs/ROADMAP.md`、`docs/ROADMAP-zh.md`：
    - v0.8.0 的待定事项；
    - EXE-04、EXE-07、EXE-12、RFL-01、RFL-06、RFL-08、RFL-09 的条目或说明；
    - 两条规划说明。

    状态保持 `planned`。
- **检查：**
  - `scripts/docs/check_docs.py`：101 份文档，0 个问题，其中包括中英 Roadmap 的编号、状态和摘要的一致性；
  - `git diff --check`：通过；
  - 文档站：在 `cc49ce8b` 上提交了本轮全部改动的固定快照（`0683314b`，只在本地 clone 中提交），指定 `PYTHON` 为项目的 Python 3.13 构建 AlphaAvatar-docs：74 项测试通过、0 项失败，`check-export` 检查了 786 个地址；中英 Roadmap 页面都已包含新的 RFL-09 条目；
  - 本轮没有改代码，没有运行测试；暂存区为空。

## 19. 第四轮：第一批第 1、2 步的实施（2026-11-30）

- **基线：** 远端 `dev/v0.7.0` 的 `4945ba0e`（现行架构与 v0.8.0 规划的 review 已通过），开始时工作区干净。
- **范围：**
  - 第 1 步"框架与工具"和第 2 步"协议与管理面客户端"；
  - 两项计划补充。

  不包括：完整页面、正式的配对界面、配置表单、Doctor、启停和媒体；v0.8.0 的内容保持规划状态；没有改动 Host 的代码。

### 19.1 计划补充

- **§13.16 的跨域说法已修正：** `http://localhost:8081` 与 `http://127.0.0.1:8091` 仍是不同的来源，由 Host 的来源白名单放行。回环地址只免去了 TLS 和混合内容的问题。
- **新增 §13.17 普通用户的连接方式：**
  - 三种场景：个人设备、异地 Host、公开 Demo；
  - 连接邀请包含什么、不包含什么；
  - 首条真机验收路径：Mac 与 iPhone 在同一 Wi‑Fi；
  - 异地安全入口各方案对部署的影响。
- **由此带来的其他改动：**
  - §13.12 新增第 11、12 项缺口：局域网入口的自动 TLS、连接邀请；
  - 第 5 步的验收以邀请流程为主；
  - §17 的待决事项按此更新：iPhone 真机联调连哪个 Host 已经确定，换成"异地安全入口选哪种方案"。

### 19.2 第 1 步：框架与工具

- **工程：** `avatar-app/` 是一个独立的 pnpm 项目，按 Expo SDK 58 的配套版本建立：
  - expo 58.1.0、react 19.3.0、react-native 0.88.1、react-native-web 0.21.4、expo-router 58.0.33；
  - TypeScript 6.0.3、Jest 30.5.2 与 jest-expo 58.0.16、ESLint 9.39.5 与 eslint-config-expo 58.0.4；
  - 协议校验用 zod 4.6.7。

  `pnpm-lock.yaml` 锁定全部依赖；`expo install --check` 确认版本与 SDK 匹配。安装时 pnpm 默认不运行依赖的构建脚本，被拦下的只有可选的文件监视器 `@parcel/watcher`。
- **几处取舍：**
  - **依赖目录：** `.npmrc` 设 `node-linker=hoisted`，因为 Metro 需要扁平的 `node_modules`。
  - **类型检查：** 应用代码的 tsconfig 设 `types: []`，看不到 Node 的类型；测试另有 `tests/tsconfig.json`，引入 Node 的类型。`pnpm typecheck` 两份都检查。
  - **严格选项：** 在 strict 之外，还打开了 `noUncheckedIndexedAccess`、`noImplicitOverride`、`noUnused*`。
  - **原生工程：** 由 `app.config.ts` 生成，`ios/` 不提交。bundle ID 先用占位的 `io.alphaavatar.app.dev`，可以用环境变量覆盖；正式的取值待 §17 第 5 项决定。
  - **深链：** 注册 `alphaavatar` scheme，供以后的连接邀请使用。
- **入口：** `src/app/index.tsx` 只显示品牌名和 App 版本（取自 Expo 配置），不显示任何 Host、Avatar 或能力的状态。
- **版本：**
  - `scripts/maintenance/version.py` 把 `avatar-app/package.json` 顶层的 `"version"` 当作一份副本，与各包的副本一起检查和写入；
  - 写入前先为所有副本生成计划并全部验证，所以"全部通过才写入，失败不留下部分更新"的保证不变；
  - 写入只改这一行，并核对改后的 JSON 除版本外与原来相同；
  - `check` 的输出改为"VERSION, 16 packages and the App agree"；
  - pre-commit 的 `sync-version` 钩子在 `avatar-app/package.json` 变化时也会运行。
- **CI：** `quality.yml` 新增 `app` 任务。它用 corepack 按 `packageManager` 启用 pnpm，然后依次执行：按锁文件安装、类型检查、lint、单元／契约／界面测试、Web 构建，最后确认检出目录没有被改动。
- **文档：**
  - `avatar-app/README*.md`；
  - CONTRIBUTING 新增"App 开发"一节，"版本"一节的表格中加入 App；
  - AGENTS 中 §3 的 App 一行和 §21 的路线；
  - Roadmap：APP-01 改为 `in-progress`，CFG-02 补充 App 的版本。

  以上都是中英两份。

### 19.3 第 2 步：协议与管理面客户端

- **协议（`src/protocol/`）：**
  - Host API v1 的 zod 模式与类型：身份、Host 状态、Avatar 与运行记录、配置列表、配对请求与轮询、设备，以及错误信封；
  - 以现有 Host 实现为准：字段名与 Host 相同，Host 新增的字段会被丢弃而不报错；缺字段、类型不对、固定取值集合中出现未知值，算作不兼容。
- **错误（`HostError`）分为这几类：**
  - 连接层：`unreachable`（无应答；已停止的 Host 与不可达的 Host 无法区分）、`timeout`、`aborted`；
  - Host 的拒绝：`unauthorized`（401）、`forbidden`（403，配对码错误也在这里）、`not_found`、`conflict`、`invalid_request`、`host_stopping`（503）；
  - `incompatible`（API 版本不同，或应答无法按 v1 读取）；
  - `server`（其他服务端错误）。

  不兼容时只说明在哪个字段、什么问题，不复述应答中的值。
- **传输（`src/platform/http/`）：**
  - `HttpTransport` 是平台边界，目前的实现基于 `fetch`；
  - 每次请求都有截止时间，并接受调用方的取消；
  - 读取响应体也受同一截止时间和取消约束：即使某个平台的 `fetch` 在中止后不让读取响应体失败，也会按时结束；
  - 底层错误信息可能包含请求地址，所以不向上传递。
- **客户端（`src/clients/`）：**
  - `HostClient` 每个方法一次 HTTP 往返，从不重试、从不自行发请求，也没有停止 Avatar 的方法，所以断开管理连接不会产生任何停止请求；
  - 只有需要鉴权的路由才带令牌；没有令牌时，直接判为 `unauthorized`，不发出请求；
  - 地址只接受不带用户名、查询和片段的 http(s) URL；
  - 设备令牌和设备密钥包装成 `Secret`：打印、序列化和调试输出都只显示"已隐去"。

### 19.4 验证

**在 Linux 上已运行的检查：**

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`（应用代码与测试两份） | 通过 |
| `pnpm lint` | 通过，0 警告 |
| `pnpm test`（单元、契约、界面） | 4 个文件，55 项通过 |
| `pnpm test:integration`（真实 Host） | 12 项通过，约 1.6 秒 |
| `pnpm build:web` | 成功，`dist/` 共 1.3 MB |
| `expo install --check`、`expo config` | 版本与 SDK 匹配；版本取自 `package.json`（0.6.9），bundle ID 为占位值 |
| `version.py check`；`test_release_version.py` | "VERSION, 16 packages and the App agree"；35 项通过（新增 App 副本的测试） |
| `uv lock --check`、`check_workspace`、ruff、`git diff --check`、`pre-commit run --all-files` | 通过（ruff format 重排了改过的两个 Python 文件，只涉及格式） |
| 文档检查与文档站 | 见 §19.6 |

**集成测试的内容：** 在临时应用目录中启动真实的 `alphaavatar host start --port 0`，没有 Avatar 配置、模型或付费服务；工作目录也在临时目录中，传给 Host 的环境只有必要的变量，不会读到仓库里的 `.env`。测试以设备的身份走网络，以本机用户的身份走本地 socket，依次验证：

1. 身份；
2. 未配对时的 401；
3. 配对：本地生成配对码 → 设备请求 → 本地批准 → 令牌只交付一次；
4. 在有配对码时输错，得到 `pairing_refused`；
5. 已配对设备读取状态、Avatar 和配置；
6. 缺少权限范围时得到 `forbidden`；
7. 启动不存在的 bundle 后，读到失败的阶段，Host 仍在运行；
8. 新建 bundle 后读到默认 bundle；
9. 吊销后得到 401；
10. Host 停止后为 `unreachable`；
11. 从不应答的服务，分别以超时和调用方取消结束。

**契约样本：** `ALPHAAVATAR_RECORD_FIXTURES=1` 时，同一组测试把真实应答写成 12 个样本。会因运行而变的值（`host_id`、地址、主目录、进程号、令牌）都换成了固定值，样本中不含本机路径；契约测试逐个用 v1 模式读取它们。

**变异检查：** 以下三处改坏后，对应的测试都失败，恢复后全部通过：

- 获取身份时也带上令牌；
- 读取响应体时不受截止时间约束；
- 版本计划跳过写不了的 App 副本（6 项失败）。

### 19.5 尚未验证的项目（不能当作已通过）

- **Mac 与 iPhone：** `pnpm ios`（Xcode 构建）、模拟器运行、开发签名和真机安装都没有做过。这台开发机是 Linux，不能构建 iOS。
- **浏览器：** Web 版本只验证了构建；本机没有浏览器，所以没有在浏览器中实际打开它。入口页面的渲染只在 React Native 的测试渲染器中验证过。
- **CI：** 新的 `app` 任务还没有在 CI 上运行过，要等推送。集成测试只在本地运行，是否放进 CI 仍是 §17 第 7 项。
- **运行中的 Avatar：** 契约样本中没有它，因为需要 LiveKit 服务和凭据。这一项在第 6、7 步的配置情况验收中补上。
- **证书相关：** TLS 下的传输与证书固定属于第 5 步，本轮没有涉及。

### 19.6 文档与后端缺口

- **文档：** 这一轮改了会发布的文档（`avatar-app/README*`、CONTRIBUTING、AGENTS、Roadmap），文档检查和文档站构建的结果见本节末尾。
- **后端：** 实现中没有发现新的后端缺口，也没有改动 Host 的代码。确认了两点：
  - §13.12 第 3 项"令牌只交付一次"成立；
  - 没有有效配对码时，配对请求得到 409 `pairing_unavailable`，第 5 步要把它显示为"Host 上没有可用的配对码"。

## 20. 第五轮：第 1、2 步的 review 修复（2026-11-30）

- **基线：** 远端 `dev/v0.7.0` 的 `f20e8dc1`，开始时工作区干净。
- **review 结论：** 远端的 App CI 任务已经通过（[46398357351](https://github.com/AlphaAvatar/AlphaAvatar/actions/runs/46398357351)），review 指出 1 处 P1、2 处 P2。三处都先用测试复现，再修复。自动 TLS 和连接邀请仍是配对阶段的前置工作，本轮不涉及。

### 20.1 P1：自动重定向会把配对凭据带到别的地址

- **复现：** 新增的真实 HTTP 测试有两个本地服务器，一个对每个请求返回 301/302/303/307/308，`Location` 指向另一个。修复前：
  - 跳转之后，`X-Device-Key` 被发到了另一个来源；
  - 307 和 308 跳转后，配对 POST 中的 `code` 和 `device_key` 被原样转发。
- **修复（`src/platform/http/fetch.ts`）：**
  - 改用 `redirect: "manual"`：Node 收到 3xx 本身，浏览器收到不透明的重定向，两者都在跟随之前停下，请求以新的 `redirected` 结束；
  - 释放响应体；错误中只说明目标的来源，不含路径和查询；
  - 如果响应表明平台无视了这个模式、已经跟随，也以 `redirected` 结束。这只是兜底，不能替代在跟随之前拦下。
  - 同一个 Host 内部的重定向也不跟随，由用户确认能直接应答的地址。
- **React Native：** 它的 `fetch` 是 whatwg-fetch 加 XHR，不支持重定向模式，会在 JS 看到结果之前就跟随（已查看 `react-native/Libraries/Network/fetch.js`）。所以在 React Native 上，`fetchTransport()` 拒绝创建，在失败时关闭。iOS 上的 Host 调用要等第 5 步的 Swift 传输层，它在 URLSession 跟随之前拒绝重定向。这一点已写进 §13.10 的处理表和第 5 步的交付物与验收。
- **类型：** `TransportFailure` 和 `HostErrorKind` 新增 `redirected`，`HostError.transport` 把它算作连接层的问题。

### 20.2 P2：取消时会留下没人处理的 Promise 拒绝

- **复现：** 在真实 HTTP 响应上控制时序，让取消正好发生在读取响应体的那一刻。修复前，`response.text()` 产生的拒绝没有人处理，Jest 报告了一个独立的 `AbortError`。
- **修复：** `untilAborted()` 在做任何判断之前，先给被竞争的 Promise 挂上拒绝处理，所以中止之后到来的拒绝不会再成为"未处理"。由截止时间而不是调用方触发的情况，也有同样的测试。

### 20.3 P2：版本检查可能认错 App 版本字段的位置

- **原因：** 之前用正则匹配"两个空格缩进的 `"version"` 行"。当顶层的 `version` 与别的字段写在同一行，而某个嵌套对象里的 `version` 恰好缩进两格时，正则匹配到的是嵌套的那个。如果两个值相同，`check` 通过、`sync` 不写，只有 `set` 才报错。
- **修复：** 按 JSON 的结构而不是排版来定位：
  - 用标准库的 `json.JSONDecoder.raw_decode` 逐个读取根对象的成员，找到唯一的顶层 `"version"` 字符串和它值的起止位置；
  - 只替换这一段；
  - 写入前核对：改后的 JSON 除版本外与原来相同。
- **结果：**
  - 单行 JSON、嵌套字段在前、值里有转义的情况，现在都能正确读写；
  - 顶层没有 `version`、有两个 `version`、值不是字符串、根不是对象，都会拒绝；
  - 拒绝时一个文件都不写，这个保证不变。
- **回归测试：** review 给出的例子；以及"顶层与 VERSION 不同、嵌套的恰好相同"时，检查会指出顶层的值。

### 20.4 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 85 项通过：React Native 环境 60 项（单元、契约、界面），Node 环境 25 项（`tests/http`：五种重定向状态 × 四种请求、同一来源内的重定向、超时、取消、两种取消时序） |
| `pnpm test:integration`（真实 Host） | 10 项通过（不需要 Host 的超时与取消两项已移到 `tests/http`，所以从 12 项变为 10 项） |
| `pnpm build:web` | 成功 |
| `test_release_version.py`；`version.py check` | 40 项通过；"VERSION, 16 packages and the App agree" |
| ruff、`git diff --check`、pre-commit（已跟踪文件和新文件） | 通过 |
| 文档检查；文档站（包含本轮改动的固定快照，指定项目的 Python） | 101 份文档，0 个问题；74 项测试通过，检查了 786 个地址 |

**变异检查：** 改坏后对应的测试都失败，恢复后全部通过。

- 改回跟随重定向，只保留事后检查：21 项失败，目标服务器确实收到了 `X-Device-Key` 和配对请求体。这说明只在跳转后检查地址是不够的。
- 去掉拒绝处理：取消时序的测试失败。
- 版本工具换回旧的正则实现：4 项失败，其中包括 review 给出的那个例子。

**仍未验证：**

- Mac 与 iPhone 上的构建、安装和真机运行；
- 在浏览器中实际打开 Web 版本；
- iOS 上的重定向拦截：Swift 传输层在第 5 步才有。

这些都不能当作已经通过。另外，review 中提到对方在本地没能运行完整的 App 测试，原因是那台机器上 pnpm 的依赖发布时间策略拦下了锁文件中较新的版本。CI 和本机都是按 `pnpm-lock.yaml` 安装成功的；如果要求锁定的版本满足某个最短发布时间，需要另行约定。

## 21. 第六轮：重定向错误消息中的来源（2026-11-30）

- **基线：** 远端 `dev/v0.7.0` 的 `4e39cedc`，开始时工作区干净。
- **review 结论：** 前三处修复都通过复核，新的 App CI 也已通过（[46401215953](https://github.com/AlphaAvatar/AlphaAvatar/actions/runs/46401215953)）。新指出 1 处 P2：重定向错误消息中的来源是用正则提取的，与标准 URL 的解析规则不同，可能把路径或用户信息带进消息。
- **复现：** 在 `tests/http/redirect.test.ts` 中新增"重定向错误消息说了什么"一组，用真实 HTTP 返回各种 `Location`。修复前有 5 项失败：
  - 反斜杠之后的路径被带进消息（`https://destination.test\private-path-secret`）；
  - 多重 `@` 的用户信息中，有一部分进了消息（`https://word@destination.test`）；
  - 大小写和默认端口没有规范化；
  - 以 `//` 开头的协议相对地址没有识别；
  - 解析不了的地址（`http://[::1`）被当成了来源。
- **修复：** `redirectOrigin()` 改用标准的 `URL`，以请求的地址为基准解析 `Location`，只取 HTTP(S) 地址的 `.origin`。其他协议、解析失败或拿不到来源时，都用通用提示"该地址返回了重定向，不会跟随"。这段代码只在 Web 和 Node 上运行：React Native 上不会创建 fetch 传输层。
- **新增的用例：**
  - 有来源的：反斜杠、多重 `@` 的用户信息、带用户信息和端口、大写与默认端口、以 `//` 开头的协议相对地址、相对地址（取当前地址的来源）；
  - 用通用提示的：没有 `Location`、非 HTTP(S) 协议、解析不了的地址。

  每一项都断言消息与预期完全一致，并且不含路径、查询或用户信息中的任何部分。
- **验证：**
  - `pnpm test`：94 项通过（React Native 环境 60 项，Node 环境 34 项）；
  - `pnpm test:integration`：10 项通过；
  - 类型检查、lint、Web 构建、`git diff --check`、对改动文件运行的 pre-commit：全部通过；
  - 文档检查见下。

  本轮没有改动会发布的文档，所以不需要构建文档站。
- **仍未验证：** 浏览器中实际打开、Mac 与 iPhone 上的构建和真机运行，以及 iOS 上的重定向拦截（第 5 步的 Swift 传输层）。自动 TLS 和连接邀请按原排期。

## 22. 第七轮：第一批第 3 步，Host 列表与安全存储（2026-11-30）

- **基线：** 远端 `dev/v0.7.0` 的 `e760a35f`（Quality 已通过），开始时工作区干净。
- **范围：** 数据层、存储适配层和必要的应用状态接口。
  - 第 4 步的连接监督、轮询和自动重连，以及第 5 步的配对、Swift HTTP 传输、自动 TLS 和连接邀请，都不在本轮。
  - 设计 Agent 正在调整页面，所以本轮没有接入任何界面，入口页面不变。
  - Host 代码没有改动。

### 22.1 关键设计

**存储适配层（`src/platform/storage/`）：** 业务层只依赖 `KeyValueStore` 和 `SecretStore` 两个接口，平台实现按文件后缀选择。

- **普通记录：** 两个平台都用 AsyncStorage（Web 上是 `localStorage`），只放不含秘密的数据。
- **iOS 的秘密：** 通过 `expo-secure-store` 存入钥匙串。
  - 每个条目都是 `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`，服务名为 `alphaavatar`：只存在本机，不随 iCloud 同步，也不会随备份迁移到其他设备。
  - 钥匙串没有会话的概念，所以秘密都按"记住"保存。
  - 钥匙串无法列出条目，而条目在应用卸载后仍会保留，所以另在钥匙串中维护一份名字索引：写入时先登记名字再写秘密，删除时先删秘密再移除名字，这样索引始终覆盖全部条目。
  - 没有使用 `expo-secure-store` 的配置插件：它只在使用 Face ID 时需要，加上会多一条无用的权限说明。
- **Web 的秘密：**
  - 用 WebCrypto 生成的不可导出 AES-GCM 密钥加密，密钥保存在 IndexedDB。
  - 默认按"本次会话"保存：密文放在 `sessionStorage`，同一会话中刷新页面仍可用，浏览器会话结束后失效。
  - 用户主动选择"记住"时，密文放在 IndexedDB，使用另一把密钥。切换方式时会删掉另一份副本，不会同时保留两份。
  - 没有 IndexedDB、WebCrypto 或 `sessionStorage` 时，所有操作都报 `unavailable`，不会改存到较弱的地方。
  - 超过 7 天的旧会话密钥会被清理，但当前会话的保留。
- **失败：** 存储失败一律以 `StorageError` 报告，消息只提到存储和操作，不包含任何值。

**数据层（`src/services/host-registry.ts` 中的 `HostRegistry`）：**

- **普通记录：** 名称、规范化后的管理地址、已确认的身份（`host_id`、指纹、在哪个地址确认的）、传输信任（`system`、`pinned` 加 SPKI 摘要、`loopback`），以及令牌和配对的元数据（不含秘密值）。
- **秘密：** 秘密存储中的令牌和配对密钥都带有它们所属的 `host_id` 和地址，不只依赖普通记录。
- **状态分开表达：**
  - 已保存：在列表中；
  - 令牌：`none`、`held`、`withheld`（扣留）；
  - 身份：`unconfirmed`、`confirmed`、`confirmed_elsewhere`（在别的地址确认过）；
  - 在线：`src/state/hosts.ts` 中的 `link`，本轮一律为 `unknown`，没有任何查询。
- **地址变更：**
  - 原有的身份和令牌仍属于原地址：令牌变为 `withheld`，`token()` 返回空；传输信任随地址清除。
  - 只有在新地址确认是同一个 `host_id`（`confirmIdentity`，由第 4 步调用）之后，令牌才会改绑到新地址。
  - 确认到的是另一个身份时，令牌一直被扣留。
  - 改到另一个已保存 Host 的地址，会被拒绝。
- **令牌的保存：** `storeToken` 只接受当前地址上已确认的同一身份。平台只有一种保存方式时（钥匙串），一律按"记住"保存。
- **执行顺序：** 所有操作（包括读取令牌）都在同一个队列里依次执行，所以迟到的写入无法撤销一次"忘记"。被忘记的 Host 再收到写入，会报 `forgotten`；ID 从不复用。
- **写入与失败：** 先写存储，成功后才更新内存；失败时状态不变。
  - 令牌：先写秘密，再写记录；记录写入失败时删除刚写的秘密，被它覆盖的旧令牌也会如实报告为已删除。
  - 忘记：先删秘密（令牌、配对密钥），再删记录并清除当前选择。删秘密失败时 Host 仍然保留，可以再忘记一次；秘密已删而记录写入失败时报 `incomplete`，内存中如实显示令牌已没有，重新加载后的状态一致。
- **加载：**
  - 秘密已经不在了（例如 Web 会话结束），对应的令牌或配对元数据就不再算持有；
  - 没有记录引用的秘密（崩溃残留，或者应用卸载重装后钥匙串中的遗留）会被删除。
- **忘记的边界：** 只删除本机的数据，不访问网络。注册表里根本没有传输层，它与"在 Host 上吊销设备"和"停止 Avatar"不同（README 中写明）。
- **状态接口：** 注册表实现了 `useSyncExternalStore` 要求的订阅和快照接口；`useHostRegistry(registry)` 返回快照。计划中提到的 Zustand 暂时不需要，没有引入。
- **新增依赖：** `expo-secure-store` ~58.0.3、`@react-native-async-storage/async-storage` 2.2.0、`expo-crypto` ~58.0.9，都经 `expo install` 选择与 SDK 匹配的版本；测试用的 `fake-indexeddb` ~6.2.8。
- **工具：** `normalizeHostAddress` 从客户端导出，供注册表复用。

### 22.2 测试

所有凭据都是合成数据。

- **注册表，28 项**（React Native 环境，使用可注入失败和挂起写入的内存存储）：
  - 增删改选，以及重新加载后结果相同；
  - 状态各轴分开，在线状态为 `unknown`；
  - 名称和地址的校验，重复地址被拒绝；
  - 订阅通知与快照的稳定性；
  - 秘密不进入普通记录、快照、序列化结果和错误消息；
  - 两个 Host 之间的令牌隔离；
  - 默认按会话保存，主动选择记住后能跨会话；钥匙串一律记住；
  - 只为已确认的身份保存令牌；
  - 地址变更后令牌被扣留，在新地址确认同一身份后改绑，遇到另一身份时一直扣留；
  - 传输信任的规则；
  - 忘记时的完整清理、迟到的写入被拒绝、与进行中的写入交错；
  - 并发新增同一地址、"改名→忘记→改名"的交错；
  - 各种存储失败，以及加载时的清理。
- **Web 秘密存储，11 项**（Node 环境，fake-indexeddb 加上 Node 自带的真实 WebCrypto）：
  - `sessionStorage` 和 IndexedDB 中都没有明文，也没有它的 base64；
  - 同一会话刷新后仍可读，新的浏览器会话中读不到；
  - 选择记住后能跨会话，密钥不可导出（`exportKey` 被拒绝）；
  - 切换保存方式时只保留一份；删除和列出名字；
  - 密文被篡改时读作"没有秘密"；
  - 旧会话的密钥被清理；
  - 名字的校验；
  - 缺少 IndexedDB、WebCrypto 或 `sessionStorage` 时报 `unavailable`，`sessionStorage` 中什么也没写。
- **钥匙串存储，5 项**（`expo-secure-store` 的替身，只验证调用方式，不能代替设备上的钥匙串）：
  - 每次调用都带 `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` 和服务名；
  - 秘密一律按记住保存；
  - 索引与秘密的写入、删除顺序；
  - 并发写入时索引完整；
  - 平台的错误消息中即使带有秘密，也不会出现在 `StorageError` 中。
- **其他，2 项：** AsyncStorage 适配器的失败处理；`useHostRegistry` 在注册表变化后重新渲染。

**变异检查：** 以下五处改坏后，对应的测试都失败，恢复后全部通过。

| 改坏的地方 | 失败的测试 |
| --- | --- |
| 读取令牌时不再核对绑定 | 2 项 |
| 忘记时不删令牌 | 6 项 |
| 操作不再排队 | 3 项 |
| 会话中的秘密附带明文 | 1 项 |
| 密钥可以导出 | 1 项 |

### 22.3 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`（应用代码与测试）、`pnpm lint` | 通过 |
| `pnpm test` | 140 项通过：React Native 环境 95 项，Node 环境 45 项 |
| `pnpm test:integration`（真实 Host） | 10 项通过 |
| `pnpm build:web` | 成功 |
| `expo install --check`、`pnpm install --frozen-lockfile` | 依赖与 SDK 匹配；锁文件一致 |
| 平台选择（Metro 打包检查） | 临时在入口导入工厂函数，分别导出 Web 和 iOS 的 JS 包（iOS 不编译为字节码），确认 Web 包只含 IndexedDB 存储、iOS 包只含钥匙串存储；检查后已恢复入口 |
| 仓库检查与文档站 | `version.py check`、ruff、`git diff --check`、pre-commit（已跟踪文件和新文件）通过；文档检查 101 份、0 个问题；文档站用包含本轮改动的固定快照、指定项目的 Python 构建，74 项测试通过，检查了 786 个地址 |

### 22.4 剩余限制

- **未验证（不能当作已通过）：** iOS 构建、模拟器和真机上的钥匙串，钥匙串的访问级别、卸载重装后的残留清理、后台读取；浏览器中实际运行 IndexedDB 和 WebCrypto（测试用的是 fake-indexeddb 和 Node 的 WebCrypto）。上面的 iOS 打包检查只证明平台选择正确，不代表能在设备上运行。
- **Web 多标签页：** 同一浏览器的多个标签页会同时写 `localStorage`，彼此不协调，后写的覆盖先写的；会话期的秘密则按标签页各自保存。以后可以用 Web Locks 或 BroadcastChannel 协调。
- **Web 的安全边界：** 加密只防止直接读取磁盘上的数据，挡不住页面中运行的脚本（XSS）；需要配合严格的 CSP，这会在 Web 部署时处理。
- **记录损坏：** 保存的记录读不出来时，状态为 `failed`，需要用户决定是否丢弃它；界面上的入口按最终设计稿实现，本轮不自动覆盖。
- **ESLint 9：** 安装时 pnpm 提示 ESLint 9 已不再维护。是否升级到 10，要看 `eslint-config-expo` 的支持情况，按约定不在本轮改动依赖版本。

## 23. 第八轮：第 3 步的 review 修复（2026-11-30）

- **基线：** review 基线为 `235b51f5`（即 §22 的提交），开始时工作区干净。
- **范围：** review 提出的六处 P2，仍停在第 3 步。没有接入界面，也没有提前实现第 4 步的连接监督，或第 5 步的配对、自动 TLS、Swift HTTP 层。Host 代码没有改动。
- **与 §22 的关系：** §22 保持原样。§22.1 中"每个会话一把密钥、超过 7 天清理"的设计，以及 §22.4 中"多标签页不协调"的限制，都已被本轮取代，以本节为准。

### 23.1 六处问题与修复

| 问题 | 原因 | 修复 |
| --- | --- | --- |
| 1. 旧标签页能恢复已忘记的 Host 和凭据 | 队列和"已忘记"集合只约束单个实例；操作基于实例自己缓存的状态 | 三层防护：所有操作在同一把存储锁下执行，每次从存储重新读取现状；记录带修订号，写入前核对；被忘记的 Host ID 持久保存为删除标记 |
| 2. 并发首次保存覆盖共享密钥 | 读取、生成和写入密钥不在同一事务中 | 在同一个 IndexedDB 读写事务中原子地"取得或创建"，后到者使用先写入的密钥 |
| 3. 回滚失败后新令牌与旧元数据混用 | 新令牌写在原名下，记录写入失败时删除回滚又失败，错误被吞掉 | 每次保存令牌都用新的秘密名字，与设备 ID、权限范围由一次记录写入同时切换；回滚失败时如实说明，未被记录引用的秘密永不使用，下次加载时清理 |
| 4. Web 切换保存方式中途失败 | 新副本已写、旧副本删除失败，读取已返回新值，但报的是失败 | 中途失败时撤回新副本，报"未修改"；撤回也失败才报"部分完成"，此时保证读到的是新值，错误消息与之一致 |
| 5. 钥匙串部分删除后仍显示持有 | 秘密已删、名字索引更新失败，被当作整体失败 | 索引本来允许列出已不存在的名字，所以秘密删除成功即算成功；注册表在任何秘密操作失败后都读回实际状态，读不到时显示"未知" |
| 6. 会话密钥清理误删活跃会话 | 只凭创建时间判断会话是否结束 | 不再给每个会话单独建密钥，改为一把共享密钥、永不清理；会话期的秘密随 `sessionStorage` 结束，无需猜测会话何时结束 |

### 23.2 关键设计

**存储锁（`src/platform/storage/lock.ts`）：**

- 浏览器支持 Web Locks 时用它，同一来源的所有标签页和窗口依次执行；
- 否则用当前 JS 运行时内共享的锁（iOS 只有一个运行时，测试也走这条路）；
- 锁在操作结束（包括失败）时释放。

**注册表的每次操作：**

1. 在锁内从存储重新读取记录，并查询记录引用的每个秘密是否还在（查询失败的显示为"未知"）；
2. 基于这份现状做决定；
3. 写入前再读一次修订号，与读取时不同就拒绝，报 `conflict`（未修改）。

锁覆盖所有共享它的注册表。修订检查针对不共享锁的写入方；因为检查与写入之间不是原子的，它只能缩小这类冲突的窗口，不能完全消除。

**令牌分代：**

- 秘密名字为 `alphaavatar.token.<Host ID>.<代>`，配对密钥同理；记录中的 `credential.secret` 指明在用的是哪一代。
- 保存新令牌的顺序：先写新一代秘密，再由一次记录写入切换令牌、设备 ID 和权限范围，最后才删除旧一代。
- 加载时，删除没有被任何记录引用的我们自己的秘密。

**失败结果：**

- `StorageError` 和 `HostRegistryError` 都带 `outcome`：`unchanged`（未修改）、`partial`（部分完成，消息写明完成了哪些）、`unknown`（结果未知）。
- AsyncStorage 写入失败时无法判断是否已写入，适配器一律报 `unknown`；注册表随后读回，按修订号判断实际结果：已写入就算成功，没写入就报"未修改"，读不出来才报"未知"。
- 钥匙串：写入只调用一次 `SecItemAdd` 或 `SecItemUpdate`，失败即未修改；删除对三个别名各调用一次 `SecItemDelete`，失败时报"未知"。这两点按 expo-secure-store 的 iOS 源码确认。
- 原来的 `incomplete` 错误类型被 `outcome: "partial"` 取代；新增 `conflict`。
- 令牌状态新增 `unknown`：记录引用了令牌，但秘密存储读不出它是否还在。配对状态改为 `none`、`kept`、`unknown` 三种。

**快照：** 每次操作都会刷新，但内容不变时不通知订阅者，快照对象也保持不变。

### 23.3 测试

所有凭据都是合成数据。

**注册表，41 项**（在原 28 项基础上调整并新增），新增覆盖：

- **两个实例（两个标签页）：**
  - 共享锁时，A 忘记后，B 用旧视图保存令牌、改名或读取令牌都报 `forgotten`，B 的快照随之更新，存储中没有任何残留；
  - A 的删除进行中，B 的写入等锁，结束后报 `forgotten`；
  - 不共享锁时，B 读到 Host 后挂起，A 忘记了它；或者 A 改名、B 存令牌交错进行，B 都报 `conflict`，它写下的新秘密被撤回。
- **令牌替换：** 记录写入失败时，旧令牌和旧设备 ID 继续一起使用；回滚删除也失败时，重载后仍是旧的，多出的那份秘密被清理；记录"其实已写入"时，新令牌与新设备 ID 一起生效。
- **写入结果未知：** 实际已写入、实际未写入、读回也失败三种情况分别报成功、"未修改"、"未知"，并核对重载后的结果。
- **忘记：**
  - 删除报错但秘密实际已删时，继续完成忘记；
  - 读回也失败时，令牌显示"未知"而不是"持有"，重载后恢复为确定的状态；
  - 令牌已删、配对密钥删除失败时报"部分完成"；
  - 秘密已删、记录写入失败时报"部分完成"；
  - 清除令牌时记录写入失败，报"部分完成"，并且显示没有令牌。
- **加载：** 秘密状态查询失败时，令牌显示"未知"，加载照常完成。

**Web 秘密存储，18 项**（真实适配器，fake-indexeddb 加 Node 的 WebCrypto）：

- 两个标签页同时首次保存不同 Host 的凭据，两份都能从任意标签页读出，密钥只有一把；
- 打开 8 天的标签页，在其他标签页新开并保存之后，仍能读出自己会话期的秘密；
- 中途失败：用的是真实的中途故障——IndexedDB 事务在请求发出后被中止，或者 `sessionStorage` 删除失败——而不是在操作开始前抛错。两个切换方向各测"撤回成功→未修改，读到旧值"和"撤回失败→部分完成，读到新值"，并在同一标签页重新打开后核对，同时确认错误消息不含秘密；
- 删除时 IndexedDB 事务被中止，报"未修改"，秘密仍可读。

**钥匙串存储，8 项**（`expo-secure-store` 的替身，只验证调用方式）：

- 写入失败报"未修改"，删除失败报"未知"；
- 秘密已删、索引写入失败时，删除仍算成功，索引里留下的名字在下次清理时去掉；
- 同样的组合放到注册表上：忘记照常完成，下次加载时清理索引。

**其他，4 项：**

- 存储锁：依次执行，失败后继续；有 Web Locks 时使用它；
- AsyncStorage 适配器：写入和删除失败时报"未知"；
- `useHostRegistry`：注册表变化后重新渲染。

**变异检查：** 把各处修复改坏后，对应的测试都失败，恢复后全部通过。

| 改坏的地方 | 对应问题 | 失败的测试 |
| --- | --- | --- |
| 操作基于实例缓存的旧状态，不重新读取 | 1 | 4 项 |
| 去掉修订检查 | 1 | 2 项 |
| 密钥直接覆盖写入，不先取已有的 | 2 | 1 项 |
| 令牌不分代，新令牌写在原名下 | 3 | 5 项 |
| 切换保存方式失败时不撤回新副本 | 4 | 2 项 |
| 钥匙串索引更新失败即报删除失败 | 5 | 1 项（注册表靠读回仍能完成忘记） |
| 秘密操作失败后不读回实际状态 | 5 | 2 项 |
| 模拟原缺陷：新标签页保存时清掉已有密钥 | 6 | 1 项 |

### 23.4 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`（应用代码与测试）、`pnpm lint` | 通过 |
| `pnpm test` | 165 项通过：React Native 环境 113 项，Node 环境 52 项 |
| `pnpm test:integration`（真实 Host） | 10 项通过 |
| `pnpm build:web` | 成功 |
| `expo install --check`、`pnpm install --frozen-lockfile` | 依赖与 SDK 匹配；锁文件一致；本轮没有改动依赖 |
| 平台选择（Metro 打包检查） | 临时在入口导入工厂函数，分别导出 Web 和 iOS 的 JS 包：Web 包只含 IndexedDB 存储，iOS 包只含钥匙串存储；两个包都含锁模块（iOS 上 `navigator.locks` 不存在，会退回运行时内的锁）。检查后已恢复入口 |
| 仓库检查与文档站 | `version.py check`、ruff、`git diff --check`、pre-commit（本轮改动和新增的文件）通过；文档检查 101 份、0 个问题；文档站用包含本轮改动的固定快照、指定项目的 Python 构建，74 项测试通过，检查了 786 个地址 |

### 23.5 剩余限制

- **未验证（不能当作已通过）：**
  - iOS 构建、模拟器和真机上的钥匙串；
  - 浏览器中实际运行的 IndexedDB、WebCrypto 和 Web Locks，以及多标签页的实际交错。

  测试用的是 fake-indexeddb、Node 的 WebCrypto 和锁的替身；打包检查只证明平台选择正确。
- **不共享锁的写入方：** 浏览器支持 Web Locks 时不会出现这种情况。不支持时，修订检查只能缩小冲突窗口，无法完全消除；而且某个标签页加载时的清理，可能删掉另一个标签页正在写、但记录还没引用的新秘密，结果是那次保存的令牌丢失（不会混用，也不会泄漏）。
- **其他标签页的显示：** 其他标签页的列表要等它下一次操作或加载时才更新，本轮没有做跨标签页的主动推送（例如 BroadcastChannel）。
- **会话期秘密的范围：** 会话期的秘密保存在 `sessionStorage` 中，只属于保存它的那个标签页（及其重新加载）。另开的标签页看到的令牌状态是"没有"。
- **删除标记：** 最多保留最近 200 个；更早的 ID 被拒绝时报 `not_found` 而不是 `forgotten`，同样不会恢复。
- **沿用 §22.4 的限制：** Web 加密防不住页面内恶意脚本，要靠 CSP；保存的记录损坏时的处理入口，等界面设计；ESLint 9 已不再维护，仍未升级。

## 24. 第九轮：没有 Web Locks 时迟到写入撤销忘记（2026-11-30）

- **基线：** review 基线为 `f13020bd`（即 §23 的提交），开始时工作区干净。
- **review 结论：** Figma 收尾通过；§23 的六处修复中五处没有新问题，第 1 处仍有一个 P2。远端 App CI 通过（165 项测试、类型检查、lint、Web 构建）。
- **范围：** 只修这一处并补回归测试，仍停在第 3 步，不进入第 4 步。Host 代码没有改动。
- **与 §23 的关系：** §23 保持原样。其中以下说法已被本轮取代，以本节为准：
  - 修订检查作为一层防护；
  - `conflict` 错误；
  - §23.5 中"不共享锁的写入方"那条限制。

### 24.1 问题

修订检查（一次读取）和写入是两个独立操作，没有跨标签页的锁时，两者之间存在窗口。review 控制时序复现了：

1. 标签页 A 改名，通过最后一次修订检查，暂缓写入；
2. 标签页 B 完成忘记，删除标记已保存；
3. A 写入旧数据，覆盖了整份记录，连同删除标记；
4. 重载后，Host 重新出现，令牌状态为 `none`。

§23 的测试把挂起点放在最后一次修订检查之前，没有覆盖这个窗口。§23.5 把这种情况写成"令牌可能丢失"也不准确：实际上"忘记不会被迟到写入撤销"这条保证不成立。

### 24.2 修复

**唯一保证：所有写入方共享同一把互斥锁。**

- **Web：** 只用 Web Locks（互斥模式），覆盖同一来源的所有标签页和窗口。
- **Web 上没有 Web Locks（旧浏览器，或非安全上下文）：**
  - 不再退回只覆盖单个页面的锁；每次调用都以 `unavailable` 失败，不执行任何操作；
  - 注册表加载失败，状态为 `failed`，失败原因为 `unavailable`；此后每次修改都同样被拒绝，存储既不读也不写；
  - WebCrypto 同样要求安全上下文，所以这类页面本来就保存不了秘密。
- **iOS：** App 只有一个 JS 运行时，它就是存储的全部写入方，所以用运行时内的锁。
- **平台选择：** 由 `storage-lock.ts` 和 `storage-lock.native.ts` 决定，与秘密存储的平台分法一致。
- **注册表的 `lock` 参数改为必填**，调用方必须明确选用哪把锁来提供保证。
- **在锁内：** 每次操作都从存储重新读取，再做决定并写入，中间没有其他写入方。

**去掉写入前的修订检查和 `conflict`：** 修订检查不是原子的，消除不了竞态，留着只会让人误以为多了一层保证。修订号仍然保留，用途只剩一个：写入结果未知时读回判断是否已写入（§23.2）。

持久的删除标记保留，用于让每个实例都能准确报出 `forgotten`。

### 24.3 测试

**回归测试（`tests/storage/host-registry-tabs.test.ts`，3 项）：** 在 Node 自带的真实 Web Locks（`worker_threads.locks`，即浏览器的 LockManager API）上运行两个标签页。

- **review 的时序：**
  - 标签页 A 的改名已完成全部读取，挂在最后的写入上，然后 B 发起忘记；
  - 确认 B 在 A 持锁期间一直等待，没有读取任何东西；
  - A 写完后 B 才忘记。重载后 Host 不存在、秘密为空、删除标记在，再改名报 `forgotten`。
- **反方向：** B 的忘记挂在写入上，A 发起改名，A 报 `forgotten`。
- **没有 Web Locks：** 加载报 `unavailable`，状态为 `failed`；修改同样被拒绝；记录和秘密都没有被读写。

**单元测试：**

- 注册表测试中的所有实例默认共享同一把锁，模拟持有 Web Locks 的多个标签页。
- 原来两项"不共享锁时报 `conflict`"的测试已删除：这种配置不再支持。
- 补了 review 时序的两个方向，所以注册表测试仍是 41 项。
- 锁的测试 3 项：Web 上使用 Web Locks；没有 Web Locks 时不执行并报 `unavailable`；iOS 用运行时内的锁。

**变异检查：** 改坏后对应的测试都失败，恢复后全部通过。

| 改坏的地方 | 失败的测试 |
| --- | --- |
| Web 锁不互斥，直接执行 | 3 项（包括 review 时序的回归测试） |
| 没有 Web Locks 时退回单页面锁 | 2 项 |
| 操作基于实例缓存的旧状态 | 6 项 |

### 24.4 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`（应用代码与测试）、`pnpm lint` | 通过 |
| `pnpm test` | 170 项通过：React Native 环境 115 项，Node 环境 55 项 |
| `pnpm test:integration`（真实 Host） | 10 项通过 |
| `pnpm build:web` | 成功 |
| `expo install --check`、`pnpm install --frozen-lockfile` | 依赖与 SDK 匹配；锁文件一致；没有改动依赖 |
| 平台选择（Metro 打包检查） | Web 包查找 `navigator.locks`，iOS 包不查找；iOS 包虽含 `webLock` 的代码（与 `runtimeLock` 同属一个模块），但不会调用。检查后已恢复入口 |
| 仓库检查与文档站 | `version.py check`、ruff、`git diff --check`、pre-commit（本轮改动和新增的文件）通过；文档检查 101 份、0 个问题；文档站用包含本轮改动的固定快照、指定项目的 Python 构建，74 项测试通过，检查了 786 个地址 |

### 24.5 剩余限制

- **未验证（不能当作已通过）：** 浏览器中实际的 Web Locks 和多标签页交错；iOS 构建、模拟器和真机上的钥匙串。测试用的是 Node 的 LockManager，它与浏览器实现的是同一个 API，但并不是浏览器。
- **需要 Web Locks：** 不支持 Web Locks 的浏览器（Safari 15.4 之前、Firefox 96 之前，或非安全上下文）无法使用 Host 列表。
- **长时间挂起的操作：** 某个标签页的存储操作一直不结束（例如 IndexedDB 被阻塞）时，会一直占着锁，其他标签页的修改只能等待。
- **iOS 的锁只覆盖 App 的 JS 运行时：** 将来如果加入共享存储的 App 扩展，需要另外协调。
- **§23.5 的其他限制照旧：** 其他标签页的列表要等下次操作才更新；会话期的令牌只属于保存它的标签页；删除标记最多保留 200 个；CSP、记录损坏的处理入口、ESLint 9。

## 25. 第十轮：第一批第 4 步，连接监督与各条状态轴（2026-11-30）

- **基线：** 远端 `dev/v0.7.0` 的 `11200539`（第 3 步 review 已通过，CI 全绿），开始时工作区干净。
- **范围：** 连接服务、状态接口和测试，完成后停在第 4 步。
  - 不接入页面（第 6 步），不做配对流程、自动 TLS、连接邀请、Swift HTTP 层（第 5 步）或实时会话加入；
  - 不改 Host，也不涉及 v0.8.0 的持久化恢复与跨设备执行移交。
- **与 Figma 的对齐：** 只读了设计文件中 Host、Setup、Overview 三个功能页的 "Behavior & contracts"，以及组件页的 "Connection & trust"，没有修改设计文件。用到的约定：
  - 重连顺序："带抖动的退避 → 可信传输 → 身份 → 兼容 → 鉴权读取"；后台暂停轮询，回到前台立即刷新；
  - 从不自动重放 POST、启动、停止、保存；
  - `started_at` 变化时重新读取 Host、Avatar 和配置；
  - 401 停止鉴权重试并要求重新配对；403 表示权限不足；
  - 不可达不等于 Host 已停止（E01："上次看到…·状态未知"）；
  - 未签名的 `host_id` 比对不是经过认证的身份核验，未知、待定或未检查的值一律不显示"已验证"；
  - 按事实判断配置：运行中、配置来自显式文件时，没有默认 bundle 也成立；"已停止且有默认 bundle"只表示已保存，未经验证；bundle 列表为空不证明"未配置"。

### 25.1 关键设计

**连接监督（`src/services/connection-supervisor.ts`）：** 跟随注册表中选中的 Host，每次检查按顺序进行，任何一步不通过就停在那里：

1. `GET /v1/host`，不带令牌（`HostClient.probe()` 从不附加令牌）：地址是否可达，传输信任来自传输层报告的 TLS 情况；
2. 只在传输可信时，比对 `host_id` 与记录，并检查 API 版本；
3. 只有这时才从注册表读取令牌，并同时发出 `GET /v1/host/status` 和（到期时的）`GET /v1/configs`。

所以每个带令牌的请求，在同一次检查中都先经过一次不带令牌的身份核对。

**所有权与取消：**

- 监督一个 Host 的过程称为一代，它拥有自己的 `AbortController`、唯一的定时器，以及至多一个正在进行的检查。
- 停止监督、切换 Host、这个 Host 的记录变化（地址、身份、令牌、传输信任）、App 进入后台，都会结束当前这一代：中止它的请求，清除定时器，迟到的结果按代次丢弃。
- 检查不会重叠：检查进行中调用 `refresh()`，只在它结束后再补一次。

**节奏（考虑耗电）：**

| 情况 | 间隔 |
| --- | --- |
| Avatar 或某个操作处于中间状态 | 1 秒 |
| 稳定 | 5 秒，没有变化时每次增加一半，最多 30 秒 |
| 失败后 | 从 1 秒起指数退避到 60 秒，并加抖动（上限的一半到全部之间） |
| 等待用户处理（身份变化、未配对、令牌被拒、重定向） | 每 60 秒只做一次身份探测 |
| 配置列表 | 至少每 60 秒读一次；Host 重启、Avatar 运行变化、`restart_required` 变化时立即读 |

**状态轴（`src/services/connection-view.ts`）：**

| 状态轴 | 取值 |
| --- | --- |
| 链路 | `unknown`、`reachable`、`unreachable`（原因 `network` 或 `timeout`）、`stopping`（Host 回答正在关闭）、`redirected`、`unsupported`（平台还没有传输层）；附上次可达时间、连续失败次数、下次检查时间 |
| 传输信任 | `plain_loopback`、`system_trusted`、`pinned`（第 5 步的原生传输）、`untrusted`（经明文 HTTP 连接另一台机器） |
| Host 身份 | `new`、`matches`、`changed`、`moved`（身份是在别的地址上确认的，改地址后等待用户确认）、`unverified`（传输不可信，只显示记录的身份） |
| 兼容 | `compatible`、`incompatible`，并注明出在哪个应答（`identity`、`status` 或 `configs`） |
| 授权 | `unpaired`、`withheld`（附原因：传输、身份或兼容）、`authorized`（附权限范围）、`insufficient`（403）、`rejected`（401，附清理结果）、`storage_failed`（附存储失败原因） |
| 事实 | Host 事实、Avatar 视图、配置列表，各自标明 `unknown`、`current` 或 `last_seen` |
| 重启 | 同一 `host_id` 的 `started_at` 变化的次数和最近时间 |

- 断线、暂停、记录变化、授权丢失时，所有已读到的事实都改标为 `last_seen`；切换 Host 时清为 `unknown`。
- 配置情况由纯函数 `configurationOf` 推导，只给出事实，没有"已配置／未配置"字段：运行配置的来源与目标、bundle 数量、是否设置了默认 bundle、最近一次失败、是否需要重启、设置文件的问题。

**凭据：**

- 身份变化、改地址后尚未确认、传输不可信、API 不兼容时，都不读取令牌。
- 令牌读取失败显示为 `storage_failed`，不当作未配对，也不改用别的令牌。
- 收到 401 时：
  - 记住被拒的那个令牌，之后不再发送它，即使清理失败、用户手动刷新也一样；
  - 用新增的 `HostRegistry.clearToken(id, rejected)` 删除令牌：只在当前持有的仍是那个令牌时才删，所以迟到的 401 不会删掉期间新存入的令牌；
  - 清理结果为 `cleared`、`superseded`，或者存储失败时的结果（未修改／部分完成／未知）。
- 收到 403 时：保留令牌，停止鉴权读取，直到用户刷新或这一代结束；不会自动重新配对。

**平台：**

| 平台 | 传输层 | 前后台 |
| --- | --- | --- |
| Web | `fetchTransport()` | 页面可见性 |
| iOS | 暂无（`platformTransport()` 返回 null，链路显示 `unsupported`，不启用 React Native 的 fetch） | `AppState`，`inactive` 不算后台 |

- `HttpResponse` 新增 `tls` 字段：fetch 对 HTTPS 应答报 `system`（浏览器已校验证书），对 HTTP 报 null；`pinned` 留给第 5 步的原生传输。
- 新增可注入的时钟 `Clock`；工厂函数为 `createConnectionSupervisor(registry)`，状态接口为 `useConnection(supervisor)`。

**与计划（§13.10）的差异：**

- **轮询 `/v1/host/status`，而不是 `/v1/avatar`：** 两者的 Avatar 视图相同，而 status 还带有 `started_at` 和 `host_id`，所以每次轮询都能同时发现重启和身份变化，请求数不变。
- **每次检查都先做身份探测：** 在不带令牌的身份核对之后才发送令牌。比计划多一个很小的请求，但即使同一端口在两次轮询之间换成了另一个 Host，令牌也不会发给它。
- **401 后立即清除令牌：** 计划写的是"新配对成功后才替换旧令牌"，本轮按现在的要求"按现有存储接口处理失效凭据及清理结果"，并改为只清除被拒的那个令牌。被拒的令牌不再发送，重新配对后存入新令牌。

### 25.2 测试

所有 Host、令牌和身份都是合成数据。

**单元测试（`tests/unit/connection-supervisor.test.ts`，32 项）：** 使用可控时钟、带假 Host 的网络（会遵守取消和超时，可以挂起请求或注入故障），以及可控的前后台。

- **检查与节奏：**
  - 检查的顺序和并发，且视图中不含令牌；
  - single-flight：多次 `refresh` 只多跑一次；
  - 节奏 5→7.5→11.25→16.9→25.3→30 秒，启动中 1 秒；
  - 没有传输层的平台不发请求，也不留定时器。
- **Host 不应答：**
  - 退避 1→2→…→60 秒、抖动下限，事实改标为上次看到；
  - 5 秒超时并结束请求，恢复后自动回到 `reachable`；
  - 重定向不跟随；Host 回答正在关闭。
- **切换与前后台：**
  - 切换 Host 时中止旧请求，每个 Host 只收到自己的令牌；
  - 不遵守取消的传输送来的迟到应答被丢弃；
  - 后台暂停，回到前台立即检查；
  - 快速切换、暂停和停止之后，没有残留的请求、定时器或订阅；
  - 所有请求都是 GET。
- **令牌：**
  - 身份变化、读取状态时换成了别的 Host、改地址、明文 HTTP 连接另一台机器、API 不兼容时，都不发送；
  - 系统信任的 HTTPS 上照常发送；
  - 存储失败；
  - 401 清除令牌并停止鉴权读取；401 后令牌删不掉，也不会再发送；401 迟到期间存入的新令牌被保留并使用；
  - 403 保留令牌，直到刷新才重试。
- **事实：** 重启后重新读取，且与身份变化分开；status 应答不合规时停止读取。
- **配置事实，4 项；`useConnection`，1 项。**

**注册表：** 新增 1 项，只清除被拒的令牌。

**变异检查：** 改坏后对应的测试都失败，恢复后全部通过。

| 改坏的地方 | 失败的测试 |
| --- | --- |
| 身份探测携带令牌（监督与客户端两处都改坏） | 9 项 |
| 不比对 `host_id` | 1 项 |
| 改地址后不等用户确认 | 1 项 |
| 明文 HTTP 视为可信 | 1 项 |
| 不检查代次 | 1 项 |
| 去掉 single-flight | 1 项 |
| 后台不暂停 | 1 项 |
| 不退避 | 2 项 |
| 不记住被拒的令牌 | 2 项 |
| 403 后继续鉴权读取 | 1 项 |
| 不识别重启 | 1 项 |
| 存储失败显示为未配对 | 1 项 |
| 清除令牌时不比对 | 1 项 |
| status 应答不复核 `host_id` | 1 项（第一次变异时没有测试抓到，已补测试） |

第一次做"身份探测携带令牌"的变异时只改了监督一处，测试没有失败：`probe()` 本身从不附加令牌，所以令牌仍然没有发出。这说明这里有两层保护，于是改为两处同时改坏来验证。

**真实 Host（`tests/integration/supervisor.integration.test.ts`，6 项）：** 真实 HTTP、真实时钟和较短的间隔；Host 运行在临时主目录中，没有 Avatar 配置、模型或付费服务。测试同时以 Host 本机用户的身份，经本地 socket 批准配对、启动、停止和吊销。测试辅助新增 `halt()` 和 `resume()`，在同一主目录和端口上停止、再启动 Host。

1. 空配置：能读取管理状态，bundle 数为 0、未设默认 bundle，不显示"未配置"；第一个身份探测不带令牌。
2. 启动失败：读到失败阶段 "select application configuration"，Host 仍可达。
3. 停止后：显示不可达，事实标为上次看到；重启后识别为同一个 Host 重启（身份仍为 `matches`），重新读取并恢复授权。
4. 两个隔离的 Host（两个主目录、两个端口）之间来回切换：每个 Host 只收到自己的令牌。
5. 吊销设备后：清除令牌，之后 2 秒内没有任何带令牌的请求，身份探测照常进行。
6. App 发出的所有请求都是 GET。

测试结束后没有残留的 Host 进程或临时目录。

### 25.3 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 204 项通过：React Native 环境 149 项，Node 环境 55 项 |
| `pnpm test:integration`（真实 Host） | 16 项通过：原有 10 项，连接监督 6 项 |
| `pnpm build:web` | 成功 |
| `expo install --check`、`pnpm install --frozen-lockfile` | 依赖与 SDK 匹配；没有新增依赖 |
| 平台选择（Metro 打包检查） | Web 包含页面可见性和 fetch 传输；iOS 包不含页面可见性，`platformTransport()` 返回 null。iOS 包里仍有 fetch 传输的代码，因为 HTTP 的入口模块导出了它，Metro 也不剔除未用代码；但 iOS 上不会调用它，而且它在 React Native 上没有显式传入 fetch 时会拒绝创建。检查后已恢复入口 |
| 仓库检查与文档站 | `version.py check`、ruff、`git diff --check`、pre-commit（本轮改动和新增的文件）通过；文档检查 101 份、0 个问题；文档站用包含本轮改动的固定快照、指定项目的 Python 构建，74 项测试通过，检查了 786 个地址 |

### 25.4 剩余限制

- **未验证（不能当作已通过）：**
  - 浏览器中实际运行（页面可见性、跨域、证书）；
  - iOS 构建、模拟器和真机：真机上的 Host 调用要等第 5 步的 Swift 传输层，所以 iOS 的连接监督现在只能报 `unsupported`；
  - `AppState` 只用替身测试过。

  单元测试用的是假的网络和时钟，真实 Host 测试是在 Node 中运行的。
- **"已停止"与"不可达"无法区分：** 没有独立的服务控制器（§13.12 第 7 项），链路只显示不可达。Host 主动回答正在关闭时显示 `stopping`。
- **没有状态推送：** 只能轮询（§13.12 第 2 项）。中间状态下每秒一次。
- **多个标签页各自监督：** 同一浏览器的多个标签页会分别轮询同一个 Host。后台标签页会暂停，所以实际同时轮询的只有可见的那个。
- **改地址后的确认：** 身份状态为 `moved` 时，需要用户核对后通过注册表 `confirmIdentity` 确认，这个界面属于第 5、6 步。确认之前令牌一律扣留。
- **`pinned`：** 由第 5 步的原生传输报告；Web 无法固定公钥，不受信任的证书在浏览器中直接表现为不可达。
- **重定向：** 显示传输层给出的说明（最多只含目标的来源）。修改地址由用户完成。

## 26. 第十一轮：第 4 步的 review 修复（2026-12-01）

- **基线：** review 基线为 `cac4ddfc`（即 §25 的提交），开始时工作区干净。
- **review 结论：** 4 处 P2。代次取消、切换 Host、后台暂停、迟到结果的丢弃没有发现其他阻塞问题。远端 App CI 通过（204 项测试、类型检查、lint、Web 构建）。
- **范围：** 只修这 4 处并补回归测试，仍停在第 4 步，不进入第 5 步。不改 Host，也没有修改发布文档。
- **与 §25 的关系：** §25 保持原样。§25.1 中"身份探测成功后链路的连续失败次数清零"一处已被本轮取代。

### 26.1 问题与修复

| 问题 | 原因 | 修复 |
| --- | --- | --- |
| 1. 并发读取中的 401 被另一条失败掩盖 | 先看状态请求的结果：它超时就按超时处理并返回，配置请求的 401 被忽略，下一轮又发送被拒的令牌 | 同时检查两个结果，按信息量排序：401 > 403 > 不合 API v1 的应答 > 没有应答。任一请求收到 401，都停止重发并精确清除 |
| 2. 受保护的读取连续失败时，退避停在首档 | 每次公开身份探测成功都会把失败次数清零 | 失败次数由监督器自己记录，只有整次检查没有出现暂时性失败时才清零。身份探测成功不再清零，所以状态请求连续返回 500 时会按 1、2、4、8、16 秒退避。重定向是等待用户处理的情况，不计为失败 |
| 3. 已知的协议不兼容被身份探测覆盖为"兼容" | 只做公开身份探测的检查，会把兼容状态改写为身份应答的结论 | 每个 Host 记住哪个鉴权接口的应答不合 API v1。只做身份探测时，兼容状态保留这个结论（标为上次看到），授权保持"因不兼容而扣留"。只有当该接口在刷新或新一代的检查中按 v1 应答时，才改为兼容 |
| 4. 同一设备替换令牌后，迟到的旧 401 阻止自动恢复 | 新令牌的 `deviceId` 不变，连接目标的标识没有变化，所以不会开启新一代；旧请求的 401 在当前一代中被处理 | 注册表的 `HostEntry.token` 新增 `credential`：所存令牌的标识（秘密名字中的代号，不是令牌本身），每次存入令牌都会变。监督器把它纳入连接目标的标识，所以替换令牌就会开启新一代：旧请求被中止，迟到的应答被丢弃，并用新令牌重新核验和读取 |

第 4 处修复时，我曾在清理结果为 `superseded` 时额外加一次自动刷新，后来去掉了：存入新令牌已经必然开启新一代，并用新令牌恢复读取，这条路径不会被任何实际的时序用到。

### 26.2 测试

新增 4 项回归测试，按 review 的复现方式，在可控时钟和网络上运行：

1. 令牌已吊销，状态请求一直没有应答，10 秒后超时，配置请求返回 401：显示被拒，令牌被清除，之后 10 分钟内没有任何带令牌的请求。
2. 身份探测每次都成功，状态请求连续 6 次返回 500：间隔依次为 1、2、4、8、16 秒，失败计数为 6；读取恢复后计数清零，回到稳定节奏。
3. 状态应答不合 API v1：随后 5 分钟只做身份探测，兼容状态始终是"上次看到：不兼容（status）"，不发送令牌；用户刷新后，状态按 v1 应答，才改为兼容并恢复授权。
4. 用同一 `deviceId` 存入新令牌，并且传输不遵守取消：旧令牌的 401 迟到也被丢弃，授权从未显示为被拒；不需要手动刷新就用新令牌读取，120 秒后仍为已授权。

另外，注册表测试中的令牌字段断言加上了 `credential`。

**变异检查：** 逐一撤销修复，对应的测试都失败，恢复后全部通过。

| 撤销的修复 | 失败的测试 |
| --- | --- |
| 只看第一个失败的读取 | 第 1 项 |
| 身份探测成功即清零失败次数 | 第 2 项 |
| 身份探测覆盖已知的不兼容 | 第 3 项 |
| 连接目标的标识不含 `credential` | 第 4 项 |

第一次做第 2 项变异时，替换的那行代码在文件中出现了两次，变异没有生效，测试照常通过。改用只在身份探测处出现的代码重做后，测试失败。

### 26.3 验证

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 207 项通过 |
| `pnpm test:integration`（真实 Host） | 16 项通过；没有残留的 Host 进程或临时目录 |
| `pnpm build:web` | 成功 |
| `expo install --check`、`pnpm install --frozen-lockfile` | 依赖与 SDK 匹配；没有改动依赖 |
| 仓库检查 | `version.py check`、ruff、`git diff --check`、pre-commit（本轮改动的文件）通过；文档检查 101 份、0 个问题 |

本轮没有修改发布文档（README 中的说明仍然成立；`docs/manifest.yaml` 把 agent-logs 标为内部文档），所以只做了文档检查，没有构建文档站。

### 26.4 剩余限制

§25.4 的限制照旧，仍未验证：真实浏览器、iOS 构建与真机、`AppState`。

## 27. 第 4 步收尾（2026-12-01）

第 4 步"连接监督与各条状态轴"已通过 review，CI 全绿。

- **提交：** 实现在 `cac4ddfc`（§25），review 修复在 `fa438be0`（§26）。
- **最终状态：** App 测试 207 项、真实 Host 集成测试 16 项。
- **仍未验证：** 浏览器、iOS 构建与真机、`AppState`（§25.4）。

## 28. 第十二轮：第一批第 5 步，可信连接与配对（2026-12-01）

- **基线：** 远端 `dev/v0.7.0` 的 `fa438be0`，开始时工作区干净。
- **本轮范围：** 包括配对所需的 Host 前置能力（局域网 TLS 与连接邀请）、iOS 原生传输层、配对服务与状态流程，以及本步必需的几个界面。
- **不在本轮：** 第 6 步的完整页面、实时会话、设备内 runtime；开发机现有的网络入口也没有改动。
- **依据：** 现行计划 §13.10、§13.14 第 5 步、§13.17，以及 Figma 的现行页面：Setup 的 C16–C26、D00、D03，Host 的 E03，以及三个功能页的 Behavior & contracts。

### 28.1 连接范围

产品不把"同一 Wi‑Fi"当作限制，以下几件事分开判断，互不替代：

| 判断 | 由什么决定 |
| --- | --- |
| 网络是否可达 | 地址能否从设备访问到 |
| TLS 是否可信 | 系统信任的证书，或者用户确认过的公钥 |
| Host 身份 | 公开的 `host_id`，不是密码学证明 |
| 配对授权 | Host 用户的批准 |

- 邀请不是网络通道：它只携带地址等信息，不能让地址变得可达。
- LiveKit 能连接，也不代表管理接口可达。
- 同一套流程既适用于局域网地址，也适用于任何可达的远程 HTTPS 入口（`host pair --url`）。
- 家庭 NAT 下的自动异地接入需要外部基础设施，本轮只形成方案，见 §28.7。

### 28.2 Host 前置能力（`avatar-host/.../service/management/`）

**局域网 TLS（`tls.py`，新增）：**

- 监听非回环地址而又没有配置 `management.tls` 时，Host 不再报错，而是使用自己的证书：
  - 首次使用时生成 EC P-256 密钥，保存为 `settings/management.key`（0600）；
  - 为它签发自签名证书 `settings/management.crt`，有效期 825 天；到期前 30 天用同一把密钥重新签发，所以设备固定的公钥保持不变；
  - 手工替换了密钥时，证书随之换新，公钥也随之改变。
- 配置了 `management.tls` 时，按原样使用其中的证书。
- `spki_pin` 计算证书公钥的固定值：DER 形式 SubjectPublicKeyInfo 的 SHA-256，base64url 编码、不带填充。
- `pin_for_people` 把它显示为十六进制、每四位一组，与 App 的显示一致，方便人工核对。
- `GET /v1/host` 新增 `tls_spki`：Host 自己提供的证书的公钥固定值；在回环地址上，或者位于 TLS 代理之后时为 null。

**连接邀请（`invitation.py`，新增）：**

格式为 `alphaavatar://pair?v=1&url=…&code=…&expires=…&host=…&fp=…[&spki=…]`，只包含：

- 可达的入口地址：必须是 HTTPS；明文 HTTP 只允许回环地址；不含用户信息、查询或片段；
- 有期限的配对信息：配对码及其到期时间；
- 身份核对材料：`host_id`、Host 指纹，以及 Host 自己提供证书时的公钥固定值。

不包含设备令牌或任何凭据。

- **地址的来源：**
  - 调用方给出的 `url`，在生成新配对码之前先校验，所以地址不合格时当前配对码不受影响；
  - 否则用 Host 的 URL；
  - Host 监听所有地址时，用本机在局域网中的地址：对 TEST-NET 地址做一次 UDP connect 来选出路由，不发送任何数据。
- **API：** `POST /v1/pairing/codes` 新增可选请求体 `{"url"}`，应答中新增 `invitation`、`invitation_url`、`invitation_problem` 和 `tls_spki`。

**CLI：**

- `alphaavatar host pair` 新增 `--url`。
- 输出地址、配对码、Host 指纹、TLS 公钥（人工核对格式）和到期时间，并在终端中显示二维码和邀请链接。
- 已用真实 CLI 在临时主目录中运行 `host start --bind 0.0.0.0` 和 `host pair --url …` 验证：密钥和证书均为 0600，二维码和链接正常输出。

**依赖：**

- `avatar-host` 直接声明 `cryptography>=43,<47`。锁文件中原本就有 46.0.3（由插件间接引入），版本没有变化。
- 新增 `segno>=1.6,<2`，用于在终端显示二维码：纯 Python、无其他依赖、BSD 许可。锁文件中新增 segno 1.6.6。
- 两个下限版本（cryptography 43.0.0、segno 1.6.0）都用 `uv run --with` 验证过本次用到的接口。
- **请 review 是否接受新增 segno。**

**测试：**

- 管理服务测试 72 项。新增内容：
  - 自有证书：生成与保存（0600）、续签后公钥不变、换密钥后公钥改变、读取已配置的证书；
  - 在 0.0.0.0 上实际进行 TLS 握手，核对所提供证书的公钥与 `tls_spki` 一致；
  - 邀请：内容、`--url`、拒绝不合格的地址、监听所有地址时使用局域网地址；
  - 人工核对格式。
- Host 全部测试 803 项通过。

### 28.3 iOS 原生传输层（`avatar-app/modules/alphaavatar-transport`，Swift／URLSession）

这是本地 Expo 模块，Expo 自动链接能识别它（`AlphaAvatarTransport` pod、`AlphaAvatarTransportModule`）。

- **会话与信任：**
  - 每个"来源 + 公钥固定值"对应一个 `URLSession`。
  - TLS 连接会复用，证书只在建立连接时评估一次；同一会话中的所有连接都按同一个固定值判断，并记录最近一次的信任方式，复用的连接据此报告。
  - 固定值变化时，作废该来源原来的会话。
  - 没有实现会话级的证书挑战处理，所以 URLSession 会把服务器信任挑战交给按任务的处理方法，从而知道挑战属于哪一次请求。
- **证书校验：**
  - 先用 `SecTrustEvaluateWithError` 按系统方式校验（证书链与主机名）。
  - 不通过时，只接受叶证书公钥与固定值一致的情况。
  - 拒绝时记录对方证书的公钥固定值，报 `untrusted`，供用户核对。
- **重定向：** 在跟随之前拒绝（`willPerformHTTPRedirection` 返回 nil），3xx 应答报为 `redirected`，只给出目标的来源。所以令牌、配对码、设备密钥和请求体都不会被转发。
- **超时：** 截止时间覆盖整个交换，包括响应体的读取。
- **取消：**
  - JS 调用 `cancel(id)` 时取消对应的任务。
  - `cancel` 可能先于 `send` 到达（两者经不同队列跨桥），这种情况先记下，`send` 开始时立即以 `aborted` 结束。
  - 所有结果都以完成的方式返回，从不抛出异常。
- **SPKI 计算：** 解析 DER，提取 TBSCertificate 中的 SubjectPublicKeyInfo，再用 CryptoKit 计算 SHA-256。
- **JS 适配层（`src/platform/http/native-transport.ts`）：**
  - 中止时同时在原生侧取消，之后的迟到结果直接丢弃；
  - JS 侧另设一个兜底截止时间（原生截止时间再加 2 秒）；
  - 不转发原生侧的错误消息。
- **平台选择：** iOS 上的 `platformTransport()` 改用原生传输层，从不使用 React Native 的 fetch。
- **iOS 配置（`app.config.ts`）：**
  - `NSLocalNetworkUsageDescription`；
  - `NSAppTransportSecurity.NSAllowsLocalNetworking`，以便在局域网中经固定公钥访问自签名证书；
  - 深链 scheme 沿用原有的 `alphaavatar`。
- **TLS 终端与 Host 应用身份分开表达：**
  - 传输状态轴改为 `{state, key, hostCertificate}`：`key` 是 TLS 终端证书的公钥，`hostCertificate` 表示它是否就是 Host 自己的证书（与 `tls_spki` 比对）；
  - 身份状态轴仍是公开的 `host_id`，不称作已验证。
- **连接监督：** 带上记录中的固定值。传输层报 `untrusted` 时：
  - 传输状态为 `untrusted`，附对方证书的公钥；
  - 身份状态为 `unverified`；
  - 扣留令牌；
  - 按"等待用户处理"的节奏（60 秒）检查，而不是退避重试。

**传输层契约的变化：**

- `HttpRequest.pin`；
- `HttpResponse.spki`；
- 新增失败类型 `untrusted`，`TransportError.spki` 和 `HostError.detail.spki` 携带对方证书的公钥；
- `HostClient` 的 `pin` 选项，`probe()` 应答新增 `spki`。

### 28.4 配对服务与状态流程（`src/services/pairing.ts`）

流程为：核对 → 确认目标 → 发起请求 → 等待批准 → 安全保存 → 交给连接监督。每次配对是一代，结束时中止它的请求和定时器，迟到的结果直接丢弃。

1. **核对：**
   - 不带任何秘密请求 `GET /v1/host`。
   - 传输必须可信：系统信任的证书、邀请中的公钥（或手动输入时用户核对过的公钥），或者本机上的明文 HTTP。
   - 邀请中的公钥与实际证书不符时，不提供"仍然信任"的选项，只能重新生成邀请。
   - 来自邀请时，`host_id` 必须与邀请一致，否则报"应答的不是这个 Host"。
   - 邀请已过期时，什么都不发送。
2. **确认目标：** 显示地址、传输信任方式、Host 的 ID 与指纹（注明不是密码学证明），以及请求的权限 `manage`。
3. **发起请求：**
   - 先在注册表中保存 Host 记录、传输信任（固定公钥、系统证书或回环）和已确认的身份，再只发送一次 `POST /v1/pairing/requests`。
   - 失败原因分开表达：配对码错误、没有有效的配对码、请求被拒、本机存储失败（此时什么都没发送）、结果未知（没收到应答，不会自动重发）。
4. **等待：**
   - 设备密钥和请求 ID 存入秘密存储，App 重启后可以接着等待。
   - App 在前台时每 2 秒查询一次；网络中断时降低频率继续查询；在后台不查询，回到前台立即查询。
   - 设备指纹由本机根据设备密钥计算，并且已在真实 Host 上核对与 Host 显示的一致。
   - 停止等待只停止本机的等待，请求留在 Host 上，可以继续等待。
   - Host 拒绝、请求过期（本机也按到期时间判断）、Host 重启后查不到请求（404），都作为终止状态。
5. **保存：**
   - 令牌只交付一次，取得后写入秘密存储，并记下获准的权限范围。
   - 存储失败时，令牌只保存在内存中，用户可以重试保存，不会再向 Host 取一次；放弃后只能重新配对。
   - Host 显示已批准但令牌已被取走时，报"令牌已丢失"，提示重新配对。
6. **保存成功后：** 清除配对用的秘密，选中这个 Host，连接监督随之接管。
7. **离开配对：** 只清除本机保存的请求，Host 上的请求保持不变。断开连接不会停止 Avatar。

### 28.5 界面（只做本步必需的部分）

`app/_layout.tsx` 用 `AppServicesProvider`（`state/services.tsx`）统一创建以下服务：

- 注册表；
- 唯一的平台传输层；
- 连接监督；
- 配对服务。

它负责加载注册表、开始连接监督，并接着等待上次未完成的配对请求。

- **起始页：** 增加 D00 的入口"Connect to your computer"，并简要列出所选 Host 的各条状态轴（`features/hosts/connection-lines.ts`）；只有读取过的才显示，以前读到的标注"上次看到"，不出现"已验证"。
- **`/pair` 路由与 `PairingScreen`：**
  - 接受深链 `alphaavatar://pair?…`，或者粘贴的邀请、手动输入的地址；
  - 按 C19–C26、D03、E03 的语义显示各个状态；Web 上有"在此浏览器记住"的开关，默认只保留到本次会话结束。
- **界面上暂不实现的内容：**
  - 应用内扫码页 C16／C17 需要相机依赖和权限；目前由系统相机扫描二维码，再打开深链；
  - D03 上"来自邀请的电脑名称"：按要求邀请不含名称，所以显示地址；
  - 视觉设计在第 6 步按母版实现。

### 28.6 测试与验证

**单元测试（App 共 250 项：React Native 环境 191 项，Node 环境 59 项）：**

- 配对 16 项：
  - 邀请中的公钥与 Host 身份、公钥不符时不可覆盖、手动核对后固定公钥；
  - 地址不可达、不是这个 Host、邀请过期、明文 HTTP 连接其他机器，都不发送任何东西；
  - 只请求一次，各种失败原因；
  - 停止等待后在 App 重启时继续等待；
  - 拒绝、过期、Host 重启；
  - 网络中断后继续等待；
  - 只在前台查询；
  - 离开配对；
  - 令牌只交付一次：保存失败后重试，令牌已被取走；
  - 保存后连接监督显示为已授权、固定公钥、Host 自己的证书。
- 邀请解析 3 项；原生传输适配层 10 项；配对界面 9 项。
- 连接监督新增 1 项：固定公钥的 Host 续签后照常连接；换公钥后扣留令牌、不发送，按 60 秒节奏等待；用户确认新公钥后恢复。
- **SPKI 三方核对 4 项：** 用 Host 生成的证书（EC P-256、RSA 2048、RSA 4096，后两者的 DER 使用长格式长度），核对 Host 的 `spki_pin`、Node 的 X.509 解析器，以及 `tests/support/spki.ts` 逐步复刻 Swift 的 DER 解析这三者结果一致。它验证的是算法，不能代替 Swift 代码本身的验证。

**真实 Host 测试 21 项（原有 16 项，新增配对 5 项）：**

1. 从 Host 生成的邀请开始，经批准、保存，到连接监督显示已授权；本机计算的指纹与 Host 显示的一致。
2. 配对码错误，Host 上没有产生请求。
3. 停止等待后请求仍在 Host 上；继续等待后完成配对。
4. 监听 0.0.0.0 的 Host：邀请中的公钥与实际 TLS 握手中的证书一致（Node 与 Swift 解析算法的复刻各核对一次）。
5. 同一个 Host 用于无法固定公钥的传输层（与浏览器相同）时，显示为不可达，什么都不发送。

**契约测试：** 重新录制了 `identity.json` 和 `host-status.json`，新增 `tls_spki`。其他夹具录制后只有 ID 和时间戳变化，已还原。

**真实 HTTP 下的重定向拦截：** 原有 `tests/http/redirect.test.ts` 已覆盖 fetch 传输层的配对查询、配对请求和令牌。原生传输层的重定向拦截只能在 iOS 上验证，列入 §28.8。

**变异检查：** 改坏后对应的测试都失败，恢复后全部通过。

| 改坏的地方 | 失败的测试 |
| --- | --- |
| 不使用邀请中的公钥 | 13 项 |
| 允许覆盖邀请中的公钥 | 1 项 |
| 不核对邀请中的 Host | 1 项 |
| 应答丢失后，在同一次请求中重发 | 1 项 |
| 保存失败后立即丢弃令牌 | 1 项 |
| 停止等待时清除本机保存的请求 | 1 项 |
| 中止时不在原生侧取消 | 1 项 |
| 连接监督不带固定公钥 | 2 项 |
| 证书不可信按网络失败退避 | 1 项 |

"应答丢失后自动重发"这项变异第一次是另起一次 `request()`，被"只有确认步骤才能发起请求"这一保护挡住，没有生效。改为在同一次请求中重发后，测试失败。

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 250 项通过 |
| `pnpm test:integration` | 21 项通过；没有残留的进程或临时目录 |
| `pnpm build:web` | 成功 |
| `expo install --check`、`pnpm install --frozen-lockfile` | 依赖一致；App 没有新增依赖 |
| 打包检查 | iOS 包引用原生模块 `AlphaAvatarTransport`，Web 包不引用；两边都包含配对界面 |
| 自动链接 | `expo-modules-autolinking resolve --platform apple` 能找到本地模块 |
| Host | `ruff`、格式检查通过；管理服务测试 72 项，Host 全部测试 803 项 |
| 仓库检查与文档站 | `uv lock --check`、`check_workspace.py`、`version.py check`、ruff（检查与格式）、`git diff --check`、pre-commit（本轮改动和新增的文件；它为 `test_tls.py` 补上许可证头、为 `certificates.json` 补上末尾换行，复跑通过）；文档检查 101 份、0 个问题；文档站用包含本轮改动的固定快照、指定项目的 Python 构建，74 项测试通过，检查了 786 个地址 |

### 28.7 异地接入方案（供 review，本轮不改动开发机的网络入口）

蜂窝网络下的 iPhone 要访问家中电脑或服务器上的 Host，需要一条网络路径，以及用户信得过的 TLS 终端。三类做法：

| 方案 | 做法 | 公网暴露 | 部署依赖 | 信任边界 | 能否自托管 |
| --- | --- | --- | --- | --- | --- |
| A. 公网入口 | 路由器端口转发（加 DDNS）或公网 IPv6；Host 使用自己的证书（固定公钥），或由反向代理提供 CA 签发的证书（需要域名，用 ACME） | 管理端口直接暴露在公网 | 有公网 IP（许多家庭网络在 CGNAT 后面，根本没有）、路由器设置、DDNS 或域名 | TLS 终止于 Host 或家中的反向代理；身份和配对接口对公网开放，需要限流 | 能 |
| B. 出站隧道／中继 | Host 主动向中继建立出站连接：第三方服务（Cloudflare Tunnel、ngrok、Tailscale Funnel），或自建在 VPS 上（frp、rathole） | 中继的地址公开 | 第三方账号，或一台 VPS；如需 CA 证书还要域名 | 中继终止 TLS 时，中继方能看到令牌和全部流量；只做 TLS 透传（按 SNI 转发）时，中继只能看到密文，TLS 仍终止于 Host（固定公钥，或用 DNS-01 签发的 CA 证书） | 自建的 frp／rathole 能 |
| C. 私人网络（推荐） | WireGuard 叠加网络：Tailscale、自建控制服务器的 Headscale、手动配置的 WireGuard；手机安装 VPN App 加入同一网络 | 无 | 手机和电脑都装客户端；Tailscale 账号，或自建 Headscale | 流量端到端加密（中继只转发 WireGuard 密文）；控制服务器决定哪些节点能加入（可用 Tailnet Lock 或自建 Headscale 收紧） | 能（Headscale、WireGuard） |

**推荐：**

1. **默认用方案 C。**
   - Host 仍只监听回环地址，在 Mac 上用 `tailscale serve --bg --https=443 http://127.0.0.1:8091` 提供 `https://<设备名>.<tailnet>.ts.net`（证书由 CA 签发，系统信任）。
   - `alphaavatar host pair --url https://<设备名>.<tailnet>.ts.net` 生成邀请。
   - App 显示"系统信任的证书"，无需固定公钥；只有私人网络内的设备能访问，管理端口不进入公网。
   - 想完全自托管时，用 Headscale 替代 Tailscale 的控制服务器。
2. **另一种用法：** 让 Host 监听 Tailscale 地址（`host start --bind 100.x.y.z`），使用 Host 自己的证书，并在邀请中携带公钥，这样能验证经私人网络使用固定公钥的连接。ATS 是否放行，需要在真机上验证。
3. **只在无法给手机装 VPN 的场景**（例如对外的 Web Demo）考虑方案 B，并只采用 TLS 透传的自建中继，让 TLS 终止于 Host。在此之前需要：
   - 给身份与配对接口加限流；
   - 没有有效配对码时减少对外公开的信息；
   - 单独评审"中继能看到什么"。
4. **方案 A** 只适合有公网 IP 和域名、清楚暴露面的用户，不作为默认。
5. **不推荐** 用会终止 TLS 的第三方隧道承载管理接口：对方能看到设备令牌和凭据。
6. **产品化（新工作，待 review）：** Host 增加"远程访问"设置步骤，检测 Tailscale、执行 `tailscale serve`、写入 `management.url`；桌面外壳显示二维码。这些需要新的外部依赖，本轮不做。

### 28.8 Mac 与 iPhone 验收步骤（尚未执行，结果请记入本节）

以下每一项在 Linux 上都无法完成，**都没有验证**：

- Swift 代码的编译；
- iOS 构建与签名；
- 真机上的 URLSession 信任评估；
- ATS 对自签名证书和固定公钥的处理（局域网地址、Tailscale 的 100.x 地址）；
- 本地网络权限弹窗；
- 系统相机扫码打开深链；
- 原生侧的重定向拦截；
- `AppState`；
- 钥匙串。

JS 包能导出，不代表 iOS 验收通过。

**准备：**

1. Mac 上需要：Expo SDK 58 支持的 Xcode、CocoaPods、Node 22.13+（或 24）、pnpm（`corepack enable`）、uv。
2. 检出 review 时的提交，执行 `uv sync --all-packages --locked`，然后 `cd avatar-app && pnpm install --frozen-lockfile`。
3. iPhone 上打开开发者模式。用 Personal Team 签名时，需要在"设置 → 通用 → VPN 与设备管理"中信任开发者证书。

**构建：**

- **同一 Wi‑Fi（开发构建）：** 执行 `pnpm ios --device`，即 `expo run:ios --device`，选择这台 iPhone。首次需要在 Xcode 中打开 `ios/AlphaAvatar.xcworkspace`，为 target 选择签名 Team。开发构建从 Mac 上的 Metro 加载代码，所以 iPhone 与 Mac 要在同一网络。
- **蜂窝网络：** 手机连不到 Metro，要用内嵌 JS 的 Release 构建：`pnpm expo run:ios --configuration Release --device`。

**路径一：Mac 与 iPhone 在同一 Wi‑Fi**

1. `ALPHAAVATAR_HOME=~/aa-accept uv run alphaavatar host start --bind 0.0.0.0`。
   - **预期：** `~/aa-accept/settings/` 下生成 `management.key` 和 `management.crt`。
2. 另开终端，执行 `ALPHAAVATAR_HOME=~/aa-accept uv run alphaavatar host pair`。
   - **预期：** 显示局域网地址、配对码、指纹、`tls key`、二维码和链接。
3. 用 iPhone 系统相机扫码，打开 App。
   - **预期：** 弹出本地网络权限，允许；然后显示"Checking"，再进入"Connect to …?"。
   - 确认页上应看到："Its certificate key matches the invitation (the Host's own certificate)"、Host ID，以及"not an independent cryptographic proof"。
4. 点 "Request access"。
   - **预期：** App 与 Mac 终端显示的请求指纹一致，在 Mac 上输入 `y`；App 显示 "The Host is saved"，Access 为 "Manage this Host"，并显示 Avatar 的状态。
5. 回到起始页。
   - **预期：** Network 为 Reachable；Secure transport 为 "The Host's own certificate, by its confirmed key"；Authorization 为 Authorized。
6. 生命周期：
   - 彻底退出 App 再打开，自动恢复为已授权；
   - 切到后台再回到前台，立即恢复；
   - `alphaavatar host stop`，App 显示 Unreachable（不说"已停止"）；
   - 重新启动 Host，自动恢复；
   - `alphaavatar host devices --revoke <ID>`，App 显示 "Refused by the Host: pair again"，之后不再发送令牌。
7. 换公钥：
   - 停止 Host，删除 `~/aa-accept/settings/management.key`，再启动；
   - **预期：** App 显示 "Not trusted: nothing is sent"，Host identity 为 "Cannot be checked over this connection"；
   - 用新的邀请重新配对后恢复。
8. 重定向拦截：
   - 在 Mac 上用 `python3 -m http.server 9001` 起一个记录请求的服务器；
   - 再起一个对所有请求返回 307、`Location: http://<Mac>:9001/` 的服务器（地址用 https 时需要证书，可以用本地 Caddy 或 mitmproxy 实现）；
   - 在 App 中手动输入这个地址进行配对；
   - **预期：** App 显示 "This address redirects"，9001 端口没有收到任何请求（令牌、配对码、设备密钥和请求体都不会被转发）。
9. 等待配对时停止等待，并重启 App：
   - 在 Mac 上用 `host pair` 查看，请求仍为 pending；
   - App 的起始页显示 "Continue pairing"；
   - 继续等待并在 Mac 上批准后完成配对。

**路径二：iPhone 使用蜂窝网络，经安全的远程入口连接**

1. Mac 和 iPhone 都安装 Tailscale，加入同一个 tailnet。
2. 在 Mac 上执行 `ALPHAAVATAR_HOME=~/aa-remote uv run alphaavatar host start`（只监听回环地址），然后执行 `tailscale serve --bg --https=443 http://127.0.0.1:8091`。端口以 `host start` 显示的为准；也可以加 `--port 8091` 固定端口。
3. `ALPHAAVATAR_HOME=~/aa-remote uv run alphaavatar host pair --url https://<Mac 设备名>.<tailnet>.ts.net`。
4. iPhone 关闭 Wi‑Fi，只用蜂窝网络，开启 Tailscale，扫码。
   - **预期：** 传输为 "Its certificate is one this device trusts"（系统信任），配对后显示已授权；`tls key` 显示为 none（证书由 CA 担保）。
5. 关闭 iPhone 上的 Tailscale 再检查。
   - **预期：** 显示 Unreachable，不发送任何东西。
6. （可选）固定公钥经私人网络：`host start --bind <Mac 的 Tailscale 100.x 地址>` 后执行 `host pair`。
   - **预期：** 邀请中带有 `spki`，配对后传输为固定公钥。若被 ATS 拦截，请记录错误。

### 28.9 剩余限制

- **iOS：** §28.8 所列各项都未验证。Swift 代码在这台 Linux 上无法编译，也无法运行。
- **浏览器：**
  - Web 无法固定公钥。Host 自己的证书在浏览器中直接表现为不可达，只能列出所有可能的原因（网络、浏览器拦截、证书）。
  - 远程 Host 在 Web 上需要浏览器信任的证书（方案 C 的 Tailscale Serve，或方案 A、B 的 CA 证书）。
  - 真实浏览器中的运行同样未验证。
- **身份核对：** `host_id` 仍是公开的值，Host 没有密码学身份（§13.12 第 5 项）。Host 自己提供证书时，邀请中的公钥把"TLS 终端"和"展示邀请的那台电脑"联系起来，但不等于 Host 应用的签名身份。
- **邀请内容：** 不含电脑名称，App 显示地址；需要时可另行决定是否加入。
- **扫码：** 没有应用内扫码页（C16／C17），用系统相机扫码。
- **重新确认公钥：** 证书换公钥后，目前只能用新邀请重新配对恢复。专门的"确认新公钥"界面在第 6 步与 Host 详情页一起实现。
- **配对请求的结果未知时：** 不会自动重发，由用户决定是否再次请求；之前的请求可能留在 Host 上直到过期。
- **新增依赖 segno：** 待 review。

## 29. 第十三轮：第 5 步的 review 修复与异地接入方案（2026-12-01）

- **基线：** review 基线为 `3eaeeb80`（即 §28 的提交），开始时工作区干净。
- **review 结论：** 暂不通过，有 2 处 P1、5 处 P2；异地接入不采纳私人网络方案，要求重新设计。远端 App CI 通过（250 项测试、Web 构建）。
- **范围：** 修复这 7 处，补交原生源码，重新提交异地接入方案，不进入第 6 步。
- **与 §28 的关系：** §28 保持原样。§28.7 的推荐方案（私人网络），以及 §28.8 路径二（经 Tailscale 用蜂窝网络连接），都已被本节取代。

### 29.1 问题与修复

| 问题 | 原因 | 修复 |
| --- | --- | --- |
| P1：A 的令牌可能被自动发给 B | 等待 A 批准时，同一条保存的记录被改成 B（地址、公钥、身份都换了）；A 批准后，令牌按记录当时的状态保存，绑定到了 B | 配对请求记下它发往的目标：原始地址、Host 身份和固定公钥，并随设备密钥一起持久保存。保存令牌时由注册表在锁内、对照存储中当时的记录重新核对；有任何一项不同就拒绝（新增失败类型 `target_changed`），令牌被丢弃，配对显示"已保存的 Host 在等待期间变了" |
| P1：Swift 源码和 podspec 没有提交 | `avatar-app/.gitignore` 的 `ios/` 把嵌套的模块源码也忽略了；根页面初始化时又直接加载原生模块，缺少模块就失败 | 只忽略顶层生成的 `/ios/`、`/android/`，`modules/alphaavatar-transport/ios/` 现在出现在未跟踪文件中，需要一并提交。原生模块改为按需加载（`requireOptionalNativeModule`）：没有模块的构建（例如 Expo Go）不再报错，而是没有传输层——连接监督显示 `unsupported`，配对显示"这个 App 构建无法访问 Host"，什么都不发送。已检查其他新增文件，没有被忽略的 |
| P2：前后台切换产生并发轮询，丢失只交付一次的令牌 | 回到前台时立即发出新的查询，没有检查是否已有一个在进行；后发的查询先返回"已批准、没有令牌"，误判为令牌丢失 | 轮询不重叠：同一时间只有一个查询，进行中时回到前台不再发新的，由进行中的那个安排下一次。另外，停止等待只停止安排新的查询，不中止进行中的那个；它带回的令牌照常保存，因为令牌不会再交付一次 |
| P2：页面忽略后续的新邀请 | `opened` 永久记住"处理过一次邀请" | 按邀请链接记录已处理的邀请：新的链接会被处理；处于手中有请求或令牌的状态（requesting、waiting、saving、save_failed）时，等这些状态结束再处理 |
| P2：恢复配对后"记住此浏览器"的选择丢失 | 恢复时一律按 `session` 保存 | 保存方式与目标、到期时间一起写入持久保存的配对资料，恢复时沿用 |
| P2：基础安装包缺少首次连接所需的依赖 | 基础包按 `base.txt` 以 `--no-deps` 安装，其中连 Host 的服务端（aiohttp）都没有，更不用说新增的 cryptography、segno；Host 管理服务原本要等 setup 才能运行 | `base.txt` 补齐 Host 管理服务的闭包：aiohttp 及其 8 个依赖、cryptography（含 cffi、pycparser）、segno，版本取自锁文件、带哈希。`build.sh` 把 aiohttp 和 cryptography 加入原生模块导入检查；基础包冒烟检查新增：不运行 setup，直接在回环地址之外启动 Host、生成带公钥的邀请、停止 Host |
| P2：IPv6 监听生成错误的 IPv4 邀请 | `--bind ::` 时仍用 IPv4 探测本机地址 | 按监听的协议族生成地址：`::` 用 IPv6 路由，IPv6 地址加方括号；找不到设备能访问的地址（例如只有链路本地地址）时，不生成邀请，并说明可以用 `--url` 指定 |

### 29.2 原生模块

`modules/alphaavatar-transport/ios/` 中有三个 Swift 文件和 podspec，本轮提交后可以 review：

- `AlphaAvatarTransportModule.swift`；
- `PinningTransport.swift`；
- `SubjectPublicKeyInfo.swift`；
- `AlphaAvatarTransport.podspec`。

我重新检查了一遍。确认无误的部分：

- 证书挑战走按任务的方法；
- 重定向在跟随之前拒绝；
- 截止时间覆盖响应体；
- 取消可能先于发送到达，已处理；
- 公钥固定值的计算与比对；
- 错误信息不外泄。

仍待真机验证的风险（仍未在 macOS 上编译）：

- 公网主机名配上自签名证书和固定公钥时（例如 §29.4 的中继路线，未采用 CA 证书的情况），ATS 是否放行。`NSAllowsLocalNetworking` 只豁免本地名称和地址。

### 29.3 测试与验证

**新增测试：**

- **配对（新增 7 项）：**
  - 等待期间同一条记录改成 B，A 批准后：显示 `target_changed`，令牌没有保存；连接监督运行 60 秒，B 没有收到任何带令牌的请求，A 的令牌从未被发送；
  - 同一地址确认成了另一个 Host 身份，同样拒绝；
  - "记住"的选择在重启后保留；
  - 到期时间在重启后保留，过期即结束；
  - 前后台切换时轮询不重叠：Host 立即交出令牌，但应答迟到（测试网络新增 `delay`），期间没有第二次查询，令牌最终保存；
  - 停止等待时进行中的查询带回令牌，照常保存；
  - 没有传输层的构建显示 `unsupported`，什么都不发送。
- **注册表（新增 2 项）：** 只为请求时的地址和固定公钥保存令牌；配对资料完整保存。
- **配对界面（新增 2 项）：** 同一组件收到新邀请——等待期间推迟处理、结束后处理、同一链接不处理两次；从无请求的状态（例如邀请过期）立即处理新邀请。
- **其他：** 没有原生模块的 iOS 构建，传输层为 null 且不抛错。
- **Host（新增 1 项）：** `::` 监听时只用 IPv6 地址，加方括号；没有可用地址时不生成邀请并说明原因，绝不退回 IPv4。

**变异检查：** 撤销修复后对应的测试都失败，恢复后全部通过。

| 撤销的修复 | 失败的测试 |
| --- | --- |
| 注册表保存时不核对目标 | 4 项 |
| 配对按当前记录而非原始目标保存 | 2 项 |
| 轮询可以重叠 | 1 项 |
| 恢复后不沿用保存方式 | 1 项 |
| 只处理第一个邀请 | 1 项 |
| 缺少原生模块时直接抛错 | 1 项 |
| IPv6 监听仍按 IPv4 探测 | 1 项 |

**基础包验收：**

- 方法：在全新的 Python 3.13 虚拟环境中，按 `catalog.py base` 生成的带哈希依赖清单，以 `--no-deps` 安装，再装 Host、Agents、Core 三个 wheel，与安装包的做法相同；没有运行 setup。
- 结果：
  - `host start --bind 0.0.0.0` 生成自有证书，`host pair` 给出邀请、二维码和人工核对格式的 TLS 公钥；
  - `host start --bind ::` 在这台没有 IPv6 路由的机器上明确提示"没有 IPv6 地址"，加 `--url` 后能生成邀请。
- `build.sh` 中新增的冒烟检查原样在这个环境中跑通，包括原生模块的导入。完整的安装包构建（下载 Python、构建所有 wheel）没有在本机执行，磁盘只剩 3.5 GB。

| 检查 | 结果 |
| --- | --- |
| App 类型检查、lint | 通过 |
| `pnpm test` | 262 项通过：React Native 环境 203 项，Node 环境 59 项 |
| `pnpm test:integration` | 21 项通过；没有残留 |
| `pnpm build:web`、依赖检查 | 通过；App 依赖没有变化 |
| Host 测试 | 805 项通过 |
| 仓库检查与文档站 | `uv lock --check`、`check_workspace.py`、`version.py check`、ruff（检查与格式）、`git diff --check`、pre-commit（本轮改动和新增的文件）通过；文档检查 101 份、0 个问题；文档站用包含本轮改动的固定快照、指定项目的 Python 构建，74 项测试通过，检查了 786 个地址 |

### 29.4 异地接入方案（重新设计，供 review；本轮不实现，不改动任何现有网络入口）

**目标流程：** Host 上启用远程访问 → 手机扫码或打开邀请 → 在 Host 上批准 → 之后不论在家中 Wi‑Fi 还是蜂窝网络，App 都自动重连。普通用户不安装 VPN、不加入私人网络、不配置路由器或证书。

**组成：**

1. **中继服务**（新增，开源，可自托管）：
   - 运行在有公网地址的服务器上，监听 443 端口，需要一个域名和泛域名 DNS（`*.relay.example.org`）。
   - Host 主动建立一条到中继的出站 TLS 连接（WebSocket 或 HTTP/2，多路复用），以 Host 持有的密钥注册，获得一个随机的路由名（`<route>.relay.example.org`）。
   - 手机访问这个地址时，中继只读取 TLS ClientHello 中的 SNI，然后把原始字节经该 Host 的出站连接转发。
   - 中继**不终止 TLS**，TLS 两端是手机和 Host。
2. **Host 的远程访问组件**（新增，属于 Host 管理服务）：
   - `alphaavatar host remote enable [--relay URL]`；以后在桌面外壳中是一个开关。
   - 负责注册、保持出站连接（断线自动重连），并显示"可经中继远程访问"的状态。
3. **证书**：TLS 终止于 Host，Host 的 TLS 密钥是它在所有路线上的 TLS 身份。
   - **第一阶段：** 沿用 Host 自己的证书（与局域网相同的密钥），邀请中携带公钥，原生 App 按固定公钥信任。
   - **第二阶段：** Host 通过 ACME DNS-01，为 `<route>.relay.example.org` 申请受信任的证书，使用**同一把密钥**。
     - 中继运营方运行这个 DNS 区域，并提供受限接口：每个 Host 只能设置自己路由名下的 `_acme-challenge` 记录，以 Host 的密钥认证。
     - 私钥始终只在 Host 上。
     - 这样 Web 版本也能远程访问（浏览器不能固定公钥），iOS 也不再依赖 ATS 对自签名证书的处理。
4. **邀请 v2**：在局域网地址之外加上远程路线（`remote=`），两条路线的 TLS 公钥相同。
5. **App：**
   - Host 记录支持多条路线；
   - 连接监督按顺序尝试：先局域网，再中继；
   - 每条路线都先核对 TLS 公钥，一致后才发送令牌；
   - 公钥在所有路线上一致，这本身就把"不同网络上见到的是同一个 Host"联系起来了。
6. **直连（第三阶段，作为优化）：**
   - Host 尝试用 UPnP-IGD、NAT-PMP 或 PCP 请求端口映射，或者使用全局 IPv6 地址并开放防火墙；
   - 由中继的回连检查确认从外部确实能访问后，才把直连地址加入邀请和路线；
   - 能直连时延迟和中继流量更少；不能直连（CGNAT、路由器关闭 UPnP、IPv6 入站被拦）时退回中继。

**直连与中继的对比：**

| | 直连 | 中继（TLS 透传） |
| --- | --- | --- |
| 可用性 | 取决于路由器和运营商：CGNAT 下不可用，UPnP 常被关闭，IPv6 入站常被拦截 | 只要能出站访问 443 端口就能用 |
| 暴露面 | Host 端口直接面向公网 | 只暴露中继；Host 不开放入站端口 |
| 性能与成本 | 最好，无中继流量 | 管理 API 流量很小；实时媒体仍走 LiveKit，不经过这个中继 |
| 部署依赖 | 路由器支持，以及回连检查（借用中继） | 中继服务器、域名、泛域名 DNS（第二阶段还需要 DNS 接口） |

**信任边界：**

- **中继能看到：** Host 和手机的 IP、路由名（SNI）、连接时间和字节数。
- **中继看不到、也改不了：** 管理流量（端到端 TLS 加固定公钥）。中继能做的只是拒绝服务。
- **第二阶段的 DNS：** 中继运营方控制 DNS，理论上能为路由名申请自己的证书。原生 App 固定了 Host 公钥，能发现这种中间人；Web 不能固定公钥，因此远程使用 Web 时需要信任中继运营方。缓解办法：
  - 自托管中继；
  - Host 监控证书透明日志中自己路由名下出现的证书，发现非自己申请的就告警。
- **公网可达的接口：** `/v1/host` 和配对接口经路由名可从公网访问。已有的保护：配对码有效期 10 分钟、需要 Host 用户批准、输错 10 次作废。还需要补充：
  - 中继和 Host 两侧限流；
  - 没有有效配对码时减少对外信息；
  - 路由名使用不可猜测的随机值。在第一阶段，它不会出现在证书透明日志中，也起到"知道才能访问"的作用；第二阶段起会出现在日志中。
- **令牌：** 设备令牌只在 TLS 内传输，从不经过任何能解密的中间方。
- **职责划分：** 不使用 LiveKit 承载管理接口。LiveKit 能连接不代表管理接口可达，两者分开表达。

**部署与自托管：**

- 中继是单个服务（一个容器或可执行文件），配置包括域名、证书挂载目录（只用于中继自己的注册接口，不用于转发的流量）和限流参数。
- 项目可以运营一个默认的公共中继，用户也可以在 Host 设置中改用自托管的中继：`management.remote.relay`。
- **新增依赖待评估：** Host 侧的隧道客户端（可以用现有的 aiohttp WebSocket 实现）；第二阶段的 ACME 客户端（例如 `acme`／`josepy`，或者自己实现最小的 DNS-01 流程）。

**分期：**

1. **中继与 TLS 透传、Host 远程访问开关、邀请 v2、App 多路线**：原生 App 可以在蜂窝网络下使用，这是本方案的验收主线。
2. **ACME DNS-01 签发受信任的证书**：Web 也能远程访问，iOS 不再依赖 ATS 放行自签名证书。
3. **直连优化**：UPnP-IGD、NAT-PMP、PCP，以及 IPv6。

**需要你决定：**

- 由谁运营默认中继（项目运营的公共中继，还是只支持自托管），以及所用的域名；
- 第二阶段的时间；
- 是否接受上述新增依赖。

私人网络（Tailscale 等）不再作为方案的一部分，只作为高级用户可以自行使用的方式，不在文档中推荐。

**蜂窝网络下的验收：**

- 在中继实现之前，普通用户在蜂窝网络下的验收无法进行。
- 开发者可以临时验证：在一台自有 VPS 上按 SNI 透传到 Host，例如 frp 的 https 虚拟主机类型或 sniproxy 加反向隧道，再用 `host pair --url https://<VPS 上的名称>` 生成邀请。这需要新增外部基础设施，本轮没有搭建。
- 路径一（同一 Wi‑Fi）的步骤不变，见 §28.8。

### 29.5 剩余限制

- **iOS：** §28.8 所列各项仍未验证，原生源码本轮才进入版本库。
- **完整安装包构建：** 本机没有执行（磁盘空间不足），只验证了以同样方式安装的基础环境和新增的冒烟检查。
- **异地接入：** 只有方案，尚未实现；蜂窝网络下的验收依赖中继。
- **IPv6：** 这台开发机没有 IPv6 路由，邀请中的 IPv6 地址只用测试替身验证过，真实的 IPv6 局域网未验证。


## 51. 第三十五轮：第一批第 6 步，页面（2026-12-04）

### 51.1 基线与范围

- **基线：** 远端 `dev/v0.7.0` 的 `f7cc5b7b`（只更新 R6 收尾日志；最后一次通过 review 的生产代码是 `48ec20f7`，Quality、Linux package、Docs site 三个 CI 全绿）。开始时工作区干净。
- **依据：** AGENTS.md；App README；`docs/cli/host-zh.md`；本日志 §13.10、§13.14–§13.17；联合重构日志 §46–§50；Roadmap；`docs/layouts/application-home-zh.md`；Figma 的 Current implementation entry、Current development handoff（3912:5672）和配置事实映射。协议以现行代码和生成的契约为准（`/hello`、`/api/`、配对 v2、修订 `1ab774d358a65ff4`）。
- **实施：** 首次使用与安装指引；Host 列表、添加与配对、Host 详情；配对的等待、确认、继续、停止等待和撤回；路由、身份、兼容、授权、Avatar 与配置事实；失败原因与下一步、浏览器限制、无可用路由；共用 tokens 与组件、四种尺寸、键盘与焦点、无障碍。
- **不在范围（未做）：** 配置与凭据编辑、Doctor 执行、Avatar 启停／更新／回滚、安装按钮、Host 一侧的邀请与批准、LiveKit 会话与媒体、跨设备能力来源选择、设备端 runtime、分布式执行。服务层（`services/`）与协议没有改动。

### 51.2 结构

- **路由（`src/app/`）：** `/` 只做分流（没有已保存的 Host 时进入 `/welcome`，否则 `/interaction`）；`/interaction`、`/workbench`；`/welcome`、`/install`、`/pair`；`/settings`、`/settings/preferences`、`/settings/hosts`；`/settings/host/[id]`、`…/configuration`、`…/connection`。
- **页面（`src/screens/`，按功能分层，与路由一致）：** `onboarding/`（WelcomeScreen、InstallScreen、OnboardingShell）、`pairing/`（PairingScreen、`components/PairingEntry`）、`interaction/`、`workbench/`、`settings/`（`shells.tsx`；`overview/`、`preferences/`、`hosts/`；`host/` 下是所管理 Host 的 `overview/`、`configuration/`、`connection/`，以及共用的 `page.ts`、`managed.ts`、`now.ts`、`HostMissing`）。
- **共用组件（`src/components/`，按功能分层）：** `shell/`（外壳、导航路径、四种布局与减少动态效果）、`controls/`（按钮与输入、图标、对话框）、`content/`（标题、玻璃面板、事实卡片、说明、状态标签）、`host/`（`facts.ts` 把各条状态轴写成文字，`versions.ts` 写版本建议）。原 `connection-lines.ts`、`blocks.tsx`、`StartScreen` 由它们取代。
- **主题（`src/theme/`）：** 按 Figma 变量命名的颜色、运行状态色（只用于运行状态，并且总与名称同时出现）、Geist 字体样式、间距、圆角、44 点控件、2 点焦点环。
- **资源：** `assets/fonts/` 是 Geist、Geist Mono 和 SIL OFL 1.1 许可（`OFL.txt`），由根布局经 `expo-font` 加载（加载失败时用系统字体）；`expo-font` 原本就随 `expo` 安装，本轮写入 `package.json` 的直接依赖（`~58.0.12`，锁文件只增加这一条导入记录）。`assets/icons/` 是设计稿 App / Icon 中 back、close、refresh、settings 四个图标：从设计稿下载的矢量（`source/`）按 16 点组件的布局绘制成 1x／2x／3x PNG，App 不需要新增 SVG 渲染依赖。
- **层级规则：** 不变；ESLint 规则本身按递归通配匹配，`tests/lint` 增加了嵌套目录（`settings/host/overview`、`components/host`）的用例。

### 51.3 页面与 Figma 的对应

| 页面 | Figma | 说明 |
| --- | --- | --- |
| Host 概览 `/settings/host/[id]` | 规范画板 Large 3914:13841、Laptop 3914:14030、Tablet 3914:14219、Mobile 3914:14408 | 路由（整行）、身份｜兼容、授权｜Avatar、运行配置｜配置快照、已保存 bundle｜诊断输入、管理对象（整行）；底栏"只读 Host 详情" |
| 连接 `/settings/host/[id]/connection` | C33、C40 | 传输、身份、已保存身份、授权、已保存的访问、Host；路由列表与本机录入的路由；"在本机忘记"走对话框 |
| 配置 `/settings/host/[id]/configuration` | 配置事实映射 | 运行、已保存、诊断输入分开；bundle 与 profile 列表，只有默认 bundle 标"默认" |
| Host 列表 `/settings/hosts` | C04（Large 3389:12413、Tablet 3389:12601、Mobile 2939:38183） | 按句柄说明删去"分别选择能力来源"提示 |
| 设置 `/settings`、偏好 `/settings/preferences` | S00（3389:3641 等）、S01（3389:3683 等） | 偏好只显示事实（深色、English、跟随系统的动态效果与文字大小），没有麦克风与扬声器项 |
| 首次使用 `/welcome` | D00（原生）、D01（Web） | 原生：`alphaavatar host pair`、打开邀请、手动输入；Web：安装指引与已安装 Host 的连接 |
| 安装指引 `/install` | D00 的"安装"入口 | 只有指引：README 的安装命令与系统要求，按钮只打开快速开始文档 |
| 配对 `/pair` | C16、C19–C26、D03、E03、P10 | 每个配对步骤一页；离开确认是对话框（C24） |
| 失败与恢复 | E01、E02、E21、E26、C27、C31、C34–C38 | 由概览的各卡片与底栏的下一步呈现 |
| Interaction、Workbench | App / Shell | 只保留位置，不显示会话、媒体、任务或运行数据 |

Settings 侧栏只列已实现的页面：本 App 下是 Overview、App preferences、Hosts（没有 App updates）；所管理 Host 下是 Overview、Configuration、Connection（没有 Diagnostics、Host updates）。

### 51.4 状态的显示

- **逐轴、新旧分开：** 每张卡片的标题注明"Current""Last seen HH:MM"或"Unknown"；上次看到的值前加"Last seen:"，状态色退为灰色。Avatar 只有当前应答说 stopped 才显示 Stopped；管理连接断开时显示"上次看到"，并说明这不表示 Avatar 已停止。
- **版本：** Host 较旧——"Update the Host to match this App"；App 较旧——"Update this App to match the Host"；同版本不同协议——"These builds do not match. Use matching App and Host builds."；`/hello` 读不懂——"Compatibility unknown"，不猜升级目标；5xx（包括 `/hello` 的）——"The connection is temporarily unavailable"，不给升级建议，兼容卡片保持原样。
- **路由：** 同一身份的多条路由：首选路由没被采用而备用路由连上——"Connected via backup route"，列出当前路由和"Not taken this time"；全部失败——"No route answered"，写明试了几条；没有任何路由——"No available route"，下一步是添加路由；浏览器网络错误——"The browser could not connect"，原因不确定，没有绕过方式。
- **授权：** 403——"This device lacks management permission"，明确说重新配对不是解决办法，不提供配对按钮；401——"authorization was rejected"，凭据清除结果已知且为 `cleared` 时才提供"Pair again"；读不出凭据——不当作"未配对"。
- **配对：** "Sending saved request"、等待、"Approved: confirming"、已保存各自成页；提交结果未知——"Request result unknown"，只提供继续同一请求或撤回；`interrupted` 按已保存的阶段显示"Confirmation result unknown""Request result unknown"或"Withdrawal result unknown"，存储失败与它留下的结果（unchanged／partial／unknown）另列；撤回无应答——"Withdrawal result unknown"；"Couldn't prepare pairing"注明没有发送任何内容。结果未知的步骤都不写成失败、取消或未执行。
- **配置事实：** 没有 bundle——"No bundles found"，并说明这不能证明 Host 未配置；显式文件运行——"Explicit file · 文件名"，"Running · Source: 路径"；非默认 bundle 不标默认；配置阶段失败——"Last attempt failed during 阶段 · 消息"，原样显示，不断言配置无效；`restart_required`——"Saved changes require restart"并列出文件；诊断输入始终为 Unknown，不默认为运行配置。恢复连接只重新读取，不要求配置，也不运行 Doctor。

### 51.5 接口边界与适配

- **页面只用现有服务：** 经 `services/react` 的 `useServices`、`useHostRegistry`、`useConnection`、`usePairing`；不创建网络客户端，不复制连接或配对状态机。服务由 AppRuntime 持有，切换页面不重建运行时、不关闭服务；离开配对页不取消进行中的配对。
- **管理对象：** 打开 `/settings/host/[id]` 调用 `registry.select(id)`，使它成为设置所管理、连接监督所检查的 Host（`screens/settings/host/managed.ts`）。没有扩展 `select()` 的含义：Interaction 和 Workbench 不读取它，也不绑定任何能力。
- **同一 Host 的检查：** Host 页面只显示 `entryId` 等于路径中 Host 的连接状态，否则所有事实显示为未知（`pendingState`）；之前管理的 Host 迟到的状态不会进入新页面。配对结果页只在连接状态属于刚保存的 Host（`entryId` 相同）时显示 Avatar。
- **字段名按现行契约：** 例如 `AvatarView.run.failure.stage／message`、`run.source.default`、`restart_required`、`changed_files`、`ConfigList.default_bundle／settings_problem`；Figma 示例中的字段名不照搬。
- **最小的适配：**
  - `pair.tsx` 打开时，若配对停在已结束的结果（saved、rejected、expired、invalidated、withdrawn、left）且没有带邀请，就回到入口；等待中、继续中的配对原样显示。
  - 配对页增加 `stageOf(entryId)`（取自已保存 Host 的 `credential.stage`），只用来给 `interrupted` 选择措辞。
  - "在本机忘记"调用 `registry.forget`；本机录入路由的添加与删除调用 `registry.addRoute／removeRoute`；"Check now"调用 `supervisor.refresh()`，在后台暂停时不可用。
  - 应用内没有扫码器：相机扫描邀请后打开 App 的配对页，页面只给出这样的指引。
- **只显示能执行的操作：** 没有安装、更新、启动、停止、诊断、扫码按钮；安装只有指引（README 中的命令，`docs.alphaavatar.io` 的快速开始）。

### 51.6 布局与无障碍

- **四种尺寸：** 按"窗口宽度 ÷ 文字缩放"选择：≥1680 Large（侧栏 272）、≥1180 Laptop（侧栏 232）、≥720 Tablet（无侧栏，≥900 时两列）、其余 Mobile（一栏）。文字放大到 200% 时，笔记本上的页面变为平板的一栏布局。没有侧栏时，设置的子页面显示为标题下的一行；配对的步骤只是展示，手机上不显示。
- **键盘与焦点：** 焦点顺序为侧栏、页头、页面、底栏；获得焦点的控件有 2 点蓝色焦点环；对话框（React Native `Modal`）在 Web 上把焦点留在其中、Escape 关闭、关闭后焦点回到打开它的控件；取消按钮排在第一个，焦点从不改变任何东西的选项开始。
- **其他：** 控件至少 44×44；长地址与长错误可以在任意位置换行；底栏在滚动区之外；安全区由 `react-native-safe-area-context` 提供；减少动态效果时页面没有动画（本轮没有动画）；状态色总与状态名称同时出现。

### 51.7 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint`（含层级规则） | 通过 |
| `pnpm test` | 28 个测试套件，514 个测试全部通过；新增 `tests/unit/host-facts.test.ts`、`tests/screens/host-pages.test.tsx`、`tests/screens/app-pages.test.tsx`，重写 `tests/screens/pairing-screen.test.tsx`，删除 `start-screen.test.tsx` |
| `pnpm test:integration`（真实 Host） | 4 个测试套件，31 个测试全部通过（服务层未改，仍运行一次） |
| `node scripts/protocol.mjs --check`、`python scripts/protocol/export.py --check` | 都是最新 |
| `pnpm build:web` | 成功 |
| 变异检查（7 处） | 全部被测试发现：去掉同一 Host 检查（Host 页面、配对结果）、401 未清除时也提供配对、去掉"Last seen"标记、未知兼容性给出升级建议、对话框取消按钮不在首位、手机上显示配对步骤 |
| 文档 | `scripts/docs/check_docs.py` 与文档站本地构建，见 §51.8 |

页面测试覆盖：首次使用、没有 Host、添加／配对／继续；两个 Host 之间切换且迟到的状态被隔离；未知／当前／上次看到；版本与协议不匹配、临时失败、没有路由、401／403；配对提交、确认、撤回结果未知；配置事实的组合；不支持的操作不出现；键盘焦点环、对话框的取消与关闭、手机布局、长内容。

**四种尺寸的截图（Web 导出，真实 Host）：** 在临时应用主目录（scratchpad，只监听 127.0.0.1）运行 `alphaavatar host start`，Web 导出由本机 127.0.0.1 上的静态服务提供，`management.origins` 只允许该来源；用 Playwright 驱动的 Chromium headless shell 159 完成邀请、请求、在 Host 上批准、保存，再截取各页面在 1920×1200、1440×900、1024×1366、390×844 下的画面，以及 Host 停止后的"上次看到"、对 `lab` 启动后配置阶段的真实失败、Tab 焦点、200% 文字（720×450 CSS 像素）。页面没有脚本错误。截图只在本机，不入库。没有可运行的 Avatar（需要 LiveKit 与凭据），所以显式文件运行、非默认 bundle 运行和 `restart_required` 只由页面测试的合成数据验证，真实运行留到第 7 步。

### 51.8 未验证与遗留

- **iOS：** 没有在 Xcode、模拟器或 iPhone 上运行；Geist 字体、PNG 图标、安全区、`Modal` 的无障碍焦点和 Local Network 提示在 iOS 上的表现都未验证。
- **真实浏览器：** 只用了 headless Chromium；Safari、Firefox 和真实设备浏览器未验证；Web 截图不等于设备验收。
- **真实 Avatar 运行：** 见上；Figma 画面只作对照，不作为验收。
- **第 7 步：** 整体联调（两个 Host 切换、前后台、四种尺寸与 Figma 逐页对照）尚未开始。


## 52. 第三十六轮：第 6 步的 review 修复（2026-12-04）

基于远端 `8afedbad`（第 6 步，§51）。review 提出 7 项 P2，全部在页面层修复；服务层与协议仍未改动。

### 52.1 修复

1. **离开的 Host 页面仍改变管理对象。** `useManagedHost` 调用 `registry.select(id, { signal })`，页面卸载或换成另一个 Host 时中止信号；注册表在存储锁内、写入前检查信号（已有的契约，`host-registry.test.ts`"choosing a Host"），所以尚未写入的选择不再生效。
2. **忘记 Host 后的迟到跳转。** 跳转从页面组件移到路由：`registry.forget(id)` 完成后，只有路由仍在显示这个 Host 时（`useStillShowing`：仍挂载且路径中的 ID 未变）才转到 Hosts。删除记录后路由仍在，显示"This Host is not saved here"，随后跳转；已离开或已换成另一个 Host 的页面，不跳转。已接受的删除照常完成。
3. **读取失败显示成不存在。** Host 路由：注册表 `failed` 显示"Couldn't read the saved Hosts"，这个 Host 是否已保存为 Unknown，不再显示"not saved here"。连接页"Saved access"：凭据 `unknown` 显示 Unknown，`pairing` 显示"Pairing not finished"，不再一律显示"Not paired"。
4. **配置页、连接页漏掉选择失败。** 失败改由 Host 的框架（`HostShell`）在三个页面统一显示，附"Try again"（重新选择，`useManagedHost` 的 `retry`）。选择失败时待定状态不再显示"检查中"（`pendingState(…, { checking: false })`，监督为 `idle`），"Check now"不可用，因为此时监督的是另一个 Host。
5. **按名称启动默认 bundle 被标为"非默认"。** Host 的 `source.default` 表示"未给名称、按默认选择"（`select_configuration` 中 `default = target is None`），不表示这个 bundle 是否为默认 bundle。现在显示"Started by name."或"Chosen as the default bundle (no name given)."；它是否为已保存的默认 bundle，只在读到配置列表时另起一行说明（"The saved default bundle is this one／is home／No default bundle is saved"）。
6. **`restart_required=false` 被过度解释。** 有运行时显示"No restart reported"；没有运行（停止、失败、尚无运行）时显示"Not applicable"；未读取时为 Unknown。不再出现"Running settings have not changed"。`starting` 且没有来源时，标题为"Starting"，不再是"Running"。
7. **"Remember this browser"开关。** 使用 ARIA 的 `role="switch"` 与 `aria-checked`（React Native Web 写入 DOM，iOS 读作 `accessibilityState.checked`）；按 Space 切换并阻止页面滚动（React Native Web 只对 button 角色把 Space 当作按下），按住不重复切换；Enter 与点击照常切换。

### 52.2 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 28 个测试套件，526 个测试全部通过 |
| 变异检查（11 处） | 全部被测试发现：选择不带信号；忘记后无条件跳转；读取失败当作不存在；凭据未知当作未配对；不显示选择失败；选择失败仍显示检查中；按名称启动写成"非默认"；没有运行也说无需重启；启动中标题为 Running；Space 不阻止滚动；没有 `aria-checked` |
| protocol 两侧 `--check`、`pnpm build:web` | 最新；成功 |
| 真实浏览器引擎（headless Chromium 159，Web 导出） | 开关在 DOM 中为 `role="switch"`、`aria-checked` 随值变化；Tab 可聚焦，焦点环为 2px 蓝色；Space 与 Enter 切换，Space 不滚动页面；没有脚本错误 |
| 真实 Host（临时主目录，只监听 127.0.0.1） | 重新配对并重拍四种尺寸截图；对 `lab` 启动后的真实配置阶段失败显示为"Asked to start: lab"、阶段与消息原样，重启项为"Not applicable" |

新增的回归测试：真实 `HostRegistry` 在存储锁被占用时，离开 A 的页面回到 B，A 的选择不写入（第 1 项）；忘记完成时页面仍在、已离开、已换成另一个 Host 三种情况（第 2 项）；读取失败与凭据未知（第 3 项）；三个 Host 页面的选择失败与重试（第 4 项）；按名称／按默认启动与已保存默认的组合（第 5 项）；重启项与启动中的标题（第 6 项）；开关的角色、状态、Space、重复按键（第 7 项）。原有测试中固定了错误文案的断言（"not the default bundle""Running settings have not changed"、页面自行跳转）已改为正确的预期。

服务层未改，本轮没有重跑 App 集成测试和 Python 测试。未验证的平台与 §51.8 相同：iOS、Safari／Firefox、真实设备浏览器、可运行的 Avatar（LiveKit 与凭据）。


## 53. 第三十七轮：第 6 步第二次 review 的修复（2026-12-04）

基于远端 `27ef195a`（§52）。review 确认原先 7 项的反例已通过，另提出 2 项 P2，都在页面层修复。

### 53.1 修复

1. **切换 Host 后，旧的删除对话框和错误进入新 Host 的页面。** 同一个连接路由换成另一个 Host 时，页面组件被复用：A 的对话框仍开着、标题换成 B，A 迟到的失败也显示在里面，再点"Forget"删的是 B。现在 `HostConnectionScreen` 以 Host ID 为 key 渲染页面（`ConnectionPage`）：换成另一个 Host 就是新页面，对话框、输入的路由、进行中的标记和错误都从空开始；A 已开始的删除照常完成，结果不再报到任何页面（旧页面已卸载），路由也不跳转（§52 第 2 项）。
2. **默认 bundle 的说明沿用了 Avatar 应答的新旧。** §52 第 5 项在"运行配置"卡片中加了"已保存的默认 bundle 是……"一行，但这张卡片的新旧与时间来自 Avatar 的应答，配置列表可能是更早读到的。现在去掉这一行：运行配置卡片只说 Avatar 应答报告的内容（按名称启动，或未给名称、按默认选择）；哪个 bundle 是已保存的默认，只在"Saved bundles"卡片和配置页的 bundle 列表中显示，带配置列表自己的新旧与时间。

### 53.2 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 28 个测试套件，528 个测试全部通过 |
| 变异检查（2 处） | 都被测试发现：页面状态不按 Host 区分；运行配置卡片带出已保存的默认 bundle |
| `node scripts/protocol.mjs --check`、`scripts/docs/check_docs.py`、`git diff --check` | 通过 |

新增的回归测试：同一路由从 A 换到 B 时，没有遗留的对话框和输入；A 的删除之后失败，B 的页面不显示它的错误；B 的对话框询问 B、只删除 B，路由不跳转。Avatar 刚读到而配置列表是五分钟前读到时，运行配置卡片为"Current"且不提默认 bundle；"Saved bundles"卡片为"Last seen 时间"，标题带"Last seen:"，并列出默认 bundle。

本轮只改了页面层，没有重跑 App 集成测试、Python 测试和 Web 截图；没有改动已发布的文档，因此没有构建文档站。未验证的平台与 §51.8 相同。


## 54. 第三十八轮：第一批第 7 步，整体联调与记录（2026-12-04）

### 54.1 基线与范围

- **基线：** 远端 `dev/v0.7.0` 的 `293660e0`（第 6 步最后的修复，review 通过，CI 全绿），没有后续提交；开始时工作区干净。
- **范围：** 用真实 Host 联调已实现的页面：首次使用到配对、状态展示、两个 Host 的切换与隔离、断开与恢复、配置事实；对照最新 Figma；修复联调发现的问题。没有加入配置编辑、Doctor、Avatar 启停、更新或第 8 步的配对审批；服务层和协议没有改动；没有部署，没有改变开发机的网络入口；只用隔离的临时应用主目录和合成凭据。

### 54.2 联调方式

| 方式 | 内容 | 性质 |
| --- | --- | --- |
| 页面集成测试 `tests/integration/pages.integration.test.tsx`（新增，10 项） | 按路由组合渲染页面，运行在 App 真实的 `AppRuntime`（注册表、监督、配对）上，对着真实 Host（临时主目录中的 `alphaavatar host start`）和真实 HTTP。替身只有：路由的导航（expo-router 的 router 与参数，记录页面请求的跳转）、安全区、设备网络类型、前后台（`FakeActivity`）和内存存储 | 自动化、真实 Host |
| 浏览器端到端 `~/alphaavatar-app-eval/step7/e2e.py`（24 项检查） | Web 导出（`pnpm build:web`）由 127.0.0.1 上的静态服务提供，两个真实 Host 各在临时主目录、只监听 127.0.0.1，`management.origins` 只允许该来源；Playwright 驱动 Chromium headless shell 159 | 自动化、真实 Host、headless 浏览器引擎 |
| 已有的服务集成测试（31 项）与单元／页面测试 | 复用，未重复编写只镜像实现的测试 | 自动化 |

页面集成测试在 React Native 的测试环境中运行（`jest.integration.config.js` 新增 `pages` 项目）。Expo 在该环境中安装的全局 `fetch` 由被桩替的原生模块实现，不能访问网络，所以新增 `tests/integration/support/environment.js`：在任何 setup 文件运行之前保留 Node 自带的 `fetch`（`nodeFetch`），测试把它交给 `fetchTransport`。

### 54.3 联调场景与结果

1. **首次使用 → 配对 → 状态展示（真实 Host）：** 没有已保存的 Host 时进入首次使用；安装指引只有说明，没有安装按钮；Interaction／Workbench 不编造会话或任务。从邀请配对：确认、请求、Host 批准、保存，进入概览、配置事实和连接详情。浏览器中邀请以页面 URL 打开，也以粘贴方式打开。
2. **页面动作走现有服务、不重建运行时、不擅自取消配对：** 等待批准时离开配对页、再手动打开，仍是同一请求（Host 上只有一个请求）。等待时切断到该 Host 的路径（请求改发到已关闭的端口），页面显示"The Host does not answer: still trying"；期间在 Host 上批准；恢复后同一请求完成确认，始终只有一个请求 ID（`PUT /api/pairing/requests/{id}` 只出现一个 ID），Host 上一个已确认的设备。
3. **关闭／重新打开：** 页面集成测试关闭运行时、在同一份存储上新建运行时（相当于 App 重新启动），Host 仍在、重新检查后仍为已授权。浏览器中：刷新页面后仍授权；默认保存方式（sessionStorage）下，新标签页不持有凭据，显示"Not paired"；选择"Remember this browser"后，新标签页仍授权。
4. **两个 Host 的切换与隔离（两个身份不同的真实 Host）：** 在同一路由中由 B 切到 A，采样期间 A 的页面从未出现 B 的身份；发给每个 Host 的凭据各自只有一个且不同。存储锁被另一个写入占住时打开 A 的页面、在写入前回到 B：选择未写入，之后没有任何请求发往 A。Connection 页上 B 输入了路由、确认 Forget 且删除被存储挂起，同一路由换成 A：没有对话框，输入为空；B 的删除随后完成，A 的页面不受影响、不跳转。Interaction／Workbench 不显示任何 Host。浏览器中两个 Host 的概览各自显示自己的身份指纹。
5. **断开、恢复与前后台：** Host 停止后，页面显示"No route answered"（浏览器中为"The browser could not connect"），各事实为"Last seen"，Avatar 显示为"Last seen: Failed"并说明不代表 Avatar 已停止，没有出现"Stopped"；Host 重新启动后读到"Connected"，连接页显示"Restarted 1× while managed"。后台：页面集成测试用 `FakeActivity`，浏览器中 headless Chromium 切换标签页后页面仍为 visible，所以改为模拟 `visibilitychange`；两者都显示暂停并在回到前台后恢复。**这两项都是模拟，不是 iOS 或真实浏览器的前后台验收。**
6. **401／版本／5xx：** 在 Host 上撤销设备后检查：显示"This device's authorization was rejected"，本机凭据已清除，并提供"Pair again"。旧版本的 Host（`version` 打补丁为 0.0.1）：配对页显示"Update the Host to match this App"，该 Host 只收到 `/hello`，没有请求。一个总是返回 503 的本地服务（代替出错的前置代理）：显示"answered with an error"，说明无需更新。403 无法用真实 Host 产生（设备只申请 `manage`，监督只读 `manage` 范围内的接口），仍由页面测试覆盖。
7. **路由恢复：** 本机只有回环拓扑，Host 文档只列出它自己的 `url`，而 Host 不列出的路由不会携带凭据（已有集成测试"probes every route"），没有搭建备用路由的真实拓扑，因此没有验证路线恢复。修改请求不跨路线自动重发由已有单元测试（`routes.test.ts`、配对测试）覆盖。

### 54.4 配置事实与真实 Host

在 Host A 的临时主目录中用 `alphaavatar config init` 建两个 bundle（先建的 `lab` 成为默认，另一个是 `home`），通过本地套接字启动：

| 启动 | Host 报告的来源 | 页面显示 |
| --- | --- | --- |
| `home`（非默认，按名称） | `bundle: home, default: false` | "Last run: Bundle · home. Started by name."；"Default bundle: lab." 在已保存 bundle 卡片上 |
| `lab`（当前默认，按名称） | `bundle: lab, default: false` | "Started by name."，不说"非默认" |
| 不给名称 | `bundle: lab, default: true` | "Chosen as the default bundle (no name given)." |
| 文件路径 | `file: …/lab.yaml` | "Explicit file · lab.yaml. Source: <路径>" |

每次运行都在 `construct Host` 阶段失败（没有 LiveKit 设置）：页面在 Avatar 卡片和运行配置卡片上按原样显示阶段与消息，不断言配置无效；配置页只在 `lab` 后标"default bundle"。空主目录显示"No bundles found"，并说明这不能证明未配置。Avatar 与配置列表的新旧：一次完整检查后约 5 秒，Avatar 重新读取，配置列表没有重新读取，概览显示"Running configuration · Current"和"Saved bundles · Last seen HH:MM"（真实监督节奏，页面集成测试断言）。

**未验收：** Avatar 实际处于"运行中"、运行中修改已读取的配置后的 `restart_required`。需要可用的 LiveKit 服务（本机没有 `livekit-server`，也没有 Docker）以及经授权的模型提供方凭据；仓库根目录的 `.env.*` 是用户的，没有使用。合成状态的页面测试不作为这两项的验收。

### 54.5 发现并修复的问题

1. **默认保存方式的文案与实际不符：** 浏览器默认把凭据放在 sessionStorage 中，它属于单个标签页：刷新后仍在，新标签页中没有（浏览器端到端实测）。页面写的是"For this browser session"，容易理解为整个浏览器会话中的所有标签页。改为"Kept in this tab only"（保存结果）、"in the tab that paired only"（连接页）、"Off: only this tab keeps the connection (a reload keeps it; another tab does not)"（开关说明），两份 README 同步。服务和平台层的注释未改。（§55 更正：sessionStorage 属于标签页的会话，由该标签页打开的页面可能得到一份副本，"新标签页中没有"只是通常情况；这些文案的绝对表述已在 §55 改掉。）
2. **返回／关闭不回到入口：** 最新 Figma 的 Navigation ownership（3401:4237）："Close returns to its entry context. Settings and Hosts return to their caller; … history-based Back." 原实现总是回到 Interaction（设置、首次使用、安装、配对）或 Hosts（Host 页面）。新增 `navigate.back(fallback)`：有历史时返回打开它的页面，直接打开时回到所属位置。配对的"Done"仍回到 Interaction。（§55 更正：单步的历史返回不能退出整个流程，也让"Back to Hosts"可能回到 Host 概览；已按 §55 改为记录流程入口。）
3. **Host 子页面的路径标题：** Figma Sidebar header / Instance review（3956:6063）为"Settings / Hosts / My Mac / Configuration"。配置页和连接页的标题加上页面名。

修复后：页面测试新增 4 项（返回／关闭的两种情况、Host 路径标题、标签页文案），变异检查 3 处（返回忽略历史、文案改回、路径标题去掉页面名）都被发现。

### 54.6 Figma 与实现的对照

重新读取 Figma `WuFvjjtdGfjuVLSPXl6Rfr`（2026-12-04）。文件已按功能拆成多个页面：`02 — APP — Onboarding`、`— Settings`、`— Settings — Hosts`、`— Components`、`— Interaction` 等。对照所用节点和截图见 §54.8。

**已对齐：**
- Host 概览规范画板 Large 3914:13841、Laptop 3914:14030、Tablet 3914:14219、Mobile 3914:14408：结构、卡片顺序、侧栏、页头与底栏，四种尺寸的布局；
- Current state reference cards（3914:14156 等）：语义一致，包括无路线、版本方向、5xx 不是升级、401／403、三种结果未知、配置事实、长内容；措辞个别不同；
- Settings S00（3372:3502）、S01（3372:3547），Hosts C04（2498:15318），D01（2497:14961；§55 更正：当时两张卡片竖排，与设计的并排不同，未登记），C19（2900:30418），C21（2900:30468），D03（2497:15107），C23（2900:30537），C25（2900:30589），C33（2900:30796），E01／C36（2542:3982、2900:30890），E02（2542:4004）：页面结构与导航；
- Settings 按钮（3371:4208，"Selected while Settings is open"）：设置中带蓝色描边；
- tokens、Geist、焦点环、44 点控件。

**存在偏差（有原因，保留）：**
- **侧栏页面：** Host 侧栏是 Overview／Configuration／Connection，设计是 Overview／Configuration／Diagnostics／Host updates。诊断和更新尚未实现，所以隐藏；连接详情另设为一页。本 App 侧栏没有 App updates，原因相同。
- **概览卡片：** "Saved bundles"和"Diagnostic input"是独立卡片，"Configuration snapshots"在没有运行时显示"Not applicable"。设计把它们并入运行配置／快照卡片，并写"Running settings have not changed"。按 §52、§53 的 review，各事实保留自己的新旧，`restart_required=false` 不解释成"未变化"。
- **底栏：** 多一个"Check now"（真实的 `supervisor.refresh()`）。Hosts 列表中，每张卡片本身可以按，底栏只有"Add Host"；设计是行旁的"Connection details／Add Host"和底栏的"Manage …"。
- **离开配对请求（C24）、忘记 Host（C40）：** 设计是整页，实现是对话框，以满足焦点留在对话框内、Escape 关闭、焦点返还的要求。
- **浏览器保存方式：** 设计（Browser persistence 2920:40623）在保存之后提供"Continue for this session／Remember this browser"，文案是"browser session"。实现在配对前用开关选择（配对服务在开始时确定保存方式，保存后没有改变保存方式的接口），文案改为标签页（§54.5 第 1 项）。设计的文案需要设计方按 sessionStorage 的实际语义确认。
- **首次使用（D01）：** 设计的"Install on a Mac or PC"改为"Install the Host"，并说明发布包为 Linux x86_64（README 中的实际安装条件）。"Web setup"说明没有实现。
- **配对"Done"：** 仍回到 Interaction，没有返回调用页。

**设计未定稿或设计内部不一致：**
- **Interaction：** 正在优化。当前主画板（1697:9308）的页头是左侧品牌标识、居中的 Interaction／Workbench 分段切换、右侧图标按钮（任务、会话、Settings）。手机上 Settings 收进"More"菜单（3467:35398）。新增组件有 Header lockup（3835:6174）、Liquid selection（3851:5363）、Conversation button（3982:6095）。对共享外壳的影响：Interaction／Workbench 的页头届时与现在和 Settings 共用的页头不同，手机上 Settings 入口的位置也会改变。本轮保留现有入口和占位页，没有实现。
- **首次使用画板中 Settings 按钮显示为选中：** 与组件说明"只在 Settings 打开时选中"不一致。实现按组件说明，首次使用时不选中。

**尚未实际验证：**
- D00（原生首次使用）、相机与本地网络权限（C16–C18 等）只在页面测试中渲染，或不在本轮范围内，没有 iOS 运行画面。

### 54.7 平台验证

| 平台 | 结果 |
| --- | --- |
| Web（Chromium headless shell 159，Web 导出，真实 Host） | 24/24 项检查通过：首次使用、配对（邀请链接与粘贴）、对话框（焦点从取消开始、Tab 不离开对话框、Escape 关闭并返还焦点）、刷新与新标签页、Remember 开关（Space、`aria-checked`）、两个 Host、断开与恢复、401、键盘顺序（侧栏 → 页头 → 页面 → 底栏）、2px 蓝色焦点环、200% 文字（720×450 CSS 像素）、没有脚本错误。页面可见性为**模拟**。 |
| 真实浏览器（桌面 Chrome、Safari、Firefox，手机浏览器） | **未验证**：本机只有 headless 引擎。 |
| iOS（Xcode、模拟器、iPhone） | **未验证**：本机是 Linux，没有 Xcode 和设备。原生传输、钥匙串、前后台、Local Network 提示、安全区和字体在 iOS 上的表现均未验收。 |

### 54.8 证据位置

- **仓库内（精简）：** `docs/agent-logs/2026-12/2026-12-04/avatar-app-step7/`，10 张 WebP，共约 272 KB：
  - `host-overview-four-sizes.webp`：Host 概览的四种尺寸；
  - `figma-vs-app-*.webp`：Figma（左）与实现（右），对应 overview-laptop、c25-saved、c24-leave、c04-hosts、e02-rejected、d01-welcome-web、c33-connection、c36-unreachable；
  - `real-run-configuration-facts.webp`：真实运行失败时的概览和配置页。
- **仓库外（完整，非临时目录）：** `~/alphaavatar-app-eval/step7/`：`e2e.py`、`serve.py`、`report.json`、`shots/`（每页四种尺寸）、`figma/`（本次读取的 Figma 截图）、`compare/`（17 组对照）、`README.md`。
- **自动化：** `tests/integration/pages.integration.test.tsx`（`pnpm test:integration`）。

### 54.9 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 28 个测试套件，531 个测试全部通过 |
| `pnpm test:integration`（真实 Host） | 5 个测试套件，41 个测试全部通过（服务 31、页面 10） |
| `node scripts/protocol.mjs --check` | 最新 |
| `pnpm build:web` | 成功 |
| 浏览器端到端 | 24/24 |
| 变异检查（3 处） | 全部发现 |
| `scripts/docs/check_docs.py`、文档站本地构建 | 101 份文档，0 个问题；文档站 74 项通过、0 失败 |

### 54.10 未验收的事项

| 事项 | 原因 | 需要的条件 |
| --- | --- | --- |
| Avatar 运行中、停止，运行中修改配置后的 `restart_required` | 没有 LiveKit，也没有经授权的凭据 | 本机或测试用的 LiveKit 服务，加上经授权的提供方凭据，在隔离主目录中通过现有 CLI／API 启停 |
| iOS 真实生命周期、钥匙串、原生传输、Local Network | 没有 Mac、Xcode 和 iPhone | 在 Mac 上 `pnpm ios`，按 §28.8 在 iPhone 上验收 |
| 真实浏览器与前后台 | 只有 headless 引擎；可见性是模拟的 | 在桌面浏览器中打开 Web 导出并切换标签页或窗口 |
| 备用路由恢复 | 只有回环拓扑，Host 不列出的路由不携带凭据 | Host 监听局域网地址（自带证书、原生传输）或经可信 TLS 代理的第二条路由 |
| 403 | 设备只申请 `manage`，真实 Host 的监督读取不会返回 403 | Host 以较窄的范围授予设备（目前没有这条路径），仍由页面测试覆盖 |
| Figma 中设计方未定稿或待确认的项 | 见 §54.6 | 设计方定稿 Interaction 的外壳、保存方式的文案和首次使用中 Settings 按钮的状态 |


## 55. 第三十九轮：第 7 步的 review 修复（2026-12-04）

基于远端 `7ac68822`（§54）。review 提出 3 项 P2，另指出 §54.6 没有登记 D01 的布局差异。服务层和协议仍然没有改动。

### 55.1 修复

1. **首次使用的 Close 没有退出整个流程。** 原先单步返回，`Settings → Welcome → Install／Pair → Close` 回到 Welcome，`Welcome → Install → Connect to a Host → Close` 仍显示 Welcome（历史中有两份 Welcome）。现在由 `components/shell/navigation.tsx` 的 `OpenFlows`（根布局的 `NavigationFlows` 持有，每个 App 一份）记住每个打开的流程（设置、首次使用）是从哪个页面进入的：
   - Close 回到入口，无论在流程中经过了几页；直接打开（链接、第一个页面）时回到所属位置。
   - 流程内的移动改为替换当前页（Welcome、Install、Pair 之间；设置内的各页之间），一个流程在历史中只占一个位置。
   - 从设置打开首次使用时，嵌套在设置之内，Close 回到那个设置页面。
   - 首次使用在刚配对的 Host 页面结束时，把入口交给设置。
   - 不是从这里进入的页面（链接、浏览器的返回）由外壳上报（`useShownFlow`）：主要部分清空所有流程；回到外层流程时，内层流程结束。
   - 配对的"Done"也回到入口。离开页面仍然不取消进行中的配对。
2. **"Back to Hosts"可能回到 Host 概览。** 原先单步返回，而概览中的"Connection details"是压入新页。现在"Back to Hosts"总是转到 Hosts 列表，按钮文字与目标一致。Host 各页之间（侧栏、"Connection details"、"Add a route"、"Review Host identity"）以及从列表打开 Host，都替换当前页。设置打开时再按 Settings 按钮不做任何事，不再累积历史。
3. **默认保存方式的文案说得太绝对。** sessionStorage 属于标签页的会话，由该标签页打开的页面可能得到一份副本（HTML 标准规定的克隆）；同源的 IndexedDB 密钥可以解开它。"其他标签页绝不会有"不成立。现在的文案：
   - 保存结果："Kept for this tab's session"，以及"A reload keeps it; a new tab usually starts without it."；
   - 连接页："for the session of the tab that paired (a new tab usually starts without it)"；
   - 开关说明和两份 README 也作相应修改。
   没有新增存储机制。§54.5 的相应说法已标注更正。
4. **D01 的两张卡片：** 设计（2497:14961）中并排，实现中原为竖排，§54.6 没有登记。现在有两栏空间时并排。仍有的差异：设计中卡片外没有玻璃面板，说明是三张独立卡片，还有"Web setup"说明和页脚提示；实现中说明在面板右侧，没有"Web setup"。

### 55.2 测试

- **真实路由（新增 `tests/screens/navigation.test.tsx`，12 项）：** expo-router 的 `renderRouter` 渲染 App 自己的路由模块，套上与根布局相同的流程层，服务为替身。覆盖：
  - review 的三条路径；
  - 从 Hosts 打开配对后 Close；
  - 概览与侧栏两种方式进入连接页后"Back to Hosts"；
  - 连按三次 Settings 后一次 Close 即离开；
  - 首次使用在 Host 页面结束；
  - 五种直接打开；
  - 从外部到达的页面（链接、浏览器返回）；
  - `OpenFlows` 的规则。
  React Native 的 Slot 没有历史栈，测试环境中的"浏览器返回"以外部导航（`testRouter.navigate`）代替。（§56 更正：这个判断不对。当时 `testRouter.back` 失败，是因为调用时外面又包了一层 `act`；直接调用时 `canGoBack()` 为 true，`back()` 可以执行。Back 的回归已在 §56 补上。）
- **页面测试：** 单独渲染时 Close 回到所属位置；设置打开时按 Settings 不导航；流程内的移动是替换；Host 页面的"Back to Hosts"；保存方式文案不做绝对承诺。
- **浏览器（Web 导出，真实 Host）：** 新增一项检查，即 review 的路径：Workbench → Settings（连按三次）→ Set up a device → Install → Connect to a Host → Install → Close 回到 `/settings`；Hosts → 概览 → Connection details → Back to Hosts 回到 `/settings/hosts`；Close Settings 回到 `/workbench`。共 25/25 通过。
- **变异检查（6 处，在全绿基线上逐一运行）：** 全部被发现：Close 改回单步返回、首次使用的页面改为压入、"Back to Hosts"按历史返回、设置打开时按 Settings 再次进入、首次使用结束于设置时保留自己的入口、文案改回绝对表述。

### 55.3 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 29 个测试套件，544 个测试全部通过 |
| `pnpm test:integration`（真实 Host） | 5 个测试套件，41 个测试全部通过 |
| `node scripts/protocol.mjs --check`、`pnpm build:web` | 最新；成功 |
| 浏览器端到端 | 25/25 |
| `scripts/docs/check_docs.py`、文档站本地构建、`git diff --check` | 101 份文档，0 个问题；文档站 74 项通过、0 失败；干净 |

证据已用本轮的运行结果更新：仓库内 `docs/agent-logs/2026-12/2026-12-04/avatar-app-step7/`（D01 与保存结果的对照已更新），仓库外 `~/alphaavatar-app-eval/step7/`。§54.10 的未验收事项不变。


## 56. 第四十轮：第 7 步第二次 review 的修复（2026-12-05）

基于远端 `87de03ec`（§55）。review 确认原先三项 P2 的指定复现已经通过，保存方式文案一项可以关闭，D01 已恢复并排。另提出 1 项 P2，并指出 §55.2 的一处错误判断。服务层和协议仍然没有改动。

### 56.1 修复：从未完成的首次使用打开设置，被当成"配对完成"

**问题：** `OpenFlows.moved()` 把所有"首次使用 → 设置"的跳转都当成流程完成并交接。review 用实际路由复现了三处错误：
- `Pair（手动输入）→ Settings → Close Settings` 回到 Interaction，没有回到 Pair；
- `Welcome → Saved Hosts → Close Settings` 回到 Interaction，没有回到 Welcome；
- `Workbench → Settings → Welcome → Install → Settings → Close Settings` 直接回到 Workbench，没有回到 Install。

**改法：**
- **"完成并交接"是一个单独的导航动作 `finish`，** 只有配对页的"Open Host overview"使用：首次使用关闭，它的入口交给设置；如果首次使用是从设置中打开的，就回到那个设置，并保留其入口。
- **普通打开设置，在首次使用之上打开一个新的设置流程。** 同一种流程可以同时打开两次（设置 → 首次使用 → 设置），Close 关闭最内层的那个。
- **入口是打开它的页面的完整地址：** 路径加查询参数，不含已经在路径中的路由参数。配对页只保留 `mode` 和 `address`；邀请的参数属于那次配对，状态由配对服务持有，所以不保留，回到配对页时不会用同一个邀请再开始一次配对。离开页面仍然不取消进行中的配对。

**同时发现并修复：** 加回归测试时，有一处变异（"Open Host overview"不走 `finish`）没有被测试发现。追查原因：点击后配对页又渲染了一次（步骤回到 idle），这次渲染发生在它卸载之前，它的外壳此时上报"首次使用正在显示"，把刚打开的设置移除了。现在只有根布局的 `NavigationFlows` 根据路由器的当前路径上报"正在显示哪个流程"，正在离开的页面不再上报。没有根布局时（单独渲染的页面），每个页面有自己的流程记录，不再共用一个。

### 56.2 测试

- **真实路由（`tests/screens/navigation.test.tsx`，17 项）新增：**
  - review 的三条路径：Pair 的 `mode` 与 `address` 保留，输入框中的地址也在；
  - 等待批准时打开设置再关闭，仍在等待，没有取消、停止等待或撤回；
  - 从邀请打开的配对页回来时没有邀请参数，配对没有再开始一次；
  - `testRouter.back` 直接调用的 Back 回归；
  - `OpenFlows` 的嵌套与交接规则。
- **浏览器（Web 导出，真实 Host）：** 新增一项，三条路径全部通过，共 26/26。
- **变异检查：** 本轮 5 处，在全绿基线上运行，全部被发现：
  - 打开设置即交接（review 指出的问题）；
  - 入口不带查询参数；
  - 入口保留邀请参数；
  - 打开刚配对的 Host 不走 `finish`（追查后才被发现，见 §56.1）；
  - Close 关闭最外层而不是最内层。
  §55 的变异中，"首次使用结束于设置时保留自己的入口"针对的代码已删除，由上面第 4 处代替；其余 5 处重新运行，都被发现。

### 56.3 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 29 个测试套件，549 个测试全部通过 |
| `pnpm test:integration`（真实 Host，本机） | 5 个测试套件，41 个测试全部通过 |
| `node scripts/protocol.mjs --check`、`pnpm build:web` | 最新；成功 |
| 浏览器端到端 | 26/26 |
| `scripts/docs/check_docs.py`、文档站本地构建、`git diff --check` | 101 份文档，0 个问题；文档站 74 项通过、0 失败；干净 |

review 所在环境中，真实 Host 集成测试受 Unix datagram socket 权限限制，浏览器复验也受阻；以上两项结果来自这台开发机。§54.10 的未验收事项不变。


## 57. 第四十一轮：第 7 步第三次 review 的修复（2026-12-05）

基于远端 `59582743`（§56）。review 确认上一项 P2 已修复，§55.2 的更正无误。本轮修复 1 项新 P2 和 1 项补查确认的既有问题。服务层和协议仍然没有改动。

### 57.1 修复

1. **一次退回多条历史记录时，外层与内层流程混淆（P2）。**
   - **问题：** `Workbench → 外层 Settings → Welcome → 内层 Settings`，一次退回两条记录到外层 Settings 后再按 Close，实际回到 Welcome。外层为 `/settings/hosts`、内层为 `/settings` 时同样出错。原因是 `shown()` 只按流程类别找最内层，没有对应到具体的历史条目。
   - **改法：** 每个打开的流程记下它的页面在历史中的位置：最内层导航器的 `index`，从路由器的状态 `useRootNavigationState` 读出，与路径无关。根布局的 `NavigationFlows` 每次收到当前位置时，移除位置更靠后的流程，无论一次退回了几条。流程内替换当前页，位置不变；`finish` 交接时，新流程继承原流程的位置。
   - **Close 的改动：** 流程是从历史中的前一条记录打开的，就退回到那条记录本身（`router.back()`），不再在其上叠一份副本；否则仍以保存的入口地址替换当前页。后一种情况出现在：流程的页面是经链接以新的历史条目打开的。
2. **历史 Back 仍会重新使用原邀请（既有问题，§56 只处理了 Close）。**
   - **问题：** 历史中的地址仍带着邀请参数。返回后配对页重新挂载，再次调用 `begin`。review 用实际路由和实际 `PairingService` 复现：等待审批时打开设置，再退回，原邀请被再次排队；随后停止等待，状态被旧邀请的检查覆盖为 `confirm`，恢复等待的入口不见了。没有重复提交，PUT 只有一次。
   - **改法：** 配对页对每个历史条目只采用一次邀请（`useOncePerEntry`，按条目的 key 记录）。回到同一条目时，无论是历史 Back 还是 Close 退回，显示该邀请已开始的那次配对，不再开始；新的邀请是新的条目，照常开始，是否排队由配对服务决定。页面重新加载后历史条目的 key 是新的，原邀请会再交给配对服务一次，这与重新打开该链接相同。（§58 更正：原因应是这份去重记录只在内存中，页面重新加载后被清空；不能依赖条目的 key 一定会变。）

### 57.2 测试

- **真实路由（`tests/screens/navigation.test.tsx`，21 项）新增：**
  - 一次退回两条记录到外层设置，Close 回到 Workbench；外层 `/settings/hosts`、内层 `/settings` 也正确；
  - 逐条退回时，每个流程各自回到自己的调用页；
  - 等待审批时打开设置，经 Close 或历史 Back 回到原邀请的配对页：仍在等待，`begin` 只调用一次；新的邀请照常开始；
  - Close 退回历史后不留下副本（之后 `canGoBack()` 为 false）；
  - 流程的页面经链接打开后再 Close，以入口地址替换当前页：保留 `mode` 和 `address`，不带邀请，`begin` 不再调用。
  `OpenFlows` 的规则测试改为带历史位置。
- **浏览器（Web 导出，真实 Host）新增两项：** 用浏览器自己的 `history.go(-2)` 一次退回两条记录到外层设置，Close 回到 Workbench；真实 Host 上等待审批时打开设置，再用浏览器返回，仍在等待，Host 上只有一个请求，没有出现确认页或"新邀请在等待"。共 28/28。其中一次运行中，"重启后重新读取"一项因测试脚本时序失败：它在"Connected"出现后立即检查授权，没有等后续的读取。重跑通过，脚本已改为等待。
- **变异检查：**
  - 本轮 4 处全部被发现：流程不对应历史位置（review 指出的问题）；回到条目时再次采用邀请（review 指出的问题）；Close 总是替换、从不退回；经链接到达的流程改写自己的位置。
  - §56 的 5 处在本轮代码上重跑，最初有 2 处（入口不带查询参数、入口保留邀请参数）没有被发现：Close 改为退回历史后，保存的入口地址只在替换的情况下使用。为这种情况补了上面最后一条测试，之后 5 处全部被发现。

### 57.3 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 29 个测试套件，553 个测试全部通过 |
| `pnpm test:integration`（真实 Host，本机） | 5 个测试套件，41 个测试全部通过 |
| `node scripts/protocol.mjs --check`、`pnpm build:web` | 最新；成功 |
| 浏览器端到端 | 28/28 |
| `scripts/docs/check_docs.py`、文档站本地构建、`git diff --check` | 101 份文档，0 个问题；文档站 74 项通过、0 失败；干净 |

§54.10 的未验收事项不变。


## 58. 第四十二轮：第 7 步第四次 review 的修复（2026-12-05）

基于远端 `34c79cf0`（§57）。review 确认上一轮的两项可以关闭，并重新做了以下独立检查：跨两层返回、`finish`、关闭入口，以及用实际 `PairingService` 加假 Host 验证返回后没有重复排队、PUT 只有一次。本轮修复邀请去重引入的 1 项 P2，并按建议更正 §57 的一处说法、补测浏览器的"后退两层再前进两层"。服务层和协议仍然没有改动。

### 58.1 修复：返回旧邀请页后，新收到的邀请被静默忽略（P2）

**问题：** §57 按历史条目只采用一次邀请，并把"是否第一次"在页面挂载时固定下来。复现路径：
1. 用邀请 A 打开配对页；
2. 打开设置，再返回，此时该页已不再采用邀请；
3. 系统打开新邀请 B，原生 Linking 以 `NAVIGATE` 更新当前配对页，复用同一个历史条目；
4. URL 已是 B，但页面不再采用任何邀请：B 没有交给配对服务，也没有排队。

**改法：** 记录每个历史条目采用的是哪一个邀请（`useEntryNote`，按条目 key 保存邀请链接）。配对页（`PairingScreen` 新增 `taken`／`onTaken`）的判断：
- 当前邀请与该条目记录的相同：不再交给配对服务，无论是 Back 还是 Close 回到这里；
- 不同（包括系统在同一条目上打开的新邀请）：交给配对服务，并更新记录。

这份记录只存在于当前 JS 运行时的内存中，页面重新加载后被清空，原邀请会再交给配对服务一次，与重新打开该链接相同。

**同时补上：浏览器的"前进"。** Expo Router 退回时会丢掉前面的路由，浏览器前进时作为一次外部导航到达。（§59 更正：这样说不准确。对已经跟踪、路径也匹配的浏览器条目，Expo 会通过 RESET 恢复原来的状态和条目 key，前进并不都是新的外部导航。§58 的恢复只比较位置和流程类别，因此把新链接产生的条目也当成了前进，见 §59。）现在退回时离开的流程暂存在"前方"列表中；前进到原来的位置，且流程相同时，这些流程按原样恢复。此后在这里做任何导航，都会清空这个列表。

### 58.2 测试

- **系统打开的邀请：** 在 `tests/screens/navigation.test.tsx` 中，系统一侧的替身是 `expo-linking` 的 `addEventListener`（路由器通过它订阅系统打开的链接），之后的 URL 处理用的是路由器本身的。
  - 复现 review 的路径：邀请 A → 设置 → 返回 → 系统打开邀请 B；
  - 历史条目的 key 不变，查询参数变为 B，`begin` 以 B 被调用；
  - 再次经设置返回，A 和 B 都不会再开始。
- **前进的规则：** 加入 `OpenFlows` 的规则测试：退回两层、再前进两层后，各流程按原入口关闭；在这里导航后，"前方"列表被清空。
- **浏览器（Web 导出，真实 Host）：** 新增"`history.go(-2)` 后 `history.go(2)`，再 Close"：内层设置回到 Welcome，然后首次使用回到外层设置，外层设置回到 Workbench。共 29/29。
- **变异检查：**
  - 本轮 4 处全部被发现：条目采用过任何邀请都挡住新邀请（review 指出的问题）；回到条目时再次采用原邀请；前进不恢复流程；在这里导航后不清空"前方"列表。
  - §56 的 5 处重跑，都被发现。

### 58.3 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 29 个测试套件，554 个测试全部通过 |
| `pnpm test:integration`（真实 Host，本机） | 5 个测试套件，41 个测试全部通过 |
| `node scripts/protocol.mjs --check`、`pnpm build:web` | 最新；成功 |
| 浏览器端到端 | 29/29 |
| `scripts/docs/check_docs.py`、文档站本地构建、`git diff --check` | 101 份文档，0 个问题；文档站 74 项通过、0 失败；干净 |

§54.10 的未验收事项不变。


## 59. 第四十三轮：第 7 步第五次 review 的修复（2026-12-05）

基于远端 `ffdaa0eb`（§58）。review 确认邀请问题已关闭，提交的 Quality 和 Docs site 均成功；另提出 1 项 P2，并指出 §58.1 的一处解释不准确。服务层和协议仍然没有改动。

### 59.1 修复：新链接被当成历史前进，Close 回到错误的页面（P2）

**问题：**
- **复现：** `Workbench → 外层 Settings → Welcome → 内层 Settings`，一次退回两条记录到外层 Settings；系统依次打开 `/settings/hosts`、`/settings/preferences`；再按 Close Settings，实际回到 Hosts，需要再关一次才回到 Workbench。
- **原因：** §58 恢复暂存的流程时，只比较历史位置和流程类别；新的 Preferences 条目正好落在内层设置原来的位置，于是那个已经离开的内层设置被恢复了。
- **review 的对照：** 用真实 Expo Router 对照新旧代码，同样两条正确的断言，旧版 2/2 通过，当前版 2/2 失败。

**改法：**
- 每个打开的流程，除了位置，还记下它所在历史条目的 key；同一流程内替换页面时，key 随之更新。
- 根布局每次读取路由器状态时，把最内层导航器全部条目的 key 交给 `shown()`。
- 暂存的流程所在的位置如果已经是另一个 key（在那里打开了链接，或做了导航），就视为历史分叉：从那个位置起暂存的流程全部丢弃。
- 只有浏览器真正前进时，原来的条目连同 key 被 Expo 通过 RESET 恢复，暂存的流程才会恢复。

### 59.2 测试

- **真实路由测试（`tests/screens/navigation.test.tsx`，23 项）：**
  - 新增 review 的复现：系统一侧的替身是 `expo-linking`，打开链接后的处理走路由器本身；一次关闭即回到 Workbench；
  - `OpenFlows` 规则测试改为带历史条目的 key，并加入"退回后链接产生新条目"的情况。
- **浏览器（Web 导出，真实 Host）：** `history.go(-2)` 后 `history.go(2)` 再 Close，仍回到 Welcome，再逐层回到各自的调用页。这说明真正的前进仍会恢复流程。共 29/29。
- **变异检查：**
  - 本轮 2 处都被发现：去掉分叉检查，即恢复到 review 指出的行为；流程内替换页面时不更新 key。
  - 恢复条件中原有一处 key 比较是多余的（经过分叉检查后，仍留在当前历史中的暂存流程，key 必然相同），已删除，避免留下测不到的分支。
  - §56 和 §58 的变异重跑，共 9 处，全部被发现。

### 59.3 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 29 个测试套件，555 个测试全部通过 |
| `pnpm test:integration`（真实 Host，本机） | 5 个测试套件，41 个测试全部通过 |
| `node scripts/protocol.mjs --check`、`pnpm build:web` | 最新；成功 |
| 浏览器端到端 | 29/29 |
| `scripts/docs/check_docs.py`、文档站本地构建、`git diff --check` | 101 份文档，0 个问题；文档站 74 项通过、0 失败；干净 |

§54.10 的未验收事项不变。


## 60. 第四十四轮：第 7 步第六次 review 的修复（2026-12-05）

基于远端 `fd7e52c4`（§59），该提交的 Quality 和 Docs site 均成功。review 确认 §59 的 P2 已关闭、§58.1 的更正正确，另补查出 1 项既有 P2：`ffdaa0eb` 上同样失败，不是 §59 引入的。服务层和协议没有改动，README 描述的约定不变。

### 60.1 问题：配对完成后，历史前进丢失 Settings 的原入口（P2）

**复现：**
1. Workbench → Settings → Set up a device → Open invitation → 配对成功 → Open Host overview；
2. 历史后退两条回到 Workbench，再前进两条回到 Host 页面；
3. Back to Hosts → Close Settings：回到 Interaction，而不是 Workbench。

**原因：**
- `finish` 把 Host 页面并入下面已经打开的外层 Settings。那个 Settings 只记着位置 1（Settings 概览），Host 页面却在位置 2（首次使用占的位置）。
- 后退两条时，外层 Settings 被暂存；前进两条到位置 2 时，恢复条件要求最后一个暂存流程的位置等于当前位置（1 ≠ 2），因此没有恢复。
- 于是 Host 页面被当作一个没有入口的 Settings 打开，Close 去了默认的 Interaction。

### 60.2 改法

- **交接不再合并：** `finish` 后显示的 Settings 页面作为一个独立的打开流程，占用首次使用原来的历史位置。外层 Settings 留在它自己的位置上，后退、前进时两者各自按位置暂存和恢复。
- **交接后流程的入口：** 首次使用是从 Settings 打开的，就沿用那个 Settings 的入口（它的调用页，此处为 Workbench）；否则沿用首次使用自己的入口。
- **Close 何时后退：** 交接后流程的入口不一定是历史中的前一条（此处前一条是 Settings 概览，入口却是 Workbench）。打开的流程新增 `over`，表示入口是否就是它压在上面的那一条：
  - Close 只在 `over` 为真且位置相符时用 `router.back()`，否则 `replace` 到入口；
  - 用 `go` 打开的流程 `over` 为真；交接后的流程只有沿用首次使用自己的入口时，才继承首次使用的 `over`。
- **`replace` 的约定：** 写明 `replace` 只用于流程内移动或去主分区，打开流程用 `go`。全部 `replace` 调用都已核对：要么在流程内，要么是 shell 切换主分区（清空所有流程）。最初曾让 `replace` 打开的流程标为 `over` 为假，但没有页面走这条路径、变异测不到，所以删掉了这个参数，改为写明约定。

### 60.3 测试

- **真实路由测试（`tests/screens/navigation.test.tsx`，24 项）：**
  - 新增 review 的复现：配对完成、打开 Host 后，保存根状态；后退两条后，用路由器的导航容器把根状态 RESET 回保存的状态。这与 Expo 在浏览器前进时恢复已跟踪条目相同，条目 key 也一并恢复。之后 Back to Hosts → Close Settings 回到 Workbench；
  - `OpenFlows` 规则测试中原来的交接用例改为：交接后的 Settings 关闭到 Workbench，`previous` 为假。
- **浏览器（Web 导出，真实 Host）新增一项：**
  - 路径：Workbench → Settings → Set up a device → I have a Host address → 在 Host A 上批准 → Open Host overview → `history.go(-2)` → `history.go(2)` → Back to Hosts → Close Settings，回到 Workbench；
  - Web 的 Welcome 没有 Open invitation，所以用 I have a Host address；页面显示的是上一项检查留下、仍在等待批准的 Host A 配对。历史的形状与原生路径相同（首次使用内都是替换）；
  - **对照：** 把交接改回"并入下面的 Settings"后构建，同一检查失败，停在 `/interaction`，与 review 一致；
  - 修复后共 30/30。
- **变异检查：** 本轮 2 处都被发现：交接时并入下面的 Settings（review 指出的行为）；Close 不看 `over`。§56、§58、§59 的 11 处重跑，全部被发现。

### 60.4 检查

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck`、`pnpm lint` | 通过 |
| `pnpm test` | 29 个测试套件，556 个测试全部通过 |
| `pnpm test:integration`（真实 Host，本机） | 5 个测试套件，41 个测试全部通过 |
| `node scripts/protocol.mjs --check`、`pnpm build:web` | 最新；成功 |
| 浏览器端到端 | 30/30 |
| `scripts/docs/check_docs.py`、文档站本地构建、`git diff --check` | 101 份文档，0 个问题；文档站 74 项通过、0 失败；干净 |

§54.10 的未验收事项不变。
