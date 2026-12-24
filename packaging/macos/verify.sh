#!/usr/bin/env bash
# Check builds of AlphaAvatar for macOS (build.sh) as a person uses them, on the Mac it runs on:
#
#   packaging/macos/verify.sh install DIR
#   packaging/macos/verify.sh realhost
#   packaging/macos/verify.sh open DIR [NEXT_DIR ...]
#   packaging/macos/verify.sh clean
#
# install: DIR's archive matches its sums, and the application, put in ~/Applications, checks
#   itself. It refuses to begin where the application, its Application Support or a running Host
#   is there already: none is this run's to change, so a Mac whose own AlphaAvatar is in use is
#   never touched.
# realhost: the installed application's runtime runs a real Host for this source's HostCore
#   RealHostTests, each step they reach written to ALPHAAVATAR_TEST_PROGRESS as it happens.
# open: the application installed from DIR, opened, starts the management service it owns, and
#   the App in its window connects this computer's Host by itself (no browser, no command, no
#   pairing); quit, the service stops; opened again over the same data, the same Host and the
#   App's same record of it. Then each NEXT_DIR's build replaces it in place, in turn, opening
#   as that build with the same Host and record: a later build of the same source (its build
#   number higher), or this build over an earlier release's.
# clean: what install and open made goes: the application quit, its Host stopped, the
#   application and its Application Support removed, only where this run found none.
#
# A DIR holds one AlphaAvatar-*-macos-arm64.zip, its manifest (alphaavatar-macos-arm64.manifest.json)
# and its sums (SHA256SUMS, or alphaavatar-macos-arm64.SHA256SUMS as a release names them).
# What each check found goes to GITHUB_STEP_SUMMARY where it is set. What install found and
# clean acts on is kept in VERIFY_STATE, or else in RUNNER_TEMP, which a runner gives each job
# empty: never a directory another run may have left its state in.
set -euo pipefail
die() { echo "Error: $*" >&2; exit 1; }

here="$(cd "$(dirname "$0")" && pwd -P)"
app="$HOME/Applications/AlphaAvatar.app"
support="$HOME/Library/Application Support/AlphaAvatar"
records="$support/records.json"
state="${VERIFY_STATE:-${RUNNER_TEMP:+$RUNNER_TEMP/alphaavatar-verify}}"
[[ -n "$state" ]] || die "VERIFY_STATE names no directory for this run's state"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

py() { "$app/Contents/Resources/runtime/python/bin/python3" "$@"; }
locate() { py -I -m alphaavatar.host.main host locate; }
running() { locate | py -I -c 'import json,sys; r=json.load(sys.stdin)["running"]; print(r["host_id"] if r else "")'; }
# The Host the App window saved, as its records hold it: this computer's, with no route and no
# credential (no browser, no command, no pairing made it).
saved() {
  [[ -f "$records" ]] || return 0
  py -I - "$records" <<'PY'
import json, sys
hosts = json.loads(json.load(open(sys.argv[1])).get("alphaavatar.hosts", "{}")).get("hosts", [])
mine = [host for host in hosts if host.get("local")]
assert len(mine) <= 1, hosts
if mine:
    assert mine[0]["routes"] == [] and mine[0]["credential"] is None, mine[0]
    print(mine[0]["id"], mine[0]["identity"]["hostId"])
PY
}
build_number() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["build_number"])' "$1/alphaavatar-macos-arm64.manifest.json"; }

