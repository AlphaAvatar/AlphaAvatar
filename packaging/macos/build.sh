#!/usr/bin/env bash
# Build AlphaAvatar for macOS on Apple silicon (arm64): the desktop application a person installs,
# holding its own runtime (a Python, the Host, Agents and Core, and base.txt's packages: what the
# management service and pairing need, no capability) and the App's Web export, which the
# application shows in its own windows (packaging/macos/AlphaAvatar). Capabilities, models and
# Avatars on macOS come with a later batch's Setup, not with this base.
#
#   packaging/macos/build.sh --app DIR [--out DIR] [--release vX.Y.Z] [--build-number N]
#                            [--bundle-id ID] [--identity "Developer ID Application: ..."]
#
# --app: the App's Web export (avatar-app: `pnpm build:web`, its dist/).
# --build-number: the application's build number (CFBundleVersion): one to three period-separated
#     integers, raised by each build distributed. Unset, the commit's time (seconds since 1970,
#     as SOURCE_DATE_EPOCH takes it for the Linux package): the same for a commit, larger for a
#     later one. The commit itself is in the manifest, never in the build number.
# --bundle-id: the application's identifier; unset, a development one (ai.alphaavatar.app.dev),
#     never taken for a release's.
# --identity: a Developer ID Application signing identity in the keychain: every executable of
#     the runtime, then the application, signed with the hardened runtime and a timestamp, for
#     notarization (notarize.sh). Unset, the bundle is signed ad hoc: a development build, which
#     macOS refuses to open from a download and which is no installable delivery.
#
# Into DIR: AlphaAvatar-<id>-macos-arm64.zip (the application, as ditto archives it), its
# manifest (alphaavatar-macos-arm64.manifest.json) and SHA256SUMS.
#
# CI runs it on macOS arm64: a development bundle on GitHub's runners (.github/workflows/
# macos-bundle.yml), a release's on the release Mac (macos-release.yml). It needs uv 0.14.0,
# git, Xcode's command line tools (swift, codesign, ditto).
set -euo pipefail

PYTHON_VERSION="3.13.12"
UV_VERSION="0.14.0"
DEV_BUNDLE_ID="ai.alphaavatar.app.dev"

die() { echo "Error: $*" >&2; exit 1; }

app="" out="dist/macos" release="" build_number="" bundle_id="$DEV_BUNDLE_ID" identity=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --app) app="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --release) release="$2"; shift 2 ;;
    --build-number) build_number="$2"; shift 2 ;;
    --bundle-id) bundle_id="$2"; shift 2 ;;
    --identity) identity="$2"; shift 2 ;;
    *) die "unknown option $1" ;;
  esac
done
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || die "this builds on macOS arm64"
[[ -n "$app" && -f "$app/index.html" ]] || die "--app names the App's Web export (its index.html)"
command -v uv > /dev/null || die "uv $UV_VERSION is needed"

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
app="$(cd "$app" && pwd)"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
[[ -z "$(ls -A "$out")" ]] || die "$out is not empty; a build's files belong together"
cd "$root"

