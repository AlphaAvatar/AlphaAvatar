#!/usr/bin/env bash
# Notarize and staple a Developer ID signed build (build.sh --identity): the archive sent to
# Apple's notary service, the ticket stapled to the application, the archive made again.
#
#   packaging/macos/notarize.sh DIR
#
# Credentials never come from the repository: App Store Connect API key values in the
# environment (NOTARY_KEY_PATH: the .p8 file; NOTARY_KEY_ID; NOTARY_ISSUER), as CI's secrets
# provide them. Without them it says so and does nothing: no build is notarized by default.
set -euo pipefail
die() { echo "Error: $*" >&2; exit 1; }
dir="${1:?the directory build.sh wrote}"
if [[ -z "${NOTARY_KEY_PATH:-}" || -z "${NOTARY_KEY_ID:-}" || -z "${NOTARY_ISSUER:-}" ]]; then
  echo "No notary credentials (NOTARY_KEY_PATH, NOTARY_KEY_ID, NOTARY_ISSUER): not notarized"
  exit 0
fi
archive="$(ls "$dir"/AlphaAvatar-*-macos-arm64.zip)" || die "no build in $dir"
xcrun notarytool submit "$archive" --key "$NOTARY_KEY_PATH" --key-id "$NOTARY_KEY_ID" \
  --issuer "$NOTARY_ISSUER" --wait
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
ditto -x -k "$archive" "$work"
xcrun stapler staple "$work/AlphaAvatar.app"
spctl --assess --type execute --verbose "$work/AlphaAvatar.app"
rm "$archive"
(cd "$work" && ditto -c -k --keepParent "AlphaAvatar.app" "$archive")
(cd "$dir" && shasum -a 256 "$(basename "$archive")" alphaavatar-macos-arm64.manifest.json > SHA256SUMS)
echo "Notarized and stapled: $archive"
