#!/usr/bin/env bash
# Refuses a tag that GitLab's pipeline should not build as a release: one that is not a beta tag, or whose commit is
# not on main, as release.yml's check does on GitHub.
#
#   scripts/ci/check-release-tag.sh <tag> <commit>
#
# main is GitHub's, read from there, not the copy GitLab holds.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <tag> <commit>" >&2
  exit 1
fi
tag=$1
commit=$2
repository=${REPOSITORY:-https://github.com/nvor-labs/the-max-mix.git}

if [[ ! $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+-beta(\.[0-9]+)?$ ]]; then
  echo "A release tag looks like v1.2.3-beta or v1.2.3-beta.2, got: $tag" >&2
  exit 1
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git -C "$work" init --quiet --bare
# The commits alone, with no file in them.
git -C "$work" fetch --quiet --filter=tree:0 --no-tags "$repository" main
if ! git -C "$work" merge-base --is-ancestor "$commit" FETCH_HEAD 2> /dev/null; then
  echo "$tag ($commit) is not on main. Only tag commits on main." >&2
  exit 1
fi
echo "$tag ($commit) is a beta tag on main"
