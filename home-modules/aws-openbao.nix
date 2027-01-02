{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.my.awsOpenbao;

  credentialHelper = pkgs.writeShellScriptBin "aws-openbao-creds" ''
    set -euo pipefail

    if [[ $# -ne 1 || -z "$1" ]]; then
      echo "usage: aws-openbao-creds <openbao-aws-role>" >&2
      exit 2
    fi

    role="$1"
    bao_bin=${lib.escapeShellArg (lib.getExe pkgs.openbao)}
    jq_bin=${lib.escapeShellArg (lib.getExe pkgs.jq)}
    addr="''${BAO_ADDR:-${cfg.address}}"
    mount_path=${lib.escapeShellArg cfg.mountPath}
    oidc_role=${lib.escapeShellArg cfg.oidcRole}

    if ! BAO_ADDR="$addr" "$bao_bin" token lookup >/dev/null 2>&1; then
      if [[ -t 2 && -r /dev/tty ]]; then
        echo "aws-openbao-creds: no active OpenBao token for $addr; starting OIDC login..." >&2
        BAO_ADDR="$addr" "$bao_bin" login -method=oidc role="$oidc_role" >&2 </dev/tty
      else
        echo "aws-openbao-creds: no active OpenBao token for $addr; run: BAO_ADDR=$addr bao login -method=oidc role=$oidc_role" >&2
        exit 1
      fi
    fi

    resp="$(BAO_ADDR="$addr" "$bao_bin" read -format=json "$mount_path/sts/$role")"
    printf '%s\n' "$resp" | "$jq_bin" -er '
      . as $r |
      ($r.lease_duration // 900) as $ttl |
      {
        Version: 1,
        AccessKeyId: ($r.data.access_key // error("missing access_key")),
        SecretAccessKey: ($r.data.secret_key // error("missing secret_key")),
        SessionToken: ($r.data.security_token // error("missing security_token")),
        Expiration: ((now + (if $ttl > 120 then $ttl - 60 else 60 end)) | floor | todateiso8601)
      }
    '
  '';

  renderProfile = header: role: ''
    [${header}]
    region = ${cfg.region}
    credential_process = ${lib.getExe credentialHelper} ${role}
  '';

  awsConfigText = lib.concatStringsSep "\n" (
    lib.optional (cfg.defaultProfileRole != null) (renderProfile "default" cfg.defaultProfileRole)
    ++ lib.mapAttrsToList (name: role: renderProfile "profile ${name}" role) cfg.profiles
  );
in
{
  options.my.awsOpenbao = {
    enable = lib.mkEnableOption "AWS CLI credential_process profiles backed by OpenBao STS roles";

    address = lib.mkOption {
      type = lib.types.str;
      default = "https://teeny.tailfba7c.ts.net";
      description = "Default OpenBao address used by aws-openbao-creds when BAO_ADDR is unset.";
    };

    region = lib.mkOption {
      type = lib.types.str;
      default = "ap-southeast-2";
      description = "Default AWS region written to ~/.aws/config profiles.";
    };

    mountPath = lib.mkOption {
      type = lib.types.str;
      default = "aws";
      description = "OpenBao mount path for the AWS secrets engine.";
    };

    oidcRole = lib.mkOption {
      type = lib.types.str;
      default = "operator";
      description = "OpenBao OIDC role used when prompting for interactive login.";
    };

    defaultProfileRole = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = "tofu-state";
      description = ''
        OpenBao AWS STS role bound to the `[default]` AWS CLI profile, or null
        to omit `[default]`. Defaults to the least-privilege `tofu-state` role.
      '';
    };

    profiles = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = {
        openbao-state = "tofu-state";
        openbao-admin = "operator-admin";
      };
      description = "Mapping of AWS CLI profile names to OpenBao AWS STS role names.";
    };
  };

  config = lib.mkIf cfg.enable {
    home = {
      packages = [
        credentialHelper
        pkgs.awscli2
        pkgs.openbao
      ];

      file.".aws/config".text = awsConfigText;
    };
  };
}
