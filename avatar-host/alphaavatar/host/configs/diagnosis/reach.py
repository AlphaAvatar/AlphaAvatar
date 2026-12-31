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
from __future__ import annotations

import ipaddress
import os
import socket
import ssl
from concurrent.futures import ThreadPoolExecutor, TimeoutError as ResolveTimeout
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from ..schemas import Reached

if TYPE_CHECKING:
    from alphaavatar.agents.runtime.plugin.schemas import ServiceAddress

    from ..application_config import ApplicationConfig

TIMEOUT = 5.0  # Seconds a service's server is given to answer each step of being reached.
SECURE = frozenset(("https", "wss"))
SCHEMES = frozenset(("http", "https", "ws", "wss"))
ANSWER = 8192  # The most of a proxy's answer to its CONNECT read before its end.


class Unreachable(Exception):
    """A service whose server did not answer as a client reaches it: why, never where."""


class Unverifiable(Exception):
    """A service whose reaching cannot be checked here: the proxy the environment names for it
    is one this check does not go through (asking for credentials, which it never sends, or
    over another protocol than HTTP), or did not let it through without saying the service
    cannot be reached. Neither reached nor not: why, never where."""


def _proxy(scheme: str, host: str) -> tuple[str, int] | None:
    """The proxy the environment names for ``scheme`` and ``host`` (None: reached directly), one
    reached over HTTP with no credentials; ``Unverifiable`` for any other."""
    from urllib.request import getproxies, proxy_bypass

    proxies = getproxies()  # ALL_PROXY too, as the clients reaching it read it
    proxy = proxies.get("https" if scheme in SECURE else "http") or proxies.get("all")
    if proxy is None or proxy_bypass(host):
        return None
    parts = urlsplit(proxy if "://" in proxy else f"http://{proxy}")
    if parts.scheme != "http":
        raise Unverifiable("its proxy is not one this check goes through (only an HTTP proxy)")
    if parts.username is not None or parts.password is not None:
        raise Unverifiable("its proxy asks for credentials, which this check never sends")
    try:
        port = parts.port or 80
    except ValueError:
        raise Unverifiable("its proxy's port is not a port") from None
    if not parts.hostname:
        raise Unverifiable("its proxy is not an address")
    return parts.hostname, port


def _addresses(host: str, port: int, timeout: float, what: str) -> list[tuple[str, int]]:
    """Every address ``host`` and ``port`` are reached at, in the order a connection tries them:
    an address as it is, a name resolved within ``timeout`` (a lookup does not bound itself);
    ``what``: whose name it is, for its words."""
    try:
        ipaddress.ip_address(host)
        return [(host, port)]
    except ValueError:
        pass
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        found = pool.submit(socket.getaddrinfo, host, port, type=socket.SOCK_STREAM)
        resolved = found.result(timeout=timeout)
    except ResolveTimeout:
        raise Unreachable(f"{what} name did not resolve in time") from None
    except OSError:
        raise Unreachable(f"{what} name does not resolve") from None
    finally:
        pool.shutdown(wait=False)
    return list(dict.fromkeys(info[4][:2] for info in resolved))


def _connected(addresses: list[tuple[str, int]], timeout: float, what: str) -> socket.socket:
    """A connection to the first of ``addresses`` that takes one, each given ``timeout``; else
    ``Unreachable``, as the last one failed (``what``: what was connected to, for its words)."""
    failure = f"no connection was made to {what}"
    for address in addresses:
        try:
            return socket.create_connection(address, timeout=timeout)
        except TimeoutError:
            failure = f"{what} did not answer in time"
        except OSError as error:
            failure = f"no connection was made to {what} ({error.strerror or 'refused'})"
    raise Unreachable(failure)


def _tunnel(connection: socket.socket, host: str, port: int) -> None:
    """Ask the proxy ``connection`` reaches for a tunnel to ``host`` and ``port`` (``CONNECT``),
    its answer read to its end however it arrives: through, or why not. Only its own answer of
    not reaching the service (502, 504) says the service cannot be reached; any other, or none,
    says nothing of it (``Unverifiable``)."""
    name = f"[{host}]" if ":" in host else host  # An IPv6 address, bracketed
    asked = f"CONNECT {name}:{port} HTTP/1.1\r\nHost: {name}:{port}\r\n\r\n"
    answer = b""
    try:
        connection.sendall(asked.encode("ascii"))
        while b"\r\n\r\n" not in answer and len(answer) <= ANSWER:
            if not (chunk := connection.recv(1024)):
                raise Unverifiable("its proxy closed the connection before it answered")
            answer += chunk
    except TimeoutError:
        raise Unverifiable("its proxy did not answer in time") from None
    except OSError:  # Reset or closed by the proxy, however: it said nothing of the service
        raise Unverifiable("its proxy closed the connection before it answered") from None
    status = answer.split(b"\r\n", 1)[0].split()
    if len(status) < 2 or not status[0].startswith(b"HTTP/"):
        raise Unverifiable("its proxy did not answer as an HTTP proxy does")
    code = status[1].decode("ascii", "replace")
    if code == "200":
        return
    if code in ("502", "504"):
        raise Unreachable(f"its proxy could not reach it ({code})")
    if code == "407":
        raise Unverifiable("its proxy asks for credentials, which this check never sends")
    raise Unverifiable(f"its proxy did not let it through ({code})")


