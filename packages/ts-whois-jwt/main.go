package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
)

type config struct {
	hostname         string
	stateDir         string
	keyFile          string
	authKeyFile      string
	jwksListen       string
	jwksURI          string
	tsnetListen      string
	useTLS           bool
	issuer           string
	tailnetSuffix    string
	defaultAudience  string
	allowedAudiences []string
	ttl              time.Duration
	ephemeral        bool
	logLevel         string
}

func parseConfig(args []string) (config, error) {
	fs := flag.NewFlagSet("ts-whois-jwt", flag.ContinueOnError)

	defaultHostname := envOrDefault("TS_WHOIS_JWT_HOSTNAME", "ts-whois-jwt")
	defaultStateDir := envOrDefault("TS_WHOIS_JWT_STATE_DIR", "/var/lib/ts-whois-jwt")
	defaultKeyFile := os.Getenv("TS_WHOIS_JWT_KEY_FILE")
	defaultAuthKeyFile := os.Getenv("TS_WHOIS_JWT_AUTHKEY_FILE")
	defaultJWKSListen := envOrDefault("TS_WHOIS_JWT_JWKS_LISTEN", "127.0.0.1:8205")
	defaultJWKSURI := os.Getenv("TS_WHOIS_JWT_JWKS_URI")
	defaultTSNetListen := os.Getenv("TS_WHOIS_JWT_TSNET_LISTEN")
	defaultUseTLS, err := envBoolOrDefault("TS_WHOIS_JWT_USE_TLS", true)
	if err != nil {
		return config{}, err
	}
	defaultIssuer := os.Getenv("TS_WHOIS_JWT_ISSUER")
	defaultTailnetSuffix := os.Getenv("TS_WHOIS_JWT_TAILNET_SUFFIX")
	defaultAud := envOrDefault("TS_WHOIS_JWT_DEFAULT_AUDIENCE", "openbao")
	defaultAllowedAuds := os.Getenv("TS_WHOIS_JWT_ALLOWED_AUDIENCES")
	defaultTTL, err := envDurationOrDefault("TS_WHOIS_JWT_TTL", 60*time.Second)
	if err != nil {
		return config{}, err
	}
	defaultEphemeral, err := envBoolOrDefault("TS_WHOIS_JWT_EPHEMERAL", false)
	if err != nil {
		return config{}, err
	}
	defaultLogLevel := envOrDefault("TS_WHOIS_JWT_LOG_LEVEL", "info")

	var cfg config
	var allowedAudsCSV string

	fs.StringVar(&cfg.hostname, "hostname", defaultHostname, "Tailscale node hostname for tsnet (env: TS_WHOIS_JWT_HOSTNAME)")
	fs.StringVar(&cfg.stateDir, "state-dir", defaultStateDir, "State directory for tsnet state and signing key (env: TS_WHOIS_JWT_STATE_DIR)")
	fs.StringVar(&cfg.keyFile, "key-file", defaultKeyFile, "Path to ES256 signing key PEM file (default: <state-dir>/signing-key.pem, env: TS_WHOIS_JWT_KEY_FILE)")
	fs.StringVar(&cfg.authKeyFile, "ts-authkey-file", defaultAuthKeyFile, "Path to file containing Tailscale auth key (env: TS_WHOIS_JWT_AUTHKEY_FILE, fallback: TS_AUTHKEY)")
	fs.StringVar(&cfg.jwksListen, "jwks-listen", defaultJWKSListen, "Listen address for JWKS/OIDC discovery and healthz (env: TS_WHOIS_JWT_JWKS_LISTEN)")
	fs.StringVar(&cfg.jwksURI, "jwks-uri", defaultJWKSURI, "Optional override for jwks_uri in loopback OIDC discovery (env: TS_WHOIS_JWT_JWKS_URI)")
	fs.StringVar(&cfg.tsnetListen, "tsnet-listen", defaultTSNetListen, "Listen address on tsnet (default: :443 with TLS, :80 without, env: TS_WHOIS_JWT_TSNET_LISTEN)")
	fs.BoolVar(&cfg.useTLS, "use-tls", defaultUseTLS, "Serve HTTPS on tsnet using Tailscale certificates (env: TS_WHOIS_JWT_USE_TLS)")
	fs.StringVar(&cfg.issuer, "issuer", defaultIssuer, "JWT iss claim URL (default: auto-derived from tsnet DNS name, env: TS_WHOIS_JWT_ISSUER)")
	fs.StringVar(&cfg.tailnetSuffix, "tailnet-suffix", defaultTailnetSuffix, "Expected MagicDNS tailnet suffix (default: auto-derived from tsnet status, env: TS_WHOIS_JWT_TAILNET_SUFFIX)")
	fs.StringVar(&cfg.defaultAudience, "default-audience", defaultAud, "Default JWT aud claim (env: TS_WHOIS_JWT_DEFAULT_AUDIENCE)")
	fs.StringVar(&allowedAudsCSV, "allowed-audiences", defaultAllowedAuds, "Comma-separated allowlist of JWT audiences (default: default-audience, env: TS_WHOIS_JWT_ALLOWED_AUDIENCES)")
	fs.DurationVar(&cfg.ttl, "ttl", defaultTTL, "Issued JWT lifetime between 1s and 1h (env: TS_WHOIS_JWT_TTL)")
	fs.BoolVar(&cfg.ephemeral, "ts-ephemeral", defaultEphemeral, "Register tsnet node as ephemeral (env: TS_WHOIS_JWT_EPHEMERAL)")
	fs.StringVar(&cfg.logLevel, "log-level", defaultLogLevel, "Log level: debug, info, warn, error (env: TS_WHOIS_JWT_LOG_LEVEL)")

	if err := fs.Parse(args); err != nil {
		return config{}, err
	}

	if err := validateLoopbackListen(cfg.jwksListen); err != nil {
		return config{}, err
	}
	cfg.tailnetSuffix = normalizeTailnetSuffix(cfg.tailnetSuffix)
	if cfg.keyFile == "" {
		cfg.keyFile = filepath.Join(cfg.stateDir, "signing-key.pem")
	}
	if cfg.tsnetListen == "" {
		if cfg.useTLS {
			cfg.tsnetListen = ":443"
		} else {
			cfg.tsnetListen = ":80"
		}
	}
	if strings.TrimSpace(allowedAudsCSV) != "" {
		for _, part := range strings.Split(allowedAudsCSV, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				cfg.allowedAudiences = append(cfg.allowedAudiences, trimmed)
			}
		}
	}
	if cfg.jwksURI == "" {
		cfg.jwksURI = fmt.Sprintf("http://%s/.well-known/jwks.json", cfg.jwksListen)
	}
	return cfg, nil
}

