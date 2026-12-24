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
"""One input of two segments whose transcripts end in the other order, on the configured
chain with the segment STT itself (VOI-03): the later segment's request goes out and settles
while the earlier one's is still unanswered, and the Turn, turn taking's evidence and the
model's input still say the words in the order they were spoken.

Only the final model input is checked here: the user's words shown as captions over RTC go out
as each transcript arrives, which is completion order (see the Voice README)."""

from __future__ import annotations

from pathlib import Path

import pytest
from configured_chain import Transcriber, configured_chain, wait_until

FIRST, SECOND = "What is two", "plus three?"


async def test_transcripts_that_end_out_of_order_reach_the_turn_and_the_model_in_speech_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, owned_addresses: set[object]
) -> None:
    transcriber = Transcriber(voices={1: FIRST, 2: SECOND})
    transcriber.gate(1)  # The first segment's answer is held until the second's has settled.
    async with configured_chain(
        tmp_path,
        monkeypatch,
        owned_addresses,
        (),
        continues=frozenset({"segment-1"}),
        transcriber=transcriber,
    ) as chain:
        try:
            chain.say("segment-1", voice=1)
            chain.say("segment-2", voice=2)
            # Both requests went out, in whichever order their connections deliver them, and the
            # second was answered while the first was unanswered.
            await wait_until(
                lambda: transcriber.arrived[1].is_set() and 2 in transcriber.answered,
                "the first never arrived or the second was never answered",
            )
            assert 1 not in transcriber.answered
            trace = chain.execution.runtime.perception.input_trace
            first, second = trace.identity("segment-1"), trace.identity("segment-2")
            await wait_until(
                lambda: [r["segment_id"] for r in chain.records("stt.terminal")] == [second],
                "the second segment's final never settled first",
            )
            transcriber.release(1)
            await wait_until(lambda: chain.completed() == 1, "the turn never completed")
        finally:
            transcriber.release()

        # The finals settled in the order their requests ended: the second's first.
        assert [r["segment_id"] for r in chain.records("stt.terminal")] == [second, first]
        assert [r["outcome"] for r in chain.records("stt.terminal")] == ["final_text"] * 2
        # One Turn of both, its words in the order they were spoken, as turn taking assessed
        # them and as the model was given them.
        assert [action for action, _ in chain.decided()] == ["commit"]
        turn = chain.execution.runtime.turn.latest
        assert turn.text == f"{FIRST} {SECOND}"
        assert chain.turns.heard[-1] == f"{FIRST} {SECOND}"
        given = chain.current(0)
        assert -1 < given.index(FIRST) < given.index(SECOND)
