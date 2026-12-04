{
  pkgs,
  inputs,
  config,
  lib,
  ...
}:
let
  filterPackages = lib.filter (lib.meta.availableOn pkgs.stdenv.hostPlatform);
  llmAgentsPackages = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
in
{
  options.my.amp = {
    enable = lib.mkEnableOption "Enable the Amp CLI + Desktop app module";
  };

  config = lib.mkIf config.my.amp.enable {
    # amp-desktop only ships Linux packages upstream, so the attribute does not
    # exist at all on Darwin; availableOn alone cannot guard a missing attribute.
    home.packages = filterPackages (
      lib.optional (llmAgentsPackages ? amp-desktop) llmAgentsPackages.amp-desktop
    );

    programs.amp = {
      enable = true;
      package = llmAgentsPackages.amp;
    };
  };

}