def reach(url: str, timeout: float = TIMEOUT) -> None:
    """Reach ``url``'s server as a client does before it asks anything: its name resolved, a
    connection made to one of its addresses (through the proxy the environment names for it,
    by ``CONNECT``), and its TLS handshake done where it is secure. Nothing is sent to the
    service itself, no credential above all; passing says the server answers, never that a key,
    a model or a call works. ``Unreachable`` says why it was not reached, ``Unverifiable`` why
    whether it is cannot be told here; neither names the address."""
    parts = urlsplit(url)
    if parts.scheme not in SCHEMES or not parts.hostname:
        raise Unreachable("it is not an address a client reaches")
    host = parts.hostname
    secure = parts.scheme in SECURE
    try:
        port = parts.port or (443 if secure else 80)
    except ValueError:
        raise Unreachable("its port is not a port") from None

    via = _proxy(parts.scheme, host)
    if via is None:
        connection = _connected(_addresses(host, port, timeout, "its"), timeout, "it")
    else:
        connection = _connected(_addresses(*via, timeout, "its proxy's"), timeout, "its proxy")

    with connection:
        try:
            if via is not None:
                _tunnel(connection, host, port)
            if secure:
                context = ssl.create_default_context()
                with context.wrap_socket(connection, server_hostname=host):
                    pass
        except ssl.SSLCertVerificationError:
            raise Unreachable("its certificate is not trusted here") from None
        except ssl.SSLError:
            raise Unreachable("its TLS handshake failed") from None
        except TimeoutError:
            raise Unreachable("it did not answer in time") from None
        except OSError as error:
            raise Unreachable(f"the connection was lost ({error.strerror or 'closed'})") from None


def services(config: ApplicationConfig) -> list[Reached]:
    """Each service the configuration's parts reach as they run, as each declares it, once per
    address with the settings reading it: the session backend's, by the credentials it reads;
    each selected part's own; each provider task's, a server of one's own, else its provider's.
    A part switched off reaches nothing; an address none declares is not listed."""
    from alphaavatar.agents.avatar.provider.enums import ProviderKind
    from alphaavatar.agents.runtime.plugin import (
        AvatarModule,
        PluginError,
        resolve_plugin,
        resolve_plugins,
    )
    from alphaavatar.agents.runtime.plugin.resolution import settings_tasks
    from alphaavatar.agents.runtime.plugin.schemas import ServedProvider, ServiceAddress
    from alphaavatar.host.service.sessions.factory import session_plugin
    from alphaavatar.host.service.sessions.session_config import SESSION_BACKENDS

    from ..host_config import HostConfig

    found: list[tuple[str, ServiceAddress]] = []
    (backend,) = (at for at, kind in HostConfig.selections().items() if kind == SESSION_BACKENDS)
    found += [
        (backend, one)
        for one in session_plugin(config.host.rtc.backend).remote_services(os.environ)
    ]

    selection = resolve_plugins(config.avatar)
    parts = config.avatar.implementations()
    for location, plugin in selection.plugins.items():
        if location in parts:
            found += [
                (location, one)
                for one in plugin.factory.remote_services(config.avatar.section(location))
            ]
    for path, task in settings_tasks(selection):
        reader = ".".join(path)
        if task.extra.base_url:
            own = ServiceAddress(task.extra.base_url, task.extra.base_url, server=True)
            found.append((reader, own))
            continue
        module = (
            AvatarModule.PROVIDER_LLM
            if task.kind == ProviderKind.LLM
            else AvatarModule.PROVIDER_EMBEDDING
        )
        try:
            served = resolve_plugin(module, task.backend).factory.providers(task)
        except PluginError:
            continue
        provider = ServedProvider.find(served, task.provider)
        if provider is not None and provider.address is not None:
            found.append((reader, ServiceAddress(provider.title, provider.address)))

    by_address: dict[str, list[str]] = {}
    addresses: dict[str, ServiceAddress] = {}
    for reader, address in found:
        addresses.setdefault(address.url, address)
        by_address.setdefault(address.url, []).append(reader)
    return [Reached(addresses[url], tuple(readers)) for url, readers in by_address.items()]
