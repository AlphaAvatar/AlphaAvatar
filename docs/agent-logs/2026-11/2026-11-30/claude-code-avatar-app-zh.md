# avatar-app 第一批：计划报告 — Claude Code 日志

- **基线：** 远端 `dev/v0.7.0` 的 `21190a84`，CI 全绿（Host 阶段的收尾见 `2026-11-29/claude-code-host-management-zh.md` §14）。日期为 CST，2026-11-30。
- **状态：** 计划待 review。本轮没有创建脚手架、安装依赖或编写功能代码，也没有修改 Host。
- **第一批范围：** App 基础框架 → 连接 Host → 配对授权 → 展示连接状态和 Avatar 状态。没有有效配置、Avatar 未启动或启动失败时，App 仍能连接并管理 Host。
- **核对过的依据：**
  - 仓库：`avatar-app/`、Roadmap（APP-01、APP-02、CFG-01、CFG-02、ARCH-01、EXE-01–09、RTC-10）、`docs/cli/host.md` 和 `service/management/` 源码、`agents/runtime/`（capability、plugin、inference）、`scripts/maintenance/version.py`、`.github/workflows/`；
  - 同一生态的其他仓库：`AlphaAvatar-web`、`AlphaAvatar-docs` 的 `package.json`；
  - Figma 文件 `WuFvjjtdGfjuVLSPXl6Rfr` 的 APP 页：H00–H08、C27、C28，`App / Behavior` 中的 E00–E40 和 S00–S03，以及 Setup／Host 两组界面的四种尺寸。
- **现行计划入口（第三轮更新）：**
  - §13：avatar-app 第一批；
  - §14–§16：v0.8.0 的生命周期语义、Reflection 与 Dream 的设计和编号清单，与中英 Roadmap 一致；
  - §17：剩余决策；
  - §19：第一批第 1、2 步的实施记录（第四轮）；§20、§21：其 review 修复（第五、六轮）；§22：第 3 步 Host 列表与安全存储（第七轮）；§23：其 review 修复（第八轮）；§24：第二次 review 的剩余一处 P2（第九轮）；§25：第 4 步连接监督与各条状态轴（第十轮）；§26：其 review 修复（第十一轮）；§27：第 4 步收尾；§28：第 5 步可信连接与配对（第十二轮），含异地接入方案与 Mac／iPhone 验收步骤；§29：其 review 修复与重新设计的异地接入方案（第十三轮）；§30：第十四轮的四处修复，以及 App／Host 联合重构计划（R1–R6）、统一版本策略和异地接入方案的细化；§31：第十五轮的配对目标 P1 修复、计划修订（现行，取代 §30.3、§30.4 中的对应内容）和 R1 目录调整；§32：第十六轮，R1 review 的两处 P2 与旧 TLS 密钥保证的收窄（§32.3 取代 §31.2.1 第 4 项中的那句结论）；§33：第十七轮，检查开始时读到旧缓存的 P2；§34：第十八轮，R1 收尾与 R2（应用运行时，原生请求与会话的所有权）；§35：第十九轮，R2 review 的两处 P2；§36：第二十轮，"保存结果未知"误判为"令牌丢失"的 P2，待 review。

  以上是唯一的现行版本。
- **历史记录：**
  - §0–§11 是第一版计划的原文，已被取代，保留不改；
  - §12 是第二轮的修订说明，§12.1 列出被取代的第一版决定；
  - §18 是第三轮的修订说明；§19 是第四轮的实施记录，其中也列出这一轮对计划的补充。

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

## 30. 第十四轮：四处 review 修复与 App／Host 联合重构计划（2026-12-01）

- **基线：** `31e48c7e`（与远端 `dev/v0.7.0` 相同，工作区干净）。改动留在工作区，没有暂存、提交、推送或部署；没有进入第 6 步，也没有开始结构调整。
- **本轮的两部分：** §30.1–§30.2 是四处修复及其证据；§30.3–§30.5 是 App／Host 联合重构计划和异地接入方案，供 review，review 通过后才开始实施。
- **用词：** App 源码注释、一个测试名，以及本日志 §22、§29.4 中有几处用了约定不用的词，已按用途改为 server、地址或接口。

### 30.1 四处修复

| 问题 | 原因 | 修复 |
| --- | --- | --- |
| P1：恢复配对时 A 的设备密钥发往 B | `storePairing()` 把记录**当前**的地址写进配对资料；读回时只比较"资料里的地址"和"记录的地址"，于是记录改指 B 之后才保存的请求，会被当作 B 的请求 | `PairingSecret` 自带 `address`，与 `hostId`、`pin` 一起构成请求目标。`storePairing()` 在存储锁内核对记录仍是这个目标（地址、固定公钥、在该地址确认的 Host 身份），否则抛出 `target_changed`，不保存。`pairing()` 读回时同样核对，记录已不是原目标就抛出 `target_changed`，不再把旧资料解释为当前地址的。`resume()` 按资料里的地址等待；遇到 `target_changed` 显示对应步骤并清除资料。发出请求后保存资料时遇到 `target_changed`，直接结束，不等待 |
| P1：系统信任绕过固定公钥 | `PinningTransport.swift` 先做系统校验，系统信任就放行，只有系统不信任时才比较公钥 | 每个请求只用一种策略。带固定公钥的请求：公钥一致是硬性条件，证书是否由 CA 签发无关；同一公钥续签、改用 CA 签发的证书都照常通过，换成另一把公钥（即使证书受系统信任）在握手时拒绝，请求内容不会发出。不带固定公钥的请求：按系统校验（证书链与主机名）。JS 适配层再核对一次：固定公钥的请求，应答必须报告为 `pinned` 且公钥相同，否则丢弃 |
| P2：停止等待后的新邀请丢失令牌 | 界面按步骤判断能否开始新流程，把 `stopped` 当作空闲；新流程随后取消并遗弃旧流程仍在进行的查询 | 由配对服务判断：令牌尚未保存、正在发出请求或保存、等待未停止、或有查询尚未返回（停止等待后也算），都视为"未结束"。这时 `begin()` 把新邀请排队（只保留最新的一个），`queued()` 对外可见；旧流程的每个结束点（保存成功、目标变化、Host 决定或过期、停止等待且无查询在途、取消、请求未发出）都会接着开始排队的邀请。界面把每个新邀请链接都交给服务，并在有邀请排队时提示 |
| P2：冒烟检查异常退出时留下 Host | `(run … &)` 双重派生，脚本不持有 PID；退出清理只删除临时目录 | `setsid env -C / … host start &`：脚本没有作业控制，`setsid` 直接 exec，`$!` 就是 Host，且是它自己进程组的组长。`reap_host` 先对整个进程组发 TERM，最多等 10 秒，再发 KILL，`wait` 回收后确认进程组已空，否则报错。EXIT 时的 `cleanup` 先回收 Host 再删目录；INT、TERM、HUP 分别以 130、143、129 退出，从而触发清理。正常路径在 `host stop` 之后等 Host 自行结束，并检查它的退出码。CI 镜像缺少 `setsid` 时安装 util-linux |

**说明：**

- 排队只保留最新的邀请：连续打开两个新邀请时，前一个被后一个替换。
- Swift 改动只做了源码审阅：这台 Linux 机器无法编译，也没有在真机运行。测试替身（`tests/support/fake-hosts.ts`）按同样的策略判断证书，并记录在握手时被拒绝的地址。

### 30.2 测试与验证

**新增与修改的测试：**

- `host-registry.test.ts`：
  - 请求目标的地址、Host 身份或固定公钥任一不同，都不保存；
  - 记录在保存之后变成另一个目标（另一个身份确认在同一地址），读回时拒绝；
  - "地址改变后，原地址的配对不再使用"改为期望 `target_changed`；
  - 测试辅助函数 `pairing(host)` 按记录生成目标。
- `pairing.test.ts`：
  - **你给的回归场景：** 向 A 发起配对 → 扣住 A 的应答 → 记录改为 B（地址、公钥、身份都改）→ A 返回 → 重启并恢复。结果：显示 `target_changed`，资料已清除，B 没有收到任何携带设备密钥的请求；
  - 先保存请求、停止等待，再把记录改为 B，然后重启恢复：同样不向 B 发送设备密钥；
  - **组合测试：** 批准应答已经产生但延迟送达 → 停止等待 → 新邀请（排队，没有向新 Host 发送任何请求）→ 旧应答返回：令牌已保存，然后开始新邀请；
  - 停止等待且没有查询在途：新邀请立即开始，旧请求的资料仍保留；
  - 令牌保存失败时新邀请等待，重试保存成功后才开始。
- `connection-supervisor.test.ts`：固定公钥的 Host 改用同一公钥的 CA 证书，照常授权；换成另一把 CA 有效的公钥，在握手时拒绝，此后五分钟内没有任何请求到达。
- `native-transport.test.ts`：固定公钥的请求，应答报告为 `system` 或另一把公钥时丢弃。
- `pairing-screen.test.tsx`：等待中收到的新邀请也交给服务（由服务决定是否排队），同一链接不重复交付；有邀请排队时显示提示。

**变异检查（逐一撤销修复，运行对应测试）：**

| 撤销的修复 | 失败的测试 |
| --- | --- |
| `storePairing()` 不核对目标 | 2 |
| `pairing()` 读回时不核对目标 | 3 |
| 恢复时按记录的当前地址等待 | 0：等价变异。读回时已经核对记录仍是原目标，走到这一行时两个地址必然相同 |
| JS 适配层不核对固定公钥的应答 | 1 |
| 测试替身改回"系统信任优先" | 1 |
| 判断"未结束"时忽略在途查询 | 1 |
| `begin()` 从不排队 | 2 |
| 界面在等待中自行扣住新邀请 | 1 |

**`build.sh` 的回收验证：**

- **方法：** 从 `build.sh` 中用 `sed` 原样提取清理函数、信号处理和冒烟段落，组成测试脚本。所用的基础环境按安装包的方式搭建：带哈希的基础依赖加三个 wheel，均为 `--no-deps`，不运行 setup。脚本作为独立进程组启动，并恢复 SIGINT 的默认处理，与终端前台作业一致；信号发给整个进程组，模拟终端 Ctrl-C 或 CI 取消。
- **结果：**

| 场景 | 退出码 | 用时 | Host 进程 | 工作目录 |
| --- | --- | --- | --- | --- |
| 正常完成 | 0 | 1 s | 已退出 | 已删除 |
| `host stop` 失败 | 1 | 1 s | 已退出 | 已删除 |
| 等待 `host pair` 时 Ctrl-C（INT） | 130 | 0 s | 已退出 | 已删除 |
| 等待 `host pair` 时取消（TERM） | 143 | 1 s | 已退出 | 已删除 |
| 忽略 TERM 的替身 Host 及其子进程，且 `host stop` 失败 | 1 | 10 s | 已退出（升级为 KILL，整个进程组） | 已删除 |

- **对照：** 用 `31e48c7e` 的 `build.sh` 跑同样的前四个场景，四个场景都留下了 Host 进程。正常完成也一样：`host stop` 返回时 Host 还在退出，旧脚本不等它结束。
- **未执行：** 完整安装包构建，原因同上一轮（本机磁盘约剩 3 GB）。

**检查汇总：**

| 类别 | 检查 | 结果 |
| --- | --- | --- |
| 源码检查 | App 类型检查、ESLint | 通过 |
| 源码检查 | `git diff --check`、`check_workspace.py`、`version.py check`、`check_docs.py`（101 个文档，0 个问题）、改动文件的 pre-commit | 通过 |
| 源码检查 | Swift（`PinningTransport.swift` 的信任策略） | 只审阅，**未编译** |
| 替身测试 | App 单元与界面测试（Jest 两个项目） | 272 项通过（上一轮 262 项） |
| 真实 Host（本机进程） | App 集成测试 | 21 项通过 |
| 真实 Host（本机进程） | 基础环境下 `build.sh` 回收逻辑，5 个场景 | 通过，见上表 |
| 构建 | Web 导出 | 通过 |
| 真实平台 | iOS 编译、真机、Keychain、ATS、深链接、前后台 | **未验证**，步骤见 §28.8 |
| 真实平台 | 完整 Linux 安装包构建 | **未执行** |

Host 的 Python 源码本轮没有改动。

### 30.3 App／Host 联合重构计划（供 review，通过后才实施）

