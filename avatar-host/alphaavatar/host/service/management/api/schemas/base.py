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
"""The kinds of protocol model: an answer the Host gives, a request body it takes, a query it
reads, and the bootstrap answer read by clients of any version.

Protocol models are the wire's, apart from the components' own data types: the API validates
each request with them and checks each answer against them before sending it, and the contract
exported from them is what the App's types and validation are generated from.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class Answer(BaseModel):
    """What the Host answers: every field always present, nothing else."""

    model_config = ConfigDict(extra="forbid")


class Body(BaseModel):
    """A request body, read from JSON as it is: no field it does not name, no conversion of
    types (a number is not a string, a boolean not a number)."""

    model_config = ConfigDict(extra="forbid", strict=True)


class Query(BaseModel):
    """A request's query: its values are text, read as the field's type."""

    model_config = ConfigDict(extra="forbid")


class Bootstrap(BaseModel):
    """The bootstrap answer: a client of any version reads the fields it knows and ignores the
    rest, so that it can still say how its version differs."""

    model_config = ConfigDict(extra="allow")
