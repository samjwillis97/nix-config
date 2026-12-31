package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

const (
	jwtAlg             = "ES256"
	defaultGracePeriod = 10 * time.Minute
	p256CoordBytes     = 32
)

// JWK represents an EC P-256 public signing key in RFC 7517 format.
type JWK struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	Kid string `json:"kid"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

// JWKS represents a JSON Web Key Set.
type JWKS struct {
	Keys []JWK `json:"keys"`
}

type retainedJWK struct {
	JWK       JWK       `json:"jwk"`
	ExpiresAt time.Time `json:"expires_at"`
}

// Signer manages a persistent ES256 signing key and optional rotated previous keys.
type Signer struct {
	mu          sync.RWMutex
	key         *ecdsa.PrivateKey
	jwk         JWK
	previous    []retainedJWK
	keyFile     string
	prevFile    string
	gracePeriod time.Duration
}

// LoadOrCreateSigner loads an existing P-256 PEM key from keyFile or generates
// and atomically persists a new one with 0600 permissions.
func LoadOrCreateSigner(keyFile string, gracePeriod time.Duration) (*Signer, error) {
	if keyFile == "" {
		return nil, errors.New("key file path must not be empty")
	}
	if gracePeriod <= 0 {
		gracePeriod = defaultGracePeriod
	}

	dir := filepath.Dir(keyFile)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create key directory %s: %w", dir, err)
	}

	key, err := loadPrivateKey(keyFile)
	if errors.Is(err, os.ErrNotExist) {
		key, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return nil, fmt.Errorf("generate P-256 key: %w", err)
		}
		if err := savePrivateKey(keyFile, key); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}

	jwk, err := jwkFromPublicKey(&key.PublicKey)
	if err != nil {
		return nil, err
	}

	prevFile := filepath.Join(dir, "previous-jwks.json")
	prev, err := loadPreviousJWKs(prevFile, time.Now().UTC())
	if err != nil {
		return nil, err
	}

	return &Signer{
		key:         key,
		jwk:         jwk,
		previous:    prev,
		keyFile:     keyFile,
		prevFile:    prevFile,
		gracePeriod: gracePeriod,
	}, nil
}

// ActiveKID returns the active signing key ID.
func (s *Signer) ActiveKID() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.jwk.Kid
}

// Rotate generates and persists a new signing key while keeping the previous
// public JWK available until now + gracePeriod.
func (s *Signer) Rotate(now time.Time) (oldKID, newKID string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	newKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", "", fmt.Errorf("generate rotated P-256 key: %w", err)
	}
	newJWK, err := jwkFromPublicKey(&newKey.PublicKey)
	if err != nil {
		return "", "", err
	}

	oldKID = s.jwk.Kid
	updated := prunePrevious(s.previous, now)
	updated = append([]retainedJWK{{
		JWK:       s.jwk,
		ExpiresAt: now.UTC().Add(s.gracePeriod),
	}}, updated...)

	// Persist previous-jwks.json BEFORE replacing signing-key.pem so a crash
	// between writes never drops the outgoing public key.
	if err := savePreviousJWKs(s.prevFile, updated); err != nil {
		return "", "", err
	}
	if err := savePrivateKey(s.keyFile, newKey); err != nil {
		return "", "", err
	}

	s.key = newKey
	s.jwk = newJWK
	s.previous = updated
	return oldKID, newJWK.Kid, nil
}

// Sign signs claims into a compact ES256 JWS string and returns the token and kid used.
func (s *Signer) Sign(claims Claims) (string, string, error) {
	s.mu.RLock()
	key := s.key
	kid := s.jwk.Kid
	s.mu.RUnlock()

	headerJSON, err := json.Marshal(struct {
		Alg string `json:"alg"`
		Typ string `json:"typ"`
		Kid string `json:"kid"`
	}{
		Alg: jwtAlg,
		Typ: "JWT",
		Kid: kid,
	})
	if err != nil {
		return "", "", fmt.Errorf("marshal jwt header: %w", err)
	}

	payloadJSON, err := json.Marshal(claims)
	if err != nil {
		return "", "", fmt.Errorf("marshal jwt claims: %w", err)
	}

	signingInput := base64.RawURLEncoding.EncodeToString(headerJSON) + "." +
		base64.RawURLEncoding.EncodeToString(payloadJSON)
	digest := sha256.Sum256([]byte(signingInput))

	r, sv, err := ecdsa.Sign(rand.Reader, key, digest[:])
	if err != nil {
		return "", "", fmt.Errorf("sign jwt: %w", err)
	}

	// RFC 7515 ES256 signature is fixed-width r || s (32 bytes each, big-endian).
	var sig [2 * p256CoordBytes]byte
	r.FillBytes(sig[:p256CoordBytes])
	sv.FillBytes(sig[p256CoordBytes:])

	return signingInput + "." + base64.RawURLEncoding.EncodeToString(sig[:]), kid, nil
}

// JWKS returns the active public key followed by any unexpired rotated keys.
func (s *Signer) JWKS(now time.Time) JWKS {
	s.mu.RLock()
	defer s.mu.RUnlock()

	seen := map[string]struct{}{s.jwk.Kid: {}}
	keys := []JWK{s.jwk}
	for _, entry := range s.previous {
		if !entry.ExpiresAt.After(now) {
			continue
		}
		if _, exists := seen[entry.JWK.Kid]; exists {
			continue
		}
		seen[entry.JWK.Kid] = struct{}{}
		keys = append(keys, entry.JWK)
	}
	return JWKS{Keys: keys}
}

func jwkFromPublicKey(pub *ecdsa.PublicKey) (JWK, error) {
	if pub == nil || pub.Curve != elliptic.P256() {
		return JWK{}, errors.New("public key must use P-256 curve")
	}

	var xBuf, yBuf [p256CoordBytes]byte
	pub.X.FillBytes(xBuf[:])
	pub.Y.FillBytes(yBuf[:])
	x := base64.RawURLEncoding.EncodeToString(xBuf[:])
	y := base64.RawURLEncoding.EncodeToString(yBuf[:])

	// RFC 7638 JWK thumbprint canonical JSON (lexicographical key order).
	thumbprintInput := fmt.Sprintf(`{"crv":"P-256","kty":"EC","x":%q,"y":%q}`, x, y)
	sum := sha256.Sum256([]byte(thumbprintInput))
	kid := base64.RawURLEncoding.EncodeToString(sum[:])

	return JWK{
		Kty: "EC",
		Crv: "P-256",
		Use: "sig",
		Alg: jwtAlg,
		Kid: kid,
		X:   x,
		Y:   y,
	}, nil
}

func readPrivateRegularFile(path, label string) ([]byte, error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()

	info, err := f.Stat()
	if err != nil {
		return nil, fmt.Errorf("stat %s %s: %w", label, path, err)
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s %s must be a regular file", label, path)
	}
	if mode := info.Mode().Perm(); mode&0o077 != 0 {
		return nil, fmt.Errorf("%s %s has overly permissive mode %04o; expected 0600", label, path, mode)
	}
	data, err := io.ReadAll(f)
	if err != nil {
		return nil, fmt.Errorf("read %s %s: %w", label, path, err)
	}
	return data, nil
}

func loadPrivateKey(path string) (*ecdsa.PrivateKey, error) {
	data, err := readPrivateRegularFile(path, "signing key")
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return nil, fmt.Errorf("decode PEM block from %s", path)
	}

	var parsed any
	switch block.Type {
	case "PRIVATE KEY":
		parsed, err = x509.ParsePKCS8PrivateKey(block.Bytes)
	case "EC PRIVATE KEY":
		parsed, err = x509.ParseECPrivateKey(block.Bytes)
	default:
		return nil, fmt.Errorf("unsupported PEM block type %q in %s", block.Type, path)
	}
	if err != nil {
		return nil, fmt.Errorf("parse private key %s: %w", path, err)
	}

	ecKey, ok := parsed.(*ecdsa.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("signing key %s is %T, expected *ecdsa.PrivateKey", path, parsed)
	}
	if ecKey.Curve != elliptic.P256() {
		return nil, fmt.Errorf("signing key %s uses curve %s, expected P-256", path, ecKey.Curve.Params().Name)
	}
	return ecKey, nil
}

func savePrivateKey(path string, key *ecdsa.PrivateKey) error {
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return fmt.Errorf("marshal PKCS#8 private key: %w", err)
	}
	pemBytes := pem.EncodeToMemory(&pem.Block{
		Type:  "PRIVATE KEY",
		Bytes: der,
	})
	return writeFileAtomic(path, pemBytes, 0o600)
}

func loadPreviousJWKs(path string, now time.Time) ([]retainedJWK, error) {
	data, err := readPrivateRegularFile(path, "previous JWKs")
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read previous JWKs %s: %w", path, err)
	}
	var entries []retainedJWK
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, fmt.Errorf("parse previous JWKs %s: %w", path, err)
	}
	return prunePrevious(entries, now), nil
}

func savePreviousJWKs(path string, entries []retainedJWK) error {
	data, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal previous JWKs: %w", err)
	}
	return writeFileAtomic(path, append(data, '\n'), 0o600)
}

func prunePrevious(entries []retainedJWK, now time.Time) []retainedJWK {
	var out []retainedJWK
	for _, entry := range entries {
		if entry.ExpiresAt.After(now) {
			out = append(out, entry)
		}
	}
	return out
}

func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return fmt.Errorf("create temp file in %s: %w", dir, err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod temp file %s: %w", tmpName, err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp file %s: %w", tmpName, err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp file %s: %w", tmpName, err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp file %s: %w", tmpName, err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		return fmt.Errorf("rename %s to %s: %w", tmpName, path, err)
	}
	cleanup = false

	dirFile, err := os.Open(dir)
	if err != nil {
		return fmt.Errorf("open directory %s for sync: %w", dir, err)
	}
	syncErr := dirFile.Sync()
	closeErr := dirFile.Close()
	if syncErr != nil {
		return fmt.Errorf("sync directory %s: %w", dir, syncErr)
	}
	if closeErr != nil {
		return fmt.Errorf("close directory %s: %w", dir, closeErr)
	}
	return nil
}
