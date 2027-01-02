#!/usr/bin/env bash
# Puts the system tools of the lint checks (ShellCheck, editorconfig-checker and actionlint) in a folder:
#
#   scripts/ci/lint-tools.sh <folder>
#
# They are not npm devDependencies: the npm packages for ShellCheck and editorconfig-checker only download these same
# GitHub releases when first run (unchecked, and on every job), and actionlint's is an unofficial WebAssembly build that
# lags behind. Each is pinned here and checked against its SHA-256, for x86-64 and arm64. A download is retried:
# GitHub's release downloads fail now and then (HTTP 503 and 618). A folder that has these versions is left as it is.
# cspell:ignore koalaman rhysd
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <folder>" >&2
  exit 1
fi
bin=$1

# A new version also needs its two SHA-256s below.
SHELLCHECK_VERSION=0.11.0
EDITORCONFIG_CHECKER_VERSION=4.0.2
ACTIONLINT_VERSION=1.7.12

case $(uname -m) in
  x86_64)
    shellcheck=x86_64 other=amd64
    shellcheck_sha256=8c3be12b05d5c177a04c29e3c78ce89ac86f1595681cab149b65b97c4e227198
    editorconfig_sha256=44efaef3ed14c6ab52eb87481d78e5e5c204796dccf26e2f4598a61ba17f8003
    actionlint_sha256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8
    ;;
  aarch64 | arm64)
    shellcheck=aarch64 other=arm64
    shellcheck_sha256=12b331c1d2db6b9eb13cfca64306b1b157a86eb69db83023e261eaa7e7c14588
    editorconfig_sha256=abad76da8c9950fdc2a314bcd66969172aa823e9c595fa7e3a389a91e34d025e
    actionlint_sha256=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6
    ;;
  *)
    echo "No lint tools for $(uname -m)" >&2
    exit 1
    ;;
esac

versions="$shellcheck $SHELLCHECK_VERSION $EDITORCONFIG_CHECKER_VERSION $ACTIONLINT_VERSION"
[[ $(cat "$bin/versions" 2> /dev/null) != "$versions" ]] || exit 0

mkdir -p "$bin"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fetch() {
  curl -fsSL --retry 3 --retry-all-errors -o "$work/$1" "https://github.com/$2"
  echo "$3  $work/$1" | sha256sum --check --strict -
}

fetch shellcheck.tar.xz \
  "koalaman/shellcheck/releases/download/v$SHELLCHECK_VERSION/shellcheck-v$SHELLCHECK_VERSION.linux.$shellcheck.tar.xz" \
  "$shellcheck_sha256"
tar -xJf "$work/shellcheck.tar.xz" -C "$bin" --strip-components=1 "shellcheck-v$SHELLCHECK_VERSION/shellcheck"
fetch editorconfig-checker.tar.gz \
  "editorconfig-checker/editorconfig-checker/releases/download/v$EDITORCONFIG_CHECKER_VERSION/editorconfig-checker-linux-$other.tar.gz" \
  "$editorconfig_sha256"
tar -xzf "$work/editorconfig-checker.tar.gz" -C "$bin" editorconfig-checker
fetch actionlint.tar.gz \
  "rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION/actionlint_${ACTIONLINT_VERSION}_linux_$other.tar.gz" \
  "$actionlint_sha256"
tar -xzf "$work/actionlint.tar.gz" -C "$bin" actionlint
echo "$versions" > "$bin/versions"
