{
  config,
  ...
}:
{
  nixpkgs.hostPlatform = {
    system = "aarch64-darwin";
  };

  my = {
    users = [ "sam" ];

    home-manager.enable = true;
    desktop.enable = true;
    styling.enable = true;

    openbao.agent = {
      enable = true;
      tailscaleHostName = "sams-macbook-air";
      tailscaleUser = "samjwillis97@github";
      secrets = {
        "tangled-ssh-key" = {
          secretPath = "shared/development/tangled";
          key = "private-key";
          owner = "sam";
          group = "staff";
          mode = "0400";
        };
      };
    };
  };

  home-manager.users.sam.my.git.authentication.tangled = {
    enable = true;
    keyFile = config.my.openbao.agent.secrets."tangled-ssh-key".path;
  };

  services.tailscale.enable = true;

  system.primaryUser = "sam";

  system.stateVersion = 5;
}
