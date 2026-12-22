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
"""The configured chain, as start assembles it, for acceptance on the real path.

The configuration is loaded and the session assembled as start assembles it: the Router from
its own factory, which gives turn taking the segment STT's fallback notice, the segment STT
itself, Context, Loop and Engine, at their default deadlines. Stand-ins: the transcription
service (a loopback server that answers each request after its delay), the VAD (speech
published as Audio Activity publishes it), the turn-taking model, the model provider
(it records each request), the TTS (silence, at real time) and Memory and Persona (empty).
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
from collections import defaultdict
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from unittest import mock

import doctor_doubles as doubles
import pytest

from alphaavatar.agents.avatar.provider.schemas import ModelInputMessage, ModelTextPart
from alphaavatar.agents.router.enums import AssessmentLabel, TurnTakingMode
from alphaavatar.agents.router.models import TurnTakingModelBase, TurnTakingModelCapabilities
from alphaavatar.agents.router.schemas import TurnTakingAssessment, TurnTakingEvidence
from alphaavatar.agents.runtime.inference.protocol import INFERENCE_SOCKET_ENV
from alphaavatar.agents.runtime.plugin import AvatarModule, resolution
from alphaavatar.core.env import EnvObservation
from alphaavatar.core.env.schemas import PerceptionSegmentRef, PerceptionSourceRef
from alphaavatar.core.media import AudioFrame, AudioFramePayload
from alphaavatar.core.output.enums import OutputLane
from alphaavatar.core.output.schemas import OutputTranscriptChunk
from alphaavatar.core.output.stream import OutputSubscription
from alphaavatar.host.configs import load_application
from alphaavatar.host.service.application.bootstrap import create_execution
from alphaavatar.host.service.execution.execution import HostExecution
from alphaavatar.host.service.sessions.schemas import SessionContext
from alphaavatar.host.tools.doctor.transport import DiagnosticSink
from alphaavatar.plugins.router.processors.turn_taking import processor as turn_taking

HANG_GUARD = 20
DEVICE = "microphone-device"
SPEECH = "router:speech:microphone"  # Audio Activity's speech source of the microphone
MICROPHONE = {"source_id": "microphone", "source_generation": 1}


class Transcriber:
    """The transcription service on loopback: request by request, its words after its delay;
    or, given ``voices``, by the voice its audio is filled with (``Chain.say``), whatever order
    requests under way at once come in: its words, or its delay and words, each answer held
    until its gate opens."""

    WAV_HEADER = 44  # The segment STT's WAV: its samples start here

    def __init__(
        self, *answers: tuple[float, str], voices: dict[int, str | tuple[float, str]] | None = None
    ) -> None:
        self.answers, self.voices = list(answers), voices or {}
        self.gates: dict[int, asyncio.Event] = {}
        self.arrived: defaultdict[int, asyncio.Event] = defaultdict(asyncio.Event)
        self.answered: list[int] = []  # The voices answered, in turn

    def gate(self, *voices: int) -> None:
        for voice in voices:
            self.gates[voice] = asyncio.Event()

    def release(self, *voices: int) -> None:
        """Opens these gates, or every gate: what a test holds, its ``finally`` lets go."""
        for voice in voices or tuple(self.gates):
            self.gates[voice].set()

    async def __call__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        while True:
            try:
                head = await reader.readuntil(b"\r\n\r\n")
            except asyncio.IncompleteReadError:  # The client closed the connection.
                break
            size = int(re.search(rb"(?i)content-length: *(\d+)", head)[1])
            body = await reader.readexactly(size)
            if self.voices:
                voice = body[body.index(b"RIFF") + self.WAV_HEADER]
                self.arrived[voice].set()
                if voice in self.gates:
                    await self.gates[voice].wait()
                found = self.voices[voice]
                delay, words = found if isinstance(found, tuple) else (0.0, found)
            else:
                voice, (delay, words) = 0, self.answers.pop(0)
            await asyncio.sleep(delay)
            events = ({"type": "transcript.text.done", "text": words}, "[DONE]")
            body = "".join(
                f"data: {e if isinstance(e, str) else json.dumps(e)}\n\n" for e in events
            )
            head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n"
            writer.write(f"{head}content-length: {len(body)}\r\n\r\n{body}".encode())
            await writer.drain()
            self.answered.append(voice)
        writer.close()


class TurnTakingModel(TurnTakingModelBase):
    """Each complete input's speech is complete, but one's whose last segment ``continues``;
    ``heard`` keeps the transcript each assessment was given."""

    def __init__(self, continues: frozenset[str] = frozenset()) -> None:
        self.continues = continues
        self.heard: list[str | None] = []

    @property
    def name(self) -> str:
        return "turn-taking stand-in"

    @property
    def capabilities(self) -> TurnTakingModelCapabilities:
        return TurnTakingModelCapabilities(
            modes=frozenset({TurnTakingMode.AUDIO_ONLY}), uses_transcript=True
        )

    async def assess(self, evidence: TurnTakingEvidence) -> TurnTakingAssessment:
        self.heard.append(evidence.transcript)
        return TurnTakingAssessment(
            input_id=evidence.input_id,
            revision=evidence.revision,
            turn_mode=evidence.turn_mode,
            confidence=1.0,
            speech_completion=AssessmentLabel.NEGATIVE
            if evidence.segments[-1].segment_id in self.continues
            else AssessmentLabel.POSITIVE,
        )


class Recorder(doubles.ScriptedLLM):
    """The model provider: each request's messages, (role, text), recorded as it is sent, and
    when."""

    def __init__(self, files: Path) -> None:
        super().__init__(files)
        self.requests: list[list[tuple[str, str]]] = []
        self.sent: list[float] = []

    @asynccontextmanager
    async def stream(self, request) -> AsyncIterator[AsyncIterator[object]]:
        self.sent.append(time.monotonic())
        self.requests.append(
            [
                (
                    item.role.value,
                    " ".join(p.text for p in item.parts if isinstance(p, ModelTextPart)),
                )
                for item in request.input.items
                if isinstance(item, ModelInputMessage)
            ]
        )
        async with super().stream(request) as events:
            yield events


async def wait_until(condition: Callable[[], object], failure: str) -> None:
    try:
        async with asyncio.timeout(HANG_GUARD):
            while not condition():
                await asyncio.sleep(0.005)
    except TimeoutError:
        pytest.fail(failure, pytrace=False)


@dataclass
class Chain:
    """The started session, the model's requests, its outputs and the one speech source
    Audio Activity routes the microphone's speech through."""

    execution: HostExecution
    model: Recorder
    sink: DiagnosticSink
    speech: PerceptionSourceRef
    turns: TurnTakingModel
    finals: set[str] = field(default_factory=set)  # Answers whose transcript's final went out

    async def watch(self, subscription: OutputSubscription) -> None:
        while True:
            output = (await subscription.get()).output
            final = isinstance(output.payload, OutputTranscriptChunk) and output.payload.is_final
            if final and output.lane == OutputLane.ASSISTANT:
                self.finals.add(output.output_id)

    def say(self, segment_id: str, *, voice: int = 0) -> None:
        """Half a second of an utterance as Audio Activity publishes it, then its end; its
        audio filled with ``voice``, which the transcription service may answer by."""
        perception, clock = self.execution.runtime.perception, self.execution.runtime.clock
        segment = PerceptionSegmentRef(self.speech, segment_id)
        for index in range(1, 51):
            metadata = {"route_index": index, "input_source": MICROPHONE}
            if index == 1:
                metadata["speech_event"] = "start"
            frame = AudioFramePayload.create(
                frame=AudioFrame(16_000, 1, 160, bytes([voice]) * 320), frame_id=None
            )
            perception.publish_observation(
                EnvObservation.speech_frame(
                    time_range=clock.point(),
                    source=self.speech,
                    segment=segment,
                    device_id=DEVICE,
                    payload=frame,
                    metadata=metadata,
                )
            )
        perception.publish_observation(
            EnvObservation.speech_segment(
                time_range=clock.point(),
                source=self.speech,
                segment=segment,
                device_id=DEVICE,
                metadata={"speech_event": "end", "input_source": MICROPHONE},
            )
        )

    def completed(self) -> int:
        """Answers delivered to their transcript's final: nothing of them still goes out."""
        return len(self.finals)

    def records(self, stage: str) -> list[dict]:
        trace = self.execution.runtime.perception.input_trace
        return [r for r in trace.snapshot().to_dict()["records"] if r["stage"] == stage]

    def decided(self) -> list[tuple[str, int]]:
        """Each commit or cancel: its action and how many of its transcripts were missing."""
        found = self.records("input.decision")
        return [
            (r["action"], r["missing_count"]) for r in found if r["action"] in ("commit", "cancel")
        ]

    def current(self, request: int) -> str:
        """The request's latest user message: this Turn's input."""
        *_, (role, text) = self.model.requests[request]
        assert role == "user"
        return text

    def history(self, request: int) -> str:
        """The messages before it, the system's left out: earlier Turns as Context replays them."""
        return " ".join(text for role, text in self.model.requests[request][1:-1])


