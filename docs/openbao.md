# OpenBao secrets management

[Project overview](../README.md) · [Operations](operations.md) ·
[Development and CI](development.md) · [Terranix](../terranix/README.md)

This document describes the architecture, safe bootstrap sequence, CI
interaction, and recovery procedures for running [OpenBao](https://openbao.org/)
on `teeny` with AWS KMS auto-unseal, Tailscale WhoIs-based workload identity,
`tsidp` human OIDC, and GitHub Actions OIDC.

> [!NOTE]
> OpenBao is live on `teeny`, `personal-desktop`, and `staging-vm`, and SOPS
> has been completely retired from this repository. Bootstrap credentials live
> out-of-band in `/var/lib/openbao-bootstrap/` (see
> [First-time bootstrap](#first-time-bootstrap)).

## Architecture and trust boundaries

```mermaid
flowchart LR
  subgraph Tailnet["Tailscale tailnet (WireGuard)"]
    Hosts["NixOS hosts\n(teeny, personal-desktop,\nstaging-vm, wsl-personal)"]
    Agents["AI agents\n(amp, opencode)"]
    Human["Operator browser / CLI"]
    CI["GitHub Actions runner\n(after Tailscale join)"]
  end

  subgraph Teeny["teeny (x86_64-linux)"]
    Serve["tailscale serve\n(HTTPS, tailnet-only)"]
    WhoIs["ts-whois-jwt\n(tsnet /token +\n127.0.0.1:8205 JWKS)"]
    TsIdp["tsidp\n(human OIDC)"]
    Bao["OpenBao server\n(127.0.0.1:8200,\nRaft /var/lib/openbao)"]
  end

  AWS["AWS KMS\n(auto-unseal key,\nap-southeast-2)"]
  GH["GitHub OIDC\n(token.actions.githubusercontent.com)"]

  Hosts -->|"1. WireGuard /token"| WhoIs
  Agents -->|"1. WireGuard /token"| WhoIs
  WhoIs -->|"Short-lived JWT (60s)"| Hosts
  WhoIs -->|"Short-lived JWT (60s)"| Agents
  Hosts -->|"2. auth/jwt login"| Serve
  Agents -->|"2. auth/jwt login"| Serve
  Human -->|"auth/oidc login"| TsIdp
  TsIdp --> Serve
  CI -->|"auth/jwt-github login"| Serve
  Serve --> Bao
  Bao -->|"JWKS verify\n(loopback)"| WhoIs
  Bao -->|"OIDC verify"| GH
  Bao -->|"Encrypt / Decrypt\nDEK"| AWS
```

| Component                  | Responsibility                                                                                                                                                                                                                                     | Exposure                                                                                                                        |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **OpenBao server**         | Integrated Raft storage (`/var/lib/openbao`), KV v2 at `kv/`, file audit log, Web UI enabled, auto-unseal via `seal "awskms"`.                                                                                                                     | Loopback `127.0.0.1:8200`; `tailscale serve` HTTPS only.                                                                        |
| **`ts-whois-jwt`**         | `tsnet` service (`packages/ts-whois-jwt`) verifying peers via Tailscale WhoIs and minting ES256 JWTs (60s TTL; `sub`, `aud`, `tailscale_node_name`, `tailscale_node_id`, `tailscale_tailnet`, `tailscale_tags`, `tailscale_user`, `tailscale_ip`). | `/token` (`?format=raw`, `?aud=`) on `tsnet` only; OIDC/JWKS/`/healthz` on `127.0.0.1:8205` (`/token` returns 404 on loopback). |
| **`tsidp`**                | Tailscale-backed OIDC provider for human operator login (`bao login -method=oidc` and Web UI).                                                                                                                                                     | Tailnet-only HTTPS via Tailscale.                                                                                               |
| **AWS KMS (`awskms`)**     | Symmetric `ENCRYPT_DECRYPT` key with automatic annual rotation, `deletion_window_in_days = 30`, `prevent_destroy = true`, and a least-privilege IAM user.                                                                                          | AWS API (`ap-southeast-2`) from `teeny` outbound HTTPS.                                                                         |
| **GitHub Actions (`jwt`)** | `auth/jwt-github` trusting `https://token.actions.githubusercontent.com`, pinned to owner/repo IDs and GitHub environment (matching `terranix/aws-state.nix`).                                                                                     | Reached over Tailscale after the runner joins the tailnet.                                                                      |

Key security properties:

- **No public internet exposure**: OpenBao binds to loopback and is exposed
  solely through `tailscale serve` on the tailnet. No Cloudflare Tunnel route or
  firewall port is opened.
- **No static runtime secrets for tailnet nodes**: Hosts and services obtain
  short-lived JWTs over WireGuard via Tailscale WhoIs. Because `ts-whois-jwt`
  runs on its own `tsnet` identity, even `teeny` itself authenticates over real
  WireGuard rather than a loopback bypass.
- **Minimal bootstrap secret surface**: Out-of-band root-only files under
  `/var/lib/openbao-bootstrap/` supply only the AWS KMS unseal IAM credentials
  on `teeny` (and, if needed, initial Tailscale or `tsnet` join keys). No AWS
  credentials are placed in the Nix store or Terranix JSON.
- **Offline / KMS outage caveat**: Auto-unseal depends on AWS KMS reachability.
  While OpenBao is running and already unsealed, an AWS outage does not take
  down existing Raft reads/writes; however, **restarting OpenBao while AWS KMS
  or the internet is unreachable leaves it sealed** until connectivity returns
  (or until seal migration is performed using the offline recovery keys).
- **Least-privilege namespaces**: Policies in `terranix/openbao.nix` scope
  access by host, shared group, agent, and CI environment:
  - `kv/data/hosts/<host>/*` — host-specific secrets auto-discovered from every
    NixOS host with `my.openbao.agent.enable = true` via `openbaoHosts` in
    `flake-module.nix` (plus optional `openbaoSettings.extraHosts`).
  - `kv/data/shared/<group>/*` — shared service groups derived automatically
    from each host's `my.openbao.agent.secrets.*.secretPath` entries under
    `shared/<group>/...`.
  - `kv/data/agents/<agent>/*` — short-TTL agent roles (`token_ttl = 900`,
    `token_max_ttl = 3600`).
  - `kv/data/ci/<environment>/*` — GitHub Actions environments (`ci`,
    `cloudflare-plan`, `cloudflare-apply`, `production`), plus the
    `home-assistant` role (`ci-home-assistant` policy, pinned to
    `samjwillis97/home-assistant` `refs/heads/main`) with read-only access to
    `kv/data/hosts/homeassistant/*` and signing access to the OpenBao SSH CA
    (`ssh-client-signer/sign/homeassistant-deploy`, 5-minute client certs for
    HAOS deploys with zero static SSH keys).
  - Human `operator-admin` policy via `auth/oidc` (`tsidp`, enabled when
    `openbaoSettings.tsidpUrl != null`).
  - Agent JWT roles are **not** bound to host Tailscale nodes (`SEC-01`):
    `openbaoSettings.agentIdentities` defaults to `{}`, while the three
    `agent-*` HCL policies remain declared for use once agents run on dedicated
    `tsnet` nodes with `tag:agent-*` ACL tags (or via wrapped tokens).
  - Host JWT roles bind **both** `tailscale_node_name`
    (`<host>.<tailnetSuffix>`) and `tailscale_tags` (from
    `my.openbao.agent.tailscaleTag`, defaulting to the first entry of
    `my.tailscale.tags`, plus optional `tailscale_node_id` via `hostNodeIds`)
    instead of bare `sub` (`SEC-02`).
  - `openbaoSettings.operatorUsers` is asserted non-empty whenever `tsidpUrl` is
    set (`SEC-05`), and trailing slashes are stripped from `openbaoUiUrl`.
  - GitHub Actions apply/deploy roles (`cloudflare-apply`, `production`) pin
    `ref = "refs/heads/main"` and `job_workflow_ref`, and all CI roles set
    `token_explicit_max_ttl` (`SEC-11`).

## Safe rollout and CI interaction

`teeny` auto-deploys on **every push to `main`** via
[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml), and a
failing systemd unit causes `switch-to-configuration`
to exit non-zero and `deploy-rs` to roll back the entire host deployment.

Follow this phased merge order:

1. **PR 1 — Code, modules, tests, and Terranix (disabled on `teeny`)**:
   - Adds the WhoIs JWT package, `nixos-modules/openbao/` (with its VM test),
     `terranix/aws-openbao-kms.nix`, `terranix/openbao.nix`, `docs/openbao.md`,
     and explicit Terranix evaluation in `nix-eval.yml`.
   - `my.openbao.server.enable` and `my.openbao.agent.enable` stay `false` on
     every host.
   - Expected CI behavior on PR 1:
     - `nix-eval.yml` evaluates all flake outputs, Darwin configs, and
       Terranix `config.drvPath` derivations (auto-discovered via
       `terranixConfig`).
     - `nix-github-actions.yml` automatically picks up new checks registered
       under `checks.x86_64-linux` (Go package tests and the `openbao` NixOS VM
       test).
     - `dix.yml` reports no unintended closure change on `teeny`.
     - `tofu-plan.yml` triggers because `paths:` includes `terranix/**`,
       `nixos-modules/**`, and `flake.nix`; it only plans `cloudflare` and
       should show no unintended route/tunnel diff (the Neovim web demo script
       may show an in-place update because it embeds Git history).
     - Merging PR 1 triggers `deploy.yml` (safe no-op on `teeny` unless
       skipped by the Jellyfin playback guard) and queues `tofu-apply.yml` at
       the `cloudflare-apply` required-reviewer gate.
2. **Operator bootstrap (between PR 1 and PR 2)**:
   - Apply `terranix/aws-openbao-kms.nix` via GitHub Actions (`aws-plan` /
     `aws-apply`, after running `nix run .#aws-state.apply` once to create the
     AWS OIDC roles) and store the least-privilege IAM credentials in
     `/var/lib/openbao-bootstrap/aws-credentials` on `teeny` (steps 1–2 below).
3. **PR 2 — Enable OpenBao server on `teeny`**:
   - Import the bootstrap secret module and enable `my.openbao.server` (plus
     `tailscaleServe`, `whoisJwt`, and `tsidp`) in `nixos-hosts/teeny/default.nix`.
   - Merging auto-deploys `teeny`; OpenBao starts uninitialized and ready for
     `bao operator init`.
4. **Operator initialization & configuration**:
   - Initialize OpenBao, save recovery keys and the initial root token in
     1Password, apply `terranix/openbao.nix`, and revoke the initial root token
     (steps 4–5 below).
5. **PR 3+ — Migrate secret consumers and CI**:
   - Enable `my.openbao.agent` incrementally per secret group (keep
     `openbao-agent.service` non-blocking so a transient seal/network issue
     never rolls back a deploy).
   - Migrate GitHub Actions workflows to Tailscale OIDC + OpenBao
     `auth/jwt-github` (see [Future CI migration](#future-ci-migration)).

All five Terranix stacks store their state in the shared S3 bucket
(`aws-state/terraform.tfstate`, `openbao/terraform.tfstate`,
`cloudflare/terraform.tfstate`, `openbao-kms/terraform.tfstate`, and
`waybook-location/terraform.tfstate`). `aws-openbao-kms` (and
`aws-waybook-location`) run in GitHub Actions via the `aws-plan`
(`NixConfigAwsTofuPlan`) and `aws-apply` (`NixConfigAwsTofuApply`)
environments. Only `aws-state` (which owns the bucket and OIDC roles; no CI role
can read or write `aws-state/terraform.tfstate`) and `openbao` (which is
unreachable on the tailnet until after PR 2 and `bao operator init`; no CI role
can read or write `openbao/terraform.tfstate`) remain **operator-applied**.

## First-time bootstrap

### 1. Provision `aws-state` OIDC roles and apply `terranix/aws-openbao-kms.nix`

First, apply `aws-state` with AWS administrator credentials (following
[Terranix](../terranix/README.md)) so `NixConfigAwsTofuPlan` and
`NixConfigAwsTofuApply` exist. Its state is stored at
`aws-state/terraform.tfstate` in the already-bootstrapped S3 bucket (no CI role
has access; if migrating from a prior local
`.terranix/aws-state/terraform.tfstate`, run
`nix run .#aws-state.init -- -migrate-state -force-copy -reconfigure -input=false`
first; on a brand-new day-0 AWS account, temporarily comment out `backend.s3`
in `terranix/aws-state.nix`, apply, restore it, and migrate with
`-migrate-state`):

```console
aws login --profile <admin>
eval $(aws configure export-credentials --format env --profile <admin>)
unset AWS_PROFILE

nix run .#aws-state.apply -- -input=false
```

Copy the `aws_tofu_plan_role_arn` and `aws_tofu_apply_role_arn` outputs into
the `AWS_TOFU_ROLE_ARN` variable on the GitHub `aws-plan` (**required reviewer**
for `SEC-04`, allowing PR branches) and `aws-apply` (required reviewer, `main`
branch policy) environments.

Then let GitHub Actions plan and apply `aws-openbao-kms` (via
[`.github/workflows/tofu-aws-plan.yml`](../.github/workflows/tofu-aws-plan.yml)
and
[`.github/workflows/tofu-aws-apply.yml`](../.github/workflows/tofu-aws-apply.yml);
or dispatch `OpenTofu apply (AWS)` with `stack: aws-openbao-kms`).

For break-glass local execution (or to read outputs), use AWS credentials with
access to the shared S3 state bucket (`openbao-kms/terraform.tfstate`):

```console
nix run .#aws-openbao-kms.init -- -input=false
nix run .#aws-openbao-kms.plan -- -input=false -lock=false
```

If you previously applied `aws-openbao-kms` with local state, migrate it into
the shared S3 bucket before running the CI workflow:

```console
nix run .#aws-openbao-kms.init -- -migrate-state -force-copy -reconfigure -input=false
nix run .#aws-openbao-kms.plan -- -lock=false -no-color
```

Record the `kms_key_id`, `kms_key_arn`, `kms_key_alias`
(`alias/openbao-teeny-unseal`), `iam_user_name` (`openbao-teeny-unseal`),
`region`, and sensitive `openbao_aws_access_key_id` /
`openbao_aws_secret_access_key` outputs.

The IAM user is capped by the `NixConfigOpenBaoUnsealBoundary` Permissions
Boundary (managed by `aws-state.nix`, `SEC-03`) and scoped solely to
`kms:Encrypt`, `kms:Decrypt`, and `kms:DescribeKey` on the single unseal key
ARN (tagged `ManagedBy = "nix-config"` for `SEC-08`).

`aws_iam_access_key.openbao_unseal` is managed by OpenTofu so the full KMS +
IAM user + access key lifecycle lives in Terranix. Because the secret key is
stored in the shared S3 state bucket (`openbao-kms/terraform.tfstate`), **the
`aws-plan` GitHub environment must configure a required reviewer (`SEC-04`)**
so unreviewed PR code can never assume `NixConfigAwsTofuPlan` or read state.
Read the generated credentials via `tofu output -raw` directly into
`/var/lib/openbao-bootstrap/aws-credentials` on `teeny` and 1Password (never
print them in logs or commit plaintext):

```console
nix develop .#aws-openbao-kms
init
tofu output -raw openbao_aws_access_key_id
tofu output -raw openbao_aws_secret_access_key
```

### 2. Provision bootstrap files under `/var/lib/openbao-bootstrap/` on `teeny`

Place the root-only runtime files directly on `teeny` under
`/var/lib/openbao-bootstrap/` (directory mode `0700`, files mode `0600`) and
reference them as quoted string paths (never bare Nix path literals, so Nix
never copies them into `/nix/store`):

- `/var/lib/openbao-bootstrap/aws-credentials` — AWS shared credentials INI
  (`seal.awskms.sharedCredentialsFile`, loaded via systemd `LoadCredential`):

  ```ini
  [default]
  aws_access_key_id = AKIA...
  aws_secret_access_key = ...
  ```

- `/var/lib/openbao-bootstrap/ts-whois-jwt-authkey` — raw Tailscale auth key
  (`whoisJwt.authKeyFile`, loaded via systemd `LoadCredential`).
- `/var/lib/openbao-bootstrap/tsidp-env` — systemd `EnvironmentFile` containing
  `TS_AUTHKEY=...` (note: `tsnet` reads `TS_AUTHKEY`, **not** `TS_AUTH_KEY` as
  shown in nixpkgs' upstream `services.tsidp.environmentFile` example).

### 3. Enable and deploy `my.openbao.server` on `teeny`

In a follow-up PR, configure `my.openbao.server` in
[`nixos-hosts/teeny/default.nix`](../nixos-hosts/teeny/default.nix) with:

- `seal.type = "awskms"`, `region`, `kmsKeyId`, and `sharedCredentialsFile`
  (`LoadCredential` + `AWS_SHARED_CREDENTIALS_FILE`; preferred over deprecated
  `credentialsEnvironmentFile`) pointing at
  `/var/lib/openbao-bootstrap/aws-credentials`.
- `auditLog.enable = true` (default) to configure the declarative file audit
  device at `/var/log/openbao/audit.log`.
- `tailscaleServe.enable = true`.
- `whoisJwt.enable = true` (defaults to `packages/ts-whois-jwt` via `self`;
  `-jwks-listen` default `127.0.0.1:8205`, `-default-audience` default
  `openbao`, `-ttl` default `60s`, `-issuer` auto-derived from `tsnet`
  `Self.DNSName` or pinned via `TS_WHOIS_JWT_ISSUER`, and optional
  `-ts-authkey-file`).
- `tsidp.enable = true` (for human OIDC login; if supplying
  `tsidp.environmentFile`, set `TS_AUTHKEY=...`, not `TS_AUTH_KEY`).

Verify the PR checks (`nix-eval`, `nix-github-actions`, and `dix` closure diff
for `teeny`), merge to `main`, and wait for `deploy.yml` to finish. Confirm the
services are active on `teeny`:

```sh
systemctl status openbao.service
systemctl status tailscaled.service
journalctl -u openbao --since today
```

An uninitialized server responds with `Initialized: false` and remains active
in systemd (it will not roll back the deploy).

### 4. Initialize OpenBao and save recovery keys

Run initialization **once** on `teeny` (or over Tailscale against the OpenBao
URL):

```sh
export BAO_ADDR="http://127.0.0.1:8200"
bao operator init -recovery-shares=5 -recovery-threshold=3
```

Because `seal "awskms"` is configured, OpenBao generates **recovery keys** (used
for root-token generation and seal migration), not Shamir unseal keys.

1. Immediately save all recovery key shares and the initial root token in
   **1Password** (never in Git, shell logs, or agent threads).
2. Confirm auto-unseal status:

```sh
bao status
```

`Initialized` and `Unsealed` (i.e. `Sealed: false`) should both report ready,
and `Seal Type` should be `awskms`.

### 5. Apply `terranix/openbao.nix`

From a machine on the tailnet, the `openbao` flake wrapper provides a
1-command local operator workflow:

- Defaults `BAO_ADDR` and `VAULT_ADDR` to `https://teeny.tailfba7c.ts.net`.
- Reuses `BAO_TOKEN` / an active `bao` token, or launches
  `bao login -method=oidc role=operator` automatically when run interactively.
- Fetches `TF_VAR_tsidp_client_secret` automatically from
  `kv/operators/tsidp` (field `client-secret`) when unset.

Seed `kv/operators/tsidp` once after bootstrapping `tsidp` so you never have
to paste the client secret again:

```console
bao kv put kv/operators/tsidp client-secret=@<file>
```

Then run plan/apply directly without manually exporting `VAULT_*` or
`TF_VAR_tsidp_client_secret`:

```console
nix run .#openbao.plan
nix run .#openbao.apply
```

The `hashicorp/vault` provider (`~> 4.6`) does **not** read `BAO_ADDR` /
`BAO_TOKEN` directly; the wrapper handles translating them and fetching
`TF_VAR_tsidp_client_secret` (explicit `VAULT_*` and
`TF_VAR_tsidp_client_secret` env vars still take precedence for bootstrap or
break-glass runs).

Key defaults in `terranix/openbao.nix`:

- **Hosts (`openbaoHosts`)**: auto-discovered from every NixOS host with
  `my.openbao.agent.enable = true` (tag from `my.openbao.agent.tailscaleTag`,
  defaulting to the first entry of `my.tailscale.tags`; shared groups derived
  from `my.openbao.agent.secrets.*.secretPath` under `shared/<group>/...`).
  Override or add non-agent hosts via `openbaoSettings.extraHosts`.
  Inspect the current inventory with `nix eval --json .#openbaoHosts`.
- **Agent defaults**: `nixos-modules/shared.nix` sets `lib.mkDefault` values
  for `my.openbao.agent.address` and `my.openbao.agent.auth.jwt.tokenUrl` so
  hosts only need to enable the agent, set their `tailscaleTag` (if not set
  via `my.tailscale.tags`), and declare `secrets`.
- **State**: shared S3 remote state by default (`useRemoteState = true`,
  `stateKey = stateSettings.openbaoKey`, i.e. `openbao/terraform.tfstate` in
  `stateSettings.bucket`, with `encrypt = true` and `use_lockfile = true`).
  None of the CI roles (`NixConfigTofu*`, `NixConfigAwsTofu*`) grant access to
  `openbao/terraform.tfstate`, so operators need AWS credentials with access to
  that key. Set `openbaoSettings.useRemoteState = false` only if local state is
  explicitly needed.
- **Tailscale JWT backend (`auth/jwt`)**: defaults to
  `jwks_url = "http://127.0.0.1:8205/.well-known/jwks.json"`,
  `jwt_supported_algs = [ "ES256" ]` (matching `ts-whois-jwt`), and
  `bound_audiences = [ "openbao" ]`. Set `openbaoSettings.whoisJwtIssuer` to
  match `ts-whois-jwt`'s issuer (`https://ts-whois-jwt.<tailnet>.ts.net`), and
  set `openbaoSettings.tailnetSuffix` to `<tailnet>.ts.net` so host JWT roles
  bind `tailscale_node_name` + `tailscale_tags` accurately (optionally pin
  `hostNodeIds` as well).
- **Agent isolation (`SEC-01`)**: `openbaoSettings.agentIdentities` defaults to
  `{}`; no agent JWT roles are created until agents have dedicated `tsnet`
  nodes and `tag:agent-*` ACL tags.
- **Audit device**: `enableApiAudit = false` because OpenBao 2.5/2.6 disables
  API-based audit creation by default; configure `audit "file"` declaratively in
  `my.openbao.server`'s HCL.
- **Human OIDC (`tsidp`)**: enabled when `openbaoSettings.tsidpUrl != null`;
  requires non-empty `openbaoSettings.operatorUsers` (enforced at eval time)
  and the client secret via `TF_VAR_tsidp_client_secret` (auto-fetched from
  `kv/operators/tsidp` by the wrapper).

For the initial bootstrap run (before `auth/oidc` and `kv/operators/tsidp`
exist), supply the initial root token and client secret explicitly:

```console
export VAULT_ADDR="https://teeny.<tailnet>.ts.net"
export VAULT_TOKEN="<initial-root-token-from-1password>"
export TF_VAR_tsidp_client_secret="<client-secret>"

nix run .#openbao.init -- -input=false
nix run .#openbao.plan -- -input=false
nix run .#openbao.apply -- -input=false
```

Record the stack outputs (`kv_mount_path`, `tailscale_jwt_path`,
`github_jwt_path`, `host_roles`, `agent_roles`, `ci_roles`, `tsidp_enabled`,
`remote_state_enabled`). State is stored at `openbao/terraform.tfstate` in the
shared S3 bucket by default (only back up `.terranix/openbao/terraform.tfstate`
if `useRemoteState = false`).

After verifying `auth/jwt`, `auth/jwt-github`, `auth/oidc`, `kv/`, and the
policies:

1. Verify human operator login works via `bao login -method=oidc`.
2. **Revoke the initial root token**:

```sh
bao token revoke -self
unset VAULT_TOKEN BAO_TOKEN
```

### 6. Manage secret groups and agents

1. Write values into the matching `kv/` path using `bao kv put` (from an
   interactive operator shell; avoid passing secrets on shared command lines or
   logging them).
2. Enable `my.openbao.agent` on the target host and declare the secret/template
   mappings under `my.openbao.agent.secrets` (using `secretPath` and computed
   read-only `path`) / `my.openbao.agent.templates`.
3. Deploy and verify the rendered file path, ownership, mode, and consuming
   service health.

## Recovery and rotation

### AWS KMS outage or unreachable network

- **While OpenBao stays running**: normal operations continue with the in-memory
  barrier key. Do not restart `openbao.service` during an AWS outage.
- **After a restart during an outage**: OpenBao remains sealed until KMS is
  reachable again; retry once connectivity returns (`systemctl restart openbao`
  or wait for automatic unseal attempts).
- **Permanent loss of KMS access (seal migration)**:
  1. Provision a replacement KMS key (or temporary Shamir configuration).
  2. Update the `seal` stanza in `openbao.nix` / NixOS config and restart with
     `bao operator unseal -migrate` using the threshold of **recovery keys**
     from 1Password.
  3. Record the new key metadata in `terranix/aws-openbao-kms.nix` and rotate
     credentials.

### Raft backups

Automated encrypted Raft snapshots run nightly on `teeny` via
`my.openbao.server.backup` (`openbao-backup.timer`, default `03:30` with up to
`15m` randomized delay) into `b2:swillis-media-backups:openbao` using restic
(retaining 14 daily, 4 weekly, and 6 monthly snapshots):

- **Least-privilege identity**: `openbao-backup.service` authenticates with the
  `openbao-snapshot` JWT role (`terranix/openbao.nix`), whose
  `openbao-snapshot` policy grants only `read` on `sys/storage/raft/snapshot`
  (zero KV access, `token_ttl = 300`, `token_explicit_max_ttl = 600`).
- **Short token lifetime & cleanup**: The client token is revoked immediately
  after `bao operator raft snapshot save` (and guarded by an `EXIT` trap), and
  `/run/openbao-backup/openbao.snap` plus temporary login files are deleted on
  exit.
- **Disaster-recovery restore**:
  1. Restore the latest encrypted snapshot to a `0700` staging directory using
     the Backblaze B2 credentials and restic password from 1Password (or
     `/run/openbao-secrets/media-backup/*`):

     ```sh
     export RESTIC_REPOSITORY="b2:swillis-media-backups:openbao"
     restic snapshots --host teeny --tag openbao-raft
     mkdir -m 0700 /tmp/openbao-restore
     restic restore latest --host teeny --tag openbao-raft --target /tmp/openbao-restore
     ```

  2. Verify the archive (`gzip -t /tmp/openbao-restore/run/openbao-backup/openbao.snap`)
     and restore into a running, unsealed OpenBao server (keep at least one
     offline copy of the AWS KMS recovery key quorum in 1Password for seal
     migration if the KMS key itself is lost):

     ```sh
     bao operator raft snapshot restore /tmp/openbao-restore/run/openbao-backup/openbao.snap
     rm -rf /tmp/openbao-restore
     ```

### Generating a temporary root token

Avoid keeping a long-lived root token. When emergency recovery requires one:

```sh
bao operator generate-root -init
# Supply the threshold of recovery key shares from 1Password, decode, run the
# recovery action, then immediately revoke:
bao token revoke -self
```

### Credential rotation

- **KMS IAM access key**: Create a second key for `openbao-teeny-unseal`, update
  `/var/lib/openbao-bootstrap/aws-credentials` on `teeny`, verify
  `systemctl restart openbao && bao status`, then deactivate and delete the old
  IAM access key.
- **`ts-whois-jwt` signing key**: Send `SIGHUP` to `ts-whois-jwt` to rotate
  the ES256 key (`<state-dir>/signing-key.pem`, mode `0600`) cleanly; the
  service keeps the previous public JWK in `previous-jwks.json` and
  `/.well-known/jwks.json` for `max(2*ttl, 5m)` so in-flight 60s JWTs continue
  verifying while OpenBao refreshes JWKS.
- **AWS KMS key material**: Automatic annual rotation is enabled on the
  symmetric KMS key (`enable_key_rotation = true`); OpenBao re-wraps DEKs
  transparently without downtime.
- **Workload / service secrets**: Write the new version to `kv/` with
  `bao kv put`; `bao agent` polls for updates, re-renders the target file, and
  triggers configured `reloadUnits` / `restartUnits`.
- **AWS secrets broker key (`openbao-aws-broker`)**: Rotate in place at any
  time with `bao write -f aws/config/rotate-root` (OpenBao creates a new IAM
  access key on `openbao-aws-broker`, stores it encrypted in Raft, and deletes
  the previous key in AWS).

## AWS secrets engine (`openbao-plugin-secrets-aws`)

OpenBao on `teeny` loads `pkgs.openbaoPlugins.secrets-aws` (from `unstable` via
`my.openbao.server.plugins`) using NixOS `BindReadOnlyPaths` into
`/run/openbao/plugins` with a build-time SHA-256 declarative plugin config.
This keeps `teeny` on OpenBao `2.6.x` (preserving built-in `awskms`
auto-unseal) while brokering short-lived AWS STS credentials (`assumed_role`,
15m default / 1h max TTL) behind `tsidp` OIDC:

| OpenBao role             | AWS IAM role           | Scope                                                                                                                                          |
| ------------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `aws/sts/tofu-state`     | `OpenBaoOperatorState` | Read/write S3 state + `.tflock` for `openbao`, `cloudflare`, `tailscale`, `openbao-kms`, `waybook`, `waybook-location` (excludes `aws-state`). |
| `aws/sts/operator-admin` | `OpenBaoOperatorAdmin` | Operator `AdministratorAccess` for `aws-state`, `aws-waybook-location`, and break-glass `aws` CLI (replaces `aws login` as `:root`).           |

Only the human `operator-admin` policy (`tsidp` OIDC) has access to `aws/*`.
Host, agent, CI, and snapshot policies receive zero access to `aws/*` unless
explicitly granted a dedicated narrow role.

### One-time AWS broker bootstrap

1. **Deploy `teeny` and restart OpenBao** (`services.openbao` sets
   `restartIfChanged = false` so deploys never disrupt active clients):

   ```sh
   ssh teeny 'sudo systemctl restart openbao && bao status && bao plugin list secret'
   ```

   Confirm `aws` (`v0.3.3`) appears in `bao plugin list secret`.

2. **Apply `aws-state`** (one last time with ambient AWS admin credentials) to
   create the permissions-bounded `openbao-aws-broker` IAM user and the
   `OpenBaoOperatorState` / `OpenBaoOperatorAdmin` roles:

   ```console
   nix run .#aws-state.apply
   ```

3. **Apply `openbao`** to mount `aws/` and declare `tofu-state` and
   `operator-admin`:

   ```console
   nix run .#openbao.apply
   ```

4. **Create a temporary bootstrap key, configure `aws/config/root`, and
   immediately rotate it** so the bootstrap key is deleted in AWS and no secret
   key ever lands in OpenTofu state or shell history:

   ```sh
   export BAO_ADDR="https://teeny.tailfba7c.ts.net"
   bao login -method=oidc role=operator

   key_json="$(aws iam create-access-key --user-name openbao-aws-broker --output json)"
   bao write aws/config/root \
     access_key="$(printf '%s\n' "$key_json" | jq -er '.AccessKey.AccessKeyId')" \
     secret_key="$(printf '%s\n' "$key_json" | jq -er '.AccessKey.SecretAccessKey')" \
     region="ap-southeast-2"
   unset key_json

   # Wait briefly for IAM eventual consistency, then rotate so OpenBao owns the sole key:
   sleep 10
   bao write -f aws/config/rotate-root
   ```

5. **Verify STS issuance and client profiles:**

   ```sh
   bao read aws/sts/tofu-state
   aws sts get-caller-identity                    # default profile -> OpenBaoOperatorState
   aws --profile openbao-admin sts get-caller-identity
   ```

### Local client and Terranix integration

- **AWS CLI (`home-modules/aws-openbao.nix`, enabled for `sam` only):**
  Installs `aws-openbao-creds` and configures `~/.aws/config` with `[default]`
  and `[profile openbao-state]` bound to `aws/sts/tofu-state`, plus
  `[profile openbao-admin]` bound to `aws/sts/operator-admin`.
- **Terranix wrappers (`flake.nix`):** When no ambient `AWS_ACCESS_KEY_ID`,
  `AWS_PROFILE`, or `AWS_WEB_IDENTITY_TOKEN_FILE` is set, local runs of
  `openbao`, `cloudflare`, and `tailscale` automatically mint STS credentials
  from `aws/sts/tofu-state`, and `aws-state` / `aws-openbao-kms` mint from
  `aws/sts/operator-admin`. GitHub Actions OIDC and explicit break-glass env
  vars always take precedence.

## Zero-secret CI integration

GitHub Actions workflows authenticate exclusively via Tailscale OIDC and
OpenBao `auth/jwt-github` using the reusable helper script
[`.github/scripts/openbao-secret.sh`](../.github/scripts/openbao-secret.sh)
(zero static GitHub secrets). Each workflow joins the tailnet with its scoped
Tailscale federated identity, exchanges a GitHub OIDC JWT (`aud = openbao`)
for a short-lived OpenBao token, masks and returns one KV v2 field, and
immediately revokes the OpenBao token via `EXIT` trap:

| Workflow                                                                        | GitHub environment | Tailscale tag   | OpenBao role       | KV v2 path & field                                     |
| ------------------------------------------------------------------------------- | ------------------ | --------------- | ------------------ | ------------------------------------------------------ |
| [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)               | `production`       | `tag:ci-deploy` | `production`       | `kv/data/ci/production/cachix` (`auth-token`)          |
| [`.github/workflows/nvim-web-demo.yml`](../.github/workflows/nvim-web-demo.yml) | `ci`               | `tag:ci-build`  | `ci`               | `kv/data/ci/ci/cachix` (`auth-token`)                  |
| [`.github/workflows/tofu-plan.yml`](../.github/workflows/tofu-plan.yml)         | `cloudflare-plan`  | `tag:ci-tofu`   | `cloudflare-plan`  | `kv/data/ci/cloudflare-plan/cloudflare` (`api-token`)  |
| [`.github/workflows/tofu-apply.yml`](../.github/workflows/tofu-apply.yml)       | `cloudflare-apply` | `tag:ci-tofu`   | `cloudflare-apply` | `kv/data/ci/cloudflare-apply/cloudflare` (`api-token`) |

- **Ordering invariant**: In every workflow, `tailscale/github-action` runs
  (pinging `teeny`) **before** `.github/scripts/openbao-secret.sh`, because
  OpenBao is tailnet-only. In `deploy.yml`, a separate `tailscale ping` step
  checks `matrix.name` reachability after the closure build so sleeping hosts
  (e.g. `personal-desktop`) are still skipped cleanly.
- **Role pinning**: `production` and `cloudflare-apply` pin
  `ref = "refs/heads/main"` and `job_workflow_ref`; `ci` (`policyName =
"ci-build"`) and `cloudflare-plan` allow pull request branches.
- **Seed before cutting over**: populate the four KV paths above via
  `bao kv put`, configure `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE` in the
  `ci`, `cloudflare-plan`, and `cloudflare-apply` GitHub environments (see
  [docs/tailscale.md](tailscale.md)), and verify green CI runs before deleting
  the legacy `CACHIX_AUTH_TOKEN` and `CLOUDFLARE_API_TOKEN` GitHub secrets.
