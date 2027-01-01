# Tailscale declarative policy & federation runbook

[Project overview](../README.md) · [Terranix](../terranix/README.md) ·
[OpenBao runbook](openbao.md) · [Services](services.md)

This document covers the declarative OpenTofu/Terranix Tailscale stack in
[`terranix/tailscale.nix`](../terranix/tailscale.nix), safe migration without
locking yourself out, GitHub Actions OIDC Workload Identity Federation, and
running [`deploy.yml`](../.github/workflows/deploy.yml) with Tailscale OIDC and
Tailscale SSH (zero static Tailscale or SSH secrets).

> [!NOTE]
> All four NixOS hosts default to
> `my.tailscale.trustedInterface = false`
> ([`nixos-modules/tailscale.nix`](../nixos-modules/tailscale.nix)), so
> `tailscale0` is **not** in `networking.firewall.trustedInterfaces`. Host
> firewalls enforce defense-in-depth behind Tailscale ACLs, opening explicit
> per-interface `tailscale0` ports only where needed (`opencode-server` on
> `personal-desktop` binds `127.0.0.1:4096` and is exposed over HTTPS via
> `tailscale serve --https=4096` so it keeps its `IPAddressDeny` sandbox).
> `teeny:18090` (`supernote-bridge` webhook) is allowed on `podman0` only,
> AdGuard Home Web UI (`3001`) is bound to `127.0.0.1` on `teeny` and omitted
> from the tailnet grants, and removed legacy Supernote ports (`18072`,
> `19072`, `19443`) remain denied by ACL test as defense-in-depth.

## Design summary

