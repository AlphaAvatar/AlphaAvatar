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
"""Export the Host management API's contract from its protocol models.

    python scripts/protocol/export.py            write contract.json
    python scripts/protocol/export.py --check    exit 1 when contract.json is not current

The contract (``avatar-host/alphaavatar/host/service/management/api/contract.json``) is what
the Host announces its protocol revision from and the App's types are generated from
(``avatar-app/scripts/protocol.mjs``). It is exported with the locked pydantic, in the workspace
environment: ``uv run --no-sync python scripts/protocol/export.py``.
"""

from __future__ import annotations

import argparse
import sys


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export the management API's contract.")
    parser.add_argument("--check", action="store_true", help="exit 1 when the file is not current")
    args = parser.parse_args(argv)

    from alphaavatar.host.service.management.api import contract

    written = contract.text(contract.exported())
    current = contract.FILE.read_text(encoding="utf-8") if contract.FILE.exists() else None
    if args.check:
        if current != written:
            print(
                f"{contract.FILE.name} is not what the protocol models export: run "
                "python scripts/protocol/export.py, then the App's pnpm protocol",
                file=sys.stderr,
            )
            return 1
        print(f"{contract.FILE.name}: current, protocol {contract.revision(contract.document())}")
        return 0

    if current != written:
        contract.FILE.write_text(written, encoding="utf-8")
    print(f"{contract.FILE.name}: protocol {contract.revision(contract.document())}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
