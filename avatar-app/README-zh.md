# AlphaAvatar App

连接并管理 AlphaAvatar Host 的客户端，用同一套 TypeScript + React Native（Expo）代码覆盖 Web 和
iOS。目前仍在开发中：已有 App 的基础框架、Host 管理 API 的客户端，以及已保存的 Host 列表和 App
为它们保存的秘密；入口页面只显示 App 的版本，连接 Host、配对和状态页面在后续步骤中加入。尚未发布
可安装的 App。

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
│   ├── services/        # 已保存的 Host（HostRegistry）：记录、秘密、忘记
│   ├── state/           # 页面读取的状态：已保存的 Host，各条状态分开
│   └── platform/        # 平台边界：HTTP（fetch）、存储、随机 ID、App 自身的信息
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

`pnpm test:integration` 让管理面客户端对着真实的 Host 运行：在临时应用目录中执行
`alphaavatar host start`，使用仓库的 `.venv`（或 `ALPHAAVATAR_BIN` 指定的命令）。它不需要
Avatar 配置、模型或付费服务。设置 `ALPHAAVATAR_RECORD_FIXTURES=1` 时，会重新记录 Host 的应答，
供契约测试使用。

iOS 版本在装有 Xcode 的 Mac 上构建：`pnpm ios` 根据 `app.config.ts` 生成原生工程并运行开发
构建。模拟器、真机和分发的步骤见 [CONTRIBUTING](../CONTRIBUTING-zh.md#app-开发)。

## 边界

Host 及其配置、生命周期和管理 API 归 [Avatar Host](../avatar-host/README-zh.md) 所有；App 只通过
这套 API（[host](../docs/cli/host-zh.md)）访问 Host，不另起第二个后端。Host 不依赖 App 运行。
App 的版本就是仓库的 `VERSION`，由 `scripts/maintenance/version.py` 写入 `package.json`。
