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
one link (shown as a QR code too) its user shows or shares. Version 2:

    alphaavatar://pair?v=2&ik=IDENTITY_KEY&code=CODE&g=GENERATION&expires=TIME&r=ROUTE[&r=ROUTE...][&spki=PIN]

- ``ik``: the Host's identity key (SubjectPublicKeyInfo, DER, base64url): its ``host_id`` and
  fingerprint follow from it, and every connection is checked by what it signs (a document,
  then a fresh challenge before anything secret is sent).
- ``code``, ``g``, ``expires``: the pairing code, which generation of the Host's codes it is, and
  when it ends (ISO 8601). A request made with it still waits for approval at the Host; one sent
  again once that code ended (the Host restarted, a new code made) names its generation and is
  told the code ended, never counted as a wrong code against the current one.
- ``r``: the routes a device reaches the Host by, the one asked for (or reached) first, then its
  others: each an ``https://`` address, or ``http://`` on loopback (the same machine). A device
  probes them all and takes the first that proves the identity. An invitation is no network
  path: a route must be reachable.
- ``spki``: when the Host serves its own certificate, its public key's SHA-256 (base64url), which
  the device pins at first; a later key is followed once the identity signs a document naming it.

Never a credential, or anything that outlives the code: the device makes its own.
"""

from __future__ import annotations

import contextlib
import ipaddress
import socket
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode, urlsplit

from ...errors import ManagementError

if TYPE_CHECKING:
    from collections.abc import Sequence

    from ...config import ManagementConfig

SCHEME = "alphaavatar"
VERSION = 2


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


def _here(config: ManagementConfig, listen: str | None, tls: bool) -> tuple[str | None, str | None]:
    """This machine's address on its network, of the family the Host listens on, as a URL; or
    None and why, when none is known or it listens on no such address."""
    if not config.every_address or listen is None:
        return None, None
    family = socket.AF_INET6 if config.bind == "::" else socket.AF_INET
    here = lan_address(family)
    if here is None:
        version = "IPv6" if family == socket.AF_INET6 else "IPv4"
        return None, (
            f"No {version} address of this machine that a device on its network reaches is "
            "known: pass the address with --url"
        )
    return address_url("https" if tls else "http", here, listen.rsplit(":", 1)[1]), None


def origin_of(url: str) -> str:
    """A URL's origin: its scheme, host and port, as a browser names it."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}".lower()


def routes(
    *, reached: str | None, listen: str | None, config: ManagementConfig, tls: bool
) -> list[str]:
    """The URLs a client reaches this Host by: the one it is told (``url``, or where it
    listens), and on every address, this machine's on its network. A device probes them all,
    and takes the first that proves the Host's identity (the App's route probing)."""
    found = [reached] if reached is not None else []
    here, _ = _here(config, listen, tls)
    if here is not None and here not in found:
        found.append(here)
    return found


def invitation(
    *,
    routes: list[str],
    code: str,
    generation: str,
    expires: str,
    identity_key: str,
    spki: str | None,
) -> str:
    """The invitation link for a pairing code: the Host's identity key (its host_id follows
    from it), the code, when it ends, where to reach the Host, and the key of the certificate
    it serves itself, if any. Never a credential."""
    fields = [("v", str(VERSION)), ("ik", identity_key), ("code", code), ("g", generation)]
    fields.append(("expires", expires))
    fields += [("r", route) for route in routes]
    if spki is not None:
        fields.append(("spki", spki))
    return f"{SCHEME}://pair?{urlencode(fields)}"


def no_address(config: ManagementConfig, listen: str | None, tls: bool) -> str:
    """Why an invitation names no address: none of this machine on its network is known (and
    which family), or none at all."""
    _, problem = _here(config, listen, tls)
    return problem or "No address a device reaches is known"


def invite(
    code: str,
    generation: str,
    expires: str,
    url: str | None,
    *,
    routes: Sequence[tuple[str, str]],
    problem: str,
    identity_key: str,
    tls_spki: str | None,
) -> dict[str, Any]:
    """The invitation for a pairing code: at ``url``, when asked (refused when it is no address
    an invitation may name), then the Host's ``routes`` (each with its source, as its signed
    document lists them: the configured first, then remote access's), each address once. A
    device tries them all; each is a candidate, never one it is known to reach. None, and
    ``problem``, when there is none. ``routes`` answers each named address with its source."""
    listed: list[tuple[str, str]] = []
    if url is not None:
        listed.append((checked_url(url), "asked"))
    for address, source in routes:
        with contextlib.suppress(ManagementError):
            checked = checked_url(address)
            if all(checked != known for known, _ in listed):
                listed.append((checked, source))
    if not listed:
        return {
            "invitation": None,
            "invitation_url": None,
            "invitation_problem": problem,
            "routes": [],
        }

    link = invitation(
        routes=[address for address, _ in listed],
        code=code,
        generation=generation,
        expires=expires,
        identity_key=identity_key,
        spki=tls_spki,
    )
    return {
        "invitation": link,
        "invitation_url": listed[0][0],
        "invitation_problem": None,
        "routes": [{"address": address, "source": source} for address, source in listed],
    }
