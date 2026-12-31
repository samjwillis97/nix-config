package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"tailscale.com/client/tailscale/apitype"
)

// WhoIsFunc resolves a Tailscale peer identity from a connection's remote address.
type WhoIsFunc func(ctx context.Context, remoteAddr string) (*apitype.WhoIsResponse, error)

// Claims contains the JWT claims issued by ts-whois-jwt.
type Claims struct {
	Iss               string   `json:"iss"`
	Sub               string   `json:"sub"`
	Aud               string   `json:"aud"`
	Iat               int64    `json:"iat"`
	Nbf               int64    `json:"nbf"`
	Exp               int64    `json:"exp"`
	Jti               string   `json:"jti"`
	TailscaleNodeName string   `json:"tailscale_node_name"`
	TailscaleNodeID   string   `json:"tailscale_node_id"`
	TailscaleTailnet  string   `json:"tailscale_tailnet"`
	TailscaleTags     []string `json:"tailscale_tags"`
	TailscaleUser     string   `json:"tailscale_user,omitempty"`
	TailscaleIP       string   `json:"tailscale_ip,omitempty"`
}

// TokenResponse is the JSON response returned by /token.
type TokenResponse struct {
	Token     string `json:"token"`
	TokenType string `json:"token_type"`
	ExpiresIn int64  `json:"expires_in"`
	ExpiresAt string `json:"expires_at"`
	Sub       string `json:"sub"`
	Aud       string `json:"aud"`
}

// OIDCDiscovery is the OpenID Connect discovery document served at
// /.well-known/openid-configuration.
type OIDCDiscovery struct {
	Issuer                           string   `json:"issuer"`
	JwksURI                          string   `json:"jwks_uri"`
	IDTokenSigningAlgValuesSupported []string `json:"id_token_signing_alg_values_supported"`
	ResponseTypesSupported           []string `json:"response_types_supported"`
	SubjectTypesSupported            []string `json:"subject_types_supported"`
	ClaimsSupported                  []string `json:"claims_supported"`
}

var supportedClaims = []string{
	"iss",
	"sub",
	"aud",
	"iat",
	"nbf",
	"exp",
	"jti",
	"tailscale_node_name",
	"tailscale_node_id",
	"tailscale_tailnet",
	"tailscale_tags",
	"tailscale_user",
	"tailscale_ip",
}

const (
	maxTokenBodyBytes = 4096
	defaultRateLimit  = 1.0
	defaultRateBurst  = 5
	rateEntryTTL      = 10 * time.Minute
	ratePruneInterval = time.Minute
)

type rateBucket struct {
	tokens     float64
	lastRefill time.Time
	lastSeen   time.Time
}

type nodeRateLimiter struct {
	mu        sync.Mutex
	rate      float64
	burst     float64
	ttl       time.Duration
	pruneInt  time.Duration
	lastPrune time.Time
	buckets   map[string]*rateBucket
}

func newNodeRateLimiter(rate float64, burst int) *nodeRateLimiter {
	if rate <= 0 {
		rate = defaultRateLimit
	}
	if burst <= 0 {
		burst = defaultRateBurst
	}
	return &nodeRateLimiter{
		rate:     rate,
		burst:    float64(burst),
		ttl:      rateEntryTTL,
		pruneInt: ratePruneInterval,
		buckets:  make(map[string]*rateBucket),
	}
}

