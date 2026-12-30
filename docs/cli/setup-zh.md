# `alphaavatar setup`

安装 bundle 所需的内容、检查它，然后把它设为默认 bundle。该命令属于 Linux x86_64 包：请先用 `install.sh` [安装该包](../DEPLOY.md#or-install-the-linux-package-then-choose-capabilities)。

```bash
alphaavatar setup                    # a new bundle, asked part by part
alphaavatar setup my-avatar          # an existing bundle, as config init made it or as edited
alphaavatar setup my-avatar --plan   # print the install plan, change nothing
```

| 选项 | 含义 |
| --- | --- |
| `BUNDLE` | 一个现有 bundle：不询问能力、模型或凭据，凭据来自环境、`.env` 或已存储的凭据；在终端中显示它的摘要和 `Install and enable?`。省略时，setup 在终端中询问 |
| `--name`, `--avatar-id` | 新 bundle 的名称（默认 `avatar`）和 Avatar ID（默认与名称相同）；不能与 `BUNDLE` 同时使用 |
| `--artifacts DIR\|URL` | 当前构建不是 release 时，其自身 wheel 所在的位置：CI 或本地构建的目录。不提供时，这类构建会在第一个问题之前被拒绝 |
| `--plan` | 以 JSON 输出第一段的安装计划，即各部分：包、大小、SHA-256，以及 `local_inference_up_to_bytes`（第二段的本机推理依赖包最多再增加的下载量；两段都不含模型权重，权重由 runner 获取）；不安装也不写入任何内容。这个版本没有的设置不影响要安装的内容：计划不考虑它，并在 `left_out` 中按位置列出，与升级时目标构建的规划方式相同；`setup` 本身会拒绝它。被拒绝时同样在那里输出 `{"error": …}`：`diagnostic` 是与报告中一致的原因，`configuration` 和 `origins` 的含义与 [`config check --json`](config-zh.md) 相同；本版本的 setup 不安装的部分属于配置问题，定位在选择它的那个设置上 |

## 询问：新 bundle

`alphaavatar setup` 以 `config init` 的方式生成新 bundle，同时询问需要人选择的内容；按 Enter 即保留每个默认值。每个默认值都是 schema 自身的默认值，也就是 demo 配置所用的取值。在终端中，它逐步询问：

1. **部分**：bundle 名称（已有 bundle 使用该名称时会再次询问）和 Avatar ID；然后按 schema 的顺序，逐个询问 schema 标记为「选择实现」的部分，问题使用 schema 给出的部分名称（`voice.stt.plugin` 为 `Speech recognition`，`tools.rag.plugin` 为 `RAG` 等）：从此版本 catalog 能安装的、该能力类型的实现中选择一个，或在该设置允许关闭时选择 `Off`（语音、虚拟形象和工具；Status events 与对话、Memory、Persona 一样始终存在）。catalog 未提供的实现（例如此版本的 Character）为关闭。MCP 默认开启但不带服务器：它与其他选中的部分一样会被安装，在其设置中添加服务器之前不连接任何服务器，此后 start 才创建它。
2. **安装**，第一段：显示 bundle、每个部分的实现和安装内容（现在下载的各部分的包，以及之后最多为你保留的能力下载的本机推理依赖包），然后询问是否安装，这是下载任何内容之前唯一的一次询问。这一段安装每个部分的实现、供应商后端、向量存储和会话传输，不含任何能力的本机推理依赖包。两段都不包含模型权重：`Model weights` 一行说明，每个 runner 在首次启动时把自己的权重获取到[模型缓存](../layouts/models-cache-zh.md)中。
3. **能力**，按已安装的包的 schema 列出：各部分 schema 标记为需要用户选择开关的每个能力（视觉；从对话、工具使用和会话音视频中提取的记忆；Persona 的画像、说话人和人脸识别），显示开或关、schema 对它的说明、它的设置，以及开启时用到的东西：模型及其供应商、它们读取的 key（缺少也能工作的标为 `if set`）、在本机运行的模型。按 Enter 即按所列接受；输入编号或名称（如 `4` 或 `environment`）会切换该项并再次列出，直到按 Enter。关闭的能力不再询问它自己的模型和凭据。然后，在这一步的同一行进行第二段安装（`local inference`）：按已安装的部分所说，安装保留下来的能力的 runner 所需的本机推理依赖包，即轮次判断、寻址、人脸和说话人模型运行所用的库，不含它们的权重；关闭的能力不下载它自己的任何内容。保留的能力如果其依赖包无法在本机运行（语义寻址的依赖包需要 x86-64-v3 CPU），会在这里被拒绝并指出，不启用任何内容。
4. **模型**，按已安装的包询问：bundle 的设置为开启的能力所选择的每个模型（对话模型、Memory 和 Persona 的每个任务、每个存储的 embedding、语音的模型和音色）。任务的供应商从其后端支持的供应商中选择，并标出当前的供应商：ENV 记忆读取音频和视频，只能用 Google。已为同类任务选择的模型会排在最前面（`As for memory.conversation_delta: …`）；当某个供应商的 API 可由自有服务器代替时，还会提供自有服务器选项，并询问其 URL。然后询问模型：从后端为该供应商、该类任务列出的模型中选择；供应商不变时当前模型排在最前面，最后一项为 `Another: type it`（自行输入）。不列出模型的供应商（OpenRouter）和自有服务器则直接输入。语音的模型和音色从所选实现列出的选项中选择，默认值在其中时被标出，也可以自行输入；实现不列出任何音色时（Voice.ai 的，即你自己的 voice ID），直接输入或按 Enter 留空。语音输入和输出各自询问是否由提供其实现 API 的自有服务器提供服务：除非服务器在本机上，否则需要 `https://`；后端会拒绝的 URL 会被再次询问。服务器读取它自己的 key 变量（见[凭据](#凭据)）。
5. **凭据**：按已安装的包所说的，各部分读取的凭据（见[凭据](#凭据)）；然后询问是否存储这些凭据。
6. **校验**：在新环境中对该 bundle 运行 `config check`，然后按这些包的描述写出 bundle 并设为默认。

语音的设置是所选实现自己的设置（`voice.tts.init_config`）：Voice.ai 的设置不接受语速和 instructions；OpenAI 的 `tts-1`、`tts-1-hd` 不读取 instructions，写为 `instructions: null`，配置中省略时也取这个值。

在终端中，从列表中选择供应商或模型：方向键移动，输入文字会把列表缩小到包含所输入内容的选项，Escape 清除输入，Enter 选择标记的选项。使用 `TERM=dumb` 或 `NO_COLOR` 时，选项带编号：输入编号，或输入只有一个选项包含的文字；Enter 选择默认项。Ctrl+C 或输入结束（Ctrl+D）会让终端保持原样，不写入任何内容。

没有终端时，setup 以退出码 1 拒绝运行，并给出 `alphaavatar setup <bundle>`。

## 指定：现有 bundle

`alphaavatar setup <bundle>` 按 `start` 的解析方式，安装 bundle 设置所选的内容（包括覆盖项和修改）：每个部分的插件、供应商的后端、向量存储，以及开关保留开启的能力的本机推理依赖包，同样分两段：先装各部分，再按已安装的部分对其设置的说明，装其能力的本机推理依赖包。只写明模型名称的模型任务，与 `start` 一样，从 provider schema 的默认值中取得其类型和后端。规划各部分时不导入任何插件；对当前环境已含全部这些部分的 bundle 再次运行时，由当前环境说明之后要装什么，不会先装第一段。bundle 的插件打开的 LanceDB 索引，如果是用不同于 bundle 为其指定的 embedding 模型生成的，同样会在安装任何内容之前失败：给该存储换一个名称，或配置生成它时所用的模型。查找索引的位置与 `start` 打开它的位置相同：其 `client_path` 指定的目录，否则是 Avatar 自身为该插件准备的目录；Qdrant 索引按 `start` 打开它的方式检查。此版本的 setup 不为其安装任何内容的选择（例如不在 catalog 中的插件），会在安装任何内容之前失败，并按其设置项指出：

```text
FAIL  Setup failed; nothing was enabled
      This release's setup installs nothing for: character.plugin: character 'airi'
```

这是 CI 和无人值守安装的方式，在 [`config init`](config.md#config-init) 之后，或使用你自己的 bundle：

```bash
alphaavatar config init my-avatar --avatar-id my-avatar
alphaavatar setup my-avatar           # credentials from the environment
alphaavatar config check my-avatar
```

凭据来自环境、`.env` 或已存储的凭据，并且不会存储任何凭据。在安装任何内容之前，按 `start` 的读取方式离线检查所选会话传输的凭据，不连接任何服务：LiveKit 的三个变量必须存在，且其 URL 必须为 `wss://`，除非服务器在本机上。任何一个缺失或格式错误都会立即失败，并指出其名称，绝不显示其值：

```text
FAIL  Setup failed; nothing was enabled
      The session transport (livekit) cannot start: LIVEKIT_API_KEY and LIVEKIT_API_SECRET are
      required, in the environment, .env or the stored credentials
```

没有终端时，不询问对计划的确认。安装后，先按已安装的包的读法列出其设置选择的能力和模型，不提问；然后按已安装的包所说的、其各部分读取的凭据，会像 `start` 那样被检查：缺少任何一个都会失败并指出其名称，不启用任何内容。然后在新环境中对该 bundle 运行 `config check`。

## 凭据

setup 询问 bundle 读取的凭据，与启动时读取和检查的一致：每个部分已安装的实现说明其设置使它读取哪些变量（它的 `api_key_env`，否则是它自己的默认变量），供应商后端说明任务的每个供应商读取哪个变量，会话传输说明它自己的变量。每个变量只问一次，并注明读取它的所有部分；关闭的部分不读取任何凭据，没有选择的供应商不询问。自有服务器读取它自己的 `ALPHAAVATAR_SERVER_KEY_<hash>`，服务器不需要 key 时可填任意文本。只在设置了才读取的变量，例如 ENV 记忆的 Google key（缺少时其模型改用应用默认凭据），列在一行中，不会询问。配置中的部分需要的变量没有值时，`start` 和 `dev` 在运行任何内容之前拒绝启动，并指出每个变量（阶段 `check the credentials`）。

- 服务器的变量名根据其 URL 的 scheme、host、端口和路径生成。写出默认端口或末尾带 `/` 仍是同一个 URL；路径不同则是另一台服务器。它的 key 只发送给该服务器，自有服务器绝不会收到 `OPENAI_API_KEY`。加载时会将该变量与应用覆盖项后生效的 `base_url` 核对：`base_url` 被改到另一台服务器或被删除的 bundle，在 [`config check`](config.md#config-check) 和 `start` 中都会失败。你自己命名的变量可以指向任何地方。
- 已在环境、`.env` 或已存储凭据中设置的值，按 Enter 即保留；空值或只含空白的值视为未设置，会被询问。哪个来源优先，见 [config 的凭据说明](config.md#credentials)。
- 输入的值只有在回答 yes 后才会存储到 `<home>/settings/credentials-<id>.env`，该文件只有你可读；已存储的值可能被其他 bundle 读取，只有再次回答 yes 才会被替换。这些值绝不会被输出或写到其他地方。

## 执行过程

- 根据包内的 catalog 分两段制定计划：先是各部分，再是保留下来的能力的本机推理依赖包；每个产物都带有版本和 SHA-256。当前环境已有的内容保留在计划中，因此之前的 bundle 仍能工作。默认 bundle 的包两段合计约需下载 815 MB（语义寻址的依赖包需要 x86-64-v3 CPU）；本机除语音活动检测外不做任何推理、RAG 也关闭时，约为 220 MB，只有第一段。模型权重不在其中，由各 runner 另行获取。
- 首先检查本机能否运行第一段的原生代码（glibc、CPU），以及可用空间：约为下载量的四倍，第二段最多可能增加的部分也计入。第二段要装的内容，在能力确定后再对照本机检查，所以关闭的能力不会让机器被拒绝。
- 先把各部分装进本次运行自己的一个环境，由它说明 bundle；再按完整计划安装（已下载的文件直接使用），然后删除第一段的那个环境。
- 在当前版本旁安装到 `<prefix>/envs/<plan>/`，或复用相同计划的环境，然后检查它：其原生库能够加载，且其 `alphaavatar config check` 接受该 bundle。
- 只有这时才将 `<prefix>/current` 切换到它并启用 bundle。对 `settings.yaml` 的一次替换同时把该 bundle 设为默认，并指明随它存储的凭据，因此即使 setup 被强制终止，两者也要么都保持原样，要么都是新的。
- 在此之前失败或被中断时，当前版本、命令、bundle、设置和凭据都保持原样，本次运行创建的环境会被删除：先将它整体移入一个带标记的暂存目录；暂存目录（本次运行的，或某次被停止的运行留下的）在最后才去掉标记，因此即使运行在这时被停止，留下的也只有带标记的暂存目录，下一次安装会删除它们。模型权重不属于计划：runner 在启动时将其下载到模型缓存中，在 `start` 和 [`doctor`](doctor.md#runtime-start) 的运行时诊断中都是如此。
- 获取 `install.sh` 使用的同一个锁 `<prefix>/.install.lock`：一个安装正在运行时，向该 prefix 进行的第二个安装会被拒绝。不是普通文件的锁，例如链接或管道，会被拒绝并保持原样。

它分六个步骤报告，每个步骤完成后占一行。在终端中，当前步骤以信号青显示，其所在行显示正在进行的下载；管道、日志或 `NO_COLOR` 下，每个产物各占一行。询问模式下，每个步骤的问题显示在该步骤下方，计划显示在确认之前。列表在询问时标出按 Enter 会选择的选项；能力先全部列出，然后原样接受，或先切换几项再接受：

```text
01  Parts
    …
    Speech recognition: ↑↓ to move, type to narrow, Enter to choose
      openai_realtime
    › openai_segment  (default)
      Off
    …
03  Capabilities
    Each as its schema has it; switch any by its number or name, or press Enter to take them as
    listed.
      1  on   Camera frames reach the model (vision.enabled)
      …
      4  on   Memories drawn from the session's audio and video by a model
              (memory.init_config.environment.enabled)
              model memory.env_delta: google gemini-2.5-flash · key GOOGLE_API_KEY if set
      …
      7  on   People recognized by their face, on this machine (persona.init_config.face.enabled)
              runs on this machine: alphaavatar.persona.face.analysis
    Switch which (Enter takes them as listed): environment
      4  off  Memories drawn from the session's audio and video by a model
              (memory.init_config.environment.enabled)
              model memory.env_delta: google gemini-2.5-flash · key GOOGLE_API_KEY if set
    Switch which (Enter takes them as listed):
03  Capabilities   6 on · 1 off
04  Models
    …
    Provider for memory.conversation_delta: ↑↓ to move, type to narrow, Enter to choose
      As for loop.init_config.model: gpt-5.6-luna
    › OpenAI  (default)
      Anthropic
      Google
      OpenRouter
      A server of your own with OpenAI's API
```

终端中的一次首次 setup 结束时的画面，保留颜色等全部效果：在 Linux、100 列下运行 `alphaavatar setup --artifacts DIR`，于 2026-12-23 录制，使用当天由本源码构建的安装包，各部分、能力和模型都保持默认值，凭据为虚构；[cli-zh.html](cli-zh.html) 收录了它和其他录制：

```terminal setup-first
AlphaAvatar / Setup

01  Parts
    Each part starts from its default: Enter keeps it.
    Bundle name [avatar]: first
    Avatar ID [first]:
    Session transport: livekit
    Context: default
    Conversation loop: realtime
    Speech recognition: openai_segment
    Speech synthesis: openai
    Voice activity detection: silero
    Status events: default
    Interaction router: default
    Virtual character: Off
    Memory: default
    Persona: default
    DeepResearch: default
    RAG: default
    MCP: default
01  Parts          Bundle first · 12 parts
02  Install

    Configuration
      Bundle                     first · will become the default
      Avatar ID                  first
      Version                    0.6.9 · linux-x86_64

    Parts
      Session transport          livekit
      Context                    default
      Conversation loop          realtime
      Speech recognition         openai_segment
      Speech synthesis           openai
      Voice activity detection   silero
      Status events              default
      Interaction router         default
      Virtual character          Off
      Memory                     default
      Persona                    default
      DeepResearch               default
      RAG                        default
      MCP                        default · no server yet: add one in its settings

    Installation
      Packages                   217, then up to 13 for local inference
      Download                   774 MB, then up to 49 MB of packages for the local inference of the
                                 capabilities you keep
      Model weights              Not included: each runner fetches its own as it first starts

    Install, then choose the capabilities and models, and enable? [Y/n]:
02  Install        217 packages
03  Capabilities
    Each as its schema has it; switch any by its number or name, or press Enter to take them as
    listed.
      1  on   Camera frames reach the model (vision.enabled)
      2  on   Memories extracted from the conversation by a model
              (memory.init_config.conversation.enabled)
              model memory.conversation_delta: openai gpt-4o · key OPENAI_API_KEY
      3  on   Memories of the tools used, extracted by a model (memory.init_config.tool.enabled)
              model memory.tool_delta: openai gpt-4o · key OPENAI_API_KEY
      4  on   Memories drawn from the session's audio and video by a model
              (memory.init_config.environment.enabled)
              model memory.env_delta: google gemini-2.5-flash · key GOOGLE_API_KEY if set
      5  on   A user's personal details from the conversation, extracted by a model
              (persona.init_config.profiler.enabled)
              model persona.profile_delta: openai gpt-4o · key OPENAI_API_KEY
      6  on   Speakers recognized by their voice, on this machine
              (persona.init_config.speaker.enabled)
              runs on this machine: alphaavatar.persona.speaker.attribute,
              alphaavatar.persona.speaker.vector
      7  on   People recognized by their face, on this machine (persona.init_config.face.enabled)
              runs on this machine: alphaavatar.persona.face.analysis
    Switch which (Enter takes them as listed):
03  Capabilities   7 on · 0 off · local inference: 6 packages, 42 MB
04  Models
    Provider for loop.init_config.model: OpenAI
      Model for loop.init_config.model: gpt-5.6-luna
    Provider for memory.conversation_delta: OpenAI
      Model for memory.conversation_delta: gpt-4o
    Provider for memory.tool_delta: OpenAI
      Model for memory.tool_delta: gpt-4o
    Provider for memory.env_delta: Google
      Model for memory.env_delta: gemini-2.5-flash
    Provider for persona.profile_delta: OpenAI
      Model for persona.profile_delta: gpt-4o
    Provider for memory.vdb_config.embedding: OpenAI
      Model for memory.vdb_config.embedding: text-embedding-3-small
    Provider for persona.vdb_config.embedding: OpenAI
      Model for persona.vdb_config.embedding: text-embedding-3-small
    voice.stt.init_config.model: gpt-4o-transcribe
    voice.stt.init_config.base_url: a server of your own with openai_segment's API? [y/N]:
    voice.tts.init_config.model: gpt-4o-mini-tts
    voice.tts.init_config.speaker: ash
    voice.tts.init_config.base_url: a server of your own with openai's API? [y/N]:
04  Models         10 chosen
05  Credentials
    Read if set: GOOGLE_API_KEY, for memory.env_delta, from Google
    OPENAI_API_KEY, for speech recognition, speech synthesis, RAG, loop, memory.conversation_delta,
    memory.tool_delta, persona.profile_delta, memory embeddings, persona embeddings, from OpenAI:
    TAVILY_API_KEY, for web search, from Tavily:
    LIVEKIT_URL, for the LiveKit server sessions use: wss://livekit.example.com
    LIVEKIT_API_KEY, for sessions, from LiveKit:
    LIVEKIT_API_SECRET, for sessions, from LiveKit:
    Store OPENAI_API_KEY, TAVILY_API_KEY, LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET in
    ~/.local/share/alphaavatar/settings, readable only by you? [y/N]:
    Not stored: start reads them from the environment or .env
05  Credentials    Ready
06  Validate       PASS · 8 runners

OK    Bundle enabled
      Default       first
      Environment   ~/.local/lib/alphaavatar/envs/e37522b2aff964a7
      Start reads OPENAI_API_KEY, TAVILY_API_KEY, LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET
      from the environment or .env.

Next
  alphaavatar doctor first
```

现有 bundle 只询问是否安装；安装后列出其能力和模型，并检查其各部分读取的凭据：

```text
01  Parts          Bundle reference · as its settings choose them
02  Install        223 packages
03  Capabilities   As the bundle's settings choose them
04  Models         As the bundle's settings choose them
05  Credentials    From the environment, .env or those stored
06  Validate       PASS · 8 runners
```

`Validate` 统计新环境中 `config check` 计划的推理 runner 数量。失败、拒绝计划或 Ctrl+C 会在 stderr 上报告为 `FAIL  Setup failed; nothing was enabled`、`WARN  Cancelled; nothing was enabled`、`WARN  Interrupted; nothing was enabled` 或 `WARN  The input ended; nothing was enabled`，原因显示在下方；使用 `--plan` 时，步骤也输出到 stderr，stdout 只留给计划的 JSON。之后用 [`alphaavatar doctor`](doctor.md) 诊断该 bundle，再用 [`alphaavatar start`](start.md) 或 [`alphaavatar dev`](dev.md) 启动它。每个界面（包括颜色）都收录在 [cli.html](cli.html) 中。

## 退出码

| 退出码 | 含义 |
| --- | --- |
| 0 | 已启用，或已输出 `--plan` 的结果 |
| 1 | 未启用任何内容：回答了 no、输入结束、没有可询问的终端且未指定 bundle、setup 不安装的选择、缺少凭据、机器或可用空间不满足、下载或检查失败、另一个安装正在运行 |
| 2 | 安装前被拒绝：`--name` 指定的 bundle 已存在、设置不可读、其他错误 |
| 130 | 被 Ctrl+C 中断；SIGTERM 为 143，SIGHUP 为 129 |