**前提：** 仍处于快速迭代阶段，不兼容旧开发版本。App 和 Host 的结构、协议都可以改；同一批里一起改，不保留旧路径和兼容层。

#### 30.3.1 现状中要解决的问题（按代码核对）

1. **服务所有权：**
   - `createAppServices()` 创建注册表、传输、监督和配对服务；`AppServicesProvider` 卸载时只停止监督。
   - 配对服务的计时器和查询、注册表的跨标签页订阅、前后台订阅都没有明确的结束点。
   - 开发时热重载会留下旧实例，它们的计时器继续运行。
2. **原生请求：**
   - 请求 ID 是每个包装实例自己的计数（`exchange-1`、`exchange-2` …），而 Swift 侧按 ID 在模块范围登记和取消。两个包装实例（例如热重载前后）会互相覆盖、互相取消。
   - 每个地址和公钥对应一个 URLSession，只在换公钥时作废，没有所有者负责回收。URLSession 强引用它的 delegate，不作废就不会释放。
3. **配对请求的身份由 Host 生成：**
   - 请求 ID 在 Host 应答里才出现。发出请求后应答丢失，App 就不知道请求 ID，也不能安全地重发。
4. **令牌只交付一次：**
   - Host 在批准后的第一次查询里返回令牌并随即删除（`devices.py` 的 `poll()`）。
   - 这个 HTTP 应答一旦丢失，这次授权就无法恢复。App 只能单方面补救：不中止在途查询、排队新邀请，等等。
5. **身份不可验证：**
   - `host_id` 是 Host 随机生成、公开的标识；指纹取自 TLS 证书。
   - Host 身份、访问地址和 TLS 信任绑在一起：地址一变，就要重新确认身份；TLS 换密钥，就要用户重新确认。
6. **Host 管理各层混在一起：**
   - `service.py`（509 行）同时负责组装、监听、TLS、邀请、运行文件和锁；
   - `server.py` 同时负责路由、鉴权和业务映射；
   - `devices.py` 同时负责配对、设备和持久化。
7. **协议重复定义：**
   - Host 的应答由 `to_dict()` 和处理函数手写；
   - App 在 `src/protocol/v1.ts` 中用 zod 再定义一遍；
   - 两边只靠契约测试对齐。
8. **兼容判断只看 API 编号：**
   - App 只比较 `api === 1`，不核对发布版本；
   - podspec 写死 `1.0.0`；
   - 发布版本相同但协议已变的开发构建无法识别。

#### 30.3.2 App 目录与职责

按已确定的命名，从现有文件迁移如下。只建有内容的目录。

| 新位置 | 职责 | 来自 |
| --- | --- | --- |
| `src/app/` | 路由与页面组合；只从 `services` 的 hook 取服务 | 原 `src/app/` |
| `src/screens/onboarding/` | 首次使用引导 | `features/onboarding/StartScreen.tsx` |
| `src/screens/pairing/`（含 `components/`） | 配对界面，引导、设置和邀请三个入口共用 | `features/pairing/PairingScreen.tsx`（拆出步骤组件） |
| `src/screens/settings/hosts/` | Host 连接状态的展示规则 | `features/hosts/connection-lines.ts` |
| `src/screens/interaction/`、`workbench/` | 实时交互、工作台 | 本次不建，第 6 步起按需添加 |
| `src/components/` | 跨功能共享的界面组件 | `features/common/blocks.tsx` |
| `src/theme/` | 颜色、字体、间距 | 从各处 `StyleSheet` 中的硬编码值提取，按 Figma 变量命名 |
| `src/services/` | 应用运行时与共享服务：`runtime.ts`、`hosts/`（注册表、Host 管理客户端）、`connection/`（监督与状态视图）、`pairing/`、`react.tsx`（Provider 与 hook） | `services/*`、`clients/host-client.ts`、`state/*` |
| `src/protocol/` | 通信契约、类型与校验：生成的管理协议、邀请链接、错误 | `protocol/*`、`clients/invitation.ts`、`clients/secrets.ts`（秘密值类型） |
| `src/platform/` | 存储、网络、前后台、时钟、随机数、加密 | 原 `platform/`，新增 `crypto` |

**层次规则：**

- `screens`、`components` 不能直接导入 `platform` 和服务的构造函数，只能经 `services/react.tsx` 的 hook 取用服务。
- `protocol` 不依赖其他层。
- 用 ESLint 的 `no-restricted-imports` 强制执行这些规则。
- 测试目录与源码目录对应调整。
- 根目录 `AGENTS.md`／`AGENTS-zh.md` 中 App 的路由行同步修改。

#### 30.3.3 服务所有权与生命周期

1. **一个应用运行时**（`src/services/runtime.ts` 中的 `AppRuntime`）：
   - 每个 JS 运行环境只有一个实例，由根布局取得。
   - 所有服务都由它创建，它统一启动和销毁：
     - 启动顺序：平台适配 → 注册表加载 → 连接监督 → 恢复配对；
     - 停止顺序相反。
   - 页面挂载、卸载、切换都不创建也不停止服务。
   - 停止运行时只结束本机的工作，不向 Host 发送任何修改，因此不会停止 Avatar。测试会断言停止过程中只有读请求。
   - 热重载时，`module.hot.dispose` 先停止旧实例，再创建新实例。
2. **作用域：**
   - 每个服务从运行时取得一个子作用域，计时器、订阅和请求的 `AbortController` 都登记在其中。
   - 关闭作用域时一并结束这些资源，并等待它们落定。
   - 服务内部不再各自维护清理列表。
3. **原生传输：**
   - 每个传输实例有一个随机的所有者 ID，请求 ID 为"所有者 ID／序号"，在模块范围内唯一。
   - Swift 侧按所有者登记请求和 URLSession，键为（所有者、地址、公钥）。新增 `close(owner)`：取消该所有者的全部请求，并作废它的所有 URLSession（`invalidateAndCancel`），从而释放 delegate。
   - 运行时停止时调用 `close`；JS 重新加载后，旧所有者的请求和会话也由此回收。
4. **配对不再需要"保护在途查询"：**
   - 配对 v2 的查询应答不携带任何秘密（§30.3.5），停止和取消可以直接中止查询。
   - 第十四轮为单次交付令牌所做的排队和在途保护，届时随旧协议一起删除，排队只保留"新邀请等待当前请求结束"这一条界面规则。

#### 30.3.4 Host 管理分层

目录：`avatar-host/alphaavatar/host/service/management/`。

| 层 | 内容 | 不做的事 |
| --- | --- | --- |
| `service.py`（组装与生命周期） | 按顺序启动：身份 → 存储 → 业务 → 连接设施；停止顺序相反 | 不含业务规则 |
| `domain/`（业务） | `avatars.py`：Avatar 的启停与状态；`pairing.py`：配对码与请求；`devices.py`：设备、凭据哈希、确认、撤销；`operations.py`：长操作；`configs.py` | 不导入 aiohttp，不知道 HTTP |
| `security/`（安全与授权） | `identity.py`：Host 身份密钥、`host_id`、Host 文档签名；`tls.py`：证书、续签、身份签认；`access.py`：主体（本机所有者、设备）、权限范围与各操作的授权策略；`limits.py`：限流 | 不处理路由 |
| `api/`（HTTP 接口） | 路由表；中间件依次处理：协议修订检查 → 认证得到主体 → 限流 → 错误映射；处理函数只做"线上模型 ↔ 业务调用" | 不含业务逻辑 |
| `access/`（连接设施） | `listeners.py`：本机套接字、TCP/TLS、按地址族绑定；`routes.py`：局域网地址发现、路线与邀请生成；`relay.py`：中继隧道（异地接入第一阶段） | 不知道业务 |
| `schemas/`、`enums/` | 内部数据类型；线上模型放在 `schemas/protocol.py`，是协议的维护来源（§30.3.6） | |
| `client.py` | 本机 CLI 客户端 | |

**长操作：**

- Avatar 启停等操作都由客户端先生成操作 ID：`PUT /api/operations/{id}`，相同 ID 和相同内容的重复提交只执行一次，内容不同返回 409。
- 结果未知时按 ID 查询，不重发。
- 进度先用查询获取，以后可以加事件流。
- 交互、工作台或设置页面的切换都不会触发操作。

#### 30.3.5 身份、路线、TLS 信任与配对 v2

**三者分开：**

| 概念 | 定义 | 变化时 |
| --- | --- | --- |
| Host 身份 | Host 首次启动时生成的 P-256 身份密钥（`settings/identity.key`，0600），`host_id` 是公钥 SHA-256 的 base32 前缀，能自行验证；人工核对的指纹也取自身份公钥 | 只在 Host 重置且没有备份 `settings/` 时变化：这时就是另一个 Host，需要重新配对 |
| 路线 | 到达这个 Host 的方式：局域网 URL、中继路由、直连地址；一个 Host 可以有多条 | 随时变化：DHCP 换地址、启用中继。凭据不随路线失效 |
| TLS 信任 | 每条路线的 TLS：Host 自己的证书（原生 App 固定公钥），或 CA 证书（系统信任） | 见下 |

**Host 文档：**

- `GET /api/host` 返回 Host 文档的原始字节和身份签名。签的是原始字节，两边不需要规范化 JSON。
- 文档内容：`host_id`、身份公钥、当前 TLS 公钥（SPKI）及其有效期、路线列表、版本、协议修订、签发时间。

**原生 App 如何验证一条路线：**

1. 身份公钥的哈希等于保存的 `host_id`；
2. 签名有效；
3. 文档中的 SPKI 等于原生传输在握手时报告的 SPKI。

三项都通过，才在这条路线上以该 SPKI 固定公钥并发送凭据。

**Web 如何验证一条路线：**

- 浏览器看不到 SPKI，只能依靠系统 CA 和路线名。
- 另外做一次挑战：App 发送随机数和自己访问的源，Host 只对属于自己路线的源签名。这样可以防止第三方转发冒充，但**防不住**能为该路线名取得 CA 证书的一方（中继的 DNS 运营方，或误签发的 CA），见 §30.4.3。

**各类变化的处理：**

| 变化 | 处理 |
| --- | --- |
| 地址变化（局域网） | 这条路线连不上时改用其他路线（中继）。从已验证的 Host 文档取得新的局域网地址，更新路线，不需要重新配对。没有中继时，用户重新扫码或输入地址，只要身份验证通过就沿用原凭据。以后可选 Bonjour 发现（`_alphaavatar._tcp`，TXT 中带 `host_id`） |
| 证书续签（同一公钥） | SPKI 不变，无需任何处理 |
| TLS 换密钥 | 新的 SPKI 由身份密钥签认。原生 App 先以"观察"方式连接：握手时接受证书但只读取 SPKI，只发送不带凭据的 `GET /api/host`。验证签认后更新固定的公钥，用户无需操作。未经签认的新公钥一律拒绝 |
| 身份密钥变化 | 视为另一个 Host：App 提示"这不是原来的 Host"，需要重新配对 |

**配对 v2：**

1. **请求发出前：**
   - App 生成请求 ID（128 位随机数）和设备凭据（256 位随机秘密）。
   - 把这两项，连同目标（身份公钥、路线、TLS 信任）、配对码、设备名、权限范围、保存方式和到期时间，在存储锁内写入秘密存储。
   - 写入成功才发出请求。
2. **提交：**
   - `PUT /api/pairing/requests/{request_id}`，请求体为 `{code, device_name, scopes, credential_sha256}`。
   - 相同 ID、相同内容的重复提交返回同一请求；内容不同返回 409。
   - 结果未知时，原样重发到**同一目标**，不会产生两个请求。
3. **等待：**
   - `GET /api/pairing/requests/{id}` 只返回状态和 `device_id`，**不含任何秘密**；应答丢失只需再查一次。
4. **批准：**
   - Host 登记设备，只保存 `credential_sha256`。设备从发出请求起就持有凭据，批准只是让它生效。
   - 整个流程中没有"交付令牌"这一步，也就不存在交付丢失。
5. **确认：**
   - App 用凭据调用 `POST /api/devices/self/confirm`（幂等），Host 把设备标记为已确认、请求标记为完成；App 同时把配对资料转为凭据。
   - 已批准但未确认的设备，在 Host 的设备列表中标为"未确认"，可以撤销。
6. **恢复：**
   - 按保存的阶段继续：未发出或结果未知 → 重发同一 PUT；等待中 → 查询；已批准 → 确认。
   - Host 重启后请求在内存中消失：查询返回 `not_found` 时直接尝试确认，凭据有效就说明已经批准；无效则提示重新配对。
