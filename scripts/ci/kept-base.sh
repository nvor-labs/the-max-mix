#!/usr/bin/env bash
# Gives a bundle its base layer on a runner that keeps its disk, building it only when it is not there:
#
#   scripts/ci/kept-base.sh <folder> <link>
#
# The layers are in <folder>, each under a name made of its inputs, which are those of bundle.yml's cache key: the newest
# Raspberry Pi OS Lite, the package list and its archives, the build script, and the week, so that security updates
# reach the next bundle within seven days. <link> then points at the one to use, which holds base.tar.zst and base.id.
# Run it at the top of the repository, as a user who may sudo.
set -euo pipefail
# cspell:ignore mmin

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <folder> <link>" >&2
  exit 1
fi
folder=$1
link=$2

work=$(mktemp -d)
trap 'sudo rm -rf "$work"' EXIT
image/build.sh upstream > "$work/upstream.json"
os=$(jq --exit-status --raw-output .os.extract_sha256 "$work/upstream.json")
inputs=$(git ls-files --stage image/packages.txt image/rootfs/etc/apt image/build.sh | sha256sum | cut -c1-16)
kept=$folder/image-base-$os-$(date -u +%G-%V)-$inputs

if [[ -d $kept ]]; then
  echo "Kept: $kept"
else
  sudo image/build.sh base "$work/upstream.json" "$work/base"
  sudo mkdir -p "$folder"
  # Those of a day ago and more, and not all of them: a bundle that is being built beside this may read a newer one.
  sudo find "$folder" -mindepth 1 -maxdepth 1 -mmin +1440 -exec rm -rf {} +
  # Moved there only once it is whole.
  sudo mv "$work/base" "$kept"
  echo "Built: $kept"
fi
ln --symbolic --force --no-dereference "$kept" "$link"
