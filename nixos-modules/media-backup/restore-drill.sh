#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: restore-drill.sh [--websites] [--keep]

  --websites  Boot the Jellyfin, Radarr, Sonarr, Prowlarr, Seerr and Decypharr
              services in the VM and wait for them after the restore. Reads
              plaintext media service secrets from the credential directory.
  --keep      Implies --websites. Leave the VM running with the web ports
              forwarded so the restored interfaces can be checked. Press
              Ctrl-D in the terminal when finished; the VM is then deleted.

Secrets are read as plaintext files (mode 0600) from RESTORE_DRILL_SECRETS
(defaulting to $HOME/.config/media-restore-drill). Populate that directory
out-of-band from OpenBao (`bao kv get`) or 1Password. Alternatively, when
RESTORE_DRILL_SECRETS is unset and both BAO_ADDR and BAO_TOKEN are set, this
script fetches the secrets directly from OpenBao into a temporary directory
that is deleted on exit.

The default drill requires:
  b2-account-id, b2-application-key, restic-password

The --websites and --keep modes additionally require:
  jellyfin-api-key, jellyfin-admin-password,
  xtream-base-url, xtream-username, xtream-password,
  arr-admin-password, radarr-api-key, sonarr-api-key, prowlarr-api-key,
  seerr-api-key, decypharr-api-token, newshosting-username,
  newshosting-password

Optional user password files named jellyfin-users-<user>-password (for
example jellyfin-users-sam-password) are wired into Jellyfin automatically.
EOF
}

keep=0
websites=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --keep)
      keep=1
      websites=1
      ;;
    --websites)
      websites=1
      ;;
    --help | -h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$keep" -eq 1 ] && [ ! -t 0 ]; then
  echo "--keep needs an interactive terminal" >&2
  exit 1
fi

write_openbao_field() {
  local json=$1 field=$2 dest=$3 val
  if ! val=$(printf '%s' "$json" | jq -er --arg f "$field" '.data.data[$f]'); then
    echo "Missing OpenBao field '$field' for $(basename "$dest")" >&2
    exit 1
  fi
  if [ -z "$val" ]; then
    echo "Empty OpenBao field '$field' for $(basename "$dest")" >&2
    exit 1
  fi
  printf '%s' "$val" > "$dest"
}

