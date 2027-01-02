# App 架构

App 代码的目录、各层之间的依赖、运行时拥有什么、如何接入各个平台，以及界面文案和偏好放在哪里。
包的概览见 [App README](../../avatar-app/README-zh.md)；构建和检查见 [CONTRIBUTING](../../CONTRIBUTING-zh.md#app-开发)。

## 目录

```text
avatar-app/
├── app.config.ts        # Expo 配置；版本取自 package.json
├── package.json         # 依赖与脚本；"version" 由 VERSION 写入
├── assets/
│   ├── fonts/           # Geist 与 Geist Mono（SIL OFL 1.1，OFL.txt）
│   └── icons/           # 设计中的 App 图标，每个一个目录：矢量图及 1x、2x、3x
│       ├── controls/    # App / Icon，16 点：控件的作用（back/、check/、close/……）
│       └── symbols/     # Settings / Symbol，20 点：行的主题（network/、setup/ 等）
├── modules/
│   └── alphaavatar-transport/  # 原生 Host 传输（Swift，URLSession 和 Network.framework）
│       ├── apple/       # 与 macOS 桌面应用共用：传输、公钥固定、签名
│       └── ios/         # 仅 iOS：Expo 注册、本地网络检查
├── scripts/
│   ├── ios-smoke-screen.sh  # iOS 冒烟测试的屏幕检查
│   └── protocol.mjs     # 根据 Host 的契约生成 src/protocol/generated.ts
├── src/
│   ├── app/             # 路由（Expo Router）：每个路由组合一个页面及其服务
│   │   ├── settings/    # 本 App 的设置，以及设置所管理 Host 的 host/[id]/
│   │   └── host-window/ # 桌面应用中这台电脑的 Host 的窗口
│   ├── screens/         # 页面，按功能嵌套
│   │   ├── interaction/、workbench/
│   │   └── settings/
│   │       ├── overview/、preferences/（偏好设置、语言）
│   │       └── hosts/
│   │           ├── add/ # 添加 Host：welcome/、install/、this-computer/、pairing/（scan/）
│   │           └── host/
│   │               ├── overview/  # Host 的概览，其下为 connection/
│   │               ├── access/    # devices/（设置与窗口共用）、window/
│   │               │              # （窗口的 home/、request/、recovery/）
│   │               └── setup/     # Host 的配置：edit/（已保存的配置包）、file/（文件原文）、
│   │                              # repair/（升级后的修复）
│   ├── components/      # 共用组件，按功能：shell/（框架、导航、布局）、controls/、
│   │                    # content/、host/（以文字说明 Host 的情况与版本）
│   ├── i18n/            # 界面文案（简体中文、英文）及语言规则
│   ├── theme/           # 设计变量：颜色、状态色、字体、间距、材质、动效
│   ├── services/        # 运行时（runtime.ts；react.tsx 把它借给页面）及各项服务，
│   │   │                # 与页面一样按功能嵌套
│   │   ├── hosts/       # 已保存的 Host
│   │   │   ├── add/     # pairing/、nearby/、this-computer/
│   │   │   └── host/    # connection/（Host 的客户端、路线、身份；save-mode/）、
│   │   │                # operations/、avatar/、setup/（edit/、file/、repair/）、
│   │   │                # access/（remote/、window/，其下为 home/ 与 recovery/）
│   │   └── preferences/ # 本 App 自己的偏好
│   ├── protocol/        # Host 的管理协议（generated.ts）、邀请、地址
│   └── platform/        # 平台边界：http/、storage/、crypto/、network/、environment/、
│                        # desktop/、share/；均经各自的 index 导出
└── tests/
    ├── unit/、screens/  # 不用网络，不用 Host
    ├── http/            # 本地服务器上的真实 HTTP：重定向、时限、取消
    ├── storage/         # IndexedDB 与 WebCrypto 上的 Web 秘密存储
    ├── platform/        # Web 构建自己的平台模块
    ├── lint/            # 各层之间的导入规则
    ├── protocol/        # 生成器
    ├── ci/              # iOS 冒烟测试的屏幕检查，按工作流的方式运行
    ├── contract/        # 从真实 Host 录制的答复
    └── integration/     # 针对从本仓库启动的真实 Host
```

页面自己的组件放在页面旁边。
页面按它为用户做什么来嵌套，而不是按从哪里打开：每个页面及其位置见 [App 导航](navigation-zh.md#页面层级)。
共用能力不论被哪个页面使用，都保持自己的边界：与 Host 的连接属于 `services/hosts/host/connection/`，不属于某个页面。

## 分层

谁可以导入谁由 ESLint 检查（`eslint.config.js`，每个目录一条完整的规则），`tests/lint` 测试这些规则。

| 层 | 可以使用 |
| --- | --- |
| `app/`（路由） | 任何部分：路由负责组合。 |
| `screens/`、`components/` | 只经 `services/react` 使用服务（其他服务模块只能导入类型），从不使用平台层。页面可以使用组件，组件从不使用页面。 |
| `services/` | 平台层和协议；从不使用页面、组件、路由、视觉规范或界面文案。 |
| `platform/` | 协议；从不使用服务。 |
| `protocol/`、`theme/`、`i18n/` | 不依赖 App 的其他部分。 |

服务、平台和协议与语言无关：状态或拒绝是一个值，由页面用用户的语言说出来。

## 运行时

### 所有权与启停顺序

每个 JS 运行环境有一个运行时（`services/runtime.ts`，由根布局经 `services/app-runtime.ts` 创建），它拥有各项服务及其所用的平台资源。
服务包括：已保存的 Host、所有已保存 Host 的连接监督、桌面应用中这台电脑的 Host、配对、为每台 Host 保留的访问修改、凭据保存方式的迁移，以及本 App 的偏好。
资源是 Host 传输层和秘密存储。
服务借用共享资源，不能关闭它们；页面经 `services/react.tsx` 借用服务，因此切换页面既不创建也不停止任何东西。

启动时，运行时先发起读取 偏好设置；在这次读取进行的同时，打开传输层、加载已保存的 Host、开始连接监督和这台电脑的 Host，并继续上次保存下来的配对。
这些都完成（包括偏好读取）后，启动才算完成；偏好读取失败不会让启动失败。
页面只等待偏好：偏好读完之前根布局什么都不显示，所以 App 不会先用一种语言打开、再换成另一种。

关闭顺序相反：配对（正在进行的直接放弃：之后需要的一切在发出之前就已保存）、这台电脑的 Host、连接监督、已保存的 Host（已接受的操作等它们结束）、传输层（进行中的请求随之结束），最后是秘密存储。
启动失败时，已开始的部分都会结束；启动期间关闭，会让启动在下一步停下；重复关闭是同一次关闭；某一部分关闭失败，不影响其他部分关闭。
开发时 Fast Refresh 替换运行时，新的运行时要等被替换的都关闭后才启动，因此同一个配对不会被等待两次。
运行时做的任何事都不会改变 Host：它从不停止 Host 或其 Avatar。

### iOS 传输实例的所有权

在 iOS 上，每个传输实例都是原生侧的一个所有者，有自己的 ID，并归属于所在的 JS 运行环境：它的请求 ID 在整个模块内唯一，只有它自己能取消或关闭自己的请求和 URLSession。
JS 重载后，新运行环境打开的第一个传输实例会回收上一个运行环境在原生侧留下的一切；模块销毁时，也会回收它服务过的运行环境；同一运行环境中的第二个传输实例不会影响第一个。

## 平台

### 重定向与原生传输层

App 从不跟随 Host 地址返回的重定向，因此发给这台 Host 的内容不会到达另一台。
React Native 自带的 `fetch` 会在 App 能拒绝之前就跟随重定向，所以在 iOS 和桌面应用中，Host 请求经由 App 自己的传输层（`modules/alphaavatar-transport`，URLSession 和 Network.framework），它在跟随之前就拒绝重定向；在这些平台上 `fetchTransport()` 拒绝创建。
用 `ALPHAAVATAR_DIAGNOSTICS=1` 构建的 iOS 版本，还会在系统日志中记录每次路线尝试和每次原生请求（`platform/environment/diagnostics`）；其他构建不记录。

### 桌面应用的桥接

AlphaAvatar for macOS（`packaging/macos`）就是本 App 运行在自己的桌面应用中，有两个窗口，各有一个桥接：

- App 窗口（`alphaavatar-app://`，`platform/desktop/app-window.ts`）有原生传输层、保存在应用 Application Support 中的记录和保存在钥匙串中的秘密（从不使用浏览器的存储），以及与这台电脑的 Host 的连接（`platform/desktop/local-host.ts`）。
- Host 窗口（`alphaavatar-host://`，`platform/desktop/host-window.ts`）独有访问决定、本机配对窗口，以及系统对 Mac 前用户的身份验证。

每个窗口只注册自己的处理程序，只应答自己协议的主框架，因此 Host 窗口的页面在其他地方（浏览器、App 窗口）什么也决定不了。
页面打开的链接（登录的批准页、安装帮助）在系统浏览器中打开，只限 HTTPS；其他内容都不会离开窗口。
App 是什么（`services.client`：浏览器、桌面应用、设备）取决于它所在平台实际能做什么，而不是它用什么渲染：能否选择记住秘密、配对时使用的名称、对连接传输层的说明，都随之而定。

桌面应用由 CI 构建；尚未在真实的 Mac 上验收，也没有为安装签名和公证。

### 管理协议

Host 的协议模型是协议的唯一来源：Host 导出它们的契约，`pnpm protocol` 由此生成 App 的 zod 校验、类型和接口表（[CONTRIBUTING](../../CONTRIBUTING-zh.md#app-开发)）。
`/api/` 下的每个请求都带上本 App 的发布版本（`package.json`，来自 `VERSION`）和协议修订；iOS 构建号和构建自身的标识在构建处设置，只用于诊断。
API 的 Host 一侧见 [host](../cli/host-zh.md#管理-api)。

## 界面文案与偏好

### 界面文案

`src/i18n/` 存放 App 的界面文案和选择语言的规则；所有页面和共用组件都使用它，所以它不在设置或服务之下。
每种语言的文案与英文文案（`messages/en.ts`）形状相同，简体中文（`messages/zh-Hans.ts`）缺少某个键时无法编译。
根布局的 `TextProvider` 提供当前显示的语言；页面只取文案（`useText`），从不自己判断用哪种语言。
没有 Provider 时（单独渲染一个页面的测试），显示英文。

Host 名称、地址、ID 和用户输入的内容原样显示。
所有页面的文案都在这里，每个功能的文案放在自己的文件夹中（`messages/<功能>/en.ts` 和 `zh-Hans.ts`：Host 的页面、访问权限、添加 Host、Host 窗口），其余的在 `messages/en.ts` 和 `zh-Hans.ts` 中。
服务保持与语言无关：带有类型、阶段或存储代码的失败由页面根据代码措辞。服务或 Host 用自己的话给出的文字，在有代码之前按原样以英文显示：Host 报告的内容（运行失败、它的服务问题、邀请为什么没有可达的路线），以及少数读取失败（访问权限页面的、这台电脑的 Host 的）。

### 所选语言

可选项为跟随系统、English 和简体中文，默认跟随系统。
跟随系统时，由系统的第一首选语言决定：中文（任何文字或地区）显示简体中文，其他语言一律显示英文。
平台层在 App 启动时读取系统首选语言（`platform/environment/languages`），之后在 iOS 上每次 App 回到前台时、在 Web 上浏览器发出 `languagechange` 时重新读取；不轮询。
在 App 中选定的语言不受系统语言影响。

界面语言只属于这台设备上的本 App：它不是 Host 的配置、Avatar 的对话语言或模型设置，也不会改变任何 Host 或其他设备。

### 保存

`services/preferences/app-preferences.ts` 把选择保存在 App 的记录中（键 `alphaavatar.preferences`）：语言，以及 App 自己的“减少动态效果”和“降低透明度”，同在一条记录中整体保存。
选择立即显示，保存另外进行；多次保存按顺序写入，以最后一次选择为准，界面只显示最后一次的结果。
保存失败时先回读：读到原来的选择，显示"未保存"（重试保存）；读到新的选择，就是已保存；回读也失败，显示"未知"（继续检查只重新回读，无需重新选择）。
每项选择有自己的保存状态（`saves`），与整条记录的状态分开：只有确知存储中保存的就是它，才算已保存。也就是说，它与最近一次确认的记录相同（读回得到的，或某次成功写入的，无论那次是否是最新的保存），并且此后没有任何进行中、失败或结果未知的写入可能改动它；否则沿用整条记录的状态。因此“减少动态效果”未保存时，语言不会显示为未保存；在另一次写入之后把语言改回原来保存的值，那次写入有结果之前也不算已保存。语言行和语言页只说明语言自己的状态，偏好设置页说明未确认保存的是哪些更改。
App 无法读懂的记录按跟随系统处理；启动时无法读取存储时也跟随系统，但没有任何已知的已保存值，保存状态显示为未知。

切换语言只在原处重新渲染页面：不重建运行时、服务或连接，不重新挂载页面；已输入的文字、进行中的配对和保留中的访问修改都保持原样。

## 表面、动效与无障碍

主题（`src/theme`）保存 Brand System 的取值；组件按它绘制，不自行设定。
面板、导航栏，以及在页面上方打开的内容（菜单、对话框）使用玻璃材质：半透明填充、背景模糊（在 Web 上绘制；iOS 上只有填充）、柔和阴影，以及顶边的一道高光。
开启“降低透明度”时（系统的设置，即 iOS 或浏览器的 `prefers-reduced-transparency`，或 App 自己的设置，即偏好设置 → 辅助功能），所有表面都改为不透明的 `#121620`，没有模糊，保留边线和阴影。系统设置已开启时，App 的开关保留简短说明，并在其后注明这一点：关闭 App 的开关不会取消系统的设置。
动效只回应变化，不会自行播放：在页面上方打开的内容上升 12 点并淡入，用时 240 ms；开启“减少动态效果”时（系统的或 App 自己的设置）只淡入，用时 100 ms，不移动、不缩放。控件从第一帧起就可以按，关闭也从不等待动效。

每个控件至少 44 × 44 点，向辅助技术说明自己的角色和名称，并显示键盘焦点：按钮外侧一圈浅蓝色焦点环；行或菜单项在外侧会被裁掉，焦点环画在内侧；导航文字链接内侧是一道品牌蓝轮廓。页面或对话框正文这类滚动区域，在其中没有可聚焦的内容时，浏览器会给它一个 Tab 停点；它取得焦点时同样在内侧显示焦点环，方向键和 Page Down 仍可滚动它。
按下后会发出请求或读取的按钮，从按下起到这次请求得到回复为止处于进行中：标签的位置显示正在做的事（页面给出的文字，否则为“正在处理…”），下方有移动的进度条，不能再次按下；离开、取消等页面上的其他去路仍然可用。
按下时按钮面缩到 0.97、松开后恢复，文字和可点范围不动；禁用、进行中或减少动态效果时不缩放。
长操作的页面在标题行尾用一个状态标记说明它在做什么：读取、处理、等待人确认、中断、读取失败或结果未知；已有确定进度（安装计数、检查清单）时不再叠加。App 自动跟随时页面不放“检查状态”之类的主按钮，只在跟随中断或结果未知时手动核对。减少动态效果时标记不闪动。
一项长操作结束并显示后，先放开这台设备上对它的记录（期间只能暂时离开），再按它的发起来源返回；放开失败只重写本机记录，不向 Host 读取或重发。
侧栏目的地、路径、上级链接和“返回 App”共用一套反馈：悬停、按下、当前各有底色，键盘焦点为内侧焦点环；降低透明度时用不透明底色。
在 macOS 桌面应用中，页面内容铺到标题栏下面，标题栏高度并入安全区的顶部：侧栏和页头从它下方开始，顶部空白带留给系统拖动。主窗口内容最小 640×440 pt，本机批准窗口 416×360 pt，网页本身不设最小宽度。
Escape 关闭打开着的菜单或对话框；打开期间焦点留在其中，关闭后回到打开它的控件。状态变化会被读出，但不夺走焦点。
文字随系统字号放大：布局按文字可用的宽度重排，笔记本上的 200% 文字会得到平板或手机的布局。

页面测试渲染的每个页面，测试结束时都会检查：控件是否缺少角色或名称、是否小于 44 点、文本输入框是否缺少标签（`tests/support/accessibility.ts`）。主题颜色在每种表面上（玻璃或不透明）都按 WCAG AA 检查对比度。

## 边界

Host 及其配置、生命周期和管理 API 属于 [Avatar Host](../../avatar-host/README-zh.md)；App 只通过这套 API 访问 Host，从不另起第二个后端。
没有 App，Host 也能运行。
App 如何连接、配对和持有访问权限见 [App 中的 Host](hosts-zh.md)；页面及其导航见 [App 导航](navigation-zh.md)。
