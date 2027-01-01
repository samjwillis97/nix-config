# pre-assigned user on work macbook
{
  home = {
    username = "samuel.willis";
    stateVersion = "24.05";
  };

  my = {
    firefox.enable = false;

    development = {
      enable = true;

      platform-clis = [ "aws" ];
    };

    _1password.enable = true;

    agents.provider = "github-copilot";

    omp = {
      enable = true;
    };

    pi = {
      enable = true;
    };

    git = {
      enable = true;

      email = "sam@williscloud.org";

      authentication.github = {
        enable = true;
        publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZ+6a6La9nhoFFRUAldZkVbSby22k6jqHFwJM4gaton";
      };

      signedCommits.github = {
        enable = true;
        publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZ+6a6La9nhoFFRUAldZkVbSby22k6jqHFwJM4gaton";
      };
    };
  };
}