version="$(cat VERSION)"
commit="$(git rev-parse HEAD)"
id="$version-${commit:0:12}"
build_number="${build_number:-$(git log -1 --format=%ct)}"
info="$here/bundle_info.py"
work="$(mktemp -d)"
smoke_pid=""
cleanup() {
  if [[ -n "$smoke_pid" ]] && kill -0 "$smoke_pid" 2> /dev/null; then
    "${py:-false}" -I -m alphaavatar.host.main host stop > /dev/null 2>&1 || kill "$smoke_pid" || true
    wait "$smoke_pid" 2> /dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

bundle="$work/AlphaAvatar.app"
contents="$bundle/Contents"
runtime="$contents/Resources/runtime"
mkdir -p "$contents/MacOS" "$runtime/share/alphaavatar"

echo "==> Python $PYTHON_VERSION"
UV_PYTHON_INSTALL_DIR="$work/pythons" uv python install --no-bin "$PYTHON_VERSION"
cp -a "$work/pythons/cpython-$PYTHON_VERSION-macos-aarch64-none" "$runtime/python"
py="$runtime/python/bin/python3"
"$py" -I scripts/maintenance/version.py check ${release:+--tag "$release"} \
  || die "VERSION, the packages' versions and the tag must agree: scripts/maintenance/version.py"
uv export --locked --only-group build --no-emit-workspace --no-hashes \
  --output-file "$work/build-constraints.txt" > /dev/null

echo "==> The Host, Agents and Core, and base.txt's packages"
for member in avatar-core avatar-agents avatar-host; do
  uv build --quiet --wheel --no-sources --python "$py" --build-constraints \
    "$work/build-constraints.txt" --out-dir "$work/wheels" "$member"
done
"$py" -I packaging/linux/catalog.py base "$root" > "$work/base-requirements.txt"
install=(uv pip install --quiet --python "$py" --break-system-packages --no-deps)
"${install[@]}" --compile-bytecode --require-hashes -r "$work/base-requirements.txt"
"${install[@]}" --compile-bytecode "$work"/wheels/alpha_avatar_{host,agents,core}-*.whl

echo "==> The App's Web export and the manifest"
cp -R "$app" "$runtime/share/alphaavatar/app"
"$py" -I - "$runtime" "$id" "$version" "$commit" "$release" "$PYTHON_VERSION" "$UV_VERSION" \
  "$(shasum -a 256 < uv.lock | cut -d' ' -f1)" "$bundle_id" "$build_number" <<'PY'
import json, sys
from importlib import metadata
from pathlib import Path
runtime, id, version, commit, release, python, uv, lock, bundle_id, build_number = sys.argv[1:]
site = sorted((Path(runtime) / "python" / "lib").glob("python3.*/site-packages"))
packages = {d.metadata["Name"]: d.version for d in metadata.distributions(path=[str(site[0])])}
held = {n: v for n, v in packages.items() if n.startswith("alpha-avatar-")}
assert held and all(v == version for v in held.values()), (version, held)
manifest = {
    "id": id, "version": version, "build_number": build_number, "commit": commit,
    "release": release or None, "platform": "macos-arm64", "bundle_id": bundle_id,
    "python": python, "uv": uv,
    "uv_lock_sha256": lock, "packages": dict(sorted(packages.items(), key=lambda i: i[0].lower())),
}
path = Path(runtime) / "share" / "alphaavatar" / "manifest.json"
path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
PY

echo "==> The application"
swift build -c release --arch arm64 --product AlphaAvatar --package-path "$here/AlphaAvatar" --scratch-path "$work/swift"
cp "$work/swift/arm64-apple-macosx/release/AlphaAvatar" "$contents/MacOS/AlphaAvatar"
cp "$here/Resources/AlphaAvatar.icns" "$contents/Resources/AlphaAvatar.icns"
"$py" -I "$info" plist "$here/Info.plist" "$contents/Info.plist" \
  --bundle-id "$bundle_id" --version "$version" --build "$build_number" \
  || die "the build information is not what Apple accepts (bundle_info.py)"
plutil -lint "$contents/Info.plist" > /dev/null

echo "==> Signing"
if [[ -n "$identity" ]]; then
  # Inside out: every executable and library of the runtime, then the application.
  sign=(codesign --force --timestamp --options runtime --entitlements "$here/runtime.entitlements" --sign "$identity")
  while IFS= read -r -d '' binary; do
    if file -b "$binary" | grep -q "Mach-O"; then "${sign[@]}" "$binary"; fi
  done < <(find "$runtime" -type f \( -name "*.so" -o -name "*.dylib" -o -perm -u+x \) -print0)
  "${sign[@]}" "$bundle"
  codesign --verify --deep --strict "$bundle"
else
  echo "No --identity: signed ad hoc, a development build (not an installable delivery)"
  codesign --force --deep --sign - "$bundle"
fi

echo "==> Check the bundle from outside the checkout"
"$py" -I "$info" check "$bundle" "$runtime/share/alphaavatar/manifest.json"
"$contents/MacOS/AlphaAvatar" --self-check
smoke="$work/smoke"
mkdir -p "$smoke/home/settings/host"
printf 'management:\n  local_port: 0\n' > "$smoke/home/settings/host/settings.yaml"
export ALPHAAVATAR_HOME="$smoke/home" ALPHAAVATAR_MODEL_OFFLINE=1
(cd / && "$py" -I -m alphaavatar.host.main host locate) > "$smoke/located.json"
(cd / && exec "$py" -I -m alphaavatar.host.main host start) > "$smoke/host.log" 2>&1 &
smoke_pid=$!
for _ in $(seq 1 150); do
  [[ -f "$smoke/home/run/host/host.json" ]] && break
  sleep 0.2
done
"$py" -I - "$smoke/home/run/host/host.json" <<'PY' || { cat "$smoke/host.log" >&2; exit 1; }
import json, sys, time, urllib.request
for _ in range(50):
    try:
        local = json.load(open(sys.argv[1]))["local"]
        page = urllib.request.urlopen(local + "/pair", timeout=5).read().decode()
        break
    except (OSError, KeyError, ValueError):
        time.sleep(0.2)
assert "/_expo/static/js/web/" in page, page[:300]
print("The bundled Host's local entry serves the App:", local)
PY
"$py" -I -m alphaavatar.host.main host stop > /dev/null
wait "$smoke_pid" || true
smoke_pid=""
unset ALPHAAVATAR_HOME

echo "==> Archive"
name="AlphaAvatar-$id-macos-arm64.zip"
(cd "$work" && ditto -c -k --keepParent "AlphaAvatar.app" "$out/$name")
cp "$runtime/share/alphaavatar/manifest.json" "$out/alphaavatar-macos-arm64.manifest.json"
# What the archive holds is the build its manifest describes (its name too).
ditto -x -k "$out/$name" "$work/archived"
"$py" -I "$info" check "$work/archived/AlphaAvatar.app" "$out/alphaavatar-macos-arm64.manifest.json" --archive "$name"
(cd "$out" && shasum -a 256 "$name" alphaavatar-macos-arm64.manifest.json > SHA256SUMS)
echo "Built $out/$name"
