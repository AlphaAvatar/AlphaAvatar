# avatar-app 第二批 — Claude Code 日志

- **范围：** 第二批（v0.7.0）：普通用户的设备配对、连接与外网访问。包括图形化首次授权、邀请与审批、设备管理、扫码／链接接入、默认中继与外网访问、连接恢复、相关页面对齐和真实设备验收。按阶段 0–5 推进，每个阶段结束后停下，等待提交、review 和 CI。
- **起点：** 远端 `dev/v0.7.0` 的 `ca3ada26`（第一批第 7 步 §60 的提交），工作区干净。日期为 CST，2026-12-06 起。
- **编号：** 接续[第一批](../../2026-11/2026-11-30/claude-code-avatar-app-batch1-zh.md)（§0–§29、§51–§60）和 [App／Host 联合重构](../2026-12-01/claude-code-app-host-refactor-zh.md)（§30–§50），本日志从 §61 开始。
- **现行入口：** §61 是阶段 0：核对结果，以及阶段 1 的实施方案。

## 61. 阶段 0：核对与实施准备（2026-12-06）

### 61.1 基线

| 项 | 结果 |
| --- | --- |
| 远端 `dev/v0.7.0` | `ca3ada26`，与本地相同，工作区干净 |
| CI | `ca3ada26`：Quality 成功（47414170642）。Docs site 最近一次在 `fd7e52c4` 上成功（47408401156）；Linux package 只在相关路径变化时运行，最近一次在 `48ec20f7` 上成功（46912735264） |
| 第一批 | 按批次表收束。§54.10 中尚未完成的真实平台验收保留；原第 8 步（配对审批）并入第二批 |

### 61.2 核对过的依据

- **仓库：**
  - 文档：`AGENTS.md`、`avatar-app/README(-zh).md`、`docs/cli/host-zh.md`、`docs/ROADMAP-zh.md`（APP-01、APP-02）、`docs/layouts/application-home-zh.md`；
  - 日志：第一批日志 §13、§51–§60（含 §54.10）；联合重构日志 §30.4、§31.2、§46.4、§50；
  - 打包与 CI：`packaging/linux/`（`install.sh`、`build.sh`）、`.github/workflows/`；
  - Host：`service/management/`，包括 `security/access.py`、`components/pairing`、`components/devices`、`api/schemas/pairing.py`；
  - App：`services/pairing`、`services/hosts`、`platform/`、`app.config.ts`、`src/theme`。
- **Figma（2026-12-06 读取）：**
  - 文件 `WuFvjjtdGfjuVLSPXl6Rfr` 的 02 — APP 各页：Components（2921:41475）、Onboarding（2921:41476）、Settings（3370:39651）、Hosts（4429:3413）、Host Overview（2921:41479）、Host Setup（2921:41480）；
  - 各页的"Behavior, references & dependencies"分区：Onboarding 4574:18240，Host Overview 4574:37523；
  - Brand System：`USZSYH1UCND9t107DhGZPE` 的 4:4 页面及其变量集合。
- 早期日志中的 `/v1/`、一次性令牌、按地址绑定身份等机制已被取代，以现行代码和 §31.2 为准。

### 61.3 已实现与需补齐