func (l *nodeRateLimiter) allow(nodeID string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.lastPrune.IsZero() {
		l.lastPrune = now
	} else if now.Sub(l.lastPrune) >= l.pruneInt {
		for id, b := range l.buckets {
			if now.Sub(b.lastSeen) >= l.ttl {
				delete(l.buckets, id)
			}
		}
		l.lastPrune = now
	}

	b, ok := l.buckets[nodeID]
	if !ok {
		l.buckets[nodeID] = &rateBucket{
			tokens:     l.burst - 1,
			lastRefill: now,
			lastSeen:   now,
		}
		return true
	}

	b.lastSeen = now
	if elapsed := now.Sub(b.lastRefill).Seconds(); elapsed > 0 {
		b.tokens = min(l.burst, b.tokens+elapsed*l.rate)
		b.lastRefill = now
	}
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

func normalizeTailnetSuffix(s string) string {
	return strings.Trim(strings.ToLower(strings.TrimSpace(s)), ".")
}

// IssuerConfig configures an IssuerServer.
type IssuerConfig struct {
	Signer           *Signer
	WhoIs            WhoIsFunc
	Issuer           string
	TailnetSuffix    string
	DefaultAudience  string
	AllowedAudiences []string
	TTL              time.Duration
	RateLimit        float64
	RateBurst        int
	Logger           *slog.Logger
	Now              func() time.Time
}

// IssuerServer implements the HTTP handlers for JWKS/OIDC discovery and
// Tailscale WhoIs token issuance.
type IssuerServer struct {
	signer        *Signer
	whoIs         WhoIsFunc
	issuerMu      sync.RWMutex
	issuer        string
	tailnetSuffix string
	defaultAud    string
	allowedAuds   map[string]struct{}
	ttl           time.Duration
	limiter       *nodeRateLimiter
	logger        *slog.Logger
	now           func() time.Time
}

// NewIssuerServer validates cfg and constructs an IssuerServer.
func NewIssuerServer(cfg IssuerConfig) (*IssuerServer, error) {
	if cfg.Signer == nil {
		return nil, errors.New("signer is required")
	}
	defaultAud := strings.TrimSpace(cfg.DefaultAudience)
	if defaultAud == "" {
		defaultAud = "openbao"
	}
	ttl := cfg.TTL
	if ttl <= 0 {
		ttl = 60 * time.Second
	}
	if ttl < time.Second || ttl > time.Hour {
		return nil, fmt.Errorf("ttl %s must be between 1s and 1h", ttl)
	}

	allowed := make(map[string]struct{})
	if len(cfg.AllowedAudiences) == 0 {
		allowed[defaultAud] = struct{}{}
	} else {
		for _, a := range cfg.AllowedAudiences {
			trimmed := strings.TrimSpace(a)
			if trimmed != "" {
				allowed[trimmed] = struct{}{}
			}
		}
		if len(allowed) == 0 {
			return nil, errors.New("at least one allowed audience is required")
		}
	}
	if _, ok := allowed[defaultAud]; !ok {
		return nil, fmt.Errorf("default audience %q is not in allowed audiences", defaultAud)
	}

	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}

	return &IssuerServer{
		signer:        cfg.Signer,
		whoIs:         cfg.WhoIs,
		issuer:        strings.TrimRight(strings.TrimSpace(cfg.Issuer), "/"),
		tailnetSuffix: normalizeTailnetSuffix(cfg.TailnetSuffix),
		defaultAud:    defaultAud,
		allowedAuds:   allowed,
		ttl:           ttl,
		limiter:       newNodeRateLimiter(cfg.RateLimit, cfg.RateBurst),
		logger:        logger,
		now:           nowFn,
	}, nil
}

// SetIssuer sets the issuer URL after tsnet learns its MagicDNS name.
func (s *IssuerServer) SetIssuer(issuer string) {
	s.issuerMu.Lock()
	defer s.issuerMu.Unlock()
	s.issuer = strings.TrimRight(strings.TrimSpace(issuer), "/")
}

// Issuer returns the currently configured issuer URL.
func (s *IssuerServer) Issuer() string {
	s.issuerMu.RLock()
	defer s.issuerMu.RUnlock()
	return s.issuer
}

// SetTailnetSuffix sets the expected MagicDNS tailnet suffix after tsnet comes up.
func (s *IssuerServer) SetTailnetSuffix(suffix string) {
	s.issuerMu.Lock()
	defer s.issuerMu.Unlock()
	s.tailnetSuffix = normalizeTailnetSuffix(suffix)
}

