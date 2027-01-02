#!/usr/bin/env bash
# Checks a beta release's wizard archive against the signature GitLab's wizard job made of it
# (scripts/ci/sign-wizard.sh):
#
#   scripts/ci/verify-wizard-signature.sh <beta tag> <wizard.tar.gz> <wizard.tar.gz.sigstore.json>
#
# It passes only if Sigstore's log and certificate say that GitLab ran this project's .gitlab-ci.yml for that very beta
# and it signed these bytes. So another beta's wizard does not pass, whatever its file is called. A promotion takes the
# wizard on this alone (publish-promotion.sh), and puts it on the stable release under the stable tag's name.
# countdown-server takes one on the same signature where GitHub's attestation does not hold up, from any beta of this
# project, and also checks the project's number and that the runner was the project's own.
set -euo pipefail
# cspell:ignore cosign sigstore

if [[ $# -ne 3 ]]; then
  echo "Usage: $0 <beta tag> <wizard.tar.gz> <wizard.tar.gz.sigstore.json>" >&2
  exit 1
fi
beta=$1
if [[ ! $beta =~ ^v[0-9]+\.[0-9]+\.[0-9]+-beta(\.[0-9]+)?$ ]]; then
  echo "A beta release's tag looks like v1.2.3-beta or v1.2.3-beta.2, got: $beta" >&2
  exit 1
fi
# The two slashes are GitLab's.
cosign verify-blob --new-bundle-format --bundle "$3" --certificate-oidc-issuer https://gitlab.com \
  --certificate-identity "https://gitlab.com/vorkinn-group/the-max-mix//.gitlab-ci.yml@refs/tags/$beta" "$2"