| 能力 | 现状（按代码核对） | 第二批需补齐 |
| --- | --- | --- |
| Host 身份、签名文档、挑战、双向版本检查 | 已实现（R4、R5） | 直接复用 |
| 配对 v2 | 已实现：设备先保存凭据再提交；可以查询、撤回、确认、吊销自己；先到的决定生效。配对码和未决请求只在内存中，Host 重启后结束；已批准的设备凭凭据确认 | 直接复用；新增本机首台请求（§61.5.2） |
| 首台设备的授权 | 只有本机 socket 上的 `alphaavatar host pair` | 本机授权窗口、本机请求、系统认证（阶段 1） |
| 权限范围 | `manage` 和 `pair` 分开。本机 socket 是所有者：拥有全部范围，Host 的停止也只由它控制。App 只申请 `manage` | 首台设备申请 `manage` 和 `pair`；邀请、审批、设备管理按 `pair` 显示 |
| 邀请、审批、设备列表、吊销 | Host API 已有（`pair`）；App 中没有页面 | P00–P18（阶段 2） |
| 扫码、深链接、粘贴 | 深链接 `alphaavatar://pair?…`、粘贴和手动输入都已实现，链接按历史条目记录（§57、§58）。App 内没有相机扫码（由系统相机打开链接），也没有通用链接 | App 内扫码 C16–C18（阶段 2） |
| 保存位置 | Web：本标签页会话或"记住"（IndexedDB，加密）；iOS：钥匙串。提交前保存失败时不发送（`not_requested`）。配对阶段持久化（unsent → sent → approved → confirmed → leaving），出问题时进入 `interrupted` | 显式迁移 O42–O47；O24、O41 与现有处理的对照（阶段 1、3） |
| Disconnect／Forget／Revoke | Forget（只删除本机数据）已实现；没有 Disconnect；吊销其他设备只能用命令行 | C40、P15–P17（阶段 2、3） |
| 多路线与连接监督 | R6：多路线探测、回退、退避、网络切换，401／403 是全局决定 | 复用，加入中继路线（阶段 4） |
| Host 管理服务的运行 | `alphaavatar host start` 在前台运行；systemd 只出现在部署文档中 | 桌面 Host 的服务控制（阶段 1） |
| 桌面安装与 Host 窗口 | 没有。只有 Linux x86_64 安装包，在终端中用 `curl … \| bash` 安装；没有 macOS、Windows 安装包，没有桌面应用，也没有本机窗口 | §61.4、§61.5 |
| Web App 的提供 | 只有开发服务器，生产环境中没有任何地方提供 Web 版本 | 由 Host 提供（§61.5.3） |
| 外网访问 | R6 只是多路线。中继、隧道、ACME、远程访问的开关和状态都没有 | 阶段 4 |
| 长操作幂等 | 只在内存中，保留最近 64 个，Host 重启后消失（§46.4） | 本批新增的修改都设计为"读取当前状态来对账"，不依赖这套记录（§61.6） |
| 主题 | 有颜色、状态颜色、字体、字号、间距、圆角、尺寸。没有材质、动效、减少透明度／减少动态效果，也没有浅色主题 | 各阶段随页面补齐，阶段 5 全面对照 |
| 真实平台 | §54.10 各项都未验收 | 阶段 1、5 |

### 61.4 正式交付平台（建议；见决定 1）

| 角色 | 平台 | 说明 |
| --- | --- | --- |
| 客户端 | iOS App（原生） | iPhone 只做客户端，不在手机上安装 Python Host |
| 客户端 | Web App | 由 Host 自己提供：在 Host 本机上通过 `http://127.0.0.1`（首台设备）；在外网通过中继的 HTTPS（ACME 证书）。局域网上 Host 使用自签证书，浏览器不信任，所以浏览器不走局域网路线 |
| 普通用户的 Host | macOS arm64（新增） | 签名并公证的安装包，加上 AlphaAvatar Host 应用：负责服务控制、本机授权窗口和系统认证。与你的 Mac + iPhone 验收路径、Figma D02 一致 |
| 服务器／高级用户的 Host | Linux x86_64（现有安装包） | 保留命令行路径（`host pair` 等）。没有图形会话，所以没有本机授权窗口 |
| 不支持 | Windows 上的 Host | Host 的执行监督依赖 POSIX。Figma D00 中的"Mac, Windows or Linux"需要修改 |

第二批在 macOS 上只需要基础包：管理服务不需要任何 Avatar 配置就能运行。能力的安装、模型和推理能否在 macOS 上运行，属于第三批 Setup，需要在那时核对。

### 61.5 首台可信授权入口

#### 61.5.1 流程（对应 Figma）

