# `alphaavatar upgrade`

将 Linux x86_64 安装升级到另一个构建：升级其基础包；当 `current` 运行的环境由 [`alphaavatar setup`](setup.md) 创建时，还升级默认 bundle 的环境。
两者都先在当前基础包和环境旁边准备并检查，然后一次性切换。
`current` 运行的构建负责校验和解包目标构建，其余步骤由目标构建自己的代码执行（[交接](#交接)）。
该命令属于 Linux 包；在源码检出中，用 `git pull` 和 `uv sync --all-packages --locked` 更新。

```bash
alphaavatar upgrade --check                 # the current build, the latest release's, and whether it upgrades
alphaavatar upgrade                         # to the latest release
alphaavatar upgrade --version 0.6.9         # to that release
alphaavatar upgrade --file ./alphaavatar-0.6.9-<commit>-linux-x86_64.tar.gz   # a CI build
```

| 选项 | 含义 |
| --- | --- |
| `--check` | 显示当前构建、目标构建以及是否属于升级；不做任何更改，对发布版本只下载其清单 |
| `--version X.Y.Z` | 使用该发布版本，而不是最新版本 |
| `--file PACKAGE` | 已下载的包，例如某个提交的 CI 构建；其 SHA-256 取自 `--sha256` 或其旁边的 `PACKAGE.sha256` |
| `--sha256 HEX` | 包的 SHA-256，代替其旁边的 `.sha256` 文件 |
| `--artifacts DIR\|URL` | 目标构建自身 wheel 所在的位置：相对于运行 `upgrade` 的目录的路径，或 URL；CI 构建默认在 `--file` 旁边，发布版本默认在该发布中 |

升级前停止 `alphaavatar start`，升级后再重新启动。

## 构建

构建以其 ID `<version>-<commit>` 区分（由带改动的检出构建时还会加上 `-dirty.<time>`），以其包清单中的记录为准。
同一版本的两份构建，例如 0.6.9 的两份 CI 构建，是两个不同的构建，任一个都可以升级到另一个：

```text
AlphaAvatar / Upgrade

OK    Upgradable to AlphaAvatar 0.6.9-3ade593c77ca
      Current      0.6.9-0600b13e01d0
      Target       0.6.9-3ade593c77ca
      From         /srv/ci/alphaavatar-0.6.9-3ade593c77ca-linux-x86_64.tar.gz

Next
  alphaavatar upgrade --file /srv/ci/alphaavatar-0.6.9-3ade593c77ca-linux-x86_64.tar.gz
```

若目标就是 `current` 正在运行的构建，则它已是当前构建：`--check` 会如此说明，`upgrade` 立即结束，不做任何更改。
包文件在原位置识别，依据其 SHA-256 和包内的清单，因此无需复制，也无需暂存。
较旧的版本不算升级：`--check` 会如此说明，`upgrade` 会拒绝。
清单中没有声明本构建所用修订号的[交接](#交接)的构建也是如此：`--check` 说明无法从本构建升级到它，`upgrade` 在解包任何内容之前拒绝。
声明了另一个修订号的构建，用它自己的 `install.sh` 安装，该脚本使用那个修订号；没有声明交接的构建不执行升级，此时不建议任何其他做法。

发布版本在其包旁边发布 `alphaavatar-linux-x86_64.manifest.json`，因此下载包之前即可知道其构建：`--check` 只读取该文件，升级到已是当前构建的目标时也是如此。
发布版本的包是 `alphaavatar-<version>-linux-x86_64.tar.gz` 及其 `.sha256`，与 `install.sh --version` 获取的相同；其自身的 wheel 也在该发布的文件中。

要复现两份 CI 构建之间的升级，将每份构建的文件（Linux 包工作流的 `alphaavatar-linux-x86_64-<commit>` artifact）分别下载到各自的目录，用 `install.sh --file` 安装第一份并完成 setup，再用 `--file` 升级到第二份：其 wheel 取自它的旁边。

## 执行过程

```text
AlphaAvatar / Upgrade

01  Package        AlphaAvatar 0.6.9-3ade593c77ca · SHA-256 checked
02  Plan           Bundle my-avatar · 213 packages · 773 MB, then up to 49 MB for local inference
03  Install        219 packages · 815 MB
04  Validate       PASS · 8 runners

OK    Upgraded to AlphaAvatar 0.6.9-3ade593c77ca
      Previous     0.6.9-0600b13e01d0
      Current      ~/.local/lib/alphaavatar/envs/73bcf97c85db5e92
      Bundle       my-avatar
      The previous version and its environment stay until `alphaavatar cleanup` removes them.

Next
  alphaavatar doctor my-avatar
```

1. **Package**，由 `current` 运行的构建执行：与 `install.sh` 相同，包须与其 SHA-256 一致：给定的文件先在原位置校验，再校验本次运行自己的副本；或者校验下载的包；解包的正是该副本或下载的包。它被解包到 `<prefix>/versions/<build>/`，并按 `install.sh` 的方式检查：其命令报告自身版本，帮助能够运行，基础包的原生库能够加载。`current` 不受影响。随后升级交接出去，之后的步骤都由目标构建执行。
2. **Plan**，由目标构建的执行器执行：它按自己的 setup 的两段安装方式为默认 bundle 规划环境：用它自己的 `alphaavatar setup <bundle> --plan` 给出各部分，由它的配置解析器读取 bundle 的设置，由它的包目录给出所需的包；本机推理依赖包最多可能增加的部分用于计算所需的可用空间。规划还会保留当前环境已有的内容，因此之前 setup 过的 bundle 仍可使用。目标构建没有的设置不影响它要安装的内容，规划时略过这些设置；目标构建无法从配置确定要安装什么时，升级在这里停下，处于待完成状态（见[下文](#目标构建拒绝配置时)）。当 `current` 运行的是没有 setup 环境的基础包时，只切换到目标构建的基础包。
3. **Install**：先把各部分装进本次运行自己的一个环境；目标构建自己的代码在其中按 bundle 当前的设置，读出开启的能力的 runner 所需的包，与它的 setup 在 03 所做的一样：setup 之后才开启的能力（例如人脸识别）会在这里装上它的包；某个部分自身设置中目标构建没有的设置同样略过；无法据此确定要安装什么时，升级在这里停下，处于待完成状态。然后由目标构建自己的安装代码，将这个完整计划中的每个包安装到当前环境旁边的 `<prefix>/envs/<plan>/`，每个包须与目标构建的包目录记录的大小和 SHA-256 一致；第一段的那个环境随后删除。模型权重不是包：runner 启动时把自己的权重获取到模型缓存中。
4. **Validate**：新环境的命令报告目标版本，其原生库能够加载，默认 bundle 的设置所选的内容都已安装，设置按规划时的方式读取。所用凭据来自环境变量、`.env` 和已存储的凭据，与 `start` 的取法相同，每项取第一个有值的来源：环境变量中为空或只有空白的值让位于文件中的值，再让位于已存储的值。随后在新环境中按 `start` 的读取方式（`config check`）检查主目录中的每个 bundle，先检查默认 bundle：某个 bundle 的配置被拒绝时，不会阻止升级，升级结束时列出它的配置待修复；检查没有给出结论的 bundle 列为未检查，绝不算作通过。

只有到这时，`<prefix>/current` 才切换，且只切换一次，随后经由它运行命令；如果命令报告的不是目标版本，`current` 会切回原处。
升级会获取 `<prefix>/.install.lock`，即 `install.sh`、`setup` 和 `cleanup` 获取的同一把锁，并在交接期间一直持有，直到目标构建的执行器结束：一次安装运行期间，向该 prefix 的其他安装会被拒绝。
默认 bundle 以及目标构建的命令读取的已存储凭据，在持有锁之后才读取，规划和检查使用同一份：刚刚结束的 `setup` 留下的状态，就是规划和检查所依据的状态。
这些命令从 `/` 运行：它们读取的 `.env` 就是 `upgrade` 启动时读取的内容，不会再次读取该文件，即使 `ENV_FILE` 是相对路径也是如此。

切换前发生失败或收到信号时，`current`、命令以及原版本和原环境保持原样，本次运行创建的内容会被删除：它创建的每个目录都在信号暂缓处理期间移入目标位置，并记录为本次运行所有，因此无论信号何时到达，都不会遗留目录。
它删除的基础包或环境先整体移入带标记的暂存目录；每个暂存目录，无论是它自己的还是被中止的运行遗留的，最后才去掉标记：即使在那时被中止，运行也只会留下带标记的暂存目录，由下一次 `install.sh`、`setup`、`upgrade` 或 `cleanup` 删除。
失败原因输出到 stderr：

```text
FAIL  Upgrade failed; AlphaAvatar 0.6.9-0600b13e01d0 stays current
      Cannot get insightface-1.0.1-py3-none-any.whl:
        https://files.pythonhosted.org/packages/…/insightface-1.0.1-py3-none-any.whl: URLError
```

目标构建拒绝的配置不算失败：升级结束时列出它待修复，或处于待完成状态（见[下文](#目标构建拒绝配置时)）。
执行器自己的失败由它在 stderr 上说明，只说一次：`upgrade` 不再补充，并以执行器的退出码结束。
包与其 SHA-256 不一致、wheel 无法获取或不一致、机器缺少目标构建所需的 glibc 或 CPU、可用空间不足，都会以同样的方式失败；本机按实际要安装的内容检查，即各部分，以及开启的能力的包，所以关闭的能力不会让机器被拒绝。

不会写入应用主目录中的任何内容：默认 bundle 及其 profile、Avatar ID、设置、已存储的凭据、工作区和模型缓存都保持原样。
原版本及其环境保留在 prefix 中，直到在 Host 停止后由 [`alphaavatar cleanup`](cleanup.md) 删除；没有回退到它们的命令。

每次升级以什么结果结束，都保存在 prefix 中（`<prefix>/.upgrade.json`，替换上一次的），供 Host 告诉 App（Setup 的升级后修复，[`GET /api/setup/upgrade`](host-zh.md#管理-api)）：已升级（附待修复的配置包，每个出错设置给出部分、文件和行号，以及未检查的配置包）、待完成（附待修复的配置包）、失败或已停止，以及升级前、升级后和目标构建；从不保存任何值。由目标构建的执行器保存；交接之前就失败的，由本命令保存；执行器来不及保存就结束时，由恢复步骤保存，此时没有检查各配置包。install.sh 在交接之前自己的失败不会保存。

## 目标构建拒绝配置时

目标构建只按它自己的代码读取配置：严格按当前的 schema，不为旧写法提供别名，也不改写任何内容。程序先完成更新：目标构建没有的设置不影响它要安装的内容，所以规划和对安装内容的检查都略过这类设置；安装并检查通过后，按 `start` 的读取方式检查每个 bundle，逐个指出被拒绝的设置，由用户或 agent 修复。只有目标构建无法从配置确定要安装什么时，升级才停下等待。两个构建之间能否直接升级由目标构建判断：它只报出自己拒绝的内容，不多说。

| 升级的结束方式 | 何时 | 留下什么 |
| --- | --- | --- |
| `OK  Upgraded to …`，退出码 0 | 主目录中的每个 bundle 都检查通过 | `current` 是目标构建 |
| `WARN  Updated to …; configuration to repair`，退出码 0 | 安装并检查通过后，目标构建拒绝某个 bundle 的配置，默认 bundle 或其他 bundle | `current` 是目标构建；列出的每个 bundle 附有要修复的内容，检查通过之前无法启动 |
| `WARN  Updated to …; bundles not checked`，退出码 0 | 安装并检查通过后，某个 bundle 的检查没有给出结论：不是配置本身的错误（例如它所选的包没有安装）、非零退出或没有给出结论，或检查没能运行 | `current` 是目标构建；列出的每个 bundle 附有检查为何结束，检查通过之前不能确定它能否启动 |
| `WARN  Upgrade pending; … stays current`，退出码 3 | 目标构建无法从默认 bundle 的配置确定要安装什么：拒绝了某个它有的设置的值（规划时的各 section，或各部分安装之后某个部分自己的设置）、所选的部分它不提供，或某个文件无法作为配置读取（无法读取、不是 UTF-8 文本、不是 YAML、含有它的 YAML 类型无法表示的值、嵌套过深无法读取、不是映射） | 一切保持原样，应用主目录逐字节不变；目标构建的基础包保留在 `<prefix>/versions/<target>/`，已准备好 |
| `FAIL  Upgrade failed; … stays current`，退出码 1 或 2 | 下载、SHA-256、包、机器、安装，或对已安装内容的检查失败 | 一切保持原样；本次运行创建的内容已删除 |

在配置未经改动的 v0.6.9 安装上运行 `install.sh`，文件保持原样：

```text
05  Validate       PASS · 8 runners

Configuration to repair

  Bundle reference
    Voice configuration is not compatible with AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227;
    repair it:
      configs/profiles/reference/plugins/foundation/voice/main.yaml
        profiles.voice of bundle reference
        line 7  vad.min_speech_duration is not a setting of this version
        …
        line 18  stt.model is not a setting of this version
        …

    Memory configuration is not compatible with AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227;
    repair it:
      configs/profiles/reference/plugins/perception/memory/main.yaml
        profiles.memory of bundles reference, second
        line 17  init_config.retrieval.enabled is not a setting of this version

  Bundle second
    …

  How AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227 writes each section, by its own command
  into an empty application home, this one left as it is; a part whose packages are not installed
  has its own settings (init_config) left empty there:
  ALPHAAVATAR_HOME="$(mktemp -d)" alphaavatar config init reference --avatar-id reference

06  PATH           ~/.local/bin is on PATH already

WARN  AlphaAvatar 0.6.9 installed; configuration to repair
      Build        0.6.9-94fad4f7c031-dirty.20261224153227
      Command      ~/.local/bin/alphaavatar
      Current      ~/.local/lib/alphaavatar/current -> envs/cfbaee0ea3bd3e9b
      Bundle       reference
      Repair       reference, second
```

每个被拒绝的设置都按加载时读取它的文件指出，与 [`config check`](config-zh.md#config-check) 的指法相同：归在它所配置的部分之下，指出 bundle 自己的文件，或它的 `profiles` 放在该 section 下的 profile（并列出引用这个 profile 的所有 bundle），以及该键所在的行。`is not a setting of this version` 是目标构建的 schema 对它没有的键给出的结论，仅此而已：不会推测这个设置应放到别处。

修复时，按报出的内容修改，再用 `alphaavatar config check <bundle>` 重新检查：它一次报出这个版本没有的全部设置，包括各部分自己的设置，所以一轮修复就能处理完；被拒绝的值会让该部分的读取停在那里，修复后再次检查可能会报出更多。检查通过之前，`start`、`dev` 和 App 的启动都会拒绝这个 bundle，与拒绝任何无法加载的配置一样。按报告给出的方式，把目标构建自己的 `config init` 运行到一个空的应用主目录，会写出目标构建所接受的每个 section；包尚未安装的部分，其自身设置在那里为空，可查看它的 README。规划时略过的设置不会安装它所开启的内容：配置检查通过后，`alphaavatar setup <bundle>` 会安装其设置现在需要的内容，其余的直接复用。

### 待完成

```text
WARN  Upgrade pending; AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224152522 stays current
      AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227 is ready, in
      ~/.local/lib/alphaavatar/versions/0.6.9-94fad4f7c031-dirty.20261224153227, but cannot tell
      what to install from bundle reference's configuration, its files in
      ~/.local/share/alphaavatar:

      Vision configuration is not compatible with AlphaAvatar
      0.6.9-94fad4f7c031-dirty.20261224153227; repair it:
        configs/profiles/reference/plugins/foundation/vision/main.yaml
          profiles.vision of bundle reference
          line 13  frame_budget is not a setting of this version

      Memory configuration is not compatible with AlphaAvatar
      0.6.9-94fad4f7c031-dirty.20261224153227; repair it:
        configs/profiles/reference/plugins/perception/memory/main.yaml
          profiles.memory of bundles reference, second
          line 9  maximum_memory_num is not of the type it takes

      Repair it, then run the same install or upgrade command again: it plans from the configuration
      again before anything changes, and each part's own settings, read once its packages are
      installed, may then name more.
      How AlphaAvatar 0.6.9-94fad4f7c031-dirty.20261224153227 writes each section, by its own
      command into an empty application home, this one left as it is; a part whose packages are not
      installed has its own settings (init_config) left empty there:
  ALPHAAVATAR_HOME="$(mktemp -d)" /home/me/.local/lib/alphaavatar/versions/0.6.9-94fad4f7c031-dirty.20261224153227/bin/alphaavatar config init reference --avatar-id reference
```

规划在第一处无法据以安装的配置处停下；报告指出目标构建在那里拒绝的内容，以及同时发现的它没有的设置。各部分自己的设置由该部分的包读取，所以目标构建在各部分安装之后才读取它们：修复后再次运行可能会报出更多内容。继续升级时，修复报出的内容，再运行同一条 `alphaavatar upgrade` 或 `install.sh`：已准备好的目标构建按原样接着使用，一切都会在做出任何更改之前重新规划和检查。为目标构建修复过的文件，可能被 `current` 运行的构建拒绝：从修复开始到升级完成，保持 Host 停止。`alphaavatar cleanup` 会像删除其他 `current` 不使用的基础包一样，删除已准备好的目标构建；下一次升级会重新解包。

## 交接

从第 2 步开始，升级由目标构建执行：`upgrade` 从 `/` 启动目标构建自己的命令 `<prefix>/versions/<target>/bin/alphaavatar upgrade --continue FD`。
参数只有一个继承下来的描述符；描述符中是交接文档，即安装程序写入管道后关闭的 JSON：

| 字段 | 内容 |
| --- | --- |
| `revision` | 本契约的修订号，即目标构建清单中声明的 `handover` |
| `transaction` | 本次升级的 ID |
| `prefix` | 安装目录 |
| `lock` | `<prefix>/.install.lock` 的描述符，由安装程序持有并继承下来 |
| `source`、`target` | `current` 运行的构建，以及本执行器所属的构建 |
| `unpacked` | 目标构建的基础包是否由安装程序为本次升级解包 |
| `home` | 目标构建读取其设置和已存储凭据的应用主目录 |
| `current` | 交接时 `current` 指向的位置 |
| `artifacts`、`release` | 目标构建自己的 wheel 所在位置：URL，或从 `/` 起的目录（`--artifacts` 按 `upgrade` 运行时所在目录转成的绝对路径，或 `--file` 的旁边），或者它的发布 |
| `step` | 执行器第一步显示的编号 |
| `result` | 执行器切换后写入 `current` 运行内容的文件，包括配置待修复的 bundle（`repair`），需要时也包括默认 bundle，以及检查没有给出结论的 bundle（`unchecked`） |

其中没有凭据，argv 中也没有任何交接内容：执行器读取继承的环境变量（`upgrade` 读到的 `.env` 值也放在其中，代替再次读取文件），并自行读取已存储的凭据。
动手之前，执行器先对照安装核对交接文档：描述符正是该 prefix 的锁且已被持有，执行器从目标构建的基础包运行，`current` 仍指向交接时的位置，应用主目录与文档一致。
没有持有本 prefix 锁的文档会被拒绝，因此 `--continue` 不能用来绕过锁；wheel 目录写成相对路径的文档同样会被拒绝，因为执行器从 `/` 运行，会读到别处。

执行器在做任何更改之前，把事务记录到 `<prefix>/.upgrades/<transaction>.json`：源构建和目标构建、`current` 原来的指向，以及它创建的每个目录，每个都在目录出现之前写入。
切换完成，或者在失败或被中止后回滚完毕，它删除这份记录，作为最后一步；失败时，本次升级解包的基础包在事务的环境之后最后删除。
无人持有锁时仍留下的记录，表示其执行器已不在：下一次 `install.sh`、`setup`、`upgrade` 或 `cleanup` 会先让目标构建自己的代码恢复它（`upgrade --recover FD`），再做其他事：已经切换且运行的是目标构建，就算完成；否则 `current` 切回原来的指向，事务创建的内容被删除。
目标构建的基础包已不存在的记录，没有留下可以完成的内容。

执行器启动的每个进程（例如创建新环境的进程），以及这些进程再启动的进程，环境变量中都带有事务 ID（`ALPHAAVATAR_UPGRADE_TRANSACTION`）。
执行器被信号结束时，这些进程可能仍在运行：恢复在删除或切换任何内容之前，先结束其中仍在运行的每一个（无论它现在归属哪个父进程），并等到一个也不剩。
有进程无法结束时，恢复停止，不删除任何内容，记录保留给下一次恢复。

执行器记录事务之前，安装程序解包的基础包仍归安装程序负责：交接文档无法生成、执行器没有启动，或执行器在记录写入前结束，安装程序都会在执行器结束后删除这个基础包。
记录写入后，基础包由记录负责：由事务的回滚或恢复删除；恢复失败、记录保留时，基础包也一并保留。
执行器以状态 3 结束时，表示它无法从默认 bundle 的配置确定要安装什么：除这个基础包之外的内容都已回滚，安装程序保留它，留给下一次运行。
这是本契约的修订号 3：修订号 2 没有 `unchecked`，修订号 1 既没有这个状态，也没有 `repair`。

Ctrl+C 会同时到达两个进程：执行器只停止一次，回滚并说明，`upgrade` 以同样的方式结束。
只发给 `upgrade` 的信号，由它转给执行器；执行器正在启动时到达的信号，在执行器运行后立即转交。
执行器被无法处理的信号结束时，`upgrade` 让目标构建的代码恢复其事务，然后以失败结束。
`upgrade` 被这样的信号结束时，执行器独自继续，锁由它自己持有，最终完成或回滚。

`install.sh` 在另一个构建的 setup 环境之上安装某个构建时，以同样的方式交接升级：该构建的执行器为默认 bundle 规划、安装并检查环境，再把 `current` 切换过去，其步骤编号接在 `install.sh` 的前两步之后；环境不会被丢下，只剩新的基础包。
不接受该 `install.sh` 所用修订号交接的包会在那里被拒绝，安装保持原样。

## 退出码

| 退出码 | 含义 |
| --- | --- |
| 0 | 已升级、目标已是当前构建，或已打印 `--check` 的结果；目标构建安装后某个 bundle 的配置被拒绝时显示 `WARN  Updated to …; configuration to repair`，某个 bundle 的检查没有给出结论时显示 `…; bundles not checked` |
| 1 | 未做任何更改：下载、SHA-256、包、安装，或对已安装内容的检查失败；版本较旧，或目标构建不接受本构建修订号的交接；另一个安装正在运行；不是从 Linux 包运行 |
| 2 | 未做任何更改：其他错误 |
| 3 | 升级待完成：除已准备好的目标基础包外没有任何更改；默认 bundle 的配置修复之前，目标构建无法确定要安装什么 |
| 130 | 被 Ctrl+C 中断；SIGTERM 为 143，SIGHUP 为 129 |
