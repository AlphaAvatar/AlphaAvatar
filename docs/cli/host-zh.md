# `alphaavatar host`

运行 Host 管理服务，并管理某个应用主目录下正在运行的 Host。

```bash
alphaavatar host start [--local-port PORT] [--bind ADDRESS] [--port PORT] [--url URL]
alphaavatar host status [--json]
alphaavatar host stop
alphaavatar host restart [--stop-avatar]
alphaavatar host locate
alphaavatar host pair [--url URL] [--approve REQUEST | --reject REQUEST]
alphaavatar host devices [--revoke DEVICE]
alphaavatar host relay --config FILE
alphaavatar stop
```

管理服务是 Host 的最外层。它不需要任何 Avatar 配置就能运行，Avatar 启动、失败、停止时它都一直在：App 和下面这些命令都通过它访问配置、凭据、Doctor 和 Avatar。Avatar 本身运行在同一个 Host 进程中，与 [`alphaavatar start`](start-zh.md) 一贯的运行方式相同：一次一个，连同它的会话、执行进程和共享推理。

## 谁启动什么，什么会停止它

| 命令 | 启动 | Ctrl+C 或 SIGTERM 停止 |
| --- | --- | --- |
| `alphaavatar host start` | Host；在收到请求前不启动 Avatar | Host，先停止它的 Avatar |
| `alphaavatar start <config>`，已有 Host 在运行 | 该 Host 上的 Avatar | 这个 Avatar；Host 继续运行 |
| `alphaavatar start <config>`，没有 Host 在运行 | 自己的 Host，然后是它的 Avatar | 两者；这个 Host 也会在其 Avatar 停止或失败时结束 |
| `alphaavatar stop` | — | 正在运行的 Host 上的 Avatar；Host 继续运行 |
| `alphaavatar host stop` | — | 正在运行的 Host，先停止它的 Avatar |
| `alphaavatar host restart` | 正在运行的 Host，按它启动时的方式重新启动 | — |

- 每个应用主目录只运行一个 Host。再次执行 `host start` 会被拒绝，并指出正在运行的那一个。
- 由 `start` 启动的 Host 保持 `start` 一贯的行为：在前台运行，随其 Avatar 结束，并返回 start 的退出码。如果要让 Host 一直在，供 App 配置和重启 Avatar，请运行 `alphaavatar host start`（例如作为服务单元），再在它上面启动 Avatar。
- 停止 Avatar 会释放这次运行拥有的资源：会话、执行进程和共享推理。应用主目录、已保存的配置和 Avatar 工作区保持不变。
- [`alphaavatar dev`](dev-zh.md) 只运行运行时本身，不带管理服务。

## `host start`

在前台运行管理服务。它在三处监听，都属于同一个服务、同一个生命周期：

