#!/usr/bin/env bash
# Sets up a GitHub Actions runner in an OrbStack machine. Run it on the Mac (README.md has the order of things):
#
#   setup.sh create     makes the machine, sets it up and checks it; it is not a runner yet
#   setup.sh check      checks the machine again: what the image build needs works, and what it must not reach it cannot
#   setup.sh register   checks it, then registers it with GitHub, which asks for the token, and starts it
set -euo pipefail
# cspell:ignore copyfile runnergroup

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
machine=mac-runner
org=https://github.com/nvor-labs
# The runner group and the label, which no other runner has: Devi's on the same Mac are mac-mini. Without the default
# labels, a job that asks for self-hosted alone does not come here.
group=mac-builds
label=mac-builds

in_machine() {
  orb -m "$machine" -u root "$@"
}

create() {
  # No Mac files, no commands on the Mac, no SSH agent, and no way to the Mac or other OrbStack machines. Memory the
  # machine stops using goes back to macOS: these are ceilings.
  orb create --isolated --isolate-network --cpus 8 --memory 16G --disk 100G ubuntu:resolute "$machine"
  # Piped in, since the machine has no folder of the Mac's. COPYFILE_DISABLE keeps macOS's ._ files out.
  COPYFILE_DISABLE=1 tar -C "$here" -cf - machine.sh job-started.sh \
    | in_machine sh -c 'mkdir -p /opt/mac-runner && tar --no-same-owner -xf - -C /opt/mac-runner'
  in_machine /opt/mac-runner/machine.sh setup
  orb restart "$machine"
  check
}

check() {
  in_machine /opt/mac-runner/machine.sh check
}

register() {
  check
  # config.sh asks for the token itself, so it is in no command line, file or shell history.
  orb -m "$machine" -u runner sh -c "cd /home/runner/actions-runner && ./config.sh --url $org --runnergroup $group \
    --name $machine --labels $label --no-default-labels --work _work"
  in_machine /opt/mac-runner/machine.sh start
}

case ${1:-} in
  create | check | register) "$1" ;;
  *)
    sed -n '2,/^set /p' "${BASH_SOURCE[0]}" | sed '$d' >&2
    exit 2
    ;;
esac
