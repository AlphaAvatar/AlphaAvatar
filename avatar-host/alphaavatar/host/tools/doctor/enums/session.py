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
from enum import StrEnum


class ScenarioOutcome(StrEnum):
    """What became of one modality scenario; only PASSED and FAILED were measured."""

    PASSED = "passed"
    FAILED = "failed"
    NOT_ENABLED = "not_enabled"  # The configuration does not select it.
    CONDITIONS_UNMET = "conditions_unmet"  # Selected, but authorization or a model is missing.
    NO_COVERAGE = "no_coverage"  # Selected, but Doctor has no way to drive or observe it yet.
    INTERRUPTED = "interrupted"


class ServiceKind(StrEnum):
    """An external service's kind; CUSTOM is a plugin whose reach is unknown."""

    MODEL = "model"
    STT = "stt"
    TTS = "tts"
    VECTOR_SERVER = "vector_server"  # A vector database server a part keeps its vectors on.
    TOOLS = "tools"
    MCP = "mcp"
    CUSTOM = "custom"


class StepEnd(StrEnum):
    """How the wait for a bounded step of the diagnosis ended."""

    DONE = "done"
    TIMEOUT = "timeout"
    INTERRUPTED = "interrupted"
    BUDGET = "budget"  # Not started: the diagnosis budget was spent.


class TurnEnd(StrEnum):
    """How a diagnostic turn ended when it did not finish."""

    INTERRUPTED = "interrupted"
    SESSION_FAILED = "session_failed"
    TIMEOUT = "timeout"


class OutputTerminal(StrEnum):
    """How one output of a turn's run ended."""

    COMPLETED = "completed"
    TIMED_OUT = "timed_out"
    INTERRUPTED = "interrupted"
    FAILED = "failed"
    NOT_ENDED = "not_ended"


class SentenceCoverage(StrEnum):
    """How much of a sentence's sound closed speech segments hold."""

    NONE = "none"
    FULL = "full"
    PARTIAL = "partial"


class SentenceContent(StrEnum):
    """Whether the STT final a Turn took holds a sentence's words."""

    HOLDS_ITS_WORDS = "holds_its_words"
    LACKS_ITS_WORDS = "lacks_its_words"


class SentenceLoss(StrEnum):
    """The first layer that lost a sentence not heard."""

    VAD = "vad"
    STT = "stt"
    TURN = "turn"
    UNKNOWN = "unknown"


class EvidenceSource(StrEnum):
    """Where a piece of evidence was observed."""

    INPUT = "input"
    TRACE = "trace"
    OUTPUT = "output"
    LOG = "log"