| Resource / Section             | Purpose                                                                                                                                                                                                                                       |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tailscale_acl.main`           | Modern `grants` (no `autogroup:member -> *:*`), `tagOwners`, `ssh`, `tests`, and `sshTests`. `overwrite_existing_content = false` prevents blind clobbers.                                                                                    |
| `tailscale_dns_preferences`    | Enables MagicDNS without touching custom nameservers/split DNS (preserves AdGuard Home on `teeny` at `100.121.18.32`).                                                                                                                        |
| `tailscale_tailnet_settings`   | Enforces `https_enabled = true` (needed for `tailscale serve` / `tsnet` TLS) and tailnet governance defaults (`acls_externally_managed_on`, `devices_approval_on`, `devices_auto_updates_on`, `users_role_allowed_to_join_external_tailnet`). |
| `tailscale_federated_identity` | Opt-in (`enableFederatedIdentities = false` by default) GitHub OIDC credentials for `deploy.yml` and `tofu-tailscale-*.yml` workflows.                                                                                                        |

### Tailnet governance defaults

`tailscale_tailnet_settings.main` enforces the following tailnet-wide defaults:

- `acls_externally_managed_on = true` (`aclsExternalLink` points to
  `terranix/tailscale.nix`): makes the Tailscale Admin Console ACL editor
  read-only so policy changes go through Git + OpenTofu. Emergency break-glass
  edits can still temporarily unlock the editor in the console if ever needed
  (reconcile back into Git afterward).
- `devices_approval_on = true`: requires admin approval before newly added
  untagged devices join the tailnet (pre-approved tagged CI/server auth keys
  still join automatically).
- `devices_auto_updates_on = true`: keeps Tailscale clients auto-patched.
- `users_role_allowed_to_join_external_tailnet = "none"`: prevents users from
  joining external tailnets.
- `https_enabled = true`: required for `tailscale serve` / `tsnet` TLS.

### Tag assignments

Apply these tags to nodes in the Tailscale Admin Console **before** enforcing
the deny-by-default ACLs:

| Node / Identity                  | Tags to assign                         | Notes                                                                                                                                                                                                                                                                                                                              |
| -------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `teeny` (`100.121.18.32`)        | `tag:server` (+ `tag:openbao`)\*       | \*Add `tag:openbao` when OpenBao runs via `tailscale serve` on `teeny`'s own node.                                                                                                                                                                                                                                                 |
| `ts-whois-jwt` (planned `tsnet`) | `tag:openbao-whois`                    | Dedicated `tsnet` identity for WhoIs JWT attestation (`:443`).                                                                                                                                                                                                                                                                     |
| `tsidp` (planned `tsnet`)        | `tag:idp`                              | Dedicated `tsnet` identity for human OIDC login (`:443`, `enableFunnel = false`); `group:admin` has `tailscale.com/cap/tsidp` (`allow_admin_ui = true`, `allow_dcr = false`).                                                                                                                                                      |
| `personal-desktop`               | `tag:workstation`, `tag:deploy-target` | `githubActions.enable = true, auto = false, remoteBuild = true`; operator/media/SSH access to `teeny`, SSH to `staging-vm`, and `tsidp` (`:443`).                                                                                                                                                                                  |
| `wsl-personal`                   | `tag:workstation`                      | `githubActions.enable = false`; intentionally excluded from `tag:deploy-target`. Operator/media/SSH access to `teeny`, SSH to `staging-vm`, and `tsidp` (`:443`).                                                                                                                                                                  |
| `staging-vm`                     | `tag:staging`                          | Isolated from `teeny` media/admin/webhook ports and from `personal-desktop:4096`.                                                                                                                                                                                                                                                  |
| `homeassistant` (HAOS RPi)       | `tag:homeassistant`                    | Inbound `tcp:22` (Advanced SSH add-on, key-based OpenSSH) and `tcp:8123` (HA UI/API) from `group:admin`, `tag:workstation`, and `tag:ci-ha-deploy`, plus `tcp:9583`/`tcp:9584` (`ha-mcp` server on Pi) from `group:admin` and `tag:workstation`; zero outbound tailnet grants, no Tailscale SSH, exit node & subnet router unused. |
| `sams-macbook-air` (macOS)       | _(untagged, user-owned)_               | Covered by `group:admin` automatically.                                                                                                                                                                                                                                                                                            |
| `iphone183` (iOS)                | _(untagged, user-owned)_               | Covered by `group:admin` automatically.                                                                                                                                                                                                                                                                                            |
| `deploy.yml` CI runner           | `tag:ci-deploy`                        | Ephemeral OIDC runner; `tag:openbao:443` + Tailscale SSH (`deploy`) to deploy targets.                                                                                                                                                                                                                                             |
| `home-assistant` CI runner       | `tag:ci-ha-deploy`                     | Ephemeral OIDC runner (`samjwillis97/home-assistant`); `tag:openbao:443` + `tag:homeassistant:22` + `tag:homeassistant:8123` only (no Tailscale SSH, no `nix-config` hosts).                                                                                                                                                       |
| `tofu-*.yml` CI runners          | `tag:ci-tofu`                          | Ephemeral; `tag:openbao:443` only (no SSH, no host services).                                                                                                                                                                                                                                                                      |
| GitHub Actions build runners     | `tag:ci-build`                         | Ephemeral (e.g. `nvim-web-demo`); `tag:openbao:443` only (no SSH, no host services).                                                                                                                                                                                                                                               |
| `tofu-tailscale-*.yml`           | `tag:ci-tailscale`                     | Control-plane OIDC identity only; zero data-plane grants.                                                                                                                                                                                                                                                                          |

### Workstation access & agent isolation

`tag:workstation` (`personal-desktop`, `wsl-personal`) is allowed to reach:

- `tag:server` (`teeny`) on operator, media, and OpenSSH ports: `tcp:22`,
  `tcp:443`, `tcp:5055`, `tcp:7878`, `tcp:8096`, `tcp:8282`, `tcp:8989`, and
  `tcp:9696` (plus `tcp:53`/`udp:53` when `enableServerAdGuardDnsFromPeers` is
  enabled). AdGuard Home Web UI (`3001`), legacy Supernote (`18072`, `19072`,
  `19443`), and the `supernote-bridge` webhook (`18090`) remain **denied**.
- `tag:staging` (`staging-vm`) on `tcp:22`.
- `tag:homeassistant` (`homeassistant`, Raspberry Pi HAOS) on `tcp:22`
  (Advanced SSH add-on, key-based OpenSSH), `tcp:8123` (HA UI/API), and
  `tcp:9583`/`tcp:9584` (`ha-mcp` server running on the Pi).
  `tag:homeassistant` has zero outbound tailnet grants, no Tailscale SSH rules,
  and does not use exit node or subnet router features (`autoApprovers` remains
  empty).
- `tag:idp` (`tsidp`) on `tcp:443` so browser-based `bao login -method=oidc`
  works from `personal-desktop` and `wsl-personal`.
- `tag:openbao` and `tag:openbao-whois` on `tcp:443`.

Tailscale SSH allows `tag:workstation` sources to connect to `tag:server` and
`tag:staging` as `sam` (`settings.adminSshUsers`) and `deploy` (for manual
`deploy-rs`, e.g. `deploy .#teeny` and `deploy .#staging-vm`) with `action =
"accept"` (tags cannot use `check` mode), while denying `root`. `group:admin`
devices (e.g. `sams-macbook-air`) are likewise permitted `sam` and `deploy` on
`tag:server`, `tag:workstation`, and `tag:staging` with `action = "check"`
(`checkPeriod = "12h"`), while denying `root`. This keeps `ssh sam@teeny` and
manual `deploy-rs` working once `tailscaled --ssh` intercepts port 22 on
`tailscale0`. Automated coding agents on `personal-desktop`
(`amp-runner.service` and `opencode-server.service`) remain isolated from all
tailnet hosts at the kernel cgroup level by
`IPAddressDeny = [ "100.64.0.0/10" "fd7a:115c:a1e0::/48" ]` (see
[`nixos-modules/amp/default.nix`](../nixos-modules/amp/default.nix) and
[`nixos-modules/opencode/default.nix`](../nixos-modules/opencode/default.nix)).

Legacy tags `tag:microvm` and `tag:container` are no longer used and are
omitted from `tagOwners` and all grants.

### NixOS module options (`nixos-modules/tailscale.nix`)

PR #197 added three declarative options on `my.tailscale`:

| Option                          | Default | Effect                                                                                                                                                                            |
| ------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `my.tailscale.ssh.enable`       | `false` | Appends `"--ssh"` to `services.tailscale.extraSetFlags`, enabling Tailscale SSH on the node.                                                                                      |
| `my.tailscale.tags`             | `[ ]`   | Appends `"--advertise-tags=<csv>"` to `services.tailscale.extraUpFlags` so nodes advertise their ACL tags on enrollment.                                                          |
| `my.tailscale.trustedInterface` | `false` | Controls whether `tailscale0` is added to `networking.firewall.trustedInterfaces`. Defaults to `false`; hosts open explicit per-interface `tailscale0` ports as defense-in-depth. |

> [!NOTE]
> No host currently enables `my.tailscale.exitNode.enable` (when enabled,
> `nixos-modules/tailscale.nix` sets
> `services.tailscale.useRoutingFeatures = "server"`). `autoApprovers.exitNode`
> is omitted until an exit node is configured; pass
> `tailscaleSettings.exitNodeAutoApprovers` when needed.

### Open items before first apply

1. **`adminUsers` configured**: `terranix/tailscale.nix` sets `adminUsers` to
   `[ "samjwillis97@github" ]` (confirmed Tailscale login). Override via
   `extraArgs.tailscaleSettings.adminUsers` in `flake.nix` if additional admins
   are added.
2. **Tag existing nodes first**: Advertise the matching tags via
   `my.tailscale.tags` (or assign them in the Tailscale Admin Console) before
   applying. Untagged servers lose `group:admin` and CI reachability once the
   policy switches from default allow-all to tag-scoped `grants`.
3. **Clean up stale CI nodes & key**: before the first apply, delete stale
   non-ephemeral `github-ip-*` / `github-runner-*` nodes tagged `tag:nix-config`
   in the Tailscale Admin Console and revoke the old non-ephemeral auth key so
   only ephemeral `tag:ci-deploy` OIDC runners join the tailnet.
4. **Provision `tailscale` S3 state roles from `terranix/aws-state.nix`**:
   `aws-state.nix` defines `NixConfigTailscaleTofuPlan` and
   `NixConfigTailscaleTofuApply` scoped exclusively to
   `tailscale/terraform.tfstate` (and `tailscale/terraform.tfstate.tflock` on
   apply). Run `nix run .#aws-state.apply` with AWS admin credentials before
   running `tofu-tailscale-plan.yml` or `tofu-tailscale-apply.yml`.

