# Terranix and Cloudflare infrastructure

This directory contains the Terranix modules that render the repository's
infrastructure as Terraform JSON for OpenTofu. They do not deploy NixOS hosts
or provision the Cloudflare API token.

The flake registers Terranix configurations in [`flake.nix`](../flake.nix),
including:

- `terranix.terranixConfigurations.cloudflare` imports
  [`cloudflare.nix`](cloudflare.nix) and renders the Cloudflare tunnels, tunnel
  ingress configs, DNS records, zone TLS/HTTPS settings, and static-assets
  Workers scripts (`run-planner` and `nvim-web-demo`). Its state lives in a
  shared S3 bucket.
- `terranix.terranixConfigurations.aws-state` imports
  [`aws-state.nix`](aws-state.nix) and renders the S3 state bucket and the
  GitHub OIDC roles that CI assumes (`NixConfigTofuPlan`, `NixConfigTofuApply`,
  `NixConfigAwsTofuPlan`, `NixConfigAwsTofuApply`,
  `NixConfigTailscaleTofuPlan`, and `NixConfigTailscaleTofuApply`). Its own
  state lives in that bucket (`aws-state/terraform.tfstate`) with no CI role
  access, and it is applied by an operator with AWS admin credentials.
- `terranix.terranixConfigurations.aws-openbao-kms` imports
  [`aws-openbao-kms.nix`](aws-openbao-kms.nix). Its state lives in the shared
  S3 bucket (`openbao-kms/terraform.tfstate`), and CI plans/applies it via the
  `aws-plan` and `aws-apply` GitHub environments.
- `terranix.terranixConfigurations.openbao` imports
  [`openbao.nix`](openbao.nix) for OpenBao's declarative auth/policy
  configuration, consuming the auto-discovered `openbaoHosts` flake output. Its
  wrapper defaults `BAO_ADDR`/`VAULT_ADDR`, launches interactive OIDC login
  when no token is active, and auto-fetches `TF_VAR_tsidp_client_secret` from
  `kv/operators/tsidp` (field `client-secret`). State lives in the shared S3
  bucket (`openbao/terraform.tfstate`) by default with no CI role access
  (operator-applied). See the [OpenBao runbook](../docs/openbao.md).
- `terranix.terranixConfigurations.tailscale` imports
  [`tailscale.nix`](tailscale.nix) for the declarative Tailscale ACL policy
  (`grants`, `ssh`, `tests`, `sshTests`), MagicDNS preference, tailnet
  settings, and optional GitHub OIDC federated identities. Its state lives at
  `tailscale/terraform.tfstate` in the shared S3 bucket, and CI plans/applies
  it via the `tailscale-plan` and `tailscale-apply` GitHub environments using
  zero static secrets. See the [Tailscale runbook](../docs/tailscale.md).

All configurations receive the same non-secret `stateSettings` attrset through
`extraArgs`: the AWS account and region, the state bucket name and per-stack
keys (`awsStateKey`, `cloudflareKey`, `openbaoKmsKey`, `openbaoKey`,
`tailscaleKey`, plus legacy `waybookKey` and `waybookLocationKey` retained for
[`aws-state.nix`](aws-state.nix)), Tangled Spindle OIDC settings
(`spindleOidcUrl`, `waybookRepoDid`), the GitHub repository, and the
environment names (`cloudflare-plan`, `cloudflare-apply`, `aws-plan`,
`aws-apply`, `tailscale-plan`, `tailscale-apply`). The Cloudflare account and
zone identifiers are configuration values as well, not secrets; the values
intentionally are not repeated here.

## Discover the generated interface

The Terranix flake module exports a package and development shell for each
Terranix configuration. Discover the names for the current system instead of
assuming that a host or package inventory is unchanged:

```console
nix flake show

system="$(nix eval --raw --impure --expr 'builtins.currentSystem')"
nix eval --json ".#packages.${system}" --apply builtins.attrNames
nix eval --json ".#devShells.${system}" --apply builtins.attrNames
```

For this repository, the Terranix names shown by those commands are
`cloudflare`, `aws-state`, `aws-openbao-kms`, `openbao`, and `tailscale`. Each
is exposed as:

- `packages.<system>.<name>`: the default **apply** script, with `init`,
  `plan`, `apply`, and `destroy` scripts available as package passthru
  attributes.
- `devShells.<system>.<name>`: a shell containing those scripts and the
  wrapped OpenTofu executable.

There is no `apps.<system>.<name>` output. The regular `apps` output is
separate; the package passthru is why the following `nix run` forms work:

```console
nix run .#cloudflare              # init, then apply
nix run .#cloudflare.init         # init
nix run .#cloudflare.plan         # init, then plan
nix run .#cloudflare.apply        # init, then apply
nix run .#cloudflare.destroy      # init, then destroy; destructive

nix run .#aws-state.init
nix run .#aws-state.plan
nix run .#aws-state.apply         # apply with AWS admin credentials; see below
```

The `cloudflare` commands build the Neovim web demo, which packs this
repository's git history. Extract the history first and add `--impure`:

```sh
export NVIM_WEB_DEMO_REPO_HISTORY=$(packages/neovim/web-demo/scripts/repo-history.sh "$(mktemp -d)/history")
nix run --impure .#cloudflare.plan
```

The generated scripts have fixed commands. They are useful for the normal
workflow, but they do not turn an arbitrary OpenTofu argument into a reviewed
plan. For direct OpenTofu invocations, enter the matching shell:

```console
export BAO_ADDR="https://teeny.tailfba7c.ts.net"
bao login -method=oidc
nix develop .#cloudflare
init
plan
apply
```

The wrapper reads `CLOUDFLARE_API_TOKEN` from the environment or fetches it from
OpenBao (`kv/ci/cloudflare-plan/cloudflare`) when an OpenBao session is active.
Follow the [OpenBao guide](../docs/openbao.md) for authentication. Do not print
tokens or credentials.

Re-enter the generated shell after changing the Terranix configuration. The
upstream Terranix flake module documents that the invocation scripts in an
already-created shell continue to target the older generated configuration.

To inspect which NixOS hosts and ingress route names currently feed this
configuration, evaluate the non-secret `cloudflareHosts` output:

```console
nix eval --json .#cloudflareHosts \
  --apply 'builtins.mapAttrs (_: host: builtins.attrNames host.routes)'
```

`cloudflareHosts` is an output of [`flake-module.nix`](../flake-module.nix),
not a manually maintained list. It filters the generated NixOS configurations
to those with `my.cloudflared.enable = true`. For every selected host it maps
the configured `my.ingress.routes` and adds the route attribute name as
`internalHost`.

