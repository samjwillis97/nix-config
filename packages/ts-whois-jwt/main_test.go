package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/tailcfg"
)

func newTestSigner(t *testing.T, grace time.Duration) (*Signer, string) {
	t.Helper()
	keyFile := filepath.Join(t.TempDir(), "signing-key.pem")
	signer, err := LoadOrCreateSigner(keyFile, grace)
	if err != nil {
		t.Fatalf("LoadOrCreateSigner() error = %v", err)
	}
	return signer, keyFile
}

func verifyJWTWithJWKS(t *testing.T, token string, jwks JWKS) (map[string]any, Claims) {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("expected 3 JWT parts, got %d", len(parts))
	}

	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		t.Fatalf("decode header: %v", err)
	}
	var header map[string]any
	if err := json.Unmarshal(headerBytes, &header); err != nil {
		t.Fatalf("unmarshal header: %v", err)
	}
	if header["alg"] != "ES256" {
		t.Fatalf("expected alg ES256, got %v", header["alg"])
	}
	if header["typ"] != "JWT" {
		t.Fatalf("expected typ JWT, got %v", header["typ"])
	}
	kid, _ := header["kid"].(string)
	if kid == "" {
		t.Fatal("missing kid in JWT header")
	}

	var matched *JWK
	for i := range jwks.Keys {
		if jwks.Keys[i].Kid == kid {
			matched = &jwks.Keys[i]
			break
		}
	}
	if matched == nil {
		t.Fatalf("kid %q not found in JWKS (%d keys)", kid, len(jwks.Keys))
	}

	pub := jwkToPublicKey(t, *matched)
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		t.Fatalf("decode signature: %v", err)
	}
	if len(sig) != 64 {
		t.Fatalf("expected 64-byte ES256 signature, got %d", len(sig))
	}
	r := new(big.Int).SetBytes(sig[:32])
	s := new(big.Int).SetBytes(sig[32:])
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if !ecdsa.Verify(pub, digest[:], r, s) {
		t.Fatal("ES256 signature verification failed")
	}

	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode payload: %v", err)
	}
	var raw map[string]any
	if err := json.Unmarshal(payloadBytes, &raw); err != nil {
		t.Fatalf("unmarshal raw payload: %v", err)
	}
	var claims Claims
	if err := json.Unmarshal(payloadBytes, &claims); err != nil {
		t.Fatalf("unmarshal claims: %v", err)
	}
	return raw, claims
}

func jwkToPublicKey(t *testing.T, jwk JWK) *ecdsa.PublicKey {
	t.Helper()
	if jwk.Kty != "EC" || jwk.Crv != "P-256" || jwk.Use != "sig" || jwk.Alg != "ES256" {
		t.Fatalf("unexpected JWK metadata: %+v", jwk)
	}
	xb, err := base64.RawURLEncoding.DecodeString(jwk.X)
	if err != nil {
		t.Fatalf("decode jwk.x: %v", err)
	}
	yb, err := base64.RawURLEncoding.DecodeString(jwk.Y)
	if err != nil {
		t.Fatalf("decode jwk.y: %v", err)
	}
	if len(xb) != 32 || len(yb) != 32 {
		t.Fatalf("expected 32-byte coordinates, got x=%d y=%d", len(xb), len(yb))
	}
	pub := &ecdsa.PublicKey{
		Curve: elliptic.P256(),
		X:     new(big.Int).SetBytes(xb),
		Y:     new(big.Int).SetBytes(yb),
	}
	if !pub.Curve.IsOnCurve(pub.X, pub.Y) {
		t.Fatal("JWK public key is not on P-256")
	}
	return pub
}

func fetchJWKS(t *testing.T, h http.Handler) JWKS {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/.well-known/jwks.json", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("JWKS status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var jwks JWKS
	if err := json.Unmarshal(rec.Body.Bytes(), &jwks); err != nil {
		t.Fatalf("decode JWKS: %v", err)
	}
	return jwks
}

