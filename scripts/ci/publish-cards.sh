#!/usr/bin/env bash
# Publishes a stable release's cards for Raspberry Pi Imager from GitLab's pipeline:
#
#   scripts/ci/publish-cards.sh <stable tag> <commit> <cards>
#
# <cards> is image/build.sh card's output. The cards go on one rolling pre-release, flash-image, and the address of
# Imager's list there never changes. They go up under new names before the list that names them, so a list read in the
# meantime still finds the cards it names, and those it no longer names go once it is up. It is a pre-release so that it
# is never the latest release, which stable Pis follow. <commit> is what its tag is put on when it is not there yet.
# Only the latest release's cards go up. So a promotion whose cards failed and are tried again after a newer one, or
# after the Pis were rolled back, leaves the flash image as it is. GitHub can go on naming the release before as the
# latest for a while after this one is published, so it gets five minutes to catch up. gh reads GH_TOKEN, which may
# write the repository's contents, and GH_REPO. Run it at the top of the repository.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <stable tag> <commit> <cards>" >&2
  exit 1
fi
stable=$1
commit=$2
cards=$3
channel=flash-image
list=$cards/the-max-mix.rpi-imager-manifest

if [[ -z ${GH_TOKEN:-} || -z ${GH_REPO:-} ]]; then
  echo 'No GH_TOKEN or no GH_REPO' >&2
  exit 1
fi
downloads=https://github.com/$GH_REPO/releases/download/$channel

# What the list names is what goes up, and has to be where the list says.
urls=$(jq --exit-status --raw-output '.os_list[].url' "$list")
files=()
while IFS= read -r url; do
  file=$cards/${url##*/}
  if [[ $url != "$downloads/${url##*/}" || ! -f $file ]]; then
    echo "Imager's list names a card that would not be there: $url" >&2
    exit 1
  fi
  files+=("$file")
done <<< "$urls"

check_latest() {
  local latest
  latest=$(scripts/ci/latest-release.sh)
  if [[ $latest != "$stable" ]]; then
    echo "The latest release is $latest, not $stable, so the flash image stays as it is." >&2
    exit 1
  fi
}

for ((waits = 0; waits < 10; waits++)); do
  if [[ $(scripts/ci/latest-release.sh) == "$stable" ]]; then
    break
  fi
  sleep 30
done
check_latest
if ! gh release view "$channel" > /dev/null 2>&1; then
  gh release create "$channel" --target "$commit" --prerelease --latest=false --title 'Flash image' --notes 'Building'
fi
scripts/upload-release-assets.sh "$channel" "${files[@]}"
# Once more, as the cards take minutes to go up. The next promotion takes away those that no list came to name.
check_latest
gh release upload "$channel" "$list" --clobber

names=$(gh release view "$channel" --json assets --jq '.assets[].name')
while IFS= read -r name; do
  if [[ $name == *.img.zst && $'\n'$urls$'\n' != *"/$name"$'\n'* ]]; then
    gh release delete-asset "$channel" "$name" --yes < /dev/null
  fi
done <<< "$names"
kiosk='a Max Mix kiosk (Pi 4 and Pi 5, one for each screen that needs its own)'
notes=$(printf '%s\n\n%s\n\n%s\n' \
  "Ready-made A/B flash images for $kiosk, promoted from $stable." \
  "$(jq --raw-output '.os_list[0].description' "$list")" \
  "Imager list: $downloads/${list##*/}")
gh release edit "$channel" --prerelease --latest=false --notes "$notes"
echo "Published: $downloads/${list##*/}"
