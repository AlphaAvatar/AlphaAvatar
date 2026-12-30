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

import asyncio
import dataclasses
import logging
from dataclasses import dataclass, field
from functools import partial
from typing import TYPE_CHECKING, Any

from alphaavatar.host.configs.credentials.sign_in import SignInError, installed_sign_ins
from alphaavatar.host.configs.enums import SessionState

from ...errors import ManagementError
from ...security.access import permit
from ...security.enums import Action
from ..configuration import files
from ..operations import to_its_end
from .enums import Cleanup
from .records import RecordError, SignInRecord, SignInRecords

if TYPE_CHECKING:
    from collections.abc import Awaitable, Mapping, Sequence
    from pathlib import Path

    from alphaavatar.host.configs.credentials.sign_in import SignInProvider, SignInSession
    from alphaavatar.host.configs.schemas import SignInAccount, SignInMade, SignInProject
    from alphaavatar.host.workspace.schemas.paths import ApplicationPaths

    from ...security.schemas import Principal
    from ..operations import Operations, Progress
    from ..operations.schemas import Operation, OperationRequest

logger = logging.getLogger(__name__)

KIND, CLEANUP = "credentials.sign_in", "credentials.sign_in_cleanup"
#: What a credential change waits for: one at a time on a Host, whichever kind.
CHANGES = ("credentials.write", KIND, CLEANUP)


class _NotKnown(Exception):
    """A key whose making is not known: its answer lost, or not one that can be read."""


@dataclass(slots=True)
class Live:
    """A sign-in under way, as only the running Host holds it, never written: who asked it (only
    they read or choose), what it fills, the link to approve it at, who signed in, the projects
    to choose from with the credentials they would replace, and the choice."""

    caller: str
    method: str
    fills: dict[str, str]
    link: str | None = None
    account: SignInAccount | None = None
    projects: list[SignInProject] | None = None
    existing: list[dict[str, Any]] | None = None
    chosen: asyncio.Future[SignInProject] = field(
        default_factory=lambda: asyncio.get_running_loop().create_future()
    )