1. **安装并打开 AlphaAvatar Host（macOS）。** Host 应用注册并启动管理服务，菜单栏显示服务状态；服务启动不会启动 Avatar。"打开 AlphaAvatar"在默认浏览器中打开由 Host 提供的 Web App（`http://127.0.0.1:<port>/`）。
2. **浏览器中的 App 判断入口。** App 还没有保存任何 Host（D00 → O10）。它通过同源的 `/hello` 和身份文档发现自己正由一台 Host 提供：这台 Host 仍开放首台授权时进入 O12；已关闭时进入 O13，请已授权的设备发出邀请。
3. **O12 "Open approval"。** 先在本机保存客户端身份和请求记录：凭据、请求 ID、目标和阶段。保存失败进入 O41／O29，什么也不发送。保存成功后只发送一次本机请求，进入 O14，显示请求码和请求 ID。
4. **Host 应用中的决定。** Host 应用经本机 socket 长轮询得知新请求，打开本机授权窗口 O30。窗口显示 Host 身份、请求的客户端、请求码、请求 ID、申请的权限（管理此 Host、管理设备访问）及其影响。
   - Approve：先进入 O31 系统认证，成功后 Host 应用经本机 socket 记录批准，O32 → O37；
   - Reject：进入 O50；
   - 系统认证被取消（O35）或失败（O51）：都不做决定；
   - 记录结果未知：进入 O36，按同一个请求 ID 读取结果。
5. **App 读取结果并完成保存。**
   - O14 的 "Check approval" 只读取同一个请求：已批准 → O15，已拒绝 → O33，已撤回 → O39，未知 → O16；
   - O15 的 "Confirm & save" 用已保存的凭据确认，成功后进入 O28；确认结果未知进入 O23；
   - Host 已确认而本机记录保存失败时进入 O24，只重试本机记录。

#### 61.5.2 Host 契约（阶段 1 新增）

**本机首台请求**（路径名待定，例如 `PUT /api/pairing/local/{id}`）与配对请求共用同一个状态机和同一个存储，但没有配对码。只有同时满足以下条件时才接受：

- **只在回环上：** 请求经网络监听从回环地址到达，并且 `Host` 请求头也是回环地址，以防 DNS 重绑定。本机 socket 不用这个接口，因为它本来就是所有者。
- **首台授权开放：** 还没有任何设备持有 `pair`。此后请求返回 409 `bootstrap_closed`（O13）。
- **一次只有一个：** 同一时间只能有一个未决的本机请求。同一个 ID、相同内容得到同一个请求；同一个 ID、不同内容返回 `request_conflict`；已有未决请求时，另一个 ID 返回 409。
- **范围有限：** 申请的范围只能是 `manage` 和 `pair`。

其余规则：

- **查询、撤回、确认、吊销自己：** 沿用 `/api/pairing/requests/{id}` 和 `/api/devices/self/*`，不新增状态机。
- **决定：** 本机请求只能由所有者（本机 socket）批准或拒绝，持有 `pair` 的设备不能。批准以写入 `management.json` 为准，沿用现有"写入即提交"的语义。
- **开放状态：** 由一个公开的读取接口告知首台授权是否仍开放，只在回环上回答。
- **通知：** `GET /api/pairing` 增加按修订号的长轮询，供 Host 应用经本机 socket 使用。
- **不持久化未决请求：** Host 重启后请求消失，App 读到 `not_found`，进入 P10，由用户明确发起新请求。这与配对 v2 一致。
- **请求码：** 沿用配对 v2 的指纹，即由凭据哈希得出的 16 位十六进制。Figma 中的 6 位数字是一处偏差，见 §61.9。
- **能证明什么：** Host 无法证明一条回环 TCP 连接来自哪个系统用户或哪个应用。保护依靠以下几点：首台授权只在开放期间可用、一次只有一个未决请求、两边核对请求码、批准前在 Host 窗口中做系统认证，以及只能由所有者决定。同一系统用户下的恶意进程本来就能通过本机 socket 做任何事，不在这里的防护范围内。

#### 61.5.3 Host 提供 Web App（阶段 1）

- **提供方式：** 管理服务在 `/` 下提供 App 的 Web 导出（静态文件）。
  - 页面路由回退到 `index.html`；`/api/` 和 `/hello` 从不回退；
  - 带 CSP 和 `frame-ancestors 'none'`；带哈希的资源长期缓存。
- **同源：** App 与 Host 同源调用 API，不需要 `management.origins`；Web App 的版本与提供它的 Host 一致。
- **位置：** 导出放在 Linux 包和 macOS 包中，由 CI 用 pnpm 构建，与平台无关。设置 `management.app`（绝对路径）可以改用其他目录，默认使用包内的导出。

