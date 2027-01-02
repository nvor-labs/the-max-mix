#!/usr/bin/env bash
# The part of setup.sh that runs as root in the virtual machine for GitLab's checks (.gitlab/ci/checks.yml). Every job
# is in a container of its own, without rights over the machine. The checks run whatever code they are given, signed or
# not, so this machine has no keys and no part in a release, and shares nothing with the machines that have
# (machine.sh).
# cspell:ignore nftables redir iifname oifname dport daddr sysinit mmin noheadings sshfs virtiofs autoremove
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# MAC_RUNNER_ROOT is for the test (scripts/mac-runner-checks.test.ts), which is not root.
root=${MAC_RUNNER_ROOT:-}
# The image of most jobs, and the one the checks below try things in.
IMAGE=node:24-trixie
# A pipeline has five jobs, and three together keep eight CPUs and 12 GB busy.
JOBS_AT_ONCE=3
CACHE=/var/cache/checks

setup() {
  export DEBIAN_FRONTEND=noninteractive
  local codename key=/etc/apt/keyrings/gitlab-runner.asc
  apt-get update -q
  apt-get install --yes --no-install-recommends ca-certificates curl nftables
  # Before Docker, which then never runs without it.
  firewall
  apt-get install --yes --no-install-recommends docker.io
  # From GitLab's own apt repository, whose key apt checks each package list against.
  codename=$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release)
  curl --proto =https --proto-redir =https --fail --silent --show-error --location --retry 3 --output "$key" \
    https://packages.gitlab.com/runner/gitlab-runner/gpgkey
  chmod 0644 "$key"
  echo "deb [signed-by=$key] https://packages.gitlab.com/runner/gitlab-runner/ubuntu/ $codename main" \
    > /etc/apt/sources.list.d/gitlab-runner.list
  apt-get update -q
  apt-get install --yes --no-install-recommends gitlab-runner
  install -d "$CACHE"
  timers
}

# The internet and DNS for the containers and the machine, and nothing on the home network or the tailnet, which the Mac
# could otherwise pass on. Nor may a container reach the machine itself. A job has no rights over the machine, so unlike
# in machine.sh it can't take this away.
# In a table and a service of its own: Docker has rules too, and nftables.service removes everyone's when it stops.
firewall() {
  local rules=$root/etc/checks-firewall.nft units=$root/etc/systemd/system
  cat > "$rules" << 'RULES'
table inet checks
delete table inet checks
table inet checks {
  set private4 {
    type ipv4_addr; flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 198.18.0.0/15 }
  }
  set private6 {
    type ipv6_addr; flags interval
    elements = { fc00::/7, fe80::/10 }
  }
  chain outside {
    ct state established,related accept
    meta l4proto ipv6-icmp accept
    th dport 53 meta l4proto { tcp, udp } accept
    ip daddr @private4 reject
    ip6 daddr @private6 reject
  }
  chain output {
    type filter hook output priority filter; policy accept;
    oifname { "lo", "docker0" } accept
    jump outside
  }
  chain forward {
    type filter hook forward priority filter; policy accept;
    jump outside
  }
  chain input {
    type filter hook input priority filter; policy accept;
    iifname "docker0" ct state new reject
  }
}
RULES
  cat > "$units/checks-firewall.service" << UNIT
[Unit]
Description=Keeps the checks off the home network
DefaultDependencies=no
After=local-fs.target
Wants=network-pre.target
Before=network-pre.target shutdown.target
Conflicts=shutdown.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f $rules

[Install]
WantedBy=sysinit.target
UNIT
  install -d "$units/docker.service.d"
  printf '[Unit]\nRequires=checks-firewall.service\nAfter=checks-firewall.service\n' \
    > "$units/docker.service.d/firewall.conf"
  systemctl daemon-reload
  systemctl enable checks-firewall.service
  systemctl restart checks-firewall.service
}

