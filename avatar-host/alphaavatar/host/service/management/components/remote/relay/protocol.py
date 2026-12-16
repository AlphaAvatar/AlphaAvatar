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
"""The relay's wire, as its server (``server``) and a Host's link
(``link``) speak it: HTTP/1.1 heads, then bytes or lines.

- A device's tunnel: ``CONNECT <host_id>.relay.invalid:443 HTTP/1.1`` (``tunnel_authority``),
  answered ``200`` once the Host opened a stream for it, then raw bytes both ways. The device
  runs TLS to the Host through it, pinning the Host's key as on any route: the relay splices
  ciphertext and never sees what passes.
- A Host's link: ``GET /v1/hosts/<host_id>/link``, ``Upgrade: alphaavatar-relay-link/1``,
  answered ``101``, then one JSON object per line (``line``, ``read_line``). The relay sends a
  ``challenge``; the Host answers with its ``identity_key`` (SPKI, base64url), its
  ``signature`` over ``link_text`` (the challenge, its host_id and the relay's URL, so that a
  signature made for one relay links at no other) and, when the relay asks for one, the
  operator's ``token``; the relay answers ``linked`` or ``refused``. Linked, the relay sends a
  ``stream`` (its ID) for each device's tunnel and a ``ping`` now and then (the Host answers
  ``pong``); the Host sends its signed ``document``, which the relay answers ``published`` or
  ``refused``.
- A stream: ``GET /v1/hosts/<host_id>/streams/<stream>``, ``Upgrade:
  alphaavatar-relay-stream/1``, answered ``101``, then the device's tunnel's bytes.
- A Host's document: ``GET /v1/hosts/<host_id>/document``, answered ``200`` with the
  ``document`` and ``signature`` it last published, or ``404``. A device verifies it with the
  Host identity it saved: the relay is never where an identity comes from.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import re
import time
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

from ....security.identity import text_of
from ..schemas import Head

if TYPE_CHECKING:
    from collections.abc import Mapping

HOST_ID = re.compile(r"[a-z2-7]{32}")  # As management.security.identity.host_id_of makes it
STREAM_ID = re.compile(r"[0-9a-f]{32}")  # 128 random bits, hex
LINK_UPGRADE = "alphaavatar-relay-link/1"
STREAM_UPGRADE = "alphaavatar-relay-stream/1"
LINK_PURPOSE = "alphaavatar.relay.link"
TUNNEL_SUFFIX = ".relay.invalid"  # A reserved name (RFC 6761): no one else's address
HEAD_LIMIT = 8 * 1024  # A head's bytes, its blank line included
LINE_LIMIT = 64 * 1024  # A line's bytes: a signed document is a few kilobytes
COPY_CHUNK = 64 * 1024
_TOKEN = re.compile(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+")
_PATHS = re.compile(r"/v1/hosts/([a-z2-7]{32})/(link|document|streams/([0-9a-f]{32}))")


def service_url(text: str) -> str:
    """A relay's URL as both sides name it: ``https://host[:port]``, its scheme and host
    lowercase, the default port left out, no path (``ValueError`` otherwise)."""
    parts = urlsplit(text.strip())
    if parts.scheme.lower() != "https" or not parts.hostname:
        raise ValueError(f"not an https URL: {text!r}")
    if parts.path not in ("", "/") or parts.query or parts.fragment or parts.username:
        raise ValueError(f"a relay's URL has only its host and port: {text!r}")

    host = parts.hostname.lower()
    host = f"[{host}]" if ":" in host else host
    port = parts.port  # ValueError when it is no port
    return f"https://{host}" if port in (None, 443) else f"https://{host}:{port}"


def link_text(*, host_id: str, service: str, challenge: str) -> bytes:
    """What a Host signs to link: the relay's challenge, bound to its host_id and the relay it
    links to (``service_url``)."""
    signed = {
        "v": 1,
        "purpose": LINK_PURPOSE,
        "host_id": host_id,
        "service": service,
        "challenge": challenge,
    }
    return text_of(signed).encode("utf-8")


def tunnel_authority(host_id: str) -> str:
    """What a device's ``CONNECT`` names to reach the Host ``host_id``."""
    return f"{host_id}{TUNNEL_SUFFIX}:443"


def host_of_authority(authority: str) -> str | None:
    """The host_id a ``CONNECT``'s authority names; None when it names none."""
    name, _, port = authority.lower().rpartition(":")
    if port != "443" or not name.endswith(TUNNEL_SUFFIX):
        return None
    host_id = name.removesuffix(TUNNEL_SUFFIX)
    return host_id if HOST_ID.fullmatch(host_id) else None


def route_of(service: str, host_id: str) -> str:
    """The relay route a Host publishes while linked: the base of its paths at the relay."""
    return f"{service}/v1/hosts/{host_id}"


def path_of(target: str) -> tuple[str, str, str | None] | None:
    """A request target's host_id, what it asks for (``link``, ``document`` or ``stream``) and
    the stream's ID; None when it is none of the relay's paths."""
    matched = _PATHS.fullmatch(target)
    if matched is None:
        return None
    host_id, what, stream = matched.group(1), matched.group(2), matched.group(3)
    return host_id, "stream" if stream is not None else what, stream