## Safe migration & import (no lockouts)

`tailscale_acl.main` sets `overwrite_existing_content = false`, so OpenTofu
refuses to replace a non-default live policy until you import it into state.

1. **Export a backup** of the current policy from the Tailscale Admin Console
   (Access controls -> JSON editor) and keep it locally in case you need to
   revert immediately.
2. **Provide credentials via environment variables** (never hardcode them):
   - Recommended: OAuth client created in Admin Console -> Settings -> Trust
     credentials with scopes `policy_file`, `dns`, `feature_settings`,
     `networking_settings` (**Networking Settings** `Write`, needed for
     `https_enabled` on `tailscale_tailnet_settings`), `devices:core:read`,
     `devices:posture_attributes:read`:
     ```console
     export TAILSCALE_OAUTH_CLIENT_ID="..."
     export TAILSCALE_OAUTH_CLIENT_SECRET="..."
     ```
   - Or short-lived bootstrap API key:
     ```console
     export TAILSCALE_API_KEY="..."
     ```
   - Export AWS credentials able to read/write the shared S3 state bucket
     (`stateSettings.bucket`).
3. **Import existing singleton resources**:

   ```console
   nix develop .#tailscale
   init

   tofu import tailscale_acl.main acl
   tofu import tailscale_dns_preferences.main dns_preferences
   tofu import tailscale_tailnet_settings.main tailnet_settings

   plan
   ```

