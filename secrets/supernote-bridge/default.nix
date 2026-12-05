let
  secrets = [
    "supernote-bridge/opc-api-key"
    "supernote-bridge/llm-api-key"
    "supernote-bridge/caldav-password"
  ];
in
{
  sops.secrets = builtins.listToAttrs (
    map (secretName: {
      name = secretName;
      value = {
        sopsFile = ./secrets.yaml;
        restartUnits = [ "supernote-bridge.service" ];
      };
    }) secrets
  );
}
