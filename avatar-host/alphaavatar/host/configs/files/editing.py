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
from __future__ import annotations

import bisect
import copy
import math
import re
from dataclasses import dataclass
from functools import cache
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Sequence

_STR = "tag:yaml.org,2002:str"
_HEADER = re.compile(r"[|>][-+0-9]*")  # A block scalar's indicators, before any comment
_WIDTH = 1 << 30  # Never folded: a value is one line where YAML allows it


class UneditableError(ValueError):
    """A change a file's text cannot take where its key is written without changing what the
    change does not name: why, in fixed text, and the line it concerns (null: the file as a
    whole); never a line of the file, which may hold a credential."""

    def __init__(self, problem: str, line: int | None = None) -> None:
        self.problem, self.line = problem, line
        super().__init__(problem if line is None else f"{problem} (line {line})")


@dataclass(frozen=True)
class Change:
    """A value set at ``path``, the keys leading to it from the file's top, or the key there
    removed (``remove``)."""

    path: tuple[str, ...]
    value: Any = None
    remove: bool = False


class _Implied(Change):
    """A removal a mapping's change implies, the key missing from the mapping given: never
    asked for itself, so it drops no comment."""


@cache
def _dumper(indentless: bool) -> type:
    """``yaml.SafeDumper`` writing a text of several lines as a literal block, and a sequence
    under a key at that key's column (``indentless``) or a step in."""
    import yaml

    class Dumper(yaml.SafeDumper):
        def increase_indent(self, flow: bool = False, indentless: bool = False) -> None:
            return super().increase_indent(flow, indentless and self.indentless_sequences)

    def text(dumper: yaml.SafeDumper, value: str) -> Any:
        style = "|" if "\n" in value else None
        return dumper.represent_scalar(_STR, value, style=style)

    Dumper.indentless_sequences = indentless
    Dumper.add_representer(str, text)
    return Dumper


class _Text:
    """A file's text with where each of its lines begins, and the line ending it uses."""

    def __init__(self, text: str) -> None:
        self.text = text
        self.newline = "\r\n" if "\r\n" in text else "\n"
        self._starts = [0, *(found.end() for found in re.finditer("\n", text))]

    def line(self, index: int) -> int:
        return bisect.bisect_right(self._starts, index) - 1

    def start(self, index: int) -> int:
        """Where the line holding ``index`` begins."""
        return self._starts[self.line(index)]

    def end(self, index: int) -> int:
        """Where the line holding ``index`` ends, before its line break."""
        found = self.text.find("\n", index)
        found = len(self.text) if found < 0 else found
        return found - 1 if found > 0 and self.text[found - 1] == "\r" else found

    def after(self, index: int) -> int:
        """Where the line after the one holding ``index`` begins: the text's end for its last."""
        found = self.text.find("\n", index)
        return len(self.text) if found < 0 else found + 1


def _block_scalar(node: Any) -> bool:
    import yaml

    return isinstance(node, yaml.ScalarNode) and node.style in ("|", ">")


def _end(node: Any, text: str) -> int:
    """Where a value's last written character ends: a block collection's last content, never
    the comments and blank lines that follow it; a block scalar's last line that holds any."""
    import yaml

    if isinstance(node, yaml.ScalarNode):
        start, end = node.start_mark.index, node.end_mark.index
        return start + len(text[start:end].rstrip()) if _block_scalar(node) else end
    if node.flow_style:
        return node.end_mark.index
    if isinstance(node, yaml.MappingNode):
        return max(max(_end(key, text), _end(value, text)) for key, value in node.value)
    return max(_end(item, text) for item in node.value)


def _shared(root: Any) -> set[int]:
    """The nodes reached more than once: anchored and aliased, so that a change of one is a
    change of every place naming it."""
    import yaml

    seen: set[int] = set()
    shared: set[int] = set()
    stack = [root]
    while stack:
        node = stack.pop()
        if id(node) in seen:
            shared.add(id(node))
            continue
        seen.add(id(node))
        if isinstance(node, yaml.MappingNode):
            stack.extend(item for pair in node.value for item in pair)
        elif isinstance(node, yaml.SequenceNode):
            stack.extend(node.value)
    return shared


