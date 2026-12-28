#!/usr/bin/env bash
# Check builds of AlphaAvatar for macOS (build.sh) as a person uses them, on the Mac it runs on:
#
#   packaging/macos/verify.sh install DIR
#   packaging/macos/verify.sh realhost
#   packaging/macos/verify.sh open DIR [NEXT_DIR ...]
#   packaging/macos/verify.sh clean
#
# install: DIR's archive matches its sums, and the application, put in ~/Applications, is the
#   build its manifest describes and checks itself. Its runtime then says which application home
#   the Host uses here (`host locate`, chosen as `host start` chooses it: ALPHAAVATAR_HOME, the
#   .env file ENV_FILE names, or the platform's), and every later command and opening uses that
#   home, given as ALPHAAVATAR_HOME. It refuses to begin where the application, its Application
#   Support or that home is there already, where a Host runs for that home, or where an
#   AlphaAvatar application runs: none is this run's, so a Mac whose own AlphaAvatar is in use is
#   never touched.
# realhost: the installed application's runtime runs a real Host for this source's HostCore
#   RealHostTests, each step they reach written to ALPHAAVATAR_TEST_PROGRESS as it happens; past
#   REALHOST_LIMIT seconds (420), what they are doing is written down, then they are stopped.
# open: the application installed from DIR, opened, starts the management service it owns, and
#   the App in its window connects this computer's Host by itself (no browser, no command, no
#   pairing); quit, the service stops; opened again over the same data, the same Host and the
#   App's same record of it. Then each NEXT_DIR's build replaces it in place, in turn, opening
#   as that build with the same Host and record: a later build of the same source (its build
#   number higher), or this build over an earlier release's.
# clean: what this run made goes, and nothing else: the application it installed quit, a Host
#   still running for the home it found empty stopped (never another Host), then the
#   application, its Application Support and that home removed. Any Host or application process
#   of this run's still running, or a home whose Host cannot be read, fails it: nothing is
#   removed, what it owns stays noted, and clean can be run again.
#
# A DIR holds one AlphaAvatar-*-macos-arm64.zip, its manifest (alphaavatar-macos-arm64.manifest.json)
# and its sums (SHA256SUMS, or alphaavatar-macos-arm64.SHA256SUMS as a release names them).
# What each check found goes to GITHUB_STEP_SUMMARY where it is set. What this run owns, each
# written down before it is made, and the Host processes it saw are kept in VERIFY_STATE, or else
# in RUNNER_TEMP, which a runner gives each job empty: never a directory another run may have
# left its state in.
set -euo pipefail
die() { echo "Error: $*" >&2; exit 1; }

here="$(cd "$(dirname "$0")" && pwd -P)"
app="$HOME/Applications/AlphaAvatar.app"
executable="$app/Contents/MacOS/AlphaAvatar"
# The application's own records (Bundled.swift); the Host's home too, unless chosen elsewhere.
support="$HOME/Library/Application Support/AlphaAvatar"
records="$support/records.json"
state="${VERIFY_STATE:-${RUNNER_TEMP:+$RUNNER_TEMP/alphaavatar-verify}}"
[[ -n "$state" ]] || die "VERIFY_STATE names no directory for this run's state"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

py() { "$app/Contents/Resources/runtime/python/bin/python3" "$@"; }
# What this run owns: the application, its Application Support and the Host's home ("app",
# "support", "home"), each a file holding its path.
owns() { [[ -f "$state/$1" ]]; }
# The Host CLI for the home install found, given: neither ENV_FILE nor a .env file moves it.
cli() { ALPHAAVATAR_HOME="$(cat "$state/home")" py -I -m alphaavatar.host.main host "$@"; }
# A `host locate` on stdin: its running Host's ID and pid, or nothing.
found() { py -I -c 'import json,sys; r=json.load(sys.stdin)["running"]; r and print(r["host_id"], r["pid"])'; }
running() { cli locate | found | cut -d " " -f 1; }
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
  # DIR's build in ~/Applications, in place of this run's, the build its manifest describes,
  # checking itself.
  local dir="$1" zip
  zip="$(archive "$dir")"
  mkdir -p "$HOME/Applications"
  rm -rf "$app"
  ditto -x -k "$zip" "$HOME/Applications"
  python3 -I "$here/bundle_info.py" check "$app" "$dir/alphaavatar-macos-arm64.manifest.json" \
    || die "the application in place is not the build of $dir"
  "$executable" --self-check
}

opened() {
  # Opened as a person opens it, with this run's home: the running Host's ID once it runs, ""
  # if none came within 30 s. Its process is noted as this run's.
  local id pid
  open --env "ALPHAAVATAR_HOME=$(cat "$state/home")" "$app"
  for _ in $(seq 1 150); do [[ -n "$(running)" ]] && break; sleep 0.2; done
  read -r id pid <<< "$(cli locate | found)"
  [[ -z "$pid" ]] || echo "$pid" >> "$state/hosts"
  echo "$id"
}