Similarly, `openbaoHosts` auto-discovers every NixOS host with
`my.openbao.agent.enable = true`, exporting its `tag` (from
`my.openbao.agent.tailscaleTag`, defaulting to the first entry of
`my.tailscale.tags`) and `sharedGroups` (sorted unique `<group>` components
extracted from `my.openbao.agent.secrets.*.secretPath` entries under
`shared/<group>/...`). Inspect it with:

```console
nix eval --json .#openbaoHosts
```

## Working directory and state

The flake sets each configuration's workdir: `.terranix/cloudflare` for the
Cloudflare stack and `.terranix/aws-state` for the AWS bootstrap stack. The
Terranix wrapper and scripts implement the following sequence:

1. Create the workdir if it does not exist.
2. Change into that workdir.
3. Run the credential prefix described below.
4. Invoke OpenTofu.

Each generated script also symlinks the immutable Terranix JSON result to
`<workdir>/config.tf.json` before invoking the wrapper. Both workdirs are
ignored by Git.

All five Terranix stacks declare the same S3 backend, so every state object
lives in the versioned, encrypted, public-access-blocked bucket created by
`aws-state`, with native S3 lockfiles (`use_lockfile = true`; no DynamoDB
table):

| Stack             | S3 state key                    | Who has IAM access                                                      |
| ----------------- | ------------------------------- | ----------------------------------------------------------------------- |
| `aws-state`       | `aws-state/terraform.tfstate`   | Operator AWS admin credentials only (no CI role access)                 |
| `openbao`         | `openbao/terraform.tfstate`     | Operator AWS credentials only (no CI role access)                       |
| `tailscale`       | `tailscale/terraform.tfstate`   | `NixConfigTailscaleTofuPlan` / `NixConfigTailscaleTofuApply` / operator |
| `cloudflare`      | `cloudflare/terraform.tfstate`  | `NixConfigTofuPlan` / `NixConfigTofuApply` and operator                 |
| `aws-openbao-kms` | `openbao-kms/terraform.tfstate` | `NixConfigAwsTofuPlan` / `NixConfigAwsTofuApply` / operator             |

AWS credentials come from the ambient environment in CI (GitHub OIDC), and
locally either from ambient AWS credentials/profiles or automatically from
OpenBao's AWS secrets engine (`aws/sts/tofu-state` for `openbao`, `cloudflare`,
and `tailscale`; `aws/sts/operator-admin` for `aws-state` and
`aws-openbao-kms` — see the [OpenBao runbook](../docs/openbao.md#aws-secrets-engine-openbao-plugin-secrets-aws)).
None of the CI roles (`NixConfigTofu*`, `NixConfigAwsTofu*`,
`NixConfigTailscaleTofu*`) grant access to `aws-state/terraform.tfstate` or
`openbao/terraform.tfstate`, and each stack's roles can read only its own state
key(s).

The `cloudflare` state no longer stores `cloudflared` tunnel connector tokens
(the token data source and output were removed so plans stay read-only and
connector tokens never land in S3 state). The `aws-openbao-kms` state still
records the `aws_iam_access_key.openbao_unseal` IAM access key secret, so that
state object is itself infrastructure-sensitive material. A `sensitive` output
still may be present in state. Keeping
`aws_iam_access_key.openbao_unseal` in Terranix keeps the entire KMS, IAM user,
and access key lifecycle declarative (operators read the keys via
`tofu output -raw openbao_aws_access_key_id` and
`tofu output -raw openbao_aws_secret_access_key` into
`/var/lib/openbao-bootstrap/aws-credentials` on `teeny` for `LoadCredential` /
`AWS_SHARED_CREDENTIALS_FILE`).
To mitigate `SEC-04`, the `aws-plan` GitHub environment **must configure a
required reviewer** so unreviewed PR head code can never assume
`NixConfigAwsTofuPlan` or read those S3 state objects.

## Remote state and CI

Six workflows drive these configurations against the shared S3 state bucket
(two for Cloudflare, two for AWS, and two for Tailscale):

| Workflow                                                           | Trigger                                                                                 | Command and role                                                                                                                                                                                                            |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Plan](../.github/workflows/tofu-plan.yml)                         | Pull request touching Cloudflare Terranix, host, module or flake                        | `nix run --impure .#cloudflare.init -- -input=false` then `nix run --impure .#cloudflare.plan -- -input=false -lock=false`, assuming `NixConfigTofuPlan` through the `cloudflare-plan` environment.                         |
| [Apply](../.github/workflows/tofu-apply.yml)                       | Push to main, or a manual dispatch                                                      | `nix run --impure .#cloudflare.init -- -input=false` then `nix run --impure .#cloudflare.apply -- -input=false -auto-approve -no-color`, assuming `NixConfigTofuApply` through the `cloudflare-apply` environment.          |
| [Plan (AWS)](../.github/workflows/tofu-aws-plan.yml)               | Pull request touching `terranix/aws-openbao-kms.nix` or flake files                     | Matrix over `aws-openbao-kms`: `init` then `plan -input=false -lock=false -no-color`, assuming `NixConfigAwsTofuPlan` through the `aws-plan` environment.                                                                   |
| [Apply (AWS)](../.github/workflows/tofu-aws-apply.yml)             | Push to main touching `terranix/aws-openbao-kms.nix` or flake files, or manual dispatch | `init` then `apply -input=false -auto-approve -no-color` for `aws-openbao-kms`, assuming `NixConfigAwsTofuApply` through the `aws-apply` environment.                                                                       |
| [Plan (Tailscale)](../.github/workflows/tofu-tailscale-plan.yml)   | Pull request touching `terranix/tailscale.nix` or flake files                           | `nix run .#tailscale.init -- -input=false -no-color` then `nix run .#tailscale.plan -- -input=false -lock=false -no-color`, assuming `NixConfigTailscaleTofuPlan` via `tailscale-plan` with GitHub OIDC for Tailscale.      |
| [Apply (Tailscale)](../.github/workflows/tofu-tailscale-apply.yml) | Push to main touching `terranix/tailscale.nix` or flake files, or manual dispatch       | `nix run .#tailscale.init -- -input=false -no-color` then `nix run .#tailscale.apply -- -input=false -auto-approve -no-color`, assuming `NixConfigTailscaleTofuApply` via `tailscale-apply` with GitHub OIDC for Tailscale. |

The plan roles may read and list the state bucket (and, for `NixConfigAwsTofuPlan`,
read-only AWS refresh APIs) but not write to it, so the plans pass `-lock=false`
and never contend for the lock with an apply. Plan results are uploaded as
short-lived artifacts (`retention-days: 1`) and posted as sticky pull request
comments; a failed plan still produces that comment.