#### 61.5.4 Host 应用（macOS，阶段 1.2）

- **形式：** 菜单栏应用（Swift），放在 `packaging/macos/`（构建脚本和 Swift 包），不另建平行的业务目录。
- **服务控制：** 用 SMAppService 注册登录项，运行包内的 `alphaavatar host start`，Avatar 不随之启动。菜单显示服务状态，并提供启动、停止和打开日志；对应 S00–S03、E19–E21 中本机的部分。
- **本机授权窗口：**
  - WKWebView 显示 App 代码库中的 Host 窗口页面，与 App 共用组件和 Brand System；
  - 页面来自应用包内的 Web 导出，经自定义 scheme 提供，不从网络加载；
  - 页面经消息桥调用 Host 应用，由 Host 应用经本机 socket（所有者）读取请求并记录决定；
  - 批准前，Host 应用用 LocalAuthentication（`deviceOwnerAuthentication`：Touch ID 或系统密码）验证本机操作者。认证通过只是继续的前提；授予哪些权限，仍是窗口中展示、由 Host 记录的决定；
  - 在普通浏览器中打开这些页面时没有消息桥，页面只提示到本机的 AlphaAvatar Host 中打开。
- **安装与升级：** 签名并公证的 DMG（Developer ID）。应用主目录默认是 `~/Library/Application Support/AlphaAvatar/`；升级只替换应用，主目录与 Host 身份不变。
- **构建：** CI 增加 macOS（arm64）任务，打包 uv 管理的 CPython、基础包、Web 导出和 Swift 应用；签名和公证需要 Apple 账户凭据（决定 2）。

#### 61.5.5 Linux

服务器继续使用命令行路径。Linux 上没有不需要 root 安装策略的系统认证，所以本版本不提供本机授权窗口；有图形桌面的 Linux 是否要支持，见决定 1。

### 61.6 外网连接方案（阶段 4）

在 §30.4、§31.2.3 的基础上落实如下。

**组成：**

| 部分 | 职责 |
| --- | --- |
| 中继 | 新组件，Python asyncio，独立部署，以容器镜像交付；自托管使用同一个镜像。控制通道：Host 用身份密钥签名中继的随机数，注册 `<host_id>.<中继域名>`，断线后重连。数据通道：在 443 端口读取 ClientHello 中的 SNI 和 ALPN，按路由名把原始字节放进对应 Host 隧道中的一个流，并加上 PROXY v2 头。**不终止 TLS** |
| Host `access/relay.py` | 维护隧道，把收到的流交给与局域网相同的 TLS 处理路径；PROXY 头只在隧道流上接受 |
| 证书 | Host 用 ACME TLS-ALPN-01 为自己的路由名申请证书。这经透传即可完成，中继不需要 DNS 写入接口，因此取代 §30.4.5 中的 DNS-01。证书使用 Host 现有的 TLS 密钥，原生 App 固定的公钥不变；私钥只在 Host 上。收到 ALPN 为 `acme-tls/1` 的 ClientHello 时，Host 用挑战证书应答 |
| App | 中继路线是 Host 签名文档中的一条路线，由 R6 的多路线监督使用，不另建连接监督 |

**开关与状态：**

- **设置：** 远程访问是一项声明式设置（开启与否；中继为默认或自托管地址），通过 API 在 `base_revision` 之上写入。
- **状态：** 单独读取，分为：
  - off；
  - preparing：正在注册或申请证书；
  - ready：注册成功、证书有效，并且中继已从外部经透传验证过 `/hello` 和身份；
  - needs_attention：已知失败，附原因；
  - offline。
- **结果未知（RA07）：** 读取设置和状态来对账，不依赖持久化的操作记录。

**默认与自托管：** 默认中继地址只在 Host 的远程访问默认值中定义一处。自托管通过设置替换，按 RA09–RA12 先验证新中继，再切换。

**恢复：**

- 中继断开：Host 退避重连，并重新注册；
- Host 重启：按设置自动重新开启；
- App 重启或网络切换：由 R6 的路线探测处理；
- 证书：到期前 30 天续签；续签失败时保留旧证书，并显示 needs_attention。

**不变的保证：**

