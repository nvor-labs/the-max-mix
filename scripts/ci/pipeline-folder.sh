#!/usr/bin/env bash
# The folder on the runner's disk where a GitLab pipeline's jobs hand each other what is too big to send to GitLab and
# back: the base layer's link, the bundle, the promoted bundle and the cards.
#
#   scripts/ci/pipeline-folder.sh make <folder>     makes it, and removes those that pipelines of a day ago left
#   scripts/ci/pipeline-folder.sh remove <folder>   removes it, once every job has passed
#
# <folder> is /var/cache/the-max-mix/pipelines/<pipeline id> and nothing else, since what is in it is root's and goes
# with sudo.
set -euo pipefail
# cspell:ignore mmin

folder=${2:-}
if [[ $# -ne 2 || ! $folder =~ ^/var/cache/the-max-mix/pipelines/[0-9]+$ ]]; then
  echo "Usage: $0 make|remove /var/cache/the-max-mix/pipelines/<pipeline id>" >&2
  exit 1
fi

case $1 in
  make)
    mkdir -p "$folder"
    sudo find "$(dirname "$folder")" -mindepth 1 -maxdepth 1 -mmin +1440 -exec rm -rf {} +
    ;;
  remove) sudo rm -rf "$folder" ;;
  *)
    echo "Usage: $0 make|remove <folder>" >&2
    exit 1
    ;;
esac
