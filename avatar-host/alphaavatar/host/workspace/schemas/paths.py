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

from dataclasses import dataclass
from typing import TYPE_CHECKING

from alphaavatar.agents.workspace.paths import WorkspacePaths, absolute_root, path_key

if TYPE_CHECKING:
    from pathlib import Path


@dataclass(frozen=True, slots=True)
class ConfigPaths:
    root: Path
    profiles_dir: Path
    bundles_dir: Path


@dataclass(frozen=True, slots=True)
class HostPaths:
    """The Host's own files, apart from the user's settings: its management settings, identity,
    paired devices, certificate, the record of its long operations and what a credential
    sign-in under way keeps for its recovery (``settings/host``), and the running Host's lock and
    the file naming its local socket (``run/host``)."""

    settings_dir: Path
    settings_file: Path
    run_dir: Path
    operations_dir: Path  # Kept across restarts: a lost answer is read back from it
    sign_in_dir: Path  # Kept across restarts: a sign-in's temporary session, the key it made


@dataclass(frozen=True, slots=True)
class CachePaths:
    root: Path
    models_dir: Path
    downloads_dir: Path
    providers_dir: Path
    diagnostics_dir: Path
    avatars_dir: Path

    def avatar(self, avatar_id: str) -> Path:
        return self.avatars_dir / path_key(avatar_id)


@dataclass(frozen=True, slots=True)
class ApplicationPaths:
    root: Path
    configs: ConfigPaths
    # The user's settings: the default bundle, the stored credentials they name, preferences.
    settings_dir: Path
    settings_file: Path
    host: HostPaths
    cache: CachePaths
    avatars_dir: Path
    # What runs: the Host's (`host.run_dir`), nothing kept across runs. An earlier layout kept the
    # Host's lock and run file here directly (`management.layout`).
    run_dir: Path

    @classmethod
    def from_root(
        cls, root: str | Path, *, cache_root: str | Path | None = None
    ) -> ApplicationPaths:
        root = absolute_root(root)
        cache = absolute_root(cache_root) if cache_root is not None else root / "cache"
        configs = root / "configs"
        settings = root / "settings"
        run = root / "run"
        return cls(
            root=root,
            configs=ConfigPaths(configs, configs / "profiles", configs / "bundles"),
            settings_dir=settings,
            settings_file=settings / "settings.yaml",
            host=HostPaths(
                settings / "host",
                settings / "host" / "settings.yaml",
                run / "host",
                settings / "host" / "operations",
                settings / "host" / "sign-in",
            ),
            cache=CachePaths(
                cache,
                cache / "models",
                cache / "downloads",
                cache / "providers",
                cache / "diagnostics",
                cache / "avatars",
            ),
            avatars_dir=root / "avatars",
            run_dir=run,
        )

    def workspace(self, avatar_id: str) -> WorkspacePaths:
        return WorkspacePaths.from_root(self.avatars_dir / path_key(avatar_id))
