{ config, lib, ... }:
{
  options.my.runPlanner = {
    enable = lib.mkEnableOption "run route planner page";

    ingress.enable = lib.mkEnableOption "run route planner ingress route";
  };

  # The page is a single static file; routing and elevation lookups run in the
  # visitor's browser against public APIs, so no service runs on the host.
  config = lib.mkIf (config.my.runPlanner.enable && config.my.runPlanner.ingress.enable) {
    my.ingress.routes.run-planner = {
      root = ./site;
    };
  };
}
