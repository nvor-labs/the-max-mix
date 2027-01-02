#!/usr/bin/env bash
# Prints the beta release that a stable tag promotes, and the release that was the latest when the promotion started,
# with a space between them (none for the latest when there was no release yet):
#
#   scripts/ci/read-promotion.sh <stable tag> <commit>
#
# GitHub's promote.yml writes both in the tag's message, as the lines "Beta: v1.2.3-beta.2" and "Latest: v1.2.2". A tag
# pushed by hand may have neither. It then promotes the one beta of its version on the same commit, and the promotion
# starts here. Where that commit has several betas, the tag has to say which: each is a build of its own, and only the
# one that was tried may go out. A stable tag on a commit with no beta of its version is refused, since no Pi has run
# what it would release. So is one that GitHub does not have on this commit, as when it was made in GitLab. The tags are
# GitHub's, read from there, not GitLab's copies.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <stable tag> <commit>" >&2
  exit 1
fi
stable=$1
commit=$2
repository=${REPOSITORY:-https://github.com/nvor-labs/the-max-mix.git}

if [[ ! $stable =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "A stable release's tag looks like v1.2.3, got: $stable" >&2
  exit 1
fi

tags=$(git ls-remote "$repository" "refs/tags/$stable" "refs/tags/$stable^{}" "refs/tags/$stable-beta*")
pattern="^-beta(\.[0-9]+)?$"
tagged=false
betas=
while read -r sha ref; do
  # A signed tag is listed twice: as itself, and as the commit it is on, with ^{} after its name.
  tag=${ref#refs/tags/}
  tag=${tag%"^{}"}
  if [[ $sha == "$commit" && $tag == "$stable" ]]; then
    tagged=true
  elif [[ $sha == "$commit" && ${tag#"$stable"} =~ $pattern ]]; then
    betas+=" $tag"
  fi
done <<< "$tags"
betas=${betas# }

if [[ $tagged == false ]]; then
  echo "$stable is not on GitHub, or not on $commit there. Make a release's tag on GitHub, which GitLab mirrors." >&2
  exit 1
fi
if [[ -z $betas ]]; then
  echo "No beta of $stable is tagged on $commit. Put the stable tag on the commit of the beta it promotes." >&2
  exit 1
fi

# The tag's message, with no files. A plain tag is the commit itself and has none.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git init --quiet --bare "$work"
git -C "$work" fetch --quiet --depth=1 --filter=tree:0 --no-tags "$repository" "refs/tags/$stable"
message=
if [[ $(git -C "$work" cat-file -t FETCH_HEAD) == tag ]]; then
  message=$(git -C "$work" cat-file tag FETCH_HEAD | sed '1,/^$/d')
fi

beta=$(sed -n 's/^Beta: //p' <<< "$message")
if [[ -z $beta && $betas == *' '* ]]; then
  echo "$stable does not say which beta it promotes, and its commit has several: $betas. Delete the tag on GitHub, run" \
    "Actions > Promote there with the beta you tried, then press Retry here." >&2
  exit 1
fi
beta=${beta:-$betas}
if [[ " $betas " != *" $beta "* ]]; then
  echo "$stable says that it promotes $beta, which is not a beta of it on the same commit ($betas)." >&2
  exit 1
fi
latest=$(sed -n 's/^Latest: //p' <<< "$message")
if [[ -z $latest ]]; then
  latest=$("$(dirname "$0")/latest-release.sh")
fi
echo "$beta $latest"
