# AlphaAvatar App

连接并管理 AlphaAvatar Host 的客户端，用同一套 TypeScript + React Native（Expo）代码覆盖 Web 和
iOS。目前仍在开发中：已有 App 的基础框架、Host 管理 API 的客户端、已保存的 Host 列表和 App 为它们
保存的秘密，以及对所选 Host 的连接监督；入口页面只显示 App 的版本，配对和状态页面在后续步骤中加入。
尚未发布可安装的 App。

## 📦 包结构

```text
avatar-app/
├── app.config.ts        # Expo 配置；版本取自 package.json
├── package.json         # 依赖和脚本；"version" 由 VERSION 写入
├── pnpm-lock.yaml
├── src/
│   ├── app/             # 入口与路由（Expo Router）
│   ├── features/        # 页面及其视图逻辑，不做 I/O
│   ├── protocol/        # Host 管理 API v1：类型、应答校验、错误
│   ├── clients/         # 管理面客户端，以及它不外泄的设备令牌和设备密钥
│   ├── services/        # 已保存的 Host（HostRegistry）；连接监督
│   ├── state/           # 页面读取的状态：已保存的 Host、连接，各条状态分开
│   └── platform/        # 平台边界：HTTP、存储、时钟、前后台、App 自身的信息
└── tests/
    ├── unit/、ui/       # 不联网，也不启动 Host
    ├── http/            # 在本地服务器上走真实 HTTP：重定向、截止时间、取消
    ├── storage/         # 基于 IndexedDB 和 WebCrypto 的 Web 秘密存储
    ├── contract/        # 从真实 Host 记录的应答
    └── integration/     # 对着本仓库启动的真实 Host
```

## 开发

需要 Node.js 22.13 及以上（22.x 或 24.x）和 pnpm 10；`corepack enable` 会按 `package.json` 中写明的版本提供 pnpm。

```bash
cd avatar-app
pnpm install --frozen-lockfile
pnpm web                 # 在开发服务器中运行 Web 版本
pnpm typecheck && pnpm lint && pnpm test
pnpm build:web           # 把 Web 版本构建为 dist/ 中的静态文件
```

App 从不跟随 Host 地址返回的重定向，所以发给这个 Host 的内容不会到达别的地址。React Native 自带的 `fetch` 会在 App 能拒绝之前就跟随重定向，因此在 iOS 上，Host 调用要等 App 的原生传输层；`fetchTransport()` 在那里拒绝创建。

## 已保存的 Host 与秘密

已保存 Host 的名称、地址、已确认的身份和传输信任是普通记录（AsyncStorage）。它的设备令牌和配对密钥是秘密，各自绑定到签发时的 Host 身份和地址，只保存在平台的秘密存储中：

- **iOS：** 钥匙串，设备首次解锁后可读，只存在本机，不随 iCloud 同步。
- **Web：** 用保存在 IndexedDB 中的一把不可导出的 WebCrypto 密钥以 AES-GCM 加密。令牌默认只保留到本次浏览器会话结束，用户可以选择让这个浏览器记住它。没有 IndexedDB 或 WebCrypto 的页面不保存秘密，而不是改存一份较弱的副本。

对已保存 Host 的每次修改都在同一把互斥锁下进行（浏览器的多个标签页之间用 Web Locks），并且从存储中的现状出发，所以仍显示着已忘记 Host 的标签页无法让它恢复。没有 Web Locks 的浏览器不保存 Host 列表，以免被其他标签页覆盖。令牌与它的详情一起替换，不会与旧的混用。修改失败时会说明结果是未修改、部分完成，还是在下次加载前未知。

修改 Host 的地址后，它的令牌会被扣留，直到在新地址上确认是同一个 Host 身份。忘记 Host 只从这台设备上删除它的记录和秘密：在 Host 上吊销之前，这台设备仍处于已配对状态，Avatar 也继续运行。

## 与所选 Host 的连接

连接监督跟随列表中选中的 Host。每次检查先在不带令牌的情况下询问是谁在应答，再带上令牌读取 Host 的状态和配置：

1. 地址是否可达，传输是否可信：系统或浏览器信任的 HTTPS，或者只在本机上的明文 HTTP。
2. 是否是记录中的 Host（`host_id` 是公开的标识，比对一致也不显示为"已验证"），是否使用本 App 的 API 版本。
3. 只有这时才读取并发送设备令牌。

App 分别显示以上各项，以及 Avatar 的状态和作为事实的配置情况（运行中配置的来源、bundle、默认 bundle、最近一次失败、是否需要重启）。从未读取的保持未知；连接断开前读取的标为"上次看到"。

401 会停止需要鉴权的读取，并删除被拒绝的令牌；403 表示令牌缺少相应的权限，令牌保留。地址上换成了别的 Host、Host 尚未在当前地址上得到确认、或者经明文 HTTP 连接另一台机器时，令牌一律扣留。没有变化时检查逐渐放缓，Host 不应答时按退避重试，App 在后台时暂停。App 只读取：重连不会重发启动、停止或保存，断开连接也不会停止 Host 上的任何东西。iOS 上的 Host 调用要等 App 的原生传输层。

`pnpm test:integration` 让管理面客户端和连接监督对着真实的 Host 运行：在临时应用目录中执行
`alphaavatar host start`，使用仓库的 `.venv`（或 `ALPHAAVATAR_BIN` 指定的命令）。它不需要
Avatar 配置、模型或付费服务。设置 `ALPHAAVATAR_RECORD_FIXTURES=1` 时，会重新记录 Host 的应答，
供契约测试使用。

iOS 版本在装有 Xcode 的 Mac 上构建：`pnpm ios` 根据 `app.config.ts` 生成原生工程并运行开发
构建。模拟器、真机和分发的步骤见 [CONTRIBUTING](../CONTRIBUTING-zh.md#app-开发)。

## 边界

Host 及其配置、生命周期和管理 API 归 [Avatar Host](../avatar-host/README-zh.md) 所有；App 只通过
这套 API（[host](../docs/cli/host-zh.md)）访问 Host，不另起第二个后端。Host 不依赖 App 运行。
App 的版本就是仓库的 `VERSION`，由 `scripts/maintenance/version.py` 写入 `package.json`。
