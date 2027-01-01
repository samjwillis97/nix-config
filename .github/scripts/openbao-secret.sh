#!/usr/bin/env bash
# Fetch a single KV v2 field from OpenBao over Tailscale using GitHub Actions
# OIDC, mask it via ::add-mask::, write it to $GITHUB_OUTPUT as `value`, and
# immediately revoke the short-lived OpenBao token on exit.
#
# Required environment variables:
#   ACTIONS_ID_TOKEN_REQUEST_URL    GitHub Actions OIDC endpoint (id-token: write)
#   ACTIONS_ID_TOKEN_REQUEST_TOKEN  GitHub Actions OIDC bearer token
#   GITHUB_OUTPUT                   Step output file path
#   OPENBAO_ROLE                    OpenBao JWT auth role name
#   OPENBAO_SECRET_PATH             API path under /v1/ (e.g. kv/data/ci/ci/cachix)
#   OPENBAO_FIELD                   Field name under .data.data in the KV v2 response
#
# Optional environment variables:
#   OPENBAO_ADDR      OpenBao base URL (default: https://teeny.tailfba7c.ts.net)
#   OPENBAO_AUDIENCE  Expected OIDC JWT audience (default: openbao)
#   OPENBAO_MOUNT     OpenBao JWT auth mount path (default: jwt-github)
set -euo pipefail

OPENBAO_ADDR="${OPENBAO_ADDR:-https://teeny.tailfba7c.ts.net}"
OPENBAO_AUDIENCE="${OPENBAO_AUDIENCE:-openbao}"
OPENBAO_MOUNT="${OPENBAO_MOUNT:-jwt-github}"

if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
  echo "::error::GitHub OIDC token endpoint environment variables are missing. Ensure this job grants 'id-token: write'."
  exit 1
fi

for var in GITHUB_OUTPUT OPENBAO_ADDR OPENBAO_ROLE OPENBAO_SECRET_PATH OPENBAO_FIELD OPENBAO_AUDIENCE OPENBAO_MOUNT; do
  if [ -z "${!var:-}" ]; then
    echo "::error::Required environment variable '${var}' is empty."
    exit 1
  fi
done

openbao_addr="${OPENBAO_ADDR%/}"
secret_path="${OPENBAO_SECRET_PATH#/}"
mount_path="${OPENBAO_MOUNT#/}"
mount_path="${mount_path%/}"

umask 077
tmp_dir="$(mktemp -d)"
bao_token=""
bao_hdr="${tmp_dir}/bao.hdr"

cleanup() {
  if [ -n "$bao_token" ] && [ -f "$bao_hdr" ]; then
    curl --silent --show-error --max-time 10 \
      -X POST \
      --header "@${bao_hdr}" \
      "${openbao_addr}/v1/auth/token/revoke-self" >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

oidc_hdr="${tmp_dir}/oidc.hdr"
oidc_resp="${tmp_dir}/oidc.json"
printf 'Authorization: Bearer %s\n' "$ACTIONS_ID_TOKEN_REQUEST_TOKEN" >"$oidc_hdr"

encoded_aud="$(printf '%s' "$OPENBAO_AUDIENCE" | jq -sRr @uri)"
sep='&'
case "$ACTIONS_ID_TOKEN_REQUEST_URL" in
  *\?*) ;;
  *) sep='?' ;;
esac
oidc_url="${ACTIONS_ID_TOKEN_REQUEST_URL}${sep}audience=${encoded_aud}"

curl --fail --silent --show-error \
  --retry 3 --retry-delay 2 --max-time 15 \
  --header "@${oidc_hdr}" \
  -o "$oidc_resp" \
  "$oidc_url"

jwt="$(jq -er '.value | strings | select(length > 0)' "$oidc_resp")"
printf '::add-mask::%s\n' "$jwt"

login_body="${tmp_dir}/login.json"
login_resp="${tmp_dir}/login.json.resp"
jq -n --arg role "$OPENBAO_ROLE" --arg jwt "$jwt" '{role: $role, jwt: $jwt}' >"$login_body"

curl --fail --silent --show-error \
  --retry 3 --retry-delay 2 --max-time 15 \
  -X POST \
  -H "Content-Type: application/json" \
  --data-binary "@${login_body}" \
  -o "$login_resp" \
  "${openbao_addr}/v1/auth/${mount_path}/login"

bao_token="$(jq -er '.auth.client_token | strings | select(length > 0)' "$login_resp")"
printf '::add-mask::%s\n' "$bao_token"
printf 'X-Vault-Token: %s\n' "$bao_token" >"$bao_hdr"

secret_resp="${tmp_dir}/secret.json"
curl --fail --silent --show-error \
  --retry 3 --retry-delay 2 --max-time 15 \
  --header "@${bao_hdr}" \
  -o "$secret_resp" \
  "${openbao_addr}/v1/${secret_path}"

secret_val="$(jq -er --arg field "$OPENBAO_FIELD" '.data.data[$field] | strings | select(length > 0)' "$secret_resp")"

while IFS= read -r line; do
  if [ -n "$line" ]; then
    printf '::add-mask::%s\n' "$line"
  fi
done <<<"$secret_val"

delimiter="EOF_$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
{
  printf 'value<<%s\n' "$delimiter"
  printf '%s\n' "$secret_val"
  printf '%s\n' "$delimiter"
} >>"$GITHUB_OUTPUT"
