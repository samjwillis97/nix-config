{ config, lib, ... }:
{
  sops.secrets = lib.mkMerge [
    (lib.mkIf config.my.supernoteBridge.enable {
      ${config.my.supernoteBridge.secrets.opcApiKey} = {
        sopsFile = ./secrets.yaml;
        restartUnits = [ "supernote-bridge.service" ];
      };
    })
    # Declared only when an LLM endpoint is configured, so the key can be added
    # to secrets.yaml before the LLM integration is enabled.
    (lib.mkIf (config.my.supernoteBridge.enable && config.my.supernoteBridge.llm.baseUrl != null) {
      ${config.my.supernoteBridge.secrets.llmApiKey} = {
        sopsFile = ./secrets.yaml;
        restartUnits = [ "supernote-bridge.service" ];
      };
    })
    # Declared only when CalDAV is configured, so the password can be added to
    # secrets.yaml before Fastmail access is enabled.
    (lib.mkIf (config.my.supernoteBridge.enable && config.my.supernoteBridge.caldav.user != null) {
      ${config.my.supernoteBridge.secrets.caldavPassword} = {
        sopsFile = ./secrets.yaml;
        restartUnits = [ "supernote-bridge.service" ];
      };
    })
  ];
}