func validateLoopbackListen(addr string) error {
	host, port, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil {
		return fmt.Errorf("invalid jwks-listen address %q: %w", addr, err)
	}
	if port == "" {
		return fmt.Errorf("jwks-listen address %q must include a port", addr)
	}
	if host == "" {
		return fmt.Errorf("jwks-listen address %q must specify a loopback host, not wildcard", addr)
	}
	if strings.EqualFold(host, "localhost") {
		return nil
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || !ip.IsLoopback() {
		return fmt.Errorf("jwks-listen host %q must be a loopback address (e.g. 127.0.0.1, ::1, or localhost)", host)
	}
	return nil
}

func deriveTailnetSuffix(status *ipnstate.Status) string {
	if status == nil {
		return ""
	}
	if status.CurrentTailnet != nil {
		if suffix := normalizeTailnetSuffix(status.CurrentTailnet.MagicDNSSuffix); suffix != "" {
			return suffix
		}
	}
	if status.Self != nil {
		dnsName := normalizeTailnetSuffix(status.Self.DNSName)
		if _, rest, ok := strings.Cut(dnsName, "."); ok && rest != "" {
			return rest
		}
	}
	return ""
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envBoolOrDefault(key string, fallback bool) (bool, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("invalid boolean for %s: %w", key, err)
	}
	return b, nil
}

func envDurationOrDefault(key string, fallback time.Duration) (time.Duration, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return 0, fmt.Errorf("invalid duration for %s: %w", key, err)
	}
	return d, nil
}

func parseLogLevel(level string) (slog.Level, error) {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		return slog.LevelDebug, nil
	case "info", "":
		return slog.LevelInfo, nil
	case "warn", "warning":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return 0, fmt.Errorf("unsupported log level %q", level)
	}
}

