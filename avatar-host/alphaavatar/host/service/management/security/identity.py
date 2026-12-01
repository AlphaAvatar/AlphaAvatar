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
"""The Host's identity: a P-256 key made once, in its settings directory, from which its
``host_id`` comes and with which it signs what it says of itself.

Its public key is its SubjectPublicKeyInfo (DER, base64url without padding); its ``host_id``,
the base32 (lowercase, unpadded) of that key's SHA-256's first 20 bytes, which anyone holding
the key can check; its fingerprint, the hash's first 64 bits, to compare by eye. Signatures are
ECDSA P-256 with SHA-256 in IEEE P1363 form (r || s, 64 bytes, base64url), over the raw UTF-8
bytes of the text signed: what WebCrypto and CryptoKit verify as they are.

It signs two things. Its document (``Documents.document``): who it is, the TLS keys its network
listener serves, the routes it is reached by, its version and protocol, with a sequence that
rises whenever those keys or routes change, issued for 24 hours and again every 12. And a
client's challenge (``Documents.challenge``): a fresh nonce, bound to the TLS key the
connection presents and the origin the client reached, if that is one of its routes.

The key is never made again: an unreadable key stops the Host, as another key would be
another Host. Its identity cannot change within itself; a compromised key is a reset Host.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from ..errors import ManagementError

if TYPE_CHECKING:
    from pathlib import Path

KEY_FILE = "identity.key"
STATE_FILE = "identity.json"
DOCUMENT_SECONDS = 24 * 3600
REISSUE_SECONDS = 12 * 3600
CHALLENGE_PURPOSE = "alphaavatar.challenge"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def unb64url(text: str) -> bytes:
    """Base64url without padding, strictly: anything else raises ``ValueError``."""
    if not text or any(
        c not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" for c in text
    ):
        raise ValueError("not base64url")
    decoded = base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    if b64url(decoded) != text:
        raise ValueError("not canonical base64url")
    return decoded


def host_id_of(spki: bytes) -> str:
    """A host_id: the base32 of the SPKI's SHA-256's first 20 bytes (32 characters)."""
    return base64.b32encode(hashlib.sha256(spki).digest()[:20]).decode("ascii").lower()


def fingerprint_of(spki: bytes) -> str:
    """The identity's first 64 bits, in groups of four, to compare by eye."""
    hashed = hashlib.sha256(spki).hexdigest()[:16].upper()
    return "-".join(hashed[i : i + 4] for i in range(0, 16, 4))


def _stamp(at: float) -> str:
    import datetime

    return datetime.datetime.fromtimestamp(at, datetime.UTC).isoformat()