def _recursive(root: Any) -> Any | None:
    """A node holding itself (an alias inside what its anchor names), or None: walked once, each
    node entered, then left, so that a node met again while it is entered is its own
    ancestor."""
    import yaml

    entered: set[int] = set()
    left: set[int] = set()
    stack: list[tuple[Any, bool]] = [(root, False)]
    while stack:
        node, leaving = stack.pop()
        if leaving:
            entered.discard(id(node))
            left.add(id(node))
            continue
        if id(node) in entered:
            return node
        if id(node) in left:
            continue
        entered.add(id(node))
        stack.append((node, True))
        if isinstance(node, yaml.MappingNode):
            stack.extend((item, False) for pair in node.value for item in pair)
        elif isinstance(node, yaml.SequenceNode):
            stack.extend((item, False) for item in node.value)
    return None


def _reaches(node: Any, shared: set[int]) -> bool:
    import yaml

    if id(node) in shared:
        return True
    if isinstance(node, yaml.MappingNode):
        return any(_reaches(item, shared) for pair in node.value for item in pair)
    if isinstance(node, yaml.SequenceNode):
        return any(_reaches(item, shared) for item in node.value)
    return False


def _nested(keys: Sequence[str], value: Any) -> Any:
    for key in reversed(keys):
        value = {key: value}
    return value


def _rendered_key(key: str) -> str:
    import yaml

    written = yaml.dump(key, Dumper=_dumper(True), allow_unicode=True, width=_WIDTH)
    return written.removesuffix("\n...\n").rstrip("\n")


def _rendered(
    key: str, value: Any, column: int, *, indentless: bool, step: int
) -> tuple[str, list[str]]:
    """``key: value`` as YAML at ``column``, a mapping under a key ``step`` further in: what
    follows the key's colon on its line, and the lines after it, indented; a value is one line
    where YAML writes it as one."""
    import yaml

    dumped = yaml.dump(
        {key: value},
        Dumper=_dumper(indentless),
        allow_unicode=True,
        default_flow_style=False,
        sort_keys=False,
        width=_WIDTH,
        indent=min(max(step, 2), 9),  # As far as YAML's writer indents
    )
    first, *rest = dumped.rstrip("\n").split("\n")
    rest = [" " * column + line if line else line for line in rest]
    return first[len(_rendered_key(key)) + 1 :], rest


def _indentless(root: Any) -> bool:
    """Whether the file writes a sequence under a key at that key's column, as YAML allows; a
    file writing none takes it so too."""
    import yaml

    stack = [root]
    while stack:
        node = stack.pop()
        if isinstance(node, yaml.MappingNode):
            for key, value in node.value:
                if isinstance(value, yaml.SequenceNode) and not value.flow_style:
                    return value.start_mark.column == key.start_mark.column
                stack.append(value)
        elif isinstance(node, yaml.SequenceNode):
            stack.extend(node.value)
    return True


def _step(root: Any) -> int:
    """How far the file indents a mapping under a key: the first it writes, else 2."""
    import yaml

    stack = [root]
    while stack:
        node = stack.pop()
        if isinstance(node, yaml.MappingNode):
            for key, value in node.value:
                if isinstance(value, yaml.MappingNode) and not value.flow_style and value.value:
                    return max(1, value.value[0][0].start_mark.column - key.start_mark.column)
                stack.append(value)
        elif isinstance(node, yaml.SequenceNode):
            stack.extend(node.value)
    return 2


