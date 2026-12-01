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
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode, urlsplit

from ..errors import ManagementError

if TYPE_CHECKING:
    from collections.abc import Mapping

    from ..config import ManagementConfig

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


def lan_address(family: socket.AddressFamily = socket.AF_INET) -> str | None:
    """This machine's address of ``family`` on its network, as its default route has it: what a
    device on that network reaches. Nothing is sent: a UDP socket's connect only picks a route.
    None when there is no such route, or only an address no device can be sent to by it (a
    loopback or link-local one, which needs its interface)."""
    target = ("2001:db8::1", 9) if family == socket.AF_INET6 else ("192.0.2.1", 9)  # Documentation
    try:
        with socket.socket(family, socket.SOCK_DGRAM) as probe:
            probe.connect(target)
            address = ipaddress.ip_address(probe.getsockname()[0].split("%")[0])
    except OSError:
        return None
    return None if address.is_loopback or address.is_link_local else str(address)


def address_url(scheme: str, address: str, port: int | str) -> str:
    """A URL of an IP address and port: an IPv6 address in brackets."""
    host = f"[{address}]" if ":" in address else address
    return f"{scheme}://{host}:{port}"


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


def invite(
    code: str,
    expires: str,
    url: str | None,
    *,
    reached: str | None,
    listen: str | None,
    config: ManagementConfig,
    identity: Mapping[str, Any],
) -> dict[str, Any]:
    """The invitation for a pairing code, at ``url`` or the address a device reaches: the
    Host's URL (``reached``), or on every address this machine's on its network, of the family
    it listens on (``::`` IPv6, else IPv4). None, and why, when no address is known."""
    address = url
    if address is None and reached is not None:
        address = reached
    if address is None and config.every_address and listen is not None:
        family = socket.AF_INET6 if config.bind == "::" else socket.AF_INET
        here = lan_address(family)
        port = listen.rsplit(":", 1)[1]
        if here is None:
            version = "IPv6" if family == socket.AF_INET6 else "IPv4"
            return {
                "invitation": None,
                "invitation_problem": f"No {version} address of this machine that a device on "
                "its network reaches is known: pass the address with --url",
            }
        address = address_url("https" if identity["tls"] else "http", here, port)
    if address is None:
        return {"invitation": None, "invitation_problem": "No address a device reaches is known"}

    try:
        checked = checked_url(address)
    except ManagementError as error:
        if url is not None:
            raise
        return {"invitation": None, "invitation_problem": str(error)}
    link = invitation(
        url=checked,
        code=code,
        expires=expires,
        host_id=identity["host_id"],
        fingerprint=identity["fingerprint"],
        spki=identity["tls_spki"],
    )
    return {"invitation": link, "invitation_url": checked, "invitation_problem": None}
