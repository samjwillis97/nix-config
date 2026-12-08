# Tests for the CI playback probe. The probe reads Jellyfin sessions over SSH,
# so the test replaces ssh with a fixture so it runs without a host or secret.
{ pkgs }:

pkgs.runCommand "jellyfin-playing-tests"
  {
    nativeBuildInputs = with pkgs; [
      bash
      coreutils
      jq
    ];
  }
  ''
    ${pkgs.bash}/bin/bash ${./test-jellyfin-playing.sh} ${./jellyfin-playing.sh}
    touch $out
  ''