class _Edit:
    """One change of one text, as its YAML composes now."""

    def __init__(self, text: str, change: Change) -> None:
        import yaml

        self._lines = _Text(text)
        self._change = change
        self._root = yaml.compose(text, Loader=yaml.SafeLoader)
        self._shared = _shared(self._root) if self._root is not None else set()
        self._indentless = _indentless(self._root) if self._root is not None else True
        self._step = _step(self._root) if self._root is not None else 2

    def _line(self, node: Any) -> int:
        return node.start_mark.line + 1

    def _refuse(self, problem: str, node: Any | None = None) -> UneditableError:
        return UneditableError(problem, None if node is None else self._line(node))

    def _rendered(self, key: str, value: Any, column: int) -> tuple[str, list[str]]:
        return _rendered(key, value, column, indentless=self._indentless, step=self._step)

    def _colon(self, key: Any) -> int:
        """Where a key's colon is: on its line, after the key, spaces apart at most."""
        text, at = self._lines.text, key.end_mark.index
        while at < len(text) and text[at] in " \t":
            at += 1
        if at >= len(text) or text[at] != ":":
            raise self._refuse("A key is written over several lines", key)
        return at

    def _comment(self, key: Any, value: Any, colon: int) -> str:
        """The comment on a key's line, as written after its value there (empty: none)."""
        text, lines = self._lines.text, self._lines
        if value.start_mark.index == value.end_mark.index:  # Nothing written
            rest = text[colon + 1 : lines.end(colon)]
        elif lines.line(value.start_mark.index) != lines.line(colon):  # A block on later lines
            rest = text[colon + 1 : lines.end(colon)]
        elif _block_scalar(value):
            header = text[value.start_mark.index : lines.end(value.start_mark.index)]
            rest = header[_HEADER.match(header).end() :]
        else:
            end = _end(value, text)
            rest = text[end : lines.end(end)]
        return rest if rest.strip() else ""

    def _commented(self, value: Any, colon: int, key: Any | None = None) -> bool:
        """Whether a value written over several lines holds a comment past its key's line, which
        writing it again as a whole would drop (the key's line's own comment is kept): a ``#``
        after a space or at a line's start, outside every text it holds, up to the end of its
        last line; with ``key``, its entry's lines, the key's own line included."""
        import yaml

        text, lines = self._lines.text, self._lines
        start = lines.after(colon) if key is None else lines.start(key.start_mark.index)
        stop = lines.end(
            _end(value, text) if value.start_mark.index != value.end_mark.index else colon
        )
        if start >= stop:
            return False
        spans, stack = [], [value] if key is None else [key, value]
        while stack:
            node = stack.pop()
            if isinstance(node, yaml.ScalarNode):
                spans.append((node.start_mark.index, node.end_mark.index))
            elif isinstance(node, yaml.MappingNode):
                stack.extend(item for pair in node.value for item in pair)
            else:
                stack.extend(node.value)
        at = text.find("#", start, stop)
        while at >= 0:
            outside = not any(first <= at < last for first, last in spans)
            if outside and (at == 0 or text[at - 1] in " \t\n\r"):
                return True
            at = text.find("#", at + 1, stop)
        return False

    def _mapping(self, node: Any, at: Any) -> None:
        """Refuse a mapping a change cannot be written in: one written inline (flow style), and
        one anchored and aliased. One merging another (``<<``) takes keys of its own; a key it
        only merges, removed, still reads back, which the read-back refuses."""
        import yaml

        if not isinstance(node, yaml.MappingNode):
            raise self._refuse("A key on the path holds no mapping", at)
        if node.flow_style:
            raise self._refuse("A mapping on the path is written inline", node)
        if id(node) in self._shared:
            raise self._refuse("A mapping on the path is an anchor or an alias", node)

    def _entry(self, mapping: Any, name: str) -> tuple[Any, Any] | None:
        import yaml

        found = [
            (key, value)
            for key, value in mapping.value
            if isinstance(key, yaml.ScalarNode) and key.tag == _STR and key.value == name
        ]
        if len(found) > 1:
            raise self._refuse("A key on the path is written more than once", found[1][0])
        return found[0] if found else None

    def _replace(self, key: Any, value: Any, new: Any) -> str:
        """``key``'s value as ``new``: in place where both are one line, else the whole entry
        written again from its key's line, the key as written and its line's comment kept."""
        import yaml

        text, lines = self._lines.text, self._lines
        if _reaches(value, self._shared):
            raise self._refuse("The value is, or holds, an anchor or an alias", key)

        start, end = value.start_mark.index, value.end_mark.index
        flat = not isinstance(new, dict | list) or not new
        one_line = lines.line(start) == lines.line(max(start, _end(value, text) - 1))
        inline = isinstance(value, yaml.ScalarNode) and not _block_scalar(value)
        inline = inline or getattr(value, "flow_style", False)
        if flat and inline and one_line and not (isinstance(new, str) and "\n" in new):
            first, _ = self._rendered("k", new, 0)
            written = first.removeprefix(" ")
            return f"{text[:start]}{' ' if start == end else ''}{written}{text[end:]}"

        colon = self._colon(key)
        if self._commented(value, colon):
            raise self._refuse("The value holds comments a change of it as a whole would drop", key)
        first, rest = self._rendered("k", new, key.start_mark.column)
        head = text[lines.start(key.start_mark.index) : colon + 1]
        written = head + first + self._comment(key, value, colon)
        body = [written, *rest]

        finished = colon + 1 if start == end else _end(value, text)
        stop = lines.after(finished)
        ending = lines.newline if text[:stop].endswith("\n") else ""
        new_text = lines.newline.join(body) + ending
        return text[: lines.start(key.start_mark.index)] + new_text + text[stop:]

    def _add(self, mapping: Any, keys: Sequence[str], value: Any) -> str:
        """The first of ``keys`` added to ``mapping`` after its last entry, at its keys' column,
        holding the rest of them down to ``value``."""
        text, lines = self._lines.text, self._lines
        column = mapping.value[0][0].start_mark.column
        first, rest = self._rendered(keys[0], _nested(keys[1:], value), column)
        entry = [" " * column + _rendered_key(keys[0]) + ":" + first, *rest]

        at = lines.after(_end(mapping, text))
        before = "" if text[:at].endswith("\n") else lines.newline
        return text[:at] + before + lines.newline.join(entry) + lines.newline + text[at:]

    def _append(self, keys: Sequence[str], value: Any) -> str:
        """A text holding no mapping yet (empty, or comments only): the entry at its end."""
        text = self._lines.text
        newline = self._lines.newline
        first, rest = self._rendered(keys[0], _nested(keys[1:], value), 0)
        entry = [_rendered_key(keys[0]) + ":" + first, *rest]
        before = "" if not text or text.endswith("\n") else newline
        return text + before + newline.join(entry) + newline

    def _remove(self, key: Any, value: Any) -> str:
        """``key``'s entry removed, its lines and nothing else."""
        text, lines = self._lines.text, self._lines
        if _reaches(value, self._shared):
            raise self._refuse("The value is, or holds, an anchor or an alias", key)

        start = lines.start(key.start_mark.index)
        colon = self._colon(key)
        if isinstance(self._change, _Implied) and self._commented(value, colon, key):
            raise self._refuse("The key a change drops holds comments: remove it by itself", key)
        finished = colon + 1 if value.start_mark.index == value.end_mark.index else None
        stop = lines.after(_end(value, text) if finished is None else finished)
        return text[:start] + text[stop:]

    def apply(self) -> str:
        import yaml

        change, text = self._change, self._lines.text
        path = change.path
        if self._root is None:
            return text if change.remove else self._append(path, change.value)
        if not isinstance(self._root, yaml.MappingNode):
            raise UneditableError("The file holds no mapping")
        self._mapping(self._root, self._root)

        node, parent = self._root, None
        for depth, name in enumerate(path):
            found = self._entry(node, name)
            if found is None:
                return text if change.remove else self._add(node, path[depth:], change.value)

            key, value = found
            if depth == len(path) - 1:
                if not change.remove:
                    return self._replace(key, value, change.value)
                if len(node.value) == 1 and parent is not None:  # Its mapping stays, empty
                    return self._replace(*parent, {})
                return self._remove(key, value)

            empty = isinstance(value, yaml.ScalarNode) and value.tag == "tag:yaml.org,2002:null"
            empty = empty or (isinstance(value, yaml.MappingNode) and not value.value)
            if empty:
                if change.remove:
                    return text
                return self._replace(key, value, _nested(path[depth + 1 :], change.value))
            self._mapping(value, key)
            node, parent = value, (key, value)
        raise AssertionError("a change names a path")  # pragma: no cover