4. **Inspect the full diff** carefully before applying:
   - Verify your operator email is in `group:admin`.
   - Verify every host has its matching tag(s) assigned in the Admin Console.
   - Confirm Tailscale's API validated all `tests` and `sshTests` during `plan`.
5. **Apply from a break-glass-capable session** (LAN/console access available):
   ```console
   tofu apply
   ```
6. **Verify console ACL lock**: `aclsExternallyManaged = true` is the default,
   so applying this stack makes the Admin Console ACL editor read-only to
   prevent drift from Git. For an emergency break-glass edit, you can still
   temporarily unlock the editor in the console and reconcile the change back
   into Git afterward.

## Testing ACL changes safely

`terranix/tailscale.nix` embeds both network-layer **`tests`** (using explicit
`proto = "tcp"` / `"udp"`) and **`sshTests`** directly in the policy file. The
Tailscale API executes every assertion during `tofu plan` — if a grant
accidentally widens access (for example, letting `tag:staging` hit `teeny:7878`
or `tag:ci-tofu` reach SSH) or breaks an operator allow, the plan fails before
anything changes.

Inspect the rendered policy JSON and assertions locally without credentials:

```console
nix build --no-link --print-out-paths .#tailscale.config | xargs jq -r '.resource.tailscale_acl.main.acl' | jq .
```

To check that `tests` and `sshTests` both assert positive and negative rules:

```console
nix build --no-link --print-out-paths .#tailscale.config \
  | xargs jq -r '.resource.tailscale_acl.main.acl' \
  | jq '{grants: (.grants | length), ssh: (.ssh | length), tests: (.tests | length), sshTests: (.sshTests | length)}'
```

## GitHub OIDC Federated Identity setup

`tailscale_federated_identity` (in `tailscale/tailscale` `~> 0.30`) can manage
GitHub OIDC trust credentials declaratively.

### Option A: Bootstrap via Admin Console (recommended first)

1. Open **Tailscale Admin Console -> Settings -> Trust credentials -> Add
   credential -> Federated identity**.
2. Create credentials matching GitHub's numeric-ID subject format (verified in
   `terranix/aws-state.nix`):
   - **Issuer**: `https://token.actions.githubusercontent.com`
   - **`deploy.yml` (`production`)**:
     - Subject: `repo:samjwillis97@37866085/nix-config@1340405325:environment:production`
     - Scopes: `auth_keys`
     - Tags: `tag:ci-deploy`
   - **`samjwillis97/home-assistant` `deploy.yml` (`production`)**:
     - Subject: `repo:samjwillis97@37866085/home-assistant@957019664:environment:production`
     - Scopes: `auth_keys`
     - Tags: `tag:ci-ha-deploy`
   - **`nvim-web-demo.yml` (`ci`)**:
     - Subject: `repo:samjwillis97@37866085/nix-config@1340405325:environment:ci`
     - Scopes: `auth_keys`
     - Tags: `tag:ci-build`
   - **`tofu-plan.yml` (`cloudflare-plan`)**:
     - Subject: `repo:samjwillis97@37866085/nix-config@1340405325:environment:cloudflare-plan`
     - Scopes: `auth_keys`
     - Tags: `tag:ci-tofu`
   - **`tofu-apply.yml` (`cloudflare-apply`)**:
     - Subject: `repo:samjwillis97@37866085/nix-config@1340405325:environment:cloudflare-apply`
     - Scopes: `auth_keys`
     - Tags: `tag:ci-tofu`
   - **`tofu-tailscale-plan.yml` (`tailscale-plan`)**:
     - Subject: `repo:samjwillis97@37866085/nix-config@1340405325:environment:tailscale-plan`
     - Scopes: `policy_file:read`, `dns:read`, `feature_settings:read`,
       `networking_settings:read` (**Feature Settings** `Read` and
       **Networking Settings** `Read` — needed for `https_enabled` on
       `tailscale_tailnet_settings`)
   - **`tofu-tailscale-apply.yml` (`tailscale-apply`)**:
     - Subject: `repo:samjwillis97@37866085/nix-config@1340405325:environment:tailscale-apply`
     - Scopes: `policy_file`, `dns`, `feature_settings`, `networking_settings`
       (**Feature Settings** `Write` and **Networking Settings** `Write` —
       needed for `https_enabled` on `tailscale_tailnet_settings`)