- 中继只能看到 TLS 和 SNI；Host 身份、设备授权和传输信任都不变；
- 原生 App 固定公钥；Web 依赖证书机构的证书加挑战签名（§30.4.3）；
- `proxy_certificate` 仍是默认关闭的高级设置，不算端到端透传；
- 中继只承载管理接口；实时媒体仍走 RTC，属于第四批。

**待定与交付：**

- 开启或关闭远程访问需要哪个权限范围（RA10），在阶段 4 确定。
- 交付物：中继镜像和部署说明、Host 隧道与 ACME、App 页面。部署安排经你确认后，再做真实外网验证。

### 61.7 阶段计划（细化）

| 阶段 | 内容 | 本机可以验证的 | 需要的外部条件 |
| --- | --- | --- | --- |
| 1.1 | Host 的本机首台请求；Host 提供 Web App；App 的 O10–O16、O28、O41，以及 Host 窗口页面（消息桥用测试替身） | pytest、jest、真实 Host 集成、headless 浏览器（由测试扮演 Host 应用，经本机 socket 批准） | 无 |
| 1.2 | macOS 基础包、Host 应用（服务控制、本机授权窗口、系统认证）、签名与公证、CI 的 macOS 任务 | CI 的 macOS 运行器能构建、运行单元测试 | Apple 账户凭据（决定 2）；界面与 Touch ID 在你的 Mac 上验收 |
| 2 | 邀请（P00–P02、P18）、审批（P03–P05、P13）、过期与作废（P06、P09）、设备与吊销（P12、P14–P17）、权限不足（P08）；App 内扫码（C16–C18）；链接与粘贴入口一致；桌面 Host 在局域网监听（决定 6）；两台 Host、多台设备之间的隔离 | 真实 Host 集成、浏览器 | iPhone 验收需要 1.2 和 iOS 构建 |
| 3 | O41、O24 的对照；保存位置迁移 O42–O47（日志、读回、切换、清理）；Disconnect（C40）、Forget（C41）、Revoke 的实际效果；进程重启、前后台、网络切换 | 本机 | 真实浏览器、iPhone |
| 4 | 中继、隧道、ACME；远程访问的设置与状态（RA00–RA12、N00–N03）；自托管；可部署的交付物 | 临时中继、本地 ACME 测试服务（Pebble） | 部署安排（决定 3–5）；真实外网验证 |
| 5 | 四种尺寸的对齐、Brand System 的材质与动效、无障碍；安装与升级（Linux、macOS、iOS）；真实 iPhone、真实浏览器、局域网与蜂窝网络；证据整理 | 部分 | 全部真实平台 |

### 61.8 阶段 1 的实施方案

#### 61.8.1 阶段 1.1（review 通过后先做）

**Host（`avatar-host`）：**

| 模块 | 修改 |
| --- | --- |
| `components/pairing/` | 本机首台请求：创建条件、同时只有一个未决、范围限制；开放状态；`PairingView` 的修订号与长轮询 |
| `security/access.py`、`security/enums` | 新增的动作：本机请求（公开，但只在回环上）、开放状态；本机请求的决定只由所有者做出 |
| `access/` 或 API 中间件 | 判断回环（对端地址和 `Host` 请求头） |
| `api/routes.py`、`api/schemas/pairing.py`、`contract.json` | 新接口与模型；语义修订号递增；用 `scripts/protocol/export.py` 重新导出 |
| `access/` 中新增的 Web App 提供 | 静态文件、路由回退、安全头；设置 `management.app` |
| `cli/commands/host.py` | `host pair` 把本机请求与配对请求列在一起，可用 `--approve` 批准（高级路径） |
| `packaging/linux/build.sh`、`linux-package.yml` | 包含 Web 导出（需要 Node 和 pnpm） |
| `docs/cli/host(-zh).md` | 本机首台请求、Web App、权限 |

**App（`avatar-app`）：**