7. **取消：**
   - 未批准时：`DELETE /api/pairing/requests/{id}`；
   - 已批准未确认时：用凭据调用 `DELETE /api/devices/self`，撤销自己；
   - 本机资料随之删除。
8. **凭据只发往已验证的目标：** 注册表按身份（`host_id` 加身份公钥）组织记录，凭据与身份绑定，不再与地址绑定。这样，第十三、十四轮按地址逐处核对目标的做法，被"每条连接先验证身份"统一取代。

**邀请 v2：**

```
alphaavatar://pair?v=2&ik=<身份公钥>&code&expires&r=<路线1>[&r=<路线2>][&spki=<TLS 公钥>]
```

- 不再单独携带 `host` 参数，`host_id` 由 `ik` 算出；
- `spki` 让首次连接可以直接固定公钥；
- 不携带凭据。

**以后可选：** 设备使用非对称密钥（iOS 安全隔区、WebCrypto 不可导出密钥），每次请求签名，Host 只保存公钥。安全性更高，但要求每个请求签名，并需要新的原生代码。建议在 v2 稳定之后再评估。

#### 30.3.6 协议的维护来源

- **来源：** Host 的线上模型（`management/schemas/protocol.py`，pydantic）是唯一来源，也负责请求校验，取代各处理函数中的手写校验。
- **导出：** `scripts/protocol/export.py` 生成 `protocol/management.schema.json`（JSON Schema，放在仓库根目录，纳入版本库）。
- **App 侧：** 仓库内的小型生成器 `avatar-app/scripts/protocol.mjs` 读取这个文件，生成 `src/protocol/generated.ts`（zod 校验与类型，纳入版本库）。生成器只覆盖用到的子集：对象、枚举、字符串格式、数组、可空值、带判别字段的联合，不增加依赖。
- **协议修订：** 规范化 schema 的 SHA-256 前 16 位十六进制数。导出时把它写进 schema 文件，并为两边各生成一个常量。
- **CI 检查：** `--check` 模式重新导出、重新生成并比较，任何一处过期都失败。现有的契约测试（记录真实 Host 的应答）保留。

#### 30.3.7 统一版本策略

| 标识 | 来源 | 职责 |
| --- | --- | --- |
| 发布版本 | 根目录 `VERSION` | 所有发布组件相同：Python 包、Linux 包、App（`package.json` → Expo `version` → iOS `CFBundleShortVersionString`）。podspec 在 `pod install` 时从 `avatar-app/package.json` 读取，不再写死；`version.py check` 检查 podspec 没有字面版本号 |
| 协议修订 | 管理协议 schema 的哈希 | 判断双方能否通信。它能识别"发布版本相同、协议已变"的开发构建 |
| 构建标识 | Linux 包已有的构建 ID；App 构建时由 `ALPHAAVATAR_BUILD_ID` 注入（git 描述加 CI 编号）；iOS `CFBundleVersion` 用单调递增的 CI 编号 | 只用于诊断和"关于"页面，从不参与兼容判断。不要求 App 与 Host 的 Git SHA 相同 |

**兼容判断（双方都执行）：**

1. **稳定的版本接口：** `GET /hello` 永不改变结构，不需要认证，只返回 `{product, version, protocol, build}`。旧 App 读新 Host、新 App 读旧 Host 都能读懂。其余接口放在 `/api/` 下，不再使用 `/v1` 前缀：精确比较协议修订之后，路径中的编号已经没有用。
2. **App 连接前先读 `/hello`：**
   - 版本不同：Host 较旧时提示"请把 Host 升级到 X"；App 较旧时提示"请把 App 升级到 X"；
   - 版本相同但协议修订不同：提示"开发构建不一致：App 与 Host 的协议修订不同，请用同一提交重新构建"；
   - 两项都相同才继续。不提供兼容适配层。
3. **Host 也拒绝不一致的客户端：** 每个 `/api/` 请求都带 `AlphaAvatar-Protocol` 头，不一致返回 426，附双方的版本和协议修订，防止旧 App 以不同的语义执行修改。本机 CLI 与 Host 出自同一个包，修订总是一致。
4. `alphaavatar --version` 仍然只输出一行（`upgrade` 要比较它）。构建标识在 `host status` 和 `/hello` 中显示。

#### 30.3.8 分批实施（每批完成后停下 review，由你提交）

| 批次 | 内容 | 协议变化 | 主要验证 |
| --- | --- | --- | --- |
| R1 | App 目录调整与 `theme/` 提取，导入规则，同步 AGENTS 两份文件 | 无 | 全部现有测试；ESLint 层次规则；Web 构建 |
| R2 | App 运行时与作用域；原生请求 ID 和 URLSession 归所有者；`close(owner)`；热重载回收 | 无（App 与原生模块之间） | 启动、停止、重复启停不留下计时器、订阅和请求；两个包装实例互不取消；停止时不发出修改 |
| R3 | Host 管理分层（`domain`／`security`／`api`／`access`），行为不变 | 无 | Host 全部测试；App 集成测试 |
| R4 | 线上模型、导出、TS 生成器、协议修订；`/hello`、`/api/`、426；App 的升级提示；版本同步覆盖 podspec 与构建标识 | **有**，App 与 Host 同批 | 生成检查；各种版本组合的提示；真实 Host 集成测试 |
| R5 | Host 身份密钥与 Host 文档；配对 v2（客户端请求 ID、设备自生成凭据、确认、撤销自己）；邀请 v2；注册表按身份组织；删除单次交付与按地址绑定的旧路径 | **有** | 应答丢失、重复提交、重启、Host 重启、取消各阶段；身份不符的目标收不到任何秘密；TLS 换密钥自动跟随；变异检查 |
| R6 | 多路线：快速探测、回退、网络切换（§30.4.4）；先支持局域网与手动路线，为中继预留 | 无（用 R5 的路线字段） | 局域网不可达时不等完整超时；修改请求只走一条路线 |

- **第 6 步的时机：** 建议在 R5 之后开始，由你决定。
- **异地接入：** 第一阶段在 R6 之后，并且要等运营方确定（§30.4）。

#### 30.3.9 需要你决定

1. **设备凭据：** 现在采用设备自生成的对称凭据（推荐），非对称设备密钥以后再评估。
2. **身份密钥算法：** P-256 ECDSA（推荐：Web 用 WebCrypto，iOS 用 CryptoKit 经原生模块验证，不增加 JS 依赖），或 Ed25519（需要 `@noble/curves` 或原生实现）。
3. **协议来源：** pydantic 加仓库内生成器（推荐），或中立的 schema 语言（TypeSpec／OpenAPI）加外部生成器。
4. **接口路径：** 稳定的 `/hello` 加不带版本号的 `/api/`（推荐）。
5. **已批准未确认的设备：** 只标示，不自动过期（推荐）；或者设一个确认期限。

### 30.4 异地接入方案细化（供 review；本轮不部署，不开通任何网络入口）

**目标流程不变：** 启用远程访问 → 扫码或打开邀请 → 批准 → 之后自动重连。普通用户不安装 VPN，也不配置 SSH、路由器、DNS 或证书。

#### 30.4.1 默认中继与自托管

- **默认服务：** 由项目运营的公共中继，Host 默认设置 `management.remote.relay` 指向它。普通用户只需打开开关（`alphaavatar host remote enable`，桌面外壳中是一个开关），不需要其他配置。
- **自托管：**
  - 使用同一个程序（容器或单个可执行文件），在 Host 设置中改为自己的地址；
  - 邀请和 Host 文档都携带路线，App 不需要任何设置。
- **路由名：** `<host_id>.<中继域名>`。
  - 中继只接受持有该身份密钥的 Host 注册（对中继的随机数签名），路由无法被他人抢注。
  - 路由名不再追求不可猜测：除 `/hello` 和配对接口外，所有接口都需要凭据；这两个接口有限流和配对码保护。
- **域名建议：** 用一个独立的可注册域名，不用项目主站的子域名，以隔离主站的 Cookie 和声誉。第二阶段还需要把它加入公共后缀列表（见 §30.4.3）。
- **待确认（本轮不定）：** 运营方、域名和基础设施的部署。

#### 30.4.2 组成与职责

| 组成 | 职责 |
| --- | --- |
| 中继控制通道 | Host 主动以 TLS 连接中继（`relay.<域名>:443`，中继自己的 CA 证书），用身份密钥认证，注册路由，并保持连接，断线自动重连 |
| 中继数据通道 | 在 443 端口读取 TLS ClientHello 中的 SNI，按路由名把原始字节放进对应 Host 控制连接上的一个流（HTTP/2 或 WebSocket 多路复用）。每个流前加 PROXY protocol v2 头，Host 由此知道客户端 IP，用于限流。**不终止 TLS** |
| Host `access/relay.py` | 维护隧道；收到的流交给同一个 TLS 监听器，与局域网连接走同一条处理路径 |
| 管理中继 vs 实时媒体 | 中继**只承载管理接口**（流量小，对延迟不敏感）。实时媒体走 RTC 后端（LiveKit，WebRTC 自带 TURN），从不经过管理中继。App 分别显示"管理可达"和"媒体可达"，一方可用不代表另一方可用。以后设备内的 runtime 在本机通信，也不经过中继 |

#### 30.4.3 原生与 Web 的不同保证

| | 原生 App（iOS） | Web |
| --- | --- | --- |
| 第一阶段（Host 自己的证书） | 按 Host 文档签认的 SPKI 固定公钥。中继和 DNS 运营方都**无法**冒充 Host，只能拒绝服务 | 不可用：浏览器不信任 Host 自己的证书 |
| 第二阶段（ACME，CA 证书） | 仍固定同一把公钥（ACME 证书用同一把密钥），保证不变 | 依赖系统 CA 加挑战签名。能为路线名取得 CA 证书的一方（中继的 DNS 运营方、误签发的 CA）可以发起中间人攻击，所以 **Web 远程使用需要信任中继运营方**。缓解办法：自托管中继；Host 监控证书透明日志，发现不是自己申请的证书就告警 |

**iOS ATS：** 第一阶段在公网名称上使用自签名证书加自定义信任判断，ATS 是否放行需要真机确认；第二阶段改用 CA 证书后，这个问题不再存在。

#### 30.4.4 路线探测、快速回退与网络切换

- **探测：** 启动、回到前台或网络变化时，先查看当前网络：
  - iOS 用 NWPathMonitor，Web 用 `online` 事件。
  - 没有 Wi‑Fi 或有线网络时，**不尝试局域网路线**。
  - 有 Wi‑Fi 时，局域网路线先开始探测（不带凭据的 `/hello`，超时 1.5 秒），中继路线晚 250 毫秒开始，两者并行，采用最先通过身份验证的一条。
  - 每种网络记住上一次成功的路线，下次优先使用。
- **户外：** 蜂窝网络下直接使用中继，不必等局域网超时。在 Wi‑Fi 下但 Host 不在这个局域网时，最多多等 250 毫秒。
- **网络切换：** 取消旧路线上的读请求，重新探测，然后继续轮询。
- **修改请求不重复发送：**
  - 每个修改只在一条路线上发送一次，并带有操作 ID（§30.3.4）。
  - 结果未知时**不改走另一条路线重发**，而是在当前可用的路线上按 ID 查询结果。
  - Host 侧的幂等性兜底：同一 ID 即使到达两次，也只执行一次。
  - 只有读请求可以换路线重试。

#### 30.4.5 证书自动签发、限流、依赖与成本

**证书（第二阶段）：**

- 中继为它的域名提供 DNS 服务（或者把 `_acme-challenge` 委托给它）。Host 经控制通道设置自己路由名下的 TXT 记录，然后用 ACME DNS-01 申请证书。私钥始终只在 Host 上。
- **约束：** Let's Encrypt 对每个注册域名每周最多签发 50 张新证书，所有 Host 共用同一个中继域名，很快就会达到上限。这个问题必须在第二阶段之前解决：
  - 把中继域名加入公共后缀列表，此后每个 `<host_id>.<域名>` 各自计数。审核需要数周或更久，需要尽早提交。
  - 或者改用支持 EAB 的 CA（ZeroSSL、Google Trust Services），并申请提高额度。

**限流：**

