#!/usr/bin/env bash
# The part of setup.sh that runs as root in the OrbStack machine.
# cspell:ignore nftables redir installdependencies oifname dport daddr
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
runner=/home/runner/actions-runner
# Only the first install: the runner updates itself after that.
RUNNER_VERSION=2.339.0
RUNNER_SHA256=e129f0ffb318df105d5bfe077981e1e064fda500be5e9f115574f490d0e21429

setup() {
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  # What image/build.sh and bundle.yml use, and the firewall.
  apt-get install --yes --no-install-recommends ca-certificates curl git jq openssl xz-utils zstd rauc dosfstools mtools \
    e2fsprogs fdisk nftables sudo
  # The build unpacks several GB in /tmp, which should be on the disk and not in memory.
  systemctl mask tmp.mount

  # The image build mounts file systems and enters a chroot, so its jobs need root. This machine is what holds them in.
  id runner > /dev/null 2>&1 || useradd --create-home --shell /bin/bash runner
  echo 'runner ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/runner
  chmod 0440 /etc/sudoers.d/runner
  # Where bundle.yml keeps the image's base layers (base-cache in mac-builds.yml).
  install -d -o runner -g runner /var/cache/the-max-mix

  firewall

  if [[ ! -x $runner/config.sh ]]; then
    local archive
    archive=$(mktemp)
    curl --proto =https --proto-redir =https --fail --silent --show-error --location --retry 3 --output "$archive" \
      "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/actions-runner-linux-arm64-$RUNNER_VERSION.tar.gz"
    echo "$RUNNER_SHA256  $archive" | sha256sum --check --strict -
    install -d -o runner -g runner "$runner"
    tar --extract --gzip --file="$archive" --directory="$runner" --no-same-owner
    chown -R runner:runner "$runner"
    rm "$archive"
    "$runner/bin/installdependencies.sh"
  fi
  echo "ACTIONS_RUNNER_HOOK_JOB_STARTED=$here/job-started.sh" > "$runner/.env"
}

# The internet and DNS, and nothing on the home network or the tailnet, which the Mac could otherwise pass on. A job is
# root here and could take this away, so it stops a careless program, not a hostile one.
firewall() {
  cat > /etc/nftables.conf << 'RULES'
flush ruleset
table inet runner {
  set private4 {
    type ipv4_addr; flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 198.18.0.0/15 }
  }
  chain output {
    type filter hook output priority filter; policy accept;
    oifname "lo" accept
    ct state established,related accept
    meta l4proto ipv6-icmp accept
    th dport 53 meta l4proto { tcp, udp } accept
    ip daddr @private4 reject
    ip6 daddr { fc00::/7, fe80::/10 } reject
  }
}
RULES
  systemctl enable nftables
  systemctl restart nftables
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

# As image/build.sh does it: a loop device with its partitions, a mount, and a chroot's bind mounts.
loop_devices() (
  set -e
  work=$(mktemp -d)
  loop=
  trap 'umount "$work/at" || true; [[ -z $loop ]] || losetup --detach "$loop"; rm -rf "$work"' EXIT
  truncate --size=64M "$work/disk.img"
  echo 'start=2048, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4' | sfdisk --quiet --label gpt "$work/disk.img"
  loop=$(losetup --find --show --partscan "$work/disk.img")
  mkfs.ext4 -q "${loop}p1"
  mkdir "$work/at"
  mount "${loop}p1" "$work/at"
  touch "$work/at/file"
)
bind_mounts() (
  set -e
  work=$(mktemp -d)
  trap 'umount "$work" || true; rmdir "$work"' EXIT
  mount --bind /dev "$work"
)
no_mac_files() { [[ ! -e /mnt/mac ]]; }
no_mac_commands() { ! command -v mac; }
github() { curl --silent --fail --max-time 10 --output /dev/null https://api.github.com/zen; }
# A refused connection ends at once (7), and one that got through or went nowhere does not.
refused() {
  local code=0
  curl --silent --max-time 5 --output /dev/null "http://$1/" || code=$?
  [[ $code == 7 ]]
}
firewall_rules() { nft list chain inet runner output; }

check() {
  expect 'arm64' test "$(uname -m)" = aarch64
  expect 'loop devices with partitions, and mounts' loop_devices
  expect 'bind mounts' bind_mounts
  expect '/tmp is on the disk' test "$(stat --file-system --format=%T /tmp)" != tmpfs
  expect 'GitHub answers' github
  expect 'no files of the Mac' no_mac_files
  expect 'no commands on the Mac' no_mac_commands
  expect 'the firewall is on' firewall_rules
  expect 'the home network is refused' refused 192.168.0.1
  expect 'the tailnet is refused' refused 100.100.100.100
  if ((failed)); then
    echo 'Not ready: do not register this machine.' >&2
    exit 1
  fi
}

start() {
  cd "$runner"
  [[ -f .service ]] || ./svc.sh install runner
  ./svc.sh start
}

case ${1:-} in
  setup | check | start) "$1" ;;
  *)
    echo "usage: machine.sh setup | check | start" >&2
    exit 2
    ;;
esac