| 模块 | 修改 |
| --- | --- |
| `services/pairing/pairing.ts` | 本机请求与邀请配对共用同一个状态机和恢复（unsent → sent → approved → confirmed，结果未知时按同一个 ID）；首台设备申请 `manage` 和 `pair` |
| `services/hosts/` | 发现同源的 Host（`/hello` 和身份文档）；本机路线（回环上的 http） |
| `platform/`（新增 Host 窗口的消息桥接口） | 在普通 Web 页面中不可用 |
| `screens/onboarding/` | 修订 D00；新增 O10、O11（iOS）、O12–O16、O28、O41；Host 窗口页面 O30–O40、O50、O51（只在消息桥后面可用） |
| `app/`、`protocol/generated.ts`、README（中英） | 新路由；由 Host 契约生成；首台授权的说明 |

**验证：**

- **Host（pytest）：**
  - 回环判定：IPv4 和 IPv6 回环、伪造的 `Host` 请求头、非回环来源；
  - 开放与关闭：已有持有 `pair` 的设备后返回 409；
  - 同时只有一个未决请求；同一个 ID 重发、内容冲突；
  - 范围只能是 `manage` 和 `pair`；只有所有者能做决定；批准写入失败时不批准；
  - Host 重启后，已批准的设备仍能确认，未决请求返回 `not_found`；
  - 长轮询；
  - 静态文件提供：路由回退、`/api/` 不回退、路径穿越、安全头；
  - 契约导出。
- **App（jest）：**
  - 本机请求的状态机：保存失败时不发送；提交结果未知；批准、拒绝、撤回；确认结果未知；本机记录失败时只重试本机；
  - 页面测试；
  - Host 窗口页面（消息桥用替身）：系统认证被取消或失败时不做决定；记录结果未知时去查询。
- **真实 Host 集成（本机、临时主目录）：**
  - 由 Host 提供 Web 导出；headless 浏览器从 `http://127.0.0.1:<port>/` 走完 O12 → O14 →（测试扮演 Host 应用，经本机 socket 批准）→ O15 → O28；
  - 拒绝；等待期间 Host 重启；首台授权关闭后显示 O13。
- **变异检查。**
- **本机无法验证：** macOS、Touch ID、Host 应用，留在阶段 1.2。

#### 61.8.2 阶段 1.2（1.1 通过后）

- **`packaging/macos/`：** arm64 基础包（与 Linux 包使用同一套清单逻辑）、Swift 应用、DMG、签名与公证。
- **CI：** 新增 macOS 任务，负责构建，运行 Swift 单元测试，并用包内的 `alphaavatar host start` 做冒烟检查。单元测试覆盖：本机 socket 客户端；消息桥只接受自定义 scheme 的页面；批准前必须通过系统认证。
- **在你的 Mac 上验收：**
  - 安装 DMG → 打开 Host 应用 → 服务运行 → 浏览器中的 App 申请授权 → Touch ID → 已保存；
  - 拒绝、取消认证、关闭窗口、Host 重启；
  - 升级：替换应用后身份不变。

### 61.9 Figma 对照（2026-12-06 读取）

| 节点 | 结论 | 说明 |
| --- | --- | --- |
| Onboarding 本机授权：O10–O16、O30–O40、O50–O51（Laptop：4485:10557–4485:10873、4526:12158、4526:12210） | 尚未实现 | 阶段 1。流程契约 4574:18241 和路由契约 4518:97923 与本方案一致 |
| Onboarding 保存：O24、O29、O41–O49 | 尚未实现；O41 对应现有的 `not_requested` | 阶段 1（O41）、阶段 3 |
| Onboarding 邀请接入：C16–C26、O20–O27 | 部分已实现：C19–C26 在第 6、7 步完成；扫码 C16–C18 尚未实现 | 阶段 2 |
| Host Overview：P00–P18 | 尚未实现 | 阶段 2 |
| Host Overview：RA00–RA12、N00–N03 | 尚未实现 | 阶段 4 |
| Host Overview：S00–S03 | 尚未实现；S02（到 Host 上启动）的说明已有 | 阶段 1.2（本机部分） |
| C40 Disconnect、C41 Forget | C41 已实现，C40 尚未实现 | 阶段 3 |
| Brand System（4:4；变量集合 Theme Light/Dark、Product UI、Motion Full/Reduced） | 存在偏差 | App 主题缺少材质、动效，以及减少透明度和减少动态效果 |

**交给设计方的偏差：**

