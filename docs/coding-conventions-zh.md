# 编码约定

AlphaAvatar 的 Python 代码应有的写法。范例是 `avatar-core/alphaavatar/core/perception/runtime.py` 和 Memory 插件（`MemoryRuntime`、`MemoryStore`、`MemoryContextState`、`PassiveRecall`）。

## 代码顺序

模块和类从上到下阅读，每个名称都在使用之前定义：

- 模块以许可证头和 `from __future__ import annotations` 开头，然后是按组排列的导入：标准库、第三方、`alphaavatar` 绝对导入、相对导入；仅用于类型标注的导入放在 `TYPE_CHECKING` 下。模块的私有辅助函数和私有类放在使用它们的公共代码之前。
- 类的顺序为：一行文档字符串、类常量（`_UPPER_CASE`，按用途分组）、`__init__`、属性、静态方法，然后是其他方法。
- 每个赋值只设一个名称：每个模块常量和每个字段各占一行（`AGENT = profile("agent")`，下一行 `FOUNDATION = profile("plugins/foundation")`），不一次设置多个（`AGENT, FOUNDATION = ...`）。把一个本身包含多个值的结果拆开（如 `heading, message = text.splitlines()[:2]`）不在此列。
- 函数定义在调用它的代码之前：私有方法放在调用它的方法上方。相互递归的函数是唯一的例外。
- 私有方法放在公共方法之前，除非类用 `"""Source state operations"""` 或 `"""Runtime operations"""` 这样的分区字符串划分为功能分区；在每个分区内，这一顺序同样适用。
- 生命周期放在最后：私有实现（`_start`、`_stop`、`_close`）放在其公共入口（`start` 和 `stop`，或 `on_start` 和 `on_stop`）之前。
- 必须在持锁状态下运行的方法以 `_locked` 结尾；后台循环命名为 `_consume_*`；任务的完成回调命名为 `_*_done` 或 `_observe`。

划分为功能分区的类，示例如下：

```python
class PerceptionRuntime:
    """Session-scoped full-duplex perception runtime."""

    _MAX_SPEECH_SOURCES = 256

    def __init__(self, *, session_id: str, clock: RuntimeClock | None = None) -> None: ...

    @property
    def has_active_speech(self) -> bool: ...

    """Helper"""

    def _publish_event_locked(self, ...) -> PerceptionEvent: ...

    """Cutoff operations"""

    def _capture_cutoff_locked(self) -> PerceptionCutoff: ...

    def capture_cutoff(self) -> PerceptionCutoff: ...
```

## 数据类型、枚举和配置

包里的数据类型和枚举与使用它们的代码分开存放：

- 承载数据而非行为的类，放在包的 `schemas/` 子包中，每个主题一个模块（`schemas/report.py`、`schemas/session.py`）：dataclass、`NamedTuple`、表示记录或消息的 pydantic 模型。只读取或转换自身数据的方法（如 `to_dict`）不改变这一点。
- 枚举（`Enum`、`StrEnum`、`IntEnum`）以同样方式放在包的 `enums/` 子包中。固定的一组状态或种类用枚举表示，而不是字符串：既不用字符串的 `Literal`，也不直接写出并比较字符串值，例如 setup 标记的 `{"setup": "profile"}`（应为 `SetupMark.PROFILE`）。
- 每个子包的 `__init__.py` 用 `__all__` 重新导出其中的名称，其他模块从子包导入：`from .schemas import Report`、`from ..enums import CheckStatus`。
- 有行为的类和异常留在拥有它们的模块中。
- 配置不属于 schema：配置模型，以及由它们构建的配置对象（如 `ApplicationConfig`），留在其所有者处。只服务于本目录的配置（例如某个 processor 的配置）就是该目录的 `config.py`；被其他配置组合、或需要与其他配置区分的，以所配置的内容命名为 `<主题>_config.py`，例如 `alphaavatar.agents.configs` 中的 `avatar_config.py`、`runtime_config.py`，`alphaavatar.host.configs` 中的 `host_config.py`、`application_config.py`；只由 Host 某个部分读取的配置（如 `health_config.py`、`session_config.py`）留在该部分的目录中。
- 以 `config.py` 或 `<主题>_config.py` 命名的模块定义配置，除此之外只放处理这些配置的逻辑，例如读取或规范化其中的值。其他处理操作不放在这里：包含这类操作、或不定义任何配置的模块，按它做的事情命名，例如 `utils/vdb/backend.py`（向量库的后端、所需的包、嵌入来源和目录），而不是 `utils/vdb/config.py`。

`alphaavatar.core.session` 和 `alphaavatar.host.tools.doctor` 就是这样组织的。

