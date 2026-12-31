{ pkgs, ... }:
{
  services.openssh = {
    enable = true;
    settings = {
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
