#!/usr/bin/env bash
# The part of setup.sh that runs as root in the runner's virtual machine. Its second argument is who sends the jobs, github or
# gitlab.
# cspell:ignore nftables redir installdependencies oifname dport daddr sysinit mmin noheadings sshfs virtiofs cosign
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
kind=${2:-}
repository=https://github.com/nvor-labs/the-max-mix.git
runner=/home/runner/actions-runner
# Only the first install: the runner updates itself after that.
RUNNER_VERSION=2.339.0
RUNNER_SHA256=e129f0ffb318df105d5bfe077981e1e064fda500be5e9f115574f490d0e21429

setup() {
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  # What image/build.sh and bundle.yml use, and the firewall.
  apt-get install --yes --no-install-recommends ca-certificates curl git jq openssl xz-utils zstd rauc dosfstools mtools \
    e2fsprogs fdisk nftables sudo openssh-client
  disk_tmp

  # The image build mounts file systems and enters a chroot, so its jobs need root. This machine is what holds them in.
  id runner > /dev/null 2>&1 || useradd --create-home --shell /bin/bash runner
  echo 'runner ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/runner
  chmod 0440 /etc/sudoers.d/runner
  # Where bundle.yml keeps the image's base layers (base-cache in mac-builds.yml).
  install -d -o runner -g runner /var/cache/the-max-mix

  firewall
  idle_timer
  "install_$kind"
}

install_github() {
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

# The build unpacks several GB in /tmp, which should be on the disk and not in memory, where Ubuntu has it. A service
# puts a folder of the disk over it as the machine starts, emptied first.
disk_tmp() {
  local folder=/var/lib/mac-runner/tmp
  install -d -m 1777 "$folder"
  # What earlier versions of this script left.
  rm -f /etc/systemd/system/tmp.mount /etc/systemd/system/local-fs.target.wants/tmp.mount \
    /etc/tmpfiles.d/mac-runner-tmp.conf
  cat > /etc/systemd/system/mac-runner-tmp.service << UNIT
[Unit]
Description=/tmp on the disk
DefaultDependencies=no
After=local-fs.target
Before=sysinit.target systemd-tmpfiles-setup.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStartPre=/usr/bin/find $folder -xdev -mindepth 1 -delete
ExecStart=/usr/bin/mount --bind $folder /tmp

[Install]
WantedBy=sysinit.target
UNIT
  systemctl daemon-reload
  systemctl enable mac-runner-tmp.service
}

# The machine keeps the memory it has once used, and macOS gets it back only when the machine restarts. So it restarts
# itself once it has run a job and then none for a quarter of an hour: see idle.
idle_timer() {
  cat > /etc/systemd/system/mac-runner-idle.service << UNIT
[Unit]
Description=Restart the machine when it has been idle, to give its memory back

[Service]
Type=oneshot
ExecStart=$here/machine.sh idle $kind
UNIT
  cat > /etc/systemd/system/mac-runner-idle.timer << 'UNIT'
[Unit]
Description=Look every few minutes whether the machine is idle

[Timer]
OnBootSec=10min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable mac-runner-idle.timer
}

# /run/mac-runner/used is there once a job has come (gitlab-job.sh and job-started.sh touch it), and gone after a
# restart, so a machine that has run nothing is left alone. The runner is stopped first, so that no job comes in between
# the look and the restart; GitLab and GitHub keep a job until the runner is back.
idle() {
  local used=/run/mac-runner/used
  [[ -f $used && -z $(find "$used" -mmin -15) ]] || return 0
  if [[ $kind == gitlab ]]; then
    [[ -z $(ls -A /run/mac-runner/approved 2> /dev/null) ]] || return 0
    systemctl stop gitlab-runner
    if [[ -n $(ls -A /run/mac-runner/approved 2> /dev/null) ]]; then
      systemctl start gitlab-runner
      return 0
    fi
  else
    ! pgrep --full Runner.Worker > /dev/null || return 0
  fi
  logger --tag mac-runner 'Idle: restarting to give the memory back'
  systemctl reboot
}

# From GitLab's own apt repository, whose key apt checks each package list against.
# What GitLab's pipeline uses beyond the image build: cosign, with which a job signs as itself
# (scripts/ci/sign-wizard.sh), and gh, with which it publishes a release (scripts/ci/publish-release.sh).
gitlab_tools() {
  local tool
  for tool in cosign gh; do
    command -v "$tool" > /dev/null || DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends "$tool"
  done
}

install_gitlab() {
  gitlab_tools
  local codename key=/etc/apt/keyrings/gitlab-runner.asc
  codename=$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release)
  curl --proto =https --proto-redir =https --fail --silent --show-error --location --retry 3 --output "$key" \
    https://packages.gitlab.com/runner/gitlab-runner/gpgkey
  chmod 0644 "$key"
  echo "deb [signed-by=$key] https://packages.gitlab.com/runner/gitlab-runner/ubuntu/ $codename main" \
    > /etc/apt/sources.list.d/gitlab-runner.list
  apt-get update -q
  apt-get install --yes --no-install-recommends gitlab-runner git-lfs
}