// TailnetSuffix returns the configured MagicDNS tailnet suffix.
func (s *IssuerServer) TailnetSuffix() string {
	s.issuerMu.RLock()
	defer s.issuerMu.RUnlock()
	return s.tailnetSuffix
}

// JWKSHandler returns the handler intended for the loopback listener.
// It intentionally does NOT expose /token so even local processes must
// authenticate over WireGuard via tsnet.
func (s *IssuerServer) JWKSHandler(jwksURI string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.handleHealthz)
	mux.HandleFunc("/.well-known/jwks.json", s.handleJWKS)
	mux.HandleFunc("/.well-known/openid-configuration", s.makeDiscoveryHandler(jwksURI))
	return withSecurityHeaders(mux)
}

// TSNetHandler returns the handler exposed on the tailnet via tsnet.
func (s *IssuerServer) TSNetHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.handleHealthz)
	mux.HandleFunc("/.well-known/jwks.json", s.handleJWKS)
	mux.HandleFunc("/.well-known/openid-configuration", s.makeDiscoveryHandler(""))
	mux.HandleFunc("/token", s.handleToken)
	return withSecurityHeaders(mux)
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

func (s *IssuerServer) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeMethodNotAllowed(w, "GET, HEAD")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *IssuerServer) handleJWKS(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeMethodNotAllowed(w, "GET, HEAD")
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	writeJSON(w, http.StatusOK, s.signer.JWKS(s.now()))
}

func (s *IssuerServer) makeDiscoveryHandler(overrideJWKSURI string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeMethodNotAllowed(w, "GET, HEAD")
			return
		}
		issuer := s.Issuer()
		if issuer == "" {
			writeJSONError(w, http.StatusServiceUnavailable, "issuer is not yet initialized")
			return
		}
		jwksURI := strings.TrimSpace(overrideJWKSURI)
		if jwksURI == "" {
			jwksURI = issuer + "/.well-known/jwks.json"
		}
		doc := OIDCDiscovery{
			Issuer:                           issuer,
			JwksURI:                          jwksURI,
			IDTokenSigningAlgValuesSupported: []string{jwtAlg},
			ResponseTypesSupported:           []string{"id_token"},
			SubjectTypesSupported:            []string{"public"},
			ClaimsSupported:                  slices.Clone(supportedClaims),
		}
		w.Header().Set("Cache-Control", "public, max-age=300")
		writeJSON(w, http.StatusOK, doc)
	}
}

