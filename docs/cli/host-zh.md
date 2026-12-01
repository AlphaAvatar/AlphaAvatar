# `alphaavatar host`

运行 Host 管理服务，并管理某个应用主目录下正在运行的 Host。

```bash
alphaavatar host start [--bind ADDRESS] [--port PORT]
alphaavatar host status [--json]
alphaavatar host stop
alphaavatar host pair [--url URL] [--approve REQUEST | --reject REQUEST]
alphaavatar host devices [--revoke DEVICE]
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

- 每个应用主目录只运行一个 Host。再次执行 `host start` 会被拒绝，并指出正在运行的那一个。
- 由 `start` 启动的 Host 保持 `start` 一贯的行为：在前台运行，随其 Avatar 结束，并返回 start 的退出码。如果要让 Host 一直在，供 App 配置和重启 Avatar，请运行 `alphaavatar host start`（例如作为服务单元），再在它上面启动 Avatar。
- 停止 Avatar 会释放这次运行拥有的资源：会话、执行进程和共享推理。应用主目录、已保存的配置和 Avatar 工作区保持不变。
- [`alphaavatar dev`](dev-zh.md) 只运行运行时本身，不带管理服务。

## `host start`

在前台运行管理服务。它在两处监听：

- **本地 socket**，位于一个私有目录中，由应用主目录的 `run/host.json` 指明。能访问它的就是 Host 自己的用户：下面的 CLI 命令都通过它访问。
- **网络监听**，默认 `127.0.0.1:8091`。通过它访问的任何人只能得知这是哪个 Host、如何配对；其余操作都需要已[配对](#配对设备)设备的令牌。

`--bind` 和 `--port` 只对本次运行覆盖下面的设置；端口 `0` 表示使用任意空闲端口。

| 退出码 | 含义 |
| --- | --- |
| 0 | 正常停止 |
| 1 | 运行中失败 |
| 2 | 设置无效，或无法监听 |
| 3 | 这个应用主目录已有 Host 在运行 |

### 设置

应用主目录 `settings/settings.yaml` 中的 `management` 段，在任何 Avatar 配置之前读取：

```yaml
management:
  bind: 127.0.0.1        # 网络监听的地址
  port: 8091             # 0：任意空闲端口
  url: https://host.example:8091  # 客户端访问它的地址，与监听地址不同时设置
  tls:                   # PEM 文件，供通过网络访问 Host 的客户端使用
    certificate: /path/to/host.crt
    key: /path/to/host.key
  origins: []            # 允许浏览器从哪些 Web App 来源调用 API
```

网络监听不在回环地址上时总是使用 TLS：设备令牌和凭据会经过那个网络。没有设置 `tls` 时，Host 使用自己的证书：第一次使用时生成密钥，保存在 `settings/management.key`（只有你能读取），并为它生成证书 `settings/management.crt`，到期前用同一密钥重新签发。没有证书机构为它担保，所以设备按它的公钥信任它：`host pair` 显示为 `tls key`，并写进邀请；续签的证书公钥不变，换了密钥则需要重新确认。设置了 `tls` 时，按原样使用其中的证书。也可以绑定回环地址，在前面放一个 TLS 代理，此时设备看到的是代理的证书。`url` 是 `host pair` 和 `/api/host` 告诉客户端的地址，例如代理的地址或本机的名称；不设置时就是监听地址，而 Host 监听所有地址（`0.0.0.0`、`::`）时则为未知，因为客户端无法连接这样的地址。由 `start` 启动的 Host 打不开网络监听时（例如端口被占用），会在没有它的情况下继续运行，本地 socket 仍然可用；`host start` 则会停止。

## `host status`、`host stop` 和 `stop`

- `host status` 显示正在运行的 Host：版本、协议修订、构建、主目录、网络 URL、指纹、Avatar 的状态；失败之后还显示失败的阶段和原因。`--json` 输出 API 的 `/api/host/status` 返回的内容。
- `stop` 停止 Avatar，并等到它这次运行拥有的资源都已释放。没有 Avatar 在运行时，它会说明这一点并以 1 退出。
- `host stop` 停止 Host，并等到它释放应用主目录。

没有 Host 在运行时，这些命令以 1 退出。正在运行的 Host 与 CLI 的发布版本或协议修订不同时（例如升级之后仍在运行的旧 Host），这些命令同样以 1 退出：CLI 会说明哪一方较旧，并提示停止 Host、再用当前版本启动（Host 较新时，则提示使用它那个版本的 CLI）。`host stop` 仍能停止这样的 Host：它的 API 拒绝这个 CLI，CLI 便向它的进程发送 SIGTERM，任何版本的 Host 都会因此停止。

## 配对设备

一台设备（例如手机上的 App）只需配对一次，之后持有自己的令牌：

1. 在 Host 所在的机器上，`alphaavatar host pair` 创建一个一次性配对码，显示 Host 的网络地址、指纹和 TLS 公钥，并给出邀请：一个二维码及其中的链接（`alphaavatar://pair?...`）。配对码 10 分钟内有效；新建一个会替换旧的。
2. 设备用相机扫码或打开链接（也可以手动输入地址和配对码），核对地址和 Host 后，发送配对码，附上名称和一个由它自己生成的密钥。终端会显示这个请求：设备名称、设备指纹和它请求的权限范围。
3. 把指纹与设备上显示的核对一致后，批准或拒绝。没有终端时，`host pair` 打印配对码后退出；用 `--approve REQUEST` 或 `--reject REQUEST` 决定。

