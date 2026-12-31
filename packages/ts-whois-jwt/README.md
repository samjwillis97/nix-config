# ts-whois-jwt

Minimal `tsnet`-based Tailscale WhoIs -> ES256 JWT issuer for authenticating
tailnet nodes to OpenBao's `auth/jwt` backend with zero static tokens.

## Endpoints

| Listener                                            | Path                                                                      | Description                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Loopback (`-jwks-listen`, default `127.0.0.1:8205`) | `/.well-known/openid-configuration`                                       | OIDC discovery document                                                                      |
| Loopback                                            | `/.well-known/jwks.json`                                                  | Public JWKS (active key + rotated grace keys)                                                |
| Loopback                                            | `/healthz`                                                                | Health check (`{"status":"ok"}`)                                                             |
| `tsnet` (`-tsnet-listen`, default `:443` with TLS)  | `/token` (`GET`/`POST`)                                                   | Issues a short-lived ES256 JWT for the verified Tailscale peer (`?aud=<aud>`, `?format=raw`) |
| `tsnet`                                             | `/.well-known/openid-configuration`, `/.well-known/jwks.json`, `/healthz` | Same discovery, JWKS, and health endpoints                                                   |

`/token` is **not** exposed on the loopback listener, so every caller—including
the host running `ts-whois-jwt`—must connect over WireGuard via `tsnet`.
`-jwks-listen` strictly requires a loopback address (`127.0.0.1`, `::1`, or
`localhost`) and fails startup for wildcard or non-loopback bindings.

`/token` validates that each peer is a non-expired, non-shared, non-WireGuard-only
node with a non-empty `Node.Name` belonging strictly to the server's own
MagicDNS tailnet suffix (single host label under `<tailnet>`). POST request
bodies are capped at 4096 bytes (HTTP `413` when exceeded), responses set
`Cache-Control: no-store` and `Pragma: no-cache`, and issuance is rate-limited
per `tailscale_node_id` (default 1 req/s, burst 5, returning HTTP `429` with
`Retry-After: 1`).

## JWT Claims

Signed with **ES256** (ECDSA P-256 + SHA-256) and RFC 7638 `kid` thumbprint:

- `iss`: Issuer URL (explicit `-issuer`, or auto-derived from `tsnet` MagicDNS name)
- `sub`: Stable node hostname label (e.g. `teeny`, `personal-desktop`, `staging-vm`)
- `aud`: Requested audience validated against `-allowed-audiences` (default `openbao`)
- `iat`, `nbf`, `exp`: Issued-at, not-before, and expiry Unix timestamps (default TTL `60s`)
- `jti`: 16 random bytes (32-char lowercase hex)
- `tailscale_node_name`: Lowercase full Tailscale MagicDNS FQDN without trailing dot
- `tailscale_node_id`: `StableID` (or numeric node ID fallback)
- `tailscale_tailnet`: Expected MagicDNS tailnet suffix (e.g. `tail1234.ts.net`)
- `tailscale_tags`: Sorted deduplicated array of ACL tags (`[]` when untagged)
- `tailscale_user`: User login name (only included for untagged user-owned nodes)
- `tailscale_ip`: Verified peer Tailscale IP address

## Configuration

Every CLI flag accepts a corresponding environment variable (flag takes
precedence over env var). Auth keys are only accepted from a file or the
environment—never as a CLI argument.

| Flag                 | Env Var                          | Default                                             |
| -------------------- | -------------------------------- | --------------------------------------------------- |
| `-hostname`          | `TS_WHOIS_JWT_HOSTNAME`          | `ts-whois-jwt`                                      |
| `-state-dir`         | `TS_WHOIS_JWT_STATE_DIR`         | `/var/lib/ts-whois-jwt`                             |
| `-key-file`          | `TS_WHOIS_JWT_KEY_FILE`          | `<state-dir>/signing-key.pem`                       |
| `-ts-authkey-file`   | `TS_WHOIS_JWT_AUTHKEY_FILE`      | `""` (fallback: `TS_AUTHKEY`)                       |
| `-jwks-listen`       | `TS_WHOIS_JWT_JWKS_LISTEN`       | `127.0.0.1:8205` (must be loopback)                 |
| `-jwks-uri`          | `TS_WHOIS_JWT_JWKS_URI`          | `http://<jwks-listen>/.well-known/jwks.json`        |
| `-tsnet-listen`      | `TS_WHOIS_JWT_TSNET_LISTEN`      | `:443` (`-use-tls=true`) / `:80` (`-use-tls=false`) |
| `-use-tls`           | `TS_WHOIS_JWT_USE_TLS`           | `true`                                              |
| `-issuer`            | `TS_WHOIS_JWT_ISSUER`            | auto from `tsnet` MagicDNS                          |
| `-tailnet-suffix`    | `TS_WHOIS_JWT_TAILNET_SUFFIX`    | auto from `tsnet` status                            |
| `-default-audience`  | `TS_WHOIS_JWT_DEFAULT_AUDIENCE`  | `openbao`                                           |
| `-allowed-audiences` | `TS_WHOIS_JWT_ALLOWED_AUDIENCES` | `<default-audience>`                                |
| `-ttl`               | `TS_WHOIS_JWT_TTL`               | `60s` (`1s`–`1h`)                                   |
| `-ts-ephemeral`      | `TS_WHOIS_JWT_EPHEMERAL`         | `false`                                             |
| `-log-level`         | `TS_WHOIS_JWT_LOG_LEVEL`         | `info`                                              |

Send `SIGHUP` to rotate the signing key cleanly; `previous-jwks.json` is
persisted and synced before `signing-key.pem` is atomically replaced, and the
previous public key stays published in `/.well-known/jwks.json` for
`max(2*ttl, 5m)` so in-flight tokens continue verifying. Signing key and
previous-JWKS files are opened with `O_NOFOLLOW` and must be regular files with
mode `0600`.

## OpenBao `auth/jwt` Configuration

```hcl
path = "jwt"
jwks_url = "http://127.0.0.1:8205/.well-known/jwks.json"
bound_issuer = "https://ts-whois-jwt.<tailnet>.ts.net"
jwt_supported_algs = ["ES256"]
```
