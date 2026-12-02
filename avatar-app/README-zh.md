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

每个 JS 运行环境有一个运行时（`services/runtime.ts`，由根布局经 `services/app-runtime.ts` 创建）。它拥有各项服务（已保存的 Host、所选 Host 的连接监督、配对），以及服务所用的平台资源（Host 传输层、秘密存储）。服务借用共享资源，不能关闭它们；页面经 `services/react.tsx` 借用服务，因此切换页面既不创建也不停止任何东西。启动按顺序进行：打开传输层、加载已保存的 Host、开始连接监督、继续保存下来的配对。关闭顺序相反：先是配对（正在进行的直接放弃：之后需要的一切在发出之前就已保存），然后是连接监督、已保存的 Host（已接受的操作等它们结束）、传输层（进行中的请求随之结束），最后是秘密存储。启动失败时，已开始的部分都会结束；启动期间关闭会让启动停下；重复关闭是同一次关闭；某一部分关闭失败，不影响其他部分关闭。开发时 Fast Refresh 替换运行时，新的运行时要等被替换的都关闭后才启动，因此同一个配对不会被等待两次。运行时做的任何事都不会改变 Host：它从不停止 Host 或其 Avatar。

在 iOS 上，每个传输实例都是原生侧的一个所有者，有自己的 ID，并归属于所在的 JS 运行环境：它的请求 ID 在整个模块内唯一，只有它自己能取消或关闭自己的请求和 URLSession。JS 重载后，新运行环境打开的第一个传输实例会回收上一个运行环境在原生侧留下的一切；模块销毁时，也会回收它服务过的运行环境；同一运行环境中的第二个传输实例不会影响第一个。

## 已保存的 Host 与秘密

已保存的 Host 是一个 Host 身份（身份密钥、`host_id`、指纹、见过的最高文档序号），通过一个可以变化的地址访问，并附带最近一次连接核对时的传输信任（固定公钥的连接，是它签名的文档列出的 TLS 公钥）。这些是普通记录（AsyncStorage）。设备的凭据由设备在配对时自己生成，是秘密：绑定到它为之生成的 Host 身份（而不是地址），连同配对请求的内容一起，只保存在平台的秘密存储中：

- **iOS：** 钥匙串，设备首次解锁后可读，只存在本机，不随 iCloud 同步。
- **Web：** 用保存在 IndexedDB 中的一把不可导出的 WebCrypto 密钥以 AES-GCM 加密。凭据默认只保留到本次浏览器会话结束，用户可以选择让这个浏览器记住它。没有 IndexedDB 或 WebCrypto 的页面不保存秘密，而不是改存一份较弱的副本。

对已保存 Host 的每次修改都在同一把互斥锁下进行（浏览器的多个标签页之间用 Web Locks），并且从存储中的现状出发，所以仍显示着已忘记 Host 的标签页无法让它恢复。没有 Web Locks 的浏览器不保存 Host 列表，以免被其他标签页覆盖。凭据每次都写到一个新名字下，由记录指明正在使用的那一个及其配对进行到哪一步（`unsent`、`sent`、`approved`、`confirmed`、`leaving`），两者一起变化。修改失败时会说明结果是未修改、部分完成，还是在下次加载前未知。早先开发版本保存的 Host（Host 发放的令牌）读作没有，其秘密被删除。

修改 Host 的地址时，它的身份和凭据保持不变：同一身份在新地址上证明自己之后，凭据才发往那里。地址上出现另一把身份密钥就是另一个 Host，永远得不到这份凭据。忘记 Host 只从这台设备上删除它的记录和秘密：在 Host 上吊销之前（或设备离开、撤回请求或吊销自己之前），这台设备仍处于已配对状态，Avatar 也继续运行。

## 与所选 Host 的连接

连接监督跟随列表中选中的 Host。每次检查先在不带任何秘密的情况下询问 Host 的版本和身份，再在这条连接上证明身份，然后带上凭据读取 Host 的状态和配置：

1. 地址是否可达，Host 的发布版本和协议修订是否与本 App 相同（`GET /hello`）。
2. 是否是记录中的 Host：由它的身份密钥签名的文档（`GET /api/host/identity`），在有效期内，并且不比见过的旧。传输必须可信：系统或浏览器信任的 HTTPS、身份列出的公钥，或者只在本机上的明文 HTTP。iOS 能看到每条连接的 TLS 公钥：不管证书由谁担保，文档都必须列出这把公钥，此后这条连接固定到它。更新的文档序号和公钥会被记录下来。
3. 只有这时才读取凭据，并且只发送已确认的凭据：紧接在身份签名的新挑战之后，挑战绑定到这条连接（iOS 上是连接固定的 TLS 公钥；浏览器看不到公钥，绑定访问的来源，Host 只在它是自己的路由之一时才签名），带凭据的每个请求都只走同一把公钥。