func TestSignerPersistenceAndPermissions(t *testing.T) {
	signer, keyFile := newTestSigner(t, 5*time.Minute)
	info, err := os.Stat(keyFile)
	if err != nil {
		t.Fatalf("stat key file: %v", err)
	}
	if got := info.Mode().Perm(); got != 0o600 {
		t.Fatalf("key file mode = %04o, want 0600", got)
	}

	reloaded, err := LoadOrCreateSigner(keyFile, 5*time.Minute)
	if err != nil {
		t.Fatalf("reload signer: %v", err)
	}
	if reloaded.ActiveKID() != signer.ActiveKID() {
		t.Fatalf("reloaded kid = %q, want %q", reloaded.ActiveKID(), signer.ActiveKID())
	}

	if err := os.Chmod(keyFile, 0o644); err != nil {
		t.Fatalf("chmod key file: %v", err)
	}
	if _, err := LoadOrCreateSigner(keyFile, 5*time.Minute); err == nil {
		t.Fatal("expected error for overly permissive key file mode 0644")
	}
}

func TestSignerRotationGraceWindow(t *testing.T) {
	now := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	signer, keyFile := newTestSigner(t, 2*time.Minute)

	oldToken, oldKID, err := signer.Sign(Claims{
		Iss: "https://ts-whois-jwt.example.ts.net",
		Sub: "teeny",
		Aud: "openbao",
		Iat: now.Unix(),
		Nbf: now.Unix(),
		Exp: now.Add(time.Minute).Unix(),
		Jti: "abc123",
	})
	if err != nil {
		t.Fatalf("Sign() error = %v", err)
	}

	gotOld, newKID, err := signer.Rotate(now)
	if err != nil {
		t.Fatalf("Rotate() error = %v", err)
	}
	if gotOld != oldKID || newKID == oldKID {
		t.Fatalf("unexpected rotated kids: old=%q new=%q (prev=%q)", gotOld, newKID, oldKID)
	}

	// Within grace period: both keys published and old token verifies.
	jwksDuring := signer.JWKS(now.Add(time.Minute))
	if len(jwksDuring.Keys) != 2 {
		t.Fatalf("expected 2 keys during grace window, got %d", len(jwksDuring.Keys))
	}
	if jwksDuring.Keys[0].Kid != newKID || jwksDuring.Keys[1].Kid != oldKID {
		t.Fatalf("unexpected key order: %+v", jwksDuring.Keys)
	}
	verifyJWTWithJWKS(t, oldToken, jwksDuring)

	// Reload from disk preserves the previous key while unexpired.
	reloaded, err := LoadOrCreateSigner(keyFile, 2*time.Minute)
	if err != nil {
		t.Fatalf("reload signer: %v", err)
	}
	if reloaded.ActiveKID() != newKID {
		t.Fatalf("reloaded active kid = %q, want %q", reloaded.ActiveKID(), newKID)
	}

	// After grace period: only the active key remains.
	jwksAfter := signer.JWKS(now.Add(3 * time.Minute))
	if len(jwksAfter.Keys) != 1 || jwksAfter.Keys[0].Kid != newKID {
		t.Fatalf("expected only new key after grace period, got %+v", jwksAfter.Keys)
	}
}