# Looks every minute whether the machine is idle. Removes the images every week, as each new version leaves the one before
# it on the disk: the next pipeline downloads what it uses again.
timers() {
  local units=$root/etc/systemd/system
  printf '[Unit]\nDescription=%s\n\n[Service]\nType=oneshot\nExecStart=%s\n' \
    'Restart the machine when it has been idle, to give its memory back' "$here/checks-machine.sh idle" \
    > "$units/checks-idle.service"
  printf '[Unit]\nDescription=%s\n\n[Timer]\nOnBootSec=1min\nOnUnitActiveSec=1min\n\n[Install]\nWantedBy=timers.target\n' \
    'Look whether the machine is idle' > "$units/checks-idle.timer"
  printf '[Unit]\nDescription=%s\n\n[Service]\nType=oneshot\nExecStart=%s\n' \
    'Remove the images that no job is using' '/usr/bin/docker image prune --all --force' \
    > "$units/checks-prune.service"
  printf '[Unit]\nDescription=%s\n\n[Timer]\nOnCalendar=weekly\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' \
    'Remove the images that no job is using, every week' > "$units/checks-prune.timer"
  systemctl daemon-reload
  systemctl enable --now checks-idle.timer checks-prune.timer
}

# The machine keeps the memory it has once used, and macOS gets it back only when the machine restarts. So it restarts
# once it has run a job and then none for a quarter of an hour. /run is empty after that, so a machine that has run
# nothing is left alone. A job that came in just then is started again (retry in checks.yml).
idle() {
  local used=$root/run/checks-used
  if [[ -n $(docker ps --quiet) ]]; then
    touch "$used"
    return
  fi
  [[ -f $used && -z $(find "$used" -mmin -15) ]] || return 0
  logger --tag checks-runner 'Idle: restarting to give the memory back'
  systemctl reboot
}

failed=0
expect() {
  local what=$1
  shift
  if "$@" > /dev/null 2>&1; then
    echo "ok    $what"
  else
    echo "FAIL  $what"
    failed=1
  fi
}
in_container() { docker run --rm "$IMAGE" "$@"; }
# A refused connection ends at once (7), and one that got through or went nowhere does not.
refused() {
  local code=0
  in_container curl --silent --max-time 5 --output /dev/null "http://$1/" || code=$?
  [[ $code == 7 ]]
}
# Lima can share folders of the Mac with the machine. This one is made with none.
no_mac_files() { [[ -z $(findmnt --noheadings --types virtiofs,9p,fuse.sshfs) ]]; }
# The Mac, which the machine sees as its gateway, and the machine, which a container sees as its own.
mac() { ip -4 route show default | sed -n 's/^default via \([0-9.]*\) .*/\1/p' | head -n 1; }
machine() { docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}'; }

check() {
  expect 'arm64' test "$(uname -m)" = aarch64
  expect 'no files of the Mac' no_mac_files
  expect 'the image is there' docker pull --quiet "$IMAGE"
  expect 'a container reaches the npm registry' in_container curl --silent --fail --max-time 20 --output /dev/null \
    https://registry.npmjs.org/prettier
  expect 'the firewall is on' nft list table inet checks
  expect 'a container is refused the Mac' refused "$(mac)"
  expect 'a container is refused this machine' refused "$(machine)"
  expect 'a container is refused the home network' refused 192.168.0.1
  expect 'a container is refused the tailnet' refused 100.100.100.100
  expect 'gitlab-runner is there' gitlab-runner --version
  if ((failed)); then
    echo 'Not ready: do not register this machine.' >&2
    exit 1
  fi
}

# gitlab-runner asks for the token itself, so it is in no command line or shell history. Every job gets the folder with
# the caches, so that one job finds what another left. When an image's registry is away, the copy here will do.
register_gitlab() {
  gitlab-runner register --url https://gitlab.com --name "$(hostname)" --executor docker --docker-image "$IMAGE" \
    --docker-pull-policy always --docker-pull-policy if-not-present --docker-volumes "$CACHE:/cache"
  sed -i "s/^concurrent = .*/concurrent = $JOBS_AT_ONCE/" /etc/gitlab-runner/config.toml
  grep -qx "concurrent = $JOBS_AT_ONCE" /etc/gitlab-runner/config.toml
  systemctl restart gitlab-runner
}

update() {
  firewall
  timers
}

case ${1:-} in
  setup | check | register_gitlab | update | idle) "$1" ;;
  *)
    echo 'usage: checks-machine.sh setup | check | register_gitlab | update | idle' >&2
    exit 2
    ;;
esac
