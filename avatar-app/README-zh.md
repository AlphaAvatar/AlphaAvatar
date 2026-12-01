# AlphaAvatar App

连接并管理 AlphaAvatar Host 的客户端，用同一套 TypeScript + React Native（Expo）代码覆盖 Web 和
iOS。目前仍在开发中：已有 App 的基础框架、Host 管理 API 的客户端、已保存的 Host 列表和 App 为它们
保存的秘密、对所选 Host 的连接监督、通过邀请配对，以及 iOS 上自己的 HTTP 传输层。页面只有配对所需的
几个，App 的页面在后续步骤中加入。尚未发布可安装的 App。

## 📦 包结构

```text
avatar-app/
├── app.config.ts        # Expo 配置；版本取自 package.json
├── package.json         # 依赖和脚本；"version" 由 VERSION 写入
├── pnpm-lock.yaml
├── modules/
│   └── alphaavatar-transport/  # iOS：基于 URLSession 的 Host 传输层（Swift）
├── scripts/
│   └── protocol.mjs     # 从 Host 的契约生成 src/protocol/generated.ts
├── src/
│   ├── app/             # 路由（Expo Router）与页面组合；根布局取得运行时
│   ├── screens/         # 按功能组织的页面（onboarding/、pairing/），各自的专用组件放在 components/
│   ├── components/      # 多个功能共用的界面组件
│   ├── theme/           # 颜色、字号、间距
│   ├── services/        # App 的运行时（runtime.ts、app-runtime.ts）；已保存的 Host 与管理面客户端
│   │                    # （hosts/）、连接监督（connection/）、配对（pairing/）；react.tsx 把它们借给页面
│   ├── protocol/        # Host 的管理协议（generated.ts）与版本、邀请、地址、秘密值：类型与校验
│   └── platform/        # 平台边界：HTTP、存储、时钟、前后台、App 自身的信息
└── tests/
    ├── unit/、screens/  # 不联网，也不启动 Host
    ├── http/            # 在本地服务器上走真实 HTTP：重定向、截止时间、取消
    ├── storage/         # 基于 IndexedDB 和 WebCrypto 的 Web 秘密存储
    ├── lint/            # 各层之间的导入规则，按 ESLint 实际套用的方式检查
    ├── protocol/        # 生成器：产物是最新的、生成结果稳定、遇到读不懂的写法就失败
    ├── contract/        # 从真实 Host 记录的应答
    └── integration/     # 对着本仓库启动的真实 Host
```

各层之间的导入关系由 ESLint 检查（`eslint.config.js`，每个目录一条完整的规则），并由 `tests/lint` 测试：路由负责组合，不受限制；页面和共享组件只能经 `services/react` 使用服务（其他服务模块只能导入类型），不能直接使用平台层；服务、平台和协议都不依赖页面、组件、路由或视觉规范；平台不依赖服务；协议和视觉规范不依赖 App 的其他部分。

## 开发

需要 Node.js 22.13 及以上（22.x 或 24.x）和 pnpm 10；`corepack enable` 会按 `package.json` 中写明的版本提供 pnpm。

```bash
cd avatar-app
pnpm install --frozen-lockfile
pnpm web                 # 在开发服务器中运行 Web 版本
pnpm typecheck && pnpm lint && pnpm test
pnpm build:web           # 把 Web 版本构建为 dist/ 中的静态文件
pnpm protocol            # 从 Host 的契约生成 src/protocol/generated.ts；--check 只检查是否最新
```

管理协议只有一个来源：Host 的协议模型。由它们导出的契约（`avatar-host/alphaavatar/host/service/management/api/contract.json`，在仓库根目录运行 `python scripts/protocol/export.py` 写出）包含每个接口、每个模式和协议修订；`pnpm protocol` 从它生成 App 的 zod 校验、类型和接口表，不依赖其他工具，遇到读不懂的模式写法就失败。两者都放在仓库中，并由 CI 检查是否最新：改了 Host 的模型，先导出，再生成。每个 `/api/` 请求都携带本 App 的发布版本（package.json，来自 `VERSION`）和协议修订；iOS 构建编号（`ALPHAAVATAR_IOS_BUILD_NUMBER`）和构建自身的标识（`ALPHAAVATAR_BUILD_ID`）在构建处设置，只用于诊断。

App 从不跟随 Host 地址返回的重定向，所以发给这个 Host 的内容不会到达别的地址。React Native 自带的 `fetch` 会在 App 能拒绝之前就跟随重定向，因此在 iOS 上，Host 调用经由 App 自己的传输层（`modules/alphaavatar-transport`，基于 URLSession），它在跟随之前拒绝重定向；`fetchTransport()` 在那里拒绝创建。

