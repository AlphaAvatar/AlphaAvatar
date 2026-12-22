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

from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from alphaavatar.agents.runtime.plugin import AvatarModule
    from alphaavatar.agents.workspace import WorkspacePaths


# A store on a server where its settings name one, else on this machine; the server's key is
# read from SERVER_KEY where its settings give none.
SERVER_BACKEND, LOCAL_BACKEND = "qdrant", "lancedb"
SERVER_KEY = "QDRANT_API_KEY"


def vdb_embeddings() -> tuple[tuple[AvatarModule, str], ...]:
    """What a vector store runner embeds with: the default provider backend's embeddings."""
    from alphaavatar.agents.configs.plugins.foundation.provider_config import DEFAULT_BACKEND
    from alphaavatar.agents.runtime.plugin import AvatarModule

    return ((AvatarModule.PROVIDER_EMBEDDING, DEFAULT_BACKEND),)


def vdb_requirement(backend: str) -> str:
    """The Agents extra holding a vector store backend's client library."""
    return f"alpha-avatar-agents[{backend}]"


def lancedb_directory(client_path: str | None, workspace: WorkspacePaths, namespace: str) -> Path:
    """The directory a LanceDB store is in, as its runner opens it and setup looks for it: the
    one its ``client_path`` names, else the Avatar ``workspace``'s own for the plugin's storage
    ``namespace``."""
    if client_path is not None:
        return Path(client_path).expanduser()
    return workspace.data.indexes.namespace(namespace).backend("lancedb").root
