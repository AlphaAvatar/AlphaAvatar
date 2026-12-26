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
"""Application configuration: select, load, compose, restore, inspect safely and create."""

from .application_config import ApplicationConfig
from .diagnosis.capabilities import check_capabilities, resolve_capabilities
from .diagnosis.problems import (
    ConfigProblems,
    MissingVariables,
    describe_error,
    format_failure,
    next_step,
)
from .files.reading import ConfigReferenceError
from .loading.composing import layers
from .loading.loader import (
    check_application_paths,
    load_application,
    load_selections,
    restore_application,
    validate_application,
    validate_plugin_settings,
)
from .loading.selection import application_paths, select_bundle, select_configuration
from .schemas import Capabilities, ConfigSource, CreatedBundle, Need, Problem, Settings
from .settings import read_settings
from .template import create_bundle, render_bundle
from .view import describe_application, describe_summary, output_scrubber

__all__ = [
    "layers",
    "Need",
    "ApplicationConfig",
    "Capabilities",
    "ConfigProblems",
    "ConfigReferenceError",
    "ConfigSource",
    "CreatedBundle",
    "MissingVariables",
    "Problem",
    "Settings",
    "application_paths",
    "check_application_paths",
    "check_capabilities",
    "create_bundle",
    "describe_application",
    "describe_error",
    "describe_summary",
    "format_failure",
    "load_application",
    "load_selections",
    "next_step",
    "output_scrubber",
    "read_settings",
    "render_bundle",
    "resolve_capabilities",
    "restore_application",
    "select_bundle",
    "select_configuration",
    "validate_application",
    "validate_plugin_settings",
]
