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
"""The Host's identity: a P-256 key made once and kept private, whose host_id anyone can check;
its document, signed, its sequence rising with what it holds and kept across restarts; the
challenges it signs; and the vectors every client verifies, refused where they must be."""

from __future__ import annotations

import base64
import hashlib
import json
import stat
from pathlib import Path
from unittest import mock

import pytest

from alphaavatar.host.service.management.api.schemas import Challenge, HostDocument
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security import identity as identities
from alphaavatar.host.service.management.security.identity import Documents, load_identity, verify

VECTORS = Path(__file__).parents[3] / "avatar-app" / "tests" / "fixtures" / "identity-vectors.json"


def _key(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def test_the_key_is_made_once_kept_private_and_never_made_again(tmp_path):
    made = load_identity(tmp_path)
    key = tmp_path / "identity.key"
    assert stat.S_IMODE(key.stat().st_mode) == 0o600
    assert load_identity(tmp_path).host_id == made.host_id

    key.write_text("not a key")
    with pytest.raises(ManagementError) as refused:
        load_identity(tmp_path)
    assert refused.value.code == "invalid_settings"
    assert key.read_text() == "not a key"  # Never replaced: another key is another Host


def test_the_host_id_and_fingerprint_follow_from_the_key(tmp_path):
    made = load_identity(tmp_path)
    digest = hashlib.sha256(made.spki).digest()
    assert (
        made.host_id == base64.b32encode(digest[:20]).decode().lower() and len(made.host_id) == 32
    )
    assert made.fingerprint == "-".join(digest.hex()[i : i + 4] for i in range(0, 16, 4)).upper()
    assert _key(made.identity_key) == made.spki


def test_the_document_rises_with_what_it_holds_is_kept_and_signed_again_in_time(tmp_path):
    made = load_identity(tmp_path)
    documents = Documents(made, tmp_path)
    held = {
        "tls_spki": ["a"],
        "routes": ["https://192.0.2.1:8091"],
        "version": "1.0.0",
        "protocol": "p",
    }

    text, signature = documents.document(**held)
    document = HostDocument.model_validate_json(text)
    assert verify(made.spki, signature, text.encode()) and document.sequence == 1
    assert document.host_id == made.host_id and document.identity_key == made.identity_key
    assert documents.document(**held) == (text, signature)  # Unchanged: the same

    # A new TLS key, a route, a version: each raises the sequence, kept across a restart.
    assert (
        HostDocument.model_validate_json(
            documents.document(**{**held, "tls_spki": ["b"]})[0]
        ).sequence
        == 2
    )
    again = Documents(load_identity(tmp_path), tmp_path)
    assert (
        HostDocument.model_validate_json(again.document(**{**held, "tls_spki": ["b"]})[0]).sequence
        == 2
    )
    assert (
        HostDocument.model_validate_json(again.document(**{**held, "version": "1.0.1"})[0]).sequence
        == 3
    )
    assert stat.S_IMODE((tmp_path / "identity.json").stat().st_mode) == 0o600

    # Issued for 24 hours, and again after 12.
    current = again.document(**{**held, "version": "1.0.1"})
    later = identities.time.time() + identities.REISSUE_SECONDS + 1
    with mock.patch.object(identities.time, "time", return_value=later):
        reissued = again.document(**{**held, "version": "1.0.1"})
    assert reissued != current
    assert HostDocument.model_validate_json(reissued[0]).sequence == 3


def test_a_challenge_signs_the_nonce_with_the_tls_key_and_origin_it_is_given(tmp_path):
    made = load_identity(tmp_path)
    text, signature = Documents(made, tmp_path).challenge(
        "n" * 22, tls_spki="pin", origin="https://192.0.2.1:8091"
    )
    challenge = Challenge.model_validate_json(text)
    assert verify(made.spki, signature, text.encode())
    assert (challenge.nonce, challenge.tls_spki, challenge.origin) == (
        "n" * 22,
        "pin",
        "https://192.0.2.1:8091",
    )
    assert challenge.host_id == made.host_id and challenge.purpose == "alphaavatar.challenge"


def test_the_interoperability_vectors_verify_and_their_refusals_are_refused():
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    key = _key(vectors["identity_key"])
    assert identities.host_id_of(key) == vectors["host_id"]
    assert identities.fingerprint_of(key) == vectors["fingerprint"]
    for signed in (vectors["document"], vectors["challenge"]):
        assert verify(key, signed["signature"], signed["text"].encode("utf-8"))
    HostDocument.model_validate_json(vectors["document"]["text"])
    Challenge.model_validate_json(vectors["challenge"]["text"])

    assert {case["why"] for case in vectors["rejected"]} == {
        "another key",
        "one bit flipped",
        "a DER signature",
        "the text changed",
    }
    for case in vectors["rejected"]:
        assert not verify(_key(case["identity_key"]), case["signature"], case["text"].encode()), (
            case["why"]
        )