fetch_openbao_secrets() {
  local dest_dir=$1
  for cmd in bao jq; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      echo "$cmd is required when fetching secrets via BAO_ADDR/BAO_TOKEN" >&2
      exit 1
    fi
  done

  umask 077
  install -d -m 0700 "$dest_dir"

  local b2_json restic_json
  b2_json=$(bao kv get -format=json kv/shared/media-backup/b2)
  restic_json=$(bao kv get -format=json kv/shared/media-backup/restic)
  write_openbao_field "$b2_json" "account-id" "$dest_dir/b2-account-id"
  write_openbao_field "$b2_json" "application-key" "$dest_dir/b2-application-key"
  write_openbao_field "$restic_json" "password" "$dest_dir/restic-password"

  if [ "$websites" -eq 1 ]; then
    local jellyfin_json xtream_json arr_json decypharr_json newshosting_json user_key user_name
    jellyfin_json=$(bao kv get -format=json kv/shared/media/jellyfin)
    xtream_json=$(bao kv get -format=json kv/shared/media/xtream)
    arr_json=$(bao kv get -format=json kv/shared/media/arr)
    decypharr_json=$(bao kv get -format=json kv/shared/media/decypharr)
    newshosting_json=$(bao kv get -format=json kv/shared/media/newshosting)

    write_openbao_field "$jellyfin_json" "api-key" "$dest_dir/jellyfin-api-key"
    write_openbao_field "$jellyfin_json" "admin-password" "$dest_dir/jellyfin-admin-password"
    while IFS= read -r user_key; do
      [ -n "$user_key" ] || continue
      user_name=${user_key#user-}
      user_name=${user_name%-password}
      write_openbao_field "$jellyfin_json" "$user_key" "$dest_dir/jellyfin-users-$user_name-password"
    done < <(printf '%s' "$jellyfin_json" | jq -r '.data.data | keys[] | select(test("^user-.+-password$"))')

    write_openbao_field "$xtream_json" "base-url" "$dest_dir/xtream-base-url"
    write_openbao_field "$xtream_json" "username" "$dest_dir/xtream-username"
    write_openbao_field "$xtream_json" "password" "$dest_dir/xtream-password"

    write_openbao_field "$arr_json" "admin-password" "$dest_dir/arr-admin-password"
    write_openbao_field "$arr_json" "radarr-api-key" "$dest_dir/radarr-api-key"
    write_openbao_field "$arr_json" "sonarr-api-key" "$dest_dir/sonarr-api-key"
    write_openbao_field "$arr_json" "prowlarr-api-key" "$dest_dir/prowlarr-api-key"
    write_openbao_field "$arr_json" "seerr-api-key" "$dest_dir/seerr-api-key"

    write_openbao_field "$decypharr_json" "api-token" "$dest_dir/decypharr-api-token"
    write_openbao_field "$newshosting_json" "username" "$dest_dir/newshosting-username"
    write_openbao_field "$newshosting_json" "password" "$dest_dir/newshosting-password"
  fi
}

repo_root=$(git rev-parse --show-toplevel)
repository=${RESTORE_DRILL_REPOSITORY:-"b2:swillis-media-backups:teeny"}

run_dir=$(mktemp -d "${RESTORE_DRILL_TMPDIR:-/var/tmp}/media-restore-drill.XXXXXX")
trap 'rm -rf "$run_dir"' EXIT
install -d -m 0700 "$run_dir/out"

available=$(df -Pk "$run_dir" | awk 'NR == 2 { print $4 }')
if [ "$available" -lt 20971520 ]; then
  echo "Need about 20 GiB free in $run_dir" >&2
  exit 1
fi

if [ -n "${RESTORE_DRILL_SECRETS:-}" ]; then
  secrets_dir=$RESTORE_DRILL_SECRETS
elif [ -n "${BAO_ADDR:-}" ] && [ -n "${BAO_TOKEN:-}" ]; then
  secrets_dir="$run_dir/secrets"
  echo "Fetching recovery secrets from OpenBao into a temporary directory."
  fetch_openbao_secrets "$secrets_dir"
else
  secrets_dir="$HOME/.config/media-restore-drill"
fi

required_files=(b2-account-id b2-application-key restic-password)
if [ "$websites" -eq 1 ]; then
  required_files+=(
    jellyfin-api-key
    jellyfin-admin-password
    xtream-base-url
    xtream-username
    xtream-password
    arr-admin-password
    radarr-api-key
    sonarr-api-key
    prowlarr-api-key
    seerr-api-key
    decypharr-api-token
    newshosting-username
    newshosting-password
  )
fi

for file in "${required_files[@]}"; do
  if [ ! -s "$secrets_dir/$file" ]; then
    echo "Missing $secrets_dir/$file" >&2
    exit 1
  fi
  mode=$(stat -c %a "$secrets_dir/$file")
  if [ "$mode" != "600" ]; then
    echo "Warning: $secrets_dir/$file has mode $mode; expected 600" >&2
  fi
done

export RESTORE_DRILL_SECRETS="$secrets_dir"
export RESTORE_DRILL_REPOSITORY="$repository"
if [ "$websites" -eq 1 ]; then
  export RESTORE_DRILL_WEBSITES=1
fi
if [ "$keep" -eq 1 ]; then
  export RESTORE_DRILL_KEEP=1
fi

driver=$(nix build --no-link --print-out-paths --impure --expr "
  let
    flake = builtins.getFlake \"$repo_root\";
    pkgs = flake.inputs.nixpkgs.legacyPackages.x86_64-linux;
  in (import \"$repo_root/nixos-modules/media-backup/restore-drill.nix\" {
    inherit pkgs;
    self = flake;
    inputs = flake.inputs;
  }).driver
")

echo "Starting a temporary restore VM. This downloads the latest snapshot from B2."
if [ "$keep" -eq 1 ]; then
  echo "The VM will stay running. Press Ctrl-D in this terminal when finished."
  if ! TMPDIR="$run_dir" "$driver/bin/nixos-test-driver" -o "$run_dir/out" 2>&1 | tee "$run_dir/driver.log"; then
    echo "Restore drill FAILED." >&2
    grep -aE 'RequestedAssertionFailed|Class B|cap exceeded|Traceback|error:' "$run_dir/driver.log" | tail -20 >&2 || true
    exit 1
  fi
else
  if ! TMPDIR="$run_dir" "$driver/bin/nixos-test-driver" -o "$run_dir/out" > "$run_dir/driver.log" 2>&1; then
    echo "Restore drill FAILED." >&2
    grep -aE 'RequestedAssertionFailed|Class B|cap exceeded|Traceback|error:' "$run_dir/driver.log" | tail -20 >&2 || true
    exit 1
  fi
fi

grep -aE 'Restored sizes:|RESTORE_DRILL_OK|test script finished|Restore drill VM is still running|http://127.0.0.1:' "$run_dir/driver.log" | tail -20
echo "Restore drill PASSED. The temporary VM and its disk were deleted."
