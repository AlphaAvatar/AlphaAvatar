# Copyright 2026 AlphaAvatar project
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
"""The management service's layers depend in one direction: ``api`` on the components and
``security``, the components (by function) on ``security`` and each other without cycles,
``security`` on nothing of theirs. Among the components, what decides (a setting, a pairing, a
device, an operation) knows nothing of the network: only what connects imports aiohttp
(``NETWORKED``: the entries the Host is reached by, a gateway's mappings, the relay). No module
reaches into another's private names. Checked on the source's imports."""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

import alphaavatar.host.service.management as management

ROOT = Path(management.__file__).parent
PACKAGE = "alphaavatar.host.service.management"
# The components that connect: they alone may use aiohttp (a server, a client).
NETWORKED = ("components.entries", "components.remote.mapping", "components.remote.relay")


def _module(path: Path) -> str:
    parts = list(path.relative_to(ROOT).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join([PACKAGE, *parts])


def _imports(path: Path) -> list[tuple[str, tuple[str, ...], bool]]:
    """Each import of ``path``: the module, the names taken from it, and whether it is made for
    type checking only."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    package = _module(path) if path.name == "__init__.py" else _module(path).rpartition(".")[0]
    found: list[tuple[str, tuple[str, ...], bool]] = []

    def visit(nodes: list[ast.stmt], typing_only: bool) -> None:
        for node in nodes:
            if isinstance(node, ast.If) and getattr(node.test, "id", None) == "TYPE_CHECKING":
                visit(node.body, True)
                visit(node.orelse, typing_only)
            elif isinstance(node, ast.Import):
                found.extend((alias.name, (), typing_only) for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ""
                if node.level:
                    anchor = package.split(".")[: len(package.split(".")) - node.level + 1]
                    base = ".".join([*anchor, base]) if base else ".".join(anchor)
                found.append((base, tuple(alias.name for alias in node.names), typing_only))
            elif isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                visit(node.body, typing_only)
            elif isinstance(node, ast.If | ast.Try | ast.With):
                for field in ("body", "orelse", "finalbody", "handlers"):
                    for child in getattr(node, field, []):
                        visit(
                            child.body if isinstance(child, ast.ExceptHandler) else [child],
                            typing_only,
                        )

    visit(tree.body, False)
    return found


def _layer(module: str) -> str:
    """``components.<name>``, ``security``, ``api``, or a root module's name."""
    parts = module.removeprefix(PACKAGE + ".").split(".")
    return ".".join(parts[:2]) if parts[0] == "components" else parts[0]


SOURCES = sorted(ROOT.rglob("*.py"))
# What each layer may not import from the management service (any import, typing included,
# unless the rule says runtime).
FORBIDDEN = {
    "components": {"api", "service", "client"},
    "security": {"components", "api", "service", "client"},
}


def _networked(path: Path) -> bool:
    """Whether the module at ``path`` connects (``NETWORKED``)."""
    module = _module(path).removeprefix(PACKAGE + ".")
    return any(module == part or module.startswith(part + ".") for part in NETWORKED)


def _ours(imported: str) -> str | None:
    return _layer(imported) if imported.startswith(PACKAGE + ".") else None


@pytest.mark.parametrize("path", SOURCES, ids=lambda path: str(path.relative_to(ROOT)))
def test_each_layer_imports_only_what_lies_beneath_it(path):
    layer = _layer(_module(path)) if path != ROOT / "__init__.py" else "__init__"
    top = layer.split(".")[0]
    for imported, names, typing_only in _imports(path):
        if top == "components" and not _networked(path):
            assert not imported.startswith("aiohttp"), f"{path}: a component imports {imported}"
        theirs = _ours(imported)
        if theirs is None:
            continue
        their_top = theirs.split(".")[0]
        assert their_top not in FORBIDDEN.get(top, set()), f"{path} imports {imported}"
        if top == "api" and their_top == "service":
            assert typing_only, f"{path} imports the service at run time"
        # Another layer's (or component's) private names stay its own.
        if theirs != layer:
            private = [name for name in names if name.startswith("_") and name != "__version__"]
            assert not private, f"{path} takes {private} from {imported}"


def test_the_components_depend_on_each_other_without_a_cycle():
    edges: dict[str, set[str]] = {}
    for path in SOURCES:
        layer = _layer(_module(path))
        if not layer.startswith("components."):
            continue
        for imported, _, _ in _imports(path):
            theirs = _ours(imported)
            if theirs is not None and theirs.startswith("components.") and theirs != layer:
                edges.setdefault(layer, set()).add(theirs)

    def visit(node: str, trail: tuple[str, ...]) -> None:
        assert node not in trail, f"a cycle: {' -> '.join((*trail, node))}"
        for following in edges.get(node, ()):
            visit(following, (*trail, node))

    for start in edges:
        visit(start, ())
    assert edges  # They do depend on each other: avatar on configuration and operations, ...
