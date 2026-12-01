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
"""Connection invitations: what a device needs to reach this Host and ask to pair with it, as
one link (shown as a QR code too) its user shows or shares. Version 1:

    alphaavatar://pair?v=1&url=URL&code=CODE&expires=TIME&host=HOST_ID&fp=FINGERPRINT[&spki=PIN]

- ``url``: where the device reaches the Host: an ``https://`` address, or ``http://`` on
  loopback (the same machine). An invitation is no network path: the address must be reachable.
- ``code``, ``expires``: the pairing code and when it ends (ISO 8601). A request made with it
  still waits for approval at the Host.
- ``host``, ``fp``: the Host's ``host_id`` and its fingerprint, to compare. ``host_id`` is public:
  matching it is no cryptographic proof of the Host.
- ``spki``: when the Host serves its own certificate, its public key's SHA-256 (base64url), which
  the device pins: the certificate has no authority behind it, the invitation stands in for one.

Never a device token, a credential or anything that outlives the code.
"""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlencode, urlsplit

from .operations import ManagementError

SCHEME = "alphaavatar"
VERSION = 1


def _loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def checked_url(url: str) -> str:
    """An address an invitation may name: HTTPS, or plain HTTP to this machine only, with no
    user information, query or fragment."""
    parts = urlsplit(url)
    host = parts.hostname or ""
    plain_here = parts.scheme == "http" and _loopback(host)
    if (
        (parts.scheme != "https" and not plain_here)
        or not host
        or parts.username is not None
        or parts.password is not None
        or parts.query
        or parts.fragment
    ):
        raise ManagementError(
            "invalid_request",
            "An invitation's address is https://, or http:// on this machine, without user "
            "information, a query or a fragment",
        )
    return url.rstrip("/")


def lan_address() -> str | None:
    """This machine's address on its local network, as its default route has it: what a device
    on the same network reaches. Nothing is sent: a UDP socket's connect only picks a route."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        try:
            probe.connect(("192.0.2.1", 9))  # TEST-NET-1: routed, never answered
            address = probe.getsockname()[0]
        except OSError:
            return None
    return None if ipaddress.ip_address(address).is_loopback else address


def invitation(
    *, url: str, code: str, expires: str, host_id: str, fingerprint: str, spki: str | None
) -> str:
    """The invitation link for a pairing code."""
    fields = [
        ("v", str(VERSION)),
        ("url", url),
        ("code", code),
        ("expires", expires),
        ("host", host_id),
        ("fp", fingerprint),
    ]
    if spki is not None:
        fields.append(("spki", spki))
    return f"{SCHEME}://pair?{urlencode(fields)}"
