{
  self,
  inputs,
  pkgs,
  ...
}:
let
  system = pkgs.stdenv.hostPlatform.system;
in
{
  nixpkgs.overlays = [
    inputs.nur.overlays.default
    inputs.brew-nix.overlays.default

    (
      _final: prev:
      {
        neovim = self.packages.${system}.neovim;
        neovim-full = self.packages.${system}.neovim-full;
        f = self.packages.${system}.f;
        httpcraft = self.packages.${system}.httpcraft;
        mcp-victorialogs = self.packages.${system}.mcp-victorialogs;
        design-system = self.packages.${system}.design-system;
        teeny-probe = self.packages.${system}.teeny-probe;
        triage-dispatcher = self.packages.${system}.triage-dispatcher;
        triage-state = self.packages.${system}.triage-state;
        unreal-agent = self.packages.${system}.unreal-agent;
        nix-auth = inputs.nix-auth.packages.${system}.default;
        sidra = inputs.sidra.packages.${system}.default;
        # Upstream advertises Darwin even though anubis-fetch is not supported there.
        anubis-fetch = inputs.anubis-fetch.packages.${system}.default.overrideAttrs (oldAttrs: {
          meta = oldAttrs.meta // {
            badPlatforms = (oldAttrs.meta.badPlatforms or [ ]) ++ prev.lib.platforms.darwin;
          };
        });
      }
      // prev.lib.optionalAttrs prev.stdenv.hostPlatform.isLinux {
        decypharr = self.packages.${system}.decypharr;
        openbaoPlugins = inputs.unstable.legacyPackages.${system}.openbaoPlugins // {
          secrets-github = self.packages.${system}.vault-plugin-secrets-github;
        };
        supernote-opc-image = self.packages.${system}.supernote-opc-image;
      }
    )
  ];
}
