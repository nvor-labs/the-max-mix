#!/usr/bin/env bash
# What GitLab Runner runs for each job, as root (its custom executor, https://docs.gitlab.com/runner/executors/custom/):
#
#   gitlab-job.sh prepare REPOSITORY   refuses the job unless check-signature.sh lets its commit in
#   gitlab-job.sh run SCRIPT STAGE     runs one of the job's scripts as the user runner
#   gitlab-job.sh cleanup              removes what the job left, whether it ran or not
#
# A job can set variables, but they arrive here with CUSTOM_ENV_ in front, and its commit is read from GitLab's own answer
# (JOB_RESPONSE_FILE), so a job has no say in which commit is checked.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
approved=/run/mac-runner/approved
builds=/var/lib/mac-runner/builds

this_job() { jq --exit-status --raw-output '"\(.id) \(.git_info.sha)"' "$JOB_RESPONSE_FILE"; }

prepare() {
  local job
  rm -f "$approved"
  job=$(this_job)
  if ! "$here/check-signature.sh" "$1" "$here/allowed_signers" "${job#* }"; then
    echo 'To approve it, sign a tag on that commit, push it to GitHub and retry this job (scripts/mac-runner/README.md).' >&2
    exit "$BUILD_FAILURE_EXIT_CODE"
  fi
  install -d -o runner -g runner "$builds"
  install -d "$(dirname "$approved")"
  echo "$job" > "$approved"
}

run() {
  # GitLab Runner should not get here after a refused job. This makes sure.
  if [[ ! -f $approved || $(< "$approved") != "$(this_job)" ]]; then
    echo 'This job was not approved' >&2
    exit "$SYSTEM_FAILURE_EXIT_CODE"
  fi
  # Only root can read the script, so root opens it.
  # shellcheck disable=SC2024
  sudo --user=runner --set-home bash < "$1" || exit "$BUILD_FAILURE_EXIT_CODE"
}

cleanup() {
  rm -f "$approved"
  pkill --signal KILL --uid runner || true
  # Not into a file system a build that was stopped left mounted.
  [[ ! -d $builds ]] || find "$builds" -xdev -mindepth 1 -delete
}

case ${1:-} in
  prepare | run | cleanup) "$@" ;;
  *)
    echo "usage: gitlab-job.sh prepare REPOSITORY | run SCRIPT STAGE | cleanup" >&2
    exit 2
    ;;
esac
