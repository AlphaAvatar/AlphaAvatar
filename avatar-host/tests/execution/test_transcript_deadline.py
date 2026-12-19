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
"""A transcript that misses its deadline, on the configured chain (KD-17), at turn taking's
default deadlines."""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from configured_chain import Chain, Transcriber, configured_chain, wait_until

WAIT, DEADLINE = 0.75, 3.0  # Turn taking's transcript wait and hard deadline, by default
LATE = 4.5  # A final past the deadline
NOTICE = '<system_notice code="voice.transcription_unavailable" current="true">'
REPEAT = "Briefly and naturally ask them to repeat what they said."
SUM, CARD, LOST = "What is two plus three?", "What color is the card?", "Words too late."


@pytest.fixture
async def session(
    request: pytest.FixtureRequest,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    owned_addresses: set[object],
) -> AsyncIterator[Chain]:
    """The parameter is (voices, continues): how its transcription service answers each
    segment, by the voice ``say`` gives it, and the segments the turn-taking model holds.
    Requests are under way at once: answers go by segment, never by the order requests come."""
    voices, continues = request.param
    transcriber = Transcriber(voices=voices)
    async with configured_chain(
        tmp_path, monkeypatch, owned_addresses, (), continues, transcriber=transcriber
    ) as chain:
        yield chain


def settled_late(session: Chain, segment: str) -> bool:
    """The late final of ``segment`` reached the Router: whatever it joins, it has joined."""
    found = session.execution.runtime.perception.input_trace.identity(segment)
    return any(
        r["segment_id"] == found and r["outcome"] == "final_text"
        for r in session.records("stt.terminal")
    )


@pytest.mark.parametrize(
    "session", [({1: (1.5, SUM), 2: (LATE, LOST), 3: (0.3, CARD)}, frozenset())], indirect=True
)
async def test_a_transcript_past_its_deadline_commits_the_notice_and_its_late_final_joins_nothing(
    session: Chain,
) -> None:
    # Later than the transcript wait's point of observation, within the deadline: its words.
    said = time.monotonic()
    session.say("segment-1", voice=1)
    await wait_until(lambda: session.completed() == 1, "the first turn never completed")
    assert SUM in session.current(0) and "system_notice" not in session.current(0)
    assert WAIT < session.model.sent[0] - said < DEADLINE

    # Past the deadline: the turn commits the STT's notice, so the answer can ask again.
    said = time.monotonic()
    session.say("segment-2", voice=2)
    await wait_until(
        lambda: len(session.model.requests) == 2, "the untranscribed turn never committed"
    )
    assert NOTICE in session.current(1) and REPEAT in session.current(1)
    assert DEADLINE <= session.model.sent[1] - said < LATE  # At the deadline, not the final
    await wait_until(lambda: session.completed() == 2, "the notice's turn never completed")

    # The next utterance: its request goes out while the late one is still under way, and its
    # Turn completes first. The late final arrives after it and joins nothing.
    session.say("segment-3", voice=3)
    await wait_until(lambda: session.completed() == 3, "the next turn never completed")
    assert CARD in session.current(2) and "system_notice" not in session.current(2)
    assert SUM in session.history(2) and NOTICE in session.history(2)
    await wait_until(lambda: settled_late(session, "segment-2"), "the late final never came")
    await wait_until(
        lambda: session.records("input.transcript_rejected"), "the late final was never refused"
    )
    assert not any(LOST in text for request in session.model.requests for _, text in request)
    (rejected,) = session.records("input.transcript_rejected")
    assert rejected["reason"] == "retired_segment"
    assert session.decided() == [("commit", 0), ("commit", 1), ("commit", 0)]


TWO_SEGMENTS = ({1: (0.3, SUM), 2: (LATE, LOST), 3: (0.3, CARD)}, frozenset({"segment-a"}))


@pytest.mark.parametrize("session", [TWO_SEGMENTS], indirect=True)
async def test_a_held_turn_keeps_the_words_it_has_and_marks_the_segment_it_lost(
    session: Chain,
) -> None:
    # The turn-taking model holds after the first segment; the second joins the same input and
    # keeps its own deadline: the commit is due 3 s after it closed.
    session.say("segment-a", voice=1)
    said = time.monotonic()
    session.say("segment-b", voice=2)
    await wait_until(lambda: session.completed() == 1, "the turn never completed")
    partial = '<unavailable_speech segment_id="segment-b" position="2" />'
    assert SUM in session.current(0) and partial in session.current(0)
    assert "Part of this input could not be understood." in session.current(0)
    assert DEADLINE <= session.model.sent[0] - said < LATE
    (pending,) = session.records("input.transcript_wait")
    assert pending["outcome"] == "pending"

    session.say("segment-c", voice=3)
    await wait_until(lambda: session.completed() == 2, "the next turn never completed")
    assert CARD in session.current(1) and "system_notice" not in session.current(1)
    assert SUM in session.history(1) and partial in session.history(1)
    # The lost segment's final comes after all, and joins nothing.
    await wait_until(lambda: settled_late(session, "segment-b"), "the late final never came")
    assert not any(LOST in text for request in session.model.requests for _, text in request)
    assert session.decided() == [("commit", 1), ("commit", 0)]
