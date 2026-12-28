#!/usr/bin/env bash
# Builds THE MAX MIX's A/B image from image/ (see README.md). Runs as root on an arm64 Linux machine (GitHub's
# ubuntu-26.04-arm runners), so the Pi's programs run natively in the chroot with no QEMU. Three steps, each its own
# command, so that CI can cache the slow one:
#
#   build.sh upstream                     prints Raspberry Pi OS Lite (arm64) from Imager's official list, as JSON
#   build.sh base <upstream.json> <out>   Pi OS Lite plus image/packages.txt -> <out>/base.tar.zst (cached by CI: it
#                                         changes only with packages.txt, the apt archives, Pi OS or the weekly refresh),
#                                         and <out>/base.id, which names what it holds: Pi OS and each package's version.
#                                         It also holds the AirDrop radio's programs (image/airdrop), compiled here
#                                         for the layer's own kernels
#   build.sh bundle <base.tar.zst> <artefacts> <ref> <out>
#                                         base + rootfs/, units, accounts, persist.list, release.env and the built
#                                         artefacts -> <out>/the-max-mix.raucb, signed with $RAUC_KEY (a file) for
#                                         rootfs/etc/rauc/keyring.pem (or $RAUC_CERT, for a throwaway check build).
#                                         Beside it, the app on its own for a Pi whose slot differs from this bundle
#                                         in nothing else: the-max-mix.app.tar.gz, and the-max-mix.app.json, which
#                                         names it, with its signature by the same key (the-max-mix.app.json.sig).
#                                         <artefacts> holds app/ (the built web app), server/ (package.json,
#                                         node_modules, src/) and shared/ (src/); <ref> is the release's tag, or
#                                         check for a build that is not published. Nothing is compiled here.
#   build.sh app-config <countdown> <version>
#                                         prints the app's config.json: which countdown-server it uses (dev for
#                                         countdown.build, production for countdown.run) and the release it is
#   build.sh promote <beta.raucb> <ref> <countdown> <out>
#                                         a beta bundle as the stable release <ref>: the same slots, with only the
#                                         app's config.json (app-config above) and release.env changed, signed again
#                                         with $RAUC_KEY -> <out>/the-max-mix.raucb and the app on its own, as bundle
#                                         ($RAUC_KEYRING checks <beta.raucb> instead of rootfs/etc/rauc/keyring.pem)
#   build.sh card <the-max-mix.raucb> <out>
#                                         a promotion: that bundle's slot images, unchanged, on a six-partition card
#                                         -> <out>/<name>.img.zst and the-max-mix.rpi-imager-manifest, plus
#                                         <name>-<image>.img.zst for each screen in screens.json that needs its own
#                                         config.txt lines: the same card with those lines on it. $IMAGE_URL is where
#                                         the plain card will be downloaded from, and its file name is <name>.img.zst
#
# The bundle's file systems are built to come out the same from the same input (fixed UUIDs and hash seed, every file
# dated SOURCE_DATE_EPOCH), so that RAUC's adaptive update downloads only the blocks a release changed.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/.." && pwd)

# The card's partitions (server/src/boot-slots.ts numbers the boot ones; rootfs/etc/rauc/system.conf names them).
AUTOBOOT_MIB=32
BOOT_MIB=256
# Room to grow: the Pi 5 spike filled a 4 GiB slot once the base image's 1 GiB swap file and the apt cache were added
# (neither is in a bundle). Adaptive updates skip the empty blocks, so the space costs nothing to download.
ROOT_MIB=4096
DATA_MIB=256
# The same every build, so unchanged files land on the same blocks.
ROOT_UUID=6d61786d-6978-4000-8000-726f6f746673
HASH_SEED=6d61786d-6978-4000-8000-686173687365
BOOT_ID=4d4d4958

# cspell:ignore cyfmac DCMAKE KVER
# The AirDrop radio (rootfs/usr/local/lib/the-max-mix/airdrop-radio) needs three things no package has, each taken at
# one commit: OWL, which speaks Apple's AWDL on a monitor interface; nexmon's build of the Wi-Fi driver, which gives the
# Pi's chip that interface; and nexmon's firmware for the chip (bcm43455c0), as Kali packages both.
OWL_URL=https://github.com/seemoo-lab/owl.git
OWL_COMMIT=0ee3263f944ea721c355f826aa90d636d012a512
NEXMON_DRIVER_URL=https://gitlab.com/kalilinux/packages/brcmfmac-nexmon-dkms.git
NEXMON_DRIVER_COMMIT=8ab1aa9d6544f74e903a3cce7a0a1134669b9267
NEXMON_FIRMWARE_URL=https://gitlab.com/kalilinux/packages/firmware-nexmon.git
NEXMON_FIRMWARE_COMMIT=a99a6dec491b2da8df1ab418381874fb4d773272
NEXMON_FIRMWARE_SHA256=37b46819372d624e9b8153d164857dc983b696919b0899bf8034a1bad65bf832