3. Copy each generated **Client ID** and **Audience** into the corresponding
   GitHub Environment variables:
   - `production` (`deploy.yml`), `ci` (`nvim-web-demo.yml`),
     `cloudflare-plan` (`tofu-plan.yml`), and `cloudflare-apply`
     (`tofu-apply.yml`): `TS_OAUTH_CLIENT_ID`, `TS_AUDIENCE` (zero static
     secrets; OpenBao `auth/jwt-github` supplies `CACHIX_AUTH_TOKEN` and
     `CLOUDFLARE_API_TOKEN` from `kv/data/ci/<env>/*`, see
     [docs/openbao.md](openbao.md))
   - `tailscale-plan` and `tailscale-apply` (`tofu-tailscale-*.yml`):
     `TAILSCALE_OAUTH_CLIENT_ID`, `TAILSCALE_OIDC_AUDIENCE` (alongside
     `AWS_TOFU_ROLE_ARN`)

### Zero-secret CI bootstrap (`tofu-tailscale-plan.yml` / `tofu-tailscale-apply.yml`)

Both Tailscale OpenTofu workflows authenticate to AWS and Tailscale exclusively
via GitHub OIDC — zero static GitHub secrets are required:

1. **Provision the AWS S3 state OIDC roles**: run `nix run .#aws-state.apply`
   (with AWS admin credentials) to create `NixConfigTailscaleTofuPlan` and
   `NixConfigTailscaleTofuApply`, and note the `tailscale_tofu_plan_role_arn`
   and `tailscale_tofu_apply_role_arn` outputs.
2. **Create Tailscale Federated Identities**: in Tailscale Admin Console ->
   **Settings -> Trust credentials**, create two GitHub OIDC Federated
   Identities (`https://token.actions.githubusercontent.com`):
   - **Plan**: `sub` =
     `repo:samjwillis97@37866085/nix-config@1340405325:environment:tailscale-plan`,
     read-only scopes (`policy_file:read`, `dns:read`, `feature_settings:read`,
     `networking_settings:read` — **Networking Settings** `Read`, needed for
     `https_enabled` on `tailscale_tailnet_settings`).
   - **Apply**: `sub` =
     `repo:samjwillis97@37866085/nix-config@1340405325:environment:tailscale-apply`,
     write scopes (`policy_file`, `dns`, `feature_settings`,
     `networking_settings` — **Networking Settings** `Write`, needed for
     `https_enabled` on `tailscale_tailnet_settings`).
3. **Create the GitHub environments**: under Settings -> Environments, create:
   - `tailscale-plan`: allow PR branches, optional reviewer.
   - `tailscale-apply`: **Required reviewer**, `main` branch only.

   Set these 3 **Environment Variables** (zero secrets!) on each environment:
   - `AWS_TOFU_ROLE_ARN` (`tailscale_tofu_plan_role_arn` /
     `tailscale_tofu_apply_role_arn`)
   - `TAILSCALE_OAUTH_CLIENT_ID`
   - `TAILSCALE_OIDC_AUDIENCE`