| 位置 | 限制 |
| --- | --- |
| 中继 | 每个来源 IP 的新连接速率；每条路由的并发流数和带宽（管理流量很小，可以设得较低）；按来源 IP 限制注册速率；无效 SNI 直接断开 |
| Host | 未认证的请求按客户端 IP（来自 PROXY 头）限流；配对码输错 10 次作废（已有）；配对请求按来源限流 |

**依赖：**

| 组件 | 依赖 |
| --- | --- |
| 中继 | 新增的独立组件。用 Python（asyncio）可以与现有技术栈一致；用 Go 可以得到单一静态程序。待选 |
| Host 隧道客户端 | 用现有的 aiohttp 即可 |
| ACME | `acme`／`josepy`，或者基于现有的 `cryptography` 自己实现最小的 RFC 8555 DNS-01 流程。待选 |
| App | 无新增依赖 |

**运营成本（估算，未经实测）：**

- 早期一台 2 vCPU／2 GB 的小型云主机，每月约 10–20 美元。一万条空闲隧道约占 0.5 GB 内存。
- 管理流量：每个活跃 App 每 5–30 秒约 1 KB，一千个活跃用户每月不到 10 GB。
- 域名每年约 10–20 美元。
- 以后需要双地域加 DNS 故障切换，成本相应增加。

#### 30.4.6 验收条件（实现之后执行）

1. 普通用户只靠"开关 → 扫码 → 批准"完成配对，全程不出现 VPN、SSH、路由器、DNS 或证书相关的步骤。
2. 蜂窝网络下，从打开 App 到连接可用：中继正常时 p95 不超过 3 秒。
3. 从 Wi‑Fi 切到蜂窝网络，重新可用的时间 p95 不超过 5 秒；切换期间发出的修改请求，在 Host 侧都只执行一次。
4. 中继重启后，所有 Host 在 30 秒内重新注册。
5. 在中继上抓包，只能看到 TLS 和 SNI，看不到任何明文管理数据和凭据。
6. 用另一把 CA 有效的公钥冒充（原生 App）：在握手时拒绝，任何秘密都不发出。
7. 限流生效：超出配对和未认证请求的阈值时返回 429，正常用户不受影响。
8. 自托管中继只需改一个设置就能使用，App 端无需任何设置。

#### 30.4.7 分期

1. **中继与 TLS 透传、远程访问开关、App 多路线：** 原生 App 在蜂窝网络下可以使用。
2. **ACME 证书：** Web 也可以远程使用。前提是公共后缀列表或 CA 额度问题已经解决。
3. **直连优化：** UPnP-IGD、NAT-PMP、PCP 和 IPv6，由中继从外部回连确认可达后才加入路线。

**本轮不部署**任何服务，也不开通任何网络入口。

### 30.5 现行决定

- **配对目标：**
  - 在实施 R5 之前，配对请求的目标（地址、Host 身份、固定公钥）贯穿请求、持久化和恢复，在存储锁内核对；
  - 记录已不是原目标时，配对资料作废，不重新解释为当前地址的。
- **原生信任策略：** 带固定公钥的请求只按公钥信任，系统信任不能替代；不带固定公钥的请求按系统信任。
- **新邀请：** 由配对服务判断旧流程是否结束；未结束时排队，只保留最新的一个。
- **冒烟检查：** `build.sh` 持有冒烟检查启动的 Host，并负责回收。
- **重构计划：** §30.3 和 §30.4 是计划与方案，**尚未生效**，review 通过后按 R1–R6 实施。
- **私人网络：** 仍不作为异地接入方案。

### 30.6 剩余限制

- **iOS：** Swift 的信任策略修改只做了源码审阅，没有编译，也没有在真机运行。§28.8 所列各项仍未验证。
- **完整安装包构建：** 没有执行。
- **IPv6 和浏览器：** 与 §29.5 相同，尚未验证。
- **排队规则：** 第十四轮的新邀请排队，与"在途查询可能携带令牌"的保护，都是为单次交付令牌这一协议所做的。按计划，R5 会用不含秘密的查询取代这个协议。

## 31. 第十五轮：配对目标的 P1、计划修订与 R1（2026-12-01）

- **基线：** `b0508f19`（与远端 `dev/v0.7.0` 相同；Quality、Linux package、Docs site 均已通过）。改动留在工作区，没有暂存、提交、推送或部署。
- **本轮内容：**
  - 修复 review 指出的 P1（§31.1）；
  - 按 review 修订计划（§31.2）：本节是现行版本，取代 §30.3、§30.4 中的对应内容；
  - 完成 R1（§31.3）。
- **范围：** 本轮在 R1 后停下等待 review，没有开始 R2，也没有进入第 6 步。

### 31.1 P1：发出配对请求前，目标可能从 A 换成 B

**原因：**

- `#entry()` 用两次存储操作分别保存传输信任和确认身份，之后 `request()` 用第二次操作返回的记录地址发请求。
- 两次操作之间，另一个标签页可以修改这条记录的地址。结果是：A 的身份被记到 B 的地址上，配对码和新的设备密钥发往 B。
- 后面的 `storePairing()` 校验此时已经太晚。

**修复：**

| 位置 | 改动 |
| --- | --- |
| `HostRegistry.confirmTarget()`（新） | 一次检查的结果——检查去过的地址、在那里应答的 Host 身份、那次连接的信任方式——在存储锁内**一次写入**，写到存储中**此刻**位于该地址的记录上；该地址没有记录就新建一条。已经改指别处的记录不会写入任何检查结果。网络请求不在锁内进行 |
| 删除 `setTransportTrust()`、`confirmIdentity()` | 生产代码中只有配对调用它们，现在都由 `confirmTarget()` 取代。按"生产代码不保留只有测试走的路径"，36 处测试调用一并迁移 |
| `PairingService.request()` | 请求发往**检查过的地址**（`found.target.address`），不再读取记录中可能已经变化的地址 |
| 明文 HTTP 的信任 | 收紧为：明文 HTTP 只能是本机回环，并且只能记为 `loopback`；HTTPS 只能记为 `system` 或 `pinned`。原来的测试用"非本机明文 HTTP 地址上已确认身份"的记录作为前提，这种状态配对流程产生不了；现在改为先在本机配对、再修改地址，用真实可达的方式构造同样的状态 |

连接监督只读取身份和信任，不写入，所以没有同类问题。

**新增测试：**

- **配对：** 检查 A 之后，另一个标签页把已保存的记录改指 B，然后发出请求。结果：带配对资料的 POST 只发往 A，B 没有收到任何请求；检查结果记在 A 地址上的一条新记录里，改指 B 的那条记录没有身份，也没有信任。
- **配对：** 在检查结果写入期间（扣住那次写入），另一个标签页修改地址（它等待存储锁）。结果：请求仍只发往 A；记录先写入 A，再移到 B，身份显示为"在别处确认"，B 没有被确认。
- **注册表：** 检查结果只写一次存储；已经改指别处的记录不受影响。
- **注册表：** 明文 HTTP 的信任规则。

**变异检查：**

| 撤销的修复 | 失败的测试 |
| --- | --- |
| 地址上没有记录时，改用另一条记录 | 6 |
| 明文 HTTP 恢复为可记作非 `loopback` 的旧规则 | 1 |
| 请求改为重新读取记录中的地址 | 0：等价变异。在锁内的那一次写入之后，到发出请求之间没有任何等待，此时读到的仍是检查过的地址 |

### 31.2 计划修订（现行版本，取代 §30.3、§30.4 中的对应内容）

#### 31.2.1 按 review 补齐的约束

1. **协议修订**覆盖完整的接口契约，而不只是数据模型的 Schema：
   - 每个操作的方法、路径、主体与权限范围、请求与应答模型、错误、幂等性、取消语义，都在导出的契约中；
   - 结构上表达不出的行为变化，由 `schemas/protocol.py` 中人工维护的语义修订号表示，改变业务语义时必须递增，review 时核对；
   - 协议修订 = 规范化后的完整契约（包含语义修订号）的哈希；
   - 生成器遇到不支持的写法时直接报错，不能静默遗漏。
2. **双向版本检查：**
   - 每个 `/api/` 请求都同时携带 `AlphaAvatar-Version` 和 `AlphaAvatar-Protocol`；Host 两项都检查，任一不一致就返回 426，并附上双方的发布版本和协议修订。
   - 本机 CLI 经本机套接字调用时也携带这两项。CLI 已升级、仍在运行的 Host 进程是旧版本时，CLI 会明确提示重启 Host。
3. **身份发现的顺序**（以下各步都是公开接口，不携带任何秘密）：
   1. `GET /hello`：最小的引导契约，返回发布版本、协议修订和构建标识。两项一致才继续。
   2. `GET /api/host/identity`：公开的已签名 Host 文档。
   3. 验证身份：原生 App 用文档签认的 SPKI 与握手时得到的 SPKI 对照；Web 用 `POST /api/host/challenge`（公开接口）。
   4. 然后才开始配对，或者发出带凭据的请求。

   **公开接口只有：** `/hello`、身份文档、挑战，以及配对的提交、查询和撤回。其中查询和撤回需要出示凭据（见 §31.2.2）。其余接口都需要已批准的设备凭据。读取身份文档不需要凭据，因此不存在循环依赖。
4. **Host 文档的时效：**
   - **字段：** `sequence`（每个 Host 单调递增，TLS 密钥或路线有任何变化都递增）、`issued_at`、`expires_at`（24 小时；Host 每 12 小时或内容变化时重新签发）。
   - **App 的检查：** 过期的文档拒绝（允许 5 分钟的时钟偏差；设备时钟明显不准时提示用户）。`sequence` 低于该 Host 已见过的最大值，视为旧文档回放，拒绝。
   - **固定的公钥：** 只取最新有效文档中列出的 SPKI。新文档去掉某个 SPKI 时，立即删除这个固定公钥，不再接受出示它的连接。
   - **旧 TLS 密钥泄露：** 持有旧 TLS 密钥但没有身份密钥的一方，只能出示旧文档；这份文档对已见过更新序号的 App 无效，对其他 App 也只在过期前有效。因此泄露的影响以文档有效期为上限。**（这个结论过强，已由 §32.3 收窄。）**
   - **身份密钥泄露：** 同一身份内无法轮换身份密钥，只能重置 Host，生成新身份，各设备重新配对。文档中写明这一点。
5. **"观察"连接严格限定于身份发现：**
   - 只允许 `GET /hello` 和 `GET /api/host/identity` 使用观察方式。Swift 侧强制执行：只允许 GET、只允许这两个路径、没有请求体、不带 `Authorization` 和 Cookie、不跟随重定向，并且使用单独的临时 URLSession，用完即作废。
   - JS 侧的 `ObserveRequest` 类型根本没有请求头和请求体字段。
   - 观察结果只用于验证文档，任何其他请求都不能复用这种宽松的连接。
6. **写入已有批次的验收条件（不新增批次）：**
   - **R2：**
     - JS 整体重载或崩溃时，不能只靠 JS 调用 `close(owner)`，原生模块也要自己回收旧所有者。具体做法：Expo 模块在应用上下文销毁时（`OnDestroy`，重载时触发）取消所有任务、作废所有 URLSession；新的 JS 运行环境登记所有者时，旧运行环境的所有者一并回收。进程崩溃时由系统回收。
     - 真机验收：在有请求进行时重载，旧任务都被取消，会话都被作废。
   - **R5：**
     - Host 上的配对请求状态在同一把锁内转移：pending → approved、rejected、withdrawn 或 expired 之一，第一个到达的终态生效，之后不再改变。批准之后再撤回，返回 409 `already_approved`，App 随即用凭据撤销自己（`DELETE /api/devices/self`）。
     - App 保留恢复资料（请求 ID、凭据、目标、"正在离开"阶段），直到 Host 确认撤销（200，或者 404/410 表示已经不存在）。撤销结果未知时保留资料并重试，绝不先删除本地凭据。
   - **长操作：**
     - 幂等记录的键是"主体（设备 ID 或本机所有者）+ 操作 ID"，并绑定内容的哈希（类型加规范化的参数）。同一个键、不同的内容，返回 409。
     - 记录持久保存在 `settings/` 中，终态之后保留 7 天，每个主体至少保留最近 1000 条（具体数值在 R3 中确定）。
     - Host 停止时仍在执行的操作，下次启动时记为 `interrupted`，表示可能只完成了一部分。
     - 查询返回 `not_found` 只表示"这个 Host 没有这条记录"（从未收到，或已超过保留期限），**不能**解释为"从未执行"。App 此时读取当前状态（例如 Avatar 是否在运行），并告诉用户结果未知。

