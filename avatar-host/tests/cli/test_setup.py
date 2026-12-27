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
"""`alphaavatar setup`, asked or given an existing bundle: refused early, or enabled only after
installing; a new bundle's models and credentials asked of what is installed."""

from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import signal
import stat
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from unittest import mock

import pytest
import yaml
from setup_catalog import catalog_keys, catalog_modules, catalog_plugins

# Imported at collection: the persona plugin's OpenCV adjusts process variables (O-2).
import alphaavatar.plugins.persona.factory  # noqa: F401
from alphaavatar.agents.utils.env_utils import server_key
from alphaavatar.host.cli.app import main
from alphaavatar.host.tools.setup import environment

CREDENTIALS = {
    "OPENAI_API_KEY": "sk-fictional-0042",
    "TAVILY_API_KEY": "tvly-fictional-0042",  # DeepResearch's, on as the defaults have it.
    "LIVEKIT_URL": "wss://livekit.invalid",
    "LIVEKIT_API_KEY": "lk-fictional",
    "LIVEKIT_API_SECRET": "lk-fictional-secret",
}
CATALOG = "share/alphaavatar/catalog.json"
NEW = "Install, then choose the capabilities and models, and enable?"
# The extras for local inference, the second stage of an installation, as runners require them.
LOCAL = {
    "alpha-avatar-plugins-persona[face]",
    "alpha-avatar-plugins-persona[speaker]",
    "alpha-avatar-plugins-router[semantic]",
    "alpha-avatar-plugins-router[turn-taking]",
}


@pytest.fixture
def package(tmp_path: Path) -> environment.Installation:
    """An installed base whose catalog is a release's: what its setup-catalog group offers."""
    base = tmp_path / "prefix" / "versions" / "base-1"
    (base / "share" / "alphaavatar").mkdir(parents=True)
    keys = catalog_keys()
    names = sorted({key.split("[")[0] for key in keys})
    artifact = {"version": "1", "sha256": "0" * 64, "size": 1, "url": None}
    catalog = {
        "format": 1,
        "version": "1.0",
        "platform": "linux-x86_64",
        "base": [],
        "requirements": {key: [key.split("[")[0]] for key in keys},
        "plugins": catalog_plugins(keys),
        "modules": catalog_modules(),
        "distributions": {name: artifact | {"file": f"{name}.whl"} for name in names},
    }
    (base / CATALOG).write_text(json.dumps(catalog))
    # A release's: its own wheels come from its assets unless --artifacts says otherwise.
    manifest = {"id": "base-1", "release": "v1.0"}
    (base / "share/alphaavatar/manifest.json").write_text(json.dumps(manifest))
    return environment.Installation(base.parent.parent, base)


@pytest.fixture(autouse=True)
def described() -> Iterator[None]:
    """What the installed packages say of a bundle, asked here: this checkout holds them. The
    new environment's own interpreter answering is test_describe's."""
    from alphaavatar.host.tools.setup.describe import describe

    with mock.patch.object(
        environment,
        "describe_bundle",
        lambda environment, request, env: json.loads(json.dumps(describe(request))),
    ):
        yield


def installed(installation, plan, sources, *, check, enable, describe=None, **kwargs):
    """An installation that succeeds: its parts describe the bundle, giving the whole plan,
    which is checked, as the new environment is, then enabled."""
    if describe is not None:
        plan = describe(installation.environment(plan), plan)
    target = installation.environment(plan)
    check(target)
    enable()
    return target


@contextlib.contextmanager
def setting_up(
    package: environment.Installation,
    *,
    terminal: bool,
    environ: dict[str, str] | None = None,
    install: Any = installed,
) -> Iterator[None]:
    with (
        mock.patch.object(environment.Installation, "running", return_value=package),
        mock.patch.object(environment, "install", install),
        mock.patch.object(environment, "check_environment", lambda *args: 3),
        mock.patch("sys.stdin.isatty", return_value=terminal),
        mock.patch.dict(os.environ, CREDENTIALS if environ is None else environ),
    ):
        yield


def init(package: environment.Installation, name: str) -> None:
    """``config init`` in the package: its parts as its setup offers them."""
    with mock.patch.object(environment.Installation, "running", return_value=package):
        assert main(["config", "init", name, "--avatar-id", name]) == 0


def create(package: environment.Installation, name: str, **kwargs: Any) -> None:
    """A bundle as ``config init`` makes it in the package, with ``kwargs`` for its files."""
    from alphaavatar.host.configs import application_paths
    from alphaavatar.host.configs.template import create_bundle
    from alphaavatar.host.tools.setup.choices import choices, given

    plugins = json.loads((package.base / CATALOG).read_text())["plugins"]
    chosen = given({choice.location: choice.default for choice in choices(plugins)})
    create_bundle(application_paths(), name, avatar_id=name, given=chosen, **kwargs)


def home_files() -> list[str]:
    home = Path.home() / ".local/share/alphaavatar"
    return sorted(str(p.relative_to(home)) for p in home.rglob("*")) if home.exists() else []


def profile(name: str, section: str) -> Path:
    home = Path.home() / ".local/share/alphaavatar/configs/profiles"
    return next(home.glob(f"{name}/**/{section}/main.yaml"))


def edit(path: Path, *keys: str, value: object) -> None:
    body = yaml.safe_load(path.read_text())
    target = body
    for key in keys[:-1]:
        target = target.setdefault(key, {})
    target[keys[-1]] = value
    path.write_text(yaml.safe_dump(body))


class Person:
    """A person at the terminal: each question answered by what it asks, the first rule whose
    text the prompt holds taken once, in order; any other answered with Enter, its default.
    Each prompt is kept, and shown as input() shows it."""

    def __init__(self, *rules: tuple[str, str | type[BaseException]]) -> None:
        self.rules = list(rules)
        self.prompts: list[str] = []

    def __call__(self, prompt: str = "") -> str:
        self.prompts.append(prompt)
        sys.stdout.write(prompt)
        for index, (asked, answer) in enumerate(self.rules):
            if asked in prompt:
                del self.rules[index]
                if isinstance(answer, type):
                    raise answer
                return answer
        return ""

    def asked(self, text: str) -> list[str]:
        return [prompt for prompt in self.prompts if text in prompt]

    @contextlib.contextmanager
    def answering(self) -> Iterator[Person]:
        # Wide: each question is one prompt, as the rules read them, never wrapped.
        with (
            mock.patch("builtins.input", self),
            mock.patch("getpass.getpass", self),
            mock.patch.dict(os.environ, {"COLUMNS": "1000"}),
        ):
            yield self


TYPED = (
    ("OPENAI_API_KEY, for", "sk-new"),
    ("TAVILY_API_KEY, for", "tvly-new"),
    ("LIVEKIT_URL, for", "wss://livekit.invalid"),
    ("LIVEKIT_API_KEY, for", "lk-key"),
    ("LIVEKIT_API_SECRET, for", "lk-secret"),
)


