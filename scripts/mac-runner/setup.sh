#!/usr/bin/env bash
# Sets up a CI runner in a virtual machine of its own (Lima, `brew install lima`). Run it on the Mac (README.md has the order of things). KIND is who sends the
# jobs, github or gitlab, and each has a machine of its own:
#
#   setup.sh create github           makes the machine, sets it up and checks it; it is not a runner yet
#   setup.sh create gitlab KEY.pub   the same, for a runner that only takes commits signed with this SSH key
#   setup.sh check KIND              checks the machine again: what the image build needs works, and what it must not
#                                    reach it cannot
#   setup.sh register KIND           checks it, then registers it with GitHub or GitLab, which asks for the token, and
#                                    starts it
#   setup.sh update KIND             copies these scripts to the machine again, after a change to them, restarts it
#                                    and checks it; the key that lets commits in stays as it is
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

# As root. The machine's name is the same in Lima as in GitHub's and GitLab's lists of runners.
in_machine() {
  limactl shell --workdir / "$machine" sudo "$@"
}

restart() {
  limactl stop "$machine"
  limactl start --tty=false "$machine"
}

# Piped in, since the machine has no folder of the Mac's. COPYFILE_DISABLE keeps macOS's ._ files out.
copy() {
  COPYFILE_DISABLE=1 tar -C "$here" -cf - machine.sh job-started.sh gitlab-job.sh check-signature.sh \
    | in_machine sh -c 'mkdir -p /opt/mac-runner && tar --no-same-owner -xf - -C /opt/mac-runner'
}

create() {
  local key=${1:-}
  if [[ $kind == gitlab ]]; then
    [[ $key == *.pub ]] || usage
    ssh-keygen -l -f "$key"
  fi
  # A machine with a kernel of its own, since the image build needs loop devices, which a container on a shared kernel
  # does not get. Plain: no folder of the Mac's, no forwarded ports and no SSH agent. The disk is a ceiling, and so is
  # the memory, but what the machine has once used it keeps until it restarts, which it does by itself when it has
  # been idle (machine.sh idle). It starts again when the Mac does.
  limactl create --name="$machine" --tty=false --vm-type=vz --plain --cpus=8 --memory=12 --disk=100 template:ubuntu-26.04
  limactl start --tty=false "$machine"
  limactl autostart enable "$machine"
  copy
  if [[ $kind == gitlab ]]; then
    in_machine sh -c 'cat > /opt/mac-runner/allowed_keys.pub' < "$key"
    in_machine sh -c 'cd /opt/mac-runner && sed "s/^/me namespaces=\"git\" /" allowed_keys.pub > allowed_signers'
  fi
  in_machine /opt/mac-runner/machine.sh setup "$kind"
  restart
  check
}

check() {
  in_machine /opt/mac-runner/machine.sh check "$kind"
}

# Restarts the machine, so not while a job is under way.
update() {
  copy
  in_machine /opt/mac-runner/machine.sh update "$kind"
  restart
  check
}

register() {
  check
  if [[ $kind == gitlab ]]; then
    in_machine /opt/mac-runner/machine.sh register_gitlab
    return
  fi
  # config.sh asks for the token itself, so it is in no command line, file or shell history.
  in_machine sudo --user=runner --set-home sh -c "cd /home/runner/actions-runner && ./config.sh --url $org --runnergroup $group \
    --name $machine --labels $label --no-default-labels --work _work"
  in_machine /opt/mac-runner/machine.sh start
}

kind=${2:-}
case $kind in
  github) machine=mac-runner ;;
  gitlab) machine=mac-runner-gitlab ;;
  *) usage ;;
esac
case $1 in
  create | check | register | update) "$1" "${@:3}" ;;
  *) usage ;;
esac
