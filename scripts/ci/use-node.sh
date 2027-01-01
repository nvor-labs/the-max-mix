#!/usr/bin/env bash
# Prints the bin folder of the Node.js that .nvmrc names, for a runner that keeps its disk:
#
#   PATH=$(scripts/ci/use-node.sh <folder>):$PATH
#
# The newest release of .nvmrc's major version, as GitHub's setup-node takes it, kept in <folder>/<version> and
# downloaded from nodejs.org only when it is not there, checked against the sha256 that nodejs.org lists for it.
set -euo pipefail
# cspell:ignore redir

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <folder>" >&2
  exit 1
fi
kept=$1
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

fetch() {
  curl --proto =https --proto-redir =https --fail --silent --show-error --location --retry 3 "$@"
}

major=$(tr -d 'v[:space:]' < "$here/../../.nvmrc")
case $(uname -m) in
  aarch64 | arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *)
    echo "No Node.js for $(uname -m)" >&2
    exit 1
    ;;
esac
line=$(fetch "https://nodejs.org/dist/latest-v$major.x/SHASUMS256.txt" | grep " node-v[0-9.]*-linux-$arch\.tar\.xz\$")
sha=${line%% *}
file=${line##* }
version=${file#node-}
version=${version%-linux-*}
if [[ ! $version =~ ^v$major\.[0-9]+\.[0-9]+$ || ! $sha =~ ^[0-9a-f]{64}$ ]]; then
  echo "nodejs.org lists no Node.js $major for linux-$arch" >&2
  exit 1
fi

if [[ ! -x $kept/$version/bin/node ]]; then
  mkdir -p "$kept"
  work=$(mktemp -d "$kept/.download.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  fetch --output "$work/$file" "https://nodejs.org/dist/$version/$file"
  echo "$sha  $work/$file" | sha256sum --check --strict --quiet - >&2
  mkdir "$work/node"
  tar --extract --xz --file="$work/$file" --directory="$work/node" --strip-components=1 --no-same-owner
  # Another job may have put it there meanwhile.
  [[ -x $kept/$version/bin/node ]] || mv "$work/node" "$kept/$version"
  # Releases of a month ago and more, which nothing asks for again.
  find "$kept" -mindepth 1 -maxdepth 1 -mtime +30 ! -name "$version" -exec rm -rf {} +
  echo "Installed Node.js $version" >&2
fi
echo "$kept/$version/bin"
