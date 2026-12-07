#!/usr/bin/env bash
# Notarize and staple a Developer ID signed build (build.sh --identity): the archive sent to
# Apple's notary service, the ticket stapled to the application, and the archive made again.
#
#   packaging/macos/notarize.sh DIR
#
# DIR (relative or absolute) is the directory build.sh wrote. The archive there is replaced only
# by a new one made, checked (the ticket validates, the signature verifies, and the application
# in it is the build its manifest describes: build number, version, identifier, archive name) and
# complete beside it, then renamed over it; its sums written the same way. Anything failing
# before leaves the build as it was.
#
# Credentials never come from the repository: App Store Connect API key values in the
# environment (NOTARY_KEY_PATH: the .p8 file; NOTARY_KEY_ID; NOTARY_ISSUER), as CI's secrets
# provide them. Without them it says so and does nothing: no build is notarized by default.
set -euo pipefail
die() { echo "Error: $*" >&2; exit 1; }

[[ $# -eq 1 ]] || die "usage: notarize.sh DIR"
[[ -d "$1" ]] || die "no directory $1"
dir="$(cd "$1" && pwd -P)"
here="$(cd "$(dirname "$0")" && pwd -P)"
if [[ -z "${NOTARY_KEY_PATH:-}" || -z "${NOTARY_KEY_ID:-}" || -z "${NOTARY_ISSUER:-}" ]]; then
  echo "No notary credentials (NOTARY_KEY_PATH, NOTARY_KEY_ID, NOTARY_ISSUER): not notarized"
  exit 0
fi
shopt -s nullglob
archives=("$dir"/AlphaAvatar-*-macos-arm64.zip)
shopt -u nullglob
[[ ${#archives[@]} -eq 1 ]] || die "expected one build in $dir, found ${#archives[@]}"
archive="${archives[0]}"
name="$(basename "$archive")"

work="$(mktemp -d)"
fresh="$dir/.$name.new"
sums="$dir/.SHA256SUMS.new"
trap 'rm -rf "$work"; rm -f "$fresh" "$sums"' EXIT

xcrun notarytool submit "$archive" --key "$NOTARY_KEY_PATH" --key-id "$NOTARY_KEY_ID" \
  --issuer "$NOTARY_ISSUER" --wait
ditto -x -k "$archive" "$work/app"
xcrun stapler staple "$work/app/AlphaAvatar.app"
spctl --assess --type execute --verbose "$work/app/AlphaAvatar.app"

# The new archive, beside the one it replaces (one file system: the rename below is atomic),
# checked as a person's Mac will open it before anything is replaced.
(cd "$work/app" && ditto -c -k --keepParent "AlphaAvatar.app" "$fresh")
ditto -x -k "$fresh" "$work/check"
xcrun stapler validate "$work/check/AlphaAvatar.app"
codesign --verify --deep --strict "$work/check/AlphaAvatar.app"
python3 -I "$here/bundle_info.py" check "$work/check/AlphaAvatar.app" "$dir/alphaavatar-macos-arm64.manifest.json" --archive "$name" \
  || die "the notarized application is not the build its manifest describes"

cp "$fresh" "$work/$name" # Its sums computed under its own name
(cd "$work" && cp "$dir/alphaavatar-macos-arm64.manifest.json" . && shasum -a 256 "$name" alphaavatar-macos-arm64.manifest.json) > "$sums"
mv -f "$fresh" "$archive"
mv -f "$sums" "$dir/SHA256SUMS"
echo "Notarized and stapled: $archive"
