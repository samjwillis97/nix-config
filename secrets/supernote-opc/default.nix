{ config, lib, ... }:
{
  sops.secrets = lib.mkMerge [
    {
      "supernote-opc/admin-password" = {
        sopsFile = ./secrets.yaml;
      };
    }
    # Declared only when the Gemini integration is on, so the key can be added
    # to secrets.yaml before it is enabled and an unset key never breaks a
    # deploy.
    (lib.mkIf config.my.supernoteOpc.ai.gemini.enable {
      ${config.my.supernoteOpc.ai.gemini.secret} = {
        sopsFile = ./secrets.yaml;
      };
    })
  ];
}
