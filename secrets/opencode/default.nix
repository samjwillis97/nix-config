{ config, ... }:
{
  sops.secrets = {
    "opencode-server-password" = {
      sopsFile = ./. + "/${config.networking.hostName}.yaml";
      key = "opencode-server-password";
      restartUnits = [ "opencode-server.service" ];
    };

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