def _parsed(data: bytes) -> Head:
    try:
        text = data.decode("ascii")
    except UnicodeDecodeError:
        raise ValueError("a head is ASCII") from None

    lines = text[: -len("\r\n\r\n")].split("\r\n")
    first = lines[0].split(" ", 2)
    if len(first) != 3 or not all(first):
        raise ValueError(f"not a head's first line: {lines[0]!r}")

    headers: dict[str, str] = {}
    for item in lines[1:]:
        name, colon, value = item.partition(":")
        if not colon or not _TOKEN.fullmatch(name):
            raise ValueError(f"not a header: {item!r}")
        headers[name.lower()] = value.strip(" \t")
    return Head((first[0], first[1], first[2]), headers)


async def read_head(reader: asyncio.StreamReader) -> Head:
    """The next head: ``ValueError`` when it is none or longer than ``HEAD_LIMIT``,
    ``ConnectionError`` when the connection ends first."""
    try:
        data = await reader.readuntil(b"\r\n\r\n")
    except asyncio.IncompleteReadError:
        raise ConnectionError("The connection ended before its head") from None
    except asyncio.LimitOverrunError:
        raise ValueError("A head too long") from None
    if len(data) > HEAD_LIMIT:
        raise ValueError("A head too long")
    return _parsed(data)


def head(first: str, headers: Mapping[str, str] | None = None) -> bytes:
    """A head to write: its first line and headers."""
    lines = [first, *(f"{name}: {value}" for name, value in (headers or {}).items())]
    return ("\r\n".join(lines) + "\r\n\r\n").encode("ascii")


def response(
    status: int,
    reason: str,
    body: dict[str, Any] | None = None,
    extra: Mapping[str, str] | None = None,
) -> bytes:
    """A whole response, closing the connection: a JSON body, or none; ``extra`` headers."""
    content = json.dumps(body).encode("utf-8") if body is not None else b""
    headers = {"Connection": "close", "Content-Length": str(len(content))}
    if body is not None:
        headers["Content-Type"] = "application/json"
    return head(f"HTTP/1.1 {status} {reason}", {**headers, **(extra or {})}) + content


def line(message: dict[str, Any]) -> bytes:
    """One message of a link: compact JSON, one line."""
    return json.dumps(message, separators=(",", ":")).encode("utf-8") + b"\n"


async def read_line(reader: asyncio.StreamReader) -> dict[str, Any]:
    """The next message of a link: ``ConnectionError`` when the link ended, ``ValueError`` when
    it is no JSON object or longer than ``LINE_LIMIT``."""
    try:
        data = await reader.readline()
    except (ValueError, asyncio.LimitOverrunError):
        raise ValueError("A line too long") from None
    if not data:
        raise ConnectionError("The link ended")
    if not data.endswith(b"\n") or len(data) > LINE_LIMIT:
        raise ValueError("A line cut short, or too long")

    message = json.loads(data)
    if not isinstance(message, dict):
        raise ValueError("A line is no JSON object")
    return message


class _Activity:
    """When a splice last carried bytes, either way (``time.monotonic``): it is idle only when
    both ways are, so that a long upload or download, the other way silent, goes on."""

    def __init__(self) -> None:
        self.at = time.monotonic()


async def _copy(
    reader: asyncio.StreamReader, writer: asyncio.StreamWriter, activity: _Activity, stall: float
) -> None:
    """Copy one way until its end: each read marks the splice active; a write the other side
    takes nothing of for ``stall`` seconds (it stopped reading) ends it (``TimeoutError``)."""
    while True:
        data = await reader.read(COPY_CHUNK)
        if not data:
            return

        activity.at = time.monotonic()
        writer.write(data)
        async with asyncio.timeout(stall):
            await writer.drain()


async def _idle(activity: _Activity, idle: float) -> None:
    """Return once nothing passed either way for ``idle`` seconds."""
    while (left := activity.at + idle - time.monotonic()) > 0:
        await asyncio.sleep(left)


async def splice(
    one: tuple[asyncio.StreamReader, asyncio.StreamWriter],
    other: tuple[asyncio.StreamReader, asyncio.StreamWriter],
    *,
    idle: float,
    stall: float,
) -> None:
    """Copy bytes both ways until either side ends or fails, nothing passes either way for
    ``idle`` seconds, or a write is taken nothing of for ``stall``; then close both (TLS
    carries its own end: a half closed is closed). Cancelled, the same."""
    activity = _Activity()
    tasks = [
        asyncio.create_task(_copy(one[0], other[1], activity, stall), name="relay_copy"),
        asyncio.create_task(_copy(other[0], one[1], activity, stall), name="relay_copy"),
        asyncio.create_task(_idle(activity, idle), name="relay_idle"),
    ]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for _, writer in (one, other):
            writer.close()
        for _, writer in (one, other):
            with contextlib.suppress(OSError, TimeoutError):
                async with asyncio.timeout(1.0):
                    await writer.wait_closed()