## 构造函数字段

设置较多字段的 `__init__` 按用途对字段分组：借用的服务和设置、身份、预算、正在处理的状态、生命周期。
每组之前有一个空行和一行注释，说明该组包含什么。
第一组紧跟在签名之后，不加空行。
由另一个字段构建的字段放在那个字段之后，在组与组之间和组内都是如此。
例如 Loop 插件中的 `LoopExecution`：

```python
    def __init__(self, request: LoopRequest, ...) -> None:
        # The run (its run, Turn and context IDs), its request and settings, and what it borrows.
        self._identity = LoopIdentity(uuid4().hex, request.turn_id, request.context_id)
        self._request = request
        self._runtime = runtime

        # Its limits, and the options its model requests start from.
        self._budget = ExecutionBudget(request, asyncio.get_running_loop().time())
        self._generation_options = self._budget.options(config.reasoning, finalizing=False)

        # Lifecycle: why it is cancelled, whether its task has begun, and its one shared close.
        self._cancel_reason: str | None = None
        self._started = False
        self._close_task: asyncio.Task[None] | None = None
```

## 函数体

在函数内部，做明显不同事情的代码块，或各自跨越多行的代码块，之间用一个空行分隔。
注释不是必需的：只有当一个代码块明显独立、且从代码本身看不出其用途时，才为它加一句简短注释；重复代码或文档字符串的注释应省略。
例如 Provider 插件中的 `_vertex`：

```python
def _vertex(kwargs: dict) -> bool:
    """Whether the Google SDK authenticates through Vertex AI, as it decides itself: its
    ``vertexai`` setting, else GOOGLE_GENAI_USE_VERTEXAI, else a project or credentials given.
    Vertex AI takes its own credentials (ADC) and needs no API key."""
    from pydantic import TypeAdapter, ValidationError

    # Its own setting first, parsed as the SDK's ``bool | None`` field parses it: "false",
    # "0", "no" or "off", as an interpolated setting gives them, are False.
    try:
        vertexai = TypeAdapter(bool | None).validate_python(kwargs.get("vertexai"))
    except ValidationError:
        return True  # Not a flag: the SDK refuses it, by its own name, before any key is read.
    if vertexai is not None:
        return vertexai

    chosen = os.getenv("GOOGLE_GENAI_USE_VERTEXAI", "").lower()
    if chosen in ("true", "1", "yes", "false", "0", "no"):
        return chosen in ("true", "1", "yes")

    return kwargs.get("project") is not None or kwargs.get("credentials") is not None
```

守卫，即会 `return`、`raise`、`continue` 或 `break` 的 `if`，与它检查的值放在一起：产生这个值的语句和其后的守卫是同一个代码块，中间不空行；越过守卫继续执行的代码开始下一个代码块，前面空一行。守卫之后如果只剩结束同一个判断的那一行 `return`、`raise`、`continue` 或 `break`，它们仍是同一个代码块。在 `_vertex` 中，`try` 产生 `vertexai`，对它的检查紧跟其后；下一个来源 `chosen` 在空行之后开始。

下面的例子都先给出错误写法。

**每个值与它的守卫放在一起，守卫之后空一行。** 不要这样：

```python
if (client := _client(report)) is None:
    return NO_HOST
status, answer = client.call("POST", "/v1/avatar/stop")

if status != 202:
    _refused(report, answer)
    return 1
report.pending("Stopping…")
```

而是：

```python
if (client := _client(report)) is None:
    return NO_HOST

status, answer = client.call("POST", "/v1/avatar/stop")
if status != 202:
    _refused(report, answer)
    return 1

report.pending("Stopping…")
```

**循环中也一样。** 不要这样：

```python
for key, item in items:
    if key in seen:
        continue
    seen.add(key)
    kept.append(item)
```

而是：

```python
for key, item in items:
    if key in seen:
        continue

    seen.add(key)
    kept.append(item)
```

**一个判断保持为一个代码块。** 不要这样：

```python
if source.default:
    return f"alphaavatar {name}"

return f"alphaavatar {name} {source.bundle}"
```

而是：

```python
if source.default:
    return f"alphaavatar {name}"
return f"alphaavatar {name} {source.bundle}"
```

**注释写代码本身看不出的内容。** 不要这样：

```python
# Copy the environment.
environ = dict(os.environ)
```

而是：

```python
environ = dict(os.environ)  # Before the .env file and any credentials fill it.
```

`packaging/` 和 `scripts/` 下的 shell 脚本遵循同样的规则。

正在修改的代码遵循这些规则；无人改动的代码不会仅为符合这些规则而重排。