def test_setup_needs_a_package_and_a_terminal_or_a_bundle(capsys: pytest.CaptureFixture) -> None:
    assert main(["setup", "reference"]) == 1  # A checkout is no package.
    assert "setup installs into an AlphaAvatar package" in capsys.readouterr().err
    with mock.patch("sys.stdin.isatty", return_value=False):
        assert main(["setup"]) == 1
    assert "`alphaavatar setup <bundle>`" in capsys.readouterr().err
    with pytest.raises(SystemExit):
        main(["setup", "reference", "--name", "other"])  # Names belong to a new bundle.
    assert home_files() == []


def _voice(package: environment.Installation, old: str, new: str) -> tuple[str, Path, int]:
    """Bundle reference's voice profile, ``old`` replaced with ``new``: the file, relative to
    the home and its path, and the line ``old`` ends on."""
    file = "configs/profiles/reference/plugins/foundation/voice/main.yaml"
    path = Path.home() / ".local/share/alphaavatar" / file
    text = path.read_text()
    assert text.count(old) == 1
    path.write_text(text.replace(old, new))
    return file, path, text[: text.index(old) + len(old)].count("\n") + 1


def test_a_plan_leaves_out_each_setting_this_version_does_not_have(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """As an upgrade's target plans: a setting the schema does not have decides nothing this
    version installs, so the plan is the one without it, and names it; the file is as written.
    Setting up refuses it, as every other command does."""
    nothing = mock.Mock(side_effect=AssertionError("nothing installs"))
    with setting_up(package, terminal=False, environ={}, install=nothing):
        init(package, "reference")
        capsys.readouterr()
        assert main(["setup", "reference", "--plan"]) == 0
        planned = json.loads(capsys.readouterr().out)
        assert planned["left_out"] == []

        file, path, _ = _voice(package, "stt:\n", "stt:\n  model: retired\n")
        written = path.read_bytes()
        capsys.readouterr()
        assert main(["setup", "reference", "--plan"]) == 0
        found = json.loads(capsys.readouterr().out)
        assert found["left_out"] == ["voice.stt.model"]
        assert found["requirements"] == planned["requirements"] and found["id"] == planned["id"]
        assert path.read_bytes() == written

        assert main(["setup", "reference"]) == 2
        assert "voice.stt.model" in capsys.readouterr().err


@pytest.mark.parametrize("fault", ["value", "selection"])
def test_a_plan_refused_for_the_configuration_names_where_it_is_written(
    package: environment.Installation, capsys: pytest.CaptureFixture, fault: str
) -> None:
    """As an upgrade's target reads it: a value it refuses of a setting it has, or a part this
    release's setup installs nothing for, leaves what to install unknown, and refuses the plan
    as the configuration's, each at the file and line it is written in, with the settings this
    version does not have named too; the files stay as they were."""
    nothing = mock.Mock(side_effect=AssertionError("nothing installs"))
    with setting_up(package, terminal=False, environ={}, install=nothing):
        home = Path.home() / ".local/share/alphaavatar"
        init(package, "reference")
        if fault == "value":
            old, new, key = "plugin: openai_segment", "plugin: [openai_segment]", "stt.plugin"
            file, path, line = _voice(package, old, new)
            text = path.read_text()  # A setting it does not have beside: named too.
            path.write_text(text.replace("stt:\n", "stt:\n  model: retired\n"))
            section, line, others = "voice", line + 1, ["voice.stt.model"]
        else:
            file = "configs/profiles/reference/plugins/perception/character/main.yaml"
            path = home / file
            text = path.read_text()
            old, key = "plugin: null", "plugin"
            path.write_text(text.replace(old, "plugin: airi"))
            line = text[: text.index(old) + len(old)].count("\n") + 1
            section, others = "character", []
        before = {p: p.read_bytes() for p in home.rglob("*") if p.is_file()}
        capsys.readouterr()

        assert main(["setup", "reference", "--plan"]) in (1, 2)
        error = json.loads(capsys.readouterr().out)["error"]
        assert error["configuration"] is True
        located = {o["location"]: o for o in error["origins"]}
        found = located[f"{section}.{key}"]
        assert (found["file"], found["key"], found["line"]) == (file, key, line)
        assert (found["reference"], found["bundles"]) == (f"profiles.{section}", ["reference"])
        assert [name for name in others if name in located] == others
        assert {p: p.read_bytes() for p in home.rglob("*") if p.is_file()} == before


@pytest.mark.parametrize(
    ("text", "problem"),
    [
        ("stt: [\n", "is not valid YAML"),
        ("stt: {}\ninvalid_date: 2026-13-01\n", "has a value its YAML type cannot hold"),
        ("stt: {}\nold_number: !!int test-placeholder\n", "has a value its YAML type cannot hold"),
        ("stt: {}\nname: test-placeholder\x0b\n", "is not valid YAML"),
    ],
    ids=["not-yaml", "not-a-date", "not-an-int", "a-vertical-tab"],
)
@pytest.mark.parametrize("where", ["bundle", "profile"])
def test_a_plan_refused_for_a_file_that_is_not_yaml_names_the_file(
    package: environment.Installation,
    capsys: pytest.CaptureFixture,
    where: str,
    text: str,
    problem: str,
) -> None:
    """As an upgrade's target reads the default bundle: a file of it that is not YAML, or holds
    a value its YAML type cannot, the bundle's own or a profile it places, leaves what to
    install unknown; the plan is refused as the configuration's, the file named with the line
    the parser stopped at."""
    nothing = mock.Mock(side_effect=AssertionError("nothing installs"))
    with setting_up(package, terminal=False, environ={}, install=nothing):
        init(package, "reference")
        file = (
            "configs/bundles/reference.yaml"
            if where == "bundle"
            else "configs/profiles/reference/plugins/foundation/voice/main.yaml"
        )
        path = Path.home() / ".local/share/alphaavatar" / file
        path.write_text(text)
        capsys.readouterr()

        assert main(["setup", "reference", "--plan"]) in (1, 2)
        error = json.loads(capsys.readouterr().out)["error"]
        assert error["configuration"] is True
        (found,) = error["origins"]
        assert (found["file"], found["line"], found["problem"]) == (file, 2, problem)


def test_an_existing_bundle_is_planned_from_its_settings_and_refused_what_none_installs(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    nothing = mock.Mock(side_effect=AssertionError("nothing installs"))
    with setting_up(package, terminal=False, environ={}, install=nothing):
        assert main(["setup", "reference", "--plan"]) == 2
        refused = capsys.readouterr()
        assert "Bundle 'reference' does not exist" in refused.err
        # stdout stays JSON, why included, as upgrade reads the target's plan.
        assert "Bundle 'reference' does not exist" in json.loads(refused.out)["error"]["diagnostic"]
        init(package, "reference")
        capsys.readouterr()
        # The plan alone changes nothing, needs no credential, and is the same plan each time.
        assert main(["setup", "reference", "--plan"]) == 0
        first = capsys.readouterr()
        assert main(["setup", "reference", "--plan"]) == 0
        assert json.loads(capsys.readouterr().out) == json.loads(first.out)
        # The parts alone, whatever the switches: the packages for local inference follow from the
        # capabilities once the parts are installed, and are bounded beforehand.
        planned = json.loads(first.out)
        assert not LOCAL & set(planned["requirements"])
        assert planned["local_inference_up_to_bytes"] >= 0
        assert "01  Parts          Bundle reference · as its settings choose them\n" in first.err
        before = home_files()
        # A selection this release's setup has nothing for: refused before anything installs.
        edit(profile("reference", "character"), "plugin", value="airi")
        assert main(["setup", "reference"]) == 1
        refused = capsys.readouterr().err
        assert (
            "This release's setup installs nothing for: character.plugin: character 'airi'"
            in refused
        )
    assert home_files() == before and not (package.prefix / "envs").exists()


@pytest.mark.parametrize(
    ("given", "why"),
    [
        ({}, "LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are required"),
        (
            {"LIVEKIT_URL": "wss://lk.invalid"},
            "LIVEKIT_API_KEY and LIVEKIT_API_SECRET are required",
        ),
        (
            {**CREDENTIALS, "LIVEKIT_URL": "ws://lk.invalid"},
            "Remote LiveKit connections require TLS",
        ),
        # Credentials typed into the URL: as userinfo, as host and port (the parser quotes a
        # port it cannot read), in IPv6 brackets (it quotes what they hold).
        (
            {**CREDENTIALS, "LIVEKIT_URL": "wss://lk-fictional:lk-fictional-secret@lk.invalid"},
            "LiveKit URL must not contain credentials",
        ),
        ({**CREDENTIALS, "LIVEKIT_URL": "wss://lk-fictional:lk-fictional-secret"}, "not valid"),
        ({**CREDENTIALS, "LIVEKIT_URL": "wss://[lk-fictional-secret]:7880"}, "not valid"),
    ],
    ids=["none", "no key", "no TLS", "userinfo", "port", "IPv6"],
)
def test_an_existing_bundle_is_refused_before_installing_without_its_session_credentials(
    package: environment.Installation,
    capsys: pytest.CaptureFixture,
    caplog: pytest.LogCaptureFixture,
    given: dict,
    why: str,
) -> None:
    init(package, "reference")
    capsys.readouterr()
    before = home_files()
    environ = {k: v for k, v in os.environ.items() if not k.startswith("LIVEKIT_")} | given
    caplog.set_level(logging.DEBUG)
    install = mock.Mock()
    with (
        setting_up(package, terminal=False, environ={}, install=install),
        mock.patch.dict(os.environ, environ, clear=True),
    ):
        assert main(["setup", "reference", "--artifacts", "/ci/run"]) == 1
    output = capsys.readouterr()
    assert not install.called and home_files() == before  # Nothing installed nor enabled.
    assert "The session transport (livekit) cannot start: " in output.err and why in output.err
    # Named, never shown: not on either stream, not in a log record.
    assert "lk-fictional" not in output.err + output.out + caplog.text


@pytest.mark.parametrize(
    "setting", ["api_secret", "connect_timeout"], ids=["unknown key", "wrong type"]
)
def test_a_session_setting_the_transport_refuses_is_named_never_shown(
    package: environment.Installation,
    capsys: pytest.CaptureFixture,
    caplog: pytest.LogCaptureFixture,
    setting: str,
) -> None:
    # A secret written into the bundle's transport settings, where no credential belongs, or
    # as a value of the wrong type: the validator quotes either; setup names the field only.
    init(package, "reference")
    edit(profile("reference", "host"), "rtc", "init_config", setting, value="TEST_CONFIG_SECRET")
    capsys.readouterr()
    before = home_files()
    caplog.set_level(logging.DEBUG)
    install = mock.Mock()
    with setting_up(package, terminal=False, install=install):
        assert main(["setup", "reference", "--artifacts", "/ci/run"]) == 1
    output = capsys.readouterr()
    assert not install.called and home_files() == before  # Nothing installed nor enabled.
    assert "The session transport (livekit) cannot start: " in output.err
    assert f"host.rtc.init_config.{setting}" in output.err
    assert "TEST_CONFIG_SECRET" not in output.err + output.out + caplog.text


def test_an_existing_bundle_with_a_blank_stt_model_is_refused_before_anything_is_enabled(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """Refused at the field as config check, Doctor and start refuse it (O-10): once the parts
    are installed, as the STT implementation's own settings read it, before the whole plan."""
    init(package, "reference")
    edit(profile("reference", "voice"), "stt", "init_config", "model", value=" ")
    capsys.readouterr()
    before, reached = home_files(), []

    def parts_only(installation, plan, sources, *, describe, **kwargs):
        reached.append("parts")
        describe(installation.environment(plan), plan)
        reached.append("whole")

    with setting_up(package, terminal=False, install=parts_only):
        assert main(["setup", "reference", "--artifacts", "/ci/run"]) == 2
    output = capsys.readouterr()
    assert reached == ["parts"] and home_files() == before  # Nothing enabled.
    assert "Setup failed; nothing was enabled" in output.err
    assert "fields: voice.stt.init_config.model" in output.err


def test_typed_session_credentials_are_checked_before_anything_is_stored_or_enabled(
    package: environment.Installation,
    capsys: pytest.CaptureFixture,
    caplog: pytest.LogCaptureFixture,
) -> None:
    # The key and secret typed as the URL, as a host and a port: the values that take
    # effect, typed over what the environment holds, are the ones checked.
    person = Person(
        ("Bundle name", "second"),
        (NEW, "y"),
        ("OPENAI_API_KEY, for", "sk-new"),
        ("LIVEKIT_URL, for", "wss://lk-key:lk-fictional-secret"),
        ("LIVEKIT_API_KEY, for", "lk-key"),
        ("LIVEKIT_API_SECRET, for", "lk-fictional-secret"),
    )
    caplog.set_level(logging.DEBUG)
    with setting_up(package, terminal=True), person.answering():
        assert main(["setup"]) == 1
    assert person.rules == []
    output = capsys.readouterr()
    assert "The session transport (livekit) cannot start: LiveKit URL is not valid" in output.err
    assert "as typed or in the environment" in output.err
    assert "lk-fictional-secret" not in output.err + output.out + caplog.text
    assert "Store " not in output.out  # Refused before the question to store them.
    assert home_files() == []  # Nothing stored, nothing written.


def test_an_existing_bundle_is_enabled_only_by_a_successful_install_with_what_its_parts_read(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    init(package, "earlier")
    init(package, "reference")
    capsys.readouterr()
    # Edited as a person edits it: setup installs for it as it is, never resetting it.
    edit(profile("reference", "voice"), "tts", "init_config", "speed", value=1.3)
    before = home_files()
    home = Path.home() / ".local/share/alphaavatar"
    configs = {p: p.read_bytes() for p in (home / "configs").rglob("*") if p.is_file()}

    def default() -> str:
        return yaml.safe_load((home / "settings/settings.yaml").read_text())["default_bundle"]

    def failed(*args, check, enable, **kwargs):
        raise environment.SetupError("the environment fails its check")

    def from_ci(installation, plan, sources, **kwargs):
        assert sources == environment.Sources("/ci/run", "v1.0")
        return installed(installation, plan, sources, **kwargs)

    with setting_up(package, terminal=False, install=failed):
        assert main(["setup", "reference", "--artifacts", "/ci/run"]) == 1
    output = capsys.readouterr()
    assert "nothing was enabled" in output.err
    assert "Bundle enabled" not in output.out  # Said only once checked and enabled.
    assert (home_files(), default()) == (before, "earlier")

    # A credential its installed parts read, missing: refused once installed, named.
    without = {k: v for k, v in CREDENTIALS.items() if k != "TAVILY_API_KEY"}
    with (
        setting_up(package, terminal=False, environ=without, install=from_ci),
        mock.patch.dict(os.environ),
    ):
        os.environ.pop("TAVILY_API_KEY", None)
        assert main(["setup", "reference", "--artifacts", "/ci/run"]) == 1
    assert "Missing credentials: TAVILY_API_KEY" in capsys.readouterr().err
    assert (home_files(), default()) == (before, "earlier")

    with setting_up(package, terminal=False, install=from_ci):  # As CI exports them.
        assert main(["setup", "reference", "--artifacts", "/ci/run"]) == 0
    assert default() == "reference"  # Enabled: the default now.
    assert {p: p.read_bytes() for p in (home / "configs").rglob("*") if p.is_file()} == configs
    # The environment's credentials stay there: nothing stores them.
    assert "credentials" not in yaml.safe_load((home / "settings/settings.yaml").read_text())
    assert not [path.name for path in (home / "settings").iterdir() if "credentials" in path.name]
    shown = capsys.readouterr().out.splitlines()
    # Its capabilities and models shown as its settings choose them, as the installed
    # packages read them.
    assert any(
        line.startswith("03  Capabilities   As the bundle's settings choose them · local inference")
        for line in shown
    )
    assert "04  Models         As the bundle's settings choose them" in shown
    assert "    loop.init_config.model: OpenAI gpt-5.6-luna" in shown
    assert "05  Credentials    From the environment, .env or those stored" in shown
    assert "06  Validate       PASS · 3 runners" in shown
    assert shown[-4:] == ["", "Next", "  alphaavatar doctor reference", ""]


def test_the_plan_alone_goes_to_stdout_even_when_setup_asks(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    # The name, then Enter: each part's default. Asked on stderr, the prompt is shown there
    # before input() reads: answered in order.
    queue = ["remote"]

    def typed(prompt: str = "") -> str:
        sys.stdout.write(prompt)  # As input() shows its prompt.
        return queue.pop(0) if queue else ""

    with setting_up(package, terminal=True, environ={}), mock.patch("builtins.input", typed):
        assert main(["setup", "--plan"]) == 0
    output = capsys.readouterr()
    planned = json.loads(output.out)["requirements"]
    # The parts the catalog offers at their defaults, the tools among them.
    assert {"alpha-avatar-plugins-memory", "alpha-avatar-plugins-rag"} <= set(planned)
    # The step and its questions went to stderr: stdout is the plan for a tool to read.
    assert "Each part starts from its default" in output.err
    assert "Speech recognition [" in output.err
    assert "01  Parts          Bundle remote · " in output.err
    assert queue == [] and "plugin [" not in output.out
    assert home_files() == []


def test_a_plan_declined_installs_and_enables_nothing(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    nothing = mock.Mock(side_effect=AssertionError("nothing installs"))
    person = Person(("Bundle name", "remote"), (NEW, "n"))
    with setting_up(package, terminal=True, install=nothing), person.answering():
        assert main(["setup"]) == 1
    output = capsys.readouterr()
    # The plan and what it downloads were shown before the question; then nothing changed.
    assert re.search(r"\n      Packages +\d+, then up to \d+ for local inference\n", output.out)
    assert re.search(
        r"\n      Download +0 MB, then up to 0 MB of packages for the local", output.out
    )
    # Model weights are no package of either stage: never counted as downloaded here.
    assert re.search(r"\n      Model weights +Not included: each runner fetches", output.out)
    assert person.rules == []
    assert output.err == "WARN  Cancelled; nothing was enabled\n\n"
    assert home_files() == []


@pytest.mark.parametrize(
    ("question", "stop", "code", "said"),
    [
        ("Bundle name [avatar]", KeyboardInterrupt, 130, "Interrupted"),
        ("Model for loop.init_config.model", EOFError, 1, "The input ended"),
        ("LIVEKIT_URL, for", KeyboardInterrupt, 130, "Interrupted"),
        ("OPENAI_API_KEY, for", KeyboardInterrupt, 130, "Interrupted"),  # Not shown as typed.
    ],
    ids=["a-name", "a-model-once-installed", "a-credential", "a-secret"],
)
def test_ctrl_c_or_the_input_ending_at_a_question_enables_nothing_and_says_so(
    package: environment.Installation,
    capsys: pytest.CaptureFixture,
    question: str,
    stop: type[BaseException],
    code: int,
    said: str,
) -> None:
    person = Person((question, stop))  # Each other part at its default.
    with setting_up(package, terminal=True, environ={}), person.answering():
        assert main(["setup"]) == code
    output = capsys.readouterr()
    assert output.err == f"WARN  {said}; nothing was enabled\n\n"
    # The question's line ends, then a blank line: the outcome stands apart from the steps.
    assert output.out.endswith(f"{person.prompts[-1]}\n\n") and person.rules == []
    assert question in person.prompts[-1]
    assert home_files() == []


def test_asked_credentials_are_stored_on_a_yes_and_a_stored_one_replaced_only_on_another(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    from alphaavatar.host.configs import application_paths
    from alphaavatar.host.configs.credentials.sources import credentials_path

    paths = application_paths()
    earlier = {"OPENAI_API_KEY": "sk-earlier"}
    create(package, "first", make_default=True, credentials=earlier)
    person = Person(
        ("Bundle name", "second"),
        (NEW, "y"),
        *TYPED,
        ("Store ", "y"),
        ("OPENAI_API_KEY is stored already", "n"),
    )
    with setting_up(package, terminal=True, environ={}), person.answering():
        assert main(["setup"]) == 0
    assert person.rules == []
    output = capsys.readouterr().out
    stored = credentials_path(paths).read_text()
    # The earlier bundle's key stays; what was new is stored, readable only by the person.
    assert 'OPENAI_API_KEY="sk-earlier"' in stored and "sk-new" not in stored
    assert 'LIVEKIT_API_SECRET="lk-secret"' in stored
    assert stat.S_IMODE(credentials_path(paths).stat().st_mode) == 0o600
    assert "OPENAI_API_KEY stays as stored" in output and "sk-new" not in output


def test_each_part_is_asked_its_provider_then_its_model_and_each_key_once(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """Parts chosen, then, once installed, each model their settings choose, from the providers
    each task's backend serves; then each credential the choice reads, once, with every part
    reading it. Without a terminal to redraw, each list is numbered: answered by text."""
    from alphaavatar.host.configs import load_application, select_configuration

    speech = "https://speech.invalid/v1"
    person = Person(
        ("Bundle name", "mixed"),
        ("Speech recognition", "realtime"),
        ("Speech synthesis", "voiceai"),
        (NEW, "y"),
        ("Provider for memory.conversation_delta", "anthropic"),
        ("Model for memory.conversation_delta", "sonnet"),  # One of Anthropic's listed.
        ("Provider for memory.tool_delta", "as for memory"),
        ("Provider for persona.profile_delta", "openrouter"),
        ("Model for persona.profile_delta", "openai/gpt-4.1-mini"),
        ("Provider for memory.vdb_config.embedding", "google"),
        # Another than those listed, typed.
        ("Model for memory.vdb_config.embedding", "another"),
        ("Model for memory.vdb_config.embedding", "text-embedding-004"),
        ("Provider for persona.vdb_config.embedding", "as for"),
        ("voice.stt.init_config.model", "gpt-realtime-whisper"),
        # Speech in from a server of one's own: one on another machine needs https.
        ("voice.stt.init_config.base_url", "y"),
        ("Server URL for voice.stt.init_config.base_url", "http://speech.invalid/v1"),
        ("Server URL for voice.stt.init_config.base_url", speech),
        ("voice.tts.init_config.model", "voiceai-tts-v1-latest"),
        ("ANTHROPIC_API_KEY, for", "ant-fictional"),
        ("OPENROUTER_API_KEY, for", "or-fictional"),
        ("GOOGLE_API_KEY, for", "google-fictional"),
        ("VOICEAI_API_KEY, for", "vai-fictional"),
        (server_key(speech), "speech-fictional"),
        ("Store ", "n"),
    )
    with setting_up(package, terminal=True), person.answering():
        assert main(["setup"]) == 0
    out = capsys.readouterr().out
    assert person.rules == []
    # Each provider's models listed: the one chosen already first, else the provider's first.
    assert person.asked("Model for loop.init_config.model [1]: ") != []
    assert "1  gpt-5.6-luna  (default)" in out
    assert person.asked("Model for memory.conversation_delta [1]: ") != []
    # Voice.ai's own, OpenAI's not offered.
    assert person.asked("voice.tts.init_config.model [1]: ") != []
    # A part selected but idle, as its settings say why: MCP with no server.
    assert "default · no server yet: add one in its settings" in out
    # Voice.ai's voice is one's own ID, none listed: Enter leaves it unset.
    assert person.asked("voice.tts.init_config.voice_id (Enter: none): ") != []
    assert "An https:// URL for a server on another machine" in out
    # Each key once, naming every part that reads it.
    keys = [p.split(",")[0].strip() for p in person.prompts if "_KEY" in p and ", for" in p]
    assert sorted(keys) == sorted(set(keys))
    anthropic = person.asked("ANTHROPIC_API_KEY, for")[0]
    assert "memory.conversation_delta" in anthropic and "memory.tool_delta" in anthropic
    assert "fictional" not in out
    # The bundle runs as answered.
    avatar = load_application(select_configuration("mixed")).avatar
    tasks = {
        part: avatar.memory.init_config[part]["provider"]["gateway"]["tasks"]
        for part in ("conversation", "tool")
    }
    assert tasks["conversation"]["memory.conversation_delta"]["provider"] == "anthropic"
    assert tasks["tool"]["memory.tool_delta"]["model"] == "claude-sonnet-5-5"
    profiler = avatar.persona.init_config["profiler"]["provider"]["gateway"]["tasks"]
    assert profiler["persona.profile_delta"]["provider"] == "openrouter"
    for section in (avatar.memory, avatar.persona):
        assert (section.vdb_config.embedding.provider, section.vdb_config.embedding.model) == (
            "google",
            "text-embedding-004",
        )
    stt, settings = avatar.voice.stt, avatar.voice.stt.init_config
    assert (stt.plugin, settings["model"], settings["base_url"]) == (
        "openai_realtime",
        "gpt-realtime-whisper",
        speech,
    )
    assert settings["api_key_env"] == server_key(speech)
    tts, settings = avatar.voice.tts, avatar.voice.tts.init_config
    assert (tts.plugin, settings["voice_id"]) == ("voiceai", None)
    assert not {"speaker", "speed", "instructions"} & settings.keys()  # Voice.ai takes none.


def test_a_capability_switched_off_asks_for_no_model_and_no_key_of_its_own(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """Listed as the installed packages' schemas have them, with the models and keys each uses;
    switched off by name, ENV memory and tool memory ask for no model, and Google's key, read
    only for ENV memory, is no longer listed. The bundle is written with both off."""
    from alphaavatar.host.configs import load_application, select_configuration

    person = Person(("Bundle name", "quiet"), (NEW, "y"), ("Switch which", "environment tool"))
    with setting_up(package, terminal=True), person.answering():
        assert main(["setup"]) == 0
    out = capsys.readouterr().out
    assert person.rules == []
    listed = out[out.index("03  Capabilities") : out.index("03  Capabilities   ")]
    assert "model memory.env_delta: google gemini-2.5-flash · key GOOGLE_API_KEY if set" in listed
    assert "on   People recognized by their face" in listed  # As its schema has it.
    assert "off  Memories drawn from the session's audio and video" in listed  # Switched.
    assert "03  Capabilities   5 on · 2 off" in out
    assert person.asked("memory.env_delta") == [] and person.asked("memory.tool_delta") == []
    assert "GOOGLE_API_KEY" not in out[out.index("05  Credentials") :]
    memory = load_application(select_configuration("quiet")).avatar.memory.init_config
    assert (memory["environment"]["enabled"], memory["tool"]["enabled"]) == (False, False)


def test_a_key_stored_for_one_server_of_ones_own_serves_no_other(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    from alphaavatar.host.configs import application_paths, load_application, select_configuration
    from alphaavatar.host.configs.credentials.sources import stored_credentials

    a, b = "http://a.invalid:8000/v1", "http://b.invalid:8000/v1"
    prompts: list[str] = []

    def setup(name: str, server: str, key: str, *, store: str | None) -> int:
        # No voice; the loop's model from `server`, taken for memory and persona; the
        # embeddings from it too; then the server's key (Enter keeps the others).
        # RAG reads OpenAI's own key, whatever the tasks' servers: off, the servers' alone.
        person = Person(
            ("Voice activity detection", "off"),
            ("Speech recognition", "off"),
            ("Speech synthesis", "off"),
            ("RAG", "off"),
            ("Bundle name", name),
            (NEW, "y"),
            ("Provider for loop.init_config.model", "server"),
            ("Server URL for loop.init_config.model", server),
            ("Model for loop.init_config.model", "chat"),
            ("Provider for memory.conversation_delta", "as for"),
            ("Provider for memory.tool_delta", "as for"),
            ("Provider for persona.profile_delta", "as for loop"),
            ("Provider for memory.vdb_config.embedding", "server"),
            ("Model for memory.vdb_config.embedding", "embed"),
            ("Provider for persona.vdb_config.embedding", "as for"),
            (server_key(server), key),
            *((("Store ", store),) if store is not None else ()),
        )
        others = {k: v for k, v in CREDENTIALS.items() if k != "OPENAI_API_KEY"}
        with (
            setting_up(package, terminal=True, environ=others),
            mock.patch.dict(os.environ),
            person.answering(),
        ):
            os.environ.pop("OPENAI_API_KEY", None)
            code = main(["setup"])
        prompts.extend(person.prompts)
        assert person.rules == []
        # The embeddings' server question offered the server typed before; no speech asked,
        # and nothing goes to OpenAI, so its key is never asked.
        assert person.asked(f"Server URL for memory.vdb_config.embedding [{server}]: ") != []
        assert person.asked("voice.") == []
        assert person.asked("OPENAI_API_KEY") == []
        # ENV memory's Google key, read only if set (its models take other credentials too):
        # listed, never asked.
        assert person.asked("GOOGLE_API_KEY") == []
        return code

    def asked(server: str) -> str:
        return next(p for p in reversed(prompts) if p.strip().startswith(server_key(server)))

    paths = application_paths()
    assert setup("first", a, "key-a", store="y") == 0
    # Another server's key is not this one's, nor is a blank set for it: Enter keeps nothing,
    # and the key is missing.
    with mock.patch.dict(os.environ, {server_key(b): " \t"}):
        assert setup("second", b, "", store=None) == 1
    assert "Enter keeps" not in asked(b)
    assert f"Missing credentials: {server_key(b)}" in capsys.readouterr().err
    assert stored_credentials(paths)[server_key(a)] == "key-a"
    # Blank in the environment but in the .env file start reads, the bundle's key is set.
    dotenv = Path("b.env")
    dotenv.write_text(f"{server_key(b)}=key-b-file\n")
    with mock.patch.dict(os.environ, {server_key(b): " \t", "ENV_FILE": str(dotenv.resolve())}):
        assert setup("from-file", b, "", store="n") == 0  # Not stored; enabled.
    assert "Enter keeps it" in asked(b) and server_key(b) not in stored_credentials(paths)
    # Storing the other server's key leaves the first server's, which the first bundle reads.
    assert setup("third", b, "key-b", store="y") == 0
    stored = stored_credentials(paths)
    assert (stored[server_key(a)], stored[server_key(b)]) == ("key-a", "key-b")
    first = load_application(select_configuration("first")).avatar.loop.init_config["model"]
    assert first["extra"] == {"base_url": a, "api_key_env": server_key(a)}
    # The same server again: its stored key serves it, kept with Enter.
    assert setup("fourth", a, "", store=None) == 0
    assert "Enter keeps it" in asked(a)
    assert stored_credentials(paths)[server_key(a)] == "key-a"


def test_a_new_bundle_keeps_what_the_current_environment_holds(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    def plan(name: str) -> list[str]:
        assert main(["setup", name, "--plan"]) == 0
        return json.loads(capsys.readouterr().out)["requirements"]

    init(package, "parts")
    capsys.readouterr()
    with setting_up(package, terminal=False):
        parts = plan("parts")
        current = package.prefix / "envs" / "installed"
        (current / environment.PLAN_FILE).parent.mkdir(parents=True)
        os.symlink("envs/installed", package.prefix / "current")
        # The current environment holds face recognition's model, which this bundle's parts
        # alone would not install: it stays.
        face = "alpha-avatar-plugins-persona[face]"
        installed_plan = {"base": "base-1", "requirements": sorted([*parts, face])}
        (current / environment.PLAN_FILE).write_text(json.dumps(installed_plan))
        assert plan("parts") == sorted([*parts, face])
        # An environment over another base is not this version's to keep.
        (current / environment.PLAN_FILE).write_text(json.dumps(installed_plan | {"base": "b0"}))
        assert plan("parts") == parts


@pytest.mark.parametrize(
    ("replaced", "then"),
    [("credentials", "SIGTERM"), ("settings.yaml", "SIGTERM"), ("settings.yaml", "OSError")],
)
def test_what_ends_enabling_leaves_current_the_bundle_and_credentials_agreeing(
    package: environment.Installation, capsys: pytest.CaptureFixture, replaced: str, then: str
) -> None:
    from alphaavatar.host.configs import application_paths
    from alphaavatar.host.configs.credentials import sources as stored
    from alphaavatar.host.configs.credentials.sources import credentials_path

    # The base holds everything the plan needs: a real, empty environment installs.
    path = package.base / CATALOG
    catalog = json.loads(path.read_text())
    path.write_text(json.dumps(catalog | {"base": sorted(catalog["distributions"])}))
    (package.base / "python/bin").mkdir(parents=True)
    (package.base / "python/bin/python3").symlink_to(sys._base_executable)
    os.symlink("versions/base-1", package.prefix / "current")
    replace, write = os.replace, stored.write_credentials_locked

    def replacing(source: object, target: object) -> None:
        replace(source, target)
        if Path(target).name == replaced:  # Right after the replacement.
            if then == "OSError":
                raise OSError("the settings lock cannot be released")

            os.kill(os.getpid(), signal.SIGTERM)

    def writing(*args: object) -> Path:
        written = write(*args)
        if replaced == "credentials":  # Right after the new credentials are written.
            os.kill(os.getpid(), signal.SIGTERM)
        return written

    person = Person(("Bundle name", "second"), (NEW, "y"), *TYPED, ("Store ", "y"))
    with (
        setting_up(package, terminal=True, environ={}, install=environment.install),
        mock.patch.object(os, "replace", replacing),
        mock.patch.object(stored, "write_credentials_locked", writing),
        person.answering(),
    ):
        assert main(["setup"]) == (0 if then == "OSError" else 128 + signal.SIGTERM)
    if then == "SIGTERM":
        assert "WARN  Stopped; bundle second was enabled first\n" in capsys.readouterr().err
    # All of it new: current, the default bundle and the credentials it reads.
    assert os.readlink(package.prefix / "current").startswith("envs/")
    home = Path.home() / ".local/share/alphaavatar"
    assert (
        yaml.safe_load((home / "settings/settings.yaml").read_text())["default_bundle"] == "second"
    )
    assert 'LIVEKIT_API_SECRET="lk-secret"' in credentials_path(application_paths()).read_text()


def test_a_name_a_bundle_has_is_asked_again_and_refused_as_given(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    create(package, "taken")
    before = home_files()
    person = Person(("Bundle name", "taken"), ("Bundle name", "fresh"), (NEW, "n"))
    with setting_up(package, terminal=True):
        with person.answering():
            assert main(["setup"]) == 1  # Declined at the end: nothing written.
        assert "Bundle 'taken' exists" in capsys.readouterr().out
        assert person.rules == [] and len(person.asked("Bundle name")) == 2
        assert person.asked("Avatar ID [fresh]: ") != []
        # Given, the name is refused at once, before any other question.
        given = Person()
        with given.answering():
            assert main(["setup", "--name", "taken"]) != 0
        assert "Bundle 'taken' exists" in capsys.readouterr().err
        assert given.prompts == []
    assert home_files() == before


def test_a_name_whose_profiles_exist_is_never_written_over_even_shared(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """Profiles named as a new bundle would name its own, there already and shared by another
    bundle: the name is asked again, or refused as given, before any question about it."""
    from alphaavatar.host.configs import application_paths

    configs = application_paths().configs.root
    create(package, "keeper")
    # The keeper's memory profile moved under "orphan" and named there by its bundle.
    shared = configs / "profiles/orphan/plugins/perception/memory/main.yaml"
    shared.parent.mkdir(parents=True)
    (configs / "profiles/keeper/plugins/perception/memory/main.yaml").rename(shared)
    bundle = configs / "bundles/keeper.yaml"
    text = bundle.read_text()
    bundle.write_text(text.replace("memory: keeper/plugins/", "memory: orphan/plugins/"))
    before = {p: p.read_bytes() for p in configs.rglob("*") if p.is_file()}

    person = Person(("Bundle name", "orphan"), ("Bundle name", "fresh"), (NEW, "n"))
    with setting_up(package, terminal=True):
        with person.answering():
            assert main(["setup"]) == 1
        assert f"Profiles named 'orphan' exist: {shared.parents[3]}" in capsys.readouterr().out
        assert person.rules == [] and len(person.asked("Bundle name")) == 2
        given = Person()
        with given.answering():
            assert main(["setup", "--name", "orphan"]) != 0
        assert "Profiles named 'orphan' exist" in capsys.readouterr().err
        assert given.prompts == []
    assert {p: p.read_bytes() for p in configs.rglob("*") if p.is_file()} == before


def test_an_existing_bundle_set_up_again_keeps_every_file_as_a_person_left_it(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """A bundle edited by hand, one of its profiles shared with another bundle, the default and
    the stored credentials another bundle reads: set up again, it is installed for as it is,
    asked nothing but whether to install; cancelled, failed or enabled, every file of the
    configuration stays to the byte, and so do the stored credentials."""
    from alphaavatar.host.configs import application_paths, load_application, select_configuration
    from alphaavatar.host.configs.credentials.sources import credentials_path

    paths = application_paths()
    create(
        package, "other", make_default=True, credentials={"OPENAI_API_KEY": "sk-stored-for-other"}
    )
    create(package, "mine")
    configs = paths.configs.root
    # Edited in place, comments and layout of a person's own; memory is the other bundle's.
    edits = {
        "profiles/mine/plugins/foundation/loop/main.yaml": (
            "    model: gpt-5.6-luna",
            "    model: gpt-4.1  # mine",
        ),
        "profiles/mine/plugins/foundation/voice/main.yaml": (
            "    speed: 1.15",
            "    speed: 1.3\n\n    # Slower, for me.",
        ),
        "profiles/other/plugins/perception/memory/main.yaml": (
            "audio and video by a model.\n    enabled: true",
            "audio and video by a model.\n    enabled: false  # Not mine.",
        ),
        "bundles/mine.yaml": ("memory: mine/plugins/", "memory: other/plugins/"),
    }
    for relative, (old, new) in edits.items():
        path = configs / relative
        assert path.read_text().count(old) == 1, relative
        path.write_text(path.read_text().replace(old, new))
    files = {p: p.read_bytes() for p in configs.rglob("*") if p.is_file()}
    stored = credentials_path(paths).read_bytes()
    settings = paths.settings_file.read_bytes()

    def failed(*args, check, enable, **kwargs):
        raise environment.SetupError("the environment fails its check")

    def setup(install, answer: str | None) -> int:
        person = Person(*((("Install and enable?", answer),) if answer else ()))
        with setting_up(package, terminal=True, install=install), person.answering():
            code = main(["setup", "mine"])
        # No questionnaire: only whether to install what the bundle's settings need.
        assert [p.strip() for p in person.prompts] == ["Install and enable? [Y/n]:"]
        return code

    assert setup(installed, "n") == 1  # Cancelled.
    assert setup(failed, "y") == 1  # Failed.
    assert {p: p.read_bytes() for p in configs.rglob("*") if p.is_file()} == files
    assert (paths.settings_file.read_bytes(), credentials_path(paths).read_bytes()) == (
        settings,
        stored,
    )
    assert setup(installed, "y") == 0  # Enabled, its capabilities and models shown as edited.
    out = capsys.readouterr().out
    assert "    loop.init_config.model: OpenAI gpt-4.1\n" in out
    assert "off  Memories drawn from the session's audio and video by a model" in out
    assert {p: p.read_bytes() for p in configs.rglob("*") if p.is_file()} == files
    assert credentials_path(paths).read_bytes() == stored  # Another bundle's, untouched.
    # Enabled: the default now, everything else as it was; it runs with the edits.
    assert yaml.safe_load(paths.settings_file.read_text())["default_bundle"] == "mine"
    avatar = load_application(select_configuration("mine")).avatar
    assert avatar.loop.init_config["model"]["model"] == "gpt-4.1"
    assert avatar.voice.tts.init_config["speed"] == 1.3
    assert avatar.memory.init_config["environment"]["enabled"] is False
    capsys.readouterr()


OPENAI_EMBEDDING = "    provider: openai\n    model: text-embedding-3-small"
GOOGLE_EMBEDDING = "    provider: google\n    model: text-embedding-004"
WITH_GOOGLE = CREDENTIALS | {"GOOGLE_API_KEY": "google-fictional-0042"}  # Its embeddings'.


def _recorded_default(package, paths, *, named: bool) -> tuple[Path, dict]:
    """The bundle mine, its Avatar's memory table recorded for OpenAI's embedding at the default
    directory, as the version before wrote it, with the settings naming that directory as
    client_path or (``named`` false) naming none; the bundle now naming Google's, and no
    directory."""
    create(package, "mine")
    default = paths.workspace("mine").data.indexes.namespace("memory").backend("lancedb").root
    default.mkdir(parents=True)
    record = {
        "alphaavatar.embedding_space": 1,
        "provider": "openai",
        "model": "text-embedding-3-small",
        "dimensions": None,
        "size": 1536,
        "store": "memory",
        "setting": "memory.vdb_config.collection_name",
        "client_path": str(default) if named else None,
    }
    (default / "memory.embedding.json").write_text(json.dumps(record))
    memory = paths.configs.root / "profiles/mine/plugins/perception/memory/main.yaml"
    memory.write_text(memory.read_text().replace(OPENAI_EMBEDDING, GOOGLE_EMBEDDING))
    return default, record


def _set_up(package: environment.Installation) -> tuple[int, mock.Mock]:
    install = mock.Mock(side_effect=installed)
    with setting_up(package, terminal=False, environ=WITH_GOOGLE, install=install):
        return main(["setup", "mine"]), install


def test_setup_reads_the_record_where_start_opens_the_store(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """The settings no longer name the directory: the runner opens the table there still, so
    its record counts, however it was named when made."""
    from alphaavatar.host.configs import application_paths

    paths = application_paths()
    default, record = _recorded_default(package, paths, named=True)
    kept = {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()}
    code, install = _set_up(package)
    assert code == 1 and not install.called
    assert f"LanceDB table 'memory' in {default} holds vectors of openai" in capsys.readouterr().err
    assert {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()} == kept


def test_setup_leaves_a_store_moved_aside_to_itself(package: environment.Installation) -> None:
    """Moved aside by hand: the default directory holds no store, and gets a new one; the one
    moved aside is no store the settings open, and stays as it is."""
    from alphaavatar.host.configs import application_paths

    paths = application_paths()
    default, record = _recorded_default(package, paths, named=False)
    backup = default.with_name("lancedb-backup")
    default.rename(backup)
    code, install = _set_up(package)
    assert code == 0 and install.called
    assert json.loads((backup / "memory.embedding.json").read_text()) == record


def test_a_bundle_naming_another_embedding_for_the_vectors_its_avatar_keeps_is_refused_first(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """The Avatar's memory vectors made with one embedding, its bundle now naming another for
    the same store: setup refuses before anything is installed or asked, and keeps everything;
    a separate index, another collection name, installs. A new bundle for that Avatar, its
    embedding chosen once installed, is refused before any credential is asked."""
    from alphaavatar.agents.utils.vdb.space import EmbeddingSpace
    from alphaavatar.host.configs import application_paths

    paths = application_paths()
    create(package, "mine")
    store = paths.workspace("mine").data.indexes.namespace("memory").backend("lancedb").root
    store.mkdir(parents=True)
    small = {"provider": "openai", "model": "text-embedding-3-small"}
    record = EmbeddingSpace.configured(small, 1536).record(
        store="memory", setting="memory.vdb_config.collection_name"
    )
    (store / "memory.embedding.json").write_text(json.dumps(record))
    memory = paths.configs.root / "profiles/mine/plugins/perception/memory/main.yaml"
    memory.write_text(memory.read_text().replace(OPENAI_EMBEDDING, GOOGLE_EMBEDDING))
    kept = {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()}

    install = mock.Mock(side_effect=installed)
    with setting_up(package, terminal=False, environ=WITH_GOOGLE, install=install):
        assert main(["setup", "mine"]) == 1
        said = capsys.readouterr().err
        assert (
            f"LanceDB table 'memory' in {store} holds vectors of openai text-embedding-3-small"
            in said
        )
        assert "give memory.vdb_config.collection_name another name, a separate index" in said
        assert not install.called
        assert {p: p.read_bytes() for p in paths.root.rglob("*") if p.is_file()} == kept
        # A separate index: installed, the first index and its record as they were.
        memory.write_text(
            memory.read_text().replace("collection_name: memory", "collection_name: memory_google")
        )
        assert main(["setup", "mine"]) == 0
        # The same name in a Qdrant server: another store, not the workspace's table.
        qdrant = memory.read_text().replace(
            "collection_name: memory_google", "collection_name: memory"
        )
        memory.write_text(qdrant.replace("  url: null", "  url: ${oc.env:QDRANT_URL}"))
        with mock.patch.dict(os.environ, {"QDRANT_URL": "https://vectors.invalid:6333"}):
            assert main(["setup", "mine"]) == 0
    assert json.loads((store / "memory.embedding.json").read_text()) == record

    person = Person(
        ("Bundle name", "again"),
        ("Avatar ID", "mine"),
        (NEW, "y"),
        ("Provider for memory.vdb_config.embedding", "google"),
        ("Model for memory.vdb_config.embedding", "text-embedding-004"),
    )
    with setting_up(package, terminal=True), person.answering():
        assert main(["setup"]) == 1
    assert "holds vectors of openai text-embedding-3-small" in capsys.readouterr().err
    assert person.rules == [] and person.asked("API_KEY") == []
    assert not (paths.configs.root / "bundles/again.yaml").exists()


def test_a_build_that_is_no_release_needs_its_wheels_named_before_anything_is_asked(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """A CI or local build publishes its own wheels nowhere: without --artifacts, a new bundle
    is refused before its first question, and an existing one before installing; given, or
    with nothing to download, setup goes on. The plan alone needs no wheel."""
    manifest = package.base / "share/alphaavatar/manifest.json"
    manifest.write_text(json.dumps({"id": "base-1", "release": None}))
    install = mock.Mock(side_effect=installed)
    said = "AlphaAvatar base-1 is not a release, so its own wheels are published nowhere"
    asked = Person()
    with setting_up(package, terminal=True, install=install), asked.answering():
        assert main(["setup"]) == 1
    assert said in capsys.readouterr().err and asked.prompts == [] and not install.called
    init(package, "mine")
    capsys.readouterr()
    with setting_up(package, terminal=False, install=install):
        assert main(["setup", "mine"]) == 1
        assert "`alphaavatar setup --artifacts DIR`" in capsys.readouterr().err
        assert main(["setup", "mine", "--plan"]) == 0
        assert main(["setup", "mine", "--artifacts", "/srv/build"]) == 0
        assert install.call_args.args[2] == environment.Sources("/srv/build", None)
    assert home_files()  # Enabled: given its wheels, nothing else was needed.


def test_the_second_stage_installs_the_local_inference_of_the_capabilities_kept(
    package: environment.Installation, capsys: pytest.CaptureFixture
) -> None:
    """The parts are installed first; then the whole plan adds what the runners of the
    capabilities on require, as the installed parts say: face recognition switched off in
    the bundle, the package its runner needs is not installed."""
    wholes: list[set[str]] = []

    def recorded(installation, plan, sources, *, check, enable, describe=None, **kwargs):
        whole = describe(installation.environment(plan), plan)
        assert set(plan.requirements) <= set(whole.requirements)
        wholes.append(set(whole.requirements))
        return installed(installation, whole, sources, check=check, enable=enable)

    init(package, "reference")
    capsys.readouterr()
    with setting_up(package, terminal=False, install=recorded):
        assert main(["setup", "reference"]) == 0
        edit(profile("reference", "persona"), "init_config", "face", "enabled", value=False)
        assert main(["setup", "reference"]) == 0
    assert LOCAL <= wholes[0]
    assert wholes[1] == wholes[0] - {"alpha-avatar-plugins-persona[face]"}


@pytest.mark.parametrize("semantic", [False, True], ids=["off", "on"])
def test_this_machine_must_run_what_installs_while_what_might_bounds_the_room_alone(
    package: environment.Installation, capsys: pytest.CaptureFixture, semantic: bool
) -> None:
    """A CPU without AVX2, which the local inference of semantic addressing needs: off in the
    bundle's settings, setup installs; on, it is refused once the capabilities are known,
    naming what needs it, and nothing is enabled."""
    catalog = json.loads((package.base / CATALOG).read_text())
    native = {"version": "1", "sha256": "0" * 64, "size": 1, "url": None, "cpu": ["avx2"]}
    catalog["distributions"]["llama-cpp-python"] = native | {"file": "llama.whl"}
    catalog["requirements"]["alpha-avatar-plugins-router[semantic]"].append("llama-cpp-python")
    (package.base / CATALOG).write_text(json.dumps(catalog))
    init(package, "reference")
    semantic_enabled = ("init_config", "addressing", "semantic", "enabled")
    edit(profile("reference", "router"), *semantic_enabled, value=semantic)
    capsys.readouterr()
    before = home_files()

    no_avx2 = mock.patch.object(environment, "_cpu_flags", return_value={"sse4_2", "fma"})
    with setting_up(package, terminal=False), no_avx2:
        code = main(["setup", "reference"])
    output = capsys.readouterr()
    if not semantic:
        assert code == 0, output.err
        return

    assert code == 1 and home_files() == before
    assert "Setup failed; nothing was enabled" in output.err
    assert (
        "alpha-avatar-plugins-router[semantic] (alphaavatar.router.addressing.semantic."
        "qwen3_0_6b): a CPU with avx2; avx2 missing"
    ) in output.err
