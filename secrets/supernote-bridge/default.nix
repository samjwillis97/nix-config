{ config, lib, ... }:

let
  baseSecrets = [
    "supernote-bridge/opc-api-key"
    "supernote-bridge/llm-api-key"
    "supernote-bridge/caldav-password"
    "supernote-bridge/api-device-token"
    "supernote-bridge/api-agent-token"
  ];

  # Declare each configured subscriber's URL and signing secret here so a host
  # only has to add the encrypted values, not repeat the declarations.
  subscribers = lib.attrByPath [ "my" "supernoteBridge" "webhooks" "subscribers" ] { } config;
  subscriberSecrets = lib.concatLists (
    lib.mapAttrsToList (_name: subscriber: [
      subscriber.urlSecret
      subscriber.secretSecret
    ]) subscribers
  );
  secrets = lib.unique (baseSecrets ++ subscriberSecrets);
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
