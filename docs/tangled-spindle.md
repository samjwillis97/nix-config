# Self-hosted Tangled Spindle on personal-desktop

This runbook covers the self-hosted [Tangled](https://tangled.org) Spindle CI
runner configured by
[`nixos-modules/tangled-spindle/default.nix`](../nixos-modules/tangled-spindle/default.nix)
and enabled on [`nixos-hosts/personal-desktop/default.nix`](../nixos-hosts/personal-desktop/default.nix).

## Architecture

- **Spindle (`spindle.service`)** runs on `personal-desktop` listening on
  `127.0.0.1:6555` with `admission = "closed"` (restricted strictly to the
  owner DID) and KVM-backed NixOS microVM images (`nixos` and `nixos-large`).
- **Public ingress (`https://spindle.williscloud.org`)** is exposed through
  `personal-desktop`'s `my.cloudflared` tunnel + nginx `my.ingress.routes.spindle`
  with WebSocket proxying enabled, serving `/.well-known/did.json`,
  `/.well-known/openid-configuration`, `/jwks`, XRPC, and log streaming.
- **OpenBao secrets (zero SOPS):**
  - `my.openbao.agent` renders Spindle's two EC P-256 keys (`spindle-key`,
    `spindle-oidc-key`) and `personal-desktop`'s Cloudflare tunnel token
    (`cloudflared-token`) from `kv/hosts/personal-desktop/*` on `teeny`.
  - `spindle-openbao-proxy.service` runs `bao proxy` on `127.0.0.1:8210`,
    authenticating to OpenBao on `teeny` via `ts-whois-jwt`, and backs
    Spindle's native `server.secrets.provider = "openbao"` (`spindle/` KV v2
    mount).
- **OIDC federation to AWS (`sts.amazonaws.com`):**
  - Spindle signs ES256 `$TANGLED_ID_TOKEN` JWTs (`iss = https://spindle.williscloud.org`,
    `sub = <repoDID>:<ref>`) for trusted branch workflows declaring
    `audience: sts.amazonaws.com`.
  - `terranix/aws-state.nix` provisions the `https://spindle.williscloud.org`
    AWS IAM OIDC provider and, once `stateSettings.waybookRepoDid` is set, the
    least-privilege `WaybookTofuPlan` and `WaybookTofuApply` roles pinned to
    `<waybookRepoDID>:refs/heads/main`.

## First-time bootstrap

1. **Apply `terranix/openbao.nix`** so the `spindle/` KV v2 mount exists and
   `host-personal-desktop` has access to it:

   ```sh
   bao login -method=oidc
   export VAULT_ADDR="https://teeny.tailfba7c.ts.net"
   export VAULT_TOKEN="$(bao print token)"
   nix run .#openbao.plan
   nix run .#openbao.apply
   ```

2. **Generate Spindle's two EC P-256 keys and store them in OpenBao** (plus
   `personal-desktop`'s Cloudflare tunnel token once `tofu-apply` creates the
   `personal-desktop` tunnel):

   ```sh
   umask 077
   tmp="$(mktemp -d)"
   openssl ecparam -name prime256v1 -genkey -noout -out "$tmp/spindle-key.pem"
   openssl ecparam -name prime256v1 -genkey -noout -out "$tmp/spindle-oidc.pem"

   bao kv put kv/hosts/personal-desktop/spindle \
     key=@"$tmp/spindle-key.pem" \
     oidc-key=@"$tmp/spindle-oidc.pem"
   rm -rf "$tmp"

   # After Cloudflare apply creates the personal-desktop tunnel:
   # bao kv put kv/hosts/personal-desktop/cloudflared token="<tunnel-token>"
   ```

3. **Switch `personal-desktop`** and verify the public endpoints:

   ```sh
   sudo systemctl status spindle-openbao-proxy.service spindle.service cloudflared-tunnel.service
   curl -fsS https://spindle.williscloud.org/.well-known/did.json
   curl -fsS https://spindle.williscloud.org/.well-known/openid-configuration
   curl -fsS https://spindle.williscloud.org/jwks
   ```

4. **Register the Spindle on Tangled** (`spindle.williscloud.org`) and attach
   it to your private `waybook` repository, then add the repository's deploy
   secrets (`CLOUDFLARE_API_TOKEN`, plus optional Amazon Location AWS keys) via
   Tangled's repository secrets UI (which stores them in OpenBao under
   `spindle/`).

5. **Wire AWS OIDC roles for `waybook`:**
   - Apply `terranix/aws-state.nix` once to register the
     `https://spindle.williscloud.org` OIDC provider in AWS.
   - Once the repo DID is visible (e.g. from `spindle` logs or DB on the first
     CI run), set `stateSettings.waybookRepoDid = "did:plc:..."` in `flake.nix`
     and re-apply `terranix/aws-state.nix` to create `WaybookTofuPlan` and
     `WaybookTofuApply`.

## Security boundary

- `admission = "closed"` rejects every repository not owned by `owner` or
  explicitly added to the allow-list.
- MicroVMs enforce `netguard`, blocking RFC 1918 and Tailscale CGNAT
  (`100.64.0.0/10`) from guest workflows so CI code cannot talk to OpenBao or
  other tailnet hosts directly.
- `spindle-openbao-proxy` binds loopback only (`127.0.0.1:8210`).
- Only trusted branch pushes receive Spindle secrets and `$TANGLED_ID_TOKEN`;
  fork/patch pull requests receive neither.
