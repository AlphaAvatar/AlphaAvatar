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
"""The Host's own certificate: a kept key, a certificate made again for it, and its pin."""

from __future__ import annotations

import base64
import datetime
import hashlib
import stat

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.x509.oid import NameOID

from alphaavatar.host.service.management.config import ManagementConfig, TLSConfig
from alphaavatar.host.service.management.errors import ManagementError
from alphaavatar.host.service.management.security.tls import (
    RENEW_BEFORE,
    VALID,
    certificate_pin,
    configured_certificate,
    own_certificate,
    pin_for_people,
    spki_pin,
)

NOW = datetime.datetime(2026, 12, 1, tzinfo=datetime.UTC)


def _pin_of(der: bytes) -> str:
    spki = (
        x509.load_der_x509_certificate(der)
        .public_key()
        .public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    )
    return base64.urlsafe_b64encode(hashlib.sha256(spki).digest()).rstrip(b"=").decode()


def _chain(tmp_path, authority_key) -> tuple[str, str]:
    """A leaf certificate and the authority's that issued it, as a `fullchain.pem` holds them
    (the leaf first), written to a file; and the leaf's pin."""

    def made(name, key, issuer_key, issuer, ca):
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
        return (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(issuer or subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(NOW)
            .not_valid_after(NOW + datetime.timedelta(days=90))
            .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
            .sign(issuer_key, hashes.SHA256())
        )

    authority = made("Synthetic authority", authority_key, authority_key, None, True)
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    leaf = made("host.example", leaf_key, authority_key, authority.subject, False)
    path = tmp_path / f"fullchain-{leaf.serial_number}.pem"
    pem = serialization.Encoding.PEM
    path.write_bytes(leaf.public_bytes(pem) + authority.public_bytes(pem))
    return str(path), _pin_of(leaf.public_bytes(serialization.Encoding.DER))


@pytest.mark.parametrize(
    "authority_key",
    [
        ec.generate_private_key(ec.SECP384R1()),
        rsa.generate_private_key(public_exponent=65537, key_size=2048),
    ],
    ids=["ec", "rsa"],
)
def test_a_certificate_chain_is_read_by_its_first_certificate_the_one_served(
    tmp_path, authority_key
):
    path, leaf_pin = _chain(tmp_path, authority_key)
    assert certificate_pin(path) == leaf_pin
    served = configured_certificate(TLSConfig(certificate=path, key=str(tmp_path / "unused.key")))
    assert served.spki == leaf_pin and _pin_of(served.der) == leaf_pin

    (tmp_path / "empty.pem").write_text("no certificate here\n")
    assert certificate_pin(str(tmp_path / "empty.pem")) is None


def test_off_loopback_with_no_certificate_the_host_serves_its_own():
    assert ManagementConfig(bind="0.0.0.0").own_tls
    assert not ManagementConfig(bind="127.0.0.1").own_tls
    assert not ManagementConfig(bind="::1").own_tls
    assert not ManagementConfig(bind="0.0.0.0", tls={"certificate": "c", "key": "k"}).own_tls


def test_its_key_is_made_once_and_kept_private_its_certificate_pinned_by_the_public_key(tmp_path):
    made = own_certificate(tmp_path, now=NOW)

    assert stat.S_IMODE(made.key.stat().st_mode) == 0o600
    assert made.spki == _pin_of(made.der) == spki_pin(made.der)
    assert len(base64.urlsafe_b64decode(made.spki + "=")) == 32
    certificate = x509.load_der_x509_certificate(made.der)
    assert certificate.not_valid_after_utc == NOW + VALID
    assert not certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca

    again = own_certificate(tmp_path, now=NOW + datetime.timedelta(days=100))
    assert (again.der, again.spki) == (made.der, made.spki)  # Kept as it is.


def test_a_certificate_near_its_end_is_made_again_for_the_same_key_so_pins_still_match(tmp_path):
    made = own_certificate(tmp_path, now=NOW)
    renewed = own_certificate(tmp_path, now=NOW + VALID - RENEW_BEFORE + datetime.timedelta(days=1))

    assert renewed.der != made.der
    assert renewed.spki == made.spki


def test_a_key_replaced_by_hand_gets_a_certificate_of_its_own_and_another_pin(tmp_path):
    made = own_certificate(tmp_path, now=NOW)
    made.key.unlink()
    replaced = own_certificate(tmp_path, now=NOW)

    assert replaced.spki != made.spki
    assert replaced.spki == _pin_of(replaced.der)


def test_a_configured_certificate_is_served_as_it_is_and_one_unreadable_refused(tmp_path):
    made = own_certificate(tmp_path / "made", now=NOW)
    configured = configured_certificate(
        TLSConfig(certificate=str(made.certificate), key=str(made.key))
    )
    assert configured.spki == made.spki and configured.der == made.der

    with pytest.raises(ManagementError, match="cannot be read") as refused:
        configured_certificate(TLSConfig(certificate=str(tmp_path / "missing.crt"), key="k"))
    assert refused.value.code == "invalid_settings"


def test_a_pin_is_shown_for_people_as_its_hex_in_fours_as_the_app_shows_it():
    # The App's pinForPeople, for the same pin (tests/unit/invitation.test.ts uses it too).
    shown = pin_for_people("aF5vNmwIl8YqJJy7_bu2oyOiQ2LUgXFNbpiAEksh27I")
    assert shown.startswith("685E 6F36 6C08 97C6")
    assert len(shown.split(" ")) == 16
