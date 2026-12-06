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
"""Reading a request as its endpoint describes it: its body, query and headers, validated by
the protocol models. A request that does not hold them is refused as ``invalid_request``, its
problems named by field, never with the values it held."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING

from pydantic import BaseModel, ValidationError

from ..errors import ManagementError

if TYPE_CHECKING:
    from aiohttp import web

    from .schemas import Header


def _invalid(error: ValidationError, where: str) -> ManagementError:
    problems = [
        {
            "field": ".".join(str(part) for part in found["loc"]) or where,
            "problem": found["msg"].removeprefix("Value error, "),
        }
        for found in error.errors(include_url=False, include_input=False, include_context=False)
    ]
    said = "; ".join(f"{problem['field']}: {problem['problem']}" for problem in problems[:3])
    return ManagementError(
        "invalid_request", f"Invalid {where}: {said}", result={"problems": problems}
    )


async def body[Model: BaseModel](request: web.Request, model: type[Model]) -> Model:
    """The body as ``model``; none is an empty object."""
    data = await request.read() if request.can_read_body else b""
    try:
        return model.model_validate_json(data or b"{}")
    except ValidationError as error:
        raise _invalid(error, "body") from None


async def empty(request: web.Request) -> None:
    """The body of a change of no fields: ``{}``, as every change is JSON."""
    data = await request.read() if request.can_read_body else b""
    try:
        found = json.loads(data)
    except ValueError:
        found = None
    if found != {}:
        raise ManagementError("invalid_request", "This change takes no fields: send {}")


def query[Model: BaseModel](request: web.Request, model: type[Model]) -> Model:
    try:
        return model.model_validate(dict(request.query))
    except ValidationError as error:
        raise _invalid(error, "query") from None


def bearer(value: str | None) -> str:
    """The credential of an ``Authorization: Bearer`` header."""
    scheme, _, credential = (value or "").partition(" ")
    if scheme.lower() != "bearer" or not credential.strip():
        raise ManagementError("invalid_request", "Authorization is Bearer and a credential")
    return credential.strip()


def headers(request: web.Request, wanted: tuple[Header, ...]) -> dict[str, str | None]:
    """The endpoint's own headers; a required one missing or empty is refused."""
    found: dict[str, str | None] = {}
    for header in wanted:
        value = request.headers.get(header.name) or None
        if value is None and header.required:
            raise ManagementError("invalid_request", f"The {header.name} header is required")
        found[header.name] = value
    return found
