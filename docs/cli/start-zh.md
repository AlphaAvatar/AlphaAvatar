# `alphaavatar start`

启动一个 Avatar：在这个应用主目录下正在运行的 Host 上，或在它自己的 Host 上。

```bash
alphaavatar start [<bundle> | <file>] [KEY=VALUE ...]
```

- **已有 Host 在运行**（[`alphaavatar host start`](host-zh.md)）：start 请求它启动 Avatar，显示进度，然后在前台跟随这个 Avatar。Ctrl+C 或 SIGTERM 停止这个 Avatar，Host 继续运行。如果那里已有 Avatar 在运行，请求会被拒绝：请先停止它。
- **没有 Host 在运行**：start 在本进程中运行一个 Host（含管理服务），并在其中运行 Avatar。这个 Host 与它的 Avatar 同生命周期：Ctrl+C 或 SIGTERM 会把两者都停止，Avatar 停止或失败时也一样。见[谁启动什么](host-zh.md#谁启动什么什么会停止它)。
- 按名称加载 bundle，或加载 YAML／JSON 文件，省略时加载默认 bundle；见[选择配置](config.md#choosing-a-configuration)。
- 每个变量依次从环境、`.env`（`ENV_FILE`）、[`alphaavatar setup`](setup.md) 存储的凭据中读取；见[凭据](config.md#credentials)。
- INFO 级别日志；健康检查服务器位于 `127.0.0.1:8081`；它自己的 Host 的管理服务，本机入口位于 `http://127.0.0.1:8091`（[设置](host-zh.md#设置)），该端口被占用时只保留本地 socket。
- 首次运行时创建应用主目录和 Avatar 工作区。
- Ctrl+C 或 SIGTERM 会在其拥有的所有资源释放后停止它。
- 启动前校验配置；[`alphaavatar config check`](config.md#config-check) 执行相同的校验，但不启动。

| 退出码 | 含义 |
| --- | --- |
| 0 | 正常停止 |
| 1 | 运行中失败；在已有 Host 上，启动请求被拒绝（那里已有 Avatar 在运行）也是 1 |
| 2 | 配置或启动错误 |
| 130 | 被中断 |

无论哪种情况，启动失败的原因（阶段和诊断）都相同；在已有 Host 上，失败原因可以继续查询（`alphaavatar host status`），并且可以在那里重试。

开发时请使用 [`alphaavatar dev`](dev.md)。