# How many jobs run at once: a release's web app, wizard and base layer build side by side (.gitlab-ci.yml), each in its
# own scope (gitlab-job.sh), and one more, so that a job which only waits or uploads keeps none that builds waiting. Until the runner is registered there is no config.toml to set it in.
JOBS_AT_ONCE=4
jobs_at_once() {
  local config=/etc/gitlab-runner/config.toml
  [[ -f $config ]] || return 0
  sed -i "s/^concurrent = .*/concurrent = $JOBS_AT_ONCE/" "$config"
  grep -qx "concurrent = $JOBS_AT_ONCE" "$config"
  # A runner registered before gitlab-job.sh had its config command, which gives each job a checkout of its own.
  if ! grep -q '^ *config_exec = ' "$config"; then
    sed -i "s|^\\( *\\)prepare_exec = .*|\\1config_exec = \"$here/gitlab-job.sh\"\\n\\1config_args = [\"config\"]\\n&|" "$config"
    grep -q '^ *config_exec = ' "$config"
  fi
  systemctl restart gitlab-runner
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
# expect runs these as an `if` condition, where `set -e` does nothing, so each step is chained to the next: a check
# that went on after a failed step said ok for a machine with no loop devices.
loop_devices() (
  work=$(mktemp -d) || exit 1
  loop=
  trap 'umount "$work/at" || true; [[ -z $loop ]] || losetup --detach "$loop"; rm -rf "$work"' EXIT
  truncate --size=64M "$work/disk.img" \
    && echo 'start=2048, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4' | sfdisk --quiet --label gpt "$work/disk.img" \
    && loop=$(losetup --find --show --partscan "$work/disk.img") \
    && mkfs.ext4 -q "${loop}p1" \
    && mkdir "$work/at" \
    && mount "${loop}p1" "$work/at" \
    && touch "$work/at/file"
)
bind_mounts() (
  work=$(mktemp -d) || exit 1
  trap 'umount "$work" || true; rmdir "$work"' EXIT
  mount --bind /dev "$work"
)
# Lima can share folders of the Mac with the machine. This one is made with none.
no_mac_files() { [[ -z $(findmnt --noheadings --types virtiofs,9p,fuse.sshfs) ]]; }
# The Mac itself, which the machine sees as its gateway.
gateway() { ip -4 route show default | sed -n 's/^default via \([0-9.]*\) .*/\1/p' | head -n 1; }
github() { curl --silent --fail --max-time 10 --output /dev/null https://api.github.com/zen; }
# A refused connection ends at once (7), and one that got through or went nowhere does not.
refused() {
  local code=0
  curl --silent --max-time 5 --output /dev/null "http://$1/" || code=$?
  [[ $code == 7 ]]
}
firewall_rules() { nft list chain inet runner output; }
# A merge that GitHub signed: a real signature, but not one of the runner's keys.
# As gitlab-job.sh does it: what a job started ends when the job's scopes are killed.
job_scope() (
  unit=mac-runner-job-0-check-$$
  systemd-run --scope --quiet --collect --unit="$unit" sleep 60 &
  sleep 1
  systemctl --quiet is-active "$unit.scope" || exit 1
  systemctl kill --signal=KILL 'mac-runner-job-0-*.scope'
  ! wait $!
)
stranger_refused() {
  ! "$here/check-signature.sh" "$repository" "$here/allowed_signers" d2ba9432dfe1556bd2a07c8139554a3831f0f5d1
}

check() {
  expect 'arm64' test "$(uname -m)" = aarch64
  expect 'loop devices with partitions, and mounts' loop_devices
  expect 'bind mounts' bind_mounts
  expect '/tmp is on the disk' test "$(stat --file-system --format=%T /tmp)" != tmpfs
  expect 'GitHub answers' github
  expect 'no files of the Mac' no_mac_files
  expect 'the Mac is refused' refused "$(gateway)"
  expect 'the firewall is on' firewall_rules
  expect 'the home network is refused' refused 192.168.0.1
  expect 'the tailnet is refused' refused 100.100.100.100
  if [[ $kind == gitlab ]]; then
    expect 'there is a key that lets commits in' ssh-keygen -l -f "$here/allowed_keys.pub"
    expect 'a commit signed by someone else is refused' stranger_refused
    expect "a job's processes end with the job" job_scope
    expect 'cosign is there, to sign with' cosign version
    expect 'gh is there, to publish a release with' gh --version
  fi
  if ((failed)); then
    echo 'Not ready: do not register this machine.' >&2
    exit 1
  fi
}

# gitlab-runner asks for the token itself, so it is in no command line or shell history.
register_gitlab() {
  gitlab-runner register --url https://gitlab.com --name "$(hostname)" --executor custom \
    --builds-dir /var/lib/mac-runner/builds --cache-dir /var/lib/mac-runner/cache \
    --custom-config-exec "$here/gitlab-job.sh" --custom-config-args config \
    --custom-prepare-exec "$here/gitlab-job.sh" --custom-prepare-args prepare --custom-prepare-args "$repository" \
    --custom-run-exec "$here/gitlab-job.sh" --custom-run-args run \
    --custom-cleanup-exec "$here/gitlab-job.sh" --custom-cleanup-args cleanup
  jobs_at_once
}

# What setup does that an earlier version of this script did otherwise, for a machine that is already there.
update() {
  disk_tmp
  idle_timer
  if [[ $kind == gitlab ]]; then
    apt-get update -q
    gitlab_tools
    jobs_at_once
  fi
}

# Replaces the keys that let commits in (gitlab) with those on standard input, one on a line: SSH keys, or passkeys as
# the dashboard writes them. All of them or none: a line that is not a key changes nothing. Each line is checked by
# itself, as ssh-keygen skips the bad lines of a whole file and still succeeds. No restart: every job reads
# allowed_signers afresh (gitlab-job.sh).
trust() {
  local line count=0
  new_keys=$(mktemp "$here/allowed_keys.pub.XXXXXX")
  new_signers=$(mktemp "$here/allowed_signers.XXXXXX")
  trap 'rm -f "$new_keys" "$new_signers"' EXIT
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    [[ -n ${line//[[:space:]]/} ]] || continue
    # From its first word on, a line has to be the key: ssh-keygen also reads one with options before it, which
    # would not be one of allowed_signers with a name put before it.
    if [[ ! $line =~ ^(ssh|ecdsa|sk)- ]] || ! ssh-keygen -l -f /dev/stdin <<< "$line"; then
      echo "Not a public key, so the keys stay as they were: $line" >&2
      exit 1
    fi
    echo "$line" >> "$new_keys"
    echo "me namespaces=\"git\" $line" >> "$new_signers"
    count=$((count + 1))
  done
  if ((count == 0)); then
    echo 'No keys given, so the keys stay as they were.' >&2
    exit 1
  fi
  chmod 0644 "$new_keys" "$new_signers"
  # The list that is checked against goes first.
  mv "$new_signers" "$here/allowed_signers"
  mv "$new_keys" "$here/allowed_keys.pub"
  echo "This runner now trusts these $count and no other."
}

start() {
  cd "$runner"
  [[ -f .service ]] || ./svc.sh install runner
  ./svc.sh start
}

case ${1:-} in
  setup | check | start | register_gitlab | update | idle | trust) "$1" ;;
  *)
    echo "usage: machine.sh setup KIND | check KIND | update KIND | idle KIND | trust KIND < KEYS | start | register_gitlab" >&2
    exit 2
    ;;
esac