def text_of(content: dict[str, Any]) -> str:
    """What is signed: compact JSON, keys sorted. A client verifies these bytes as they come,
    and never needs to make them again."""
    return json.dumps(content, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def verify(spki: bytes, signature: str, data: bytes) -> bool:
    """Whether ``signature`` (P1363, base64url) is ``spki``'s over ``data``: what a client
    checks, here for tests and tools."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

    try:
        raw = unb64url(signature)
        key = serialization.load_der_public_key(spki)
    except ValueError:
        return False
    if len(raw) != 64 or not isinstance(key, ec.EllipticCurvePublicKey):
        return False
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    try:
        key.verify(der, data, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        return False
    return True


@dataclass(frozen=True, slots=True)
class Identity:
    """The Host's identity key, and what follows from it."""

    key: Any = field(repr=False)  # ec.EllipticCurvePrivateKey
    spki: bytes

    @property
    def identity_key(self) -> str:
        return b64url(self.spki)

    @property
    def host_id(self) -> str:
        return host_id_of(self.spki)

    @property
    def fingerprint(self) -> str:
        return fingerprint_of(self.spki)

    def sign(self, data: bytes) -> str:
        """ECDSA P-256 / SHA-256 over ``data``, in P1363 form, base64url."""
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

        r, s = decode_dss_signature(self.key.sign(data, ec.ECDSA(hashes.SHA256())))
        return b64url(r.to_bytes(32, "big") + s.to_bytes(32, "big"))


def load_identity(settings_dir: Path) -> Identity:
    """The Host's identity key, made on first use (0600); an unreadable one stops the Host."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    path = settings_dir / KEY_FILE
    try:
        key: Any = serialization.load_pem_private_key(path.read_bytes(), password=None)
    except FileNotFoundError:
        key = ec.generate_private_key(ec.SECP256R1())
        pem = key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        settings_dir.mkdir(parents=True, exist_ok=True)
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(pem)
    except (OSError, ValueError, TypeError) as error:
        raise ManagementError(
            "invalid_settings", f"The Host's identity key cannot be read: {path} ({error})"
        ) from None
    if not isinstance(key, ec.EllipticCurvePrivateKey) or key.curve.name != "secp256r1":
        raise ManagementError("invalid_settings", f"The Host's identity key is not P-256: {path}")

    spki = key.public_key().public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return Identity(key, spki)


class Documents:
    """What the Host signs of itself: its document, whose sequence rises with what it holds
    and is kept across restarts, and the challenges clients send it."""

    def __init__(self, identity: Identity, settings_dir: Path) -> None:
        # Who signs, and where the sequence is kept.
        self.identity = identity
        self._path = settings_dir / STATE_FILE

        # The last document signed, its content's digest and when it was issued.
        self._sequence: int | None = None
        self._content: str | None = None
        self._signed: tuple[str, str] | None = None
        self._issued_at = 0.0

    def _state(self) -> None:
        if self._sequence is not None:
            return
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            sequence, content = int(data["sequence"]), str(data["content"])
        except FileNotFoundError:
            sequence, content = 0, ""
        except (OSError, ValueError, TypeError, KeyError) as error:
            raise ManagementError(
                "invalid_settings", f"The Host's identity state cannot be read: {self._path}"
            ) from error
        self._sequence, self._content = sequence, content

    def _keep(self, sequence: int, content: str) -> None:
        from alphaavatar.agents.utils.files.atomic import write_text_atomic

        text = json.dumps({"sequence": sequence, "content": content}) + "\n"
        write_text_atomic(self._path, text)
        os.chmod(self._path, 0o600)
        self._sequence, self._content = sequence, content

    def document(
        self, *, tls_spki: list[str], routes: list[str], version: str, protocol: str
    ) -> tuple[str, str]:
        """The document and its signature: signed again when what it holds changed (its
        sequence rising first, kept before it is said) or 12 hours after it was issued. Its
        file I/O makes it a call for a thread."""
        self._state()
        assert self._sequence is not None
        held = {"tls_spki": sorted(set(tls_spki)), "routes": sorted(set(routes))}
        digest = hashlib.sha256(text_of({**held, "v": version, "p": protocol}).encode()).hexdigest()
        now = time.time()
        if digest != self._content:
            self._keep(self._sequence + 1, digest)
            self._signed = None
        if self._signed is not None and now - self._issued_at < REISSUE_SECONDS:
            return self._signed

        document = {
            "v": 1,
            "host_id": self.identity.host_id,
            "identity_key": self.identity.identity_key,
            "sequence": self._sequence,
            "issued_at": _stamp(now),
            "expires_at": _stamp(now + DOCUMENT_SECONDS),
            **held,
            "version": version,
            "protocol": protocol,
        }
        text = text_of(document)
        self._signed, self._issued_at = (text, self.identity.sign(text.encode("utf-8"))), now
        return self._signed

    def challenge(self, nonce: str, *, tls_spki: str | None, origin: str | None) -> tuple[str, str]:
        """A client's nonce signed with the TLS key this connection presents (None: none, or
        not the Host's) and the origin it reached (None unless one of the Host's routes)."""
        challenge = {
            "v": 1,
            "purpose": CHALLENGE_PURPOSE,
            "host_id": self.identity.host_id,
            "nonce": nonce,
            "tls_spki": tls_spki,
            "origin": origin,
            "issued_at": _stamp(time.time()),
        }
        text = text_of(challenge)
        return text, self.identity.sign(text.encode("utf-8"))
