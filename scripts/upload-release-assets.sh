#!/usr/bin/env bash
# Uploads a release's large files side by side, each replacing the release's file of that name:
#
#   scripts/upload-release-assets.sh <tag> <file>...
#
# GitHub's uploads now and then crawl on one connection (1.2 GB took 12 minutes instead of one) while the next one is
# fast again. So a file that is slower than MIN_MIB_PER_SECOND is stopped and sent again on a new connection. The last
# attempt gets as long as it needs, so that a day when every upload is slow still ends in a release. It logs how long
# each took. It fails if any file did not go up, once the others are done. gh needs GH_TOKEN and GH_REPO.
# MIN_MIB_PER_SECOND in the environment says what slow is where the line itself is slower than GitHub's runners have.
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <tag> <file>..." >&2
  exit 1
fi
tag=$1
shift

ATTEMPTS=3
# About half of what a slow but steady upload gets with another beside it, from one of GitHub's runners.
MIN_MIB_PER_SECOND=${MIN_MIB_PER_SECOND:-8}
if [[ ! $MIN_MIB_PER_SECOND =~ ^[1-9][0-9]*$ ]]; then
  echo "MIN_MIB_PER_SECOND is a whole number above 0, got: $MIN_MIB_PER_SECOND" >&2
  exit 1
fi
# On top of that, for small files and for GitHub to answer once it has everything.
GRACE_SECONDS=60

upload() {
  local file=$1 name=${1##*/} mib limit attempt started seconds status
  mib=$(($(wc -c < "$file") / 1048576))
  limit=$((GRACE_SECONDS + mib / MIN_MIB_PER_SECOND))
  for ((attempt = 1; attempt <= ATTEMPTS; attempt++)); do
    # --clobber also takes away what a stopped attempt left on the release.
    local command=(gh release upload "$tag" "$file" --clobber)
    if ((attempt < ATTEMPTS)); then
      command=(timeout --kill-after=10 "$limit" "${command[@]}")
    fi
    started=$SECONDS
    status=0
    "${command[@]}" || status=$?
    seconds=$((SECONDS - started))
    if ((status == 0)); then
      echo "Uploaded $name: $mib MiB in ${seconds}s ($((mib / (seconds > 0 ? seconds : 1))) MiB/s), attempt $attempt"
      return 0
    fi
    # 124 is timeout's own exit code.
    if ((status == 124)); then
      echo "::warning::$name was not up after ${limit}s (attempt $attempt of $ATTEMPTS): trying a new connection"
    else
      echo "::warning::Uploading $name failed after ${seconds}s (attempt $attempt of $ATTEMPTS, exit code $status)"
    fi
  done
  echo "::error::$name could not be uploaded to $tag"
  return 1
}

uploads=()
for file in "$@"; do
  upload "$file" &
  uploads+=("$!")
done
# One at a time: waiting for several gives only the last one's exit code.
failed=0
for pid in "${uploads[@]}"; do
  wait "$pid" || failed=1
done
exit "$failed"
