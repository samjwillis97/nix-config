{ pkgs, ... }:
{
  description = "OpenCode headless server";
  isSystemUser = true;
  group = "opencode";
  home = "/var/lib/opencode";
  createHome = true;
  shell = pkgs.bashInteractive;
  hashedPassword = "!";
}
