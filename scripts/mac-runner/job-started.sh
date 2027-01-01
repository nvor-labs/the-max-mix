#!/usr/bin/env bash
# The runner's own check of every job, before any of its steps (ACTIONS_RUNNER_HOOK_JOB_STARTED). The runner group on
# GitHub already keeps other jobs away; this is for the day that setting is wrong.
# Failing here is not enough, as steps with `if: always()` still run after a failed hook, so a job that should not be here
# takes the whole runner down. `machine.sh start` brings it back.
set -euo pipefail

if [[ $GITHUB_REPOSITORY == nvor-labs/mac-builds && $GITHUB_REF == refs/heads/main \
  && $GITHUB_EVENT_NAME == workflow_dispatch \
  && $GITHUB_ACTOR == nvorkinn && $GITHUB_TRIGGERING_ACTOR == nvorkinn ]]; then
  # For machine.sh idle, which restarts a machine that has run a job and then none for a while.
  sudo install -d /run/mac-runner && sudo touch /run/mac-runner/used
  exit 0
fi

echo "::error::This runner takes no $GITHUB_EVENT_NAME job of $GITHUB_REPOSITORY ($GITHUB_REF) from $GITHUB_ACTOR"
logger --tag mac-runner "Stopped the runner: $GITHUB_EVENT_NAME job of $GITHUB_REPOSITORY ($GITHUB_REF) from $GITHUB_ACTOR"
sudo systemctl kill --signal=KILL 'actions.runner.*'
sleep infinity
