{ config, ... }:
{
  sops.secrets = {
    "opencode-github-token" = {
      sopsFile = ./. + "/${config.networking.hostName}.yaml";
      key = "opencode-github-token";
      restartUnits = [ "opencode-server.service" ];
    };

    "opencode-env" = {
      sopsFile = ./. + "/${config.networking.hostName}.yaml";
      key = "opencode-env";
      restartUnits = [ "opencode-server.service" ];
    };
  };
}
