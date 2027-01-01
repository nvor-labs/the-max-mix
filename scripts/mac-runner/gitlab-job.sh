#!/usr/bin/env bash
# What GitLab Runner runs for each job, as root (its custom executor, https://docs.gitlab.com/runner/executors/custom/):
#
#   gitlab-job.sh prepare REPOSITORY   refuses the job unless check-signature.sh lets its commit in
#   gitlab-job.sh run SCRIPT STAGE     runs one of the job's scripts as the user runner
#   gitlab-job.sh cleanup              removes what the job left, whether it ran or not
#
# A job can set variables, but they arrive here with CUSTOM_ENV_ in front, and its commit is read from GitLab's own answer
# (JOB_RESPONSE_FILE), so a job has no say in which commit is checked.
#
# Several jobs may run at once (concurrent in the runner's config.toml), so each has its own approval, named by its id,
# and its own processes: every script runs in a systemd scope with the job's id in its name, and cleanup ends those
# scopes and no others. GitLab Runner gives each job that runs beside another a folder of its own for its checkout.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# MAC_RUNNER_ROOT is for the tests (scripts/gitlab-job.test.ts), which are not root.
approved=${MAC_RUNNER_ROOT:-}/run/mac-runner/approved
builds=${MAC_RUNNER_ROOT:-}/var/lib/mac-runner/builds
cache=${MAC_RUNNER_ROOT:-}/var/lib/mac-runner/cache

# The job's id and its commit, both from GitLab.
this_job() { jq --exit-status --raw-output '"\(.id) \(.git_info.sha)"' "$JOB_RESPONSE_FILE"; }

prepare() {
  rm -f "$approved/$id"
  if ! "$here/check-signature.sh" "$1" "$here/allowed_signers" "$commit"; then
    echo 'To approve it, sign a tag on that commit, push it to GitHub and retry this job (scripts/mac-runner/README.md).' >&2
    exit "$BUILD_FAILURE_EXIT_CODE"
  fi
  install -d -o runner -g runner "$builds" "$cache"
  install -d "$approved"
  echo "$commit" > "$approved/$id"
  # For machine.sh idle, which restarts a machine that has run a job and then none for a while.
  touch "$(dirname "$approved")/used"
}

run() {
  # GitLab Runner should not get here after a refused job. This makes sure.
  if [[ ! -f $approved/$id || $(< "$approved/$id") != "$commit" ]]; then
    echo 'This job was not approved' >&2
    exit "$SYSTEM_FAILURE_EXIT_CODE"
  fi
  # Only root can read the script, so root opens it. The scope holds whatever the script starts, as root too, until
  # cleanup.
  # shellcheck disable=SC2024
  systemd-run --scope --quiet --collect --unit="mac-runner-job-$id-$2-$$" \
    sudo --user=runner --set-home bash < "$1" || exit "$BUILD_FAILURE_EXIT_CODE"
}

# Empties a folder of the job's, if it is one inside the builds folder: the job itself says where its checkout is.
empty() {
  local folder
  [[ -d $1 ]] || return 0
  folder=$(realpath "$1")
  # Not into a file system a build that was stopped left mounted.
  if [[ $folder == "$(realpath "$builds")"/* ]]; then
    find "$folder" -xdev -mindepth 1 -delete
  fi
}

cleanup() {
  rm -f "$approved/$id"
  [[ ! -d $(dirname "$approved") ]] || touch "$(dirname "$approved")/used"
  systemctl kill --signal=KILL "mac-runner-job-$id-*.scope" 2> /dev/null || true
  if [[ -n ${CUSTOM_ENV_CI_PROJECT_DIR:-} ]]; then
    empty "$CUSTOM_ENV_CI_PROJECT_DIR"
    empty "$CUSTOM_ENV_CI_PROJECT_DIR.tmp"
  fi
  # With no other job under way, everything goes, whatever a job said about its folder.
  if [[ -d $builds && -z $(ls -A "$approved" 2> /dev/null) ]]; then
    find "$builds" -xdev -mindepth 1 -delete
  fi
}

case ${1:-} in
  prepare | run | cleanup)
    job=$(this_job)
    id=${job% *}
    commit=${job#* }
    if [[ ! $id =~ ^[0-9]+$ ]]; then
      echo 'GitLab gave no job id' >&2
      exit "$SYSTEM_FAILURE_EXIT_CODE"
    fi
    "$@"
    ;;
  *)
    echo "usage: gitlab-job.sh prepare REPOSITORY | run SCRIPT STAGE | cleanup" >&2
    exit 2
    ;;
esac
