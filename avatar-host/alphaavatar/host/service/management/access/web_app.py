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
"""The App's Web export, served on the local entry: this computer's browser opens the App there
(``http://127.0.0.1:<port>/``), from the Host it then talks to, so that their versions match as
published. It changes no check: the App still asks ``/hello`` and proves the Host's identity
before anything of its own is sent, as it does from any origin (a tab left open across an
upgrade, or a directory of another build, meets a Host of another version that way).

Static files only: the page's own path is the App's route (``/pair``, ``/settings``), answered
with ``index.html``; ``/api/`` and ``/hello`` are the API's, never a page. Nothing outside the
export's directory is served, whatever the path or a link inside it says.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from aiohttp import web

from ..errors import ManagementError

if TYPE_CHECKING:
    from pathlib import Path

    from ..config import ManagementConfig

# Scripts and styles from the page's own origin only; React Native Web's styles are inline.
# The page runs only its own scripts, in no frame. It connects to its own origin and to whichever
# Host the person adds, which a browser reaches as the App allows it (protocol/invitation.ts):
# over HTTPS, or plain HTTP on this computer's loopback. ([::1] has no CSP form: a Host on IPv6
# loopback is reached by 127.0.0.1 or localhost instead.)
_CONNECT = "connect-src 'self' https: http://127.0.0.1:* http://localhost:*"
_POLICY = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    f"img-src 'self' data: blob:; font-src 'self' data:; {_CONNECT}; "
    "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)
_HEADERS = {
    "Content-Security-Policy": _POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "X-Frame-Options": "DENY",
}
_HASHED = "_expo/static/"  # Named by their content: kept as long as wanted


def bundled() -> Path | None:
    """The export the Linux package carries: in ``share/alphaavatar/app`` beside the package's
    own Python, the package's manifest marking it, however the package lies: the build's tree
    (its smoke check), installed under ``versions/<id>``, or extended by a setup environment
    (whose Python is a virtual environment of the base's). None outside one: a source checkout,
    whose Python is no package's."""
    import sys
    from pathlib import Path

    share = Path(sys.base_prefix).resolve().parent / "share" / "alphaavatar"
    if not (share / "manifest.json").is_file():
        return None
    app = share / "app"
    return app if (app / "index.html").is_file() else None


def app_root(config: ManagementConfig) -> Path | None:
    """The export to serve: ``management.app``, else the package's; None when there is none."""
    from pathlib import Path

    return Path(config.app) if config.app is not None else bundled()


class WebApp:
    """The App's Web export in ``root`` (none: the local entry says so), as pages."""

    def __init__(self, root: Path | None) -> None:
        self._root = root.resolve() if root is not None else None

    def _file(self, path: str) -> Path | None:
        """The export's file at ``path``, if it is one inside the export."""
        assert self._root is not None
        parts = [part for part in path.split("/") if part]
        if any(part in (".", "..") or "\\" in part or "\x00" in part for part in parts):
            return None
        try:
            found = self._root.joinpath(*parts).resolve(strict=True)
        except (OSError, RuntimeError):
            return None
        return found if found.is_file() and found.is_relative_to(self._root) else None

    async def page(self, request: web.Request) -> web.StreamResponse:
        """A file of the export, or for a route of the App, its ``index.html``."""
        path = request.match_info.get("tail", "")
        if request.path.startswith("/api/") or request.path == "/hello":
            raise ManagementError("not_found", "No such route")
        if self._root is None:
            return web.Response(
                status=404,
                text="This Host serves no Web App: its package carries none, and "
                "management.app names none.",
                headers=_HEADERS,
            )

        found = self._file(path)
        route = "." not in path.rsplit("/", 1)[-1]
        if found is None and route:
            found = self._file("index.html")
        if found is None:
            return web.Response(status=404, text="Not found", headers=_HEADERS)

        response = web.FileResponse(found, headers=_HEADERS)
        hashed = path.startswith(_HASHED)
        page = found.suffix == ".html"
        response.headers["Cache-Control"] = (
            "public, max-age=31536000, immutable" if hashed else "no-store" if page else "no-cache"
        )
        return response
