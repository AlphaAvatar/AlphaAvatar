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

import pytest

from alphaavatar.host.configs.files.editing import Change, UneditableError, edit_text

TEXT = """\
# Speech
voice:
  stt:  # the recognizer
    plugin: openai   # which one
    init_config: {}
    prompt: |
      line one
      line two

    empty:
    list:
    - a
    - b
  # Synthesis next
  tts:
    plugin: x
other: 1
"""


def _replaced(old: str, new: str, text: str = TEXT) -> str:
    assert text.count(old) == 1, old
    return text.replace(old, new)


# What each change writes, all else as written: comments, blank lines, quoting, order.
WRITTEN = {
    "a value in place, its line's comment kept": (
        [Change(("voice", "stt", "plugin"), "local")],
        _replaced("    plugin: openai   # which one\n", "    plugin: local   # which one\n"),
    ),
    "into {}, opened as a block": (
        [Change(("voice", "stt", "init_config", "model"), "gpt-4o")],
        _replaced("    init_config: {}\n", "    init_config:\n      model: gpt-4o\n"),
    ),
    "a key written with no value": (
        [Change(("voice", "stt", "empty"), 3)],
        _replaced("    empty:\n", "    empty: 3\n"),
    ),
    "a block of lines replaced by one, the blank line after it kept": (
        [Change(("voice", "stt", "prompt"), "short")],
        _replaced("    prompt: |\n      line one\n      line two\n", "    prompt: short\n"),
    ),
    "one line becoming several, as a literal block, the comment kept": (
        [Change(("voice", "stt", "plugin"), "a\nb\n")],
        _replaced(
            "    plugin: openai   # which one\n", "    plugin: |   # which one\n      a\n      b\n"
        ),
    ),
    "a list replaced, as the file writes its lists": (
        [Change(("voice", "stt", "list"), ["x", "y"])],
        _replaced("    - a\n    - b\n", "    - x\n    - y\n"),
    ),
    "a key added after its mapping's last entry, before the next comment": (
        [Change(("voice", "tts", "speed"), 1.5)],
        _replaced("    plugin: x\n", "    plugin: x\n    speed: 1.5\n"),
    ),
    "the mappings missing on the way added with it": (
        [Change(("voice", "vad", "plugin"), "silero")],
        _replaced("    plugin: x\n", "    plugin: x\n  vad:\n    plugin: silero\n"),
    ),
    "a key removed with its lines": (
        [Change(("voice", "stt", "list"), remove=True)],
        _replaced("    list:\n    - a\n    - b\n", ""),
    ),
    "a mapping's only key removed, the mapping left empty": (
        [Change(("voice", "tts", "plugin"), remove=True)],
        _replaced("  tts:\n    plugin: x\n", "  tts: {}\n"),
    ),
    "a text that would read as another type, quoted": (
        [Change(("other",), "yes")],
        _replaced("other: 1\n", "other: 'yes'\n"),
    ),
    "a key not written, removed: nothing changes": (
        [Change(("voice", "nothing", "here"), remove=True)],
        TEXT,
    ),
}


@pytest.mark.parametrize("case", list(WRITTEN))
def test_a_change_is_written_where_its_key_is_and_every_other_character_is_kept(case: str) -> None:
    changes, expected = WRITTEN[case]
    assert edit_text(TEXT, changes) == expected


# How a file writes things, kept by what is added to it.
STYLES = {
    "Windows line endings": (
        "a:\r\n  b: 1\r\n",
        [Change(("a", "c"), 2)],
        "a:\r\n  b: 1\r\n  c: 2\r\n",
    ),
    "an indentation of four": (
        "a:\n    b:\n        c: 1\n",
        [Change(("a", "d"), {"e": 1})],
        "a:\n    b:\n        c: 1\n    d:\n        e: 1\n",
    ),
    "a quoted key": (
        "'model name': x  # c\n",
        [Change(("model name",), "y")],
        "'model name': y  # c\n",
    ),
    "comments only": ("# nothing yet", [Change(("x",), 1)], "# nothing yet\nx: 1\n"),
    "no line end at the end": ("a: 1", [Change(("b",), 2)], "a: 1\nb: 2\n"),
    "a mapping merging another, taking a key of its own, the merged one kept": (
        "base: &b\n  plugin: a\nstt:\n  <<: *b\n  x: 1\n",
        [Change(("stt", "plugin"), "c")],
        "base: &b\n  plugin: a\nstt:\n  <<: *b\n  x: 1\n  plugin: c\n",
    ),
}


