{ pkgs, ... }:
{
  isNormalUser = true;
  uid = 1000;
  shell = pkgs.zsh;
  extraGroups = [
    "wheel"
  ];

  openssh = {
    authorizedKeys.keys = [
      "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZ+6a6La9nhoFFRUAldZkVbSby22k6jqHFwJM4gaton sam@williscloud.org"
    ];
  };
}