#### 31.2.2 六个决定（采纳 review 的建议，现行）

| 决定 | 内容 |
| --- | --- |
| 设备凭据 | 每个 Host 一个独立的 256 位随机 bearer 凭据：App 先保存再发送，Host 只保存它的 SHA-256。待批准请求的查询和撤回，用同一凭据证明持有（`Authorization: Bearer`）。凭据只发往已验证的目标（原生 App：已签认并固定的 SPKI；Web：CA 证书加挑战签名）。批准之前，它只能操作自己的这个请求 |
| Host 身份算法 | P-256。公钥用 SPKI DER 编码（base64url，无填充）。`host_id` 是 SPKI DER 的 SHA-256 前 20 字节的 base32（小写，无填充，32 个字符）。签名是 ECDSA P-256 / SHA-256 的 IEEE P1363 原始格式（r‖s，64 字节，base64url）：WebCrypto 原生支持，CryptoKit 用 `rawRepresentation`，Python 由 DER 格式转换。签名针对文档的原始字节。**互通测试：** Python 生成固定向量，由 Jest（Node 中的 WebCrypto）和 Swift XCTest（需要在 Mac 上运行）验证；另有反例：错误的公钥、翻转一位、DER 编码的签名，都必须被拒绝 |
| 协议来源 | 以 Pydantic 模型为来源，同时导出完整的操作契约；生成器遇到不支持的写法时报错 |
| 接口路径 | `/hello` 加 `/api/`。`/hello` 是最小的稳定引导契约，不承诺"永不改变"；万一改变，旧客户端显示通用的"版本不兼容"提示 |
| 已批准未确认的设备 | 只标示，不自动过期。批准是授权决定；确认只记录客户端已完成接续。撤销路径必须可靠（见 R5 的验收条件） |
| 中继运营 | 默认使用项目运营的服务，可选自托管。具体运营方、域名和部署另行确认 |

#### 31.2.3 异地接入方案的三处更正

- **证书额度：**
  - Let's Encrypt 默认每个注册域名每 7 天最多签发 50 张新证书，续签另有豁免规则，并且可以申请提高额度。
  - 做法：按预计每周新增的 Host 数设计，提前申请提额。
  - 公共后缀列表只按多租户域名隔离的需要评估（Cookie 与站点隔离），不作为扩容手段；小型或实验性项目可能被拒绝。
  - 这一条取代 §30.4.5 中"必须先加入公共后缀列表或改用其他 CA"的说法。
- **网络类型：**
  - Web 的 `online` 事件只表示是否在线，判断不了 Wi‑Fi 还是蜂窝网络；获取网络类型的 API 也不普遍可用。
  - 网络类型未知时，对所有路线做有时间限制的并行探测：局域网最多 1.5 秒，中继在 250 毫秒后开始；如果局域网路线刚在当前网络上失败过，中继立即开始。不能把"未知"当作"没有局域网"。
  - 原生 App 可以从 NWPathMonitor 得到网络类型，但类型未知时同样按上述规则处理。
  - 另外，从公网来源的 Web 页面访问局域网地址，可能触发浏览器的本地网络访问许可。这一项放进浏览器验收。
- **流量估算：**
  - 计算：一个持续活跃的客户端每 5–30 秒约 1 KB，30 天为 2,592,000 秒 ÷ (5–30 秒) ≈ 86,400–518,400 KB，约 86–518 MB。1,000 个持续活跃的客户端约为 **86–518 GB／月**，还不包括 TLS／TCP 开销和其他请求。
  - 如果假设只在前台使用时查询、每天约 1 小时，则约为 3.6–21.6 GB／月。
  - 以后改为通过隧道推送事件而不是轮询，可以进一步降低流量。
  - 这一条取代 §30.4.5 中"每月不到 10 GB"的说法。

默认项目中继、可选自托管、普通用户无需 VPN 或路由器配置这几点保持不变。

### 31.3 R1：App 目录调整（无行为变化）

**迁移：**

| 原位置 | 新位置 |
| --- | --- |
| `features/onboarding/StartScreen.tsx` | `screens/onboarding/StartScreen.tsx`：版本号改为由路由传入，页面不再直接读取平台信息 |
| `features/pairing/PairingScreen.tsx` | `screens/pairing/PairingScreen.tsx`；地址与邀请的输入表单拆到 `screens/pairing/components/PairingEntry.tsx` |
| `features/common/blocks.tsx`、`features/hosts/connection-lines.ts` | `components/`（引导页现在使用，以后的设置页也会用到） |
| 各处 `StyleSheet` 中的硬编码值 | `theme/index.ts`：颜色、字号、强弱（透明度）、间距、圆角、尺寸，按用途命名，取值不变 |
| `clients/host-client.ts` | `services/hosts/host-client.ts`；其中的地址校验（`normalizeHostAddress`、`HostAddressError`）移到 `protocol/address.ts` |
| `clients/invitation.ts`、`clients/secrets.ts` | `protocol/`；`clients/index.ts` 删除，改由 `protocol/index.ts` 统一导出 |
| `services/host-registry.ts`、`create-host-registry.ts` | `services/hosts/` |
| `services/connection-supervisor.ts`、`connection-view.ts` | `services/connection/`；`state/connection.ts` 中的 `connectionState` 并入 `connection-view.ts` |
| `services/pairing.ts` | `services/pairing/pairing.ts` |
| `state/services.tsx`，以及 `state/connection.ts`、`state/hosts.ts` 中的 hook | `services/react.tsx`：Provider、`useServices`、`useConnection`、`useHostRegistry`、`usePairing` |
| `state/hosts.ts` 中的 `hostViews` | `services/hosts/host-views.ts` |
| `tests/ui/` | `tests/screens/` |

**相关调整：**

- **组装移到根布局：**
  - 现状：`services/react.tsx` 原来为提供默认工厂导入了 `app-services`，任何地方只要引用一个 hook，就会连带加载存储模块。迁移后的第一次测试就因此失败。
  - 改动：现在 `AppServicesProvider` 接收组装好的服务，由 `app/_layout.tsx` 传入 `createAppServices`。R2 会在这里换成应用运行时。
- **首页路由：** 原来直接调用 `useSyncExternalStore`，改用 `useHostRegistry`。
- **导入规则：** 分层导入规则写在 `eslint.config.js`，规则说明见 App README。用四个临时违规文件验证过：
  - 页面直接导入平台层、导入服务模块的值，都报错；
  - 页面从服务模块导入类型、使用 `services/react`，都放行；
  - 共享组件导入页面，报错；
  - 协议导入服务，报错；
  - 服务导入视觉规范或页面，报错。

  其中有一处规则写法起初把 `services/react` 也拦了下来：gitignore 风格的规则排除父目录之后，例外无法放行其下的文件。已改为只匹配 `services` 下的条目。
- **文档：** 更新了中英 App README 的目录说明，并新增分层规则说明；更新了 `AGENTS.md`、`AGENTS-zh.md` 中 App 的路由行，以及 `jest.config.js` 的注释。
- **Figma 对齐：** `theme/` 暂未与 Figma 变量对齐。读取变量的工具只接受选中的图层，读不了整页。R1 不改变任何视觉效果，对齐放到按 Figma 实现界面的第 6 步起。
- **Git 显示：** 移动都用普通的 `mv` 完成，没有使用 `git mv`。因此 Git 会把它们显示为删除加新增，`git add -A` 之后会识别为重命名。

**发现但没有改动：** `services/hosts/host-views.ts`（`hostViews`、取值只有 `unknown` 的 `LinkState`）只有测试使用，注释还停留在"连接监督是第 4 步"。建议在设置页的 Host 列表接入时替换或删除。按约定先报告，本批不处理。

### 31.4 验证

| 类别 | 检查 | 结果 |
| --- | --- | --- |
| 源码检查 | App 类型检查、ESLint（含分层规则）、`expo install --check` | 通过 |
| 替身测试 | App 单元与页面测试 | 275 项通过（上一轮 272 项；修复 P1 新增 3 项，R1 没有删除任何测试） |
| 真实 Host（本机进程） | App 集成测试 | 21 项通过 |
| 构建 | Web 导出 | 通过 |
| 源码检查 | `git diff --check`、`check_docs.py`（101 个文档，0 个问题）、`version.py check`、`check_workspace.py`、改动文件的 pre-commit | 通过 |
| 构建 | 文档站（固定快照，App README 已发布） | 74 项通过，检查 786 个地址 |
| 真实平台 | iOS 编译与真机 | **未验证**。R1 没有改动原生代码；Swift 仍未编译、未在真机运行 |

Host 的 Python 源码本轮没有改动。

### 31.5 下一步

- R1 review 通过后开始 R2：应用运行时与作用域、原生请求 ID 与 URLSession 归所有者，以及原生模块自行回收（§31.2.1 第 6 项）。
- 每批完成后停下 review，不直接进入第 6 步。

## 32. 第十六轮：R1 review 的两处 P2 与一处保证的收窄（2026-12-01）

- **基线：** `4b1035e8`（与远端 `dev/v0.7.0` 相同，工作区干净）。
- **CI：** review 时 Docs site 已通过，Quality 仍在运行。
- **本轮：** 修复两处 P2，收窄 §31.2.1 中一句过强的保证。没有开始 R2，等 CI 通过和 review 之后再开始。改动留在工作区。

### 32.1 P2：迟到的配对确认重新创建已忘记的 Host

**原因：**

- 第十五轮的 `confirmTarget()` 在地址上找不到记录时，无条件新建一条。
- 时序：A 的检查完成，开始请求；另一个标签页先取得存储锁，忘记 A；等待中的确认随后拿到锁，发现地址上没有记录，于是用新 ID 把 A 加了回来，配对请求照常发出。
- 删除标记是按旧 ID 保存的，新 ID 绕过了它。

**修复：**

| 位置 | 改动 |
| --- | --- |
| `ConfirmedTarget.record`（必填） | 检查是针对哪条已保存记录做的：检查开始时位于该地址的记录 ID；没有就是 `null` |
| `confirmTarget()` | 针对某条记录的检查，只在存储中仍有这条记录、且它仍在该地址时写入：已被忘记，报 `forgotten`；不存在，报 `not_found`；已改指别处，报 `target_changed`。**都不会转成新建。** 只有不针对任何记录的检查，才写到该地址当前的记录上，或新建一条 |
| `PairingService` | 检查开始时，从注册表记下该地址上的记录 ID，确认时带上。确认因上述三种原因失败时，流程结束，显示"未发出请求：保存的 Host 已被忘记或改变"（新原因 `saved_changed`），什么都不发送 |
| 用户明确重新检查 | 用户在这个页面上点"再次检查"，或者重新打开邀请，都是一次新的检查。这次检查不针对任何记录，按新 Host 保存并配对 |

**与第十五轮的行为差异：**

- 第十五轮中，检查过的已保存记录被改指 B 时，会在 A 上新建一条记录并照常发出请求。
- 现在流程直接结束，什么都不发送，由用户决定是否重新检查。
- "A 的检查结果不会写到 B"这一保证不变。

**新增与修改的测试：**

- **配对：** 另一个标签页先持有存储锁执行"忘记 A"，配对的确认随后才拿到锁。结果：流程以 `saved_changed` 结束，没有发出任何 POST，两个标签页都看不到任何 Host。这就是你复现的时序，旧版本在这里会重新加入 A 并进入等待。
- **配对：** 检查之后，记录被改指 B。结果：以 `saved_changed` 结束，什么都不发送；改指 B 的记录没有身份和信任，A 上也没有新建记录。用户随后重新检查 A：新建一条 A 的记录，请求发往 A。
- **注册表：** 针对已忘记、不存在、已改指别处的记录所做的检查，分别报 `forgotten`、`not_found`、`target_changed`，都不写入存储、不新建记录；记录仍在原地址时照常写入。

**变异检查：**

| 撤销的修复 | 失败的测试 |
| --- | --- |
| 注册表忽略检查针对的记录 | 3 |
| 配对服务不记录检查针对的记录 | 2 |
| 记录改指别处后仍写入检查结果 | 2 |

### 32.2 P2：共享组件的导入限制被后面的 ESLint 规则覆盖

**原因：**