archive() {
  # DIR's one archive, once it matches its sums.
  local dir="$1" sums found
  for sums in SHA256SUMS alphaavatar-macos-arm64.SHA256SUMS; do
    [[ -f "$dir/$sums" ]] && break
  done
  [[ -f "$dir/$sums" ]] || die "no sums in $dir"
  (cd "$dir" && shasum -a 256 -c "$sums") >&2
  shopt -s nullglob
  found=("$dir"/AlphaAvatar-*-macos-arm64.zip)
  shopt -u nullglob
  [[ ${#found[@]} -eq 1 ]] || die "expected one build in $dir, found ${#found[@]}"
  echo "${found[0]}"
}

put() {
  # DIR's build in ~/Applications, in place of any there, checking itself.
  local dir="$1" zip
  zip="$(archive "$dir")"
  mkdir -p "$HOME/Applications"
  rm -rf "$app"
  ditto -x -k "$zip" "$HOME/Applications"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Contents/Info.plist")" == "$(build_number "$dir")" ]] \
    || die "the application in place is not the build of $dir"
  "$app/Contents/MacOS/AlphaAvatar" --self-check
}

opened() {
  # Opened, the running Host's ID once it runs: "" if none came within 30 s.
  open "$app"
  for _ in $(seq 1 150); do [[ -n "$(running)" ]] && break; sleep 0.2; done
  running
}

quit() {
  osascript -e 'quit app "AlphaAvatar"'
  for _ in $(seq 1 150); do [[ -z "$(running)" ]] && break; sleep 0.2; done
  [[ -z "$(running)" ]] || die "quitting left its own service running"
}

install() {
  local dir="$1"
  mkdir -p "$state"
  if [[ ! -f "$state/began" ]]; then
    [[ ! -e "$app" ]] || die "$app is there already: not this run's to replace"
    [[ ! -e "$support" ]] || die "$support is there already: not this run's to change"
    touch "$state/began"  # From here on, clean removes both.
  fi
  put "$dir"
  [[ -z "$(running)" ]] || die "a Host runs for this home already: not this run's"
}

realhost() {
  [[ -f "$state/began" && -x "$app/Contents/MacOS/AlphaAvatar" ]] || die "nothing installed by install"
  # Each step the real-Host tests reach is saved on its own, flushed at once: a hang cut short at
  # the step's timeout still leaves the last one.
  ALPHAAVATAR_HOST_PYTHON="$app/Contents/Resources/runtime/python/bin/python3" \
    swift test --package-path "$here/AlphaAvatar" --filter RealHostTests
}

open_checks() {
  local first entry hostId dir later
  [[ -z "$(running)" ]] || die "a Host runs already"
  first="$(opened)"
  [[ -n "$first" ]] || die "the application did not start the management service"
  for _ in $(seq 1 150); do [[ -n "$(saved)" ]] && break; sleep 0.2; done
  read -r entry hostId <<< "$(saved)"
  [[ "$hostId" == "$first" ]] || die "the App did not connect this computer's Host by itself"
  quit
  [[ "$(opened)" == "$first" ]] || die "another Host identity after opening again"
  sleep 5
  [[ "$(saved)" == "$entry $first" ]] || die "the App saved this computer's Host again, or another"
  quit
  echo "Build $(build_number "$1") opened, quit and opened again: Host $first, record $entry" >> "$summary"
  shift
  # Each next build in place of the last: the Host's home and the App's records, outside the
  # bundle, stay; it opens as that build, the same Host and the same record, nothing paired or
  # saved again.
  for dir in "$@"; do
    later="$(build_number "$dir")"
    put "$dir"
    [[ "$(opened)" == "$first" ]] || die "another Host identity after build $later replaced it"
    sleep 5
    [[ "$(saved)" == "$entry $first" ]] || die "after build $later replaced it the App saved this computer's Host again, or another"
    quit
    echo "Replaced by build $later: Host $first, record $entry kept" >> "$summary"
  done
}

clean() {
  [[ -f "$state/began" ]] || { echo "Nothing of this run's to remove"; return 0; }
  if [[ -x "$app/Contents/MacOS/AlphaAvatar" ]]; then
    osascript -e 'quit app "AlphaAvatar"' || true
    py -I -m alphaavatar.host.main host stop || true
  fi
  rm -rf "$app" "$support"
  rm -f "$state/began"
  echo "Removed $app and $support, both this run's"
}

case "${1:-}" in
  install) [[ $# -eq 2 ]] || die "usage: verify.sh install DIR"; install "$2" ;;
  realhost) [[ $# -eq 1 ]] || die "usage: verify.sh realhost"; realhost ;;
  open) [[ $# -ge 2 ]] || die "usage: verify.sh open DIR [NEXT_DIR ...]"; shift; open_checks "$@" ;;
  clean) [[ $# -eq 1 ]] || die "usage: verify.sh clean"; clean ;;
  *) die "usage: verify.sh install DIR | realhost | open DIR [NEXT_DIR ...] | clean" ;;
esac