func readAuthKey(filePath string) (string, error) {
	if filePath != "" {
		data, err := os.ReadFile(filePath)
		if err != nil {
			return "", fmt.Errorf("read tailscale authkey file %s: %w", filePath, err)
		}
		key := strings.TrimSpace(string(data))
		if key == "" {
			return "", fmt.Errorf("tailscale authkey file %s is empty", filePath)
		}
		return key, nil
	}
	return strings.TrimSpace(os.Getenv("TS_AUTHKEY")), nil
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			os.Exit(0)
		}
		fmt.Fprintf(os.Stderr, "ts-whois-jwt: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	cfg, err := parseConfig(args)
	if err != nil {
		return err
	}

	level, err := parseLogLevel(cfg.logLevel)
	if err != nil {
		return err
	}
	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	slog.SetDefault(logger)

	grace := max(2*cfg.ttl, 5*time.Minute)
	signer, err := LoadOrCreateSigner(cfg.keyFile, grace)
	if err != nil {
		return fmt.Errorf("initialize signing key: %w", err)
	}
	logger.Info("signing key ready", "key_file", cfg.keyFile, "kid", signer.ActiveKID(), "alg", jwtAlg)

	authKey, err := readAuthKey(cfg.authKeyFile)
	if err != nil {
		return err
	}

	tsStateDir := filepath.Join(cfg.stateDir, "tsnet")
	if err := os.MkdirAll(tsStateDir, 0o700); err != nil {
		return fmt.Errorf("create tsnet state directory %s: %w", tsStateDir, err)
	}

	tsSrv := &tsnet.Server{
		Hostname:  cfg.hostname,
		Dir:       tsStateDir,
		AuthKey:   authKey,
		Ephemeral: cfg.ephemeral,
		Logf: func(format string, a ...any) {
			logger.Debug("tsnet", "msg", fmt.Sprintf(format, a...))
		},
	}
	defer func() {
		if err := tsSrv.Close(); err != nil {
			logger.Warn("failed to close tsnet server", "error", err)
		}
	}()

	lc, err := tsSrv.LocalClient()
	if err != nil {
		return fmt.Errorf("create tsnet local client: %w", err)
	}

	issuerSrv, err := NewIssuerServer(IssuerConfig{
		Signer:           signer,
		WhoIs:            lc.WhoIs,
		Issuer:           cfg.issuer,
		TailnetSuffix:    cfg.tailnetSuffix,
		DefaultAudience:  cfg.defaultAudience,
		AllowedAudiences: cfg.allowedAudiences,
		TTL:              cfg.ttl,
		Logger:           logger,
	})
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// Rotate signing key cleanly on SIGHUP while keeping the previous public key
	// in JWKS during the grace period.
	hupCh := make(chan os.Signal, 1)
	signal.Notify(hupCh, syscall.SIGHUP)
	defer signal.Stop(hupCh)
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-hupCh:
				oldKID, newKID, rotErr := signer.Rotate(time.Now().UTC())
				if rotErr != nil {
					logger.Error("signing key rotation failed", "error", rotErr)
					continue
				}
				logger.Info("rotated signing key", "old_kid", oldKID, "new_kid", newKID, "grace", grace.String())
			}
		}
	}()

	errCh := make(chan error, 2)

	jwksLn, err := net.Listen("tcp", cfg.jwksListen)
	if err != nil {
		return fmt.Errorf("listen on jwks address %s: %w", cfg.jwksListen, err)
	}
	jwksHTTP := &http.Server{
		Handler:           issuerSrv.JWKSHandler(cfg.jwksURI),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	logger.Info("jwks listener started", "addr", jwksLn.Addr().String(), "jwks_uri", cfg.jwksURI)
	go func() {
		if serveErr := jwksHTTP.Serve(jwksLn); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- fmt.Errorf("jwks server: %w", serveErr)
		}
	}()

	// Bring up tsnet and derive the default issuer from the assigned MagicDNS name.
	status, err := tsSrv.Up(ctx)
	if err != nil {
		_ = jwksHTTP.Close()
		return fmt.Errorf("start tsnet server: %w", err)
	}
	if issuerSrv.Issuer() == "" {
		dnsName := strings.TrimSuffix(status.Self.DNSName, ".")
		if dnsName == "" {
			_ = jwksHTTP.Close()
			return errors.New("tsnet came up with empty DNS name; set --issuer explicitly")
		}
		scheme := "http"
		if cfg.useTLS {
			scheme = "https"
		}
		derived := scheme + "://" + dnsName
		if _, port, splitErr := net.SplitHostPort(cfg.tsnetListen); splitErr == nil {
			if (cfg.useTLS && port != "443") || (!cfg.useTLS && port != "80") {
				derived += ":" + port
			}
		}
		issuerSrv.SetIssuer(derived)
	}
	if issuerSrv.TailnetSuffix() == "" {
		suffix := deriveTailnetSuffix(status)
		if suffix == "" {
			_ = jwksHTTP.Close()
			return errors.New("tsnet came up with empty tailnet DNS suffix; set --tailnet-suffix explicitly")
		}
		issuerSrv.SetTailnetSuffix(suffix)
	}
	logger.Info("tsnet online",
		"dns_name", strings.TrimSuffix(status.Self.DNSName, "."),
		"tailnet_suffix", issuerSrv.TailnetSuffix(),
		"issuer", issuerSrv.Issuer(),
	)

	var tsLn net.Listener
	if cfg.useTLS {
		tsLn, err = tsSrv.ListenTLS("tcp", cfg.tsnetListen)
	} else {
		tsLn, err = tsSrv.Listen("tcp", cfg.tsnetListen)
	}
	if err != nil {
		_ = jwksHTTP.Close()
		return fmt.Errorf("listen on tsnet %s: %w", cfg.tsnetListen, err)
	}
	tsHTTP := &http.Server{
		Handler:           issuerSrv.TSNetHandler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	logger.Info("tsnet listener started", "addr", cfg.tsnetListen, "tls", cfg.useTLS, "ttl", cfg.ttl.String(), "default_aud", cfg.defaultAudience)
	go func() {
		if serveErr := tsHTTP.Serve(tsLn); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- fmt.Errorf("tsnet server: %w", serveErr)
		}
	}()

	var runErr error
	select {
	case <-ctx.Done():
		logger.Info("shutting down")
	case runErr = <-errCh:
		logger.Error("server error; shutting down", "error", runErr)
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = tsHTTP.Shutdown(shutdownCtx)
	_ = jwksHTTP.Shutdown(shutdownCtx)
	return runErr
}