func TestTaggedAndUserNodeClaims(t *testing.T) {
	now := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	signer, _ := newTestSigner(t, 5*time.Minute)

	peers := map[string]*apitype.WhoIsResponse{
		"100.64.0.10:54321": {
			Node: &tailcfg.Node{
				ID:        42,
				StableID:  "nTeenY123",
				Name:      "teeny.tail1234.ts.net.",
				Tags:      []string{"tag:server", "tag:openbao", "tag:server"},
				Addresses: []netip.Prefix{netip.MustParsePrefix("100.64.0.10/32")},
			},
			UserProfile: &tailcfg.UserProfile{
				LoginName: "tagged-devices",
			},
		},
		"100.64.0.20:12345": {
			Node: &tailcfg.Node{
				ID:       99,
				StableID: "nDeskTop456",
				Name:     "personal-desktop.tail1234.ts.net.",
			},
			UserProfile: &tailcfg.UserProfile{
				LoginName: "sam@example.com",
			},
		},
	}

	srv, err := NewIssuerServer(IssuerConfig{
		Signer: signer,
		WhoIs: func(_ context.Context, remoteAddr string) (*apitype.WhoIsResponse, error) {
			who, ok := peers[remoteAddr]
			if !ok {
				return nil, errors.New("unknown peer")
			}
			return who, nil
		},
		Issuer:          "https://ts-whois-jwt.tail1234.ts.net",
		DefaultAudience: "openbao",
		TTL:             60 * time.Second,
		Now:             func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("NewIssuerServer() error = %v", err)
	}

	tsHandler := srv.TSNetHandler()
	jwks := fetchJWKS(t, srv.JWKSHandler("http://127.0.0.1:8205/.well-known/jwks.json"))

	// Tagged node.
	req := httptest.NewRequest(http.MethodGet, "/token", nil)
	req.RemoteAddr = "100.64.0.10:54321"
	rec := httptest.NewRecorder()
	tsHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("tagged /token status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", rec.Header().Get("Cache-Control"))
	}
	var resp TokenResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal TokenResponse: %v", err)
	}
	if resp.TokenType != "Bearer" || resp.ExpiresIn != 60 || resp.Sub != "teeny" || resp.Aud != "openbao" {
		t.Fatalf("unexpected TokenResponse: %+v", resp)
	}
	raw, claims := verifyJWTWithJWKS(t, resp.Token, jwks)
	if claims.Iss != "https://ts-whois-jwt.tail1234.ts.net" {
		t.Fatalf("iss = %q", claims.Iss)
	}
	if claims.Sub != "teeny" || claims.TailscaleNodeName != "teeny.tail1234.ts.net" || claims.TailscaleNodeID != "nTeenY123" {
		t.Fatalf("unexpected node claims: %+v", claims)
	}
	if !reflect.DeepEqual(claims.TailscaleTags, []string{"tag:openbao", "tag:server"}) {
		t.Fatalf("tags = %v", claims.TailscaleTags)
	}
	if _, hasUser := raw["tailscale_user"]; hasUser {
		t.Fatalf("tagged node should omit tailscale_user, got %v", raw["tailscale_user"])
	}
	if claims.TailscaleIP != "100.64.0.10" {
		t.Fatalf("ip = %q, want 100.64.0.10", claims.TailscaleIP)
	}
	if claims.Iat != now.Unix() || claims.Nbf != now.Unix() || claims.Exp != now.Add(60*time.Second).Unix() {
		t.Fatalf("unexpected timestamps: iat=%d nbf=%d exp=%d", claims.Iat, claims.Nbf, claims.Exp)
	}
	if len(claims.Jti) != 32 {
		t.Fatalf("expected 32-char hex jti, got %q", claims.Jti)
	}

	// Untagged user-owned node with ?format=raw.
	req2 := httptest.NewRequest(http.MethodGet, "/token?format=raw", nil)
	req2.RemoteAddr = "100.64.0.20:12345"
	rec2 := httptest.NewRecorder()
	tsHandler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("user /token status = %d, body = %s", rec2.Code, rec2.Body.String())
	}
	rawToken := rec2.Body.String()
	if strings.HasSuffix(rawToken, "\n") {
		t.Fatal("raw token must not have trailing newline")
	}
	raw2, claims2 := verifyJWTWithJWKS(t, rawToken, jwks)
	if claims2.Sub != "personal-desktop" || claims2.TailscaleUser != "sam@example.com" {
		t.Fatalf("unexpected user claims: %+v", claims2)
	}
	tagsVal, ok := raw2["tailscale_tags"].([]any)
	if !ok || len(tagsVal) != 0 {
		t.Fatalf("expected empty JSON array for tailscale_tags, got %#v", raw2["tailscale_tags"])
	}
	if claims2.TailscaleIP != "100.64.0.20" {
		t.Fatalf("ip = %q, want 100.64.0.20", claims2.TailscaleIP)
	}
}