An apply re-plans the merged revision instead of consuming the pull request
plan. A saved plan goes stale as soon as main moves, and plan files can contain
sensitive values, so no plan artifact crosses from one workflow to the other.
A merge therefore always shows the exact diff it applies in the job log.

The `cloudflare-apply`, `aws-apply`, and `tailscale-apply` environments each
have a required reviewer and a deployment branch policy limited to `main`, so a
merge alone does not apply; the operator approves the deployment. Both
`aws-plan` and `cloudflare-plan` **also require a reviewer**: `aws-plan`
(`SEC-04`) because it grants `s3:GetObject` on AWS state files containing
plaintext IAM access keys, and `cloudflare-plan` as a defense-in-depth gate
before CI runs with the Cloudflare plan token; `tailscale-plan` allows PR
branches and may optionally require a reviewer. Unlike the apply environments,
the plan environments allow PR branches so approved PR revisions can be planned.

- `cloudflare-plan` and `cloudflare-apply` hold only three **Environment
  Variables** (zero static secrets): `AWS_TOFU_ROLE_ARN` (`NixConfigTofuPlan` /
  `NixConfigTofuApply`), `TS_OAUTH_CLIENT_ID`, and `TS_AUDIENCE` (for the
  `tag:ci-tofu` Tailscale federated identity). Both workflows fetch
  `CLOUDFLARE_API_TOKEN` from OpenBao over Tailscale
  (`kv/data/ci/cloudflare-plan/cloudflare` and
  `kv/data/ci/cloudflare-apply/cloudflare`, field `api-token`) via
  [`.github/scripts/openbao-secret.sh`](../.github/scripts/openbao-secret.sh).
- `aws-plan` and `aws-apply` hold only the variable `AWS_TOFU_ROLE_ARN`
  (`NixConfigAwsTofuPlan` / `NixConfigAwsTofuApply`) — no static secrets are
  needed.
- `tailscale-plan` and `tailscale-apply` hold only three **Environment
  Variables** (zero static secrets): `AWS_TOFU_ROLE_ARN`
  (`NixConfigTailscaleTofuPlan` / `NixConfigTailscaleTofuApply`),
  `TAILSCALE_OAUTH_CLIENT_ID`, and `TAILSCALE_OIDC_AUDIENCE`. The workflows mint
  a short-lived GitHub OIDC JWT directly inside the OpenTofu step and pass it via
  `TAILSCALE_IDENTITY_TOKEN` in-process only (never persisted to `$GITHUB_ENV`
  or artifacts).

Fork pull requests are skipped. They receive no secrets and no OIDC token, so
neither environment can be assumed from an untrusted revision.

## AWS state stack

[`aws-state.nix`](aws-state.nix) is the bootstrap configuration for everything
the CI runs depend on. It creates:

- One S3 bucket for OpenTofu state, with versioning, server-side encryption,
  full public access blocking, bucket-owner ownership, a TLS-only bucket
  policy, lifecycle expiry for superseded state versions, and
  `prevent_destroy`.
- Two Cloudflare CI IAM roles, `NixConfigTofuPlan` and `NixConfigTofuApply`,
  each trusted for `sts:AssumeRoleWithWebIdentity` from `cloudflare-plan` or
  `cloudflare-apply`, plus the inline `state-access` policy scoped to
  `cloudflare/terraform.tfstate`, its lock sibling, and the bucket listing.
- Three managed IAM **Permissions Boundary** policies (`SEC-03`):
  `NixConfigOpenBaoUnsealBoundary`, `NixConfigWaybookLocationBoundary`, and
  `NixConfigWaybookCircuitBreakerBoundary` (the two Waybook boundaries are
  retained in `aws-state.nix` even though the `waybook` and
  `aws-waybook-location` stacks were removed from this repository).
  `NixConfigAwsTofuApply` is restricted via `iam:PermissionsBoundary` conditions
  on `iam:CreateUser`/`PutUserPermissionsBoundary` and
  `iam:CreateRole`/`PutRolePermissionsBoundary`, and cannot delete permissions
  boundaries.
- Two AWS CI IAM roles, `NixConfigAwsTofuPlan` and `NixConfigAwsTofuApply`,
  each trusted for `sts:AssumeRoleWithWebIdentity` from `aws-plan` or
  `aws-apply`, plus inline `state-access` (still scoped to both
  `openbao-kms/terraform.tfstate` and legacy `waybook-location/terraform.tfstate`)
  and `aws-stacks-access` (read-only refresh permissions on plan; scoped
  read/write/delete permissions on apply, with KMS mutations gated by
  `ManagedBy = "nix-config"` tags per `SEC-08`, access key lifecycle allowed
  on `openbao-teeny-unseal` and legacy `waybook-location-proxy` with `SEC-04`
  mitigated by a required reviewer on `aws-plan`, and `kms:ScheduleKeyDeletion`
  intentionally omitted because the OpenBao CMK has `prevent_destroy = true`).
- Two Tailscale CI IAM roles, `NixConfigTailscaleTofuPlan` and
  `NixConfigTailscaleTofuApply`, each trusted for `sts:AssumeRoleWithWebIdentity`
  from `tailscale-plan` or `tailscale-apply`, plus the inline `state-access`
  policy scoped exclusively to `tailscale/terraform.tfstate` (and its `.tflock`
  sibling on apply), bucket listing, and `sts:GetCallerIdentity`.
- One Tangled Spindle OIDC provider (`aws_iam_openid_connect_provider.spindle`)
  for `stateSettings.spindleOidcUrl`, plus optional `WaybookTofuPlan` and
  `WaybookTofuApply` roles that are only created when
  `stateSettings.waybookRepoDid` is non-null (currently `null`).
- Eleven unconditional outputs: `tofu_plan_role_arn`, `tofu_apply_role_arn`,
  `aws_tofu_plan_role_arn`, `aws_tofu_apply_role_arn`,
  `tailscale_tofu_plan_role_arn`, `tailscale_tofu_apply_role_arn`,
  `tofu_state_bucket`, `openbao_unseal_boundary_arn`,
  `waybook_location_boundary_arn`, `waybook_circuit_breaker_boundary_arn`, and
  `spindle_oidc_provider_arn` (plus conditional `waybook_tofu_plan_role_arn` and
  `waybook_tofu_apply_role_arn` when `waybookRepoDid != null`).

