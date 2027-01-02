#!/usr/bin/env bash
# Checks a wizard archive against the signature GitLab's wizard job made of it (scripts/ci/sign-wizard.sh):
#
#   scripts/ci/verify-wizard-signature.sh <wizard.tar.gz> <wizard.tar.gz.sigstore.json>
#
# It passes only if Sigstore's log and certificate say that GitLab ran this project's .gitlab-ci.yml for a beta tag
# and it signed these bytes. The tag is not compared with the file's name: a stable release carries its beta's wizard
# and signature under its own name. promote.yml takes a wizard on this where GitHub's attestation does not hold up, as
# countdown-server does, which also checks the project's number and that the runner was the project's own.
set -euo pipefail
# cspell:ignore cosign sigstore

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <wizard.tar.gz> <wizard.tar.gz.sigstore.json>" >&2
  exit 1
fi
# The two slashes are GitLab's. A dot in the pattern is a dot, and the tag is a beta's whole name.
identity='^https://gitlab\.com/vorkinn-group/the-max-mix//\.gitlab-ci\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+-beta(\.[0-9]+)?$'
cosign verify-blob --new-bundle-format --bundle "$2" --certificate-oidc-issuer https://gitlab.com \
  --certificate-identity-regexp "$identity" "$1"