def _same(one: Any, other: Any) -> bool:
    """Equal and of the same types throughout: ``1``, ``1.0`` and ``true`` are three values."""
    if type(one) is not type(other):
        return False
    if isinstance(one, dict):
        return one.keys() == other.keys() and all(_same(one[key], other[key]) for key in one)
    if isinstance(one, list):
        return len(one) == len(other) and all(map(_same, one, other))
    if isinstance(one, float) and math.isnan(one):
        return math.isnan(other)
    return one == other


def _applied(document: Any, change: Change) -> Any:
    """What ``document`` is with ``change`` made, as the change says it."""
    document = {} if document is None else document
    if not isinstance(document, dict):
        raise UneditableError("The file holds no mapping")
    node = document
    for name in change.path[:-1]:
        if not isinstance(node.get(name), dict):
            if change.remove:
                return document
            node[name] = {}
        node = node[name]
    if change.remove:
        node.pop(change.path[-1], None)
    else:
        node[change.path[-1]] = copy.deepcopy(change.value)
    return document


def _at(document: Any, path: Sequence[str]) -> tuple[bool, Any]:
    """Whether ``document`` has a value at ``path``, and that value."""
    node = document
    for key in path:
        if not isinstance(node, dict) or key not in node:
            return False, None
        node = node[key]
    return True, node


