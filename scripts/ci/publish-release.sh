#!/usr/bin/env bash
# Publishes a beta release on GitHub from GitLab's pipeline, as release.yml and bundle.yml did there:
#
#   scripts/ci/publish-release.sh <tag> <out> <wizard.tar.gz>
#
# <out> is image/build.sh bundle's output, signed with the real key (the signed job), and beside <wizard.tar.gz> lies
# the signature the wizard job made of it (<wizard.tar.gz>.sigstore.json). In this order, so that no Pi and no phone
# sees half a release:
#
#   1. the pre-release for the tag, with notes from the merged pull requests, and on it the bundle and the app;
#   2. the phone's wizard and its signature, which countdown-server checks before it serves the wizard;
#   3. bundle.txt, which names the bundle: a release is complete once it has one;
#   4. the rolling beta pre-release's bundle.txt, which beta Pis read (server/src/image-update.ts), and its tag.
#
# A release that already has a bundle.txt is left as it is: the Pis may run it, and its files never change under
# them. To make an earlier release current again, run GitHub's Release workflow by hand.
# gh reads GH_TOKEN, which may write the repository's contents, and GH_REPO. Run it at the top of the repository, as a
# user who may sudo: the build's files are root's.
set -euo pipefail
# cspell:ignore sigstore

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <tag> <out> <wizard.tar.gz>" >&2
  exit 1
fi
tag=$1
out=$2
wizard=$3
channel=beta

if [[ ! $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+-beta(\.[0-9]+)?$ ]]; then
  echo "A beta release's tag looks like v1.2.3-beta or v1.2.3-beta.2, got: $tag" >&2
  exit 1
fi
if [[ -z ${GH_TOKEN:-} || -z ${GH_REPO:-} ]]; then
  echo 'No GH_TOKEN or no GH_REPO' >&2
  exit 1
fi
if [[ ! -f $wizard || ! -f $wizard.sigstore.json ]]; then
  echo "No $wizard, or no signature of it beside it" >&2
  exit 1
fi

names=$(gh release view "$tag" --json assets --jq '.assets[].name' 2> /dev/null) || names=
if grep --quiet --line-regexp bundle.txt <<< "$names"; then
  echo "$tag is already released, and is left as it is" >&2
  exit 1
fi

# 1. What a run that stopped half way left is taken over: its files are replaced one by one.
if gh release view "$tag" > /dev/null 2>&1; then
  gh release edit "$tag" --draft=false --prerelease --latest=false
else
  gh release create "$tag" --verify-tag --generate-notes --prerelease --latest=false --title "$tag"
fi
stem=the-max-mix-$tag
files=()
for kind in raucb app.tar.gz app.json app.json.sig; do
  # A job that is run again finds them renamed.
  [[ -e $out/$stem.$kind ]] || sudo mv "$out/the-max-mix.$kind" "$out/$stem.$kind"
  files+=("$out/$stem.$kind")
done
scripts/upload-release-assets.sh "$tag" "${files[@]}"

# A stable release that is the latest stays it, even an older one: the Pis were rolled back to it by hand. Only when
# the latest is not a stable release (or there is none) does the newest stable one become it.
latest=$(gh api "repos/$GH_REPO/releases/latest" --jq .tag_name 2> /dev/null) || latest=
if [[ ! $latest =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  stable=$(gh release list --exclude-pre-releases --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName // ""')
  if [[ -n $stable ]]; then
    gh release edit "$stable" --latest
  fi
fi

# 2. and 3. Under the names the release gives them.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$wizard" "$work/wizard-$tag.tar.gz"
cp "$wizard.sigstore.json" "$work/wizard-$tag.tar.gz.sigstore.json"
gh release upload "$tag" "$work/wizard-$tag.tar.gz" "$work/wizard-$tag.tar.gz.sigstore.json" --clobber
echo "https://github.com/$GH_REPO/releases/download/$tag/$stem.raucb" > "$work/bundle.txt"
gh release upload "$tag" "$work/bundle.txt" --clobber

# 4. The channel's tag moves to the release's commit, so its page says what it holds.
sha=$(gh api "repos/$GH_REPO/commits/$tag" --jq .sha)
if gh api "repos/$GH_REPO/git/ref/tags/$channel" --silent 2> /dev/null; then
  gh api --method PATCH "repos/$GH_REPO/git/refs/tags/$channel" -f sha="$sha" -F force=true > /dev/null
else
  gh api "repos/$GH_REPO/git/refs" -f ref="refs/tags/$channel" -f sha="$sha" > /dev/null
fi
if ! gh release view "$channel" > /dev/null 2>&1; then
  gh release create "$channel" --prerelease --latest=false --title "$channel" \
    --notes "The beta channel: its bundle.txt names the current beta release's bundle, which Pis on the beta channel install."
fi
gh release upload "$channel" "$work/bundle.txt" --clobber
gh release edit "$channel" --notes "The beta channel, now $tag: Pis on the beta channel install its bundle."
echo "Released $tag, and the beta channel now installs it: $(< "$work/bundle.txt")"
