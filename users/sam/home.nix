{
  lib,
  pkgs,
  ...
}:
{
  config = {
    home = {
      username = "sam";
      stateVersion = "23.11";
    };

    my = {
      git = {
        enable = true;

        email = "sam@williscloud.org";

        authentication.github = {
          enable = true;
          publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZ+6a6La9nhoFFRUAldZkVbSby22k6jqHFwJM4gaton";
        };

        signedCommits = {
          github = {
            enable = true;
            publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZ+6a6La9nhoFFRUAldZkVbSby22k6jqHFwJM4gaton";
          };
          additionalAllowedSigners = [
            "ssh-mldsa44-ed25519 AAAAE3NzaC1tbGRzYTQ0LWVkMjU1MTkAAAVAFu4oW/i+r25nCC/icjzVDCnWR8Jax0SxNoYtK4dUl1j3NB4TZft80CZS5aJgOexmf9r7JToyB8K2oio48b5k3XIrTZunLGmkimk4Cg+1J2+HC2aFvOuuQyxUaPQ1Ry7OqiVs+WAYe1ghiGQfcVWw3U5kMfFmbwrVTakMDdpd6bPShdHtu3HEKmy9Bp6/iUoFAteOe/JEaxPTCYq1BcnAHIvzIHQWDXU9lRReroG4jKyAw1obdFs0cIbokSESuXLG/wTm+QvJMLwLV+75HUeuyFaIc6DAOMPfgGCXprv00eBZRTplXf6XNP6a0eb9d9W7yD9Hjiut1JB2XClgkW5n6ZeYHo1aTpIuf2vH475LWsTCN5i2/7EZ32Ir/BIFkLZ2DyGa21X8FHj7KXRZQTVbJWEOlpg+qUTvz5U1TT7PCdwEJSLM3iIDDnGOpSYnui+0HKXqQtpu442nAyTl8uMY6Xw7P2zLxvgptLA50QfWLt/KSq3EVkQm8p05T4TJkOizZuKfpZn2K+xJhjrkF2zSooFRYiPuhO+qeOsaG/CQxoahqP8NDfFxKFFBI2IKB3SRdJa9RwI/YxYsNWE0RUuIpT5s2ZlpkTckZgstOa2qnYITCKaiIhf+5JHxBptXh7vyeaCnsRiOUfb4Mty2iOv2Gp/bMOYjmcCnvDoI0Dot6maztEy0ZfjF/XOHoK3PJ38MqoQuvL/pcVmvp06WIZxhJvpDPr8vybYTkTj72G5XMSxmwcxwFVsuzSjKIsNclDM66lRimovLcbync+fA0DI8lkQs2Ld07O2VGP+VC1Qk3u3DRTwtfgBBH9dBJ0iqFnBWWf3SbuCj+AR4VKyGlTOTU1uMcrcDEDHKarY9F5MIVE2XWaqr3o+Xkf4qA/gZm2+I191PZvCNClImudJxTG3AcCsaNsfDoIbjzHgUfVq6u3Obeis3SeAf4aMiyJuUm9SdwaPxopcCekyyimyyhwxFrS68aKVt+vvXUzefqs6G2LEvuHBjN6dE+ZoagXM10lYMr6dgrpYb4N8QOyo1jYVbaDySYOjfHGQjohy4JYxi3D6KMNmKx91H/VVpf+VbFupykqzqcQLhrwT6fnuTDQCkP1M+CB9mi9gYGz7BPN+EUAzpmUGJIiPdlbRUBNCgM74I5Z/JolCYKm+q+/uCjkkLxnFSVXhZy7nP5aTnHLTtYB+BnrC7x1XmGv6LAYyCaOz63aB6QI2cuPRsvy8xB1j3teqf/27j7mKpFfMYQwMtxRVVWyRXHtl+1GtIW2X6Qxl3+Hy3Cm3eUs8cz/MAHU+jsErbY81oASm8dtM6poZ+lXW5uuMxkPCc/h/HE+ww2fT10no0wAyrLU9oVC9E8+62Khh0YsD0TDC/qVk3zxiIESbmWIfw8DdvzivyEm0LnyGNrmKj+1xeGds23aSCpukS25mdL0Ld+pw9tBNrfwLvCNomdnXCH/xs5Uo0imF0gumbW0t3Ofy4DHcmC9Hmx0i08fnzfuBi5UG0EO2R20mrHQM880C8wISVZw1npbXZmrsDcW6+xjjFj1G1Pq/M00BsYKYkuxo7Oca4dJ4eA6nQbOiJbbHhBs4JJ3d4h9bcZkJ+xHbUdMeEaqKA4ijgq0Glb56jlI5JmeyomfaiLg/eTgOwu9m+qur40BsNrbJ19ScGSfnt2d6bDduYcgxEoLTMFM+2CyJFJ/iZcLa+GfmoSNu5Fpagu1fJwhzc5PAODMnuW2ll+fXCVRYoFfTWYRlPsm5/DQVfzF+AXjwaBrQx7+Nv8Tban6gzwbT8qOXLXC7N sam@williscloud.org"
          ];
        };
      };

      _1password.enable = true;

      development.enable = true;

      agents.provider = "openai-codex";

      omp = {
        enable = true;
      };

      pi = {
        enable = true;
      };

      amp = {
        enable = true;
      };

      claude = {
        enable = true;
      };

      opencode = {
        enable = true;

        settings.mcp.waybook = {
          type = "local";
          command = [ "waybook-mcp" ];
        };
      };

      antigravity.mcpServers.waybook = {
        command = "waybook-mcp";
      };

      chrome = {
        enable = true;
      };
    };

    # Use the store path because home-modules/claude.nix does not add
    # my.agents.standardPackages to PATH on hosts without my.antigravity.enable.
    programs.claude-code.mcpServers.waybook = {
      type = "stdio";
      command = lib.getExe pkgs.waybook-mcp;
    };
  };
}