quit() {
  osascript -e 'quit app "AlphaAvatar"'
  for _ in $(seq 1 150); do [[ -z "$(running)" ]] && break; sleep 0.2; done
  [[ -z "$(running)" ]] || die "quitting left its own service running"
}

begin() {
  # The first install: nothing of AlphaAvatar's here, each part noted as this run's before it is
  # made; then the home the Host uses here, which must be empty, with no Host running for it.
  local dir="$1" located home
  [[ ! -e "$app" ]] || die "$app is there already: not this run's to replace"
  [[ ! -e "$support" ]] || die "$support is there already: not this run's to change"
  ! pgrep -x AlphaAvatar > /dev/null || die "an AlphaAvatar application runs already: not this run's to quit"
  echo "$app" > "$state/app"
  echo "$support" > "$state/support"
  put "$dir"
  located="$(py -I -m alphaavatar.host.main host locate)"
  home="$(py -I -c 'import json,sys; print(json.load(sys.stdin)["home"])' <<< "$located")"
  [[ -z "$(found <<< "$located")" ]] || die "a Host runs for $home already: not this run's"
  [[ ! -e "$home" ]] || die "$home, the Host's home here, is there already: not this run's to change"
  echo "$home" > "$state/home"
  echo "This run's own: $app, $support and the Host's home $home, none there before, and only a Host for that home" >> "$summary"
}

install() {
  local dir="$1"
  mkdir -p "$state"
  if ! owns home; then
    ! owns app || die "an install of this run's did not finish: clean first"
    begin "$dir"
    return
  fi
  put "$dir"
  [[ -z "$(running)" ]] || die "a Host runs for $(cat "$state/home") already"
}

bounded() {
  # A command given $1 seconds, then stopped: what it wrote by then is kept.
  local seconds="$1" pid
  shift
  "$@" &
  pid=$!
  for _ in $(seq 1 "$((seconds * 5))"); do kill -0 "$pid" 2> /dev/null || break; sleep 0.2; done
  if kill -0 "$pid" 2> /dev/null; then
    kill -TERM "$pid" 2> /dev/null || true
    sleep 1
    kill -KILL "$pid" 2> /dev/null || true
  fi
  wait "$pid" 2> /dev/null || true
}

descendants() {
  # $1 and every process under it, as their parents are now.
  local pid
  echo "$1"
  for pid in $(pgrep -P "$1" || true); do descendants "$pid"; done
}

diagnose() {
  # What the real-Host tests ($1) are doing, written to $2: their processes and each under them
  # (each sampled for 3 s, with its open files), the Host pids they noted, and, for each home they
  # noted (ALPHAAVATAR_TEST_PROGRESS), its Host as `host locate` finds it there: the tests' own
  # Hosts, never the installed application's home. Every command bounded, and all of them by
  # DIAGNOSE_BUDGET seconds (120): past it, what is left is noted as skipped.
  local tests="$1" dir="$2" progress="${ALPHAAVATAR_TEST_PROGRESS:-}" pid home n=0
  local python="$app/Contents/Resources/runtime/python/bin/python3"
  local until=$((SECONDS + ${DIAGNOSE_BUDGET:-120}))
  mkdir -p "$dir"
  [[ -s "$progress" ]] && cp "$progress" "$dir/progress.log"
  ps -axo pid,ppid,pgid,stat,etime,command > "$dir/processes.txt" 2>&1 || true
  descendants "$tests" > "$dir/tests-processes.txt"
  grep -o 'Host pid [0-9]*' "$dir/progress.log" 2> /dev/null | cut -d " " -f 3 >> "$dir/tests-processes.txt" || true
  sort -u -o "$dir/tests-processes.txt" "$dir/tests-processes.txt"
  while read -r pid; do
    ps -o pid,ppid,stat,etime,command -p "$pid" >> "$dir/tests-tree.txt" 2>&1 || true
    if ((SECONDS >= until)); then
      echo "pid $pid: not sampled, the diagnosis's budget spent" >> "$dir/skipped.txt"
      continue
    fi
    bounded 10 sample "$pid" 3 -file "$dir/sample-$pid.txt" > /dev/null 2>&1
    bounded 10 lsof -nP -p "$pid" > "$dir/lsof-$pid.txt" 2>&1
  done < "$dir/tests-processes.txt"
  while read -r home; do
    n=$((n + 1))
    echo "$home" > "$dir/home-$n.txt"
    ls -la "$home" "$home/run" >> "$dir/home-$n.txt" 2>&1 || true
    if ((SECONDS >= until)); then
      echo "home $home: not located, the diagnosis's budget spent" >> "$dir/skipped.txt"
      continue
    fi
    bounded 15 env ALPHAAVATAR_HOME="$home" "$python" -I -m alphaavatar.host.main host locate \
      > "$dir/locate-$n.json" 2>&1
  done < <(sed -n 's/^RealHostTests: home //p' "$dir/progress.log" 2> /dev/null || true)
}

