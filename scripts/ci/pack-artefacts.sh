#!/usr/bin/env bash
# Packs what a bundle gets from the repository, for image/build.sh bundle: the built web app (web/dist, `npm run build`)
# with its config.json, the server's sources with its packages, and what the two share.
#
#   scripts/ci/pack-artefacts.sh <countdown> <version> <artefacts.tar.zst>
#
# <countdown> is dev or production, and <version> the release's tag, or nothing for a build that is not one. Run it at
# the top of the repository. GitHub's bundle.yml and GitLab's pipeline both pack with it.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <countdown> <version> <artefacts.tar.zst>" >&2
  exit 1
fi
countdown=$1
version=$2
archive=$3

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

cp -R web/dist "$out/app"
# What differs between channels is config.json beside index.html (web/src/config/runtimeConfig.ts): which
# countdown-server the app uses, and the release it is. A promotion swaps it for a stable release.
image/build.sh app-config "$countdown" "${version:-dev}" > "$out/app/config.json"
git ls-files -z server/src | grep -zv -e '\.test\.ts$' -e '/imager-fixtures/' -e '/test-fixtures/' -e '/fixtures\.ts$' \
  | xargs -0 cp --parents --target-directory="$out"
cp server/package.json server/package-lock.json "$out/server/"
git ls-files -z shared/src | grep -zv -e '\.test\.ts$' | xargs -0 cp --parents --target-directory="$out"
# The server's packages are plain JavaScript, so they install on any machine for the Pi.
(cd "$out/server" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
# Started without its argument, the service loads every file it needs, says how to start it and ends.
loaded=$(KIOSK_NAME_FILE=server/src/test-fixtures/kiosk-name node "$out/server/src/kiosk-server.ts" 2>&1 || true)
grep --quiet '^Usage: ' <<< "$loaded" || {
  echo "$loaded"
  exit 1
}
tar --create --zstd --file="$archive" --directory="$out" .
