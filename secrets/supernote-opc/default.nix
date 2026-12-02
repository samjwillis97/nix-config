{
  sops.secrets = {
    "supernote-opc/admin-password" = {
      sopsFile = ./secrets.yaml;
    };
  };
}