func TestRejectedPeersAndTamperedSignature(t *testing.T) {
	signer, _ := newTestSigner(t, 5*time.Minute)
	cases := []struct {
		name string
		who  *apitype.WhoIsResponse
		err  error
	}{
		{name: "whois error", err: errors.New("not a tailnet IP")},
		{name: "nil response", who: nil},
		{name: "nil node", who: &apitype.WhoIsResponse{}},
		{name: "expired node", who: &apitype.WhoIsResponse{Node: &tailcfg.Node{ID: 1, Name: "old.ts.net.", Expired: true}}},
		{name: "empty name", who: &apitype.WhoIsResponse{Node: &tailcfg.Node{ID: 1}}},
		{name: "empty id", who: &apitype.WhoIsResponse{Node: &tailcfg.Node{Name: "noid.ts.net."}}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv, err := NewIssuerServer(IssuerConfig{
				Signer: signer,
				WhoIs: func(_ context.Context, _ string) (*apitype.WhoIsResponse, error) {
					return tc.who, tc.err
				},
				Issuer: "https://ts-whois-jwt.tail1234.ts.net",
			})
			if err != nil {
				t.Fatalf("NewIssuerServer() error = %v", err)
			}
			req := httptest.NewRequest(http.MethodGet, "/token", nil)
			req.RemoteAddr = "192.0.2.1:5000"
			rec := httptest.NewRecorder()
			srv.TSNetHandler().ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("status = %d, want 403; body = %s", rec.Code, rec.Body.String())
			}
		})
	}

	// Verify tampered payload fails signature check.
	token, _, err := signer.Sign(Claims{Iss: "https://x", Sub: "teeny", Aud: "openbao"})
	if err != nil {
		t.Fatalf("Sign() error = %v", err)
	}
	parts := strings.Split(token, ".")
	tamperedPayload := base64.RawURLEncoding.EncodeToString([]byte(`{"iss":"https://x","sub":"admin","aud":"openbao"}`))
	pub := jwkToPublicKey(t, signer.JWKS(time.Now().UTC()).Keys[0])
	sig, _ := base64.RawURLEncoding.DecodeString(parts[2])
	digest := sha256.Sum256([]byte(parts[0] + "." + tamperedPayload))
	if ecdsa.Verify(pub, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("tampered JWT must fail signature verification")
	}
}

func TestAudienceEnforcement(t *testing.T) {
	signer, _ := newTestSigner(t, 5*time.Minute)
	srv, err := NewIssuerServer(IssuerConfig{
		Signer: signer,
		WhoIs: func(_ context.Context, _ string) (*apitype.WhoIsResponse, error) {
			return &apitype.WhoIsResponse{
				Node: &tailcfg.Node{ID: 7, StableID: "n7", Name: "staging-vm.tail1234.ts.net."},
			}, nil
		},
		Issuer:           "https://ts-whois-jwt.tail1234.ts.net",
		DefaultAudience:  "openbao",
		AllowedAudiences: []string{"openbao", "staging-api"},
		TTL:              30 * time.Second,
	})
	if err != nil {
		t.Fatalf("NewIssuerServer() error = %v", err)
	}
	h := srv.TSNetHandler()
	jwks := fetchJWKS(t, h)

	// Query parameter.
	req := httptest.NewRequest(http.MethodGet, "/token?aud=staging-api", nil)
	req.RemoteAddr = "100.64.0.7:4000"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("allowed query aud status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var resp TokenResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	_, claims := verifyJWTWithJWKS(t, resp.Token, jwks)
	if claims.Aud != "staging-api" || claims.Exp-claims.Iat != 30 {
		t.Fatalf("unexpected claims: %+v", claims)
	}

	// POST JSON body.
	reqJSON := httptest.NewRequest(http.MethodPost, "/token", strings.NewReader(`{"aud":"openbao"}`))
	reqJSON.Header.Set("Content-Type", "application/json")
	reqJSON.RemoteAddr = "100.64.0.7:4000"
	recJSON := httptest.NewRecorder()
	h.ServeHTTP(recJSON, reqJSON)
	if recJSON.Code != http.StatusOK {
		t.Fatalf("POST JSON status = %d, body = %s", recJSON.Code, recJSON.Body.String())
	}

	// POST form body.
	reqForm := httptest.NewRequest(http.MethodPost, "/token", strings.NewReader("audience=staging-api"))
	reqForm.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	reqForm.RemoteAddr = "100.64.0.7:4000"
	recForm := httptest.NewRecorder()
	h.ServeHTTP(recForm, reqForm)
	if recForm.Code != http.StatusOK {
		t.Fatalf("POST form status = %d, body = %s", recForm.Code, recForm.Body.String())
	}

	// Disallowed audience.
	reqBad := httptest.NewRequest(http.MethodGet, "/token?aud=evil", nil)
	reqBad.RemoteAddr = "100.64.0.7:4000"
	recBad := httptest.NewRecorder()
	h.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("disallowed aud status = %d, want 400", recBad.Code)
	}

	// Invalid TTL rejected.
	if _, err := NewIssuerServer(IssuerConfig{Signer: signer, TTL: 2 * time.Hour}); err == nil {
		t.Fatal("expected error for ttl > 1h")
	}
	// Default audience missing from allowlist rejected.
	if _, err := NewIssuerServer(IssuerConfig{
		Signer:           signer,
		DefaultAudience:  "openbao",
		AllowedAudiences: []string{"other"},
	}); err == nil {
		t.Fatal("expected error when default audience not in allowlist")
	}
}

