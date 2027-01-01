#!/usr/bin/env bash
# Prints a secret from OpenBao for a GitLab job: the bundle's signing key, as base64 on one line, or the one named
# as <path>#<key>:
#
#   scripts/ci/openbao-key.sh <role> [<path>#<key>]
#
# The job logs in with its GitLab id token in $OPENBAO_ID_TOKEN (id_tokens: in the job, with OpenBao's address as its
# audience) as <role>, which cloud-stack's openbao/roles.json binds to this project, a protected tag v* and a
# self-hosted runner. It gets a token for ten minutes that reads the paths cloud-stack's openbao/mapping.tsv gives the
# role, and gives it back when it has read one. Neither token is in a command line, and only the secret goes to stdout. GitHub's jobs use
# the action nvorkinn/.github/actions/openbao-secrets with the same map.
# Run it at the top of the repository.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || (-n ${2:-} && $2 != ?*/?*#?*) ]]; then
  echo "Usage: $0 <role> [<path>#<key>]" >&2
  exit 1
fi
role=$1
address=${OPENBAO_ADDR:-https://openbao.vorkinn.org}
if [[ -z ${OPENBAO_ID_TOKEN:-} ]]; then
  echo "No OPENBAO_ID_TOKEN: the job needs id_tokens with the audience $address" >&2
  exit 1
fi

# path#key, as in the map that GitHub's action reads, which names the signing key.
secret=${2:-$(jq --exit-status --raw-output '.bundle["signing.env"].RAUC_SIGNING_KEY_B64' image/secrets-map.json)}
path=${secret%%#*}
key=${secret#*#}

bao() {
  curl --proto =https --fail-with-body --silent --show-error --retry 3 --max-time 30 "$@"
}

# On a refusal OpenBao says which claim did not fit, and curl prints that.
if ! login=$(ROLE=$role jq --null-input '{role: env.ROLE, jwt: env.OPENBAO_ID_TOKEN}' \
  | bao --header 'Content-Type: application/json' --data @- "$address/v1/auth/gitlab/login"); then
  echo "$login" >&2
  echo "OpenBao did not let this job in as $role" >&2
  exit 1
fi
unset OPENBAO_ID_TOKEN
token=$(jq --exit-status --raw-output .auth.client_token <<< "$login")
unset login
as_job() {
  printf 'header = "X-Vault-Token: %s"\n' "$token" | bao --config - "$@"
}
trap 'as_job --request POST "$address/v1/auth/token/revoke-self" > /dev/null 2>&1 || true' EXIT

if ! as_job "$address/v1/secret/data/$path" | jq --exit-status --raw-output --arg key "$key" '.data.data[$key]'; then
  echo "OpenBao gave no $key at secret/$path" >&2
  exit 1
fi