- 同一条规则，后面的配置项会整个替换前面的选项，不会合并 `patterns`。
- 第十五轮的配置先为 `screens` 和 `components` 一起设规则，后面又为 `components` 单独设了同一条规则（只禁止导入页面和路由），于是共享组件失去了"不得使用平台层和服务实现"的限制。
- 我在第十五轮用临时违规文件验证时，只试了"组件导入页面"，没有试"组件导入平台层或服务实现"，所以没有发现。

**修复：**

- `eslint.config.js` 改为由一张表为每个目录生成**一条完整的最终规则**，各条的文件范围互不重叠。
- 同时补齐两处：平台层不得依赖服务；视觉规范不依赖 App 的其他部分。

| 目录 | 禁止导入 |
| --- | --- |
| `screens/` | 路由；平台层；服务实现（类型和 `services/react` 除外） |
| `components/` | 路由、页面；平台层；服务实现（类型和 `services/react` 除外） |
| `services/` | 路由、页面、组件；视觉规范 |
| `platform/` | 路由、页面、组件；视觉规范；服务 |
| `protocol/` | 路由、页面、组件；视觉规范；服务、平台层 |
| `theme/` | 路由、页面、组件；服务、平台层、协议 |
| `app/` | 不限制 |

**回归测试 `tests/lint/layers.test.ts`**（Jest 的 node 项目）：

- 用 ESLint 的 `Linter` 把 `eslint.config.js` 导出的那份配置——也就是 `pnpm lint` 加载的同一份——套用到各目录下的探测文件，共 22 个用例。
- 用例按你的要求覆盖：组件导入平台层，拒绝；组件导入服务实现，拒绝；组件从服务模块导入类型、使用 `services/react`，放行；组件导入页面，拒绝。另外覆盖了页面、服务、平台、协议、视觉规范和路由各自的规则。
- 没有用 `ESLint` 类：它加载配置文件时用到动态导入，Jest 的虚拟机环境不支持。

**变异检查：**

| 改坏的配置 | 失败的用例 |
| --- | --- |
| 恢复 `4b1035e` 的形状：后面再为 `components` 设一条只含页面限制的规则 | 2（组件导入平台层、组件导入服务实现） |
| 整个排除 `services/`，例外无法放行 | 2（组件和页面使用 `services/react`） |
| 不允许从服务模块导入类型 | 2 |

### 32.3 收窄：旧 TLS 密钥泄露的影响（取代 §31.2.1 第 4 项中的那句结论）

- **24 小时有效期限制的只是**：在没见过更新序号的 App 上，旧的签名文档还能被接受多久。
- **有效期不限制**期间已经泄露的凭据。设备凭据是长期有效的 bearer 凭据：如果在这段时间里发给了持有旧 TLS 密钥的一方，它不会随文档到期而失效，必须在 Host 上撤销。
- **R5 的协议设计**（不阻塞 R2）：
  - 发送任何秘密（配对凭据、设备凭据）之前，App 先发一个新的随机数挑战。Host 用**身份密钥**签名，签名内容是这个随机数、`host_id`，以及它在这条路线上实际出示的 SPKI。
  - 原生 App 核对两点：签名有效；签名中的 SPKI 等于原生传输在**这次握手中实际观察到的** SPKI。
  - Host 只对自己当前密钥的 SPKI 签名。因此，持有旧 TLS 密钥的一方即使把挑战转发给真正的 Host，得到的签名也是新的 SPKI，与 App 观察到的旧 SPKI 不符：App 拒绝发送，并且由此得知 Host 已经换了密钥。
  - 挑战的频率（每个新的 TLS 连接一次，还是每次发送秘密前一次），以及凭据泄露后的轮换方式，在 R5 中确定。
- **Web：** 看不到 SPKI，挑战只能绑定访问的源，保证仍如 §30.4.3 所述。

### 32.4 R2 开始时的约束（来自本次 review）

- **JS 运行环境代号与传输实例的所有者 ID 分开：**
  - 原生模块记录当前 JS 运行环境的代号，每个传输实例在这个运行环境中有自己的所有者 ID。
  - 回收旧运行环境时，清理它的**全部**所有者。
  - 同一运行环境中新增第二个传输实例，**不能**清理第一个。
- **R2 的验收包括：** 同一运行环境中两个传输实例互不取消、互不回收；重载后，旧运行环境的所有请求和会话都被回收。

### 32.5 验证

| 类别 | 检查 | 结果 |
| --- | --- | --- |
| 源码检查 | App 类型检查、ESLint（新规则） | 通过 |
| 替身测试 | App 测试：单元、页面、HTTP、存储、分层规则 | 299 项通过（上一轮 275 项；新增 2 项注册表与配对测试、22 项分层规则用例） |
| 真实 Host（本机进程） | App 集成测试 | 21 项通过 |
| 构建 | Web 导出 | 通过 |
| 源码检查 | `git diff --check`、`check_docs.py`（101 个文档，0 个问题）、改动文件的 pre-commit | 通过 |
| 构建 | 文档站（固定快照；中英 App README 有改动） | 74 项通过，检查 786 个地址 |
| 真实平台 | iOS 编译与真机 | **未验证**（本轮没有改动原生代码；Swift 仍未编译） |

Host 的 Python 源码本轮没有改动。**下一步：** CI 通过、review 之后开始 R2，并带上 §32.4 的约束。

## 33. 第十七轮：检查开始时读到旧缓存的 P2（2026-12-01）

- **基线：** `669cbb66`（工作区干净）。
- **CI：** review 时，Quality 的 App、lint、build 已通过，install 仍在运行；Docs site 已通过。
- **本轮：** 只修这一处。没有开始 R2。改动留在工作区。

### 33.1 问题与修复

**原因：**

- 第十六轮在检查开始时，用 `registry.snapshot()` 取得地址上的记录 ID。但快照是本标签页上次读取时的副本，另一个标签页的修改不会自动刷新它。
- 时序：A 加载了空列表 → B 保存 H → A 开始检查 H，副本仍为空，记下"无记录" → B 忘记 H → A 确认时把它当作首次添加，重新创建 H 并发出配对 POST。

**修复：**

| 位置 | 改动 |
| --- | --- |
| `HostRegistry.recordAt(address)`（新） | 在共享的存储锁内从存储读取该地址上的记录 ID（与其他注册表操作一样先刷新），读完释放锁。读取失败照常抛出，不返回"无记录" |
| `PairingService.#check()` | 在显示"检查中"之后、网络检查之前，通过 `recordAt()` 读取记录 ID。读取失败：显示"未发出请求"（`storage`），不进行网络检查。等待读取期间流程被取消或被新的检查取代：直接结束，不继续检查。网络检查不在锁内进行 |

### 33.2 测试与验证

**新增测试**（`tests/unit/pairing.test.ts`，"the Host checked" 组）：

- **两个标签页的初始缓存不同（你复现的时序）：**
  - 本标签页加载了空列表，另一个标签页随后保存 H，本标签页的副本仍为空；
  - 本标签页检查 H，读到的是存储中的 H；
  - 另一个标签页忘记 H，然后本标签页确认；
  - 结果：以 `saved_changed` 结束，没有任何 POST，两个标签页都看不到 H。
- **读取失败：** 显示"未发出请求"（`storage`），没有任何网络请求。
- **读取期间取消：** 扣住存储读取，期间取消配对，再放开。结果：回到 `idle`，没有任何网络请求。

**变异检查：**

| 撤销的修复 | 失败的测试 |
| --- | --- |
| 改回读取本标签页的副本（`669cbb6` 的写法） | 3（含复现时序） |
| 读取失败当作"无记录"，继续检查 | 1 |
| 读取之后不检查流程是否已被取消 | 1 |

**检查结果：**

| 类别 | 检查 | 结果 |
| --- | --- | --- |
| 源码检查 | App 类型检查、ESLint（含分层规则） | 通过 |
| 替身测试 | App 测试 | 302 项通过（上一轮 299 项，新增 3 项） |
| 真实 Host（本机进程） | App 集成测试 | 21 项通过 |
| 构建 | Web 导出 | 通过 |
| 源码检查 | `git diff --check`、改动文件的 pre-commit | 通过 |
| 真实平台 | 真实浏览器的多标签页、iOS | **未验证** |

- 本轮没有改动已发布的文档，因此没有构建文档站；本日志在文档站上是内部可见性。
- Host 的 Python 源码没有改动。

**下一步：** CI 通过、review 之后开始 R2，并带上 §32.4 的约束。

## 34. 第十八轮：R1 收尾与 R2（应用运行时，原生请求与会话的所有权）（2026-12-01）

- **基线：** `69261edb`（与远端 `dev/v0.7.0` 相同；Quality 全绿，工作区干净）。
- **本轮：** 只完成 R2，没有进入 R3、R5 或第 6 步，没有部署，也没有修改网络入口。改动留在工作区，没有暂存、提交或推送。

### 34.1 R1 收尾

- **R1：** 目录调整（§31.3），以及它的三处 review 修复：
  - §32.1：迟到的确认重新加回已忘记的 Host；
  - §32.2：ESLint 规则被后面的配置覆盖；
  - §33：检查开始时读到旧缓存。
- **状态：** 都已 review 通过，`69261edb` 的 CI 全绿。R1 至此结束。
- **现行约定：**
  - 目录为 `app / screens / components / theme / services / protocol / platform`；
  - 每个目录一条完整的导入规则，由 `tests/lint` 检查；
  - 配对检查针对的记录，在存储锁内从存储读取。

### 34.2 R2：设计与实现

**JS 侧：统一的应用运行时**

| 部分 | 做法 |
| --- | --- |
| `services/runtime.ts`：`AppRuntime` | 唯一的所有者：创建注册表、连接监督、配对服务，并拥有平台资源（Host 传输层、秘密存储）。构造时不做任何 I/O。**启动：** 打开传输层 → 加载已保存的 Host → 开始连接监督 → 继续等待保存下来的配对请求。**关闭顺序相反：** 配对 → 连接监督 → 注册表 → 传输层 → 秘密存储。启动和关闭各自只执行一次，重复调用等待同一个结果；关闭后的运行时不能再启动 |
| 部分初始化失败 | 启动的任一步失败，都由启动自己调用关闭，结束已开始的部分，然后以原错误拒绝。注册表的快照会说明加载失败的原因 |
| 启动期间关闭 | 关闭一开始就做标记；启动每走一步之前都检查这个标记，因此关闭之后启动不再进行下一步 |
| 关闭时某一部分出错 | 其余部分照常关闭，最后以 `RuntimeCloseError` 列出出错的部分，不报告"成功" |
| 借用 | 服务拿到的是 `BorrowedRegistry`（去掉 `load`、`close`）和只有 `send` 的 `HttpTransport`；页面拿到的是 `AppServices`，其中的连接监督不含 `start`、`stop`，配对不含 `close`。借用者在类型上就无法关闭共享资源 |
| `services/app-runtime.ts` | 组装本平台的资源，提供每个 JS 运行环境唯一的运行时实例，只由根布局使用。开发时 Fast Refresh 替换这个模块前，先关闭它创建的运行时。和 `runtime.ts` 分开，是为了让运行时类和 hook 都不会在加载时连带引入平台模块（与第十五轮的问题同类） |
| `services/react.tsx` | Provider 接收运行时，在 effect 中启动它（重复启动是同一次启动），**从不关闭**：运行时与它的 JS 运行环境同寿。页面切换、Provider 卸载、开发模式下的双重渲染，都不会结束任何东西 |

**各组件的关闭：**

| 组件 | 改动 |
| --- | --- |
| `HostRegistry.close()` | 不再接受新操作，新调用报 `closed`；已接受的操作照常运行到结束，关闭会等它们完成；重复关闭是同一次关闭 |
| `ConnectionSupervisor.stop()` | 改为异步：中止请求、清除计时器、移除订阅，再等进行中的检查结束。之后才到的应答由代际检查丢弃 |
| `PairingService.close()` | 结束所有流程，不改变 Host 上的任何东西：检查和请求直接放弃；查询和正在保存的令牌要等结束（当前协议下 Host 只交付一次令牌）；保存的配对请求保留，重启后可以继续等待。关闭之后，所有入口都不再动作 |
| `SecretStore.close()` | Web 版关闭 IndexedDB 连接，之后的操作报 `unavailable`；Keychain 版不持有任何打开的资源 |
| `OwnedTransport` | 传输层的所有者视图，在 `send` 之外增加 `open` 和 `close`；由共用的 `Exchanges` 记录进行中的请求。fetch 版关闭时中止进行中的请求，之后的发送立即以 `aborted` 结束 |