The roles trust the account's existing GitHub OIDC provider, which the separate
`aws-tf` repository creates. The module reads that provider with a
`data "aws_iam_openid_connect_provider"` block instead of declaring it, because
AWS allows only one provider per issuer URL and a second declaration would
conflict. It also does not reuse the `GitHubActionsTerraformRole` from `aws-tf`:
that role is trusted for a wide set of repository contexts and can create and
modify IAM roles and policies, so a token stolen from that identity is far more
consequential than one that can only reach this state bucket. The subject
claims are matched against the format GitHub actually issues, which since 2026
embeds the owner and repository IDs; if GitHub changes the format again,
capture a live token's claims from a run and update `aws-state.nix`. Each
environment
here assumes a role whose entire permission set is the state object, its lock
sibling, and the bucket listing.

The state bucket is already bootstrapped, and `aws-state` stores its own state
at `aws-state/terraform.tfstate` in that bucket (encrypted, versioned, and
locked with `use_lockfile = true`). None of the CI roles (`NixConfigTofu*`,
`NixConfigAwsTofu*`, `NixConfigTailscaleTofu*`) grant access to
`aws-state/terraform.tfstate`; only
operator AWS admin credentials can read or write it.

If you are migrating from an earlier local `.terranix/aws-state/terraform.tfstate`,
run this once with AWS admin credentials:

```console
nix run .#aws-state.init -- -migrate-state -force-copy -reconfigure -input=false
nix run .#aws-state.plan -- -lock=false -no-color
```

Confirm the plan reports no changes before archiving or deleting the
`terraform.tfstate.backup` file in `.terranix/aws-state`.

Only if bootstrapping a **brand-new AWS account** where the state bucket does
not yet exist (day-0): temporarily comment out the `backend.s3` block in
`terranix/aws-state.nix`, run `nix run .#aws-state.apply -- -input=false` to
create the bucket and roles, then restore the `backend.s3` block and run
`nix run .#aws-state.init -- -migrate-state` to push the initial state into S3.

If the `aws-state/terraform.tfstate` object and all of its S3 versions are
ever lost, the bucket and roles still exist and must be imported rather than
recreated:

```console
nix develop .#aws-state
init

tofu import aws_s3_bucket.state <state-bucket>
tofu import aws_s3_bucket_versioning.state <state-bucket>
tofu import aws_s3_bucket_server_side_encryption_configuration.state <state-bucket>
tofu import aws_s3_bucket_public_access_block.state <state-bucket>
tofu import aws_s3_bucket_ownership_controls.state <state-bucket>
tofu import aws_s3_bucket_lifecycle_configuration.state <state-bucket>
tofu import aws_s3_bucket_policy.state <state-bucket>
tofu import aws_iam_role.plan NixConfigTofuPlan
tofu import aws_iam_role.apply NixConfigTofuApply
tofu import aws_iam_role_policy.plan NixConfigTofuPlan:state-access
tofu import aws_iam_role_policy.apply NixConfigTofuApply:state-access
tofu import aws_iam_role.aws_plan NixConfigAwsTofuPlan
tofu import aws_iam_role.aws_apply NixConfigAwsTofuApply
tofu import aws_iam_policy.openbao_unseal_boundary arn:aws:iam::<account-id>:policy/NixConfigOpenBaoUnsealBoundary
tofu import aws_iam_policy.waybook_location_boundary arn:aws:iam::<account-id>:policy/NixConfigWaybookLocationBoundary
tofu import aws_iam_policy.waybook_circuit_breaker_boundary arn:aws:iam::<account-id>:policy/NixConfigWaybookCircuitBreakerBoundary
tofu import aws_iam_role_policy.aws_plan_state NixConfigAwsTofuPlan:state-access
tofu import aws_iam_role_policy.aws_plan_resources NixConfigAwsTofuPlan:aws-stacks-access
tofu import aws_iam_role_policy.aws_apply_state NixConfigAwsTofuApply:state-access
tofu import aws_iam_role_policy.aws_apply_resources NixConfigAwsTofuApply:aws-stacks-access
tofu import aws_iam_role.tailscale_plan NixConfigTailscaleTofuPlan
tofu import aws_iam_role.tailscale_apply NixConfigTailscaleTofuApply
tofu import aws_iam_role_policy.tailscale_plan NixConfigTailscaleTofuPlan:state-access
tofu import aws_iam_role_policy.tailscale_apply NixConfigTailscaleTofuApply:state-access

plan
```

The `aws-state` module uses the S3 backend at `aws-state/terraform.tfstate`, so
`init` configures that backend and installs the AWS provider. Confirm that the
immediately following `plan` reports no changes. A non-empty plan means an
imported object differs from the source and needs review before another
`apply`.

## Credentials and bootstrap order

The OpenTofu wrapper is defined in [`flake.nix`](../flake.nix). It adds
`pkgs.openbao` as a runtime input and, immediately before every OpenTofu
invocation, runs the equivalent of:

```sh
if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  CLOUDFLARE_API_TOKEN="$(
    bao kv get -field=api-token kv/ci/cloudflare-plan/cloudflare
  )"
  export CLOUDFLARE_API_TOKEN
fi
```

When `CLOUDFLARE_API_TOKEN` is already in the environment (as in CI, where the
workflow fetches it over GitHub OIDC + Tailscale), the wrapper skips the
OpenBao lookup. If neither the env var nor an OpenBao session is present, the
wrapper exits with an error.

Before the first local plan, an operator must have a usable Cloudflare API
token (in `CLOUDFLARE_API_TOKEN` or in OpenBao at
`kv/ci/cloudflare-plan/cloudflare`), plus AWS credentials that
can read the state bucket. The repository does not create the token, declare
its Cloudflare permissions, or rotate it. Choose least-privilege permissions
according to the resources in [`cloudflare.nix`](cloudflare.nix) and the
account's policy; do not put a token in Nix source, shell history, command
arguments, or a checked-in file.

Rendering the configuration needs neither the token nor OpenBao access. Both
are only required when OpenTofu runs; `nix build .#cloudflare.config` evaluates
and renders the JSON without fetching any secrets.

The bootstrap dependency is intentionally one-way:

1. The API token allows OpenTofu to create or update the tunnel resources, DNS
   records, zone TLS/HTTPS settings, and Workers static-assets scripts.
2. An operator retrieves each tunnel's connector token out-of-band from the
   Cloudflare Zero Trust dashboard (or API) and stores it in OpenBao at
   `kv/hosts/<host>/cloudflared`.
3. A NixOS deployment activates the connector service.

The OpenTofu wrapper does not write a token into OpenBao automatically, and a
NixOS activation does not create a Cloudflare tunnel. Keep those operations
separate.

## First-time setup