- **本地 socket**，位于一个私有目录中，由应用主目录的 `run/host/host.json` 指明。能访问它的就是 Host 自己的用户：下面的 CLI 命令都通过它访问。
- **本机入口**，默认 `http://127.0.0.1:8091`（`local_port`），供这台电脑上的浏览器使用。它提供 App 的 Web 导出（安装包自带的，在包自己的 Python 旁边找到）。它的页面只运行自身的脚本、不能被嵌入，只连接自身的来源和用户在那里添加的 Host：HTTPS，或这台电脑上 `127.0.0.1`、`localhost` 的 HTTP。其他回环地址（`127.0.0.2`，以及策略无法写出的 `[::1]`）不在这种页面的访问范围内：App 在发送任何内容之前就会说明。它还接受[首台设备](#host-所在电脑上的首台设备)不带配对码的请求；除此之外，它的应答与网络入口相同。
- **网络入口**，`bind` 指明地址后才有（默认没有；端口 8092）；没有设置 `bind` 时，[远程访问](#远程访问)开启期间由 Host 自己在 `port` 上监听所有 IPv4 和 IPv6 地址，使用 Host 自己的证书。通过它访问的任何人只能得知这是哪个 Host（由它的[身份签名](#host-的身份)）、如何配对；其余操作都需要已[配对](#配对设备)设备的凭据。

`--local-port`、`--bind`、`--port` 和 `--url` 只对本次运行覆盖下面的设置；端口 `0` 表示使用任意空闲端口。

| 退出码 | 含义 |
| --- | --- |
| 0 | 正常停止 |
| 1 | 运行中失败 |
| 2 | 设置无效，或无法监听 |
| 3 | 这个应用主目录已有 Host 在运行 |

### 设置

Host 自己的设置 `settings/host/settings.yaml`（与你的设置分开；早先布局写在 `settings/settings.yaml` 中的会被移过来一次）中的 `management` 段，在任何 Avatar 配置之前读取：

```yaml
management:
  local_port: 8091       # 本机入口：http://127.0.0.1:<local_port>；0：任意空闲端口
  app: /path/to/app      # 本机入口提供的 Web 导出；不设置时用安装包自带的
  bind: 0.0.0.0          # 网络入口的地址；不设置时没有网络入口
  port: 8092             # 它的端口，与 local_port 不同；0：任意空闲端口
  url: https://host.example:8092  # 客户端访问它的地址，与监听地址不同时设置
  tls:                   # PEM 文件，供通过网络访问 Host 的客户端使用
    certificate: /path/to/host.crt
    key: /path/to/host.key
  proxy_certificate: /path/to/fullchain.pem  # 高级设置，默认不启用：你信任的 TLS 代理
  origins: []            # 允许浏览器从哪些 Web App 来源调用网络入口
```

本机入口只有一个来源：`http://127.0.0.1:<local_port>`。浏览器在这个来源下保存它持有的东西（设备的凭据），因此开启、改动或关闭网络入口都不影响它。修改 `local_port` 就是换了来源：浏览器在旧来源下保存的内容在新来源下读不到，这个浏览器需要重新配对（旧设备在被吊销之前仍有授权）；凭据从不通过 URL 传递。它只回答自己的名称：以 `localhost:<端口>` 打开的页面先转到 `127.0.0.1:<端口>`，其他名称一律拒绝（421，`misdirected`）。经它做的修改必须来自它自己的页面：`Origin` 是它的来源，给出 `Sec-Fetch-Site` 时必须是 `same-origin`；其他请求在读取之前就被拒绝（403，`origin_refused`），也不允许任何其他来源（没有 CORS）。调用方取决于连接本身，从不取决于转发请求头（`Forwarded`、`X-Forwarded-For`）。它提供的 Web 导出仍像在其他地方一样检查 Host 的版本和身份：升级后仍开着的页面，或 `management.app` 指向的另一个构建，都和其他客户端一样经过版本检查。

网络入口不在回环地址上时总是使用 TLS：设备凭据和服务凭据会经过那个网络。没有设置 `tls` 时，Host 使用自己的证书：第一次使用时生成密钥，保存在 `settings/host/management.key`（只有你能读取），并为它生成证书 `settings/host/management.crt`，到期前用同一密钥重新签发。没有证书机构为它担保，所以设备按它的公钥信任它：`host pair` 显示为 `tls key`，写进邀请，并由 Host 的身份签名；续签的证书公钥不变，换了密钥时，手机上的 App 在 Host 的身份对新公钥签名后跟随它，无需重新配对。设置了 `tls` 时，按原样使用其中的证书（`fullchain.pem` 取其中第一张证书，即实际使用的那张）。也可以绑定回环地址，在前面放一个 TLS 代理，此时设备看到的是代理的证书，而手机上的 App 只通过 Host 身份签名过的 TLS 公钥使用 Host。`proxy_certificate` 是高级设置，默认不启用，只用于你信任的代理：它指明代理使用的 PEM 文件（取第一张证书，Host 每次签名时读取，续签后自动跟随），Host 把这把公钥签为自己的。这会把代理纳入设备信任的范围：经过它的管理流量会在代理处解密；签名证明的是 Host 授权了代理的公钥，而不是流量端到端到达 Host。`url` 是 `host pair` 和 Host 签名的路由告诉客户端的地址，例如代理的地址或本机的名称；不设置时就是监听地址，而 Host 监听所有地址（`0.0.0.0`、`::`）时则为未知，因为客户端无法连接这样的地址。由 `start` 启动的 Host 打不开本机入口或网络入口时（例如端口被占用），会在没有它的情况下继续运行，本地 socket 仍然可用；`host start` 则会停止。

诊断时，在 Host 的环境中设置 `ALPHAAVATAR_HOST_ACCESS_LOG=1`，网络入口会为每个请求记一行：开始时间（`at=`，自纪元起的毫秒数）、方法和路径（从不包括查询参数）、状态、耗时和调用方地址。默认关闭；iOS App 工作流会打开它。

## `host status`、`host stop`、`host restart` 和 `stop`

- `host status` 显示正在运行的 Host：版本、协议修订、构建、主目录、网络 URL、身份指纹、Avatar 的状态；失败之后还显示失败的阶段和原因。`--json` 输出 API 的 `/api/host/status` 返回的内容。
- `stop` 停止 Avatar，并等到它这次运行拥有的资源都已释放。没有 Avatar 在运行时，它会说明这一点并以 1 退出。
- `host stop` 停止 Host，并等到它释放应用主目录。
- `host restart` 按正在运行的 Host 启动时的方式重新启动它，使用 `current` 中的依赖包：即 Setup 在它启动之后安装的内容，它的 Avatar 要在重新启动之后才会使用。它先核对这些依赖包能够启动，否则什么都不停止；然后停止 Avatar（它的会话随之结束），完整关闭 Host，再在同一个进程中重新启动，参数和环境变量与原来相同。正在运行或正在启动的 Avatar 只在给出 `--stop-avatar` 时停止；没有给出时，命令说明这一点，什么都不停止。重启一经接受，在它结束之前 Host 不再接受任何人的新任务（启动 Avatar、安装、写入凭据：`host_stopping`，503）；重启失败后重新接受新任务。它会等到 Host 再次应答，即新的一次启动。由 `start` 或 `dev` 启动、与 Avatar 绑定的 Host 随 Avatar 结束，不能重新启动。App 请求的是同一件事（`POST /api/host/restart`）。

没有 Host 在运行时，这些命令以 1 退出。正在运行的 Host 与 CLI 的发布版本或协议修订不同时（例如升级之后仍在运行的旧 Host），这些命令同样以 1 退出：CLI 会说明哪一方较旧，并提示停止 Host、再用当前版本启动（Host 较新时，则提示使用它那个版本的 CLI）。`host stop` 仍能停止这样的 Host：它的 API 拒绝这个 CLI，CLI 便向它的进程发送 SIGTERM，任何版本的 Host 都会因此停止。无论启动方留下了怎样的信号屏蔽（应用的线程启动它时，这些信号可能处于屏蔽状态），Host 都会接收 SIGINT 和 SIGTERM。

`host locate` 为管理 Host 的工具（例如 macOS 桌面应用）输出 JSON：应用主目录（选择方式与 `host start` 相同）；这个 CLI 的发布版本和协议修订，它发往 Host 的请求都携带这两项；以及为该主目录运行的 Host（按其运行文件列出 socket、本机入口、进程、版本），没有则为 null。它不向 Host 请求任何东西。能确定是否有 Host 为该主目录运行时，以 0 退出并输出上述 JSON。有 Host 持有该主目录的锁、但它的运行文件暂时读不到有效内容时（例如 Host 正在启动或停止），不输出 JSON，在标准错误中说明原因，并以 1 退出：这不表示没有 Host 在运行，调用方应稍后再试。

## Host 的身份

Host 就是它的身份密钥：第一次启动时生成的 P-256 密钥，保存在 `settings/host/identity.key`（只有你能读取），从不更换。它的 ID（`host_id`）和指纹都由这把密钥得出，`host pair` 和 `host status` 把指纹显示为 `identity`。密钥读不出时 Host 拒绝启动（设置无效），而不会变成另一个 Host；删除这个文件，Host 就成了新的 Host，每台设备都要重新配对。

- **身份文档。** `GET /api/host/identity` 返回这把密钥签名的文档：Host 的 ID 和密钥、客户端看到的 TLS 公钥（它的网络入口自己的证书，或它的代理的证书）、它的路由（`url` 或网络入口的地址；监听所有地址时还有本机在局域网中的地址；从不包括本机入口，它只供自己的页面使用）、发布版本和协议修订、序号和有效期（24 小时，每 12 小时重新签发）。TLS 公钥、路由或版本变化时序号增加，保存在 `settings/host/identity.json`。设备拒绝已过期的文档、比它见过的更旧的文档，以及在固定公钥的连接上、没有列出这条连接实际出示的 TLS 公钥的文档。
- **挑战。** 每个携带设备凭据的请求之前，设备向 `POST /api/host/challenge` 发送新的随机数，以及它访问的来源和（能看到时）这条连接出示的 TLS 公钥。只有这把公钥是 Host 签为自己的公钥之一时（只在网络入口上；本地 socket 和本机入口不出示任何公钥），Host 的身份才把它一起签入；来源也只有是 Host 的路由之一，或者经本机入口、正是本机入口自己的来源时，才签入：出示自己公钥的代理两者都得不到。设备只在核对过绑定的连接上发送凭据，绝不只凭公开的 `host_id`。
- **在能看到 TLS 公钥的设备上**（手机上的 App），每条连接都绑定到它的公钥，不管证书由谁担保（证书机构，或者没有）：文档必须列出这条连接出示的公钥，挑战必须为它签名，此后的每个请求（包括带凭据的）都只走这把公钥，其他公钥在发出任何内容之前就被拒绝。
- **换地址不必重新配对。** 新地址或新的 TLS 公钥，经身份签名后，已配对的设备会跟随；身份密钥变了就是另一个 Host。浏览器看不到 TLS 公钥：在浏览器中，连接靠浏览器信任的证书和身份签名的来源来核对（比绑定公钥弱）；不是安全上下文的页面根本无法核对 Host，因此什么也不发送。

## 配对设备

一台设备（例如手机上的 App）只需配对一次，之后持有自己生成的凭据；Host 只保存它的哈希：

1. 在 Host 所在的机器上，`alphaavatar host pair` 创建一个一次性配对码，显示 Host 的网络地址、身份指纹和 TLS 公钥，并给出邀请：一个二维码及其中的链接（`alphaavatar://pair?...`）。配对码 10 分钟内有效；新建一个会替换旧的。
2. 设备用相机扫码或打开链接（也可以手动输入地址和配对码，此时把它找到的身份指纹与终端上显示的核对），核对 Host 签名的身份，生成请求 ID 和凭据并先保存好，再用自己的请求 ID 发送配对码、名称和凭据的哈希。终端会显示这个请求：设备名称、请求码和它请求的权限范围。请求码是 Host 为它随机选定的六位数字，与其他未决请求都不相同，设备上显示的是同一个；它不是秘密，也从不需要输入，请求 ID 只作为详情。
3. 把请求码与设备上显示的核对一致后，批准或拒绝。没有终端时，`host pair` 打印配对码后退出；用 `--approve REQUEST` 或 `--reject REQUEST` 决定，它们会先显示这个请求。批准要说明所批准的是显示的那个请求：它的请求码、凭据的哈希和权限范围；与请求不符时，Host 拒绝（`pairing_mismatch`）。
4. 批准后，设备用凭据确认自己持有它；`host devices` 把尚未确认的设备标为 `(unconfirmed)`。

邀请（第 2 版）包含 Host 的身份密钥、配对码、它是 Host 的第几代配对码（`g`）及其到期时间、访问它的路由，以及 Host 使用自己的证书时的 TLS 公钥；不含任何凭据。它不是网络通道：地址必须能从设备访问到，所以可以用 `--url` 指定另一个地址，例如代理的 HTTPS 地址，或设备经私人网络访问 Host 的地址。地址必须是 HTTPS，只有在 Host 本机上才可以是明文 HTTP。Host 监听所有地址时，邀请使用本机在局域网中、与监听相同协议族的地址（`::` 为 IPv6）；没有设备能访问的这类地址时，不生成邀请，并说明原因。这个地址之后是邀请可以列出的 Host 的其他路由（`url`，以及它在局域网中的地址）：App 尝试全部路由，局域网的先开始，采用 Host 最先在其上证明身份的那条；它保留 Host 签名文档列出的路由，所以局域网地址变化后无需重新配对即可跟随。

请求属于设备：应答丢失后用同一请求 ID、相同内容再次发送，得到的是同一个请求（输错的配对码不会重复计数）；同一 ID 带不同内容会被拒绝（`request_conflict`），什么也得不到。请求写明邀请中配对码的代次时，若那个配对码已经结束（生成了新码，或 Host 已重启），会被告知这一点（`pairing_unavailable`），不会算作对当前配对码的错误尝试。已配对设备持有的凭据作为新请求会被拒绝（`already_paired`）：该设备转为确认，与应答丢失后 Host 重启的情况相同。只有请求自己的凭据能读取它的状态或撤回它，是否过期由 Host 判断。批准、拒绝、设备撤回和配对码到期逐个决定，先发生的为准：先撤回的请求不能再被批准；先被批准时，撤回会被拒绝（`already_approved`），设备转而吊销自己。批准在开始时就已决定，保存设备就是它的提交：期间既不会过期，也不会被输错的配对码作废；写入一旦开始就会完成，批准和保存一致，即使调用方被中断也是如此；写入失败则不批准任何东西，请求随后按期间本应发生的结束：时间已到则过期，配对码失效（输错）则作废，否则仍待批准。批准会用掉配对码。拒绝会使配对码失效，连续输错十次也会。配对码和未决定的请求随 Host 结束：重启之后，已被批准的设备仅凭凭据即可确认；Host 不认识其凭据的设备只会被告知不认识，这并不说明此前没有批准过（可能批准后又被吊销）。已配对的设备保存在 `settings/host/management.json`（第 3 版格式，连同首次授权的状态）中，每台只保存凭据的哈希，直到执行 `alphaavatar host devices --revoke DEVICE` 或设备吊销自己。第 2 版格式读取时保留其中的设备，并据此确定一次首次授权的状态后保存；早先开发版本格式中的设备在 Host 启动时被丢弃，需要重新配对；Host 读不了的、或更新版本格式的文件会让它停下，而不会被当作没有设备。

| 权限范围 | 允许 |
| --- | --- |
| `manage` | 配置、凭据、Doctor、Avatar 和操作；默认 |
| `pair` | 配对码、配对决定和已配对的设备 |

Host 自身的生命周期（`host stop`）只由其本地用户控制。

### Host 所在电脑上的首台设备

在 Host 本机上、从本机入口打开的浏览器，可以作为首台设备不带配对码请求：与上面相同的请求（它自己的 ID 和凭据，先保存再发送，核对请求码），发往 `PUT /api/pairing/local/{id}`，只能由 Host 自己的用户决定：在 Linux 上用终端（`alphaavatar host pair` 显示等待中的请求；或 `--approve REQUEST`、`--reject REQUEST`），在 macOS 上用 AlphaAvatar 应用的"设备与访问"，由操作系统验证做决定的人（已实现，尚未在真实 Mac 上验收）。它申请 `manage` 和 `pair`。

- **开放到有设备持有 `pair` 为止。** 授予 `pair` 的那次批准与它的设备在同一次写入中关闭首次授权，之后才作废其他仍在等待的本机请求；只在那一次批准时这样做，之后的批准不会。吊销设备（即使是最后一台）从不重新开放它。
- **关闭只拒绝新请求。** 之前已发出的请求仍能查到、以同一 ID 重发并确认：Host 重启之后，它的设备像其他已批准的设备一样，仅凭凭据确认。
- **同一时间只有一个在等待**（另一个返回 `local_request_pending`）；关闭后返回 `bootstrap_closed`。
- **由 Host 自己的用户重新开放：** `POST /api/pairing/local/open`（只能经本地 socket）开放一个窗口，只接受一个请求，10 分钟后结束；Host 重启也会结束它。再次开放（重复点击、应答丢失后重试、同时开放两次）时，只要窗口还没有请求，或它的请求仍在等待，就返回这个已开放的窗口；只有那个请求已决定或结束后才开放新窗口，因此不会留下无法批准的等待请求。批准其他任何请求（用邀请提交的，不论是否授予 `pair`），都不影响这个窗口和其中的请求。
- **提前关闭：** `POST /api/pairing/local/close`（只能经本地 socket）关闭所有者重新开放、且还没有请求在等待的窗口，此后不会再有请求进入。已经收到的请求仍待决定；首次授权本身的窗口不由任何人关闭。
- **每次开放或关闭都是一次操作**，ID 由调用方生成（`{"operation": ...}`，22 个 base64url 字符）：同一 ID 再次请求时返回它已做的结果，绝不开放第二个窗口；同一 ID 用于另一种操作会被拒绝（`request_conflict`）。按这个 ID 读取它的结果（`GET /api/pairing/local/operations/{operation}`，只能经本地 socket）：仍在等待决定锁时为 `pending`（此时读到的窗口现状为空，并不说明什么），之后为 `done` 或 `failed`；它开放或留下的窗口，以及此后如何结束（`ended`：`expired` 到期、`closed` 关闭、`taken` 被批准的请求用掉）；以及窗口中那一个请求及其状态。操作只保存在内存中：Host 重启后返回 `not_found`，表示它不知道，绝不表示什么都没做。
- **回答写明是哪台 Host：** 配对列表（`GET /api/pairing`）、操作记录和请求的结果都带有给出回答的 Host 的 `host_id`。调用方每次连到的是此刻应答某个 socket 的 Host，据此绝不把两台 Host 的回答合并（另一台 Host 的设备说明不了这台 Host 上的批准）。
- **Host 应用的窗口：** 该应用报告它的窗口是否显示（`PUT /api/pairing/local/window`，只能经本地 socket）；在这台电脑上等待的首台设备可以读到它（`GET /api/pairing/local` 中的 `host_window`），从而说明窗口已关闭。关闭窗口不做任何决定。Host 启动后、应用报告之前为 null。
- **请求的结果：** `GET /api/pairing/requests/{id}/decision?credential_sha256=`（由决定请求的人调用）返回两项不同的事实。一是请求本身：Host 以该 ID 和哈希保留其记录期间（直到 Host 重启）可读到，它的状态就是决定的历史，因此设备之后被吊销，批准仍有记录。二是现在持有该凭据的设备，即当前授权。Host 重启后只知道设备；两者都没有时，无法据此判断此前是否批准过。它只读取，绝不再次决定。
- 每次批准都在所有批准共用的同一把决定锁中重新检查以上条件。

## 远程访问

已配对设备从别处访问 Host 的三种方式，各是同一个设置中的一个开关。任何已配对设备都能读取这个设置；只有 Host 自己的用户能修改它，经本地 socket（CLI，或桌面应用的窗口，先经系统验证）：设备无论持有哪些权限范围，都会被拒绝（`forbidden`）。

- **同一网络中的设备**（`nearby`）：Host 在网络入口上监听，并通过系统自己的发布服务在这个网络中发布它（DNS-SD，`_alphaavatar._tcp`，`id` 为 Host 的 host_id）：macOS 上用 `dns-sd`，Linux 上用 `avahi-publish`（没有时不发布并说明原因，设备仍可使用邀请）。被发布只让 Host 成为候选：找到它的设备仍要验证它的身份，并像使用任何地址一样配对（配对码、所有者批准）。
- **从网络之外**（`outside`）：请求网关映射，见下文。
- **经由中继**（`relay`）：Host 连接到它的设置指定的中继服务（`management.relay`；[`host relay`](#host-relay) 运行中继，由运营它的人部署），连接期间发布中继路线（`https://<中继>/v1/hosts/<host_id>`）。设备只在直连路线都失败后才使用它：经由中继发起 HTTP CONNECT，TLS 仍然终止在 Host 自己的密钥上；中继能看到谁在连接、流量多少，看不到内容，也不能作为身份来源。没有设置中继服务时，开关为开、状态为 `unconfigured`。

Host 把每种方式打开的路线写进它的[签名文档](#host-的身份)，设备像尝试其他路线一样尝试这些路线，在发送任何秘密之前先在每条路线上验证 Host 身份。是否有网络允许入站连接无法保证：路由器位于运营商级 NAT（CGNAT）之后、路由器不响应任何映射协议、运营商封锁入站连接、手机网络无法访问 IPv6 地址，都会让直连方式无法工作，此时剩下的是中继。

- **设置**（`settings/host/remote.json`）是声明式、带版本的：客户端基于读到的版本号写入允许的全部访问方式（`nearby`、`outside`、`relay`），并带上自己生成的请求 ID（22 个 base64url 字符）；Host 只写入一次，版本号加一。回复丢失的请求按这个 ID 读回（`GET /api/remote/setting?request_id=…&base_revision=…`）：`applied`（写入时的版本号）、`not_applied`（基准版本之后的修改都还保留，其中没有它），或 `unknown`（比保留的 16 次修改更早），同时返回这个答复之后的设置。读回会等正在写入的修改完成；由于读回可能写入，它和修改一样只供 Host 自己的用户使用。`not_applied` 是最终结果：如果请求的基准版本仍是当前版本，Host 会先在下一个版本写入一次不改变设置的修改加以封存，这样它即使之后才到达，也只会得到 `revision_conflict`，无论读回了多少其他请求、Host 重启多少次；基准版本已经过去的请求不需要封存。同一请求再次发送不会改变任何东西；用同一 ID 发起别的修改会被拒绝（`request_conflict`），基于已不是当前版本的修改也会被拒绝（`revision_conflict`）。设置无法读取，或存储的版本不同、某个字段的类型或范围不对（例如布尔值写成文本 `"false"`、时间用了毫秒）时，远程访问保持关闭、设置显示为未知，文件不会被覆盖；Host 仍然启动。例外是版本 3 的存储（在同一网络中的设备和中继之前写入，只有一个开关 `enabled`）：按“只允许从网络之外”读取，请求 ID 和版本号保持原样（其中保留的修改照常读回），下次修改时写为版本 4。
- **每种方式打开什么**：设定的网络入口（`bind`，以及与它一起的 `url`）属于 Host 设置，无论远程访问如何都保持开放。没有设定时，远程访问打开自己的入口：允许同一网络中的设备或从网络之外访问时，在 `port` 上监听所有地址（IPv4，以及本机有 IPv6 时的 IPv6），也只有这时才发布它的直连路线（本机在所在网络中的地址、`management.url`）；只允许中继时只监听环回地址，只有中继连接能到达，只发布中继路线；只允许中继且没有设置中继服务时，什么都不打开：不可用的中继绝不会换成打开直连方式。开关改变监听范围时，入口会关闭（其连接结束）再重新打开。`bind` 在环回地址上时，由前面的 TLS 代理负责对外，远程访问没有自己的入口（`listener_unavailable`）。每次修改后都会刷新中继保存的 Host 文档。允许从网络之外访问时，它请求网关放行入站连接：依次使用 PCP（RFC 6887）、NAT-PMP（RFC 6886）、UPnP-IGD，上次持有映射的协议优先。每个映射在租期过半时续租（申请两小时）；每五分钟重新读取网络，跟随新的地址或前缀（删除已经无效的映射并重新映射）；无法发布任何路线时，重试间隔逐步拉长（30 秒到 15 分钟）。关闭或 Host 停止时，它删除自己的映射（每个最多等几秒，没删掉的会在租期结束时失效），并关闭自己打开的入口。设置保持不变：Host 再次启动时按设置继续保持远程访问。
- **路线**：网关映射的外部 IPv4 地址和端口，只有地址是公网地址时才发布（运营商的 100.64.0.0/10 地址或另一台路由器之后的私有地址从外部无法访问，相应映射会被删除）；以及本机的全局 IPv6 地址，原样发布，同时请路由器放行入站连接（PCP，或 UPnP IGDv2 的防火墙控制）。映射在为它等待任何结果之前（请求、续期或删除）就由 Host 负责删除，期间被取消也保留记录；记录按所在网络、网关和删除所需的信息保存，直到有证据才清除：没有建立（从未发出、发往无人监听的地址，或在该处此前没有记录时被拒绝）；已持有（网关批准，PCP 按 nonce、NAT-PMP 按本机端口确认；UPnP 只有在该处此前没有记录时才算，因为 AddAnyPortMapping 可能另建了一个，续期也一样）；已删除（网关答复删除，PCP 和 NAT-PMP 对不存在的映射也这样答复；或连续两次完整读完 UPnP 网关列表，两次读到的条目和顺序完全相同，其中除当前持有的之外没有本 Host 的映射：网关只保证列表连续、不保证顺序，删除后可能用任意一项填补空位）。拒绝不能作为证据，"not authorized" 也一样（它可能是网关的策略或静态映射，RFC 6887 §7.4）；网关自身的失败、无回复或被取消的请求、两次读取不一致或停在单步上限，也都不能作为证据：记录保留，在下次读取该网关或下次在该网络关闭时删除。网络按网关的地址和链路层地址区分（同一个地址可能是很多网络的网关，例如 192.168.1.1），读不到链路层地址时按「读取未发现变化」判断；不会向另一个网络的网关询问前一个网络的记录（它对自己没有的映射也会答复"已删除"），也只从映射所属的地址发出请求（这个地址已不属于本机时什么都不发）。回到某个网络后，按该网络的记录询问其网关（PCP 用同一个 nonce，续期它持有的映射）。UPnP 只删除网关列表中属于本 Host 的映射（指向本机地址和端口的 TCP 映射，带本 Host 的描述），绝不只按请求的端口删除，因为该端口可能被其他设备占用；上次运行在该网关遗留的本 Host 映射，在第一次询问网关时也要按上面的方式完整遍历。Host 的文档列出全部路线（作为集合，路线变化时文档序号递增），每个邀请也列出全部路线。
- **它开启和关闭哪些入口**：它自己发布的（自己的入口、映射、IPv6 地址），以及没有设置 `bind` 时随它自己的入口一起的 `management.url`。Host 设置中设定的网络入口（`bind`，以及与它一起的 `url`）不受远程访问影响，始终开放，本地 socket 和本机入口也一样：关闭远程访问从不关闭它们，也不会说所有入口都已关闭。状态和每个邀请都为每条路线标明来源（`configured`、`automatic`，或邀请自己指定的 `asked`）、地址的可达范围（`public`、`private`、`cgnat`、`loopback` 或 `named`），以及它是否由远程访问开启和关闭（`switched`）。
- **公网 IP 或 EIP 上的服务器**（例如云主机：本机地址是私网地址，网关不响应任何映射协议）：它的公网地址就是 `management.url`，配合设定的网络入口或远程访问自己的入口（`alphaavatar host start --bind 0.0.0.0 --url https://203.0.113.10:8092`，或写在设置中；云服务商的防火墙或安全组需要放行该端口）。之后它就是一条外部候选路线，出现在文档、邀请和状态中，与网关是否映射无关；所有者创建邀请（`alphaavatar host pair`），手机扫码、验证 Host 身份并配对，此后就通过它连接。域名、动态 DNS 名称或前置转发同样用 `url`。
- **状态**（`GET /api/remote/status`）是 Host 自己的说法，与设置分开读取。设置先保存、之后再应用（发布或撤回同一网络中的设备、连接或关闭中继、读取网络）：状态的 `revision` 是读取时已完整应用的设置版本，应用期间以及中途失败时保持之前的版本；`nearby` 和 `relay` 按服务实际的运行情况报告（仍在关闭的中继仍为已连接），从不按设置的要求。它的状态为：`off`、`checking`、`candidate`（已发布路线）、`unavailable` 及原因（`cgnat`、`double_nat`、`gateway_unsupported`、`mapping_refused`、`no_network`、`listener_unavailable`、`address_unknown`），或 `unknown`（读取失败）；还包括它读到的网络情况（每项都有各自的时间）、它在当前网络中持有的映射、`nearby`（是否已发布、原因，以及从何时起，`at`）和 `relay`（状态、服务、路线、上次的问题、从何时起；连接期间还有中继最近一次收下 Host 当前文档的时间 `published_at`，收下之前为 null，以及当前文档不在中继上的原因 `publish_problem`：中继持有 Host 现在生成的文档后就清除，已经恢复的失败不再作为当前状态，尚未确认收下的文档也不算已发布）。这些时间都按 Host 自己的时钟。它从不说某条路线可达：映射成功、找到地址或 Host 自己的读取都只是候选。只有从另一个网络连上路线的设备才能验证，App 把这份证据保存在设备上（网络、路线、结果和时间）。
- **任何人可以向网络入口发出的请求受到限制**，按对端计算（一个 IPv4 地址，或一个 IPv6 /64）：低成本的读取（`/hello`、身份、挑战、配对请求的进度）一次最多 200 个，之后每秒 10 个；提交一次配对码或一次凭据被拒绝，各消耗 20 个。超过后返回 `429`（`rate_limited`）并带 `Retry-After`。这类请求的正文最多 16 KiB（`413`，`too_large`）。本地 socket 和本机入口从不计入，首台设备不带配对码的请求也从不经过网络入口。
- **自己的域名**（动态 DNS 名称、由证书机构签发的证书、前置代理）属于高级配置，通过 `url`、`tls` 和 `proxy_certificate` 设置；普通路径不需要这些。

## `host relay`

中继用于设备无法直接访问 Host 的情况（比如 Host 在运营商 NAT 之后）：设备和 Host 都主动连接到中继，中继把两条连接对接起来。它也保存每个已连接 Host 最新的签名文档，设备保存的路线全部失效时，可以从这里读到 Host 现在在哪里。

中继既不负责身份，也看不到内容。设备到 Host 的连接与任何路线上一样，是终止于 Host 本身、固定 Host 公钥的 TLS：中继转发的只是密文。从中继读到的文档，要经设备用它保存的 Host 身份验证之后才算数。中继能看到的是：哪个 Host 已连接、哪些地址在向它建立隧道、什么时间、传输了多少数据。

### 谁来运行，需要做什么

中继是单独的部署，由运行它的人一次性完成，不是把设备与 Host 配对的人要做的步骤。Host 不会部署它，也没有任何东西替它配置云服务器、DNS 记录或安全组。运行者需要：

1. 在设备和 Host 都能访问的服务器上运行它：一个公网地址（比如 EIP），以及指向它的 DNS 名称。
2. 为这个名称申请由系统证书机构签发的证书（比如 Let's Encrypt）：设备按系统的方式检查中继的证书。
3. 在服务器的防火墙和云服务商的安全组中，对互联网开放中继的端口（默认 443）。
4. 编写设置文件（见下文），运行 `alphaavatar host relay --config FILE`，用自己选择的服务管理器托管（目前没有为它打包的服务单元）。
5. 把中继的 URL，以及中继要求时的令牌，交给每个 Host 的所有者。Host 的设置写明它们：

   ```yaml
   management:
     relay:
       url: https://relay.example.org   # https，只含主机和端口
       token: …                         # 中继只接受带令牌的 Host 时
       ca: /path/to/ca.pem              # 仅当中继的证书不是系统证书机构签发时
   ```

   然后在 Host 所在电脑上的 AlphaAvatar 应用中（由它的所有者）打开远程访问的中继开关，Host 就会连接到它。

### 设置

```yaml
url: https://relay.example.org     # Host 和设备访问它的地址（Host 签名的内容）
listen: 0.0.0.0                    # 监听地址（默认 0.0.0.0）
port: 443                          # 端口（默认 443）
tls:                               # PEM 文件：由系统证书机构为 url 签发的证书
  certificate: /etc/alphaavatar-relay/fullchain.pem
  key: /etc/alphaavatar-relay/privkey.pem
tokens: []                         # Host 连接所需的运行者令牌；为空：接受任何 Host
keep_days: 30                      # Host 的连接结束后，其文档保留多久
limits:
  hosts: 1000                      # 同时连接的 Host 数
  streams_per_host: 16             # 同时通往一个 Host 的隧道数
  connections_per_address: 32      # 一个设备地址同时的隧道和读取数
  connections: 4096                # 同时的各类连接总数
```

没有 `tls` 时它使用明文 HTTP，供同一台机器上它前面的 TLS 代理使用：这时只能监听回环地址，除非 `plain: true` 说明代理在私有网络的其他机器上。无法接受的设置会使它在监听之前停止，并说明是哪一项（退出码 2）；无法监听的地址，退出码 1；收到 SIGINT 或 SIGTERM 时结束（0）。

### 工作方式

- **Host 连接**：`GET /v1/hosts/<host_id>/link`，带 `Upgrade: alphaavatar-relay-link/1`，之后每行一个 JSON 对象。中继发出挑战；Host 回复它的身份公钥，以及对挑战、host_id 和中继 URL 的签名（为一个中继做的签名不能用于另一个中继），中继要求时再附上令牌。中继核对公钥的哈希就是这个 host_id、签名出自这个公钥：其他人为这个 host_id 建立的连接一律拒绝。同一个 Host 新的连接会取代旧的。
- **设备建立隧道**：`CONNECT <host_id>.relay.invalid:443 HTTP/1.1`，即标准的 HTTPS 代理请求。中继通过连接通知 Host；Host 为它打开一条流（`GET /v1/hosts/<host_id>/streams/<id>`），中继把这条流与设备的隧道对接。Host 把这条流接到自己的网络入口，所以设备的 TLS 终止于 Host。
- **设备读取文档**：`GET /v1/hosts/<host_id>/document`，返回 Host 最近发布的文档及其签名，或 `404`，两者都带 `Access-Control-Allow-Origin: *`（公开的签名数据，不带凭据），所以浏览器中的页面也能读取。Host 在连接时、路线变化时、与中继上次收下的那份不同时（每 5 分钟检查一次）以及每 6 小时发布一次；中继按顺序答复每次发布（`published`，或 `refused` 及原因），并保留 Host 为自己签名的最高序号的那份。Host 无法生成的文档或被拒绝的发布，稍后重试（1 秒到 60 秒）；发送失败的发布会结束连接，重新连接后先发布。
- **Host 重新连接**：连接失败后重新连接，间隔逐次加长（1 秒到 60 秒，带随机抖动，无论失败多少次），连上后重新计数；只在连接期间发布它的中继路线（`https://relay.example.org/v1/hosts/<host_id>`）。

答复：Host 未连接时 `404`；超过一个设备地址或一个 Host 的隧道上限时 `429`；Host 的连接已结束、或无法再接受更多 Host 时 `503`；Host 在 10 秒内没有打开流时 `504`。超时：请求头、TLS 握手、Host 对挑战的回复各 10 秒；连接上 90 秒收不到 Host 的任何消息（中继每 30 秒发一次 ping），隧道两个方向 300 秒都没有数据（只有一个方向在传数据的隧道不算空闲），对端 60 秒不接收写入的数据。Host 一侧的每条流使用相同的上限。

### 尚未实现

- 文档只保存在内存中：中继重启后没有任何文档，直到各 Host 再次连接。
- 没有为它提供服务单元、安装包或容器镜像，也没有任何东西为它申请证书：服务器、域名、证书和端口由运行者自己配置。
- 它的上限按连接计，不按带宽：没有针对每个 Host 的速率或配额。
- 没有零配置的路径：App 和 Host 都不会替你部署中继或为它准备云服务器。

## macOS 桌面应用

适用于 Apple 芯片 Mac 的 AlphaAvatar（`packaging/macos`）是 App 自己的桌面应用：自带运行环境（Python、Host 及其基础包）和 App 的 Web 导出，用户不需要终端、Python、Node 或浏览器。它是普通用户 Host 的首发平台，不是永久的平台限制；Linux 保留本命令行路径，用于服务器；Web 版本用于 Linux 开发者和 Demo。

- **这台电脑的 Host，无需配对：** 打开时，应用使用为当前用户应用主目录运行的管理服务（`host locate`），没有则自行启动（`host start`），并经 Host 的本地 socket（Host 所有者的通道）把 App 窗口连到它。经这条连接只放行管理 App 的读取（`/hello`、身份文档、状态、Avatar、配置、操作），任何决定访问的请求都不能通过。不需要地址、端口、配对码、批准或系统提示，也不生成凭据。App 像对待任何 Host 一样核实它的签名身份，保存为这台电脑的 Host，重启或升级后自动重新找到。不属于当前用户的 socket 不会使用；这台电脑上运行的 Host 与保存的不同时不连接，并说明原因。其他 Host 同时保持连接，用户选择管理的 Host 不会被改变。
- **管理服务：** 退出应用只停止它自己启动的服务；菜单中的"Stop management service"会停止 Host，不论由谁启动。关闭窗口不停止任何东西。管理服务不是 Avatar：启动它不会启动 Avatar。端口被占用时启动失败并说明原因，不会改用其他端口。
- **设备与访问（Devices & access），独立窗口：** 从 App、菜单打开，或在这台电脑上的浏览器申请访问时打开。审查请求时显示比较码、客户端名称（客户端自己提供，不是 Host 核实过的身份）和申请的权限；批准时，应用自己读取请求，由 macOS 验证使用这台 Mac 的人，再次读取，只按显示的内容批准（`comparison_code`、`credential_sha256`、`scopes`）。认证被取消或失败时不做任何决定。决定在提交前先写下来，窗口关闭或应用重启后仍能找回；结果未知时从 Host 读取（`decision`），绝不再次决定。验证本人后，可以为这台电脑上的一个浏览器请求开放本机窗口 10 分钟（也可以提前关闭），查看设备（`GET /api/devices`：只在验证有效期内读取；验证状态由窗口直接告诉页面，不需要询问 Host）、创建邀请（`POST /api/pairing/codes`，以操作命名；应答丢失时查询结果，不会再次创建）和吊销设备（`DELETE /api/devices/{id}`），每次都指明目标 Host；用该邀请发起的请求按同样方式审查和批准。申请页显示请求来自的 Host；只有当两者是同一个 Host 时，才使用应用读到的名称。只指向这台电脑回环地址的邀请不会提供：其他设备需要 Host 在网络上可达。它的消息桥只应答这个窗口；App 窗口没有这些能力。被授予 `pair` 的设备可在自己的 App 中、该 Host 的设置里做同样的事；只有 `manage` 的设备会被 Host 拒绝。
- **数据：** App 的记录在 `~/Library/Application Support/AlphaAvatar`，秘密在钥匙串（仅限本机），从不使用浏览器的存储。Host 的主目录与命令行使用的应用主目录相同，位于应用包之外：替换应用（升级）会保留 Host 的身份、设备、密钥和数据。正式发布时在发布用的 Mac 上检查：用同一源码、构建号加一的构建替换已安装的应用，打开后运行的是那个构建，Host 不变，App 对它的记录保留，无需重新配对；以及从最近一个带 macOS 构建的早先版本升级，有这样的版本后按同样的方式检查（目前还没有）。

只有经 Developer ID 签名并公证（`build.sh --identity`、`notarize.sh`）的构建，才能交给普通用户安装，正式发布的构建都在发布用的 Mac 上完成这两步；日常检查只构建 ad hoc 签名的开发版应用包，不会交付。

## 管理 API

基于 HTTP 的 JSON，本地 socket、本机入口和网络入口上相同。它的契约由 Host 的协议模型导出（`avatar-host/alphaavatar/host/service/management/api/contract.json`）：每个接口、谁可以调用、读取和返回什么、会给出哪些拒绝，以及操作的重复提交和取消如何处理。App 的类型和校验由它生成，协议修订是整个契约的哈希。

- **先问版本。** `GET /hello` 不需要任何凭据，也不携带秘密，返回 `{product, version, protocol, build}`：客户端拿来与自己比较的发布版本和协议修订，以及只用于诊断的 Linux 包构建。
- **每个 `/api/` 请求**都携带 `AlphaAvatar-Version` 和 `AlphaAvatar-Protocol`，两项都与 Host 相同才会处理：缺少时以 400（`version_required`）拒绝；不同时以 426（`version_mismatch`，`details` 给出双方的版本和协议修订）拒绝，任何处理都不会执行。本地 socket 上 CLI 的请求同样检查。发布版本不同时无论哪一方较旧都会拒绝：没有兼容层，也没有 `/v1/` 路径。
- **请求可以写明目标 Host：** 请求头 `AlphaAvatar-Host` 带上 `host_id`。另一台 Host 在执行任何处理之前以 421（`other_host`）拒绝，这样调用方即使连到的是此刻应答某个 socket 的另一台 Host（例如这台电脑的 Host 被换掉之后的桌面应用），也不会改动或读取它并不想要的 Host。不写明目标的请求照旧处理。
- **每个修改都是 JSON：** `POST`、`PUT`、`PATCH` 和 `DELETE` 都带 `Content-Type: application/json` 和一个对象，没有字段的修改发送 `{}`；其他请求在读取之前就被拒绝（415，`invalid_media_type`），在所有通道上都是如此。
- 通过网络访问时，已配对的设备发送 `Authorization: Bearer <credential>`，即配对时它自己生成的凭据，并在同一连接上先完成[挑战](#host-的身份)。被拒绝时返回 `{"error": {"code", "message", "details"}}`，状态码按错误码取 400、401、403、404、409、413、422、426 或 429，例如 `avatar_running`、`revision_conflict` 和 `operation_in_progress` 都是 409；`rate_limited` 是 429，带 `Retry-After`，`details` 中给出秒数。

| 路由 | 权限范围 | 作用 |
| --- | --- | --- |
| `GET /hello` | 任何人，不需要版本 | 产品、它的发布版本和协议修订，以及它的构建 |
| `GET /api/host/identity` | 任何人 | Host 的身份文档，由身份密钥签名：ID、密钥、TLS 公钥、路由、版本、序号、有效期 |
| `POST /api/host/challenge` | 任何人 | 设备的随机数（及它访问的来源），由身份签名并绑定到这条连接 |
| `GET /api/host/status` | manage | Host、它的协议修订和构建、它的 Avatar，以及正在运行的操作 |
| `POST /api/host/restart` | manage | 以操作的形式重新启动 Host（`host.restart`）；Avatar 正在运行时给出 `stop_avatar`（见上文 `host restart`） |
| `GET /api/avatar` | manage | Avatar 的状态；它这次运行的信息（加载了什么、读取的每个文件的版本号、失败原因）；运行时的状态；它读取的文件保存过新版本时的 `restart_required` |
| `POST /api/avatar/start`、`/api/avatar/stop` | manage | 启动（`target`、`overrides`）或停止 Avatar，作为一个操作；启动的操作会给出它的 `run`，停止时给出 `run` 则只停止那一次运行。启动时给出 `reviewed`（调用方确认时每个文件的修订，按选择它的名称给出，例如 `{"bundles/home": "sha256:…"}`；经由 home 内符号链接访问的配置包仍用它自己的名称），Host 会用实际加载的字节逐一核对：确认之后再次保存过的文件，即使启动已被接受，也会使启动失败（`configuration_changed`），不会运行任何内容。Host 启动之后有安装切换了 `current` 时，在 Host 重新启动之前拒绝启动（`restart_required`，409，并说明正在运行的内容和 `current` 指向的内容） |
| `GET /api/configs` | manage | bundle 和 profile 及其版本号（经链接指向所属目录之外的不算在内），以及默认 bundle |
| `GET`、`PUT /api/configs/{bundles\|profiles}/{name}` | manage | 读取文件原文，或以操作的形式在读取时的 `base_revision` 之上保存原文；profile 的 `{name}` 是它的完整路径，如 `my-avatar/plugins/foundation/voice/main` |
| `POST /api/configs/bundles` | manage | 像 `config init` 那样创建 bundle 及其 profile：还没有默认配置时设为默认；给出 `create_only` 时从不设为默认（还没有默认配置时 `default_bundle` 为 null），启用另行请求 |
| `PUT /api/configs/default` | manage | 选择默认 bundle。给出 `reviewed`（检查读取时每个文件的修订，即检查结果中的 `files`）时，只有这个 bundle 现在读取的文件仍是这些修订才设为默认：核对在所有写入共用的配置锁内进行，中间不会插入其他写入；不合规则的名称先被拒绝（`invalid_name`，400）；之后有文件被修改或新增时拒绝（`configuration_changed`，409，`details.files`），默认配置保持原样。不给出时，与 `config` 选择默认配置相同 |
| `POST /api/configs/check` | manage | 对一个配置执行 `config check`，作为一个操作，逐项检查（`config check --report`）：运行时，操作的 `checks` 给出每项的当前状态（`items`，按稳定的 `id`、首次报告的顺序排列，每项附 `sequence`）、配置加载完成且各部分确定后的总数（`total`），以及变化计数（`sequence`）；结束后这些检查项在结果中（`check.checks`），`checks` 为空。请求带 `credentials` 时，还会按 start 的读取方式检查配置所需的凭据（`--credentials`）；带 `reach` 时，连接各部件声明运行时要连接的每个服务的服务器，不发出任何请求、不发送凭据（检查类型为 `reachability`；本身是凭据的地址从不显示；`--reach`）；带 `keep`（`files`、`environment` 和 `checks`，取自之前一次检查的结果）时，之前通过的部件检查项，在它读取的文件和已安装的环境都没有变化时不再重跑（`unchanged`；`--keep`）。结果给出检查时已安装的环境（`environment`）。有检查项失败或未运行时，答复从不为有效：服务未能连接（`unreachable`）、在这里无法核验（`unverifiable`：它经由的代理需要凭据、不是 HTTP 代理，或两种结果都没有说明），或读不出各部件声明要连接的服务，都与部件检查失败一样不通过；可连接只表示接受了连接，不代表密钥、模型或通话可用。列表和 Host 状态中不含 `checks` |
| `GET /api/setup/parts` | manage | 每个选择实现的设置，以及它在这台 Host 上可选的实现：是否已安装、由哪个包安装；以及 Host 运行的环境，是否需要重启才会使用另一个环境 |
| `GET /api/setup/upgrade` | manage | Host 所在安装的上次升级以什么结果结束（见下文“升级后的修复”） |
| `GET /api/setup/bundles/{name}` | manage | Setup 表单显示的一个 bundle（见下文“Setup 的表单”） |
| `POST /api/setup/bundles/{name}/review`、`.../save` | manage | 检查表单的修改，或以操作的形式保存（见下文“保存表单”） |
| `POST /api/setup/bundles/{name}/plan` | manage | 发起安装之前，读取为表单的修改安装依赖时会做什么（见下文“安装表单所需的依赖”） |
| `POST /api/setup/bundles/{name}/install` | manage | 以操作的形式安装表单的修改所需的依赖（见下文“安装表单所需的依赖”） |
| `GET`、`PATCH /api/credentials` | manage | 每个凭据的来源；以操作的形式（`credentials.write`）在一次提交中保存（`set`）或删除（`remove`）已存凭据 |
| `GET /api/credentials/sign-in`、`POST /api/credentials/sign-in` | manage | 可以通过登录来填写凭据的服务，以及先前的登录留下了什么；以操作的形式（`credentials.sign_in`，见下文）登录其中一个 |
| `GET /api/credentials/sign-in/{operation}`、`POST .../choice` | manage，发起者 | 一次登录当前的步骤（要确认的页面、账号、项目、当前已存的内容）；所选的项目，只能选一次 |
| `POST /api/credentials/sign-in/cleanup` | manage | 以操作的形式（`credentials.sign_in_cleanup`）再次清理先前登录留下的内容，`forget` 中列出的则放下不管 |
| `GET /api/doctor/checks`、`POST /api/doctor` | manage | Doctor 的检查项；运行 Doctor（`metrics`、`rounds`、`authorize`），作为一个操作 |
| `GET /api/operations`、`GET /api/operations/{id}`、`POST .../cancel` | manage | 长操作：列出（附 Host 操作记录的当前位置）、读取（`?wait=` 秒数，等待下一次变化）、取消 |
| `GET /api/operations/requests/{key}` | manage | 以 `key` 命名的请求后来怎样：它的操作、只留结束状态而不留结果，或没有记录，并附记录的当前位置；从不启动任何操作 |
| `POST /api/pairing/codes`、`GET /api/pairing` | pair | 新的配对码及其邀请（给出 `url` 时先用它，再列出 Host 文档中的全部路线，每条在 `routes` 中标明来源），以 `operation`（22 个 base64url 字符）命名：Host 仍保留该操作时再次发送，得到的是它当时创建的配对码，不会再建第二个。给出 `replaces`（调用方最后看到的代次，或 null）时，只有它仍是当前配对码才会创建；否则返回 `pairing_code_changed`，什么也不创建，晚到的创建请求因此不会作废更新的配对码及其待审批申请。当前配对码及其请求 |
| `GET /api/pairing/codes/operations/{operation}` | pair | 以 `operation` 请求的配对码的结果（`pending`、`done` 及配对码现在的状态、`failed`）；从不创建配对码。`not_found` 只表示现在没有记录，既不说明它已结束，也不说明它从未执行（请求可能还没到达）；当前配对码保持不变 |
| `PUT /api/pairing/requests/{id}` | 任何人 | 设备用自己的 ID 提交的配对请求：配对码、名称、权限范围和凭据的哈希；再次发送相同内容得到同一个请求 |
| `GET`、`DELETE /api/pairing/requests/{id}` | 请求自己的凭据 | 它的状态，批准后还有设备 ID；撤回它 |
| `GET /api/pairing/requests/{id}/decision` | pair | 请求的结果，以凭据哈希指明：Host 仍保存时返回请求本身，并返回持有该凭据的设备 |
| `POST /api/pairing/requests/{id}/approve`、`.../reject` | pair | 决定一个请求；批准要说明显示的那个请求（`comparison_code`、`credential_sha256`、`scopes`）；本机请求只能由 Host 自己的用户决定 |
| `GET /api/pairing/local` | 本机入口的访问者 | 现在首台设备能否请求，是否已有一个请求在等待 |
| `PUT /api/pairing/local/{id}` | 本机入口的访问者 | 首台设备不带配对码的请求；再次发送得到同一个请求，无论是否已关闭 |
| `POST /api/pairing/local/open` | 本地用户 | 为一个请求重新开放首次授权的窗口 |
| `POST /api/pairing/local/close` | 本地用户 | 关闭没有请求在等待的、重新开放的窗口 |
| `GET /api/pairing/local/operations/{operation}` | 本地用户 | 一次开放或关闭的结果、它的窗口和请求 |
| `PUT /api/pairing/local/window` | 本地用户 | Host 应用的窗口是否显示 |
| `GET /api/devices`、`DELETE /api/devices/{id}` | pair | 已配对的设备；吊销其中一台（再次请求：吊销，或在已不存在时返回 `not_found`） |
| `POST /api/devices/self/confirm`、`DELETE /api/devices/self` | 已配对的设备 | 确认自己持有凭据；吊销自己 |
| `GET /api/remote/setting` | 任何已配对方 | [远程访问](#远程访问)的设置（`nearby`、`outside`、`relay`、`revision`、写入它的请求）；带 `request_id` 和 `base_revision` 时（仅限本地用户），返回那次修改的结果（`access` 为它设置的访问方式） |
| `PUT /api/remote/setting` | 本地用户 | 允许的全部访问方式（`nearby`、`outside`、`relay`、`base_revision`、`request_id`），只写入一次 |
| `GET /api/remote/status` | 任何已配对方 | Host 能说明的远程访问情况：从网络之外的状态及原因、发布的路线、读到的网络情况和在当前网络中持有的映射；`nearby`（是否已发布、原因、从何时起）；`relay`（状态、服务、路线、上次的问题、从何时起，以及中继是否已有它当前的文档） |
| `POST /api/host/stop` | 本地用户 | 停止 Host |

- **操作。** 启动或停止 Avatar、检查配置和运行 Doctor 都返回 `202` 和一个操作：先是 `queued`、`running`，再到 `succeeded`、`failed` 或 `canceled`。
  - 请求取消后，在工作真正结束前一直是 `cancel_requested`。
  - `phase` 说明进行到哪一步。`result` 里是这次运行的信息、检查结果或 Doctor 报告，并附上读取的每个配置文件的版本号。被取消的 Doctor 会保留已完成部分的报告。
  - Avatar 的启动或停止同一时间只能有一个，Doctor 也是。
- **请求 ID**（`Idempotency-Key`，调用者生成的 22 个 base64url 字符）对应一个调用者的一次请求。
  - 同一调用者再次发送同样的请求（同一接口、路径所指的同一对象、解析后相同的请求体），返回它当初启动的操作，不论处于什么状态，不会再执行一次；换了调用者或换了请求内容，会以 `request_conflict`（409，`details` 给出那个操作）拒绝。
  - 操作在 Host 应答之前、工作开始之前就已记录（`settings/host/operations`，见[应用 home](../layouts/application-home-zh.md)），所以应答丢失的请求可以按它的 ID 读回（`GET /api/operations/requests/{key}`），Host 重启后也可以。
  - Host 在操作结束前被中止、没能收尾（被强制结束、断电），这个操作是 `interrupted`：不知道它的工作改变了什么，需要按现状读取它所作用的对象。Host 正常停止时，正在运行的操作照旧被取消。
- **保留的范围。** 正在运行的操作和最近结束的 64 个保留完整记录；之后最多再保留 1024 个结束的操作，只记它们怎样结束、不留结果（重复这样的请求会以 `operation_ended` 拒绝，`details` 给出结束情况）；更早的不再保留。
  - 每次列出和读回都附带记录的当前位置（`journal`：`epoch`、`sequence`、`forgotten_through`；`sequence` 只会是记录中确实保存了的序号，所以在同一个 epoch 内不会回退，Host 重启后也一样）。只有在请求之前读到的位置 `epoch` 相同、`sequence` 不小于现在的 `forgotten_through` 时，查不到的请求 ID 才说明从未被接受；否则无法确定它后来怎样。
  - 请求可以带上这个位置（`AlphaAvatar-Journal: <epoch>:<sequence>`，每一份副本都相同，也是请求的一部分）：请求 ID 查不到、而记录已越过这个位置时，请求被拒绝（`request_expired`，409）。这样，早先的一份已经执行并被遗忘之后，迟到的副本不会让请求再执行一次。
  - 离开页面或连接中断都不会取消操作，只有 `POST .../cancel` 会。
- **配置**用 bundle 名称，或用绝对路径指定文件：相对路径会被拒绝，因为 Host 会从它自己的工作目录读取。`alphaavatar start` 在发出请求前会把相对路径转为绝对路径。
- **版本号**是文件原始字节（包括换行符）的 SHA-256。Avatar 的运行记录它加载时实际读取的文件；检查和 Doctor 的结果记录命令运行前后的文件，运行期间文件有变化时 `files` 为 null、`files_changed` 为 true，因为无法确定命令读到的是哪个版本。主目录中按名称引用的 bundle 和 profile，与加载的规则相同，只有真实位置在它所属的目录内时才会读取，计算版本号时也是如此：经链接指向目录之外的文件从不打开，也没有版本号。配置列表不列出这样的文件；检查和 Doctor 的结果在它的位置写 `outside`，就像已不存在或无法读取的文件写 `missing`；bundle 本身这样被拒绝时，加载不会再读取任何文件，结果中也就没有文件；正在运行的 Avatar 把它算作有变化（`restart_required`）。这两个值都不是版本号，启动不能绑定到它们（`reviewed`）。按路径指定的配置文件在它所在的位置读取，即使它是指向主目录之外的链接。
- **已保存不等于正在运行。** 保存文件原文时，只检查它能否按加载读取文件的方式读取（YAML，按后缀为 JSON 的则是 JSON，每个值都能放进它的类型），以及是否是映射：不能的被拒绝并给出行号（`invalid_config_text`，422），从不显示原文；是否有效以检查的结果为准。原文以操作的形式保存（`config.write`）：先检查，写入之前先记录它所基于的版本号和将写入的版本号；与所有操作一样，可以带调用方的请求 ID。任何保存都不会启动或重启 Avatar：正在运行的 Avatar 会一直使用它加载时的内容，直到再次启动，它的 `restart_required` 和 `changed_files` 说明它读取的内容已有变化。
- **Setup 的表单**按 start 的方式读取一个 bundle，在单独的进程中用这台 Host 的包读取，供表单填写和编辑（保存见下文），读取本身不保存任何内容。它在这台 Host 的应用主目录中先读取 .env 文件和那里已存的凭据，再按 start 的方式选择 bundle：不存在的返回 `not_found`（404），无法读取的返回 `unreadable`（500），通过链接指向主目录 bundles 目录之外文件的返回 `invalid_name`（400）。问什么、怎么问，都由各模块声明：每个设置选择的实现（`parts`，即写下的值，不论是否在可选项中；每个实现是否已安装，以及这台 Host 的 Setup 能安装包时（`installs`）由哪个包安装），每个所选部分的实现按其声明自己读取的设置及其 JSON Schema（`settings`：它的 `init_config`，以及由它逐项读取的映射，如 MCP 的服务器，每项按服务器的 schema；包括 Host 会话后端的设置），Host 和 Avatar 各部分的 JSON Schema（`schemas`），Setup 询问的能力、模型和服务器（`switches`、`models`；提供商任务的自有服务器及其密钥变量 `server_path`、`key_path`，以及服务器设置的密钥变量 `key_path`，都写在各自模块声明的位置），各部分读取的凭据和设置中引用的凭据（如 MCP 服务器的请求头，不论请求头叫什么，`${oc.env:NAME}` 和 `<NAME>` 两种写法都算），每个都按 start 读取它的规则给出（`needs`：`source` 为读到的值来自哪里，`state` 为它是否有值：`set`、`blank` 或 `unset`；凭据的空值或空白值会让位给下一个来源，而普通变量的不会，例如 `Authorization` 之外的请求头插值的变量，见[配置指南](config-zh.md#凭据)，此时为来自 `environment` 的 `blank`；读到的值不在任何来源中时，`source` 为空；同一变量的几处读取得到不同的值时，例如普通变量的插值读到空值，而占位符经填充读到 .env 文件中的值，按每种来源和状态各列一次，`purpose` 列出得到它的读取位置），以及所选内容需要安装的包和当前环境缺少的部分（`dependencies`）。各部分（section）、部件、能力开关和模型按各自模块给出的名称向人展示（`shown`：按语言给出的 `title`、简短的 `purpose`，部件另有 `use`，例如 `{"en": "Memory", "zh": "记忆"}`；模块没有给出时为空，由界面按 schema 的标题或它的角色命名）；模型按包含它的最近一层设置命名，例如它所属任务的处理器。每项凭据还给出读取它的各部分共同对应的服务（`service`，没有或不止一个时为空），以及这些部分（`readers`，按选择各部分的设置）。没有已安装的包提供的选择（Avatar 的部分或会话传输，例如手工改成尚未安装的实现）不会让表单被拒绝，尽管 start 会拒绝它：它会被列出（`unavailable`：所在设置、能力类型和实现、能提供它的包，以及这台 Host 的 Setup 能否安装这个包），它自己的设置列出但没有 schema（`available` 为假），按不分类型的方式显示。`values` 是加载后的配置，凭据已遮蔽（`api_key` 这类键下的值、schema 标记为凭据的设置中的每段文字（如服务器的请求头），以及 URL 中的凭据和查询参数）；文件中写下的每个键都附有行号，值是插值（由加载时解析）的会标出（`written`）：没有写下的设置取其 schema 的默认值。每个部分写在哪个文件（`sections`），以及每个文件读取时的版本号（`files`），说明一次修改影响哪些配置：实际读取某个名称所指文件的每个 bundle 都会列出，不论各自用什么名称、经过什么链接，修改该文件对它们都生效；名称本身是链接时，还给出它指向的文件和经这个链接读取的 bundle（`link`），因为按这个名称保存会替换链接本身，只影响这些 bundle。无法读取的 bundle（`unread_bundles`）是否读取某个 profile 无从得知。主目录中的每个 profile 都会列出（`profiles`）：它在主目录中的名称、读取时的版本号（无法读取的为空），以及与 `files` 相同的共用情况（`bundles`、`link`）。它只作为所在目录对应部分的选项（`<组>/<层>/<部分>/<名称>`，层取自该部分 schema 的声明，见[配置指南](config-zh.md#bundle-与-profile)），不作为其他部分的选项，即使它的设置也适用于那些部分。随后按新一次 start 的方式检查：把它放在这个 bundle 的该部分（不论 bundle 原来把这个部分直接写在自己文件中，还是引用了别的 profile）再加载，每次都从 start 加载 bundle 之前的环境开始，bundle 自己的加载和其他 profile 的检查补上的变量都不会带进来。能加载时，`fits` 给出这个部分（`loads`）；除了没有已安装的包提供的选择外都能加载时为 `not_installed`（附 `unavailable`，它自己的设置未检查）；无法完成检查时为 `unchecked`；每项给出它在那里选择的实现（`selects`）和这些实现需要安装的包（`dependencies`）。否则该部分拒绝它，并按 `config check` 的方式给出出错设置的位置（`refused`）。不在任何部分目录中的 profile（不作检查）、不能作为 profile 读取的（不是 YAML、不是映射、自己又引用 profile、无法读取），以及通过链接指向自己目录之外的，都列出原因（`problem`：`undetermined`；`unreadable`，能确定时附行号；`outside`，任何读取都不会打开它，包括 Host 核对版本号时，版本号为空），不影响其他 profile 的读取。读取不改任何文件，也不返回任何凭据值；这个 bundle 自己的 profile 与其他 profile 一样列出，`sections` 仍给出每个部分现在写在哪个文件中，不论它的 profile 是否在该部分的目录中。读取期间有文件被保存时（包括主目录中的任何 profile），表单被拒绝（`config_changed`，409，`details` 中给出现在的版本号），因为无法确定读到的是哪个版本；无法加载的 bundle 被拒绝，并给出出错设置的位置（`config_refused`，422，与 `config check --json` 相同）；但被拒绝的只是写下的值时，例如当前版本没有的设置或它不接受的值，这些设置会先略去，以默认值代替，表单照常返回，并逐项给出写在哪里（`refused`：位置、出错原因、文件和行号，从不包括值），供表单或文件原文修复；其他原因的拒绝，例如必填而未写的设置，仍拒绝这个表单，同时列出被略去的设置。
- **保存表单**只写入它的修改，每项写在它的键所在之处：按设置在配置中的路径（`changes`：`path` 从部分开始，与 `written` 和 `values` 中的名称相同，再加 `value` 或 `remove`），写进容纳该部分的文件，即 bundle，或 bundle 的 `profiles` 放在那里的 profile；以及为某个部分选择 profile（`profiles`：它在主目录中的名称，须在该部分的目录中，与表单提供的一致，写成 bundle 的引用；为空表示不用 profile），同一次保存中不能再修改这个部分的设置；为 bundle 自己写着的部分选择 profile 时，须同时删除这个部分。每个文件的其他字符都保留：注释、空行、引号、表单不显示的键及其顺序。设置的值与已写着的相同时，什么都不写；映射设为映射时逐个键写入；单行的值就地替换，保留这一行的注释；多行的值，或改后变成多行的，只在其中没有注释时，才从它的键所在行起重写这一项；新增的键放在它所在映射的最后一项之后，与其他键对齐；单独删除的键连同它的各行一起删除。以下情况被拒绝，什么都不写（`config_uneditable`，422，给出文件、行号和修改的路径），改为编辑原文：整体修改会丢掉其中注释的值，或映射的修改会去掉的带注释的键；路径上以内联方式书写的映射；修改会涉及的锚点或别名，以及别名位于它的锚点所指内容之中的文件（立即拒绝）；写了两次的键；有其他硬链接的文件；这次保存中实为同一个文件的两个文件；链接到自己目录之外的 profile；写出的原文读回后不恰好是原文件加上这些修改。保存基于表单读取时每个文件的版本号（`revisions`，按表单 `files` 中的名称；bundle 的总要给出，还有它要写入的每个文件），以及它选择的每个 profile 在表单中给出的版本号（`profiles` 中那一项的 `revision`，按它的 `name`）：其后被修改的文件或所选 profile 会拒绝这次保存（`revision_conflict`，409，`details` 列出被修改的文件，以及每个文件现在的状态：版本号，或 `missing`、`outside`），供重新读取表单，并在修改重叠之处重新作出修改；没有给出所选 profile 的版本号，也会拒绝（`invalid_change`，422）。经同一目录中的链接指定的 profile，写进链接指向的文件，并按那个文件的名称给出（`file`），这样共用它的仍然共用。`.../review` 只检查、不保存：按新一次 start 的方式，把这些文件当作已按保存写入的内容来加载这个 bundle（无法加载时为 `config_refused`，422，出错设置定位到这些将写入的原文中），给出它要写入的文件，以及每个文件所基于的版本号和写入后的版本号（每项修改都已写着时为空）、每个文件中将删除或替换的原有行（`removed`：每项给出 `line` 和 `text`，例如所选 profile 取代的部分及其中的注释；凭据按显示原文的方式遮蔽，并且凡是模块声明为凭据、或无法说明不是凭据的值，不论键叫什么都遮蔽，按保存前和保存后的配置分别判断；保存自己的结果中为空）、读取其中任一文件的每个 bundle（`reaches`）、无法读取的 bundle（`unread_bundles`，是否影响它们无从得知）、没有已安装的包提供的选择，以及所选内容需要安装的包。`.../save` 再检查一次，影响到调用方没有显示过的 bundle 时拒绝（`reaches`，与检查的答复相同；`impact_changed`，409，给出它影响的 bundle）；随后以操作的形式进行（`setup.save`）：写入任何内容之前，先记录每个文件所基于的版本号和将写入的版本号（`target.files`）。只有决定这次保存的条件仍然成立时才写入，在持有应用主目录配置锁时再核对一次：为此读取的每个文件（bundle、它写入的每个文件、它选择的每个 profile）仍是那个版本号、它的名称仍指向原来的文件（否则为 `revision_conflict`），读取它所写文件的 bundle 仍是检查时那些（否则为 `impact_changed`）；否则什么都不写。随后逐个替换文件并刷到磁盘，bundle 最后写入；某个文件无法写入时操作结束（`config_unwritable`，附此前已写入的文件）。已开始的写入，无论 Host 如何正常停止，都会进行到底，操作按实际结果结束；Host 在保存过程中被强制结束时，这次保存为 `interrupted`，它的 target 逐个文件说明结果：现在的版本号等于将写入的版本号的，已写入；仍是原来版本号的，没有写入；是其他版本号的，此后被修改过。一段文字可以写什么，由各模块对它所在设置的声明决定，与表单遮蔽的方式相同：标记为保存凭据的设置（如 MCP 服务器的请求头，不论请求头叫什么）只写入按加载的方式确实引用凭据的文字：含有读取变量的插值（`${oc.env:NAME}`；转义的 `\${` 是普通文字，不读取任何变量），或单独、或在认证方式之后的 `<NAME>` 占位符（`Bearer <NAME>`），其他文字被拒绝（`credential_value`，422）；没有模型类型的映射中的文字，以及没有已安装的包提供的部分自己的设置中的文字，无法说明是否是凭据，除非是引用，否则被拒绝（`invalid_change`）。表单以遮蔽形式显示的值原样发回时会被拒绝（`invalid_change`）；这台 Host 存储或读取的凭据值，以及凭据名称的键下的值，也会被拒绝（`credential_value`）。凭据作为凭据存储（`PATCH /api/credentials`），单独提交，从不与文件的保存合在一起，在文件中只写它的名称。这次写入是一个操作（`credentials.write`），在写入之前先记录：它的 target 是要保存和删除的名称，结果是写入后各凭据的情况，从不包含值；同一请求 ID 的重发按这些名称比较，因此答复丢失的写入按请求 ID 读回，从不写两次。无法保存的值（空白、含换行）在接受之前就被拒绝（`invalid_credentials`，422）；删除一个没有存储的凭据，操作以这个代码失败。保存只保留请求的哈希（操作记录中没有请求正文），target 中也没有任何原文。
- **引用凭据的文字**：在模块标记为保存凭据的设置中，以及凭据名称的键下，是指按加载的方式读取变量的文字：读取变量的插值（`${oc.env:NAME}`，带不带默认值都算），或单独、或在认证方式之后的 `<NAME>` 占位符（`Bearer <NAME>`、`Basic ${oc.env:NAME}`）；表单在这些位置可以保存这样的文字。其他插值，例如读取另一个设置的 `${a.b}`，仍是合法的配置插值，加载照旧解析，含有它的配置照常启动，只是它不算凭据的名称。它写在凭据名称的键下时（`api_key: ${a.b}`），凡是返回文件原文之处（`GET /api/configs/{kind}/{name}`），它都按值遮蔽，整份原文标为 `editable` false 并附 `problem`，因而不能以显示出来的原文覆盖保存；表单在这里保存这样的文字也会被拒绝（`credential_value`）。客户端遵守返回的 `editable`：说明为什么不能在这里保存，并给出修复的入口（在表单中把这个设置改为引用变量或占位符、把凭据作为凭据存储，或在 Host 上编辑这个文件），不说成整个配置无法启动，也从不用遮蔽后的原文或由它拼出的原文覆盖文件。没有修改的设置和文件中其余的原文都保留。
- **文件原文的读取**（`GET /api/configs/{kind}/{name}`）：除凭据名称的键下的文字和这台 Host 保存的凭据值之外，凡是已安装模块声明为凭据、或无法说明不是凭据的值（与表单隐藏的规则相同），不论键叫什么（包括 MCP 服务器的请求头）都会遮蔽，按读取这个文件的配置判断：bundle 按它自己，profile 按每个读取它的 bundle。无法判断时（没有 bundle 读取它、主目录中有 bundle 读不出，或读取它的某个 bundle 加载失败），除单独的凭据名称（不带默认值的 `${oc.env:NAME}`、`<NAME>` 占位符）之外，所有文字都遮蔽。null、数字和开关值从不算凭据。只要有内容被遮蔽，答复的 `editable` 就为 false，并附 `problem`，规则同上。
- **安装表单所需的依赖**（`POST /api/setup/bundles/{name}/install`）：按保存会写入的样子看表单的修改（请求正文与保存相同，不考虑 `reaches`；不保存任何内容），找出所选内容需要、这台安装又缺少的依赖，并按 `alphaavatar setup` 安装配置包的方式安装：先安装各部分，再安装已开启能力的本机推理依赖包，装进正在运行的环境旁边的新环境，按保存后加载这个配置包的方式检查，然后把 `current` 切换过去。不启用、不存储、也不写入配置的任何内容；模型权重不是依赖包，由各 runner 启动时或 Doctor 获取。先按 `.../review` 检查保存的方式检查，再在单独的进程中作为操作（`setup.install`）运行，进度中给出阶段，以及每个依赖包下载的字节数，之后是已安装的依赖包数量（`unit`：`bytes` 或 `packages`；`item` 为正在处理的包），直到 `current` 切换：在此之前可以取消，取消后它做出的一切都会删除，`current` 保持原样；切换时才到达的取消不会撤销切换，操作以它的结果结束。同一时间只运行一个（`operation_in_progress`，409），并与 `alphaavatar setup`、`upgrade` 和 install.sh 使用同一把锁，它们之一在运行时会失败（`install_failed`）。Host 重新启动之前仍运行它启动时的环境：结果会说明这一点（`restart_required`，附安装的 `environment`、新增的 `packages` 和字节数），`GET /api/setup/parts` 的 `environment`（`runs`、`current`）也会说明。不是从带目录的安装包运行的 Host 会拒绝（`install_unavailable`，422）；不是发布版本构建的 Host，按 `alphaavatar host start --artifacts` 指定的位置寻找自己的 wheel。请求正文可以指定阶段（`stage`）：`parts` 只安装各部分，检查每个选择都有包提供，能力的本机推理所需的依赖留到下一阶段；`whole`（默认）如上文所述。操作的目标中给出阶段。发起之前，`.../plan`（请求正文相同）读取它会做什么，不安装任何内容：当前环境是否已有这一阶段要安装的内容（`holds`）、各部分的依赖包数量（`packages`）和下载大小（`download_bytes`），以及各能力的本机推理会增加的依赖包：`whole` 阶段在当前环境已有各部分时，按所选能力给出确切数量（`local_inference_exact`），否则给出最多可能增加的数量（`local_inference_packages`、`local_inference_up_to_bytes`）、这次安装需要的空间和安装所在位置的可用空间（`needs_bytes`，它的环境已经存在时为 0；`room_bytes`）、这台机器缺少的条件（`machine`），以及这个构建自己的依赖包是否没有发布在任何地方（`unpublished`）。安装切换过去的内容会立即被读取：Setup 的表单及其检查、`config check` 和 Doctor 在各自的进程中运行，在 `current` 与 Host 使用同一个基础包时使用 `current` 中的依赖包（`GET /api/setup/parts` 也这样读取已安装的内容）；Avatar 运行在 Host 自己的进程中，因此要在 Host 重新启动之后才会使用它们（`POST /api/host/restart`）。
- **升级后的修复**（`GET /api/setup/upgrade`）读取 Host 所在安装的上次升级以什么结果结束，即 [`alphaavatar upgrade`](upgrade-zh.md) 在 `<prefix>/.upgrade.json` 中保存的结果：`upgraded`（`current` 已切换到目标版本；安装后检查了各配置包，列出每个待修复的配置包及其出错设置的位置（按部分、文件和行号），以及检查没有给出结论的配置包；由恢复步骤完成时 `checked` 为假），`pending`（没有改动，目标版本已就绪，但在修复所列配置包、再次运行同一条命令之前，无法确定要安装什么），`failed` 或 `stopped`（`current` 保持原样，并说明失败原因），以及升级前后的构建和目标构建。`upgrade` 为空：没有保存结果，或 Host 不是从安装包运行的；`problem`：保存的不是升级结果（链接、不是它的 JSON、其他格式），从不显示其内容。配置包的配置可用 `POST /api/configs/check` 按现在启动时的加载方式重新检查。
- **凭据**从不在响应中返回：只给出名称、值的来源（`environment`、`env_file` 或 `stored`，按加载时的读取顺序），以及已存凭据的修改时间。含有凭据值的文件（直接写在 `api_key` 这类键下，或是 Host 已存、从环境中读取的凭据），显示时该值会被遮蔽，且不能通过 API 保存。不是合法 YAML 的文件不会显示，因为无法确定其中凭据的位置：读取时返回 `config_not_yaml`（422），给出出错位置和文件版本号，仍可以在这个版本号之上保存替换的内容。Doctor 调用外部服务需要的同意（`authorize`）由用户在 App 中给出；这里不会有终端提问。
- **失败**会给出它的阶段（与 start 打印的一致）；对于未能加载的配置，还会给出出错的设置项和下一步，与 `config check --json` 相同。

### 通过登录填写凭据

会话后端可以提供登录它的服务来填写凭据，而不用手动输入；LiveKit 后端就为 LiveKit Cloud（`livekit_cloud`）提供这种方式，填写 `LIVEKIT_URL`、`LIVEKIT_API_KEY` 和 `LIVEKIT_API_SECRET`。Setup 的表单在它填写的每个凭据上注明这种登录（`sign_in`：方式、角色和服务）。登录在 Host 上运行，无论 Host 在哪里，由用户在自己的设备上确认：Host 所在的电脑上不会打开任何东西，不会有终端提问，也不用输入任何代码。

- **发起后**（`POST /api/credentials/sign-in`，`{"method": ...}`，带请求 ID），Host 先记录这次登录，再开始登录，并在它自己的临时目录（`settings/host/sign-in/<operation>/`，见[应用主目录](../layouts/application-home-zh.md)）中运行，从不使用账号自己的设置。它运行的 LiveKit CLI 是这个 Host 经过验证的版本，下载到缓存中，下载时按其公布的哈希核对；没有对应构建的电脑不提供登录（`available` 为 false，并说明原因）。
- **它的步骤**只能由发起者读取（`GET .../sign-in/{operation}`，只在内存中，从不写入）：`signing_in` 给出要确认的页面；`choosing` 给出账号及其项目和各自的服务器，以及 Host 当前在它要填写的每个变量下保存的内容（来源，从不包含值）；之后是 `creating`、`writing` 和 `signing_out`。用户选择一个项目（`POST .../choice`，`{"project": id}`），只能选一次（再选另一个返回 `sign_in_chosen`，列表出现之前或之后选择返回 `sign_in_not_choosing`）；15 分钟内没有确认或选择，登录即结束（`sign_in_expired`）。
- **在所选项目中创建的 key** 是登录方式声明的类型（`key_kind`）：LiveKit 的是已登录账号的个人 key（CLI 默认的类型，不是服务账号），在项目中拥有与项目其他 key 相同的权限；按 LiveKit Cloud 的说明，这个账号被移出项目时，它的个人 key 会被吊销。key 的描述为 `AlphaAvatar Host · <operation>`；请求创建之前，先记录项目和这个描述。它的服务器、key 和 secret 与 `credentials.write` 一样在一次提交中写入已存凭据，替换这些名称下已存的内容；环境或 `.env` 文件给出的值仍然优先。secret 从不在响应中返回，也不会被记录或写入日志。凭据一次只改一项：写入或登录不排队，另一项在运行时会被拒绝（`operation_in_progress`）。
- **无论怎样结束**，都先处理它创建的 key。已存凭据中有的 key 保留（即使写入在提交之后报错；写入期间收到取消，也先让写入完成）。其他的 key 只有在确认是它自己的（描述中带它的操作 ID）、并且确认未保存（读到了已存凭据，其中没有它）时才删除。读不到已存凭据、删除未得到确认，或者不确定是否已创建（应答丢失，或创建期间被取消：结束请求或终止 CLI 都不能证明没有创建）时，key 记为未知：从不凭猜测删除，之后按描述再次查找，记录保留。应答丢失、任何列表都查不到的 key，无论查找多少次（当即、按请求再次收尾、Host 重新启动后）都保持未知：列表为空不能证明它不存在，直到找到它或本人放弃；应答给出了 ID、而列表中已不再有的 key，按删除已确认处理。它从不创建第二个 key，也从不删除不是它创建的 key。
- **然后退出临时登录**并删除它的目录。key 仍未知时，临时登录改为保留（`held`），因为只有它能查找并删除那个 key，即使会话文件暂时读不出也是如此；key 处理完毕，或用户放弃那个 key 后再退出。读不出的会话文件从不当作已退出：仍会尝试退出，只有目录中不再有会话时才算确认；否则记为 `unreadable` 并保留。
- **结果**说明它保留了什么、留下了什么（`cleanup`：`key`、`session`、`home`，各为 `not_needed`、`confirmed`、`kept`、`held`、`unreadable`、`unknown` 或 `forgotten`），选定项目后还给出该项目。取消就按取消说明，它留下的内容另在 `cleanup` 中给出。错误包括：`sign_in_denied`、`sign_in_expired`、`sign_in_failed`、`no_projects`、`permission_denied`、`cli_unavailable`、`key_unknown`、`credentials_unsaved`、`credentials_unknown`（key 已创建，是否已保存未知：保留并再次核对）、`recovery_unsaved`（它无法记录之后需要清理的内容，因此没有继续）、`canceled`。
- **留下的内容**（未知的 key、未确认的退出，Host 在登录中途停止）会被列出（`pending`，含项目和留下的内容，或者说明记录无法读取），并在 Host 启动时或按请求（`POST .../cleanup`，每条结果都注明项目）再次清理。只有用户在 `forget` 中逐条列出某条记录时才会放下它：此时 Host 尽可能退出它的会话，仍未完成的内容记为 `forgotten`（未经确认），由用户自己到服务中查看。