class SignInService:
    """Credentials filled by signing in to their service (``credentials.sign_in``), as an
    installed sign-in offers it (``installed_sign_ins``: a session backend's, which says what it
    fills): this service knows none of them by name. One operation binds the sign-in, the
    person's choice of project and the write,
    asked from one device and read and chosen by it alone; the sign-in happens on the Host, in a
    temporary home of its own, approved by the person on their own device.

    - **Recovery written first.** What would find what it leaves (its home, then the project and
      the mark its key is described by, then that key's ID and what is done) is written before
      each step that reaches the service; not written, the step is not taken.
    - **Kept as one.** The server, key and secret are written to the Host's credentials in one
      commit (``credentials.write``'s store), the project's key kept as they hold it.
    - **Its own only, confirmed unsaved.** Canceled or failed, a key is deleted only where it is
      its own (made under its mark) and confirmed unsaved (the credentials read, and not holding
      it); nothing the credentials held before, and no other key, is touched. A key whose making
      or saving is not known (its answer lost, canceled while it was made, the credentials not
      readable) is never deleted on a guess, and never made again: it is looked for by its mark.
    - **Signed out after.** Its temporary session is signed out once its key is settled, its home
      then removed; while its key is not known the session is held (even where its home cannot
      be read for the moment), as only it can look for and delete that key; a key whose answer
      was lost and that no list shows stays not known until found or let go. What cannot be
      done is kept and said (``methods``' ``pending``), and done again as the Host starts or as
      asked (``credentials.sign_in_cleanup``), or let go as the person asks; a home that cannot
      be read is never taken for one signed out.
    """

    def __init__(
        self,
        paths: ApplicationPaths,
        operations: Operations,
        *,
        environ: Mapping[str, str],
        methods: Sequence[SignInProvider] | None = None,
        choose_timeout: float = 900.0,
    ) -> None:
        # The home and its environment, the operations it runs as, what it keeps for recovery.
        self._paths, self._operations, self._environ = paths, operations, environ
        self._records = SignInRecords(paths.host.sign_in_dir)

        # The methods it offers, by method: those given, else the installed ones, found off the
        # event loop as first needed (the Host starts without loading a session backend); and how
        # long a choice of project is waited for.
        self._given = None if methods is None else {method.method: method for method in methods}
        self._found: asyncio.Future[dict[str, SignInProvider]] | None = None
        self._choose_timeout = choose_timeout

        # The sign-ins under way, by operation.
        self._live: dict[str, Live] = {}

    @staticmethod
    def _caller(principal: Principal) -> str:
        """Who calls, as a request names them (``owner``, ``device:<id>``)."""
        if principal.device_id is not None:
            return f"device:{principal.device_id}"
        return principal.kind.value

    def _one_change(self) -> None:
        """Refuse while another credential change runs: each is made over the stored ones."""
        for kind in CHANGES:
            if (running := self._operations.running(kind)) is not None:
                message = f"The Host's credentials are being changed (operation {running.id})"
                raise ManagementError(
                    "operation_in_progress", message, result={"operation": running.id}
                )

    @staticmethod
    def _installed() -> dict[str, SignInProvider]:
        return {method.method: method for method in installed_sign_ins()}

    async def _methods(self) -> dict[str, SignInProvider]:
        """The methods offered, found once: a failure to find them is tried again next time."""
        if self._given is not None:
            return self._given
        if self._found is None:
            self._found = asyncio.ensure_future(asyncio.to_thread(self._installed))
        found = self._found
        try:
            return await asyncio.shield(found)
        except Exception:
            if self._found is found:
                self._found = None
            raise

    async def _session(self, method: SignInProvider, home: Path) -> SignInSession:
        """A session of ``method`` over ``home``, what it runs kept in the Host's cache; refused
        as the method says (``cli_unavailable``)."""
        try:
            return await method.session(home, self._paths.cache.downloads_dir)
        except SignInError as error:
            raise ManagementError(error.code, error.message) from None

    """Recovery"""

    def _write(self, record: SignInRecord) -> Awaitable[None]:
        return asyncio.to_thread(self._records.write, record)

    async def _noted(self, record: SignInRecord) -> None:
        """``record`` written where its writing only helps: a failure is logged, never fatal."""
        try:
            await self._write(record)
        except OSError as error:
            logger.error("Cannot update sign-in record id=%s error=%r", record.operation, error)

    async def _stored(self, names: Sequence[str]) -> set[str] | None:
        """The values the credentials store under ``names`` now, in memory only: what tells
        a key kept from one only made. None where they cannot be read: not known, never taken
        for none (a key they may hold is never deleted on that)."""
        from alphaavatar.host.configs.credentials.sources import stored_credentials

        try:
            stored = await asyncio.to_thread(stored_credentials, self._paths)
        except Exception as error:
            logger.warning("Cannot read the stored credentials error=%s", type(error).__name__)
            return None
        return {value for name, value in stored.items() if name in names}

    def _pending(self) -> list[dict[str, Any]]:
        """Each sign-in kept for its recovery and not under way: what it still leaves."""
        found = []
        for operation in self._records.listed():
            if operation in self._live:
                continue
            try:
                record = self._records.read(operation)
            except RecordError:
                found.append({"operation": operation, "readable": False, "method": None})
                continue
            entry = {"operation": operation, "readable": record is not None}
            if record is not None:
                entry |= {"method": record.method, "project": (record.project or {}).get("name")}
                entry |= {"left": {item: str(state) for item, state in self._left(record).items()}}
            found.append(entry)
        return found

    @staticmethod
    def _left(record: SignInRecord) -> dict[str, Cleanup]:
        """What a record says it still leaves, item by item, as its last cleanup found it."""
        key = (
            Cleanup.KEPT
            if record.committed
            else Cleanup.CONFIRMED
            if record.key_gone
            else Cleanup.NOT_NEEDED
            if record.mark is None
            else Cleanup(record.cleanup.get("key", Cleanup.UNKNOWN))
        )
        session = (
            Cleanup.CONFIRMED
            if record.signed_out
            else Cleanup(record.cleanup.get("session", Cleanup.UNKNOWN))
        )
        return {"key": key, "session": session}

    async def _key_ended(
        self, session: SignInSession, record: SignInRecord, made: Sequence[str]
    ) -> tuple[SignInRecord, Cleanup]:
        """The keys made under its mark (``made``: its own, as their description names this
        operation) settled: one the credentials hold kept; the others deleted, as confirmed
        unsaved (the credentials read, none holding it), and confirmed gone. Where the
        credentials cannot be read, or a deletion is not confirmed, its key is not known: kept to
        look at again, never deleted on a guess. None listed proves nothing of a key whose answer
        was lost (a list read a few times may not show it yet): it stays not known, whenever it
        is looked for, until it is found or the person lets it go; a key whose ID its answer gave
        and that is listed no longer is gone, as a deletion is confirmed."""
        assert record.project is not None and record.mark is not None
        if not made and record.key is None:
            return record, Cleanup.UNKNOWN
        stored = await self._stored(list(record.fills.values()))
        if stored is None:
            return record, Cleanup.UNKNOWN
        if not made:
            if record.key in stored:
                return dataclasses.replace(record, committed=True), Cleanup.KEPT
            return dataclasses.replace(record, key_gone=True), Cleanup.CONFIRMED
        kept = [key for key in made if key in stored]
        deleted = [
            await session.delete(record.project["id"], key, record.mark)
            for key in made
            if key not in kept
        ]
        if not all(deleted):
            return dataclasses.replace(record, committed=bool(kept)), Cleanup.UNKNOWN
        if kept:
            return dataclasses.replace(record, committed=True), Cleanup.KEPT
        return dataclasses.replace(record, key_gone=True), Cleanup.CONFIRMED

    @staticmethod
    async def _session_ended(
        session: SignInSession, key: Cleanup, *, forget: bool = False
    ) -> Cleanup:
        """Its session signed out where its home holds one, or may (one that cannot be read is
        never taken for none), confirmed only once the home holds none; held instead while its
        key is not known (only it can look for and delete that key), whether its home can be read
        now or not, unless the person lets the key go."""
        state = session.state()
        if state is SessionState.ABSENT:
            return Cleanup.NOT_NEEDED
        if key is Cleanup.UNKNOWN and not forget:
            return Cleanup.HELD
        if await session.sign_out():
            return Cleanup.CONFIRMED
        return Cleanup.UNREADABLE if state is SessionState.UNREADABLE else Cleanup.UNKNOWN

    async def _recovered(self, operation: str, forget: bool) -> dict[str, Any]:
        """One sign-in left behind, cleaned up: its key, where not known, looked for by its mark
        and settled (kept where the credentials hold it, deleted where confirmed unsaved), its
        session signed out once its key is settled, its home and record removed once nothing is
        left; what cannot be done kept and said, or let go as the person asked (``forget``)."""
        home = self._records.home(operation)
        try:
            record = await asyncio.to_thread(self._records.read, operation)
        except RecordError as error:
            if forget:
                await asyncio.to_thread(self._records.remove, operation)
                return {"operation": operation, "readable": False, "forgotten": True}
            return {"operation": operation, "readable": False, "problem": str(error)}

        methods = await self._methods()
        method = methods.get(record.method) if record is not None else None
        session: SignInSession | None = None
        if method is not None and home.is_dir():
            try:
                session = await self._session(method, home)
            except ManagementError:
                session = None  # Its CLI not to be had now: tried again later
        left = self._left(record) if record is not None else {"key": Cleanup.NOT_NEEDED}

        # The key, where not known: its own looked for by its mark and settled; else, its ID
        # known and the credentials holding it, kept; else not known still.
        if record is not None and left["key"] is Cleanup.UNKNOWN and record.project and record.mark:
            found = None
            if session is not None:
                found = await session.looked_up(record.project["id"], record.mark)
            if session is not None and found is not None:
                record, left["key"] = await self._key_ended(session, record, found)
            elif record.key is not None:
                stored = await self._stored(list(record.fills.values()))
                if stored is not None and record.key in stored:
                    record, left["key"] = dataclasses.replace(record, committed=True), Cleanup.KEPT

        # The session, where not signed out: as its home holds it; its home gone, nothing is
        # left to reach it with.
        if record is None or not record.signed_out:
            if session is not None:
                left["session"] = await self._session_ended(session, left["key"], forget=forget)
            elif home.is_dir():
                left["session"] = Cleanup.UNKNOWN
            else:
                left["session"] = Cleanup.UNREADABLE
            if record is not None:
                record = dataclasses.replace(
                    record, signed_out=left["session"] is Cleanup.CONFIRMED
                )

        if forget:
            left = {
                item: state if state.settled else Cleanup.FORGOTTEN for item, state in left.items()
            }
        settled = all(state.settled for state in left.values())
        if settled:
            await asyncio.to_thread(self._records.remove, operation)
        elif record is not None:
            await self._noted(
                dataclasses.replace(record, cleanup={k: str(v) for k, v in left.items()})
            )
        states = {item: str(state) for item, state in left.items()}
        return {
            "operation": operation,
            "readable": True,
            "project": (record.project or {}).get("name") if record is not None else None,
            **states,
            "home": "removed" if settled else "kept",
        }

    async def _cleaned(self, forget: Sequence[str], progress: Progress) -> dict[str, Any]:
        progress.phase("cleaning")
        results = []
        for operation in self._records.listed():
            if operation not in self._live:
                results.append(await self._recovered(operation, operation in forget))
        return {"cleanups": results}

    """Signing in"""

    def _linked(self, live: Live, progress: Progress, link: str) -> None:
        """The page to approve the sign-in at, shown to the person who asked for it."""
        live.link = link
        progress.phase("signing_in")

    async def _existing(self, names: Sequence[str]) -> list[dict[str, Any]]:
        """What the Host holds for ``names`` now, as start reads them: where each comes from and
        whether it is stored, never a value. Read for the confirmation of what is replaced."""
        listing = await asyncio.to_thread(files.credentials, self._paths, self._environ)
        held = {item["name"]: item for item in listing["credentials"]}
        return [held.get(name, {"name": name, "source": None, "stored": False}) for name in names]

    async def _chosen(
        self, live: Live, method: SignInProvider, session: SignInSession, progress: Progress
    ) -> SignInProject:
        """Signed in, its projects listed, one chosen by the person who asked."""
        live.account = await session.sign_in(partial(self._linked, live, progress))
        live.link = None  # Used: a sign-in is approved once
        projects = await session.projects()
        if not projects:
            message = f"This {method.name} account has no project to use"
            raise ManagementError("no_projects", message)
        live.projects, live.existing = projects, await self._existing(list(live.fills.values()))
        progress.phase("choosing")
        try:
            return await asyncio.wait_for(asyncio.shield(live.chosen), self._choose_timeout)
        except TimeoutError:
            raise ManagementError("sign_in_expired", "No project was chosen in time") from None

    async def _saved(self, live: Live, record: SignInRecord, created: SignInMade) -> SignInRecord:
        """The values written to the credentials in one commit: the record as it stands then. A
        write that fails is checked against what the credentials hold: the key there, it was
        saved (its failure came after its commit); not there, it was not; the credentials not
        readable, whether it was is not known."""
        values = {variable: created.values[role] for role, variable in live.fills.items()}
        try:
            await to_its_end(files.update_credentials, self._paths, values, [])
        except (ManagementError, OSError):
            stored = await self._stored(list(live.fills.values()))
            if stored is None:
                message = "Whether the key was saved on this Host is not known"
                raise ManagementError("credentials_unknown", message) from None
            if created.key not in stored:
                message = "The key could not be saved on this Host"
                raise ManagementError("credentials_unsaved", message) from None
        return dataclasses.replace(record, committed=True)

    async def _ended(
        self,
        session: SignInSession | None,
        record: SignInRecord,
        created: SignInMade | None,
        left: dict[str, Cleanup],
    ) -> SignInRecord:
        """Whatever the end: its key settled, its session signed out, then its home and record
        removed, or kept with what is left. A step that fails is what is left."""
        try:
            return await self._ending(session, record, created, left)
        except Exception as error:
            # Its kind alone: what a step raised may carry what the CLI answered.
            kind = type(error).__name__
            logger.error("Sign-in cleanup failed id=%s error=%s", record.operation, kind)
            left["home"] = Cleanup.KEPT
            return record

    async def _ending(
        self,
        session: SignInSession | None,
        record: SignInRecord,
        created: SignInMade | None,
        left: dict[str, Cleanup],
    ) -> SignInRecord:
        # Its key, where its making or its saving is not known: its answer had, that key; else
        # looked for by its mark. None listed yet, or the list not read: not known, looked for
        # again as the Host starts or as asked.
        unsettled = left["key"] is Cleanup.UNKNOWN and not record.committed
        if unsettled and session is not None and record.project and record.mark:
            if created is not None:
                record, left["key"] = await self._key_ended(session, record, [created.key])
            elif found := await session.looked_up(record.project["id"], record.mark):
                record, left["key"] = await self._key_ended(session, record, found)

        if session is not None:
            left["session"] = await self._session_ended(session, left["key"])
            record = dataclasses.replace(record, signed_out=left["session"] is Cleanup.CONFIRMED)
        if all(state.settled for item, state in left.items() if item != "home"):
            await asyncio.to_thread(self._records.remove, record.operation)
            left["home"] = Cleanup.CONFIRMED
        else:
            left["home"] = Cleanup.KEPT
            await self._noted(
                dataclasses.replace(record, cleanup={k: str(v) for k, v in left.items()})
            )
        return record

    async def _signed_in(self, live: Live, progress: Progress) -> dict[str, Any]:
        """The sign-in's work, its recovery written first and its cleanup run to its end however
        it ends (``credentials.sign_in``): its result (or, failed or canceled, its error's) says
        what it kept and what it left."""
        operation = progress.operation.id
        method = (await self._methods())[live.method]
        record = SignInRecord(operation, live.method, dict(live.fills))
        left = {
            "key": Cleanup.NOT_NEEDED,
            "session": Cleanup.NOT_NEEDED,
            "home": Cleanup.NOT_NEEDED,
        }
        session: SignInSession | None = None
        created: SignInMade | None = None
        outcome: ManagementError | None = None
        project: SignInProject | None = None
        canceled = unknown = False
        try:
            progress.phase("preparing")
            try:
                await self._write(record)
                home = await asyncio.to_thread(self._records.make_home, operation)
            except OSError:
                message = "The Host cannot keep what this sign-in needs to clean up, so it did not sign in"
                raise ManagementError("recovery_unsaved", message) from None
            left["home"] = Cleanup.UNKNOWN
            session = await self._session(method, home)
            left["session"] = Cleanup.UNKNOWN
            project = await self._chosen(live, method, session, progress)

            # The project and the mark its key is described by, written before the key is asked
            # (not written, none is): from then on its making is not known until its answer says,
            # whatever ends the asking (a cancel, its CLI ended) meanwhile.
            progress.phase("creating")
            mark = f"AlphaAvatar Host · {operation}"
            record = dataclasses.replace(
                record, project={"id": project.id, "name": project.name}, mark=mark
            )
            try:
                await self._write(record)
            except OSError:
                message = "The Host cannot keep what finds the key it would make, so it made none"
                raise ManagementError("recovery_unsaved", message) from None
            left["key"] = Cleanup.UNKNOWN
            try:
                created = await session.create(project, mark)
            except SignInError:
                left["key"] = Cleanup.NOT_NEEDED  # Refused as the CLI words it itself: none made
                raise
            if created is None:
                raise _NotKnown
            record = dataclasses.replace(record, key=created.key)
            await self._noted(record)

            progress.phase("writing")
            record = await self._saved(live, record, created)
            left["key"] = Cleanup.KEPT
            await self._noted(record)
            created = None  # Kept: its secret is no longer held here
            progress.phase("signing_out")
        except _NotKnown:
            unknown = True
        except ManagementError as error:
            outcome = error
        except SignInError as error:
            outcome = ManagementError(error.code, error.message)
        except asyncio.CancelledError:
            canceled = True
        finally:
            live.link = None
            ended = asyncio.ensure_future(self._ended(session, record, created, left))
            while True:
                try:
                    record = await asyncio.shield(ended)
                    break
                except asyncio.CancelledError:
                    canceled = True
                    if ended.done():
                        record = ended.result()
                        break
            self._live.pop(operation, None)
            created = None

        # What it left, and the project it worked in where one was chosen, however it ended.
        cleanup = {item: str(state) for item, state in left.items()}
        chosen = record.project.get("name") if record.project else None
        result = {"cleanup": cleanup, "project": None if chosen is None else {"name": chosen}}
        if canceled:
            raise ManagementError("canceled", "Canceled", result=result)
        if unknown:
            message = (
                "A key was made but its secret was not received: it was deleted, nothing saved"
                if left["key"] is Cleanup.CONFIRMED
                else "Whether a key was made is not known: it is looked for again by its "
                "description, as the Host starts or as asked"
            )
            outcome = ManagementError("key_unknown", message)
        if outcome is not None and outcome.code == "credentials_unknown":
            # Its saving not known as it ended, then found as the credentials hold it: saved; or
            # confirmed unsaved and deleted: not saved.
            if record.committed:
                outcome = None
            elif left["key"] is Cleanup.CONFIRMED:
                outcome = ManagementError(
                    "credentials_unsaved", "The key could not be saved on this Host"
                )
        if outcome is not None:
            raise ManagementError(outcome.code, outcome.message, result=result)
        assert project is not None
        named = sorted(live.fills.values())
        return {
            "project": {"name": project.name, "url": project.url},
            "set": named,
            "cleanup": cleanup,
        }

    """Entry points"""

    async def methods(self, principal: Principal) -> dict[str, Any]:
        """The sign-ins this Host offers (whether each can run here) and those left behind with
        what each still leaves (``pending``), read off the event loop."""
        permit(principal, Action.CREDENTIALS_READ)
        offered = []
        for method in (await self._methods()).values():
            reason = method.unavailable()
            offered.append(
                {
                    "method": method.method,
                    "name": method.name,
                    "fills": dict(method.fills),
                    "key_kind": str(method.key_kind),
                    "version": method.version,
                    "available": reason is None,
                    "reason": reason,
                }
            )
        return {"methods": offered, "pending": await asyncio.to_thread(self._pending)}

    async def start(
        self, principal: Principal, method: str, *, request: OperationRequest | None
    ) -> Operation:
        """A sign-in by ``method``, filling the variables it says it fills, as an operation
        (``credentials.sign_in``) asked with a request ID: the same request again answers it.
        Refused where the method cannot run here (``sign_in_unavailable``), while another
        credential change runs, and before anything is done."""
        permit(principal, Action.CREDENTIALS_WRITE)
        if request is None:
            raise ManagementError("invalid_request", "A sign-in is asked with a request ID")
        if (known := self._operations.repeated(request)) is not None:
            return known
        chosen = (await self._methods()).get(method)
        if chosen is None:
            raise ManagementError("sign_in_unavailable", f"This Host has no sign-in {method!r}")
        if (reason := chosen.unavailable()) is not None:
            raise ManagementError("sign_in_unavailable", reason)
        fills = dict(chosen.fills)
        if len(set(fills.values())) != len(fills):
            raise ManagementError(
                "invalid_request", f"The sign-in {method!r} fills one variable twice"
            )
        files.check_credentials(dict.fromkeys(fills.values(), "-"), [])

        live = Live(self._caller(principal), method, fills)

        def started(operation: Operation) -> None:
            self._live[operation.id] = live

        target = {"method": method, "set": sorted(fills.values())}
        return await self._operations.start(
            KIND,
            partial(self._signed_in, live),
            target=target,
            request=request,
            check=self._one_change,
            started=started,
        )

    def _own(self, principal: Principal, operation_id: str) -> tuple[Operation, Live | None]:
        operation = self._operations.find(principal, operation_id)
        if operation.kind != KIND:
            raise ManagementError("not_found", "No such sign-in")
        if operation.request is None or operation.request.caller != self._caller(principal):
            raise ManagementError("forbidden", "A sign-in is read and chosen by who asked for it")
        return operation, None if operation.terminal else self._live.get(operation.id)

    def step(self, principal: Principal, operation_id: str) -> dict[str, Any]:
        """Where a sign-in stands, for the one who asked for it alone: the page to approve it at
        (while it waits for that), who signed in, the projects to choose from and what the
        credentials hold now (while it waits for the choice), and the project chosen. Nothing of
        it is written: once it ends, or the Host restarted, it says only its operation."""
        permit(principal, Action.CREDENTIALS_WRITE)
        operation, live = self._own(principal, operation_id)
        choosing = live is not None and operation.phase == "choosing"
        chosen = live.chosen.result().id if live is not None and live.chosen.done() else None
        return {
            "operation": operation.id,
            "phase": operation.phase,
            "link": live.link if live is not None and operation.phase == "signing_in" else None,
            "account": live.account.to_dict() if live is not None and live.account else None,
            "projects": [p.to_dict() for p in live.projects or []] if choosing else None,
            "existing": live.existing if choosing else None,
            "chosen": chosen,
        }

    def choose(self, principal: Principal, operation_id: str, project: str) -> dict[str, Any]:
        """The project the person chose, among those listed, once: the same again answers as
        before; another is refused (``sign_in_chosen``), as is a choice before the projects are
        listed or after the sign-in ended."""
        permit(principal, Action.CREDENTIALS_WRITE)
        operation, live = self._own(principal, operation_id)
        if live is None:
            raise ManagementError("operation_ended", "This sign-in has ended")
        if live.chosen.done():
            if live.chosen.result().id != project:
                raise ManagementError("sign_in_chosen", "Another project was chosen already")
            return self.step(principal, operation_id)
        if operation.phase != "choosing" or live.projects is None:
            raise ManagementError("sign_in_not_choosing", "This sign-in is not choosing a project")
        listed = next((item for item in live.projects if item.id == project), None)
        if listed is None:
            raise ManagementError("invalid_request", "Not one of the projects listed")
        live.chosen.set_result(listed)
        return self.step(principal, operation_id)

    async def clean_up(
        self, principal: Principal, forget: Sequence[str], *, request: OperationRequest | None
    ) -> Operation:
        """The sign-ins left behind cleaned up again (``credentials.sign_in_cleanup``), those in
        ``forget`` let go of what cannot be done, as the person decided."""
        permit(principal, Action.CREDENTIALS_WRITE)
        if (known := self._operations.repeated(request)) is not None:
            return known
        work = partial(self._cleaned, list(forget))
        return await self._operations.start(
            CLEANUP,
            work,
            target={"forget": sorted(forget)},
            request=request,
            cancellable=False,
            check=self._one_change,
        )

    async def load(self) -> None:
        """At the Host's start, after its operations: the sign-ins a stopped Host left behind
        cleaned up, as an operation of its own."""
        if not await asyncio.to_thread(self._records.listed):
            return
        try:
            await self._operations.start(
                CLEANUP, partial(self._cleaned, []), target={"forget": []}, cancellable=False
            )
        except ManagementError as error:
            logger.error("Cannot start the sign-in cleanup error=%s", error.code)