func TestDiscoveryJWKSAndLoopbackIsolation(t *testing.T) {
	signer, _ := newTestSigner(t, 5*time.Minute)
	srv, err := NewIssuerServer(IssuerConfig{
		Signer: signer,
		WhoIs: func(_ context.Context, _ string) (*apitype.WhoIsResponse, error) {
			return &apitype.WhoIsResponse{
				Node: &tailcfg.Node{ID: 1, StableID: "n1", Name: "teeny.tail1234.ts.net."},
			}, nil
		},
		DefaultAudience: "openbao",
	})
	if err != nil {
		t.Fatalf("NewIssuerServer() error = %v", err)
	}

	loopback := srv.JWKSHandler("http://127.0.0.1:8205/.well-known/jwks.json")

	// Healthz works immediately.
	healthReq := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	healthRec := httptest.NewRecorder()
	loopback.ServeHTTP(healthRec, healthReq)
	if healthRec.Code != http.StatusOK {
		t.Fatalf("healthz status = %d", healthRec.Code)
	}

	// Discovery returns 503 until issuer is initialized.
	discReq := httptest.NewRequest(http.MethodGet, "/.well-known/openid-configuration", nil)
	discRec := httptest.NewRecorder()
	loopback.ServeHTTP(discRec, discReq)
	if discRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("uninitialized discovery status = %d, want 503", discRec.Code)
	}

	// /token must NOT exist on the loopback listener.
	tokReq := httptest.NewRequest(http.MethodGet, "/token", nil)
	tokRec := httptest.NewRecorder()
	loopback.ServeHTTP(tokRec, tokReq)
	if tokRec.Code != http.StatusNotFound {
		t.Fatalf("loopback /token status = %d, want 404", tokRec.Code)
	}

	// Once issuer is set, loopback discovery uses the loopback jwks_uri while
	// tsnet discovery uses the issuer URL.
	srv.SetIssuer("https://ts-whois-jwt.tail1234.ts.net/")
	discRec2 := httptest.NewRecorder()
	loopback.ServeHTTP(discRec2, httptest.NewRequest(http.MethodGet, "/.well-known/openid-configuration", nil))
	if discRec2.Code != http.StatusOK {
		t.Fatalf("discovery status = %d, body = %s", discRec2.Code, discRec2.Body.String())
	}
	var doc OIDCDiscovery
	if err := json.Unmarshal(discRec2.Body.Bytes(), &doc); err != nil {
		t.Fatalf("unmarshal discovery: %v", err)
	}
	if doc.Issuer != "https://ts-whois-jwt.tail1234.ts.net" {
		t.Fatalf("issuer = %q", doc.Issuer)
	}
	if doc.JwksURI != "http://127.0.0.1:8205/.well-known/jwks.json" {
		t.Fatalf("loopback jwks_uri = %q", doc.JwksURI)
	}
	if !reflect.DeepEqual(doc.IDTokenSigningAlgValuesSupported, []string{"ES256"}) {
		t.Fatalf("algs = %v", doc.IDTokenSigningAlgValuesSupported)
	}

	tsDiscRec := httptest.NewRecorder()
	srv.TSNetHandler().ServeHTTP(tsDiscRec, httptest.NewRequest(http.MethodGet, "/.well-known/openid-configuration", nil))
	var tsDoc OIDCDiscovery
	if err := json.Unmarshal(tsDiscRec.Body.Bytes(), &tsDoc); err != nil {
		t.Fatalf("unmarshal tsnet discovery: %v", err)
	}
	if tsDoc.JwksURI != "https://ts-whois-jwt.tail1234.ts.net/.well-known/jwks.json" {
		t.Fatalf("tsnet jwks_uri = %q", tsDoc.JwksURI)
	}

	// Wrong HTTP method returns 405.
	postJWKS := httptest.NewRecorder()
	loopback.ServeHTTP(postJWKS, httptest.NewRequest(http.MethodPost, "/.well-known/jwks.json", nil))
	if postJWKS.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST jwks status = %d, want 405", postJWKS.Code)
	}
	delToken := httptest.NewRecorder()
	srv.TSNetHandler().ServeHTTP(delToken, httptest.NewRequest(http.MethodDelete, "/token", nil))
	if delToken.Code != http.StatusMethodNotAllowed {
		t.Fatalf("DELETE /token status = %d, want 405", delToken.Code)
	}
}

