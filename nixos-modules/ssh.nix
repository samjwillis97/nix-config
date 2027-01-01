{
  config,
  lib,
  pkgs,
  ...
}:
{
  services.openssh = {
    enable = true;
    settings = {
      AllowUsers = lib.filter (user: config.users.users.${user}.isNormalUser) config.my.users;
      MaxAuthTries = 3;
      X11Forwarding = false;
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "no";
      AllowTcpForwarding = "local";
    };
  };

  environment.systemPackages = with pkgs; [
    ghostty.terminfo
  ];
}
