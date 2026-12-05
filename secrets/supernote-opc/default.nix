let
  secrets = [
    "supernote-opc/admin-password"
    "supernote-opc/gemini-api-key"
    "supernote-opc/webhook-secret"
  ];
in
{
  sops.secrets = builtins.listToAttrs (
    map (secretName: {
      name = secretName;
      value = {
        sopsFile = ./secrets.yaml;
      };
    }) secrets
  );
}