@asynccontextmanager
async def configured_chain(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    owned_addresses: set[object],
    answers: tuple[tuple[float, str], ...],
    continues: frozenset[str] = frozenset(),
    transcriber: Transcriber | None = None,
) -> AsyncIterator[Chain]:
    """The configured session, started: its transcription service ``answers`` request by
    request, or is the ``transcriber`` given; its turn-taking model holds the segments it
    ``continues``."""
    service = transcriber if transcriber is not None else Transcriber(*answers)
    server = await asyncio.start_server(service, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    owned_addresses.add(("127.0.0.1", port))
    model = Recorder(tmp_path)
    for module, name, create in (
        (AvatarModule.PROVIDER_LLM, "scripted", lambda: model),
        (AvatarModule.MEMORY, "doctor", doubles.NullMemory),
        (AvatarModule.PERSONA, "doctor", doubles.NullPersona),
        (AvatarModule.VOICE_TTS, "openai", lambda: doubles.ScriptedTTS(frames=12)),
    ):
        monkeypatch.setitem(
            resolution._resolved, (module, name), doubles.stand_in(module, name, create)
        )
    turns = TurnTakingModel(continues)
    monkeypatch.setattr(
        turn_taking, "create_turn_taking_model", lambda config, inference_executor: turns
    )
    path = tmp_path / "avatar.json"
    path.write_text(
        json.dumps(
            {
                "application": {"home": str(tmp_path / "home")},
                "avatar": {"id": "kd17", "name": "Alpha"},
                "loop": {
                    "plugin": "realtime",
                    "init_config": {
                        "model": {"backend": "scripted", "provider": "openai", "model": "m"}
                    },
                },
                "voice": {
                    "vad": {"plugin": None},
                    "stt": {
                        "plugin": "openai_segment",
                        "init_config": {
                            "model": "gpt-4o-transcribe",
                            "base_url": f"http://127.0.0.1:{port}/v1",
                        },
                    },
                    "tts": {"plugin": "openai", "init_config": {"model": "m", "speaker": "ash"}},
                },
                "vision": {"enabled": False},
                "router": {
                    "init_config": {
                        "addressing": {
                            "semantic": {"enabled": False},
                            "visual": {"enabled": False},
                        },
                        # Observed before the deadline, so a transcript still due is seen pending.
                        "turn_taking": {"transcript_wait_sec": 0.75},
                    }
                },
                "tools": {
                    "deepresearch": {"plugin": None},
                    "rag": {"plugin": None},
                    "mcp": {"plugin": None},
                },
                "memory": {"plugin": "doctor"},
                "persona": {"plugin": "doctor"},
            }
        )
    )
    environ = {
        "OPENAI_API_KEY": "sk-fictional",
        INFERENCE_SOCKET_ENV: str(tmp_path / "unused.sock"),
    }
    try:
        with mock.patch.dict(os.environ, environ):
            config = load_application(path)
            access = SessionContext(DEVICE, "avatar-device", "kd17", {"session_id": "kd17"})
            execution = await create_execution(config, access)
            output = execution.runtime.output
            sink, watching = DiagnosticSink(output), None
            try:
                await sink.start()
                chain = Chain(
                    execution, model, sink, execution.runtime.perception.next_source(SPEECH), turns
                )
                finals = await output.stream.subscribe("kd17.finals", max_pending=4096)
                watching = asyncio.create_task(chain.watch(finals), name="kd17_finals")
                await execution.start()
                execution.engine.notify_ready()
                yield chain
            finally:
                if watching is not None:
                    watching.cancel()
                    await asyncio.gather(watching, return_exceptions=True)
                    await output.stream.unsubscribe("kd17.finals")
                await sink.stop()
                await execution.aclose()
    finally:
        server.close()
        await server.wait_closed()