**原生侧：请求与会话的所有者**

| 层 | 做法 |
| --- | --- |
| JS 运行环境代号 | 保存在全局对象上（`Symbol.for("alphaavatar.transport.runtime")`）：模块在同一环境中重新执行（Fast Refresh）时代号不变，重载（新的全局对象）时生成新代号 |
| 传输实例 | `nativeTransport(module, runtime, owner)`：每个实例有随机的所有者 ID，请求 ID 为"所有者 ID/序号"，因此在整个模块内唯一。`open` 在原生侧登记所有者。`close` 立即以 `aborted` 结束 JS 侧所有在途请求，再调用原生的 `close(owner)`，重复关闭是同一次关闭。之后才到的原生应答一律丢弃 |
| 原生接口 | `open(runtime, owner)`、`send(owner, id, request)`、`cancel(owner, id)`、`close(owner)` |
| `PinningTransport`（Swift） | 整个进程共享一张所有者表，每个所有者有自己的 URLSession（每个地址一个，换公钥时替换）、在途请求和"提前到达的取消"。**`open`：** 先回收其他 JS 运行环境的全部所有者（一次只有一个 JS 运行环境，新的出现，说明旧的已经结束），同一运行环境的其他所有者不受影响。**`close`：** 结束该所有者的请求并作废它的会话（`invalidateAndCancel`，同时释放 delegate）。**`cancel`：** 只查找该所有者自己的请求。**查找会话与创建任务：** 在同一次加锁内完成，关闭无法插在两者之间，避免在已作废的会话上创建任务而崩溃 |
| 模块销毁 | `OnDestroy` 回收这个模块实例服务过的运行环境。这与"新运行环境打开时回收"两条路径都存在，因此回收不依赖旧 JS 执行清理 |
| 日志 | 回收和关闭时，以 `os.Logger`（`io.alphaavatar.app` / `transport`）记录结束的请求数和作废的会话数，不记录地址或任何秘密 |

**其他：**

- 删除了 `services/app-services.ts` 和 `services/hosts/create-host-registry.ts`，由运行时取代，不保留旧接口。
- 中英 App README 新增"运行时"一节，并更新了目录说明。

### 34.3 测试（替身测试）

- **`tests/unit/runtime.test.ts`（11 项）：**
  - 启动顺序；
  - 重复启动是同一次启动，服务始终是同一组；
  - 重启后继续等待保存的配对请求；
  - 启动失败时**由启动自己**结束已开始的部分（传输层和秘密存储各关闭一次）；
  - 启动期间关闭，启动停在下一步，之后什么都不运行；
  - 每个部分只关闭一次，重复关闭是同一次关闭；
  - 关闭后不能再启动；
  - 关闭会中止进行中的检查，并丢弃它的应答；
  - 带回一次性令牌的查询在传输层关闭之前结束，令牌已保存；
  - 某一部分关闭失败时，其余部分照常关闭，并报告出错的部分；
  - 启动、运行、关闭的全过程只读取 Host，Avatar 一直在运行。
- **`tests/unit/native-transport.test.ts`（新增 6 项）：** 测试替身 `tests/support/native-module.ts` 按 Swift 侧的所有权规则建模。
  - 同一运行环境的两个实例并行，请求 ID 不冲突，取消一个实例的请求不影响另一个；
  - 关闭其中一个，它的请求立即在 JS 侧和原生侧结束，会话被作废，另一个的请求照常得到应答；
  - 重复关闭是同一次关闭，原生侧只关闭一次，关闭后什么都不发送；
  - 已结束请求的迟到应答被丢弃，不会被当作新请求的应答；
  - 从未发送的实例关闭时，不打扰原生侧；
  - 重载后，新运行环境打开的第一个实例回收旧运行环境的全部所有者（旧 JS 从未关闭它们），同一运行环境的第二个实例不影响第一个。
- **`tests/unit/platform-transport.test.ts`：** 模块在同一环境中重新执行时，运行环境代号不变，每个实例的所有者 ID 都不同；重载（新的全局对象）后生成新代号。
- **`tests/unit/host-registry.test.ts`：** 关闭会等已接受的操作结束，不再接受新操作，重复关闭是同一次关闭。
- **`tests/screens/services-provider.test.tsx`：** 在 StrictMode 下切换页面再卸载：所有页面拿到同一组服务，运行时只启动一次，从未关闭，也没有任何非 GET 请求。
- **测试替身：** `FakeNetwork` 实现了所有者视图（`open`、`close`）。`MemoryRecords` 记录写入次数（第十五轮），`MemorySecrets` 记录关闭次数。

### 34.4 Swift：类型检查与 Linux 上的实际运行

按你的同意，在这台机器上安装了 Swift 6.2.1（官方 Amazon Linux 2 构建，与 Expo SDK 58 所需的 Xcode 26 同代），放在会话临时目录中。安装前，经你同意清理了不再使用的缓存：

- `pnpm store prune` 和 `npm cache clean`；
- 本会话以前几轮留下的临时环境；
- 磁盘可用空间从 3.3 GB 增加到 9.1 GB（之后又增加到 38 GB，不是本会话清理的）；
- 模型缓存、虚拟环境和 `node_modules` 都没有动。

**1. 类型检查**（源码检查，针对接口替身）

- **替身：** Linux 上没有 iOS SDK，因此为以下接口写了最小替身，签名取自 `node_modules/expo-modules-core/ios` 的真实声明或 Apple SDK：
  - `ExpoModulesCore`（`Module`、`Function`、`AsyncFunction` 的同步与并发两种重载、`OnDestroy`、`Record`、`@Field`）；
  - `Security`（`SecTrust` 系列）、`CryptoKit`（`SHA256`）、`os.Logger`；
  - 另加一个辅助文件，补上 Linux 版 FoundationNetworking 缺少的 `serverTrust`、`URLCredential(trust:)` 和 `NSURLAuthenticationMethodServerTrust`。
- **第一次检查发现的问题，均已修复：**
  - `AlphaAvatarTransportModule.swift` 使用 `NSLock`，却只导入了 `ExpoModulesCore`；而 `ExpoModulesCore` 只显式重新导出 `ExpoModulesJSI` 和 `Combine`。已显式加上 `import Foundation`。
  - `var outcome` 从未被修改：`@Field` 在 Expo 中也是 `final class`，Xcode 同样会给出这个警告。已改为 `let`。
  - 在 Swift 6 模式下，加锁保护的 `TrustingSession`、`Exchange`、`PinningTransport` 和只写一次的 `TaskReference` 没有声明为 `Sendable`。已按实际情况标注 `@unchecked Sendable` 并写明理由。
- **结果：** Swift 5 模式（podspec 的语言版本）和 Swift 6 模式（完整的并发检查）都通过：0 个错误，0 个警告。

**2. 在 Linux 上实际运行所有权逻辑**（真实执行，但**不是 iOS**）

- **方法：** 把三个 Swift 源文件连同替身编译成可执行程序，用 swift-corelibs-foundation 的 URLSession，通过明文 HTTP 访问本机一个按要求延迟应答的服务，运行 8 个场景、13 项检查。
  - 系统的 libcurl 7.61 不支持 FoundationNetworking 用到的一个证书选项（错误码 48）。为此在临时目录单独编译了 libcurl 8.11.1，只给这个程序使用，系统的 curl 没有改动。

| 场景 | 结果 |
| --- | --- |
| 同一运行环境的两个所有者用相同的请求 ID，取消其中一个 | 只有被取消的那个以 `aborted` 结束，另一个正常得到应答 |
| 关闭一个所有者 | 它的两个在途请求在关闭后 0.00 秒内结束，日志显示"结束 2 个请求，作废 1 个会话"；另一个所有者的请求正常得到应答 |
| 重复关闭；对已关闭的所有者发送 | 什么也不做；发送立即以"The transport was closed"结束 |
| 截止时间 | 300 毫秒后以 `timeout` 结束，之后到达的应答不影响结果 |
| 取消先于发送到达 | 发送立即以"Canceled before it was sent"结束 |
| 新运行环境打开（模拟重载） | 旧运行环境所有者的在途请求被回收，日志显示"结束 1 个请求，作废 1 个会话"；旧所有者此后发送立即结束 |
| 同一运行环境再打开第二个所有者 | 第一个所有者的请求不受影响 |
| 模块销毁（`reclaim`） | 它服务过的运行环境的所有者全部被回收 |

**3. Swift 侧的变异检查**（在源码副本上改，不动仓库）

| 撤销的规则 | 失败的检查 |
| --- | --- |
| 新运行环境打开时不回收 | 2 |
| 关闭只移除所有者，不结束请求 | 1（请求在关闭 2.80 秒后才得到应答） |
| `cancel` 可以找到其他所有者的同 ID 请求 | 2 |
| 同一运行环境的第二个所有者回收第一个 | 1 |

**这些检查覆盖不到的部分：**

- Apple 的 URLSession 行为与 corelibs 不完全相同；
- TLS 信任路径（握手时的挑战、固定公钥）在明文 HTTP 下不会执行；
- Expo 的 JS 与原生之间的桥接；
- iOS 上重载时 `OnDestroy` 是否以及何时被调用。

这些仍须在 Mac 和 iPhone 上验证（§34.7）。

### 34.5 JS 侧的变异检查

| 撤销的规则 | 失败的测试 |
| --- | --- |
| 请求 ID 改回每个实例各自的 `exchange-N` | 2 |
| 关闭时不调用原生侧的 `close` | 2 |
| 关闭时不立即结束 JS 侧的等待 | 1 |
| 运行环境代号每次执行模块都重新生成 | 1 |
| 运行时不打开传输层 | 3 |
| 运行时先关闭传输层 | 1（带令牌的查询被截断） |
| 启动期间关闭不让启动停下 | 2 |
| 启动失败时不收尾 | 1 |
| 某一部分关闭失败就中断后续关闭 | 1 |
| 配对关闭时中止带令牌的查询 | 1 |
| 注册表关闭不等已接受的操作 | 34 |
| 连接监督停止时不中止检查 | 1 |
| Provider 卸载时关闭运行时 | 1 |

"启动失败时不收尾"这一项，起初没有测试失败：测试在启动失败后自己又调用了一次关闭，掩盖了启动自身有没有收尾。已改为先断言启动失败后资源已经关闭，再调用关闭并确认没有重复关闭。

### 34.6 验证汇总

| 类别 | 检查 | 结果 |
| --- | --- | --- |
| 源码检查 | App 类型检查、ESLint（含分层规则） | 通过 |
| 替身测试 | App 测试：单元、页面、HTTP、存储、分层规则 | 322 项通过（上一轮 302 项） |
| 真实 Host（本机进程） | App 集成测试 | 21 项通过 |
| 构建 | Web 导出、`expo install --check` | 通过 |
| 源码检查 | Swift 类型检查（替身接口，Swift 5 与 Swift 6 两种模式） | 0 个错误、0 个警告 |
| 真实执行（Linux，非 iOS） | Swift 所有权逻辑在 corelibs URLSession 上运行 | 13 项全部通过；4 处变异都被发现 |
| 源码检查 | `git diff --check`、`check_docs.py`（101 个文档，0 个问题）、`version.py check`、改动文件的 pre-commit | 通过 |
| 构建 | 文档站（固定快照；中英 App README 有改动） | 74 项通过，检查 786 个地址 |
| 真实平台 | Xcode 编译、iPhone 上的重载回收、TLS 信任路径 | **未验证**，步骤见 §34.7 |

Host 的 Python 源码本轮没有改动。

### 34.7 Mac 与 iPhone 的验证步骤（尚未执行，结果请记入本节）

