{
  nixpkgs.hostPlatform = {
    system = "aarch64-darwin";
  };

  my = {
    users = [ "sam" ];

    home-manager.enable = true;
    desktop.enable = true;
    styling.enable = true;
  };

  home-manager.users.sam.my.git.authentication.tangled = {
    enable = true;
    keyFile = "~/.ssh/id_tangled";
  };

  services.tailscale.enable = true;

  system.primaryUser = "sam";

  system.stateVersion = 5;
}