func (s *IssuerServer) handleToken(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		writeMethodNotAllowed(w, "GET, POST")
		return
	}

	issuer := s.Issuer()
	if issuer == "" {
		writeJSONError(w, http.StatusServiceUnavailable, "issuer is not yet initialized")
		return
	}
	tailnetSuffix := s.TailnetSuffix()
	if tailnetSuffix == "" {
		writeJSONError(w, http.StatusServiceUnavailable, "tailnet suffix is not yet initialized")
		return
	}
	if s.whoIs == nil {
		writeJSONError(w, http.StatusInternalServerError, "WhoIs verifier is not configured")
		return
	}

	aud, statusCode, err := s.parseAudience(w, r)
	if err != nil {
		writeJSONError(w, statusCode, err.Error())
		return
	}

	who, err := s.whoIs(r.Context(), r.RemoteAddr)
	if err != nil {
		s.logger.Warn("rejected token request: whois failed", "remote_addr", r.RemoteAddr, "error", err)
		writeJSONError(w, http.StatusForbidden, "peer is not a verified tailnet node")
		return
	}

	peer, err := extractPeerIdentity(who, r.RemoteAddr, tailnetSuffix)
	if err != nil {
		s.logger.Warn("rejected token request: invalid peer identity", "remote_addr", r.RemoteAddr, "error", err)
		writeJSONError(w, http.StatusForbidden, err.Error())
		return
	}

	now := s.now().UTC()
	if !s.limiter.allow(peer.nodeID, now) {
		s.logger.Warn("rejected token request: rate limited", "node_id", peer.nodeID, "node_name", peer.nodeName)
		w.Header().Set("Retry-After", "1")
		writeJSONError(w, http.StatusTooManyRequests, "rate limit exceeded")
		return
	}

	jti, err := generateJTI()
	if err != nil {
		s.logger.Error("failed to generate jti", "error", err)
		writeJSONError(w, http.StatusInternalServerError, "failed to generate token ID")
		return
	}

	exp := now.Add(s.ttl)
	claims := Claims{
		Iss:               issuer,
		Sub:               peer.sub,
		Aud:               aud,
		Iat:               now.Unix(),
		Nbf:               now.Unix(),
		Exp:               exp.Unix(),
		Jti:               jti,
		TailscaleNodeName: peer.nodeName,
		TailscaleNodeID:   peer.nodeID,
		TailscaleTailnet:  peer.tailnet,
		TailscaleTags:     peer.tags,
		TailscaleUser:     peer.user,
		TailscaleIP:       peer.ip,
	}

	token, kid, err := s.signer.Sign(claims)
	if err != nil {
		s.logger.Error("failed to sign token", "sub", peer.sub, "error", err)
		writeJSONError(w, http.StatusInternalServerError, "failed to sign token")
		return
	}

	s.logger.Info("issued token",
		"sub", peer.sub,
		"aud", aud,
		"kid", kid,
		"jti", jti,
		"node_name", peer.nodeName,
		"node_id", peer.nodeID,
		"tailnet", peer.tailnet,
		"tags", peer.tags,
		"user", peer.user,
		"ip", peer.ip,
		"exp", exp.Format(time.RFC3339),
	)

	if r.URL.Query().Get("format") == "raw" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, token)
		return
	}

	writeJSON(w, http.StatusOK, TokenResponse{
		Token:     token,
		TokenType: "Bearer",
		ExpiresIn: int64(s.ttl / time.Second),
		ExpiresAt: exp.Format(time.RFC3339),
		Sub:       peer.sub,
		Aud:       aud,
	})
}

func (s *IssuerServer) parseAudience(w http.ResponseWriter, r *http.Request) (string, int, error) {
	q := r.URL.Query()
	aud := strings.TrimSpace(q.Get("aud"))
	if aud == "" {
		aud = strings.TrimSpace(q.Get("audience"))
	}

	if aud == "" && r.Method == http.MethodPost && r.Body != nil {
		ct := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type")))
		if strings.HasPrefix(ct, "application/json") {
			r.Body = http.MaxBytesReader(w, r.Body, maxTokenBodyBytes)
			var body struct {
				Aud      string `json:"aud"`
				Audience string `json:"audience"`
			}
			dec := json.NewDecoder(r.Body)
			if err := dec.Decode(&body); err != nil && !errors.Is(err, io.EOF) {
				var maxBytesErr *http.MaxBytesError
				if errors.As(err, &maxBytesErr) {
					return "", http.StatusRequestEntityTooLarge, fmt.Errorf("request body exceeds %d bytes", maxTokenBodyBytes)
				}
				return "", http.StatusBadRequest, fmt.Errorf("invalid JSON request body: %w", err)
			}
			aud = strings.TrimSpace(body.Aud)
			if aud == "" {
				aud = strings.TrimSpace(body.Audience)
			}
		} else if strings.HasPrefix(ct, "application/x-www-form-urlencoded") {
			r.Body = http.MaxBytesReader(w, r.Body, maxTokenBodyBytes)
			if err := r.ParseForm(); err != nil {
				var maxBytesErr *http.MaxBytesError
				if errors.As(err, &maxBytesErr) {
					return "", http.StatusRequestEntityTooLarge, fmt.Errorf("request body exceeds %d bytes", maxTokenBodyBytes)
				}
				return "", http.StatusBadRequest, fmt.Errorf("invalid form body: %w", err)
			}
			aud = strings.TrimSpace(r.FormValue("aud"))
			if aud == "" {
				aud = strings.TrimSpace(r.FormValue("audience"))
			}
		}
	}

	if aud == "" {
		aud = s.defaultAud
	}
	if _, ok := s.allowedAuds[aud]; !ok {
		return "", http.StatusBadRequest, fmt.Errorf("audience %q is not allowed", aud)
	}
	return aud, 0, nil
}

