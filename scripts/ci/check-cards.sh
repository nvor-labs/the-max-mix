#!/usr/bin/env bash
# Builds the cards a promotion makes from a promoted bundle that a throwaway key signed, and checks them: each must
# unpack to what Imager's list says, with the bundle's root file system where root-a is, and a screen's own card must
# have its config.txt lines.
#
#   scripts/ci/check-cards.sh <work> [<unpacked bundle>]
#
# <work> holds promoted/ and check.cert.pem, as for check-promoted.sh, whose unpacked bundle (<work>/promote-check) it
# reads unless another folder is given. A folder that is not there yet gets the bundle unpacked into it, so that this
# can run beside check-promoted.sh and not after it. The cards stay in <work>/card, and $IMAGE_URL is where the plain
# one will be downloaded from, when they are to be published (publish-cards.sh).
# cspell:ignore mtype ltrimstr
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo "Usage: $0 <work> [<unpacked bundle>]" >&2
  exit 1
fi
work=$1
unpacked=${2:-$work/promote-check}

card=$work/card
sudo rm -rf "$card"
sudo env RAUC_KEYRING="$work/check.cert.pem" IMAGE_URL="${IMAGE_URL:-https://example.com/the-max-mix-v0.0.0.img.zst}" \
  image/build.sh card "$work/promoted/the-max-mix.raucb" "$card"
fail() {
  echo "::error::Card: $*"
  exit 1
}
if ! sudo test -d "$unpacked"; then
  # Under its own name only once it is whole, for a job that is run again after it stopped half way.
  sudo rm -rf "$unpacked.part"
  sudo rauc extract --keyring="$work/check.cert.pem" "$work/promoted/the-max-mix.raucb" "$unpacked.part"
  sudo mv "$unpacked.part" "$unpacked"
fi
root_sha=$(sudo sha256sum "$unpacked/rootfs.ext4" | cut -d' ' -f1)
while IFS=$'\t' read -r url size sha image; do
  file=$card/${url##*/}
  zstd --quiet --decompress --stdout "$file" > "$work/card.img"
  [[ $(stat --format=%s "$work/card.img") == "$size" ]] || fail "$file is not $size bytes unpacked"
  [[ $(sha256sum < "$work/card.img" | cut -d' ' -f1) == "$sha" ]] || fail "$file unpacks to another sha256"
  # The table names partitions past the file's end, so sfdisk reads it only on something as big as a card.
  head --bytes=1M "$work/card.img" > "$work/table.img"
  truncate --size=16G "$work/table.img"
  start() {
    sfdisk --dump "$work/table.img" 2> /dev/null | sed -n "s/.*start= *\([0-9]*\),.*name=\"$1\".*/\1/p"
  }
  root_a=$(start root-a) boot_a=$(start boot-a)
  [[ -n $root_a && -n $boot_a ]] || fail "$file has no root-a or boot-a partition"
  [[ $(tail --bytes=+$((root_a * 512 + 1)) "$work/card.img" | sha256sum | cut -d' ' -f1) == "$root_sha" ]] \
    || fail "$file does not hold the bundle's rootfs.ext4 at root-a"
  config=$(MTOOLS_SKIP_CHECK=1 mtype -i "$work/card.img@@$((boot_a * 512))" ::/config.txt)
  while IFS= read -r line; do
    grep -qxF -- "$line" <<< "$config" || fail "$file's config.txt lacks: $line"
  done < <(jq -r --arg image "$image" '.[] | select((.image // "") == $image) | .config // [] | .[]' image/screens.json)
  rm "$work/card.img" "$work/table.img"
  echo "$file unpacks as its list entry says"
done < <(jq -r '.os_list[]
  | [.url, .extract_size, .extract_sha256, (.devices[0] | ltrimstr("the-max-mix") | ltrimstr("-"))] | @tsv' \
  "$card/the-max-mix.rpi-imager-manifest")
