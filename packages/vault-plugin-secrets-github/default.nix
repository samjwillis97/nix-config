{
  lib,
  buildGoModule,
  go_1_27,
  fetchFromGitHub,
}:
let
  version = "2.4.0";
  modulePath = "github.com/martinbaillie/vault-plugin-secrets-github/v2";
in
(buildGoModule.override { go = go_1_27; }) {
  pname = "vault-plugin-secrets-github";
  inherit version;

  src = fetchFromGitHub {
    owner = "martinbaillie";
    repo = "vault-plugin-secrets-github";
    rev = "v${version}";
    hash = "sha256-XxiP/+6l7MPLa5CqfY8c7doFNp+Ts5dgITk28PLdKQE=";
  };

  vendorHash = "sha256-AqznlepL2pgXUJWwpEL49iJIZiDACmKCZlIBb0WzIYY=";

  subPackages = [ "." ];

  env.CGO_ENABLED = 0;

  ldflags = [
    "-s"
    "-w"
    "-X ${modulePath}/github.projectName=vault-plugin-secrets-github"
    "-X ${modulePath}/github.projectDocs=https://${modulePath}"
    "-X ${modulePath}/github.projectVersion=v${version}"
    "-X github.com/prometheus/common/version.Version=${version}"
    "-X github.com/prometheus/common/version.Branch=master"
  ];

  passthru = {
    pluginType = "secret";
    pluginName = "github";
  };

  meta = {
    description = "Vault/OpenBao secrets engine that mints short-lived GitHub App installation tokens";
    homepage = "https://github.com/martinbaillie/vault-plugin-secrets-github";
    license = lib.licenses.asl20;
    mainProgram = "vault-plugin-secrets-github";
    platforms = lib.platforms.linux;
  };
}