type peerIdentity struct {
	sub      string
	nodeName string
	nodeID   string
	tailnet  string
	tags     []string
	user     string
	ip       string
}

func extractPeerIdentity(who *apitype.WhoIsResponse, remoteAddr, tailnetSuffix string) (peerIdentity, error) {
	if who == nil || who.Node == nil {
		return peerIdentity{}, errors.New("missing tailscale node identity")
	}
	node := who.Node
	if node.Expired {
		return peerIdentity{}, errors.New("tailscale node key is expired")
	}
	if node.Sharer != 0 {
		return peerIdentity{}, errors.New("shared-in tailscale nodes are not permitted")
	}
	if node.IsWireGuardOnly {
		return peerIdentity{}, errors.New("wireguard-only peers are not permitted")
	}

	tailnet := normalizeTailnetSuffix(tailnetSuffix)
	if tailnet == "" {
		return peerIdentity{}, errors.New("tailnet suffix is not configured")
	}

	// Never fall back to mutable ComputedName for authorization.
	nodeName := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(node.Name)), ".")
	if nodeName == "" {
		return peerIdentity{}, errors.New("tailscale node has empty name")
	}

	wantSuffix := "." + tailnet
	if !strings.HasSuffix(nodeName, wantSuffix) {
		return peerIdentity{}, fmt.Errorf("tailscale node %q does not belong to tailnet %q", nodeName, tailnet)
	}
	sub := strings.TrimSuffix(nodeName, wantSuffix)
	if sub == "" || strings.ContainsRune(sub, '.') || strings.ContainsAny(sub, " \t\r\n") {
		return peerIdentity{}, fmt.Errorf("tailscale node %q has invalid hostname label for tailnet %q", nodeName, tailnet)
	}

	nodeID := string(node.StableID)
	if nodeID == "" {
		if node.ID == 0 {
			return peerIdentity{}, errors.New("tailscale node has empty ID")
		}
		nodeID = strconv.FormatInt(int64(node.ID), 10)
	}

	tags := make([]string, 0, len(node.Tags))
	for _, t := range node.Tags {
		if trimmed := strings.TrimSpace(t); trimmed != "" {
			tags = append(tags, trimmed)
		}
	}
	slices.Sort(tags)
	tags = slices.Compact(tags)

	var user string
	if len(tags) == 0 && who.UserProfile != nil {
		login := strings.TrimSpace(who.UserProfile.LoginName)
		if login != "" && login != "tagged-devices" {
			user = login
		}
	}

	var ip string
	if ap, err := netip.ParseAddrPort(remoteAddr); err == nil && ap.Addr().IsValid() {
		ip = ap.Addr().Unmap().String()
	} else if len(node.Addresses) > 0 && node.Addresses[0].Addr().IsValid() {
		ip = node.Addresses[0].Addr().Unmap().String()
	}

	return peerIdentity{
		sub:      sub,
		nodeName: nodeName,
		nodeID:   nodeID,
		tailnet:  tailnet,
		tags:     tags,
		user:     user,
		ip:       ip,
	}, nil
}

func generateJTI() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func writeMethodNotAllowed(w http.ResponseWriter, allow string) {
	w.Header().Set("Allow", allow)
	writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
}