stopped() {
  # The tests ($1) and every process under them stopped: TERM, then KILL for any still there
  # after $2 seconds. Each is found before any is signaled, as stopping one reparents those
  # under it.
  local tests="$1" grace="$2" pid left
  local -a all
  read -r -a all <<< "$(descendants "$tests" | tr '\n' ' ')"
  for pid in "${all[@]}"; do kill -TERM "$pid" 2> /dev/null || true; done
  for _ in $(seq 1 "$((grace * 5))"); do
    left=0
    for pid in "${all[@]}"; do kill -0 "$pid" 2> /dev/null && left=1; done
    ((left)) || break
    sleep 0.2
  done
  for pid in "${all[@]}"; do kill -KILL "$pid" 2> /dev/null || true; done
  wait "$tests" 2> /dev/null || true
}

realhost() {
  { owns home && [[ -x "$executable" ]]; } || die "nothing installed by install"
  # Each step the real-Host tests reach is saved on its own, flushed at once: a hang cut short at
  # the step's timeout still leaves the last one. Built and run, they end within about a minute;
  # one still running past REALHOST_LIMIT seconds (well inside the step's limit) has what it is
  # doing written down (`diagnose`, in RUNNER_TEMP or the run's state) before it is stopped.
  local limit="${REALHOST_LIMIT:-420}" diagnostics="${RUNNER_TEMP:-$state}/realhost-diagnostics"
  local tests waited=0
  ALPHAAVATAR_HOST_PYTHON="$app/Contents/Resources/runtime/python/bin/python3" \
    swift test --package-path "$here/AlphaAvatar" --filter RealHostTests &
  tests=$!
  while kill -0 "$tests" 2> /dev/null && ((waited < limit)); do
    sleep 1
    waited=$((waited + 1))
  done
  if kill -0 "$tests" 2> /dev/null; then
    diagnose "$tests" "$diagnostics"
    stopped "$tests" 15
    die "the real-Host tests had not ended after $limit s: what they were doing is in $diagnostics"
  fi
  wait "$tests"
}

open_checks() {
  local first entry hostId dir later
  owns home || die "nothing installed by install"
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
  local left="" pid part path
  owns app || owns support || owns home || { echo "Nothing of this run's to remove"; return 0; }

  # The application this run installed, quit: it stops the Host it started.
  if owns app && pgrep -f "$executable" > /dev/null; then
    osascript -e 'quit app "AlphaAvatar"' || true
    for _ in $(seq 1 150); do pgrep -f "$executable" > /dev/null || break; sleep 0.2; done
  fi

  # A Host running for the home this run found empty is this run's; no other is stopped. Its
  # process is noted with those opened() saw (an opening cut short may not have noted it), so it
  # must end before anything is removed, and a later clean checks it again. A run file is in
  # that home: where it is not, no Host runs for it.
  if owns home && [[ -e "$(cat "$state/home")" ]]; then
    pid="$(cli locate | found | cut -d " " -f 2)" \
      || die "whether a Host runs for $(cat "$state/home") could not be read, so nothing was removed"
    if [[ -n "$pid" ]]; then
      echo "$pid" >> "$state/hosts"
      cli stop || true
      for _ in $(seq 1 150); do kill -0 "$pid" 2> /dev/null || break; sleep 0.2; done
    fi
  fi

  # Nothing of this run's still running, before anything it used is removed.
  ! pgrep -f "$executable" > /dev/null || left="$left, the application $executable"
  if [[ -f "$state/hosts" ]]; then
    while read -r pid; do
      ! kill -0 "$pid" 2> /dev/null || left="$left, Host process $pid"
    done < <(sort -u "$state/hosts")
  fi
  [[ -z "$left" ]] || die "still running, so nothing was removed: ${left#, }"

  for part in app support home; do
    owns "$part" || continue
    path="$(cat "$state/$part")"
    [[ "$path" == /?* && "$path" != "$HOME" ]] || die "not a path of this run's to remove: '$path'"
    rm -rf "$path"
    echo "Removed $path, this run's"
  done
  rm -f "$state/app" "$state/support" "$state/home" "$state/hosts"
}

case "${1:-}" in
  install) [[ $# -eq 2 ]] || die "usage: verify.sh install DIR"; install "$2" ;;
  realhost) [[ $# -eq 1 ]] || die "usage: verify.sh realhost"; realhost ;;
  open) [[ $# -ge 2 ]] || die "usage: verify.sh open DIR [NEXT_DIR ...]"; shift; open_checks "$@" ;;
  clean) [[ $# -eq 1 ]] || die "usage: verify.sh clean"; clean ;;
  *) die "usage: verify.sh install DIR | realhost | open DIR [NEXT_DIR ...] | clean" ;;
esac