1. **D00（Large 2540:3401 等）：** 写着"Mac, Windows or Linux"，但不支持 Windows。
2. **D01（Laptop 2497:14961）：** 第 3 步要求 `alphaavatar host start`、`host pair`。阶段 1 之后，普通用户路径改为图形界面，命令行作为服务器的高级路径。
3. **O30（Laptop 4526:12158）：** "Client client-local-01 · This OS user"——Host 无法证明回环连接来自哪个系统用户。应改为"这台电脑上的客户端"，由请求码核对。
4. **请求码与请求 ID：** 设计中请求码是 6 位数字（"714 206"），配对 v2 实现的是 16 位十六进制指纹；请求 ID 显示为 `local-021`，实际有 22 个字符。需要设计方按实现调整；如果要改请求码格式，由你决定。
5. **O13（Laptop 4485:10732）：** 拥有 `pair` 的设备全部丢失后的恢复路径没有设计，目前只能用命令行。
6. **H05（2529:17200）和"01 · Implementation boundary"（3912:5673）：** 仍写着基线 `f7cc5b7b`、"Step 6 · Current delivery"，已经过时；其中 `pair` 相关界面写为"optional later UI"，第二批起已是必需。

**尚未实际验证：** Figma 原型的实际点击（按要求不接管 Figma）；各页面在真实平台上的表现。

### 61.10 需要你决定的事项

1. **交付平台**（§61.4）：
   - 普通用户的 Host 是否定为 macOS arm64；
   - Linux 是否保持服务器与命令行路径；
   - 是否确认不支持 Windows；
   - 有图形桌面的 Linux 是否也需要本机授权窗口（建议本版本不做）。
2. **Apple 账户：**
   - Host 应用的 Developer ID 签名与公证（App Store Connect API 密钥作为 CI 机密）；
   - iPhone 验收用的 iOS 构建方式：TestFlight，或者你在 Mac 上用 Xcode 构建；
   - 正式的 Bundle ID（现在是开发值 `io.alphaavatar.app.dev`）。
3. **中继域名：** 两个现有域名 `alphaavatar.ai`、`alphaavatar.io` 的 DNS 都在阿里云 DNS。可选方案：
   - 建议：单独注册一个域名，使 Cookie 和证书额度与主站隔离；
   - 或者用 `relay.alphaavatar.io` 一类子域名：与它共享 Let's Encrypt"每个注册域名每周 50 张新证书"的额度，而且任何 Host 的页面都能为 `.alphaavatar.io` 设置 Cookie。
4. **中继服务器：**
   - 运营方、云服务商与地域：在中国大陆的地域，用 443 端口提供服务需要 ICP 备案；香港或境外地域不需要；
   - 规格：初期 2 vCPU／2 GB，按 §30.4.5 估计每月 10–20 美元，未经实测；
   - 网络：公网 IPv4（最好也有 IPv6），入站 443/TCP；
   - 谁负责监控和维护。
5. **证书：** Let's Encrypt，用 TLS-ALPN-01，每台 Host 有自己的 ACME 账户；开启远程访问时需要向用户说明 Let's Encrypt 的订阅者协议。额度按每周新增的 Host 数估计，必要时申请提额。
6. **桌面 Host 默认在局域网监听**（使用自带的 TLS 证书），让 iPhone 在家里直连；服务器默认仍只在回环上监听。macOS 会询问是否允许传入连接。
7. **Web App 由 Host 提供**（§61.5.3）：v0.7.0 不另外部署公共的 Web App。

### 61.11 本环境的限制

- **平台：** 只有 Linux x86_64，没有 Mac、Xcode 和 iPhone。Swift 只能在 Linux 工具链上做类型检查，不能编译 AppKit、LocalAuthentication 和 WKWebView。阶段 1.2 的构建依靠 CI 的 macOS 运行器，界面和 Touch ID 只能在你的 Mac 上验收。
- **网络与部署：** 不部署，也不改变开发机的网络入口；中继的真实外网验证要等部署安排确认之后。
- **凭据：** 没有使用仓库根目录的 `.env.*`。

### 61.12 下一步

停在阶段 0，等待 review。收到继续的指令后，实施阶段 1.1。本轮只新增了本日志，并更新了第一批日志开头的"下一步"一行，没有修改代码。