@pytest.mark.parametrize("case", list(STYLES))
def test_what_is_added_follows_how_the_file_writes(case: str) -> None:
    text, changes, expected = STYLES[case]
    assert edit_text(text, changes) == expected


REFUSED = {
    "a mapping on the path written inline": (
        "voice: {stt: {plugin: a}}\n",
        Change(("voice", "stt", "plugin"), "b"),
        1,
    ),
    "a value that is an alias": (
        "base: &b {plugin: a}\nvoice:\n  stt: *b\n",
        Change(("voice", "stt"), "c"),
        3,
    ),
    "a mapping on the path an anchor others name": (
        "base: &b\n  plugin: a\nvoice:\n  stt: *b\n",
        Change(("voice", "stt", "plugin"), "c"),
        1,
    ),
    "a key a mapping only merges, removed, still read": (
        "base: &b\n  plugin: a\nstt:\n  <<: *b\n  x: 1\n",
        Change(("stt", "plugin"), remove=True),
        None,
    ),
    "a key written twice": ("a: 1\na: 2\n", Change(("a",), 3), 2),
    "a path through a value": ("a: 1\n", Change(("a", "b"), 2), 1),
    "a key whose colon is on another line": ("? a\n: 1\n", Change(("a",), {"b": 1}), 1),
    "no mapping": ("- 1\n", Change(("a",), 2), None),
    # Written where it goes, the key would cut the block's kept trailing lines from its value.
    "what is written reading back otherwise": (
        "m:\n  p: |+\n    a\n\n",
        Change(("m", "q"), 1),
        None,
    ),
}


@pytest.mark.parametrize("case", list(REFUSED))
def test_a_change_the_text_cannot_take_where_it_is_is_refused_at_its_line(case: str) -> None:
    text, change, line = REFUSED[case]
    with pytest.raises(UneditableError) as refused:
        edit_text(text, [change])
    assert refused.value.line == line


COMMENTED = """\
voice:
  init_config:
    # The model, chosen by hand.
    model: mine
    language: en  # Mine too
    speed: 1
  list:
  - a  # first
  - b
"""
# A mapping and a list holding comments: what a change of each keeps, or why it is refused.
KEPT = {
    "the same mapping": (
        Change(("voice", "init_config"), {"model": "mine", "language": "en", "speed": 1}),
        COMMENTED,
    ),
    "the same list": (Change(("voice", "list"), ["a", "b"]), COMMENTED),
    "one key of the mapping changed": (
        Change(("voice", "init_config"), {"model": "theirs", "language": "en", "speed": 1}),
        COMMENTED.replace("    model: mine\n", "    model: theirs\n"),
    ),
    "a plain key the mapping no longer has": (
        Change(("voice", "init_config"), {"model": "mine", "language": "en"}),
        COMMENTED.replace("    speed: 1\n", ""),
    ),
    "a commented key removed by itself": (
        Change(("voice", "init_config", "language"), remove=True),
        COMMENTED.replace("    language: en  # Mine too\n", ""),
    ),
    "a list holding a comment changed": (Change(("voice", "list"), ["a", "c"]), 7),
    "a commented key the mapping no longer has": (
        Change(("voice", "init_config"), {"model": "mine", "speed": 1}),
        5,
    ),
}


@pytest.mark.parametrize("case", list(KEPT))
def test_a_change_keeps_every_comment_or_is_refused(case: str) -> None:
    """A value saved as it is writes nothing; a mapping changed into a mapping is written key by
    key; a value written again as a whole while it holds comments, or a commented key a mapping's
    change drops, is refused at its line rather than lose them. A key removed by itself takes its
    lines, its comment among them."""
    change, expected = KEPT[case]
    if isinstance(expected, str):
        assert edit_text(COMMENTED, [change]) == expected
        return
    with pytest.raises(UneditableError) as refused:
        edit_text(COMMENTED, [change])
    assert refused.value.line == expected


@pytest.mark.parametrize(
    "change", [Change(("a", "c"), 2), Change(("a", "b"), remove=True)], ids=["set", "removed"]
)
def test_an_alias_inside_what_its_anchor_names_is_refused_at_once(change: Change) -> None:
    """A recursive alias is refused before any walk of the file, in a bounded time."""
    import time

    began = time.monotonic()
    with pytest.raises(UneditableError) as refused:
        edit_text("a: &x\n  b: *x\n  c: 1\n", [change])
    assert refused.value.line == 1 and time.monotonic() - began < 5
