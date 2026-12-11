#!/usr/bin/env bash
# What one screen of the iOS smoke test shows (.github/workflows/ios-app.yml), from its text as
# recognized off a screenshot:
#
#   bash scripts/ios-smoke-screen.sh TEXT_FILE [EXPECTED]
#
# Exit 3: the system's own prompt to open a link ("Open in "AlphaAvatar"?") is up. It covers the
#         App, and the link has not reached it, whatever else the text holds: checked first.
# Exit 0: EXPECTED is on the screen (with none: some page is, three lines of text or more).
# Exit 1: not (yet).
# Exit 2: the text cannot be read.
#
# The prompt is told by its own line, its quotes of either kind; the App's own "Open invitation"
# is not it.
set -u

text=$1
expected=${2-}

[ -r "$text" ] || exit 2

if grep -qE '^Open in .{0,3}AlphaAvatar' "$text"; then exit 3; fi
if [ -n "$expected" ]; then
  grep -qF -- "$expected" "$text" && exit 0
  exit 1
fi
(( $(wc -l < "$text") >= 3 )) && exit 0
exit 1
