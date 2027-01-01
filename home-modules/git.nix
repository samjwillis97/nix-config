{
  config,
  pkgs,
  lib,
  ...
}:
let
  cfg = config.my.git;

  githubPubKeyFile = pkgs.writeText "github-ssh.pub" "${cfg.authentication.github.publicKey}\n";

  allowedSignersEntries =
    lib.optional cfg.signedCommits.github.enable ''${cfg.email} namespaces="git" ${cfg.signedCommits.github.publicKey}''
    ++ map (key: ''${cfg.email} namespaces="git" ${key}'') cfg.signedCommits.additionalAllowedSigners;

  allowedSignersFile = pkgs.writeText "git-allowed-signers" (
    lib.concatStringsSep "\n" allowedSignersEntries + "\n"
  );
in
{
  options.my.git = {
    enable = lib.mkEnableOption "git configuration";

    email = lib.mkOption {
      type = lib.types.str;
      description = "Email address used for git configuration.";
    };

    sshAgent = lib.mkOption {
      type = lib.types.enum [
        "1password"
        "1password-wsl"
        "none"
      ];
      default = "1password";
      description = "SSH agent backend used for Git authentication and commit signing.";
    };

    authentication = {
      github = {
        enable = lib.mkEnableOption "enable GitHub authentication for git";

        publicKey = lib.mkOption {
          type = lib.types.str;
          description = "SSH public key used to select the GitHub key in the SSH agent.";
        };
      };

      tangled = {
        enable = lib.mkEnableOption "enable Tangled authentication for git";

        keyFile = lib.mkOption {
          type = lib.types.str;
          description = "Path to the SSH private key used for Tangled authentication.";
        };
      };
    };

    signedCommits = {
      github = {
        enable = lib.mkEnableOption "enable git commit signing for github";

        publicKey = lib.mkOption {
          type = lib.types.str;
          description = "SSH public key used for signing git commits.";
        };
      };

      additionalAllowedSigners = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = "Additional SSH public keys trusted for commit signature verification.";
      };
    };
  };

  config = lib.mkMerge [
    (lib.mkIf cfg.enable {
      programs = {
        difftastic = {
          enable = true;
          git = {
            enable = false;
          };
        };

        delta = {
          enable = true;
          enableGitIntegration = true;
        };

        gh = {
          enable = true;
          extensions = [
            pkgs.gh-stack
          ];
        };

        git = {
          enable = true;
          lfs.enable = true;

          ignores = [
            "*~"
            "*.swp"
            ".idea/*"
            ".vscode/*"
            ".history/"
            "node_modules/"
            ".DS_Store"
            "venv/"
            ".direnv/"
            ".envrc"
            ".opencode/"
            ".worktrees/"
            "plans/"
            ".lavish/"
            ".pi/"
          ];

          settings = {
            user = {
              inherit (cfg) email;
              name = "samjwillis97";
            };

            alias = {
              lg1 = "lg1-specific --all";
              lg2 = "lg2-specific --all";
              lg3 = "lg3-specific --all";
              lg1-specific = "log --graph --abbrev-commit --decorate --format=format:'%C(bold blue)%h%C(reset) - %C(bold green)(%ar)%C(reset) %C(white)%s%C(reset) %C(dim white)- %an%C(reset)%C(auto)%d%C(reset)'";
              lg2-specific = "log --graph --abbrev-commit --decorate --format=format:'%C(bold blue)%h%C(reset) - %C(bold cyan)%aD%C(reset) %C(bold green)(%ar)%C(reset)%C(auto)%d%C(reset)%n''          %C(white)%s%C(reset) %C(dim white)- %an%C(reset)'";
              lg3-specific = "log --graph --abbrev-commit --decorate --format=format:'%C(bold blue)%h%C(reset) - %C(bold cyan)%aD%C(reset) %C(bold green)(%ar)%C(reset) %C(bold cyan)(committed: %cD)%C(reset) %C(auto)%d%C(reset)%n''          %C(white)%s%C(reset)%n''          %C(dim white)- %an <%ae> %C(reset) %C(dim white)(committer: %cn <%ce>)%C(reset)'";
              s = "status";
              tug = "!git fetch && git pull";
              undo = "reset --soft HEAD^";
            };

            merge = {
              tool = "fugitive";
            };

            push = {
              autoSetupRemote = true;
            };

            safe = {
              directory = "*";
            };
          };
        };
      };
    })

    (lib.mkIf (cfg.enable && cfg.authentication.github.enable && cfg.sshAgent == "1password") {
      my.ssh.enable = true;

      programs.ssh.settings."github.com" = {
        IdentityFile = toString githubPubKeyFile;
        IdentitiesOnly = true;
        Compression = true;
        IdentityAgent =
          if pkgs.stdenv.hostPlatform.isDarwin then
            "\"~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock\""
          else
            "~/.1password/agent.sock";
      };
    })

    (lib.mkIf (cfg.enable && cfg.authentication.github.enable && cfg.sshAgent == "1password-wsl") {
      programs.git.settings.core.sshCommand = "ssh.exe";
    })

    (lib.mkIf (cfg.enable && cfg.authentication.tangled.enable) {
      my.ssh.enable = true;

      programs.ssh.settings."tangled.org" = {
        IdentityFile = cfg.authentication.tangled.keyFile;
        IdentitiesOnly = true;
        Compression = true;
        IdentityAgent = "none";
      };
    })

    (lib.mkIf (cfg.enable && cfg.signedCommits.github.enable) {
      programs.git = {
        signing = lib.mkIf (cfg.sshAgent != "none") {
          key = cfg.signedCommits.github.publicKey;
          format = "ssh";
          signByDefault = true;
        };

        settings = lib.mkMerge [
          {
            gpg.format = "ssh";
            gpg.ssh.allowedSignersFile = toString allowedSignersFile;
          }
          (lib.mkIf (cfg.sshAgent == "1password") {
            gpg.ssh.program =
              if pkgs.stdenv.hostPlatform.isDarwin then
                "/Applications/1Password.app/Contents/MacOS/op-ssh-sign"
              else
                "${pkgs._1password-gui}/bin/op-ssh-sign";
          })
          (lib.mkIf (cfg.sshAgent == "1password-wsl") {
            gpg.ssh.program = "op-ssh-sign-wsl.exe";
          })
        ];
      };
    })
  ];
}