1. **编译：** 在 Mac（Xcode 26）上执行 `cd avatar-app && pnpm install --frozen-lockfile && pnpm ios`。AlphaAvatarTransport 应无编译错误；在 Swift 5 模式下也不应有警告。
2. **准备观察：** 在 Console.app（或 Xcode 控制台）中按 subsystem `io.alphaavatar.app`、category `transport` 过滤日志。
3. **制造在途请求：** 按 §28.8 路径一配对。再保存一个不会应答的地址（例如 `https://10.255.255.1:8091`）并选中它，这样连接监督会一直有请求在途、等待截止时间。
4. **JS 重载：** 在 Metro 中按 `r` 重载。应出现"Owner reclaimed: its JS runtime was replaced"或"its module was destroyed"，其中结束的请求数 ≥ 1、作废的会话数 ≥ 1。请记录出现的是哪一种，以确认 iOS 上 `OnDestroy` 是否在重载时被调用。
5. **Fast Refresh：** 修改一个页面文件并保存，不应出现回收或关闭日志。修改 `src/services/app-runtime.ts` 中的注释并保存，应出现一次"Owner closed"（旧运行时被关闭），随后新运行时开始连接监督。
6. **页面切换与前后台：** 在开始页和配对页之间切换，以及切到后台再回到前台，都不应出现关闭或回收日志，连接监督照常继续。
7. **TLS 信任路径（第十四轮的固定公钥规则）：** 按 §28.8 步骤，确认带固定公钥的 Host 换成另一把公钥时，在握手时被拒绝，且请求没有发出。

### 34.8 剩余限制与下一步

- **iOS：** Xcode 编译和真机运行都未验证（§34.7）。Linux 上的类型检查针对的是接口替身，实际运行用的是 corelibs 的 URLSession。
- **真实浏览器：** 多标签页和 IndexedDB 的关闭仍未在真实浏览器中验证。
- **工具链：** Swift 工具链、本地编译的 libcurl 和检查脚本都在会话临时目录中（约 2.1 GB），系统重启后可能被清除；需要时可以按本节方法重建。
- **下一步：** review 通过后进入 R3（Host 管理分层），继续按批次 review。

## 35. 第十九轮：R2 review 的两处 P2（2026-12-01）

- **基线：** `58a8abbb`（工作区干净）。
- **CI：** review 时，Quality 的 App、lint、build 已通过，install 仍在运行；Docs site 已通过。
- **本轮：** 只修这两处，没有开始 R3。改动留在工作区。

### 35.1 P2：关闭期间令牌保存失败，却报告关闭成功

**原因：** `#keep()` 把存储失败转成 `save_failed` 后正常返回，`close()` 因此视为收尾成功。随后注册表和存储关闭，`retrySave()` 也因为服务已关闭而直接返回。结果是 Host 已经交付了令牌，App 却没有保存，界面停在一个无法重试的 `save_failed`。

**修复（`services/pairing/pairing.ts`）：**

| 情形 | 现在的行为 |
| --- | --- |
| 服务未关闭时保存失败 | 与以前相同：令牌留在内存中，界面为 `save_failed`，`retrySave()` 可以再试 |
| 关闭时还有令牌没保存（无论是关闭前就失败了，还是应答在关闭期间才到） | 在途工作结束后，趁注册表仍开着，再试一次 |
| 再试仍失败 | 令牌随服务一起丢失：清除内存中的令牌，界面改为 `token_lost`（"请重新配对"，不提供重试），`close()` 以 `TokenNotKeptError` 拒绝，运行时把它收入 `RuntimeCloseError`。保存的配对请求保留：下次启动恢复时，Host 回答"已批准、令牌已交付"，于是如实显示 `token_lost` |

**新增测试：**

- **`pairing.test.ts`：**
  - 未关闭时保存失败，重试成功；
  - 关闭时再试一次，成功则关闭正常结束；
  - 按你的复现顺序（暂缓已批准的应答 → 开始关闭 → 写入失败）：关闭以 `TokenNotKeptError` 拒绝，界面为 `token_lost`，`retrySave()` 不再尝试任何写入，下次恢复时显示 `token_lost`。
- **`runtime.test.ts`：** 运行时关闭以 `RuntimeCloseError` 拒绝，其中列出 `TokenNotKeptError`；其余部分照常关闭。

### 35.2 P2：Fast Refresh 时新旧运行时重叠，同一个配对被恢复两次

**原因：** dispose 时没有等待异步的 `close()` 就清空了 `current`。新模块立即启动了新运行时，而旧运行时还在等待一次性令牌的应答。新运行时再次查询同一个配对，得到 `token_lost`；旧运行时随后把令牌保存成功，但新运行时的界面和注册表缓存都还是"没有令牌"。

**修复：**

| 位置 | 改动 |
| --- | --- |
| `services/app-runtime.ts` | "正在使用的运行时"和"被替换者的关闭"保存在全局对象上（`Symbol.for("alphaavatar.app.runtime")`），模块重新执行后仍能找到。`retireAppRuntime()`（Fast Refresh 的 dispose 调用它）关闭当前运行时，并把这次关闭与之前所有被替换者的关闭串在一起。关闭失败时，在开发控制台给出警告，不阻塞下一个运行时 |
| `AppRuntime` | 新增选项 `after`：启动的第一步先等所有被替换的运行时关闭完毕（无论成败），然后才打开传输层、加载已保存的 Host、恢复配对 |

**新增测试：**

- **`runtime.test.ts`：**
  - 按你的复现顺序：旧运行时开始关闭，同时它的令牌应答被暂缓；新运行时在旧运行时关闭之前不打开传输层、也不发出任何请求；放开应答后，旧运行时保存了令牌，新运行时读到的是"已持有令牌、没有待等待的配对"，界面为空闲，同一个配对没有被查询第二次。
  - 旧运行时关闭失败（令牌没保存下来）时，新运行时照常启动，恢复后显示 `token_lost`。
  - 每个运行时有自己的传输层：两个运行时共用同一个测试网络会被旧运行时的关闭连带关掉，与真实情况不符，已在测试中改正。
- **`app-runtime.test.ts`（新增）：** 用 Jest 的隔离模块注册表模拟模块重新执行，平台和运行时都换成替身。覆盖：
  - 重新执行后取得的仍是正在使用的那个运行时；
  - 下一个运行时要等所有被替换者都关闭才启动（第二个先关闭、第一个还没关闭时，第三个仍在等待）；
  - 关闭失败会被报告，但不阻塞下一个；
  - 没有正在使用的运行时，退役什么也不做。

### 35.3 验证

**变异检查：**

| 撤销的修复 | 失败的测试 |
| --- | --- |
| 关闭时不再试一次 | 1 |
| 关闭时丢失的令牌不报告 | 3 |
| 丢失后仍保留"重试保存" | 2 |
| 新运行时不等被替换者关闭 | 1 |
| 只等最近一个被替换者 | 1 |
| 交接信息保存在模块变量中（不在全局对象上） | 3 |
| 关闭失败传给下一个运行时 | 1 |

**检查结果：**

| 类别 | 检查 | 结果 |
| --- | --- | --- |
| 源码检查 | App 类型检查、ESLint | 通过 |
| 替身测试 | App 测试 | 332 项通过（上一轮 322 项，新增 10 项） |
| 真实 Host（本机进程） | App 集成测试 | 21 项通过 |
| 构建 | Web 导出 | 通过 |
| 源码检查 | `git diff --check`、`check_docs.py`（101 个文档，0 个问题）、改动文件的 pre-commit | 通过 |
| 构建 | 文档站（固定快照；中英 App README 有改动） | 74 项通过，检查 786 个地址 |
| 真实平台 | 真实的 Fast Refresh、Xcode、iPhone | **未验证**，§34.7 第 5 步可以覆盖这里的交接 |

- **未改动：** 本轮没有改 Swift 代码，也没有改 Host 的 Python 源码。
- **下一步：** review 通过、CI 全绿后进入 R3（Host 管理分层）。

## 36. 第二十轮：把"保存结果未知"误判为"令牌丢失"的 P2（2026-12-01）

- **基线：** `f5dd63ed`（工作区干净）。
- **CI：** review 时，Quality 的 App、lint、build 已通过，install 仍在运行；Docs site 已通过。
- **本轮：** 只修这一处，没有开始 R3。改动留在工作区。

### 36.1 问题与修复

**原因：**

- 第十九轮把关闭时"`#given` 仍在"一律当作令牌丢失。但 `#given` 仍在，只说明保存没有被确认成功。
- 注册表在写入调用报错、读回又失败时，给出的结果是 `unknown`，令牌可能其实已经写入。
- 时序：暂缓已批准的应答 → 开始关闭 → 实际写入成功、调用却报"结果未知" → 读回失败 → 关闭时的再次尝试和读回也失败。
- 结果：App 显示 `token_lost`、要求重新配对；而令牌其实完整可读，重启后仍然显示丢失。

**"本次配对对应的本地凭据"如何认定：**

- Host 对已批准的请求，即使令牌已经交付，每次查询仍会返回 `device_id`；这台设备保存凭据时也记录了 `deviceId`。
- 因此认定方式是：这条 Host 记录下保存的凭据，`deviceId` 等于该请求的 `device_id`。
- Host 回答"令牌已交付"，只说明令牌发出过，不能证明本地没有保存。

**修复（`services/pairing/pairing.ts`、`screens/pairing/PairingScreen.tsx`）：**

| 情形 | 现在的行为 |
| --- | --- |
| 关闭时最后一次保存明确失败（`unchanged` 等） | 与第十九轮相同：`token_lost`，`TokenNotKeptError`（`outcome: "lost"`） |
| 最后一次保存结果未知 | 先在存储锁内读这台设备，核对本次配对对应的本地凭据（新增的 `#keptLocally`，返回已保存、未保存或读不到） |
| 核对结果：已保存 | 按保存成功收尾：清除等待中的请求，选中该 Host，界面为 `saved`，关闭正常结束 |
| 核对结果：读不到 | 新状态 `save_unknown`（"令牌是否已保存尚不确定"，下次启动时会先核对），关闭以 `TokenNotKeptError`（`outcome: "unknown"`）拒绝，运行时照常把它列入 `RuntimeCloseError`。保存的配对请求保留 |
| 核对结果：未保存 | `token_lost`（`outcome: "lost"`） |
| 恢复时 Host 回答"已批准、令牌已交付" | 先核对本地凭据：已保存，按保存成功收尾；读不到，不下结论，界面为"等待中（中断）"，稍后再查；确认未保存，才显示 `token_lost` |

**补充：** 恢复时的这项核对也覆盖另一种情形：上一次运行在保存成功之后、清除请求之前就结束了。这时同样按已保存收尾。

### 36.2 测试与验证

**新增测试**（`pairing.test.ts`，"closing after a save whose outcome is unknown" 组）：

1. 实际已写入，关闭时读得到：关闭正常结束，界面为 `saved`，令牌可读，请求已清除。
2. 实际已写入，关闭时读不到：关闭以 `outcome: "unknown"` 拒绝，界面为 `save_unknown`；下次恢复时判为已保存，令牌可读。
3. 实际未写入，关闭时读不到：关闭以 `outcome: "unknown"` 拒绝；下次恢复时判为未保存，显示 `token_lost`。
4. 重新配对一个已配对过的 Host，本地已有该 Host 另一台设备的令牌，本次保存结果未知且实际未写入：下次恢复时不会把旧令牌当成本次的，显示 `token_lost`。
5. 恢复时本地暂时读不到：不下结论，界面为"等待中（中断）"；稍后再查时读得到，判为已保存。

**变异检查：**

| 撤销的规则 | 失败的测试 |
| --- | --- |
| 关闭时把结果未知直接当作读不到（不核对本地） | 5 |
| 关闭时把"未知"报告为"丢失" | 3 |
| 恢复时只信 Host 的"已交付" | 2 |
| 本地有任何令牌就当作本次的（不比较 `deviceId`） | 1 |
| 本地读不到时当作"未保存" | 4 |

**检查结果：**

| 类别 | 检查 | 结果 |
| --- | --- | --- |
| 源码检查 | App 类型检查、ESLint | 通过 |
| 替身测试 | App 测试 | 337 项通过（上一轮 332 项，新增 5 项） |
| 真实 Host（本机进程） | App 集成测试 | 21 项通过 |
| 构建 | Web 导出 | 通过 |
| 源码检查 | `git diff --check`、`check_docs.py`（101 个文档，0 个问题）、改动文件的 pre-commit | 通过 |
| 构建 | 文档站（固定快照；中英 App README 有改动） | 74 项通过，检查 786 个地址 |
| 真实平台 | 真实浏览器、Xcode、iPhone | **未验证** |

- **未改动：** 本轮没有改 Swift 代码，也没有改 Host 的 Python 源码。
- **R5 的关系：** R5 将改为由设备自己生成凭据、不再交付令牌（§30.3.5），届时整个"令牌只交付一次"的问题连同这里的处理都会随旧协议移除；在那之前，这里保证不把可能已保存的令牌误判为丢失。
- **下一步：** review 通过、CI 全绿后进入 R3。
