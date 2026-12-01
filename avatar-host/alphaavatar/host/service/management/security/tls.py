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
"""The certificate the management listener serves, and how a device can trust it.

A Host listening beyond loopback without ``management.tls`` makes its own certificate: a key
kept private in its settings (``management.key``, 0600) and a self-signed certificate for it
(``management.crt``). No certificate authority vouches for it, so a device trusts it by its
public key instead: the SHA-256 of its SubjectPublicKeyInfo (SPKI), which an invitation
carries and a person can compare. The key is kept: a certificate near its end is made again
for the same key, so a device's pin still matches; only a new key needs a new confirmation.

A configured certificate (``management.tls``) is served as it is, with the same SPKI digest.
"""

from __future__ import annotations

import base64
import datetime
import hashlib
import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING

from ..errors import ManagementError

if TYPE_CHECKING:
    from pathlib import Path

    from ..config import TLSConfig

logger = logging.getLogger(__name__)

KEY_FILE = "management.key"
CERTIFICATE_FILE = "management.crt"

# How long a certificate it makes lasts, and how close to its end it is made again.
VALID = datetime.timedelta(days=825)
RENEW_BEFORE = datetime.timedelta(days=30)


@dataclass(frozen=True)
class ServedCertificate:
    """A certificate the listener serves: its files, its DER form (the Host fingerprint is made
    from it) and its public key's pin."""

    certificate: Path
    key: Path
    der: bytes
    spki: str


def first_certificate(text: str) -> bytes:
    """The first certificate of a PEM file, as DER: the one a server presents, the chain that
    vouches for it after it (a `fullchain.pem`). ValueError when it holds none."""
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization

    first = x509.load_pem_x509_certificates(text.encode("ascii"))[0]
    return first.public_bytes(serialization.Encoding.DER)


def spki_pin(der: bytes) -> str:
    """The SHA-256 of the certificate's SubjectPublicKeyInfo, base64url without padding."""
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization

    public = x509.load_der_x509_certificate(der).public_key()
    spki = public.public_bytes(
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )
    return base64.urlsafe_b64encode(hashlib.sha256(spki).digest()).rstrip(b"=").decode("ascii")


def pin_for_people(pin: str) -> str:
    """A pin as a person compares it, the App showing it the same way: its SHA-256 in hex, in
    groups of four."""
    digest = base64.urlsafe_b64decode(pin + "=" * (-len(pin) % 4)).hex().upper()
    return " ".join(digest[i : i + 4] for i in range(0, len(digest), 4))


def _spki(public_key: object) -> bytes:
    from cryptography.hazmat.primitives import serialization

    return public_key.public_bytes(  # type: ignore[attr-defined]
        serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
    )


def _issue(key: object, now: datetime.datetime) -> str:
    """A self-signed certificate for the key, valid from a day before ``now``; as PEM."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.x509.oid import NameOID

    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "AlphaAvatar Host")])
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())  # type: ignore[attr-defined]
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + VALID)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())  # type: ignore[arg-type]
    )
    return certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")


def own_certificate(
    settings_dir: Path, *, now: datetime.datetime | None = None
) -> ServedCertificate:
    """The Host's own certificate: its key made on first use and kept, its certificate made
    again for that key when it is near its end. Blocking: run it off the event loop."""
    from cryptography import x509
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    from alphaavatar.agents.utils.files.atomic import locked_directory, write_text_atomic

    now = now or datetime.datetime.now(datetime.UTC)
    key_path = settings_dir / KEY_FILE
    certificate_path = settings_dir / CERTIFICATE_FILE
    try:
        with locked_directory(settings_dir):
            if key_path.exists():
                key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
            else:
                key = ec.generate_private_key(ec.SECP256R1())
                pem = key.private_bytes(
                    serialization.Encoding.PEM,
                    serialization.PrivateFormat.PKCS8,
                    serialization.NoEncryption(),
                )
                write_text_atomic(key_path, pem.decode("ascii"))  # 0600, as its temporary file

            # Made again when it is another key's (a key replaced by hand) or near its end.
            renew = True
            if certificate_path.exists():
                current = x509.load_pem_x509_certificate(certificate_path.read_bytes())
                renew = (
                    _spki(current.public_key()) != _spki(key.public_key())
                    or current.not_valid_after_utc - now < RENEW_BEFORE
                )
            if renew:
                write_text_atomic(certificate_path, _issue(key, now))
            der = first_certificate(certificate_path.read_text(encoding="ascii"))
    except (OSError, ValueError) as error:
        raise ManagementError(
            "invalid_settings", f"The Host's own certificate cannot be made: {error}"
        ) from None
    return ServedCertificate(certificate_path, key_path, der, spki_pin(der))


def certificate_pin(path: str) -> str | None:
    """The pin of the certificate a PEM file holds first (the one served, its chain after it),
    read now; None, and a warning, when it cannot be read, so that nothing unread is signed as
    the Host's."""
    from pathlib import Path

    try:
        text = Path(path).expanduser().read_text(encoding="ascii")
        return spki_pin(first_certificate(text))
    except (OSError, ValueError, UnicodeDecodeError) as error:
        logger.warning("management.proxy_certificate cannot be read: %s", error)
        return None


def configured_certificate(tls: TLSConfig) -> ServedCertificate:
    """The certificate ``management.tls`` names, as it is: its first, the chain after it."""
    from pathlib import Path

    certificate = Path(tls.certificate).expanduser()
    try:
        der = first_certificate(certificate.read_text(encoding="ascii"))
        pin = spki_pin(der)
    except (OSError, ValueError, UnicodeDecodeError) as error:
        raise ManagementError(
            "invalid_settings", f"management.tls.certificate cannot be read: {error}"
        ) from None
    return ServedCertificate(certificate, Path(tls.key).expanduser(), der, pin)
