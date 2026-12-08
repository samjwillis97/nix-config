#!/usr/bin/env bash
# Exercises jellyfin-playing.sh against a stub ssh so the test pins which
# Jellyfin sessions count as playback without a live server.
set -euo pipefail

readonly usage="usage: $0 <probe>"

probe="${1:?${usage}}"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

# The stub drains the remote script on stdin and answers as ssh would. Its
# shebang is the running bash rather than /usr/bin/env, which the Nix build
# sandbox does not provide.
mkdir "$scratch/bin"
{
  printf '#!%s\n' "$BASH"
  printf 'cat >/dev/null\n'
  # The stub, not this test, expands SESSIONS_FIXTURE, so keep the literal.
  # shellcheck disable=SC2016
  printf 'cat "$SESSIONS_FIXTURE"\n'
} > "$scratch/bin/ssh"
chmod +x "$scratch/bin/ssh"

# One playing session, one paused, one idle, and one live channel that reports
# no pause state. Only the playing and live sessions have someone watching.
cat > "$scratch/sessions.json" <<'EOF'
[
  {"UserName": "watcher", "NowPlayingItem": {"Name": "Film"}, "PlayState": {"IsPaused": false}},
  {"UserName": "paused", "NowPlayingItem": {"Name": "Film"}, "PlayState": {"IsPaused": true}},
  {"UserName": "idle", "NowPlayingItem": null, "PlayState": {}},
  {"UserName": "live", "NowPlayingItem": {"Name": "Channel"}, "PlayState": {}}
]
EOF

# The probe's shebang is for the GitHub runner; the test runs it through bash
# because a Nix build sandbox has no /usr/bin/env.
result="$(PATH="$scratch/bin:$PATH" SESSIONS_FIXTURE="$scratch/sessions.json" \
  bash "$probe" deploy@test 8096 /run/secrets/api-key)"
actual="$(jq --compact-output 'map(.UserName)' <<<"$result")"
expected='["watcher","live"]'

if [ "$actual" != "$expected" ]; then
  echo "expected ${expected}, got ${actual}" >&2
  exit 1
fi