邀请包含要访问的地址、配对码及其到期时间、Host 的 ID 和指纹，以及 Host 使用自己的证书时的 TLS 公钥；不含任何令牌或凭据。它不是网络通道：地址必须能从设备访问到，所以可以用 `--url` 指定另一个地址，例如代理的 HTTPS 地址，或设备经私人网络访问 Host 的地址。地址必须是 HTTPS，只有在 Host 本机上才可以是明文 HTTP。Host 监听所有地址时，邀请使用本机在局域网中、与监听相同协议族的地址（`::` 为 IPv6）；没有设备能访问的这类地址时，不生成邀请，并说明原因。

批准后，设备用自己的密钥取回令牌，只能取一次；配对码随即作废。拒绝会使配对码失效，连续输错十次也会。配对码和未决定的请求随 Host 结束。已配对的设备保存在 `settings/management.json` 中，每台只保存令牌的哈希，直到执行 `alphaavatar host devices --revoke DEVICE`。

| 权限范围 | 允许 |
| --- | --- |
| `manage` | 配置、凭据、Doctor、Avatar 和操作；默认 |
| `pair` | 配对码、配对决定和已配对的设备 |

Host 自身的生命周期（`host stop`）只由其本地用户控制。

## 管理 API

基于 HTTP 的 JSON，本地 socket 和网络监听上相同。它的契约由 Host 的协议模型导出（`avatar-host/alphaavatar/host/service/management/api/contract.json`）：每个接口、谁可以调用、读取和返回什么、会给出哪些拒绝，以及操作的重复提交和取消如何处理。App 的类型和校验由它生成，协议修订是整个契约的哈希。

- **先问版本。** `GET /hello` 不需要任何凭据，也不携带秘密，返回 `{product, version, protocol, build}`：客户端拿来与自己比较的发布版本和协议修订，以及只用于诊断的 Linux 包构建。
- **每个 `/api/` 请求**都携带 `AlphaAvatar-Version` 和 `AlphaAvatar-Protocol`，两项都与 Host 相同才会处理：缺少时以 400（`version_required`）拒绝；不同时以 426（`version_mismatch`，`details` 给出双方的版本和协议修订）拒绝，任何处理都不会执行。本地 socket 上 CLI 的请求同样检查。发布版本不同时无论哪一方较旧都会拒绝：没有兼容层，也没有 `/v1/` 路径。
- 通过网络访问时，发送 `Authorization: Bearer <token>`。被拒绝时返回 `{"error": {"code", "message", "details"}}`，状态码按错误码取 400、401、403、404、409、422 或 426，例如 `avatar_running`、`revision_conflict` 和 `operation_in_progress` 都是 409。

