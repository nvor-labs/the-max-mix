#!/usr/bin/env bash
# Puts the signature GitLab's wizard job made (scripts/ci/sign-wizard.sh) on GitHub's release of the same tag, beside
# the wizard it signs, as wizard-<tag>.tar.gz.sigstore.json, in two steps so that no secret is held while waiting:
#
#   scripts/ci/publish-signature.sh wait <tag> <wizard.tar.gz>
#   scripts/ci/publish-signature.sh upload <tag> <wizard.tar.gz.sigstore.json>
#
# `wait` waits for GitHub's release to be complete (its bundle.txt goes up last), for WAIT_MINUTES at most, and fails
# unless the wizard on it is byte for byte the one built here: the signature is of these bytes and no others.
# `upload` puts the signature there with the token in $GITHUB_RELEASE_TOKEN, which may write the repository's contents,
# replacing one an earlier run left. The token is in no command line.
# countdown-server takes a wizard on this signature where GitHub's attestation does not hold up.
set -euo pipefail
# cspell:ignore redir sigstore

repository=nvor-labs/the-max-mix
if [[ $# -ne 3 || ($1 != wait && $1 != upload) ]]; then
  echo "Usage: $0 wait <tag> <wizard.tar.gz> | upload <tag> <wizard.tar.gz.sigstore.json>" >&2
  exit 1
fi
command=$1
tag=$2
file=$3
releases=https://github.com/$repository/releases/download/$tag
name=wizard-$tag.tar.gz.sigstore.json

wait_for_release() {
  local tries theirs ours
  fetch() { curl --proto =https --proto-redir =https --fail --silent --show-error --location "$@"; }
  tries=$((${WAIT_MINUTES:-60} * 2))
  until fetch --output /dev/null "$releases/bundle.txt" 2> /dev/null; do
    if ((--tries <= 0)); then
      echo "GitHub has no complete release $tag to put the signature on" >&2
      exit 1
    fi
    sleep "${WAIT_SECONDS:-30}"
  done
  theirs=$(fetch --retry 3 "$releases/wizard-$tag.tar.gz" | sha256sum | cut -d' ' -f1)
  ours=$(sha256sum < "$file" | cut -d' ' -f1)
  if [[ $theirs != "$ours" ]]; then
    echo "GitHub's wizard for $tag ($theirs) is not the one signed here ($ours)" >&2
    exit 1
  fi
  echo "GitHub's release $tag has the wizard that was signed here: $ours"
}

upload() {
  local release id old
  if [[ -z ${GITHUB_RELEASE_TOKEN:-} ]]; then
    echo 'No GITHUB_RELEASE_TOKEN' >&2
    exit 1
  fi
  github() {
    printf 'header = "Authorization: Bearer %s"\n' "$GITHUB_RELEASE_TOKEN" \
      | curl --config - --proto =https --fail-with-body --silent --show-error --retry 3 --max-time 60 \
        --header 'Accept: application/vnd.github+json' --header 'X-GitHub-Api-Version: 2022-11-28' "$@"
  }
  release=$(github "https://api.github.com/repos/$repository/releases/tags/$tag")
  id=$(jq --exit-status --raw-output .id <<< "$release")
  old=$(jq --raw-output --arg name "$name" '.assets[] | select(.name == $name) | .id' <<< "$release")
  if [[ -n $old ]]; then
    github --request DELETE "https://api.github.com/repos/$repository/releases/assets/$old" > /dev/null
  fi
  github --header 'Content-Type: application/json' --data-binary "@$file" \
    "https://uploads.github.com/repos/$repository/releases/$id/assets?name=$name" > /dev/null
  echo "Published: $releases/$name"
}

if [[ $command == wait ]]; then
  wait_for_release
else
  upload
fi
