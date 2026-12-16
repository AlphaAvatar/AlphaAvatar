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
"""The relay's settings and the Host's: what each takes, what each refuses and says why."""

from __future__ import annotations

import pytest

from alphaavatar.host.cli.commands.host import relay as serve
from alphaavatar.host.service.management.components.remote.relay import relay_server_config
from alphaavatar.host.service.management.components.remote.relay.protocol import (
    host_of_authority,
    service_url,
)
from alphaavatar.host.service.management.config import ManagementConfig


def test_a_relay_is_named_by_its_https_host_and_port_only():
    assert service_url("HTTPS://Relay.Example.org:443/") == "https://relay.example.org"
    assert service_url("https://relay.example.org:8443") == "https://relay.example.org:8443"
    assert service_url("https://[::1]:8443") == "https://[::1]:8443"
    for refused in ("http://relay.example.org", "https://relay.example.org/v1", "https://"):
        with pytest.raises(ValueError):
            service_url(refused)

    host_id = "a" * 32
    assert host_of_authority(f"{host_id}.relay.invalid:443") == host_id
    assert host_of_authority(f"{host_id.upper()}.Relay.Invalid:443") == host_id  # Names: any case
    for refused in (
        f"{host_id}.relay.invalid:80",
        "example.org:443",
        "a1" * 16 + ".relay.invalid:443",
    ):
        assert host_of_authority(refused) is None


def test_the_relays_settings_say_what_is_wrong_and_plain_http_stays_on_loopback(tmp_path):
    written = tmp_path / "relay.yaml"
    written.write_text("url: https://relay.example.org\nlisten: 127.0.0.1\nport: 8443\n")
    config = relay_server_config(written)
    assert (config.url, config.port, config.tls, config.limits.hosts) == (
        "https://relay.example.org",
        8443,
        None,
        1000,
    )

    for text, problem in (
        ("url: https://relay.example.org\n", "loopback"),  # Plain on every address
        ("url: https://relay.example.org\nlisten: 127.0.0.1\ntokens: [short]\n", "token"),
        ("url: http://relay.example.org\nlisten: 127.0.0.1\n", "url"),
        ("url: https://relay.example.org\nlisten: 127.0.0.1\nother: 1\n", "other"),
        ("- a list\n", "mapping"),
    ):
        written.write_text(text)
        with pytest.raises(ValueError, match=problem):
            relay_server_config(written)

    written.write_text("url: https://relay.example.org\nplain: true\n")  # A TLS proxy in front
    assert relay_server_config(written).plain


def test_relay_serve_refuses_settings_and_tls_files_it_cannot_take(tmp_path, capsys):
    written = tmp_path / "relay.yaml"
    written.write_text("url: https://relay.example.org\n")
    assert serve(written) == 2
    assert "loopback" in capsys.readouterr().err

    missing = tmp_path / "absent.pem"
    written.write_text(
        f"url: https://relay.example.org\ntls:\n  certificate: {missing}\n  key: {missing}\n"
    )
    assert serve(written) == 2
    assert "Cannot start the relay" in capsys.readouterr().err


def test_the_hosts_relay_setting_takes_an_https_relay_and_says_what_is_wrong():
    relay = ManagementConfig.model_validate(
        {"relay": {"url": "HTTPS://Relay.Example.org", "token": "operator-token-0123456789"}}
    ).relay
    assert relay is not None and (relay.url, relay.ca) == ("https://relay.example.org", None)
    assert ManagementConfig().relay is None  # None named: remote access has no relay

    for refused in (
        {"url": "http://relay.example.org"},
        {"url": "https://relay.example.org/path"},
        {"url": "https://relay.example.org", "token": "short"},
        {"url": "https://relay.example.org", "ca": "relative.pem"},
        {"url": "https://relay.example.org", "other": True},
    ):
        with pytest.raises(ValueError):
            ManagementConfig.model_validate({"relay": refused})