def _expanded(document: Any, change: Change) -> list[Change]:
    """``change`` as the changes that make it, ``document`` as it is: none where the value
    written is already that one, of the same types (its text kept as written, comments and
    quoting); a mapping set over a mapping with keys, key by key, each kept, changed, added or
    removed alone, so that what it keeps stays as written; else itself."""
    if change.remove:
        return [change]
    found, current = _at(document, change.path)
    if found and _same(current, change.value):
        return []
    if found and isinstance(current, dict) and current and isinstance(change.value, dict):
        made = []
        for key, value in change.value.items():
            made += _expanded(document, Change((*change.path, key), value))
        gone = [key for key in current if key not in change.value]
        return made + [_Implied((*change.path, key), remove=True) for key in gone]
    return [change]


def _document(text: str) -> Any:
    import yaml

    document = yaml.load(text, Loader=yaml.SafeLoader)
    return {} if document is None else document


def edit_text(text: str, changes: Sequence[Change]) -> str:
    """``text``, a YAML mapping, with each change made where its key is written, in order, and
    every other character as it was: comments, blank lines, quoting, other keys and their order.
    A value of one line is replaced in place; a value of several, or one becoming several, has
    its entry written again from its key's line, the key and that line's comment as written; a
    key added goes after its mapping's last entry, at its column, the mappings missing on the
    way added with it; a key removed takes its lines with it (its mapping, left empty, stays as
    ``{}``). A change to the value already written writes nothing, and a mapping changed into
    a mapping is written key by key (``_expanded``). Refused (``UneditableError``) where it
    cannot be done so: a file holding an alias inside what its anchor names, at once, before
    any walk of it; a mapping on the path written inline, a key written twice, an anchor or alias
    the change would reach; a value written again as a whole that holds comments; and whenever
    the text written does not read back as exactly the old document with these changes, types
    and all."""
    import yaml

    try:
        root = yaml.compose(text, Loader=yaml.SafeLoader)
    except yaml.YAMLError:
        raise UneditableError("The file does not read as YAML") from None
    if root is not None and (looped := _recursive(root)) is not None:
        raise UneditableError(
            "An alias is inside what its anchor names", looped.start_mark.line + 1
        )

    expected = copy.deepcopy(_document(text))
    written = text
    for change in changes:
        if not change.path:
            raise UneditableError("A change names no key")
        for made in _expanded(expected, change):
            written = _Edit(written, made).apply()  # Refuses what the document cannot take
            expected = _applied(expected, made)

    try:
        same = _same(_document(written), expected)
    except Exception:  # Not YAML any more: a change written where it cannot be
        same = False
    if not same:
        raise UneditableError("Written where it is, the change would alter what it does not name")
    return written