Perform these steps once, in order. They assume the `aws-tf` repository already
created the account's GitHub OIDC provider, and that the operator controls the
AWS account and the GitHub repository.

1. **Create or update the state bucket and roles.** Use an AWS identity with
   administrator access; the stack creates IAM roles, so narrower credentials
   fail. The bucket is already bootstrapped and stores `aws-state`'s own state
   at `aws-state/terraform.tfstate` (no CI role access). On a brand-new AWS
   account (day-0 only), temporarily comment out `backend.s3` in
   `terranix/aws-state.nix`, apply to create the bucket, then restore the block
   and run `nix run .#aws-state.init -- -migrate-state`.

   Once OpenBao's AWS secrets engine is bootstrapped (see
   [AWS secrets engine](../docs/openbao.md#aws-secrets-engine-openbao-plugin-secrets-aws)),
   `nix run .#aws-state.apply` automatically mints short-lived STS credentials
   from `aws/sts/operator-admin` using your `tsidp` OpenBao session. For
   day-0 bootstrap or break-glass runs without OpenBao, export temporary AWS
   credentials from `aws login` (whose `login_session` format `hashicorp/aws`
   v5 does not resolve directly) and unset `AWS_PROFILE` before invoking
   OpenTofu:

   ```console
   aws login --profile <admin>
   eval $(aws configure export-credentials --format env --profile <admin>)
   unset AWS_PROFILE

   nix run .#aws-state.apply -- -input=false
   ```

   If migrating from a prior local `.terranix/aws-state/terraform.tfstate`,
   run `nix run .#aws-state.init -- -migrate-state -force-copy -reconfigure -input=false`
   first.

   Copy the `tofu_plan_role_arn`, `tofu_apply_role_arn`,
   `aws_tofu_plan_role_arn`, `aws_tofu_apply_role_arn`,
   `tailscale_tofu_plan_role_arn`, and `tailscale_tofu_apply_role_arn` outputs;
   step 3 needs all six.

   If `aws-state` was already applied earlier (for Cloudflare and/or AWS only),
   re-run `nix run .#aws-state.apply -- -input=false` once with AWS admin
   credentials to provision the new `NixConfigTailscaleTofuPlan` and
   `NixConfigTailscaleTofuApply` roles without touching the existing roles.

2. **Migrate the Cloudflare state.** The Cloudflare stack previously kept local
   state in `.terranix/cloudflare`. The S3 backend now supersedes it, so copy
   the existing objects into the bucket instead of planning every resource as
   new:

   ```console
   export BAO_ADDR="https://teeny.tailfba7c.ts.net"
   export AWS_PROFILE=<profile-that-can-write-the-bucket>

   nix run .#cloudflare.init -- -migrate-state -force-copy -reconfigure -input=false
   nix run .#cloudflare.plan -- -lock=false -no-color
   ```

   If a previous `init` already registered the S3 backend, `-migrate-state`
   alone is a silent no-op; `-reconfigure` forces the backend to be set up
   again so the migration actually runs.

   OpenTofu renames the previous local `terraform.tfstate` to
   `terraform.tfstate.backup` in `.terranix/cloudflare`. Keep that backup until
   a CI plan against the bucket shows no changes, then move it to secure
   storage or delete it; it is a copy of the same sensitive state. The plan must
   be empty. A non-empty plan means the migration did not carry the state and
   must be investigated before anything else.

3. **Configure the GitHub repository.** Create six environments under
   Settings > Environments:
   - `cloudflare-plan`: required reviewer, allowing PR branches (not restricted
     to `main`).
   - `cloudflare-apply`: required reviewer, with deployment branches limited to
     `main`.
   - `aws-plan`: **required reviewer** (`SEC-04`: state files contain IAM
     access keys), allowing PR branches (not restricted to `main`).
   - `aws-apply`: required reviewer, with deployment branches limited to
     `main`.
   - `tailscale-plan`: allowing PR branches (not restricted to `main`), optional
     reviewer.
   - `tailscale-apply`: **required reviewer**, with deployment branches limited
     to `main`.

   In `cloudflare-plan` and `cloudflare-apply`, add only the three environment
   variables `AWS_TOFU_ROLE_ARN` (`NixConfigTofuPlan` / `NixConfigTofuApply`),
   `TS_OAUTH_CLIENT_ID`, and `TS_AUDIENCE` (zero static secrets; OpenBao
   supplies `CLOUDFLARE_API_TOKEN` from `kv/data/ci/<env>/cloudflare` field
   `api-token`, see [docs/openbao.md](../docs/openbao.md)). In `aws-plan` and
   `aws-apply`,
   add the variable `AWS_TOFU_ROLE_ARN` (`NixConfigAwsTofuPlan` /
   `NixConfigAwsTofuApply`); no static secrets are required. In `tailscale-plan`
   and `tailscale-apply`, add only the three variables `AWS_TOFU_ROLE_ARN`
   (`NixConfigTailscaleTofuPlan` / `NixConfigTailscaleTofuApply`),
   `TAILSCALE_OAUTH_CLIENT_ID`, and `TAILSCALE_OIDC_AUDIENCE` (zero static
   secrets). A role trusted for one environment cannot be assumed from any
   other.

   Then protect `main` with a branch ruleset that requires pull requests and the
   `Plan cloudflare` status check, and set Settings > Actions > General to
   require approval for workflows from outside collaborators. Without those, a
   push could reach the apply environments unreviewed.

4. **Give the CI tokens the right Cloudflare permissions.** The workflows use
   their own tokens in OpenBao (`kv/ci/cloudflare-{plan,apply}/cloudflare`), so
   scope them to what the modules manage.
   The dashboard labels the write level `Edit`; the same permission group is
   named `Write` in the API, and Cloudflare's
   [permissions reference](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
   lists both names.

   For `cloudflare-apply`:
   - Account: Cloudflare Tunnel Edit (`Write`), Workers Scripts Edit (`Write`).
   - Zone: DNS Edit (`DNS Write`), Workers Routes Edit (`Write`), Zone Settings
     Edit (`Write`, for `cloudflare_zone_setting`).

   For `cloudflare-plan` (read-only — no write scope is required now that the
   tunnel-token data source has been removed):
   - Account: Cloudflare Tunnel Read, Workers Scripts Read.
   - Zone: Zone Read, DNS Read, Workers Routes Read, Zone Settings Read.

   Zone resources are scoped to the repository's zone only. A token that cannot
   read these resources fails in the first plan, not in the apply.

5. **Bootstrap zero-secret Tailscale OpenTofu CI.** Perform these four steps
   once (see [docs/tailscale.md](../docs/tailscale.md) for the full runbook):
   1. Run `nix run .#aws-state.apply` (with AWS admin credentials) to create
      `NixConfigTailscaleTofuPlan` and `NixConfigTailscaleTofuApply`.
   2. In Tailscale Admin Console -> **Settings -> Trust credentials**, create
      two GitHub OIDC Federated Identities (`https://token.actions.githubusercontent.com`):
      - Plan: `sub` = `repo:samjwillis97@37866085/nix-config@1340405325:environment:tailscale-plan`,
        read-only scopes (`policy_file:read`, `dns:read`,
        `feature_settings:read`, `networking_settings:read` — **Feature
        Settings** `Read` and **Networking Settings** `Read`, needed for
        `https_enabled` on `tailscale_tailnet_settings`).
      - Apply: `sub` = `repo:samjwillis97@37866085/nix-config@1340405325:environment:tailscale-apply`,
        write scopes (`policy_file`, `dns`, `feature_settings`,
        `networking_settings` — **Feature Settings** `Write` and **Networking
        Settings** `Write`, needed for `https_enabled` on
        `tailscale_tailnet_settings`).
   3. Create the `tailscale-plan` (allowing PR branches, optional reviewer) and
      `tailscale-apply` (**Required reviewer**, `main` branch only) GitHub
      environments, setting the 3 **Environment Variables** (zero secrets!) on
      each: `AWS_TOFU_ROLE_ARN`, `TAILSCALE_OAUTH_CLIENT_ID`, and
      `TAILSCALE_OIDC_AUDIENCE`.
   4. Run the one-time local `tofu import` (`tailscale_acl.main`,
      `tailscale_dns_preferences.main`, `tailscale_tailnet_settings.main`) so
      `tailscale/terraform.tfstate` is populated in S3 before CI applies.

## Security notes

- `cloudflare-plan` requires a reviewer gate **and** only needs a read-only
  Cloudflare API token (the `data.cloudflare_zero_trust_tunnel_cloudflared_token`
  data source and `output.cloudflare_tunnel_tokens` were removed). Only branches
  in this repository can reach the plan environment, fork pull requests get no
  secrets and no OIDC token, and no workflow uses `pull_request_target`.
- The Cloudflare state object no longer holds `cloudflared` tunnel connector
  tokens. Still treat the state bucket as sensitive: versioned, encrypted,
  public access blocked, and reachable only through the CI roles and the
  operator's own credentials.
- If a connector token was previously recorded in an older S3 state version
  before the data source was removed, rotate that tunnel's token after
  applying the removal.
- Break-glass: `nix run --impure .#cloudflare.apply` still works from a
  workstation with AWS credentials and the age identity, and it takes the same
  S3 lock as CI. Export `NVIM_WEB_DEMO_REPO_HISTORY` first, as below.
  Do not run it while an apply job is in flight.

## What the Cloudflare module generates

`cloudflare.nix` receives `cloudflareHosts`, `cloudflareSettings`,
`runPlannerSite`, `nvimWebDemoSite` and `stateSettings` through Terranix
`extraArgs`. The
Cloudflare settings are defined in the `cloudflare` entry in
[`flake.nix`](../flake.nix):

- `accountId` is used by each Cloudflare tunnel and Workers script.
- `zoneId` is used by each generated DNS record, Workers custom domain, and
  `cloudflare_zone_setting`.
- `zoneName` is appended to every route subdomain to form its public hostname.

`stateSettings` supplies the `terraform.backend.s3` block: bucket, region and
the `cloudflare/terraform.tfstate` key inside that bucket.

The module creates the following OpenTofu objects for every selected NixOS
host:

- One `cloudflare_zero_trust_tunnel_cloudflared.host` tunnel, named from the
  host attribute and configured with `config_src = "cloudflare"`.
- One `cloudflare_zero_trust_tunnel_cloudflared_config.host` configuration
  containing the tunnel ingress rules.
- One `cloudflare_dns_record.route` record for each host/route pair.

It also declares four zone-level TLS/HTTPS baseline resources via provider v5's
granular `cloudflare_zone_setting` resource (requiring Zone Settings
Read/Edit):

- `ssl = "strict"`
- `always_use_https = "on"`
- `min_tls_version = "1.2"`
- `automatic_https_rewrites = "on"`

If the first apply reports a conflict for an existing setting, import it with
`tofu import cloudflare_zone_setting.<name> "<zone_id>/<setting_id>"`.

The tunnel's ingress configuration is managed by the generated Cloudflare
configuration resource (`config_src = "cloudflare"`); the NixOS connector
receives a token, not a checked-in local tunnel configuration.

For every ingress route, the module:

1. Derives `hostname` from the route's `subdomain` and `zoneName`.
2. Sends the tunnel request to the loopback nginx listener configured by
   [`nixos-modules/ingress.nix`](../nixos-modules/ingress.nix).
3. Sets `origin_request.http_host_header` to the route name stored as
   `internalHost`.
4. Adds a final `http_status:404` ingress rule.
5. Creates a proxied CNAME to the selected tunnel's
   `cfargotunnel.com` address.

The NixOS ingress module exposes `my.ingress.listenPort` for nginx's loopback
listener and creates a virtual host for each route. The Terranix module does
not consume that option: its generated origin URL uses a fixed loopback port,
and `cloudflareHosts` exports route metadata without a port. Changing
`my.ingress.listenPort` alone therefore leaves nginx and the tunnel origin out
of sync; keep the two source definitions aligned deliberately.

A route must define exactly one of
`upstream` or `root`; `websockets` controls proxy upgrades for upstream
routes. The Cloudflare route's public subdomain and the nginx virtual-host
name are separate concepts: the former is externally visible, while the
route-name host header selects the local origin.
Unless a route sets `subdomain` explicitly, the ingress option defaults it to
`${route-name}-${networking.hostName}`. Renaming the NixOS host or route can
therefore change the public hostname and the corresponding DNS resource.

The `moved` entries in `cloudflare.nix` cover the specific migration from an
older host-keyed DNS record address to the current route-keyed address when a
route's subdomain equals its tunnel host. This preserves state for that known
migration; it is not a general rollback or rename facility.

## Static sites on Cloudflare Workers

The run route planner is not served through a tunnel. `cloudflare.nix`
generates two additional objects for it:

- `cloudflare_workers_script.run_planner` uploads the built site as Workers
  static assets. The script has no Worker module: only `assets.directory` and
  `assets.config` are set, which the provider accepts as an assets-only script.
- `cloudflare_workers_custom_domain.run_planner` routes
  `run-planner.${cloudflareSettings.zoneName}` to that script. For the current
  zone the public hostname is `run-planner.williscloud.org`.

The script name is `run-planner`, and the custom domain's `service` field is a
reference to the script's `script_name`, so OpenTofu creates the script before
attaching the domain. Cloudflare creates the DNS record and certificate for a
custom domain, which is why this module declares no `cloudflare_dns_record` for
the hostname. A pre-existing CNAME with the same name blocks the custom domain
and must be removed before the first apply.

`assets.directory` is the store path of `packages.<system>.run-planner`, passed
to the module as `runPlannerSite`. The provider reads and hashes that directory
while planning, so changed site content is planned as an asset-manifest change
even if the path string stays the same. The upload itself happens during
`apply`, not during the Nix build:

- `nix run .#cloudflare.plan` builds the site and shows the manifest hash in
  the plan.
- `nix run .#cloudflare.apply` builds the site and uploads it. The generated
  scripts realise the configuration that references the site package, so the
  built directory is in the local store before OpenTofu runs.
- A direct `tofu apply` in an existing `.terranix/cloudflare` workdir uses the
  configuration symlinked by an earlier script run. If that store path was
  garbage-collected, run `nix build .#run-planner` again before applying.

The first deployment is:

1. Confirm that no DNS record exists for `run-planner.williscloud.org`.
2. Run `nix run .#cloudflare.plan`, check the two `run_planner` resources and
   the asset manifest hash, then run `nix run .#cloudflare.apply`.
3. Open the hostname and check that the page loads.

A redeploy after a site change uses the same plan and apply commands. Only the
script's asset version changes; the custom domain stays attached. To roll back,
revert the site change in version control, plan, and apply the previous
content. Removing the resource declarations and applying deletes the script and
the custom domain instead of restoring an earlier version.

### The Neovim web demo

The browser Neovim demo is a second assets-only Workers script.
`cloudflare.nix` declares `cloudflare_workers_script.nvim_web_demo`, which
uploads the built `nvim-web-demo-site` package (passed in as
`nvimWebDemoSite`), and `cloudflare_workers_custom_domain.nvim_web_demo`,
which routes `nvim.${cloudflareSettings.zoneName}` -- for the current zone,
`nvim.williscloud.org`. The hostname lives in the single `nvimWebDemo`
constant in `cloudflare.nix`. As with the run planner, `run_worker_first`
is false and no Worker module is declared, so serving never invokes a
Worker and stays within the free static-assets request behaviour
described above; the page's own browser service worker synthesises the
HTTP Range responses the guest disk layer needs from the site's
content-addressed image chunks.

Its response headers (COOP/COEP/CORP and the cache policy) are set through
`assets.config.headers`, from the site's `passthru.headers`
(`packages/neovim/web-demo/nix/headers.txt`). The provider does not parse a
`_headers` file in `assets.directory` -- it would upload one as an ordinary
asset -- so the site deliberately ships none.

Two inputs differ from the run planner's purely local site directory:

- The root image embeds the aarch64 guest closure. The plan and apply
  jobs run on `ubuntu-24.04-arm`, where that closure builds natively or
  substitutes from the `samjwillis97` cache (the `cachix-action` step in
  both workflows registers that substituter read-only), so neither job
  races the image workflow's cache push.
- The demo ships this repository's git history, which a flake source does
  not carry. Both jobs extract it from their checkout with
  `packages/neovim/web-demo/scripts/repo-history.sh`, export
  `NVIM_WEB_DEMO_REPO_HISTORY` and run the Nix commands with `--impure`.
  The history changes with every commit, so every plan shows
  `cloudflare_workers_script.nvim_web_demo` as an in-place update.

The first deployment follows the run planner's: confirm no DNS record
exists for the hostname, plan (the demo site packages must build; on an
x86_64 host without the `samjwillis97` cache the root image can only be
evaluated, and CI proves the rest), check the two `nvim_web_demo`
resources and the asset manifest hash, then apply.

The token permissions for this part are:

- Account > Workers Scripts > Edit, to upload the script and its assets.
- Zone > Workers Routes > Write, to attach the custom domain. Cloudflare's
  Workers authorization guide requires this in addition to edit access to the
  Worker.
- Zone > DNS > Write, for the tunnel route records that the module already
  manages. The provider's `cloudflare_workers_script` and
  `cloudflare_workers_custom_domain` pages list Workers Scripts Read and Write
  as their accepted permissions. Cloudflare creates the custom domain's DNS
  record itself, so the custom domain adds no separate DNS permission.

On the Workers Free plan the current limits are 100 Workers per account, 20,000
static asset files per Worker version, 25 MiB per individual asset file, and
100,000 requests per day for requests that invoke a Worker script. Requests
served from static assets are free and unlimited, so this site's normal traffic
does not consume that request quota.

## Onboard a host or route

The reusable NixOS modules are discovered automatically by
[`flake-module.nix`](../flake-module.nix). A host is eligible for this
infrastructure only when its NixOS configuration enables
`my.cloudflared.enable`. A connector is optional at the Terranix layer: a
tunnel and DNS can be generated before a connector is deployed, but traffic
will not reach an origin until a connector is running.

An onboarding host normally needs all of the following:

```nix
{ config, ... }:
{
  my = {
    openbao.agent.secrets."cloudflared-token" = {
      secretPath = "hosts/<host-name>/cloudflared";
      key = "token";
      restartUnits = [ "cloudflared-tunnel.service" ];
    };

    cloudflared = {
      enable = true;
      connector = {
        enable = true;
        tokenFile = config.my.openbao.agent.secrets."cloudflared-token".path;
      };
    };

    # Enable an existing service's ingress option, or define a route in a
    # host/module appropriate for the service.
  };
}
```

The connector token lives in OpenBao at `kv/hosts/<host-name>/cloudflared`
under the `token` field and is rendered by `my.openbao.agent`. Seed that secret
before deploying the connector; neither Terranix nor the NixOS module creates
it.

For a low-risk route smoke test, the repository also contains the optional
`my.hello` module. Enabling both `my.hello.enable` and
`my.hello.ingress.enable` adds a static route; it is not enabled by the
Cloudflare module itself. A production route can instead come from an
existing service module such as the media, Actual, or Supernote modules. The
route is included only when it belongs to a host that also has
`my.cloudflared.enable`.

Use this order when onboarding:

1. Add or enable the NixOS host and route, and map
   `my.openbao.agent.secrets."cloudflared-token"` if that host will run a
   connector.
2. Evaluate `.#cloudflareHosts` and check that the expected host and route
   names appear without printing any secret.
3. Run a Terranix plan, review tunnel, ingress, and DNS changes, then apply
   the infrastructure.
4. Retrieve the resulting tunnel connector token out-of-band from the
   Cloudflare Zero Trust dashboard (or API) and store it in OpenBao at
   `kv/hosts/<host>/cloudflared`.
5. Build and deploy the NixOS configuration using the repository's normal
   deployment procedure, then verify the connector service and origin without
   displaying the token.

## Provisioning connector tokens safely

The Terranix stack intentionally does **not** fetch or export tunnel connector
tokens, so `cloudflare/terraform.tfstate` never holds them and CI plans can run
with a read-only Cloudflare token. When onboarding a new tunnel or rotating a
connector token, retrieve the token directly from the Cloudflare Zero Trust
dashboard (Networks > Tunnels > select the tunnel > copy token) or via an
operator-scoped API call into a private temporary file:

```console
host_name='HOST_NAME_FROM_CLOUDFLARE_HOSTS'
bao kv put "kv/hosts/${host_name}/cloudflared" token=...
```

Do not use `cat`, `echo`, debug tracing, or logs that expose the token. If you
stage the token in a temporary file, create it under `umask 077` and remove it
with a `trap`.

On the NixOS side, [`nixos-modules/cloudflared.nix`](../nixos-modules/cloudflared.nix)
requires connector enablement to imply `my.cloudflared.enable`. Its systemd
unit:

- waits for the network and nginx;
- runs with `DynamicUser`;
- uses systemd `LoadCredential` to stage the OpenBao-rendered token;
- invokes `cloudflared tunnel --no-autoupdate run --token-file %d/token`;
- restarts after failure.

OpenBao Agent renders the token; the short-lived service credential is separate
from the workstation session used for Cloudflare API access. The connector does
not need the Cloudflare API token,
and the Terraform wrapper does not need the tunnel token.

## Safe plan, apply, and rollback boundaries

The normal generated scripts always run `tofu init` first. For an apply that
must use the exact reviewed plan, use the wrapper directly after `init`:

```console
nix develop .#cloudflare
init
tofu plan -out=reviewed.tfplan
tofu show reviewed.tfplan
tofu apply reviewed.tfplan
```

The wrapper changes into `.terranix/cloudflare` before each command, so the
relative `reviewed.tfplan` file is created and consumed in the ignored
workdir. The plan file can contain infrastructure-sensitive values. Keep it
there, do not upload it, and remove it after the apply when it is no longer
needed. The one-command `apply` script performs a fresh plan/apply instead of
consuming `reviewed.tfplan`.

`destroy` is exposed because the upstream Terranix interface exposes it; it
is not a routine rollback and can remove DNS records and tunnels. Require an
explicit operator decision and a current plan before using it. There is no
repository-provided automatic rollback or transaction spanning Cloudflare and
NixOS deployment. If a source change needs to be undone, revert the
Nix/Terranix source in version control, run a new plan, and apply only after
checking the resulting resource actions. A partially failed apply may have
changed Cloudflare before failing; inspect the state and plan again rather than
assuming an all-or-nothing operation.

Reverting Cloudflare source also does not revert a NixOS deployment, and
reverting a NixOS deployment does not remove Cloudflare resources. Restore
those planes independently. The state bucket is versioned, so an earlier state
object version is recoverable; use the S3 object versions deliberately and
never copy state between configurations. Losing the `aws-state` state object
(if no S3 version can be restored) requires imports and manual reconciliation,
as described in [AWS state stack](#aws-state-stack).

## Source map

- [`flake.nix`](../flake.nix): Terranix registration for all five
  configurations, workdirs, OpenTofu wrapper, OpenBao token lookup, shared
  `stateSettings`, account/zone settings, and the imported Terranix
  flake-module output contract.
- [`flake-module.nix`](../flake-module.nix): NixOS configuration discovery
  and the `cloudflareHosts` and `openbaoHosts` exports.
- [`cloudflare.nix`](cloudflare.nix): the S3 backend, generated tunnels,
  ingress, DNS, migration addresses, zone TLS/HTTPS baseline settings, and the
  run planner's and the Neovim web demo's static-assets scripts and custom
  domains.
- [`aws-state.nix`](aws-state.nix): the state bucket, the six GitHub OIDC
  roles, the Tangled Spindle OIDC provider, managed IAM permissions boundaries,
  and conditional Waybook Spindle roles.
- [`aws-openbao-kms.nix`](aws-openbao-kms.nix): the OpenBao KMS auto-unseal
  key, alias, and least-privilege IAM user.
- [`openbao.nix`](openbao.nix): declarative OpenBao mounts, JWT/OIDC auth
  backends, roles, and policies driven by `openbaoHosts`.
- [`tailscale.nix`](tailscale.nix): the S3 backend, declarative Tailscale ACL
  policy (`grants`, `ssh`, `tests`, `sshTests`), MagicDNS preference, tailnet
  settings, and optional GitHub OIDC federated identities.
- [`.github/workflows/tofu-plan.yml`](../.github/workflows/tofu-plan.yml):
  pull request plan, artifact upload and sticky plan comment for Cloudflare.
- [`.github/workflows/tofu-apply.yml`](../.github/workflows/tofu-apply.yml):
  reviewed apply on merge to `main` for Cloudflare.
- [`.github/workflows/tofu-aws-plan.yml`](../.github/workflows/tofu-aws-plan.yml):
  pull request plan, artifact upload and sticky plan comment for AWS.
- [`.github/workflows/tofu-aws-apply.yml`](../.github/workflows/tofu-aws-apply.yml):
  reviewed apply on merge to `main` (or manual dispatch) for AWS.
- [`.github/workflows/tofu-tailscale-plan.yml`](../.github/workflows/tofu-tailscale-plan.yml):
  pull request plan, artifact upload and sticky plan comment for Tailscale
  (zero static secrets; GitHub OIDC for AWS and Tailscale).
- [`.github/workflows/tofu-tailscale-apply.yml`](../.github/workflows/tofu-tailscale-apply.yml):
  reviewed apply on merge to `main` (or manual dispatch) for Tailscale (zero
  static secrets; GitHub OIDC for AWS and Tailscale).
- [`nixos-modules/ingress.nix`](../nixos-modules/ingress.nix): route schema,
  nginx loopback listener, and upstream/root assertion.
- [`nixos-modules/cloudflared.nix`](../nixos-modules/cloudflared.nix):
  connector service and systemd credential boundary.
- [`nixos-modules/openbao/agent.nix`](../nixos-modules/openbao/agent.nix):
  OpenBao agent rendering tunnel tokens from `kv/hosts/<host>/cloudflared`.
- [`docs/operations.md`](../docs/operations.md): repository-wide deployment
  and closure guidance.
