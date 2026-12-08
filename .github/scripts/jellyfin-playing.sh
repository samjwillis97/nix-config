#!/usr/bin/env bash
# Print the Jellyfin sessions that are playing media on a deployment target.
#
# Usage: jellyfin-playing.sh <ssh-target> <port> <api-key-file>
#
# The output is the compact JSON array Jellyfin returned, filtered to sessions
# that have a NowPlayingItem and are not paused, so each entry left is a person
# actively watching. An empty array means the target is idle.
#
# This is one gate kind. A second kind should become a dispatcher that takes a
# list of { kind, ... } descriptors and shares this ssh/sudo plumbing, instead
# of copying this file. Reading a root-only secret on the target is the part
# every gate will want.
#
# The API key is a root-only secret on the target, so the query runs there via
# the deployment account's passwordless sudo and Jellyfin's loopback listener.
# Nothing needs to be installed on the target for this: ssh feeds the remote
# script to bash on stdin, and the target's system profile provides curl.
set -euo pipefail

readonly usage="usage: $0 <ssh-target> <port> <api-key-file>"

target="${1:?${usage}}"
port="${2:?${usage}}"
api_key_file="${3:?${usage}}"

# The positional arguments are shell-quoted by printf and expanded by the
# remote shell, so a port or path from the flake never splits there. Closer to
# the front, the quoting happens on this machine, which is why SC2029 is off.
# shellcheck disable=SC2029
sessions="$(
  ssh "$target" "sudo -n bash -s -- $(printf '%q' "$port") $(printf '%q' "$api_key_file")" <<'REMOTE'
set -eu

port="$1"
api_key_file="$2"
api_key="$(<"$api_key_file")"

exec /run/current-system/sw/bin/curl \
  --fail \
  --silent \
  --show-error \
  --max-time 10 \
  --header "X-Emby-Token: ${api_key}" \
  "http://127.0.0.1:${port}/Sessions"
REMOTE
)"

jq --compact-output \
  '[.[] | select(.NowPlayingItem != null and .PlayState.IsPaused != true)]' \
  <<<"$sessions"
