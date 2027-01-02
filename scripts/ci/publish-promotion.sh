#!/usr/bin/env bash
# Publishes a stable release on GitHub from GitLab's pipeline, once its tag is there:
#
#   scripts/ci/publish-promotion.sh <beta tag> <latest> <commit> <out>
#
# <beta tag> is the beta release that it promotes, <latest> the release that was the latest when the promotion started
# (read-promotion.sh gives both), <commit> the one both tags are on, and <out> is image/build.sh promote's output for
# it, signed with the real key (the signed job). v1.2.3-beta becomes v1.2.3, in this order, so that no Pi and no phone
# sees half a release:
#
#   1. the beta's wizard is fetched, and has to have the signature GitLab's pipeline made of it;
#   2. a draft release, which only those who may write here see, with notes since the stable release before it, and on
#      it the bundle, the app, the wizard with its signature, and last bundle.txt, which names the bundle;
#   3. the draft is published as the latest release, which stable Pis read (server/src/image-update.ts), unless another
#      release than <latest> is that by now: someone took the Pis back to it in the meantime (release.yml), or another
#      promotion came first. The release then stays a draft, which release.yml can still publish.
#
# A draft is one that a stopped run left, and is finished. So is a release with nothing on it, which was made by hand
# with the tag: it becomes a draft first. Any other release is out, and is left as it is: the Pis may run it, and its
# files never change under them, or its bundle.txt was taken away to keep them off it.
# gh reads GH_TOKEN, which may write the repository's contents, and GH_REPO. Run it at the top of the repository, as a
# user who may sudo: the build's files are root's.
set -euo pipefail
# cspell:ignore sigstore

if [[ $# -ne 4 ]]; then
  echo "Usage: $0 <beta tag> <latest> <commit> <out>" >&2
  exit 1
fi
beta=$1
latest=$2
commit=$3
out=$4

if [[ ! $beta =~ ^(v[0-9]+\.[0-9]+\.[0-9]+)-beta(\.[0-9]+)?$ ]]; then
  echo "A beta release's tag looks like v1.2.3-beta or v1.2.3-beta.2, got: $beta" >&2
  exit 1
fi
stable=${BASH_REMATCH[1]}
if [[ -z ${GH_TOKEN:-} || -z ${GH_REPO:-} ]]; then
  echo 'No GH_TOKEN or no GH_REPO' >&2
  exit 1
fi

# Under the names the release gives them. A job that is run again finds them renamed.
stem=the-max-mix-$stable
files=()
for kind in raucb app.tar.gz app.json app.json.sig; do
  [[ -e $out/$stem.$kind ]] || sudo mv "$out/the-max-mix.$kind" "$out/$stem.$kind"
  files+=("$out/$stem.$kind")
done
# The bundle came from the beta's release and the commit from its tag, which could have been moved since.
version=$(jq --raw-output .version "$out/$stem.app.json")
if [[ $version != "$stable+$commit" ]]; then
  echo "The bundle is $version, not $stable from $beta's commit $commit" >&2
  exit 1
fi

state='if .isDraft then "draft" elif .assets == [] then "empty" else "out" end'
found=$(gh release view "$stable" --json isDraft,assets --jq "$state" 2> /dev/null) || found=
if [[ $found == out ]]; then
  echo "$stable is out already, and is left as it is. Release a new beta version to promote." >&2
  exit 1
fi

# 1. Under the stable release's name, byte for byte: the signature names the archive by its digest.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
names=$(gh release view "$beta" --json assets --jq '.assets[].name')
wizard=()
for end in tar.gz tar.gz.sigstore.json; do
  if ! grep --quiet --line-regexp --fixed-strings "wizard-$beta.$end" <<< "$names"; then
    echo "$beta has no wizard signed by GitLab's pipeline (wizard-$beta.$end). Release a new beta and promote that." >&2
    exit 1
  fi
  gh release download "$beta" --pattern "wizard-$beta.$end" --output "$work/wizard-$stable.$end"
  wizard+=("$work/wizard-$stable.$end")
done
scripts/ci/verify-wizard-signature.sh "$beta" "${wizard[@]}"

# 2.
if [[ -z $found ]]; then
  previous=$(gh release list --exclude-pre-releases --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName // ""')
  gh release create "$stable" --draft --verify-tag --title "$stable" --generate-notes \
    ${previous:+--notes-start-tag "$previous"}
elif [[ $found == empty ]]; then
  gh release edit "$stable" --draft
fi
# A release made by hand with the tag was the latest itself, until it became a draft.
if [[ $latest == "$stable" ]]; then
  latest=$(scripts/ci/latest-release.sh)
fi
scripts/upload-release-assets.sh "$stable" "${files[@]}"
gh release upload "$stable" "${wizard[@]}" --clobber
echo "https://github.com/$GH_REPO/releases/download/$stable/$stem.raucb" > "$work/bundle.txt"
gh release upload "$stable" "$work/bundle.txt" --clobber

# 3.
now=$(scripts/ci/latest-release.sh)
if [[ $now != "$latest" ]]; then
  echo "The latest release is $now, and was $latest when this promotion started, so $stable stays a draft and the Pis" \
    "stay on $now. To release $stable all the same, run Actions > Release on GitHub with $stable." >&2
  exit 1
fi
gh release edit "$stable" --draft=false --latest
echo "Promoted $beta to $stable: https://github.com/$GH_REPO/releases/tag/$stable"
