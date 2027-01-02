# Reusable wrappers for agents consuming a dynamically rotated GitHub App
# installation token file rendered by OpenBao agent.
#
# Reading the token file on every `git` / `gh` invocation keeps long-running
# agent sessions (>1h) authenticated across automatic token rotations without
# ever storing a static token in process environment variables.
{ pkgs, lib }:
{
  mkGitCredentialHelper =
    {
      name ? "github-app-git-credential",
      tokenFile,
    }:
    pkgs.writeShellScript name ''
      set -eu
      [ "''${1:-}" = "get" ] || exit 0

      host=""
      while IFS='=' read -r k v; do
        [ -z "$k" ] && break
        if [ "$k" = "host" ]; then
          host="$v"
        fi
      done

      [ "$host" = "github.com" ] || exit 0

      token_file=${lib.escapeShellArg (toString tokenFile)}
      if [ ! -r "$token_file" ]; then
        printf 'GitHub token file %s is not readable\n' "$token_file" >&2
        exit 1
      fi

      token="$(${lib.getExe' pkgs.coreutils "tr"} -d '\r\n' < "$token_file")"
      if [ -z "$token" ]; then
        printf 'GitHub token file %s is empty\n' "$token_file" >&2
        exit 1
      fi

      printf 'protocol=https\nhost=github.com\nusername=x-access-token\npassword=%s\n\n' "$token"
    '';

  mkGhWrapper =
    {
      name ? "gh-github-app",
      gh ? pkgs.gh,
      tokenFile,
    }:
    pkgs.writeShellApplication {
      inherit name;
      runtimeInputs = [ pkgs.coreutils ];
      text = ''
        if [ -z "''${GH_TOKEN:-}" ] && [ -z "''${GITHUB_TOKEN:-}" ]; then
          token_file=${lib.escapeShellArg (toString tokenFile)}
          if [ ! -r "$token_file" ]; then
            printf 'GitHub token file %s is not readable\n' "$token_file" >&2
            exit 1
          fi
          token="$(tr -d '\r\n' < "$token_file")"
          if [ -z "$token" ]; then
            printf 'GitHub token file %s is empty\n' "$token_file" >&2
            exit 1
          fi
          export GH_TOKEN="$token"
        fi
        exec ${lib.getExe gh} "$@"
      '';
    };

  mkGhBinDir =
    {
      name ? "gh-github-app-bin",
      gh ? pkgs.gh,
      tokenFile,
    }:
    let
      wrapper = pkgs.writeShellScript "gh" ''
        set -eu
        if [ -z "''${GH_TOKEN:-}" ] && [ -z "''${GITHUB_TOKEN:-}" ]; then
          token_file=${lib.escapeShellArg (toString tokenFile)}
          if [ ! -r "$token_file" ]; then
            printf 'GitHub token file %s is not readable\n' "$token_file" >&2
            exit 1
          fi
          token="$(${lib.getExe' pkgs.coreutils "tr"} -d '\r\n' < "$token_file")"
          if [ -z "$token" ]; then
            printf 'GitHub token file %s is empty\n' "$token_file" >&2
            exit 1
          fi
          export GH_TOKEN="$token"
        fi
        exec ${lib.getExe gh} "$@"
      '';
    in
    pkgs.runCommand name { meta.mainProgram = "gh"; } ''
      mkdir -p "$out/bin"
      ln -s ${wrapper} "$out/bin/gh"
    '';
}
