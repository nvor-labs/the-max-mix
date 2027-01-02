#!/usr/bin/env bash
# Sets up a CI runner in a virtual machine of its own (Lima, `brew install lima`). Run it on the Mac (README.md has the order of things). KIND is who sends the
# jobs, github or gitlab, and each has a machine of its own. The third KIND, oracle, takes GitLab's jobs on an instance at
# Oracle Cloud, which is there already and which `ssh oracle-build` reaches. The fourth, checks, is a machine on the Mac
# for GitLab's checks, which has no part in a release (checks-machine.sh):
#
#   setup.sh create github           makes the machine, sets it up and checks it; it is not a runner yet
#   setup.sh create gitlab KEY.pub   the same, for a runner that only takes commits signed with this SSH key
#   setup.sh create oracle KEY.pub   the same, on the instance at Oracle
#   setup.sh create checks           makes the machine for the checks, which take any commit
#   setup.sh check KIND              checks the machine again: what its jobs need works, and what they must not reach
#                                    they cannot
#   setup.sh register KIND           checks it, then registers it with GitHub or GitLab, which asks for the token, and
#                                    starts it
#   setup.sh update KIND             copies these scripts to the machine again, after a change to them, restarts it
#                                    and checks it; the keys that let commits in stay as they are
#   setup.sh trust gitlab|oracle KEY.pub [KEY.pub...]
#                                    replaces the keys that let commits in with these, SSH keys or passkeys, and
#                                    checks the machine; it names them all, as those left out are no longer trusted
set -euo pipefail
# cspell:ignore copyfile runnergroup limactl

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
org=https://github.com/nvor-labs
# The runner group and the label, which no other runner has: Devi's on the same Mac are mac-mini. Without the default
# labels, a job that asks for self-hosted alone does not come here.
group=mac-builds
label=mac-builds

usage() {
  sed -n '2,/^set /p' "${BASH_SOURCE[0]}" | sed '$d' >&2
  exit 2
}

# As root. The machine's name is the same in Lima as in GitHub's and GitLab's lists of runners, and at Oracle it is ssh's.
in_machine() {
  if [[ $kind == oracle ]]; then
    # ssh gives the other side one line, so each word is quoted for it. A terminal is for what asks for something.
    local command tty=-T
    command="sudo $(printf '%q ' "$@")"
    [[ ! -t 0 ]] || tty=-t
    # shellcheck disable=SC2029
    ssh "$tty" "$machine" "$command"
    return
  fi
  limactl shell --workdir / "$machine" sudo "$@"
}

restart() {
  if [[ $kind == oracle ]]; then
    restart_oracle
    return
  fi
  limactl stop "$machine"
  limactl start --tty=false "$machine"
}

# Waits until ssh answers from another start of the system, for five minutes at most.
restart_oracle() {
  local before now tries
  before=$(ssh -n "$machine" cat /proc/sys/kernel/random/boot_id)
  ssh -n "$machine" sudo systemctl reboot || true
  for ((tries = 0; tries < 60; tries++)); do
    sleep 5
    now=$(ssh -n -o ConnectTimeout=5 "$machine" cat /proc/sys/kernel/random/boot_id 2> /dev/null) || continue
    [[ $now == "$before" ]] || return 0
  done
  echo "$machine did not come back after its restart" >&2
  return 1
}

# Piped in, since the machine has no folder of the Mac's. COPYFILE_DISABLE keeps macOS's ._ files out.
copy() {
  local files=(machine.sh job-started.sh gitlab-job.sh check-signature.sh)
  [[ $kind != checks ]] || files=(checks-machine.sh)
  COPYFILE_DISABLE=1 tar -C "$here" -cf - "${files[@]}" \
    | in_machine sh -c 'mkdir -p /opt/mac-runner && tar --no-same-owner -xf - -C /opt/mac-runner'
}

# awk gives each file a newline at its end, so that two keys never share a line.
send_keys() {
  awk 1 "$@" | in_machine "$script" trust "$kind"
}

# Takes effect with the next job, without a restart.
trust() {
  local key
  [[ $signed && $# -gt 0 ]] || usage
  for key; do
    [[ $key == *.pub ]] || usage
    if [[ ! -r $key ]]; then
      echo "No such file: $key" >&2
      exit 1
    fi
  done
  send_keys "$@"
  check
}

create() {
  local key=${1:-}
  if [[ $signed ]]; then
    [[ $key == *.pub ]] || usage
    ssh-keygen -l -f "$key"
  fi
  [[ $kind == oracle ]] || make_machine
  copy
  in_machine "$script" setup "$kind"
  # After the setup, which is what installs ssh-keygen if the image came without it.
  [[ ! $signed ]] || send_keys "$key"
  restart
  check
}

make_machine() {
  # A machine with a kernel of its own, since the image build needs loop devices, which a container on a shared kernel
  # does not get. Plain: no folder of the Mac's, no forwarded ports and no SSH agent. The disk is a ceiling, and so is
  # the memory, but what the machine has once used it keeps until it restarts, which it does by itself when it has
  # been idle (machine.sh idle). It starts again when the Mac does.
  limactl create --name="$machine" --tty=false --vm-type=vz --plain --cpus=8 --memory=12 --disk=100 template:ubuntu-26.04
  limactl start --tty=false "$machine"
  limactl autostart enable "$machine"
}

check() {
  in_machine "$script" check "$kind"
}

# Restarts the machine, so not while a job is under way.
update() {
  copy
  in_machine "$script" update "$kind"
  restart
  check
}

register() {
  check
  if [[ $kind != github ]]; then
    in_machine "$script" register_gitlab
    return
  fi
  # config.sh asks for the token itself, so it is in no command line, file or shell history.
  in_machine sudo --user=runner --set-home sh -c "cd /home/runner/actions-runner && ./config.sh --url $org --runnergroup $group \
    --name $machine --labels $label --no-default-labels --work _work"
  in_machine "$script" start
}

kind=${2:-}
script=/opt/mac-runner/machine.sh
# Whether the runner only takes commits signed with a key it trusts.
signed=
case $kind in
  github) machine=mac-runner ;;
  gitlab) machine=mac-runner-gitlab signed=yes ;;
  oracle) machine=oracle-build signed=yes ;;
  checks) machine=mac-checks script=/opt/mac-runner/checks-machine.sh ;;
  *) usage ;;
esac
case $1 in
  create | check | register | update | trust) "$1" "${@:3}" ;;
  *) usage ;;
esac