4. **Populate initial S3 state**: run the one-time local `tofu import` for
   `tailscale_acl.main`, `tailscale_dns_preferences.main`, and
   `tailscale_tailnet_settings.main` (see
   [Safe migration & import](#safe-migration--import-no-lockouts)) so
   `tailscale/terraform.tfstate` is populated in S3 before CI applies.

### Option B: Manage declaratively via OpenTofu

Once your operator/CI credential has trust-credential write scope, set
`enableFederatedIdentities = true` in `extraArgs.tailscaleSettings`, apply, and
read the `github_*_client_id` / `github_*_audience` outputs.

## `deploy.yml` OIDC + Tailscale SSH configuration

`deploy.yml` authenticates exclusively via Tailscale OIDC (`TS_OAUTH_CLIENT_ID`,
`TS_AUDIENCE`, `tags: tag:ci-deploy`) and Tailscale SSH as the `deploy` user
(zero static Tailscale or SSH secrets):

1. **Host configuration**: `teeny` and `personal-desktop` enable
   `my.tailscale.ssh.enable = true;`. Also set `my.tailscale.tags` —
   `[ "tag:server" ]` on `teeny` (adding `"tag:openbao"` when OpenBao runs via
   `tailscale serve`) and `[ "tag:workstation" "tag:deploy-target" ]` on
   `personal-desktop` (`my.tailscale.trustedInterface` already defaults to
   `false`).
2. **Policy rules**:
   - `group:admin` is granted `tcp:22` and Tailscale SSH (`action = "check"`,
     `checkPeriod = "12h"`, `users = operatorSshUsers`, i.e.
     `settings.adminSshUsers ++ [ "deploy" ]`) to `tag:server`,
     `tag:workstation`, and `tag:staging` (denying `root`) so untagged operator
     devices (e.g. `sams-macbook-air`) can SSH and run manual `deploy-rs` after
     a Tailscale SSH check.
   - `tag:ci-deploy` is granted `tcp:22` and Tailscale SSH (`action = "accept"`,
     `users = [ "deploy" ]`) to `tag:server` and `tag:deploy-target` only.
   - `tag:workstation` is granted Tailscale SSH (`action = "accept"`,
     `users = operatorSshUsers`, i.e. `settings.adminSshUsers ++ [ "deploy" ]`)
     to `tag:server` and `tag:staging` (denying `root`) so operator SSH and
     manual `deploy-rs` (`deploy .#teeny`, `deploy .#staging-vm`) keep working
     when `tailscaled --ssh` intercepts port 22 on `tailscale0`.
3. **Workflow configuration (`.github/workflows/deploy.yml`)**:
   - Grants `permissions: { contents: read, id-token: write }` on the `deploy`
     job and validates `vars.TS_OAUTH_CLIENT_ID` and `vars.TS_AUDIENCE`.
   - Connects with
     `tailscale/github-action@780049a30b6ff5c378a9e7b389d15ece7a204888`
     (`v4.1.3`) before `cachix-action`, pinging `teeny` so sleeping targets
     (e.g. `personal-desktop`) still reach OpenBao to fetch the Cachix token:
     ```yaml
     - id: tailscale
       name: Connect to Tailscale
       uses: tailscale/github-action@780049a30b6ff5c378a9e7b389d15ece7a204888 # v4.1.3
       with:
         oauth-client-id: ${{ vars.TS_OAUTH_CLIENT_ID }}
         audience: ${{ vars.TS_AUDIENCE }}
         tags: tag:ci-deploy
         ping: teeny
     ```
   - Fetches `kv/data/ci/production/cachix` (`auth-token`) via
     `.github/scripts/openbao-secret.sh`, runs the closure build, and then checks
     target reachability with `tailscale ping --timeout=5s --c=3 "$DEPLOY_HOST"`
     before configuring SSH and deploying.
   - Writes a minimal `~/.ssh/config` (`BatchMode yes`,
     `StrictHostKeyChecking no`, `UserKnownHostsFile /dev/null`) because
     WireGuard peer identity + Tailscale SSH authenticate the host and
     `deploy` user without static host keys or private keys.
4. **Post-deploy cleanup**:
   - Confirm `tag:ci-deploy` can connect to `tag:server:22` and
     `tag:deploy-target:22` as `deploy`, and is denied from `tag:staging`,
     `tag:workstation`, and `root`.
   - Once a manual `workflow_dispatch` deploy succeeds, delete any retired
     static auth/SSH secrets from the `production` GitHub environment.
