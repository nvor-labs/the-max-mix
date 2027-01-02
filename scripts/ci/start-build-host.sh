#!/usr/bin/env bash
# Turns on GitLab's build host at Oracle Cloud, which stops itself when it has been idle (scripts/mac-runner/README.md):
#
#   scripts/ci/start-build-host.sh <instance OCID>
#
# The oci command finds its login in the OCI_CLI_* variables. A host that is stopping cannot be started yet, so this
# waits for that. One that is on already may be about to stop for want of a job, before GitLab has sent it this one, so
# this looks again for ten minutes. A host that has just been started waits a quarter of an hour for a job by itself.
set -euo pipefail
# cspell:ignore OCID

if [[ $# -ne 1 || -z $1 ]]; then
  echo "Usage: $0 <instance OCID>" >&2
  exit 2
fi
instance=$1

state=
for ((look = 0; look < 40; look++)); do
  ((look == 0)) || sleep 15
  # One answer that does not come is no reason to give up.
  state=$(oci compute instance get --instance-id "$instance" --query 'data."lifecycle-state"' --raw-output) || state=unknown
  echo "The build host is $state"
  if [[ $state == STOPPED ]] \
    && oci compute instance action --instance-id "$instance" --action START --query 'data."lifecycle-state"' --raw-output; then
    exit 0
  fi
done
if [[ $state != RUNNING ]]; then
  echo "The build host did not start: it is $state" >&2
  exit 1
fi
