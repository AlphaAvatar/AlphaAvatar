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
"""``alphaavatar start`` and ``alphaavatar dev``.

start reuses the Host that runs for the application home (``host.attach``); without one, it
runs a Host of its own in the foreground, management service included, which ends with its
Avatar and answers with start's exit code. dev runs the runtime alone, as it always has.
"""

import asyncio
import logging
import os
import sys
from collections.abc import Sequence

from alphaavatar.core.log.diagnostics import format_error


def _develop(target: str | None, overrides: Sequence[str]) -> int:
    describe = format_error
    logs = None
    stage = "configure Host logging"
    result = 2
    try:
        from alphaavatar.host.log.runtime import HostLog

        logs = HostLog(devmode=True)
        stage = "import configuration loader"
        from alphaavatar.host.configs import format_failure
        from alphaavatar.host.service.management.components.avatar import (
            AvatarLoadError,
            load_avatar,
        )

        describe = format_failure
        stage = "load the configuration"
        try:
            config = load_avatar(target, overrides, logs=logs).config
        except AvatarLoadError as error:
            stage = error.stage
            raise error.error from None

        stage = "check the credentials"
        from alphaavatar.host.configs.credentials.needs import check_credentials

        check_credentials(config)  # As its parts say they read them.

        stage = "activate Host logging"
        logs.activate(config.host.log, workspace=str(config.workspace.root))
        result = 1

        async def serve() -> None:
            nonlocal stage
            stage = "import Host"
            from alphaavatar.host.service.application.application import AvatarHost
            from alphaavatar.host.service.application.signals import shutdown_signals

            stage = "construct Host"
            host = AvatarHost(config, devmode=True)

            stage = "run Host"
            with shutdown_signals(host.stop_event.set):
                await host.run()

            logging.getLogger(__name__).info("Host stopped; owned resources settled")

        asyncio.run(serve())
        result = 0
    except KeyboardInterrupt:
        result = 130
    except Exception as error:
        diagnostic = describe(error, details=True)
        try:
            if logs is None:
                raise RuntimeError("Host logging is unavailable")

            if not logs.active:
                logs.activate()
            logging.getLogger(__name__).error("Cannot %s\n%s", stage, diagnostic)
        except Exception:
            print(f"Cannot {stage}:\n{diagnostic}", file=sys.stderr)
    finally:
        if logs is not None:
            try:
                # The asyncio loop and all child producers have already settled.
                logs.close()
            except Exception as error:
                print(f"Cannot close Host logging:\n{format_error(error)}", file=sys.stderr)
                if result == 0:
                    result = 1
    return result


def _start(target: str | None, overrides: Sequence[str]) -> int:
    environ = dict(os.environ)  # Before the .env file and any credentials fill it.
    logs = None
    result = 2
    try:
        from alphaavatar.host.cli.commands.host import attach
        from alphaavatar.host.configs import application_paths
        from alphaavatar.host.configs.credentials.sources import load_env_file
        from alphaavatar.host.log.runtime import HostLog
        from alphaavatar.host.service.application.signals import shutdown_signals
        from alphaavatar.host.service.management.client import HostClient
        from alphaavatar.host.service.management.config import management_config
        from alphaavatar.host.service.management.errors import ManagementError
        from alphaavatar.host.service.management.service import HostRunning, HostService

        # The home, as loading chooses it: the .env file may name it.
        try:
            load_env_file()
            paths = application_paths(overrides)
        finally:
            os.environ.clear()
            os.environ.update(environ)

        if (client := HostClient.for_home(paths)) is not None:
            return attach(client, target, overrides)

        logs = HostLog(devmode=False)
        try:
            service = HostService(
                paths, management_config(paths), environ=environ, logs=logs, bound=True
            )
        except ManagementError as error:
            logs.activate()
            logging.getLogger(__name__).error("Cannot start the Host: %s", error.message)
            return 2

        async def serve() -> int:
            with shutdown_signals(service.request_stop):
                return await service.run((target, overrides))

        try:
            result = asyncio.run(serve())
        except HostRunning:  # One started meanwhile: start there.
            if (client := HostClient.for_home(paths)) is not None:
                logs.close()
                logs = None
                return attach(client, target, overrides)
            raise
        except ManagementError as error:  # Its settings or its files, as it starts: said as is.
            if not logs.active:
                logs.activate()
            logging.getLogger(__name__).error("Cannot start the Host: %s", error.message)
            return 2

        run = service.avatar.run
        failure = run.failure if run is not None else None
        if failure is not None:
            if not logs.active:
                logs.activate()
            logging.getLogger(__name__).error("Cannot %s\n%s", failure["stage"], failure["message"])
        else:
            logging.getLogger(__name__).info("Host stopped; owned resources settled")
    except KeyboardInterrupt:
        result = 130
    except Exception as error:
        message = f"Cannot start the Host:\n{format_error(error)}"
        try:
            if logs is None:
                raise RuntimeError("Host logging is unavailable")

            if not logs.active:
                logs.activate()
            logging.getLogger(__name__).error(message)
        except Exception:
            print(message, file=sys.stderr)
        result = 2
    finally:
        if logs is not None:
            try:
                logs.close()
            except Exception as error:
                print(f"Cannot close Host logging:\n{format_error(error)}", file=sys.stderr)
                if result == 0:
                    result = 1
    return result


def run(target: str | None, overrides: Sequence[str], *, devmode: bool) -> int:
    return _develop(target, overrides) if devmode else _start(target, overrides)