| 路由 | 权限范围 | 作用 |
| --- | --- | --- |
| `GET /hello` | 任何人，不需要版本 | 产品、它的发布版本和协议修订，以及它的构建 |
| `GET /api/host` | 任何人 | 这是哪个 Host：ID、AlphaAvatar 版本、URL、TLS、指纹、它自己的证书的公钥（`tls_spki`）、是否开放配对 |
| `GET /api/host/status` | manage | Host、它的协议修订和构建、它的 Avatar，以及正在运行的操作 |
| `GET /api/avatar` | manage | Avatar 的状态；它这次运行的信息（加载了什么、读取的每个文件的版本号、失败原因）；运行时的状态；它读取的文件保存过新版本时的 `restart_required` |
| `POST /api/avatar/start`、`/api/avatar/stop` | manage | 启动（`target`、`overrides`）或停止 Avatar，作为一个操作；启动的操作会给出它的 `run`，停止时给出 `run` 则只停止那一次运行 |
| `GET /api/configs` | manage | bundle 和 profile 及其版本号，以及默认 bundle |
| `GET`、`PUT /api/configs/{bundles\|profiles}/{name}` | manage | 读取文件原文，或在读取时的 `base_revision` 之上保存 |
| `POST /api/configs/bundles` | manage | 像 `config init` 那样创建 bundle 及其 profile |
| `PUT /api/configs/default` | manage | 选择默认 bundle |
| `POST /api/configs/check` | manage | 对一个配置执行 `config check`，作为一个操作 |
| `GET`、`PATCH /api/credentials` | manage | 每个凭据的来源；在一次提交中保存（`set`）或删除（`remove`）已存凭据 |
| `GET /api/doctor/checks`、`POST /api/doctor` | manage | Doctor 的检查项；运行 Doctor（`metrics`、`rounds`、`authorize`），作为一个操作 |
| `GET /api/operations`、`GET /api/operations/{id}`、`POST .../cancel` | manage | 长操作：列出、读取（`?wait=` 秒数，等待下一次变化）、取消 |
| `POST /api/pairing/codes`、`GET /api/pairing` | pair | 新的配对码及其邀请（给出 `url` 时使用它）；当前配对码及其请求 |
| `POST /api/pairing/requests`、`GET /api/pairing/requests/{id}` | 任何人 | 设备的配对请求；它的状态，批准后一次性给出令牌（`X-Device-Key`） |
| `POST /api/pairing/requests/{id}/approve`、`.../reject` | pair | 决定一个请求 |
| `GET /api/devices`、`DELETE /api/devices/{id}` | pair | 已配对的设备；吊销其中一台 |
| `POST /api/host/stop` | 本地用户 | 停止 Host |

- **操作。** 启动或停止 Avatar、检查配置和运行 Doctor 都返回 `202` 和一个操作：先是 `queued`、`running`，再到 `succeeded`、`failed` 或 `canceled`。
  - 请求取消后，在工作真正结束前一直是 `cancel_requested`。
  - `phase` 说明进行到哪一步。`result` 里是这次运行的信息、检查结果或 Doctor 报告，并附上读取的每个配置文件的版本号。被取消的 Doctor 会保留已完成部分的报告。
  - 带 `Idempotency-Key` 请求头重复提交同一类操作时，只要那个操作的记录还保留着（正在运行，或在最近结束的 64 个之内），就返回同一个操作；不比较请求内容和调用者，Host 重启后不再保留。
  - Avatar 的启动或停止同一时间只能有一个，Doctor 也是。
- **配置**用 bundle 名称，或用绝对路径指定文件：相对路径会被拒绝，因为 Host 会从它自己的工作目录读取。`alphaavatar start` 在发出请求前会把相对路径转为绝对路径。
- **版本号**是文件原始字节（包括换行符）的 SHA-256。Avatar 的运行记录它加载时实际读取的文件；检查和 Doctor 的结果记录命令运行前后的文件，运行期间文件有变化时 `files` 为 null、`files_changed` 为 true，因为无法确定命令读到的是哪个版本。
- **已保存不等于正在运行。** 保存文件只检查它是不是 YAML 映射；是否有效以检查的结果为准，正在运行的 Avatar 会一直使用它加载时的内容，直到再次启动。
- **凭据**从不在响应中返回：只给出名称、值的来源（`environment`、`env_file` 或 `stored`，按加载时的读取顺序），以及已存凭据的修改时间。含有凭据值的文件（直接写在 `api_key` 这类键下，或是 Host 已存、从环境中读取的凭据），显示时该值会被遮蔽，且不能通过 API 保存。不是合法 YAML 的文件不会显示，因为无法确定其中凭据的位置：读取时返回 `config_not_yaml`（422），给出出错位置和文件版本号，仍可以在这个版本号之上保存替换的内容。Doctor 调用外部服务需要的同意（`authorize`）由用户在 App 中给出；这里不会有终端提问。
- **失败**会给出它的阶段（与 start 打印的一致）；对于未能加载的配置，还会给出出错的设置项和下一步，与 `config check --json` 相同。
