#!/usr/bin/env bash
# Signs the phone's wizard as the GitLab job that built it, and checks the signature as anyone else would:
#
#   scripts/ci/sign-wizard.sh <wizard.tar.gz> <tag>
#
# There is no key. cosign takes the job's GitLab id token in $SIGSTORE_ID_TOKEN (id_tokens: in the job, with the
# audience sigstore) to Sigstore, which gives a certificate for ten minutes that names the project, its pipeline file
# and the tag, and notes the signature in its public log. The certificate, the signature and the log's entry are left
# in <wizard.tar.gz>.sigstore.json, which is all it takes to check the archive later: that GitLab ran this project's
# .gitlab-ci.yml for <tag> and it signed these bytes. GitHub's release.yml says the same of its wizard with an artifact
# attestation, which countdown-server checks before it serves one.
# The log is public and keeps what it is given: the project's path, the tag, the commit and the job's address.
set -euo pipefail
# cspell:ignore cosign sigstore

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <wizard.tar.gz> <tag>" >&2
  exit 1
fi
archive=$1
tag=$2
if [[ -z ${SIGSTORE_ID_TOKEN:-} ]]; then
  echo "No SIGSTORE_ID_TOKEN: the job needs id_tokens with the audience sigstore" >&2
  exit 1
fi
: "${CI_SERVER_URL:?}" "${CI_PROJECT_URL:?}"
bundle=$archive.sigstore.json

cosign sign-blob --yes --new-bundle-format --bundle "$bundle" "$archive"
unset SIGSTORE_ID_TOKEN
# The identity is the pipeline file of this project at the tag. The two slashes are GitLab's.
cosign verify-blob --new-bundle-format --bundle "$bundle" --certificate-oidc-issuer "$CI_SERVER_URL" \
  --certificate-identity "$CI_PROJECT_URL//.gitlab-ci.yml@refs/tags/$tag" "$archive"
echo "Signed: $bundle ($(sha256sum "$archive" | cut -d' ' -f1))"
