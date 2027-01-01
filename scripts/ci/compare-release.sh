#!/usr/bin/env bash
# Compares what GitLab's pipeline built for a beta tag with what GitHub's release.yml published for it:
#
#   scripts/ci/compare-release.sh <tag> <commit> <work> <wizard.tar.gz>
#
# It waits for GitHub's release to be complete (its bundle.txt goes up last), for WAIT_MINUTES at most, then compares
# the wizard's archive, the version in the app's app.json (the tag, the commit and what the base layer holds) and the
# app's config.json. The bundles themselves are signed with different keys, so they are not compared. It ends with how
# long each of GitHub's jobs took. It fails when something differs.
set -euo pipefail
# cspell:ignore redir fromdate

if [[ $# -ne 4 ]]; then
  echo "Usage: $0 <tag> <commit> <work> <wizard.tar.gz>" >&2
  exit 1
fi
tag=$1
commit=$2
work=$3
wizard=$4
releases=https://github.com/nvor-labs/the-max-mix/releases/download/$tag
api=https://api.github.com/repos/nvor-labs/the-max-mix

fetch() {
  curl --proto =https --proto-redir =https --fail --silent --show-error --location "$@"
}

tries=$((${WAIT_MINUTES:-60} * 2))
until fetch --output /dev/null "$releases/bundle.txt" 2> /dev/null; do
  if ((--tries <= 0)); then
    echo "GitHub has no complete release $tag to compare with" >&2
    exit 1
  fi
  sleep 30
done

theirs=$(mktemp -d)
trap 'rm -rf "$theirs"' EXIT
fetch --retry 3 --output "$theirs/wizard.tar.gz" "$releases/wizard-$tag.tar.gz"
fetch --retry 3 --output "$theirs/app.json" "$releases/the-max-mix-$tag.app.json"
fetch --retry 3 --output "$theirs/app.tar.gz" "$releases/the-max-mix-$tag.app.tar.gz"

differing=0
compare() {
  local what=$1 ours=$2 github=$3
  if [[ $ours == "$github" ]]; then
    echo "same    $what: $ours"
  else
    echo "DIFFERS $what: here $ours, GitHub $github"
    differing=1
  fi
}
sha() { sha256sum < "$1" | cut -d' ' -f1; }
app_config() { tar --extract --gzip --to-stdout --file="$1" app/config.json | jq --sort-keys --compact-output .; }

compare 'wizard sha256' "$(sha "$wizard")" "$(sha "$theirs/wizard.tar.gz")"
compare 'app.json version' "$(jq -r .version "$work/out/the-max-mix.app.json")" "$(jq -r .version "$theirs/app.json")"
compare 'config.json' "$(app_config "$work/out/the-max-mix.app.tar.gz")" "$(app_config "$theirs/app.tar.gz")"

# GitHub's jobs for the same tag, for a look at the times beside this pipeline's.
run=$(fetch "$api/actions/runs?head_sha=$commit&event=push" \
  | jq -r '[.workflow_runs[] | select(.name == "Release")][0].id // empty') || run=
if [[ -n $run ]]; then
  echo "GitHub's Release run $run:"
  fetch "$api/actions/runs/$run/jobs" | jq -r '.jobs[] | select(.started_at and .completed_at)
    | "  \((.completed_at | fromdate) - (.started_at | fromdate))s  \(.name)"' || true
fi
exit "$differing"