## App 的运行时

每个 JS 运行环境有一个运行时（`services/runtime.ts`，由根布局经 `services/app-runtime.ts` 创建）。它拥有各项服务（已保存的 Host、所选 Host 的连接监督、配对），以及服务所用的平台资源（Host 传输层、秘密存储）。服务借用共享资源，不能关闭它们；页面经 `services/react.tsx` 借用服务，因此切换页面既不创建也不停止任何东西。启动按顺序进行：打开传输层、加载已保存的 Host、开始连接监督、继续等待保存下来的配对请求。关闭顺序相反：先是配对（可能带回一次性令牌的查询，以及正在保存的令牌，都等它们结束），然后是连接监督、已保存的 Host（已接受的操作等它们结束）、传输层（进行中的请求随之结束），最后是秘密存储。尚未保存的令牌在关闭时会再试一次；仍然保存不了，关闭就报告失败，不再提供"重试保存"。如果保存结果未知，令牌可能其实已经写入：当时或下次启动时，会先按 Host 给出的设备 ID 核对这台设备上有没有这枚令牌，再决定是否要求重新配对；Host 回答"令牌已交付"并不说明它已丢失。启动失败时，已开始的部分都会结束；启动期间关闭会让启动停下；重复关闭是同一次关闭；某一部分关闭失败，不影响其他部分关闭。开发时 Fast Refresh 替换运行时，新的运行时要等被替换的都关闭后才启动，因此同一个配对不会被等待两次。运行时做的任何事都不会改变 Host：它从不停止 Host 或其 Avatar。

在 iOS 上，每个传输实例都是原生侧的一个所有者，有自己的 ID，并归属于所在的 JS 运行环境：它的请求 ID 在整个模块内唯一，只有它自己能取消或关闭自己的请求和 URLSession。JS 重载后，新运行环境打开的第一个传输实例会回收上一个运行环境在原生侧留下的一切；模块销毁时，也会回收它服务过的运行环境；同一运行环境中的第二个传输实例不会影响第一个。

## 已保存的 Host 与秘密

已保存 Host 的名称、地址、已确认的身份和传输信任是普通记录（AsyncStorage）。它的设备令牌和配对密钥是秘密，各自绑定到签发时的 Host 身份和地址，只保存在平台的秘密存储中：

- **iOS：** 钥匙串，设备首次解锁后可读，只存在本机，不随 iCloud 同步。
- **Web：** 用保存在 IndexedDB 中的一把不可导出的 WebCrypto 密钥以 AES-GCM 加密。令牌默认只保留到本次浏览器会话结束，用户可以选择让这个浏览器记住它。没有 IndexedDB 或 WebCrypto 的页面不保存秘密，而不是改存一份较弱的副本。

对已保存 Host 的每次修改都在同一把互斥锁下进行（浏览器的多个标签页之间用 Web Locks），并且从存储中的现状出发，所以仍显示着已忘记 Host 的标签页无法让它恢复。没有 Web Locks 的浏览器不保存 Host 列表，以免被其他标签页覆盖。令牌与它的详情一起替换，不会与旧的混用。修改失败时会说明结果是未修改、部分完成，还是在下次加载前未知。

修改 Host 的地址后，它的令牌会被扣留，直到在新地址上确认是同一个 Host 身份。忘记 Host 只从这台设备上删除它的记录和秘密：在 Host 上吊销之前，这台设备仍处于已配对状态，Avatar 也继续运行。

## 与所选 Host 的连接

连接监督跟随列表中选中的 Host。每次检查先在不带令牌的情况下询问 Host 的版本和是谁在应答，再带上令牌读取 Host 的状态和配置：

1. 地址是否可达，Host 的发布版本和协议修订是否与本 App 相同（`GET /hello`，不携带任何秘密）。
2. 传输是否可信：系统或浏览器信任的 HTTPS，或者只在本机上的明文 HTTP；是否是记录中的 Host（`host_id` 是公开的标识，比对一致也不显示为"已验证"）。
3. 只有这时才读取并发送设备令牌。

发布版本不同时，App 说明该升级哪一方（Host 或 App）；发布版本相同、协议修订不同，是开发构建不一致，需要用匹配的版本和协议重新构建；读不到 Host 的版本（没有 `/hello`，或者 App 读不懂它的应答）时，说明无法确认兼容性，也不会改用旧接口。这几种情况下令牌都保留，不发送，也不当作被拒绝；之后只重新询问 `/hello`，Host 升级后会自动恢复。`/hello` 返回服务器错误（Host 出错或正在重启，或者前面的代理返回错误）并不说明 Host 的版本：它和其他故障一样按退避重试，在 Host 正常应答之前不发送任何秘密。

