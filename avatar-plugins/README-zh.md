# 插件布局与边界

本文说明插件工作区及其运行时边界。能力与实现状态见[插件目录](../README.md#alphaavatar-plugins)。

## 📦 包结构

```text
avatar-plugins/
├── README.md
├── foundation/
│   ├── avatar-plugins-context/
│   ├── avatar-plugins-loop/
│   ├── avatar-plugins-provider/
│   └── avatar-plugins-voice/
├── perception/
│   ├── avatar-plugins-character/
│   ├── avatar-plugins-memory/
│   ├── avatar-plugins-persona/
│   ├── avatar-plugins-router/
│   └── avatar-plugins-status/
└── tools/
    ├── avatar-plugins-deepresearch/
    ├── avatar-plugins-mcp/
    └── avatar-plugins-rag/
```

每个 `avatar-plugins-*` 目录都是独立打包的工作区成员。分层目录用于组织仓库，它们既不是 Python 包，也不是单独的发行包。

Python 命名空间仍为 `alphaavatar.plugins.<plugin>`，发行包名称仍为 `alpha-avatar-plugins-<plugin>`。分层名称不会加入导入路径、entry point、YAML 插件选择或模型缓存命名空间。

本汇总 README 包含插件包目录树。各插件的 README 说明各自的配置、行为和限制，不再重复“包结构”一节。

## 分层职责

### Foundation

Foundation 插件通过 `AvatarRuntime.foundation` 提供可复用的执行与模型服务：

```text
AvatarRuntime
└── foundation: FoundationRuntime
    ├── context: ContextManager
    ├── loop: Loop
    ├── provider: ProviderService
    └── voice: VoiceBundle
        ├── vad
        ├── stt
        └── tts
```

Host 构造 Context、Voice 和必需的 Loop，把 Foundation 绑定到运行时，然后初始化 Loop。Loop 初始化会解析其共享服务并检查流式支持；这不是一次前台模型请求。`null` Loop 不是一种禁用 Loop 的运行模式。

Context 拥有完整的原生历史、请求内投影和逐次查询准备。Provider 拥有共享模型客户端和追踪，不拥有对话历史或工具权限。VoiceBundle 拥有可复用的语音工厂；Router 拥有借用这些工厂的各个流和合成任务。

原生主链路是 Engine -> Loop -> Context/Provider -> OutputRuntime。OpenAI 流式后端与 LangChain 结构化任务后端的能力不同；当前的原生实时 Loop 需要显式选择 `backend: openai`。

### Perception

Perception 层插件提供持久记忆、身份、交互协调、角色呈现和状态反馈。这一仓库分层的范围比原始感官处理更广，也不同于 Core 的 `PerceptionRuntime`。

Router 接收 `runtime`，并借用 `runtime.foundation.voice`。其工厂把所需组件传给各处理器。Memory 独立消费已提交的 Turn 和规范 Output 记录。Persona 负责身份／资料处理。Status 消费执行事实，生成类型化的呈现决定和非递归的旁白。

Character 包通过注入的 CharacterTransport 提供原生 AIRI 浏览器生命周期。Host 拥有房间凭据和就绪回调；插件拥有自己的浏览器。共享的受信任前端单独部署，且不注册 Character 推理 runner。当前示例保持 `character.plugin: null`；启用它需要完成 Character 部署步骤。Reflection、Planning 和 Behavior 仍是计划中的能力，不是已实现的独立包。

### Tools

DeepResearch、MCP 和 RAG 各自拥有其操作 schema、实现和配置。Engine 收集已启用的能力；Loop 通过原生能力注册表调用它们，并带有显式的执行策略和授权。工具不会收到 StatusEmitter 或 `monologue` 参数。

已注册的能力不会自动获得批准。不能仅因 MCP 或 RAG 聚合能力中的某个操作是只读的，就把该聚合能力标记为只读。Sandbox 仍在计划中。

MCP 在其隔离的 runner 中拥有原生 MCP 客户端会话。每个连接的 transport／session 作用域由同一个异步任务进入和退出；runner 先关闭这些所有者，再等待其事件循环线程结束（join）。网络期限到达时会完成本地工作的收尾，而不是遗弃一个 future、从而隐式允许重复调用。RAG 存储的收尾与其已接受的操作串行执行。

## 注册与生命周期

配置按能力类型和名称选择每个实现：`voice.stt.plugin: openai_segment` 选择 `voice.stt` 类型下的 `openai_segment`。已安装的包在 `alphaavatar.<type>` 组中以该名称声明一个 entry point，指向其 `AvatarModulePlugin` 类；内置插件在各自的 `pyproject.toml` 中以同样方式声明，查找它们时不会导入任何包。工厂按键声明其部分中由它自己读取的设置及各自的类型（`settings`：`init_config` 用其设置模型，如 `{"init_config": SileroVADConfig}`；由它逐项读取的映射用 `dict[str, <每项的模型>]`，如 MCP 的 `{"init_config": MCPSettings, "servers": dict[str, MCPServerConfig]}`），用 `read(key, value)` 按声明读取其中一项，并给出它使用的推理 runner（`inference_runners`）；`config check`、Doctor 和 start 都在会话开始前校验每个声明的设置（出错时定位到所在部分）、解析这些选择，再根据这些 runner 规划 worker。缺失、重复或无法加载的实现会在选择它的设置处报错。工厂创建已配置的实例，不拥有任何特定于某次执行的状态。

工厂还说明其实现读取什么，供 setup 和启动前的检查使用：`credentials(section)` 给出其设置使它读取的变量（设置中 `api_key_env` 指定的变量，否则是它自己的默认变量）；供应商后端的 `providers(task)` 列出任务的 `provider` 可以选的供应商，范围由任务的其他设置决定（setup 把它们列为选项，任务当前所选的那一家从中按名字找出），每个都附有其 key 所在的变量、缺少 key 时能否工作、代替读取的变量，以及能否由自有服务器代替。每个后端各自列出自己的供应商。Host 只负责汇总，不另外维护清单。

### setup 会询问的设置

只有字段的 `json_schema_extra` 带有 `alphaavatar.agents.configs.setup_marks` 中的标记，`alphaavatar setup` 才会就这个设置询问用户。Setup 不维护清单，插件只需给字段加上标记；没有标记的设置按 schema 的默认值，不会被询问：

| 标记 | 加在 | 怎么问 | 例子 |
| --- | --- | --- | --- |
| `SELECTS` | 选择某个部分实现的设置（它的 `plugin`），字符串，或字符串或 null | 在 01 Parts 问它的实现，只有一个也照样列出：该部分所在路径即其能力类型（`voice.stt.plugin` 为 `voice.stt`），列出本版本 catalog 能安装的（没有 catalog 时为已安装的）实现，不能自行输入；允许为空时可选 Off | 每个部分的 `plugin`；Host 的 `rtc.backend` |
| `Switch`（类型） | bool | 在 03 Capabilities 问该能力是否开启，先给出 schema 的值。关闭后，它下面的供应商任务不再问模型，它的凭据也不再询问 | Memory `environment` 的 `enabled` |
| `asked(options, custom=)` | 字符串，或字符串或 null | 在 04 Models 问它的值：从 `options` 中选，`custom` 时也可自行输入；schema 允许为空时，按 Enter 留空。随实现而变的选项写在该实现自己的设置 schema 里 | OpenAI 语音的 `model` 和 `speaker`；Voice.ai 的 `voice_id`（自行输入） |
| `credentials(*keys)` | 值中会读取凭据的设置 | 不在 05 Credentials 询问：`alphaavatar setup` 只问各部分 `credentials` 声明的凭据。部分被选中时，start 把其中每个 `<NAME>` 占位符（由其所有者解析）和所列键下文本中的每个 `${oc.env:NAME}` 当作凭据填入、在日志中隐藏，并要求其有值；Setup 的表单把它们列在所需凭据中，附读取它的设置 | MCP 的 `servers`，键为 `Authorization` |
| `SECRET` | 值是凭据或可能含有凭据的设置，不论其中的键叫什么 | 不询问：凡是显示配置的地方（包括 Setup 的表单），其中的每段文字都被遮蔽，键保留；部分被选中时，Setup 的表单把其中的每个 `${oc.env:NAME}` 和 `<NAME>` 列在所需凭据中 | MCP 服务器的 `headers` |
| `server(remote_https=)` | 字符串或 null | 在 04 Models 问是否由自有服务器提供服务，再问 URL；`remote_https` 时，其他机器上的服务器只能用 HTTPS；key 从按该 URL 命名的变量读取 | 各语音实现的 `base_url` |

```python
from pydantic import BaseModel, Field

from alphaavatar.agents.configs.setup_marks import Switch, asked


class EnvironmentConfig(BaseModel):
    enabled: Switch = Field(
        default=True, description="Memories drawn from the session's audio and video by a model."
    )
    voice: str = Field(default="ash", json_schema_extra=asked(("ash", "coral"), custom=True))
```

字段无法满足的标记会被拒绝，例如开关不是 bool、默认值不在选项中：`check_marks` 按字段路径指出，Setup 拒绝这个 bundle，工作区的测试也会检查每个已安装的 schema。字段的 `description` 就是 Setup 和 App 为它显示的说明，也是 profile 中写在它上方的注释。只给需要用户选择的开关加标记：能力会调用有费用或需要凭据的模型、会在本机运行模型，或会把看到、听到的内容送出去。调节行为细节的开关、其他能力离不开的开关，以及 `trace.enabled` 这类诊断开关，都不要标记。由「选不选」（`plugin: null`）决定的部分，不需要自己的 `enabled`。

一种能力类型的实现，就是各个包在入口点组 `alphaavatar.<类型>` 中声明的入口点，Host 的会话后端也一样（`alphaavatar.host.rtc`）；没有任何地方按名称列出它们。选了之后、在给出某个设置之前仍不创建任何东西的部分，用其设置的 `idle` 属性说明原因（例如没有服务器的 MCP）：启动时不为它创建任何东西（不读取凭据、不打开存储、不启动 runner），Setup 和 App 在它的实现旁显示这个原因。它仍然算作已选择：Setup 会安装它，加载时会解析它并检查它已安装，表单会描述它的设置，这样才能给出它所等待的那个设置。

界面向人展示一个设置、部件或部分时用什么名称，同样由模块给出：`shown(title=, purpose=, use=)` 与字段的 setup 标记并列（`asked(...) | shown(...)`；也可以单独加在包含某个部分或部件的字段上），按语言分别给出（`{"en": "Memory", "zh": "记忆"}`）标题、简短用途，以及部件所做事情的简短名称（列出某项凭据被哪些用途读取时使用）。模型按包含它的最近一层设置命名，例如它所属任务的处理器；没有任何一层给出标题时，界面按它的角色和所在部件命名，从不用路径或猜测。展示文字与 Host 返回的其他文字一样会经过输出遮蔽：不要在另一个词前写 “basic” 或 “bearer” 这类词，否则会被当作授权信息遮蔽。

部件运行时通过网络连接哪些服务，同样由模块说明：它的工厂的 `remote_services(section)` 按地址给出它连接的每个远程服务（`ServiceAddress`：向人展示的名称、URL，以及这个 URL 本身是否是凭据；是凭据时从不显示）：设置中指定的服务器，否则是它自己的默认地址。供应商后端改为给出各供应商的地址（`ServedProvider.address`），任务自有的服务器优先。MCP 声明其设置中的每个服务器（自有服务器，按名称，并给出写着它 URL 的那项设置 `ServiceAddress.setting`，供修复时定位），DeepResearch 声明 Tavily 的服务；搜索找到、随找随读的网页，模块无法声明。检查服务可达时（`config check --reach`、Setup 的检查）只解析名称、建立连接并完成 TLS 握手，不发出任何请求、不发送凭据：可连接不代表密钥、模型或通话可用。未能连接或在这里无法核验的服务会使检查不通过；没有模块声明的服务不会连接，也不计入。

模型不需要标记：Setup 按类型 `ProviderTaskConfig` 找到每个供应商任务，无论它在部分设置的哪一层，向量库的 `embedding`（`VectorStoreConfig`）也包括在内。它列出该任务后端支持的供应商，以及每个供应商的 `ServedProvider.models` 为这类任务列出的模型；也可以自行输入其他模型。

`alphaavatar.core.lifecycle.LifecycleComponent` 定义 `on_start()` 和 `on_stop()`。`LifecycleGroup` 负责有序的启动阶段、同一阶段内独立组件的并行运行，以及按相反阶段顺序进行的清理。清理同样覆盖部分完成和尚未启动的初始化。重复的关闭请求共享所属的工作，已关闭的实例不会重新启动。

处理器接口可以保留各自的 `start()` / `stop()` 方法和有意义的收尾参数。Memory 和 Persona 在各自的运行时中保留业务专属的记录排空和持久化；这些职责不属于 Core。

`HostExecution` 在执行子进程中拥有 Engine 和 AvatarRuntime。SessionManager 依次安排附着输出、Engine，然后是输入。终止时，附着清理先释放输入接入、呈现、订阅和连接，然后 HostExecution 才完成 Engine 和 Runtime 的收尾。已接受的工具工作收尾期间，Engine 保持其内部记录消费者运行。`LiveKitConnection` 只报告连接事件并释放传输资源；它既不销毁执行，也不删除房间。

消费方插件不得关闭借用的 Foundation 服务。保持 Core 独立于 Agents、具体插件、Provider SDK 和 LiveKit。不要为了共享生命周期实现而把传输适配器引入 Engine。

## 配置与模型初始化

示例使用五个分节：Avatar Identity & Workspace、Runtime、Foundation Plugins、Perception Plugins 和 Tools Plugins；多模态示例还有第六个分节 Host & RTC Access。这些标题用于组织编写；实际的键仍是 `avatar`、`runtime`、`loop`、`context`、`voice`、`vision`、`router`、`status`、`character`、`memory`、`persona` 和 `tools`。`defaults` 包含 YAML 锚点，不是运行时配置。可选的顶层 `host`（应用托管与 RTC）和 `application`（主目录与缓存根目录）分节由 Host 读取，Host 会在严格的 AvatarConfig 校验之前移除它们。

插件配置保留在其所属插件或处理器中。主模型在 `loop.init_config.model` 下配置；时序对齐属于 `runtime.perception.temporal_alignment`。对话提取与整合属于 `memory.init_config.conversation.pipeline`。

`prepare_inference_runners()` 把已校验的 AvatarConfig 传给插件自身的选择器。Worker 重建所选计划；所选 runner 在初始化期间、开始处理实时请求之前解析并加载模型。导入和工厂注册不得下载或加载模型。更改启用的组件需要重启应用。

`InferenceRunner` 是一个执行契约，不是全局 runner 注册表。下载、离线使用和清理见[模型缓存](../docs/layouts/models-cache.md)，已存储的个人数据与备份见 [Avatar 工作区](../docs/layouts/avatar-workspace.md)，完整配置见[示例](../examples/README.md)。

## 工作区维护

将新包放在合适的分层下，并让其公开命名空间独立于物理目录。更改包布局时，同步更新工作区源、发布包列表、依赖和锁文件。

保留包内相对资源，并更新相对于仓库的路径、可编辑源和文档链接。AIRI 仍是 Character 的子模块。保留其固定的修订版本；源码层面的生命周期集成并不能证明真实的渲染器／RTC 验证已经成功。

```bash
uv lock --check
uv sync --all-packages --locked
```

插件目录中每个插件添加一行，而不是每个处理器或后端各一行。明确标出计划中和不受支持的集成。参见[贡献指南](../CONTRIBUTING.md)和 [v0.6.8 开发版发布说明](../docs/releases/v0.6.8.md)；原生 Host 取代了 Agents SDK 的 worker 托管，但全新安装验证以及真实 RTC／渲染器验证仍是单独的要求。