started=$SECONDS
step() {
  printf '[%3dm%02ds] %s\n' $(((SECONDS - started) / 60)) $(((SECONDS - started) % 60)) "$*"
}
mib() {
  echo "$(($(stat --format=%s "$1") / 1048576)) MiB"
}

# Lines that say something in one of image/'s lists: no comments, no blank lines.
list() {
  sed -e 's/#.*//' -e 's/[[:space:]]*$//' "$1" | awk 'NF'
}

mounts=()
loops=()
work=
cleanup() {
  local i
  for ((i = ${#mounts[@]} - 1; i >= 0; i--)); do
    umount --lazy "${mounts[i]}" 2> /dev/null || true
  done
  for i in "${loops[@]}"; do
    losetup --detach "$i" 2> /dev/null || true
  done
  if [[ -n $work ]]; then
    rm -rf "$work"
  fi
}
trap cleanup EXIT

bind_system() {
  local root=$1 fs
  for fs in proc sys dev dev/pts; do
    mount --bind "/$fs" "$root/$fs"
    mounts+=("$root/$fs")
  done
  mount -t tmpfs tmpfs "$root/run"
  mounts+=("$root/run")
  mount -t tmpfs tmpfs "$root/tmp"
  mounts+=("$root/tmp")
}
unbind_system() {
  local i
  for ((i = ${#mounts[@]} - 1; i >= 0; i--)); do
    umount "${mounts[i]}"
  done
  mounts=()
}
in_root() {
  local root=$1
  shift
  chroot "$root" /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LC_ALL=C.UTF-8 \
    DEBIAN_FRONTEND=noninteractive "$@"
}

# cspell:ignore redir
upstream() {
  curl --proto =https --proto-redir =https --max-time 60 --fail --silent --show-error --location --retry 3 \
    https://downloads.raspberrypi.com/os_list_imagingutility_v4.json \
    | jq -e '([.. | objects | select(.url? // "" | test("/raspios_lite_arm64/images/"))] | first) as $os
      | {os: $os, devices: [.imager.devices[] | select(.tags | any(IN($os.devices[])))]}'
}

# <url> at <commit> into <dir>, and nothing else of its history.
fetch_commit() {
  local url=$1 commit=$2 dir=$3
  git init --quiet "$dir"
  git -C "$dir" fetch --quiet --depth 1 "$url" "$commit"
  git -C "$dir" -c advice.detachedHead=false checkout --quiet FETCH_HEAD
  [[ $(git -C "$dir" rev-parse HEAD) == "$commit" ]]
}

# Puts the AirDrop radio's programs into <root>, at /usr/local/lib/the-max-mix/airdrop: OWL, nexmon's driver for each
# kernel <root> has, and nexmon's firmware, with image/airdrop's patches. They are compiled in a copy of <root> that is
# thrown away afterwards (an overlay), so the compilers' packages never reach the image. The driver is not installed
# where the kernel would find it: the Pi runs its own driver, and airdrop-radio loads this one in its place for as long
# as a receive window lasts. A kernel the patched driver no longer builds for fails the build here.
airdrop() {
  local root=$1
  local src=$work/airdrop/src over=$work/airdrop/over build=$work/airdrop/root made=$work/airdrop/made
  step "AirDrop radio: fetching OWL, nexmon's driver and its firmware"
  mkdir -p "$src" "$over/upper" "$over/work" "$build" "$made"
  fetch_commit "$OWL_URL" "$OWL_COMMIT" "$src/owl"
  git -C "$src/owl" submodule --quiet update --init --depth 1
  git -C "$src/owl" apply "$here/airdrop/owl.patch"
  fetch_commit "$NEXMON_DRIVER_URL" "$NEXMON_DRIVER_COMMIT" "$src/driver"
  git -C "$src/driver" apply "$here/airdrop/brcmfmac-nexmon.patch"
  fetch_commit "$NEXMON_FIRMWARE_URL" "$NEXMON_FIRMWARE_COMMIT" "$src/firmware"
  echo "$NEXMON_FIRMWARE_SHA256  $src/firmware/cypress/cyfmac43455-sdio-standard.bin" | sha256sum --check --strict -

  mount -t overlay overlay -o "lowerdir=$root,upperdir=$over/upper,workdir=$over/work" "$build"
  mounts+=("$build")
  bind_system "$build"
  mkdir "$build/tmp/airdrop"
  cp -r "$src/owl" "$src/driver" "$build/tmp/airdrop/"
  # The -dev packages of the libraries packages.txt installs for OWL. Pi OS Lite has the compiler and each kernel's
  # headers itself.
  in_root "$build" apt-get install --yes --no-install-recommends build-essential cmake \
    libev-dev libnl-3-dev libnl-genl-3-dev libnl-route-3-dev libpcap-dev

  step "AirDrop radio: building OWL"
  in_root "$build" cmake -S /tmp/airdrop/owl -B /tmp/airdrop/owl/build -DCMAKE_BUILD_TYPE=Release
  in_root "$build" cmake --build /tmp/airdrop/owl/build --target owl --parallel "$(nproc)"
  install -D -m 0755 "$build/tmp/airdrop/owl/build/daemon/owl" "$made/owl"

  local modules kernel
  for modules in "$root"/lib/modules/*; do
    kernel=${modules##*/}
    step "AirDrop radio: building nexmon's driver for kernel $kernel"
    in_root "$build" make --directory=/tmp/airdrop/driver KVER="$kernel" clean all
    install -D -m 0644 "$build/tmp/airdrop/driver/brcmfmac.ko" "$made/$kernel/brcmfmac.ko"
  done
  unbind_system

  install -D -m 0644 "$src/firmware/cypress/cyfmac43455-sdio-standard.bin" "$made/firmware/brcmfmac43455-sdio.bin"
  # What the folder holds and where its source is, as the programs' licences ask of whoever passes them on.
  cat > "$made/README" << EOF
The programs of the kiosk's AirDrop radio (/usr/local/lib/the-max-mix/airdrop-radio). The patches and the build are in
https://github.com/nvor-labs/the-max-mix, under image/ (airdrop/ and build.sh).

owl
  OWL, under the GNU General Public License, version 3 or later (/usr/share/common-licenses/GPL-3).
  Source: $OWL_URL at $OWL_COMMIT, with image/airdrop/owl.patch.
<kernel>/brcmfmac.ko
  nexmon's brcmfmac driver, under the GNU General Public License, version 2 (/usr/share/common-licenses/GPL-2).
  Source: $NEXMON_DRIVER_URL at $NEXMON_DRIVER_COMMIT, with image/airdrop/brcmfmac-nexmon.patch.
firmware/brcmfmac43455-sdio.bin
  nexmon's firmware for the bcm43455c0, a binary under Cypress's licence for passing its firmware on.
  From $NEXMON_FIRMWARE_URL at $NEXMON_FIRMWARE_COMMIT (cypress/cyfmac43455-sdio-standard.bin; its
  debian/copyright has the licence).
EOF
  chmod 0644 "$made/README"
  # Into <root> only now: an overlay's lower folder must not change while it is mounted.
  install -d -m 0755 "$root/usr/local/lib/the-max-mix"
  cp -r "$made" "$root/usr/local/lib/the-max-mix/airdrop"
}

base() {
  local upstream_json=$1 out=$2
  work=$(mktemp -d)
  local image=$work/pios.img root=$work/root
  local url sha
  url=$(jq -r .os.url "$upstream_json")
  sha=$(jq -r .os.extract_sha256 "$upstream_json")
  step "Downloading and unpacking $url"
  curl --proto =https --proto-redir =https --max-time 600 --fail --silent --show-error --location --retry 3 "$url" \
    | xz --decompress --stdout > "$image"
  step "Unpacked $(mib "$image"); checking its sha256 against Imager's official list"
  echo "$sha  $image" | sha256sum --check --strict -

  local loop
  loop=$(losetup --find --show --partscan --read-only "$image")
  loops+=("$loop")
  mkdir -p "$work/pi-root" "$work/pi-boot" "$root"
  mount -o ro "${loop}p2" "$work/pi-root"
  mounts+=("$work/pi-root")
  mount -o ro "${loop}p1" "$work/pi-boot"
  mounts+=("$work/pi-boot")
  step "Copying Pi OS's root and boot file systems"
  cp -a "$work/pi-root/." "$root/"
  rm -rf "$root/boot/firmware"
  mkdir -p "$root/boot/firmware"
  cp -r "$work/pi-boot/." "$root/boot/firmware/"
  umount "$work/pi-boot" "$work/pi-root"
  mounts=()

  step "Installing image/packages.txt"
  # The other archives first (NodeSource, Tailscale): their packages are in packages.txt.
  cp -r "$here/rootfs/etc/apt/." "$root/etc/apt/"
  # The runner's DNS, for apt, and Pi OS's own file back afterwards.
  mv "$root/etc/resolv.conf" "$work/resolv.conf"
  cp --dereference /etc/resolv.conf "$root/etc/resolv.conf"
  bind_system "$root"
  local install=() purge=() line
  while read -r line; do
    if [[ $line == -* ]]; then
      purge+=("${line#-}")
    else
      install+=("$line")
    fi
  done < <(list "$here/packages.txt")
  in_root "$root" apt-get update
  in_root "$root" apt-get install --yes --no-install-recommends "${install[@]}"
  if ((${#purge[@]})); then
    in_root "$root" apt-get purge --yes --auto-remove "${purge[@]}"
  fi
  in_root "$root" apt-get clean
  mkdir -p "$out"
  # The tarball's bytes differ with every rebuild (file times, logs, apt's state), so the OS fingerprint is taken from
  # this instead: a rebuild that installs the same versions leaves a Pi with nothing to install but the app.
  {
    echo "pios $sha"
    # shellcheck disable=SC2016 # dpkg-query's own field names, not the shell's
    in_root "$root" dpkg-query -W -f '${Package} ${Version} ${Architecture}\n' | LC_ALL=C sort
  } > "$out/base.id"
  unbind_system
  # While apt's lists and the runner's DNS are still in place, for the build's own packages.
  airdrop "$root"
  mv -f "$work/resolv.conf" "$root/etc/resolv.conf"
  rm -rf "$root/var/lib/apt/lists/"*

  step "Packing the base layer"
  tar --create --numeric-owner --xattrs --acls --directory "$root" . | zstd --quiet --threads=0 -3 > "$out/base.tar.zst"
  step "Base layer: $(mib "$out/base.tar.zst")"
}

# Fills <root> (a copy of the base layer) with everything image/ says, and the artefacts.
assemble() {
  local root=$1 artefacts=$2 ref=$3 commit=$4 os=$5

  step "Copying image/rootfs"
  # As root:root, keeping symlinks and the executable bit: programs 0755, other files 0644. A folder the base layer
  # already has keeps Pi OS's mode and owner (/etc/polkit-1/rules.d stays 0750 root:polkitd); a new one is 0755.
  local path
  while IFS= read -r -d '' path; do
    local source=$here/rootfs/$path target=$root/${path#./}
    if [[ -L $source ]]; then
      rm -rf "$target"
      cp -P "$source" "$target"
    elif [[ -d $source ]]; then
      [[ -d $target ]] || install -d -m 0755 -o root -g root "$target"
    elif [[ -x $source ]]; then
      install -m 0755 -o root -g root "$source" "$target"
    else
      install -m 0644 -o root -g root "$source" "$target"
    fi
  done < <(cd "$here/rootfs" && find . -mindepth 1 -print0 | LC_ALL=C sort -z)
  chmod 0440 "$root"/etc/sudoers.d/*

  step "Adding the built artefacts"
  rm -rf "$root/opt/the-max-mix"
  install -d -m 0755 "$root/opt/the-max-mix"
  cp -r "$artefacts/app" "$root/opt/the-max-mix/app"
  cp -r "$artefacts/server" "$root/opt/the-max-mix/server"
  cp -r "$artefacts/shared" "$root/opt/the-max-mix/shared"
  chown -R root:root "$root/opt/the-max-mix"
  chmod -R u=rwX,go=rX "$root/opt/the-max-mix"

  # Spotify Soloist lives on /data (kiosk-soloist-update): its terms keep it out of the image.
  ln -sfn /data/soloist/soloist "$root/usr/local/bin/soloist"

  printf 'KIOSK_RELEASE_REF=%s\nKIOSK_RELEASE_COMMIT=%s\nKIOSK_RELEASE_OS=%s\n' "$ref" "$commit" "$os" \
    | install -D -m 0644 /dev/stdin "$root/usr/lib/the-max-mix/release.env"

  step "Binding persist.list over /data"
  install -d -m 0755 "$root/data"
  persist "$root"

  step "Accounts, locale and units"
  bind_system "$root"
  # Pi OS's own account holds UID 1000, which would push nikolai onto a different spare UID each build, and /data keeps
  # nikolai's home from one build to the next.
  if in_root "$root" id pi > /dev/null 2>&1; then
    in_root "$root" userdel --remove pi
  fi
  in_root "$root" systemd-sysusers
  in_root "$root" locale-gen
  local action unit
  while read -r action unit; do
    case $action in
      enable) in_root "$root" systemctl enable "$unit" ;;
      enable-global) in_root "$root" systemctl --global enable "$unit" ;;
      mask) in_root "$root" systemctl mask "$unit" ;;
      *)
        echo "image/units.txt: unknown action $action" >&2
        exit 1
        ;;
    esac
  done < <(list "$here/units.txt")
  unbind_system

  # Each Pi gets its own on /data (persist.list); the image's must not be shared by every Pi.
  : > "$root/etc/machine-id"
  echo the-max-mix > "$root/etc/hostname"
  rm -f "$root"/etc/ssh/ssh_host_*
  rm -rf "$root/var/lib/apt/lists/"* "$root/var/cache/"* "$root/var/log/"*.log

  step "Boot files for each slot"
  cp "$here/boot/config.txt" "$root/boot/firmware/config.txt"
  cp "$here/boot/cmdline.txt" "$root/boot/firmware/cmdline.txt"
}

# Each persist.list line becomes an fstab bind mount from /data. kiosk-persist.service makes the sources on /data
# (copying what the image has there, the first time) before any of them mounts.
persist() {
  local root=$1 kind target source
  local sources=$root/usr/lib/the-max-mix/persist-sources
  install -d -m 0755 "$(dirname "$sources")"
  : > "$sources"
  {
    echo
    echo '# From image/persist.list, by image/build.sh: the Pi'"'"'s own state, from /data.'
  } >> "$root/etc/fstab"
  while read -r kind target source; do
    if [[ $kind == dir ]]; then
      mkdir -p "$root$target"
    else
      mkdir -p "$(dirname "$root$target")"
      touch "$root$target"
    fi
    echo "$kind $target $source" >> "$sources"
    printf '/data/%s %s none bind,x-systemd.requires=kiosk-persist.service,x-systemd.after=kiosk-persist.service 0 0\n' \
      "$source" "$target" >> "$root/etc/fstab"
  done < <(list "$here/persist.list")
}

# A file system image of <dir> whose blocks depend only on its contents.
ext4_image() {
  local dir=$1 file=$2
  find "$dir" -xdev -exec touch --no-dereference --date="@$SOURCE_DATE_EPOCH" {} +
  local used
  used=$(du --summarize --block-size=1M --apparent-size "$dir" | cut -f1)
  echo "The root file system needs ${used} MiB of the ${ROOT_MIB} MiB slot"
  if ((used * 115 / 100 > ROOT_MIB)); then
    echo "The root file system needs ${used} MiB, too much for a ${ROOT_MIB} MiB slot" >&2
    exit 1
  fi
  # The whole slot, so a later release's file system that grew still fits the same layout. RAUC's adaptive update skips
  # the blocks a Pi already has, so the empty space costs nothing to download.
  E2FSPROGS_FAKE_TIME=$SOURCE_DATE_EPOCH mkfs.ext4 -q -F -L root -U "$ROOT_UUID" -E "hash_seed=$HASH_SEED,root_owner=0:0" \
    -T default -d "$dir" "$file" "${ROOT_MIB}M"
}

vfat_image() {
  local dir=$1 file=$2 path
  truncate --size="${BOOT_MIB}M" "$file"
  mkfs.vfat -n BOOT -i "$BOOT_ID" --invariant "$file" > /dev/null
  find "$dir" -exec touch --date="@$SOURCE_DATE_EPOCH" {} +
  # One at a time in a sorted order: mcopy -s copies a folder in whatever order the runner's file system lists it.
  while IFS= read -r -d '' path; do
    if [[ -d $dir/$path ]]; then
      MTOOLS_SKIP_CHECK=1 mmd -i "$file" "::/$path"
    else
      MTOOLS_SKIP_CHECK=1 mcopy -m -i "$file" "$dir/$path" "::/$path"
    fi
  done < <(cd "$dir" && find . -mindepth 1 -printf '%P\0' | LC_ALL=C sort -z)
}

# Names everything in a bundle but the app (/opt/the-max-mix) and release.env: the base layer (its base.id, beside the
# tarball) and what the build reads from image/. Two builds with the same answer differ only in the app, and a Pi that
# runs one can take the other's app alone (server/src/image-update.ts). Left out are the files no slot holds: the
# README, the cards' screens.json and CI's secrets-map.json. A new file in image/ counts until it is added to them.
os_fingerprint() {
  local base_tar=$1
  {
    cat "$(dirname "$base_tar")/base.id"
    git -c safe.directory="$repo" -C "$repo" ls-tree -r HEAD -- image \
      | grep -Ev $'\timage/(README\\.md|screens\\.json|secrets-map\\.json)$'
  } | sha256sum | cut -d' ' -f1
}

bundle() {
  local base_tar=$1 artefacts=$2 ref=$3 out=$4
  local commit
  commit=$(git -c safe.directory="$repo" -C "$repo" rev-parse HEAD)
  : "${RAUC_KEY:?RAUC_KEY must name the bundle signing key file}"
  export SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git -c safe.directory="$repo" -C "$repo" log -1 --format=%ct)}
  work=$(mktemp -d)
  local root=$work/root contents=$work/bundle
  mkdir -p "$root" "$contents"
  step "Unpacking the base layer"
  zstd --quiet --decompress --stdout "$base_tar" | tar --extract --numeric-owner --xattrs --acls --directory "$root"
  local os
  os=$(os_fingerprint "$base_tar")
  assemble "$root" "$artefacts" "$ref" "$commit" "$os"

  step "Making the boot and root file systems"
  mv "$root/boot/firmware" "$work/boot"
  mkdir "$root/boot/firmware"
  vfat_image "$work/boot" "$contents/boot.vfat"
  ext4_image "$root" "$contents/rootfs.ext4"

  sign_bundle "$contents" "$ref+$commit" "$out"
  pack_app "$root" "$ref+$commit" "$os" "$out"
}

# Signs <contents> (boot.vfat and rootfs.ext4) as <out>/the-max-mix.raucb, version <version>.
sign_bundle() {
  local contents=$1 version=$2 out=$3
  cat > "$contents/manifest.raucm" << EOF
[update]
compatible=the-max-mix-pi
version=$version
build=$SOURCE_DATE_EPOCH

[bundle]
format=verity

[image.rootfs]
filename=rootfs.ext4
adaptive=block-hash-index

[image.boot]
filename=boot.vfat
adaptive=block-hash-index
EOF
  mkdir -p "$out"
  rm -f "$out/the-max-mix.raucb"
  step "Signing the bundle ($version)"
  # zstd packs the bundle's squashfs several times faster than mksquashfs's gzip; the Pis' kernel reads both
  # (CONFIG_SQUASHFS_ZSTD).
  rauc bundle --cert="${RAUC_CERT:-$here/rootfs/etc/rauc/keyring.pem}" --key="$RAUC_KEY" \
    --mksquashfs-args="-comp zstd -Xcompression-level 6" "$contents" "$out/the-max-mix.raucb"
  step "Built $out/the-max-mix.raucb ($(mib "$out/the-max-mix.raucb"))"
}

# The app alone, as the root file system <root> has it, with the release.env that names it. The signed
# the-max-mix.app.json says which version it is, which OS it goes with and what the archive must hash to.
pack_app() {
  local root=$1 version=$2 os=$3 out=$4
  step "Packing the app on its own"
  mkdir -p "$out"
  local app=$out/the-max-mix.app
  # gzip -n leaves the time out of the gzip header, so the same app packs to the same bytes.
  tar --create --file=- --sort=name --numeric-owner --owner=0 --group=0 --mtime="@$SOURCE_DATE_EPOCH" \
    --directory="$root/opt/the-max-mix" app server shared \
    --directory="$root/usr/lib/the-max-mix" release.env | gzip -n > "$app.tar.gz"
  jq --null-input --arg version "$version" --arg os "$os" \
    --arg sha256 "$(sha256sum < "$app.tar.gz" | cut -d' ' -f1)" --argjson size "$(stat --format=%s "$app.tar.gz")" \
    '{version: $version, os: $os, sha256: $sha256, size: $size}' > "$app.json"
  openssl dgst -sha256 -sign "$RAUC_KEY" -out "$app.json.sig" "$app.json"
  step "Built $app.tar.gz ($(mib "$app.tar.gz")) for OS $os"
}

# The app's config.json (web/src/config/runtimeConfig.ts): what differs between the beta channel's app and stable's.
# The stable app names countdown.run alone, never countdown.build.
app_config() {
  local countdown=$1 version=$2 domain
  case $countdown in
    dev) domain=countdown.build ;;
    production) domain=countdown.run ;;
    *)
      echo "countdown must be dev or production, got: $countdown" >&2
      exit 1
      ;;
  esac
  jq --null-input --arg domain "$domain" --arg version "$version" \
    '{countdownServer: "https://app.\($domain)", countdownApi: "https://api.\($domain)", version: $version}'
}

# A beta bundle as a stable release: its slots as they are, but for the app's config.json and release.env, so that
# stable Pis run exactly what beta Pis tested, under the stable release's name and against <countdown>'s server. The
# commit stays the beta's.
promote() {
  local raucb=$1 ref=$2 countdown=$3 out=$4
  : "${RAUC_KEY:?RAUC_KEY must name the bundle signing key file}"
  work=$(mktemp -d)
  step "Checking and unpacking $raucb"
  # $RAUC_KEYRING stands in for the Pis' keyring when a check build tries this on its throwaway-signed bundle.
  rauc extract --keyring="${RAUC_KEYRING:-$here/rootfs/etc/rauc/keyring.pem}" "$raucb" "$work/bundle"
  local old_version build commit
  old_version=$(sed -n 's/^version=//p' "$work/bundle/manifest.raucm")
  build=$(sed -n 's/^build=//p' "$work/bundle/manifest.raucm")
  commit=${old_version#*+}
  if [[ -z $build || $commit == "$old_version" ]]; then
    echo "$raucb has no version <ref>+<commit> and build time in its manifest" >&2
    exit 1
  fi
  export SOURCE_DATE_EPOCH=$build
  local contents=$work/contents root=$work/root
  mkdir -p "$contents" "$root"
  mv "$work/bundle/boot.vfat" "$work/bundle/rootfs.ext4" "$contents/"

  step "Making ${old_version%%+*} into $ref"
  local loop
  loop=$(losetup --find --show "$contents/rootfs.ext4")
  loops+=("$loop")
  mount -o noatime "$loop" "$root"
  mounts+=("$root")
  local release=$root/usr/lib/the-max-mix/release.env
  local os
  os=$(sed -n 's/^KIOSK_RELEASE_OS=//p' "$release")
  app_config "$countdown" "$ref" > "$root/opt/the-max-mix/app/config.json"
  sed -i "s/^KIOSK_RELEASE_REF=.*/KIOSK_RELEASE_REF=$ref/" "$release"
  touch --date="@$SOURCE_DATE_EPOCH" "$root/opt/the-max-mix/app/config.json" "$release"
  chmod 0644 "$root/opt/the-max-mix/app/config.json"
  pack_app "$root" "$ref+$commit" "$os" "$out"
  umount "$root"
  mounts=()
  losetup --detach "$loop"
  loops=()
  sign_bundle "$contents" "$ref+$commit" "$out"
}

# Puts a screen's own config.txt lines on the card file $1, for screens.json's image $2: into slot A's config.txt, so the
# first boot already shows on the screen, and on the first partition as the-max-mix-config.txt, which the first boot
# moves to /data/the-max-mix/config.txt (kiosk-first-boot.ts CARD_CONFIG) so that every update writes them into its slot.
screen_card() {
  local card=$1 image=$2 screens=$3
  local autoboot="$card@@$((2048 * 512))" boot_a="$card@@$(((2048 + AUTOBOOT_MIB * 2048) * 512))"
  local lines=$work/own-config.txt config=$work/config.txt
  jq -r --arg image "$image" \
    '.[] | select((.image // "") == $image) | .config[] | gsub("^\\s+|\\s+$"; "") | select(. != "")' "$screens" > "$lines"
  [[ -s $lines ]] || {
    echo "screens.json: $image has no config lines" >&2
    exit 1
  }
  MTOOLS_SKIP_CHECK=1 mcopy -i "$autoboot" "$lines" ::/the-max-mix-config.txt
  # The same block, between the same two lines, as the updater writes (image-update.ts configWithOwn), so that
  # `kiosk-update boot-config` finds it there and changes nothing.
  MTOOLS_SKIP_CHECK=1 mcopy -n -i "$boot_a" ::/config.txt "$config"
  local image_config
  image_config=$(< "$config")
  printf '%s\n\n%s\n[all]\n%s\n%s\n' "$image_config" \
    "# The Pi's own settings, from /data/the-max-mix/config.txt. Edit them there: kiosk-update writes them here." \
    "$(< "$lines")" \
    "# The end of the Pi's own settings." > "$config.new"
  MTOOLS_SKIP_CHECK=1 mcopy -o -i "$boot_a" "$config.new" ::/config.txt
}

card() {
  local raucb=$1 out=$2
  work=$(mktemp -d)
  local card=$work/the-max-mix.img
  step "Checking and unpacking $raucb"
  rauc extract --keyring="$here/rootfs/etc/rauc/keyring.pem" "$raucb" "$work/bundle"
  local version
  version=$(sed -n 's/^version=//p' "$work/bundle/manifest.raucm")

  # 1 autoboot, 2 boot-a, 3 boot-b, 4 root-a, 5 root-b, 6 data. The file ends after root-a: slot B is filled by the first
  # update, and kiosk-first-boot.ts moves the GPT's backup header to the card's end and grows data over the rest.
  local start=2048 size
  local -a parts=()
  part() {
    local label=$1 mib=$2 type=$3
    size=$((mib * 2048))
    parts+=("start=$start, size=$size, type=$type, name=$label")
    start=$((start + size))
  }
  local fat=EBD0A0A2-B9E5-4433-87C0-68B6B72699C7 linux=0FC63DAF-8483-4772-8E79-3D69D8477DE4
  part autoboot "$AUTOBOOT_MIB" "$fat"
  part boot-a "$BOOT_MIB" "$fat"
  part boot-b "$BOOT_MIB" "$fat"
  part root-a "$ROOT_MIB" "$linux"
  local end_of_file=$start
  part root-b "$ROOT_MIB" "$linux"
  part data "$DATA_MIB" "$linux"
  truncate --size=$(((start + 34) * 512)) "$card"
  printf 'label: gpt\nfirst-lba: 2048\n%s\n' "$(printf '%s\n' "${parts[@]}")" | sfdisk --quiet "$card"

  local loop
  loop=$(losetup --find --show --partscan "$card")
  loops+=("$loop")
  step "Writing the partitions"
  mkfs.vfat -n bootfs -i 4d4d4941 "${loop}p1" > /dev/null
  printf '[all]\ntryboot_a_b=1\nboot_partition=2\n[tryboot]\nboot_partition=2\n' > "$work/autoboot.txt"
  MTOOLS_SKIP_CHECK=1 mcopy -i "${loop}p1" "$work/autoboot.txt" ::/autoboot.txt
  # Imager writes the file and no more, so a card that was a kiosk before keeps its old data partition: this says the
  # card was just flashed, and the first boot formats the data partition and takes it off (kiosk-first-boot.ts
  # FRESH_CARD).
  printf 'Flashed with THE MAX MIX %s: the first boot formats the data partition, then deletes this file.\n' \
    "$version" > "$work/the-max-mix-fresh-card"
  MTOOLS_SKIP_CHECK=1 mcopy -i "${loop}p1" "$work/the-max-mix-fresh-card" ::/the-max-mix-fresh-card
  dd if="$work/bundle/boot.vfat" of="${loop}p2" bs=4M conv=fsync status=none
  dd if="$work/bundle/rootfs.ext4" of="${loop}p4" bs=4M conv=fsync status=none
  losetup --detach "$loop"
  loops=()
  # Imager writes the file and no more, so it ends after root-a: slot B is filled by the first update, and
  # kiosk-first-boot.ts moves the GPT backup header to the card's end and formats data over the rest, whatever a card
  # used before still has there.
  truncate --size=$((end_of_file * 512)) "$card"

  # One card for each of screens.json's images: the plain one, for the screens the Pi finds by itself, and one for each
  # screen that needs its own config.txt lines. Imager writes the file and no more, so the screen chosen there can
  # reach the Pi only as a card of its own.
  local screens=$here/screens.json
  jq -e 'all(.[];
      (.name | type == "string") and (.pis | length > 0)
      and ((.image // "") | test("^[a-z0-9-]*$"))
      and (((.image // "") == "") == ((.config // []) | length == 0)))
    and ([.[] | .image // "" | select(. != "")] | length == (unique | length))' "$screens" > /dev/null \
    || {
      echo "screens.json: each screen needs a name and pis, and an image of its own exactly when it has config lines" >&2
      exit 1
    }
  mkdir -p "$out"
  local url=${IMAGE_URL:?IMAGE_URL must be where the plain card will be downloaded from}
  local extract_size images_json=$work/images.json image
  extract_size=$(stat --format=%s "$card")
  : > "$images_json"
  while IFS= read -r image; do
    local this=$card this_url=$url
    if [[ -n $image ]]; then
      this=$work/the-max-mix-$image.img
      this_url=${url%.img.zst}-$image.img.zst
      step "Writing the card for $image"
      cp --sparse=always "$card" "$this"
      screen_card "$this" "$image" "$screens"
    fi
    local file=${this_url##*/}
    step "Hashing and compressing $file"
    zstd --quiet --threads=0 -6 --stdout "$this" > "$out/$file"
    jq --null-input --arg image "$image" --arg url "$this_url" \
      --arg extract_sha256 "$(sha256sum "$this" | cut -d' ' -f1)" \
      --argjson download_size "$(stat --format=%s "$out/$file")" \
      --arg download_sha256 "$(sha256sum "$out/$file" | cut -d' ' -f1)" \
      '{image: $image, url: $url, extract_sha256: $extract_sha256, download_size: $download_size,
        download_sha256: $download_sha256}' >> "$images_json"
    [[ -z $image ]] || rm "$this"
    step "Built $out/$file ($(mib "$out/$file")) from $version"
  done < <(jq -r '[.[] | .image // ""] | unique | .[]' "$screens")

  # Imager's list: a device for each Pi and screen that go together, and the card for each. A device's tag names its
  # card, so choosing the device leaves exactly one OS to choose.
  local upstream_json=$work/upstream.json
  upstream > "$upstream_json"
  jq --null-input \
    --slurpfile upstream "$upstream_json" \
    --slurpfile screens "$screens" \
    --slurpfile images "$images_json" \
    --arg version "$version" \
    --argjson extract_size "$extract_size" \
    --arg date "$(date -u +%F)" \
    'def tag: "the-max-mix" + (if . == "" then "" else "-" + . end);
    $upstream[0].os as $base | {
      imager: {devices: [
        $upstream[0].devices[] as $pi | $screens[0][] | select(.pis | any(IN($pi.tags[])))
        | ($pi | del(.default)) + {
            name: "\($pi.name) with \(.name)",
            description: (.description // $pi.description),
            tags: [.image // "" | tag],
            matching_type: "exclusive"
          }
      ]},
      os_list: [$images[] | . as $card | {
        name: "The Max Mix",
        description: (
          "THE MAX MIX kiosk \($version). Updates itself."
          + ([$screens[0][] | select((.image // "") == $card.image) | .name] | " For: " + join(", ") + ".")
        ),
        icon: $base.icon,
        website: "https://github.com/nvor-labs/the-max-mix",
        url: $card.url,
        extract_size: $extract_size,
        extract_sha256: $card.extract_sha256,
        image_download_size: $card.download_size,
        image_download_sha256: $card.download_sha256,
        release_date: $date,
        init_format: $base.init_format,
        devices: [$card.image | tag],
        capabilities: ($base.capabilities // [])
      }]
    }' > "$out/the-max-mix.rpi-imager-manifest"
  step "Built $out/the-max-mix.rpi-imager-manifest"
}

usage() {
  sed -n '2,/^set /p' "${BASH_SOURCE[0]}" | sed '$d' >&2
  exit 2
}
command=${1:-}
shift || true
case $command:$# in
  upstream:0) upstream ;;
  base:2) base "$@" ;;
  bundle:4) bundle "$@" ;;
  app-config:2) app_config "$@" ;;
  promote:4) promote "$@" ;;
  card:2) card "$@" ;;
  *) usage ;;
esac