App 分别显示以上各项，以及 Avatar 的状态和作为事实的配置情况（运行中配置的来源、bundle、默认 bundle、最近一次失败、是否需要重启）。从未读取的保持未知；连接断开前读取的标为"上次看到"。

401 会停止需要鉴权的读取，并删除被拒绝的令牌；403 表示令牌缺少相应的权限，令牌保留。地址上换成了别的 Host、Host 尚未在当前地址上得到确认、或者经明文 HTTP 连接另一台机器时，令牌一律扣留。没有变化时检查逐渐放缓，Host 不应答时按退避重试，App 在后台时暂停。App 只读取：重连不会重发启动、停止或保存，断开连接也不会停止 Host 上的任何东西。

## 配对

Host 的用户运行 `alphaavatar host pair`：它显示一个二维码和其中的邀请链接，手机相机扫码后会在 App 中打开（也可以粘贴链接，或者手动输入地址和配对码）。邀请包含访问 Host 的地址、配对码及其到期时间、Host 的 ID 和指纹，以及 Host 自己的证书的公钥；不含任何令牌。邀请不是网络通道：设备必须能访问那个地址，可以在同一网络中，也可以通过 Host 所有者提供的安全远程地址。

App 先核对再请求，并说明哪一项没通过：地址不可达；Host 的版本与本 App 不同（只发送了 `/hello`，没有发送配对码或密钥）；传输不可信（证书既不是系统信任的，公钥也与邀请中的不一致；手动输入地址时，由用户与电脑屏幕上的公钥核对）；应答的不是邀请中的 Host；或者请求被拒、未获批准。之后只请求一次 `manage` 权限，显示两边屏幕都要核对的指纹，并在 App 打开期间等待批准。停止等待只在这台设备上停止：请求会留在 Host 上，直到过期或被处理。令牌只交付一次，存入秘密存储，并且只为发出请求时的那个 Host 保存：等待期间已保存 Host 的地址、身份或证书公钥变了，就不保存。存储失败时，趁令牌还在内存中重试保存。之后选中这个 Host，开始连接监督。等待中的请求在 App 重启后，仍保留它发往的目标以及令牌是否长期保存的选择，并且只在这个目标继续等待：已保存 Host 的地址、身份或证书公钥变了，就丢弃这个请求，它的密钥不会发往任何地方。请求或令牌还在处理中（包括还没返回的应答）时收到的新邀请，会等这一步结束后再处理，App 会提示。

在 iOS 上，固定了公钥（邀请中的，或用户确认过的）的 Host 只按这把公钥（SPKI）信任，不管证书由谁签发：同一公钥续签，或改用 CA 签发的证书，照常连接；换成另一把公钥，即使证书受系统信任，也在握手时拒绝，任何内容都不会发出，令牌扣留到用户确认为止。没有固定公钥的 Host 按系统的方式校验（证书链与主机名）。证书公钥与 Host 的 ID 分开显示：公开的 `host_id` 一致不是密码学证明。浏览器只接受它自己信任的证书：Host 自己的证书在浏览器中无法连接，远程 Host 需要浏览器信任的证书。

`pnpm test:integration` 让管理面客户端、连接监督和配对对着真实的 Host 运行：在临时应用目录中执行
`alphaavatar host start`，使用仓库的 `.venv`（或 `ALPHAAVATAR_BIN` 指定的命令）。它不需要
Avatar 配置、模型或付费服务。设置 `ALPHAAVATAR_RECORD_FIXTURES=1` 时，会重新记录 Host 的应答，
供契约测试使用。

iOS 版本在装有 Xcode 的 Mac 上构建：`pnpm ios` 根据 `app.config.ts` 生成原生工程（包括 App 自己的传输层模块）并运行开发
构建。模拟器、真机和分发的步骤见 [CONTRIBUTING](../CONTRIBUTING-zh.md#app-开发)。

## 边界

Host 及其配置、生命周期和管理 API 归 [Avatar Host](../avatar-host/README-zh.md) 所有；App 只通过
这套 API（[host](../docs/cli/host-zh.md)）访问 Host，不另起第二个后端。Host 不依赖 App 运行。
App 的版本就是仓库的 `VERSION`，由 `scripts/maintenance/version.py` 写入 `package.json`。
