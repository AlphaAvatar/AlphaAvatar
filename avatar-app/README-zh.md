# AlphaAvatar App

连接并管理 AlphaAvatar Host 的客户端：用同一套 TypeScript + React Native（Expo）代码覆盖 iOS、macOS（桌面应用）和 Web。
普通用户使用自己设备上的 App；Web 版本用于 Linux 开发者和 Demo。

目前仍在开发中，尚未发布可安装的 App。
已有基础框架、Host 管理 API 的客户端、已保存的 Host 及为它们保存的秘密、同时连接所有已保存的 Host、通过邀请配对、Host 的访问管理、桌面应用中的这台电脑的 Host，以及页面：首次使用、配对，以及本 App 和所管理 Host 的设置；已迁移文案的页面支持英文和简体中文。
Interaction 和 Workbench 为后续批次保留位置。

## 📦 包结构

```text
avatar-app/
├── src/
│   ├── app/          # 路由：每个路由把页面和它使用的服务组合起来
│   ├── screens/      # 页面，按功能嵌套（设置、Host 的总览、访问、Setup）
│   ├── components/   # 共用部件：外框与导航、控件、内容
│   ├── i18n/         # 界面文案与语言规则，供所有页面使用
│   ├── theme/        # 设计稿的颜色、字体与间距
│   ├── services/     # 运行时及其服务，按功能嵌套：hosts/（add/、host/）、preferences/
│   ├── protocol/     # Host 管理协议，由其契约生成
│   └── platform/     # iOS、桌面与 Web 的平台边界：传输、存储、加密、网络
├── modules/          # 原生 Host 传输层（Swift），与 macOS 应用共用
├── assets/           # 字体与图标
└── tests/            # 从单元测试到由本仓库启动的真实 Host
```

页面只经 `services/react` 使用服务，从不直接使用平台层；服务、平台和协议从不使用页面或界面文案。

## 功能

- **已保存的 Host：** 每台 Host 按它的身份保存，通过一条或多条可以变化的路线访问。设备配对时自己生成的凭据保存在平台的秘密存储中：iOS 和 macOS 上是钥匙串，Web 上加密后保存在浏览器的存储中。
- **同时连接所有 Host：** 每台已保存的 Host 都有自己的连接：先核对 Host 的版本，在这条连接上证明 Host 的身份，然后才发送凭据。一台 Host 被拒绝或不可达，不影响其他 Host；连接从不启动或停止 Avatar。
- **配对：** 设备用 Host 显示的邀请配对（`alphaavatar host pair`）：二维码、链接、在 iPhone 的 App 中扫码，或地址和配对码。请求在发送之前就保存下来，离开页面不会撤回任何东西；Host 批准后，App 自动确认并保存 Host。
- **访问管理：** 有权限的设备可以邀请设备、决定它们的请求并吊销它们。远程 Host 的访问管理在它的设置中；这台电脑的 Host 在桌面应用自己的窗口中进行，由系统验证 Mac 前的用户。应答丢失的修改会去询问结果，从不重做。
- **这台电脑的 Host：** macOS 桌面应用自己连接同一台 Mac 上的 Host：不需要配对、地址或配对码。
- **界面语言：** 跟随系统、English 或简体中文，只保存在这台设备上；切换立即生效，进行中的一切都保留。

## 页面与导航

App 有三个部分：Interaction、Workbench 和设置。
设置包括本 App 的页面（总览、偏好设置、Hosts），以及它所管理的 Host 的页面：总览（连接详情在它之下）、访问权限和 Setup；添加 Host 从设置打开时也是设置的页面。
返回 App 离开设置，回到打开设置之前的页面；每个页面的路径可以返回上级的各页；布局对应设计稿的 Large、Laptop、Tablet 和 Mobile 四种画板。
离开或关闭页面从不撤回配对、吊销访问权限或取消后台进行的操作。

## 开发

需要 Node.js 22.13 或更高版本（22.x 或 24.x）和 pnpm 10，可由 `corepack enable` 提供：

```bash
cd avatar-app
pnpm install --frozen-lockfile
pnpm web                 # 在开发服务器中运行 Web 版本
pnpm typecheck && pnpm lint && pnpm test
```

集成测试、管理协议、iOS 构建和 CI 见 [CONTRIBUTING](../CONTRIBUTING-zh.md#app-开发)。

## App 与 Host

Host 及其配置、生命周期和管理 API 属于 [Avatar Host](../avatar-host/README-zh.md)。
App 只通过这套 API 访问 Host（[host](../docs/cli/host-zh.md)），从不另起第二个后端；没有 App，Host 也能运行。
App 的版本就是仓库的 `VERSION`，由 `scripts/maintenance/version.py` 写入 `package.json`。

## 更多信息

[App 架构](../docs/app/architecture-zh.md) · [App 中的 Host](../docs/app/hosts-zh.md) ·
[App 导航](../docs/app/navigation-zh.md) · [开发](../CONTRIBUTING-zh.md#app-开发)
