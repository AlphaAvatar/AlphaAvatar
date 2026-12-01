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
"""Write the Host identity's interoperability vectors: a synthetic identity's document and
challenge, signed as the Host signs them, and signatures every client must refuse.

    python scripts/protocol/identity_vectors.py

The vectors (``avatar-app/tests/fixtures/identity-vectors.json``) are verified as they are, by
the Host's tests (Python ``cryptography``), the App's (WebCrypto, as Node has it) and on a Mac
its native module's (CryptoKit). ECDSA signatures are not deterministic: run this only to
replace the vectors, and every side checks the new ones.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

OUT = (
    Path(__file__).resolve().parents[2]
    / "avatar-app"
    / "tests"
    / "fixtures"
    / "identity-vectors.json"
)


def main() -> int:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    from alphaavatar.host.service.management.security.identity import (
        Documents,
        Identity,
        b64url,
        text_of,
    )

    def made() -> Identity:
        key = ec.generate_private_key(ec.SECP256R1())
        spki = key.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        return Identity(key, spki)

    identity, other = made(), made()
    document = text_of(
        {
            "v": 1,
            "host_id": identity.host_id,
            "identity_key": identity.identity_key,
            "sequence": 7,
            "issued_at": "2026-12-01T00:00:00+00:00",
            "expires_at": "2026-12-02T00:00:00+00:00",
            "tls_spki": ["synthetic-tls-spki-pin-not-a-real-one-00000"],
            "routes": ["https://192.0.2.10:8091"],
            "version": "0.6.9",
            "protocol": "0000000000000000",
        }
    )
    signature = identity.sign(document.encode("utf-8"))
    challenge = Documents(identity, Path("/nonexistent")).challenge(
        "synthetic-nonce-0123456789abcdef", tls_spki=None, origin="https://192.0.2.10:8091"
    )

    raw = base64.urlsafe_b64decode(signature + "=" * (-len(signature) % 4))
    flipped = bytes([raw[0] ^ 0x01]) + raw[1:]
    der = identity.key.sign(document.encode("utf-8"), ec.ECDSA(hashes.SHA256()))
    vectors = {
        "identity_key": identity.identity_key,
        "host_id": identity.host_id,
        "fingerprint": identity.fingerprint,
        "document": {"text": document, "signature": signature},
        "challenge": {"text": challenge[0], "signature": challenge[1]},
        "rejected": [
            {
                "why": "another key",
                "identity_key": other.identity_key,
                "text": document,
                "signature": signature,
            },
            {
                "why": "one bit flipped",
                "identity_key": identity.identity_key,
                "text": document,
                "signature": b64url(flipped),
            },
            {
                "why": "a DER signature",
                "identity_key": identity.identity_key,
                "text": document,
                "signature": b64url(der),
            },
            {
                "why": "the text changed",
                "identity_key": identity.identity_key,
                "text": document.replace('"sequence":7', '"sequence":8'),
                "signature": signature,
            },
        ],
    }
    OUT.write_text(json.dumps(vectors, indent=2) + "\n", encoding="utf-8")
    print(f"{OUT.name}: written")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
