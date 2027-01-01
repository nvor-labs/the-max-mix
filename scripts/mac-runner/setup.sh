#!/usr/bin/env bash
# Sets up a CI runner in an OrbStack machine. Run it on the Mac (README.md has the order of things). KIND is who sends the
# jobs, github or gitlab, and each has a machine of its own:
#
#   setup.sh create github           makes the machine, sets it up and checks it; it is not a runner yet
#   setup.sh create gitlab KEY.pub   the same, for a runner that only takes commits signed with this SSH key
#   setup.sh check KIND              checks the machine again: what the image build needs works, and what it must not
#                                    reach it cannot
#   setup.sh register KIND           checks it, then registers it with GitHub or GitLab, which asks for the token, and
#                                    starts it
#   setup.sh update KIND             copies these scripts to the machine again, after a change to them, and checks it;
#                                    the key that lets commits in stays as it is
set -euo pipefail
# cspell:ignore copyfile runnergroup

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

in_machine() {
  orb -m "$machine" -u root "$@"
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
  # No Mac files, no commands on the Mac, no SSH agent, and no way to the Mac or other OrbStack machines. Memory the
  # machine stops using goes back to macOS: these are ceilings.
  orb create --isolated --isolate-network --cpus 8 --memory 16G --disk 100G ubuntu:resolute "$machine"
  copy
  if [[ $kind == gitlab ]]; then
    in_machine sh -c 'cat > /opt/mac-runner/allowed_keys.pub' < "$key"
    in_machine sh -c 'cd /opt/mac-runner && sed "s/^/me namespaces=\"git\" /" allowed_keys.pub > allowed_signers'
  fi
  in_machine /opt/mac-runner/machine.sh setup "$kind"
  orb restart "$machine"
  check
}

check() {
  in_machine /opt/mac-runner/machine.sh check "$kind"
}

# A job that is under way keeps the script it started with; the next one gets the new ones.
update() {
  copy
  if [[ $kind == gitlab ]]; then
    in_machine /opt/mac-runner/machine.sh update_gitlab
  fi
  check
}

register() {
  check
  if [[ $kind == gitlab ]]; then
    in_machine /opt/mac-runner/machine.sh register_gitlab
    return
  fi
  # config.sh asks for the token itself, so it is in no command line, file or shell history.
  orb -m "$machine" -u runner sh -c "cd /home/runner/actions-runner && ./config.sh --url $org --runnergroup $group \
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
