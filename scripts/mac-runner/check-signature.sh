#!/usr/bin/env bash
# Usage: check-signature.sh REPOSITORY SIGNERS COMMIT
# Succeeds only if a key in SIGNERS (ssh-keygen's allowed_signers) signed the commit, or a tag on it. Signing a tag is how
# to let in a commit someone else made: a merge GitHub signed, Renovate's or Claude's.
# Everything comes from REPOSITORY by its hash, and nothing in it is run or checked out. Whatever goes wrong refuses.
set -euo pipefail
# cspell:ignore nonexistent

if (($# != 3)) || [[ ! $3 =~ ^[0-9a-f]{40}$ || ! -s $2 ]]; then
  echo "usage: check-signature.sh REPOSITORY SIGNERS COMMIT" >&2
  exit 2
fi
repository=$1
signers=$(realpath "$2")
commit=$3

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# With no settings but these, so that only SIGNERS decides. Signatures of other kinds (GPG, as GitHub's own) never count.
plain_git() {
  env -i PATH="$PATH" HOME=/nonexistent GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 \
    git -C "$work" -c gpg.ssh.allowedSignersFile="$signers" -c gpg.program=false -c gpg.x509.program=false "$@"
}
fetch() {
  plain_git fetch --quiet --depth=1 --filter=tree:0 --no-tags "$repository" "$1"
}

plain_git init --quiet --bare
fetch "$commit"
if plain_git verify-commit "$commit" > /dev/null 2>&1; then
  echo "$commit is signed with a key this runner trusts"
  exit 0
fi

# ls-remote lists a tag object's commit as the tag's name with ^{} at its end. A tag without one has no signature.
tags=$(plain_git ls-remote --tags "$repository" | sed -n "s/^$commit\trefs\/tags\/\(.*\)^{}\$/\1/p")
while IFS= read -r tag; do
  [[ -n $tag ]] || continue
  fetch "refs/tags/$tag:refs/tags/$tag"
  if [[ $(plain_git rev-parse "refs/tags/$tag^{commit}") == "$commit" ]] \
    && plain_git verify-tag "refs/tags/$tag" > /dev/null 2>&1; then
    echo "$commit is approved by the signed tag $tag"
    exit 0
  fi
done <<< "$tags"

echo "Refused: neither $commit nor a tag on it is signed with a key this runner trusts" >&2
exit 1
