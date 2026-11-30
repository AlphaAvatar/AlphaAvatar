# avatar-app 第一批：计划报告 — Claude Code 日志

- **基线：** 远端 `dev/v0.7.0` 的 `21190a84`，CI 全绿（Host 阶段的收尾见 `2026-11-29/claude-code-host-management-zh.md` §14）。日期为 CST，2026-11-30。
- **状态：** 计划待 review。本轮没有创建脚手架、安装依赖或编写功能代码，也没有修改 Host。
- **第一批范围：** App 基础框架 → 连接 Host → 配对授权 → 展示连接状态和 Avatar 状态。没有有效配置、Avatar 未启动或启动失败时，App 仍能连接并管理 Host。
- **核对过的依据：**
  - 仓库：`avatar-app/`、Roadmap（APP-01、APP-02、CFG-01、CFG-02、ARCH-01、EXE-01–09、RTC-10）、`docs/cli/host.md` 和 `service/management/` 源码、`agents/runtime/`（capability、plugin、inference）、`scripts/maintenance/version.py`、`.github/workflows/`；
  - 同一生态的其他仓库：`AlphaAvatar-web`、`AlphaAvatar-docs` 的 `package.json`；
  - Figma 文件 `WuFvjjtdGfjuVLSPXl6Rfr` 的 APP 页：H00–H08、C27、C28，`App / Behavior` 中的 E00–E40 和 S00–S03，以及 Setup／Host 两组界面的四种尺寸。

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
