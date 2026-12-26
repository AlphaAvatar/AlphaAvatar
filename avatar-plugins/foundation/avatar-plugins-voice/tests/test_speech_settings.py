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
"""Each speech implementation's own settings: what it takes, the defaults one setting's value
decides, and what it refuses, before anything is built."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from alphaavatar.plugins.voice.tts import OpenAITTSPlugin, VoiceAITTSPlugin
from alphaavatar.plugins.voice.tts.config import TTS_INSTRUCTIONS


def refused(factory: object, **settings: object) -> list[tuple[object, ...]]:
    with pytest.raises(ValidationError) as found:
        factory.read("init_config", settings)
    return [error["loc"] for error in found.value.errors()]


def test_openai_speech_reads_instructions_unless_its_model_reads_none() -> None:
    """Left out, the instructions are its default where the model reads them and none where it
    reads none (tts-1, tts-1-hd); given to such a model, they are refused."""
    openai = OpenAITTSPlugin()
    assert openai.read("init_config", {}).instructions == TTS_INSTRUCTIONS
    reading_none = openai.read("init_config", {"model": "tts-1"})
    assert (reading_none.instructions, reading_none.speed) == (None, 1.15)
    assert refused(openai, model="tts-1-hd", instructions="Warmly.") == [()]
    assert refused(openai, speaker=" ") == [("speaker",)]


def test_voice_ai_takes_a_voice_id_and_no_speed_nor_instructions() -> None:
    voiceai = VoiceAITTSPlugin()
    settings = voiceai.read("init_config", {"voice_id": "a931a6af-fb01-42f0-a8c0-bd14bc302bb1"})
    assert (settings.model, settings.language) == ("voiceai-tts-v1-latest", "en")
    assert voiceai.read("init_config", {}).voice_id is None  # Its default voice.
    assert refused(voiceai, speed=1.2) == [("speed",)]
    assert refused(voiceai, instructions="Warmly.") == [("instructions",)]
    assert refused(voiceai, speaker="ash") == [("speaker",)]


@pytest.mark.parametrize("language", ["", " ", "\t"], ids=["empty", "space", "tab"])
def test_voice_ai_refuses_a_blank_language_where_its_settings_are_read(language: str) -> None:
    """Refused at the setting, as config check reads it, as creating it refuses it: never
    accepted there and first refused when start creates it."""
    from alphaavatar.plugins.voice.tts.voiceai import VoiceAITTS

    assert refused(VoiceAITTSPlugin(), language=language) == [("language",)]
    with pytest.raises(ValueError, match="requires a language"):
        VoiceAITTS(model="voiceai-tts-v1-latest", language=language, api_key="fictional")


def test_a_first_audio_hedge_needs_a_retry_and_a_shorter_deadline() -> None:
    assert refused(OpenAITTSPlugin(), max_retries=0) == [()]
    assert refused(VoiceAITTSPlugin(), first_audio_hedge_after=6.0) == [()]