func TestConfigAndAuthKey(t *testing.T) {
	t.Setenv("TS_WHOIS_JWT_HOSTNAME", "env-host")
	t.Setenv("TS_WHOIS_JWT_TTL", "90s")
	t.Setenv("TS_WHOIS_JWT_ALLOWED_AUDIENCES", "openbao, extra ")
	t.Setenv("TS_WHOIS_JWT_USE_TLS", "false")

	cfg, err := parseConfig([]string{"-hostname", "flag-host"})
	if err != nil {
		t.Fatalf("parseConfig() error = %v", err)
	}
	if cfg.hostname != "flag-host" {
		t.Fatalf("hostname = %q, want flag-host", cfg.hostname)
	}
	if cfg.ttl != 90*time.Second {
		t.Fatalf("ttl = %s, want 90s", cfg.ttl)
	}
	if cfg.useTLS || cfg.tsnetListen != ":80" {
		t.Fatalf("unexpected TLS/listen: useTLS=%v listen=%q", cfg.useTLS, cfg.tsnetListen)
	}
	if !reflect.DeepEqual(cfg.allowedAudiences, []string{"openbao", "extra"}) {
		t.Fatalf("allowedAudiences = %v", cfg.allowedAudiences)
	}
	if cfg.keyFile != "/var/lib/ts-whois-jwt/signing-key.pem" {
		t.Fatalf("keyFile = %q", cfg.keyFile)
	}
	if cfg.jwksURI != "http://127.0.0.1:8205/.well-known/jwks.json" {
		t.Fatalf("jwksURI = %q", cfg.jwksURI)
	}

	keyPath := filepath.Join(t.TempDir(), "authkey")
	if err := os.WriteFile(keyPath, []byte("tskey-auth-test\n"), 0o600); err != nil {
		t.Fatalf("write authkey: %v", err)
	}
	got, err := readAuthKey(keyPath)
	if err != nil || got != "tskey-auth-test" {
		t.Fatalf("readAuthKey(file) = %q, %v", got, err)
	}

	emptyPath := filepath.Join(t.TempDir(), "empty")
	_ = os.WriteFile(emptyPath, []byte("  \n"), 0o600)
	if _, err := readAuthKey(emptyPath); err == nil {
		t.Fatal("expected error for empty authkey file")
	}

	t.Setenv("TS_AUTHKEY", "tskey-env-fallback")
	gotEnv, err := readAuthKey("")
	if err != nil || gotEnv != "tskey-env-fallback" {
		t.Fatalf("readAuthKey(env) = %q, %v", gotEnv, err)
	}
}
