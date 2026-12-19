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
"""The management protocol has one source: the contract exported from the protocol models,
current in the repository, its revision the hash of all of it and nothing of a build; the
routes are served from it; and the answers the App records from a real Host are valid against
the same models it generates its own validation from."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from alphaavatar.host.service.management.api import contract, routes
from alphaavatar.host.service.management.api.compatibility import relation, release
from alphaavatar.host.service.management.api.schemas import ErrorEnvelope
from alphaavatar.host.service.management.config import ManagementConfig
from alphaavatar.host.service.management.service import HostService
from alphaavatar.host.workspace import ApplicationPaths

FIXTURES = Path(__file__).parents[4] / "avatar-app" / "tests" / "contract" / "fixtures"


def _keywords(node, found: set[str]) -> set[str]:
    """Every JSON Schema keyword under ``node``: a property's or definition's name is none."""
    if isinstance(node, list):
        for item in node:
            _keywords(item, found)
    elif isinstance(node, dict):
        for key, value in node.items():
            found.add(key)
            if key in ("properties", "$defs"):
                for schema in value.values():
                    _keywords(schema, found)
            else:
                _keywords(value, found)
    return found


def test_the_published_contract_is_what_the_protocol_models_export():
    assert contract.FILE.read_text(encoding="utf-8") == contract.text(contract.exported())
    assert contract.protocol() == contract.revision(contract.document())


def test_the_revision_covers_the_whole_contract_and_nothing_of_a_build():
    document = contract.document()
    base = contract.revision(document)
    assert re.fullmatch(r"[0-9a-f]{16}", base)

    # The semantic revision, an endpoint, a schema: each is in it.
    changed = contract.SEMANTIC_REVISION + 1
    assert contract.revision({**document, "semantic_revision": changed}) != base
    endpoints = [dict(endpoint) for endpoint in document["endpoints"]]
    endpoints[1]["status"] = 299
    assert contract.revision({**document, "endpoints": endpoints}) != base
    schemas = json.loads(json.dumps(document["schemas"]))
    schemas["Hello"]["required"] = schemas["Hello"]["required"][:-1]
    assert contract.revision({**document, "schemas": schemas}) != base

    # Its order and its own revision field are not; titles and descriptions are not there.
    assert contract.revision(dict(reversed(document.items()))) == base
    assert contract.revision({**document, "protocol": "anything"}) == base
    assert not _keywords(document["schemas"], set()) & {"title", "description"}
    for leaked in ("/home/", "ecs-user", "git", "build_time"):
        assert leaked not in json.dumps(document)


def test_every_endpoint_has_its_route_and_one_missing_is_found_at_once(tmp_path, monkeypatch):
    service = HostService(
        ApplicationPaths.from_root(tmp_path / "home"),
        ManagementConfig(local_port=0, bind="127.0.0.1", port=0),
        environ={},
    )
    api = routes.ManagementAPI(service)
    served = api.routes()
    assert [endpoint.id for endpoint, _ in served] == [e.id for e in contract.ENDPOINTS]
    assert all(e.path.startswith(contract.PREFIX) == e.versioned for e in contract.ENDPOINTS)

    monkeypatch.setattr(routes, "ENDPOINTS", contract.ENDPOINTS[:-1])
    with pytest.raises(RuntimeError, match="Routes and contract differ"):
        api.routes()


def test_each_endpoint_says_who_may_call_it_and_how_it_refuses():
    described = {endpoint["id"]: endpoint for endpoint in contract.document()["endpoints"]}
    assert described["hello"]["access"] == {"requires": "anyone"}
    assert (
        not described["hello"]["versioned"]
        and "version_mismatch" not in described["hello"]["errors"]
    )
    assert described["host.stop"]["access"] == {"requires": "owner"}
    assert described["avatar.start"]["access"] == {"requires": "scope", "scope": "manage"}
    assert described["devices.revoke"]["access"] == {"requires": "scope", "scope": "pair"}
    for endpoint in described.values():
        if endpoint["versioned"]:
            assert {"version_required", "version_mismatch"} <= set(endpoint["errors"])
    # An operation says how repeating and canceling it behave.
    assert described["avatar.start"]["idempotency"]["header"] == "Idempotency-Key"
    assert described["avatar.stop"]["cancellation"] == {
        "endpoint": None,
        "refused": "not_cancellable",
    }
    assert described["configs.read"]["path"] == "/api/configs/{kind}/{name}"
    assert [p["segments"] for p in described["configs.read"]["path_params"]] == ["one", "many"]
    assert contract.ERRORS["version_mismatch"] == 426


def _endpoint(method: str, path: str):
    for endpoint in contract.ENDPOINTS:
        pattern = re.sub(r"\{\w+:\.\+\}", ".+", endpoint.path)
        pattern = re.sub(r"\{\w+\}", "[^/]+", pattern)
        if endpoint.method == method and re.fullmatch(pattern, path.split("?")[0]):
            return endpoint
    raise AssertionError(f"No endpoint for {method} {path}")


@pytest.mark.parametrize("name", sorted(path.stem for path in FIXTURES.glob("*.json")) or ["none"])
def test_the_answers_the_app_records_are_valid_against_the_protocol_models(name):
    if name == "none":
        pytest.skip("The App's contract fixtures are not in this checkout")
    recorded = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    endpoint = _endpoint(recorded["method"], recorded["path"])
    if 200 <= recorded["status"] < 300:
        assert recorded["status"] == endpoint.status
        endpoint.answer.model_validate(recorded["body"])
    else:
        refusal = ErrorEnvelope.model_validate(recorded["body"]).error
        assert contract.ERRORS[refusal.code] == recorded["status"]


@pytest.mark.parametrize(
    ("host", "client", "found"),
    [
        (("0.7.0", "aa"), ("0.7.0", "aa"), "same"),
        (("0.6.9", "aa"), ("0.7.0", "bb"), "host_older"),
        (("0.10.0", "aa"), ("0.9.9", "bb"), "client_older"),  # Numbers, not text: 10 > 9
        (("0.7.0", "aa"), ("0.7.0", "bb"), "protocol_differs"),
        (("0.7.0", "aa"), ("0.7.0-dev", "aa"), "unrecognized"),
        (("0.7.0", "aa"), ("0.07.0", "aa"), "unrecognized"),
    ],
)
def test_versions_compare_by_their_numbers_and_the_protocol_only_within_one(host, client, found):
    assert relation(host=host, client=client) == found


def test_a_release_is_x_y_z_without_leading_zeros():
    assert release("1.12.0") == (1, 12, 0)
    for text in ("1.2", "1.2.3.4", "v1.2.3", "01.2.3", "1.2.3 "):
        assert release(text) is None


def test_the_semantic_revision_rose_when_a_remote_status_came_to_say_the_setting_fully_applied():
    # Review of 83f1425d, P2: the status's revision became the setting's fully applied, which an
    # App relies on; an earlier Host or App saying revision 6 is of another protocol (its
    # requests refused, its /hello incompatible), never taken for this one.
    document = contract.document()
    assert contract.SEMANTIC_REVISION == 7
    assert contract.revision({**document, "semantic_revision": 6}) != contract.protocol()