发布版本不同时，App 说明该升级哪一方（Host 或 App）；发布版本相同、协议修订不同，是开发构建不一致，需要用匹配的版本和协议重新构建；读不到 Host 的版本（没有 `/hello`，或者 App 读不懂它的应答）时，说明无法确认兼容性，也不会改用旧接口。这几种情况下凭据都保留，不发送，也不当作被拒绝；之后只重新询问 `/hello`，Host 升级后会自动恢复。`/hello` 返回服务器错误（Host 出错或正在重启，或者前面的代理返回错误）并不说明 Host 的版本：它和其他故障一样按退避重试，在 Host 正常应答之前不发送任何秘密。

App 分别显示以上各项，以及 Avatar 的状态和作为事实的配置情况（运行中配置的来源、bundle、默认 bundle、最近一次失败、是否需要重启）。从未读取的保持未知；连接断开前读取的标为"上次看到"。

401 会停止需要鉴权的读取，并删除被拒绝的凭据；403 表示凭据缺少相应的权限，凭据保留。地址上是另一个身份、文档过期或被重放、挑战没有绑定到这条连接、或者经明文 HTTP 连接另一台机器时，凭据一律扣留。没有变化时检查逐渐放缓，Host 不应答时按退避重试，App 在后台时暂停。App 只读取（并请身份对挑战签名）：重连不会重发启动、停止或保存，断开连接也不会停止 Host 上的任何东西。

## 配对

Host 的用户运行 `alphaavatar host pair`：它显示一个二维码和其中的邀请链接，手机相机扫码后会在 App 中打开（也可以粘贴链接，或者手动输入地址和配对码）。邀请包含 Host 的身份密钥、配对码及其到期时间、访问 Host 的路由，以及 Host 自己的证书的公钥；不含任何凭据。邀请不是网络通道：设备必须能访问那个地址，可以在同一网络中，也可以通过 Host 所有者提供的安全远程地址。

App 先核对再请求，并说明哪一项没通过：地址不可达，或应答了错误；Host 的版本与本 App 不同（只发送了 `/hello`，没有发送配对码或凭据）；身份没有得到证明（文档不是邀请中的身份密钥签名的、已过期，或比见过的旧）；传输不可信；或者应答的不是邀请中的 Host。手动输入地址时，由用户把 App 找到的身份指纹与电脑屏幕上的核对。之后 App 生成请求 ID 和凭据，连同配对码、名称和权限范围先保存好，再请身份对新挑战签名，然后用自己的请求 ID 发送 `manage` 请求和凭据的哈希。应答丢失时请求仍保留，之后按原样再次发送：Host 找到的是同一个请求；只有 Host 对请求本身的拒绝（配对码错误、没有配对码、ID 冲突、请求无效）才会丢弃它，之前的身份或挑战请求被拒绝都不会，版本与本 App 不同绝不会，而是说明问题并等版本一致。App 显示两边屏幕都要核对的指纹，在 App 打开期间等待，每次查询之前都先做一次挑战；请求是否过期以 Host 的应答为准，绝不按这台设备的时钟判断。批准后，设备用凭据确认，然后选中这个 Host，开始连接监督。期间 Host 重启时它已不知道这个请求：已被批准的设备仅凭凭据即可确认，未被批准的则被告知无此设备。

停止等待只在这台设备上停止；撤回则请 Host 处理：等待中的请求被撤回；如果先被批准，批准有效，设备转而吊销自己。没有得到应答时，离开所需的内容保留下来，之后继续。每一步都先保存再执行，所以重启后从原来的位置继续（再次发送、等待、确认或离开），并且只对凭据所属的那个身份。每一步都先像连接监督那样确认 Host 当前的状态（`services/hosts/reach.ts`）：核验签名文档；期间换了 TLS 公钥时，只要身份列出新公钥就跟随，配对不必从头开始。正在发送或等待请求时收到的新邀请，会等这一步结束后再处理，App 会提示。

在 iOS 上，Host 按它的身份签名过的 TLS 公钥（SPKI）信任，不管证书由谁签发：首次连接时用这条连接出示的公钥，文档列出它之后再固定（CA 签发的证书、Host 自己的证书，或者高级设置、默认不启用的：Host 的用户信任并在 `management.proxy_certificate` 中指明的 TLS 代理的证书）。同一公钥续签，照常连接；换成另一把公钥，即使证书受系统信任，也在握手时拒绝，任何内容都不会发出。随后 App 通过一条临时连接观察 Host 的身份：这条连接接受任何证书，只为读出它的公钥（只允许 `GET /hello` 或 `/api/host/identity`，不带凭据和 cookie，不跟随重定向）；身份签名的文档列出了这把公钥时，就改为固定它，无需重新配对；文档没有列出的公钥（中间有 TLS 代理）什么也得不到。浏览器看不到证书公钥，也无法观察：在浏览器中，连接只绑定访问的来源，以浏览器信任的证书为限（比绑定公钥弱）；Host 自己的证书在浏览器中无法连接，远程 Host 需要浏览器信任的证书，不是安全上下文的页面无法核对 Host 的身份，因此不与任何 Host 配对。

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
