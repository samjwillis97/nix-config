// Package api serves the Supernote device plugin and agent review/request
// loop. It is deliberately separate from the bridge webhook listener: the
// webhook is reachable from the OPC container, while this API is loopback-only
// and authenticated with bearer tokens from files.
package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/opc"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

const (
	maxBodyBytes     = 64 << 10
	maxTitleLength   = 200
	maxPathLength    = 1024
	maxFileIDLength  = 256
	maxOriginLength  = 2048
	maxTextLength    = 8192
	maxAgentLength   = 2048
	apiPrefix        = "/api/v1"
	healthPath       = "/healthz"
	bearerScheme     = "Bearer"
	authorizationKey = "Authorization"
)

// FileResolver resolves an OPC path to its file ID. The OPC client implements
// this. Resolution is best effort: a request is still recorded when OPC cannot
// see the file.
type FileResolver interface {
	FindAnyFile(ctx context.Context, path string) (opc.Note, error)
}

// Options configures the API handler.
type Options struct {
	Store       *state.Store
	DeviceToken []byte
	AgentToken  []byte
	Resolver    FileResolver
	Logger      *slog.Logger
}

// Server serves the authenticated JSON API.
type Server struct {
	store      *state.Store
	deviceHash [sha256.Size]byte
	agentHash  [sha256.Size]byte
	resolver   FileResolver
	log        *slog.Logger
}

// New creates an API server. The two tokens must be non-empty and distinct so
// revoking the device token does not revoke the agent token.
func New(opts Options) (*Server, error) {
	if opts.Store == nil {
		return nil, errors.New("api: state store is nil")
	}
	if len(opts.DeviceToken) == 0 {
		return nil, errors.New("api: device token is empty")
	}
	if len(opts.AgentToken) == 0 {
		return nil, errors.New("api: agent token is empty")
	}
	if bytes.Equal(opts.DeviceToken, opts.AgentToken) {
		return nil, errors.New("api: device and agent tokens must differ")
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &Server{
		store:      opts.Store,
		deviceHash: sha256.Sum256(opts.DeviceToken),
		agentHash:  sha256.Sum256(opts.AgentToken),
		resolver:   opts.Resolver,
		log:        logger,
	}, nil
}

// Handler returns the API routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+healthPath, s.handleHealth)
	mux.Handle("GET "+apiPrefix+"/reviews", s.require(s.handleListReviews, roleDevice, roleAgent))
	mux.Handle("GET "+apiPrefix+"/reviews/{id}", s.require(s.handleGetReview, roleDevice, roleAgent))
	mux.Handle("POST "+apiPrefix+"/reviews", s.require(s.handleCreateReview, roleAgent))
	mux.Handle("POST "+apiPrefix+"/reviews/{id}/decision", s.require(s.handleDecideReview, roleDevice))
	mux.Handle("GET "+apiPrefix+"/requests", s.require(s.handleListRequests, roleDevice, roleAgent))
	mux.Handle("GET "+apiPrefix+"/requests/{id}", s.require(s.handleGetRequest, roleDevice, roleAgent))
	mux.Handle("POST "+apiPrefix+"/requests", s.require(s.handleCreateRequest, roleDevice))
	mux.Handle("POST "+apiPrefix+"/requests/{id}/claim", s.require(s.handleClaimRequest, roleAgent))
	mux.Handle("POST "+apiPrefix+"/requests/{id}/done", s.require(s.handleCompleteRequest, roleAgent))
	mux.Handle("POST "+apiPrefix+"/requests/{id}/failed", s.require(s.handleFailRequest, roleAgent))
	return s.logRequests(mux)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = io.WriteString(w, "ok\n")
}

type role string

const (
	roleNone   role = ""
	roleDevice role = "device"
	roleAgent  role = "agent"
)

func (s *Server) require(handler http.HandlerFunc, allowed ...role) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := s.role(r)
		if got == roleNone {
			w.Header().Set("WWW-Authenticate", bearerScheme)
			writeError(w, http.StatusUnauthorized, "missing or invalid bearer token")
			return
		}
		if !slices.Contains(allowed, got) {
			writeError(w, http.StatusForbidden, "token does not have access to this endpoint")
			return
		}
		handler(w, r)
	})
}

// role compares the presented bearer token against both token hashes in
// constant time. Hashing first makes the comparison independent of the token
// lengths.
func (s *Server) role(r *http.Request) role {
	scheme, raw, ok := strings.Cut(strings.TrimSpace(r.Header.Get(authorizationKey)), " ")
	if !ok || !strings.EqualFold(scheme, bearerScheme) {
		return roleNone
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return roleNone
	}
	sum := sha256.Sum256([]byte(raw))
	switch {
	case subtle.ConstantTimeCompare(sum[:], s.deviceHash[:]) == 1:
		return roleDevice
	case subtle.ConstantTimeCompare(sum[:], s.agentHash[:]) == 1:
		return roleAgent
	default:
		return roleNone
	}
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *statusRecorder) Write(body []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(body)
}

// logRequests logs the method, path and status, never the body or query. Note
// and instruction text must not reach the info logs that go to VictoriaLogs.
func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(recorder, r)
		status := recorder.status
		if status == 0 {
			status = http.StatusOK
		}
		s.log.Info("api request", "method", r.Method, "path", r.URL.Path, "status", status)
	})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body is too large")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "request body must contain one JSON object")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		slog.Error("write API response", "error", err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func (s *Server) storeFailure(w http.ResponseWriter, err error, notFound, conflict string) {
	switch {
	case errors.Is(err, state.ErrNotFound):
		writeError(w, http.StatusNotFound, notFound)
	case errors.Is(err, state.ErrConflict):
		writeError(w, http.StatusConflict, conflict)
	default:
		s.log.Error("api state operation failed", "error", err)
		writeError(w, http.StatusInternalServerError, "internal error")
	}
}

func (s *Server) resolveFile(ctx context.Context, opcPath string) string {
	if s.resolver == nil {
		return ""
	}
	note, err := s.resolver.FindAnyFile(ctx, opcPath)
	if err != nil {
		if !errors.Is(err, opc.ErrNotFound) {
			s.log.Warn("could not resolve request file in OPC", "opc_path", opcPath, "error", err)
		}
		return ""
	}
	return note.FileID
}

func trimmed(value string) string {
	return strings.TrimSpace(value)
}

func validateLength(w http.ResponseWriter, field, value string, limit int) bool {
	if len(value) > limit {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("%s is longer than %d bytes", field, limit))
		return false
	}
	return true
}

type reviewView struct {
	ID           string     `json:"id"`
	Title        string     `json:"title"`
	FilePath     string     `json:"file_path"`
	FileID       string     `json:"file_id"`
	Version      int        `json:"version"`
	Origin       string     `json:"origin"`
	Notes        string     `json:"notes"`
	Status       string     `json:"status"`
	DecisionNote string     `json:"decision_note,omitempty"`
	Supersedes   string     `json:"supersedes,omitempty"`
	SupersededBy string     `json:"superseded_by,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	DecidedAt    *time.Time `json:"decided_at,omitempty"`
}

func newReviewView(review state.Review) reviewView {
	view := reviewView{
		ID:           review.ID,
		Title:        review.Title,
		FilePath:     review.FilePath,
		FileID:       review.FileID,
		Version:      review.Version,
		Origin:       review.Origin,
		Notes:        review.Notes,
		Status:       review.Status,
		DecisionNote: review.DecisionNote,
		Supersedes:   review.SupersedesID,
		SupersededBy: review.SupersededBy,
		CreatedAt:    review.CreatedAt,
		UpdatedAt:    review.UpdatedAt,
	}
	if !review.DecidedAt.IsZero() {
		decided := review.DecidedAt
		view.DecidedAt = &decided
	}
	return view
}

type requestView struct {
	ID            string     `json:"id"`
	DevicePath    string     `json:"device_path"`
	OPCPath       string     `json:"opc_path"`
	FileID        string     `json:"file_id"`
	Scope         string     `json:"scope"`
	Page          int        `json:"page"`
	Instruction   string     `json:"instruction"`
	Status        string     `json:"status"`
	ClaimedBy     string     `json:"claimed_by,omitempty"`
	ClaimedAt     *time.Time `json:"claimed_at,omitempty"`
	Result        string     `json:"result,omitempty"`
	FailureReason string     `json:"failure_reason,omitempty"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
	ClosedAt      *time.Time `json:"closed_at,omitempty"`
}

func newRequestView(request state.Request) requestView {
	view := requestView{
		ID:            request.ID,
		DevicePath:    request.DevicePath,
		OPCPath:       request.OPCPath,
		FileID:        request.FileID,
		Scope:         request.Scope,
		Page:          request.Page,
		Instruction:   request.Instruction,
		Status:        request.Status,
		ClaimedBy:     request.ClaimedBy,
		Result:        request.Result,
		FailureReason: request.FailureReason,
		CreatedAt:     request.CreatedAt,
		UpdatedAt:     request.UpdatedAt,
	}
	if !request.ClaimedAt.IsZero() {
		claimed := request.ClaimedAt
		view.ClaimedAt = &claimed
	}
	if !request.ClosedAt.IsZero() {
		closed := request.ClosedAt
		view.ClosedAt = &closed
	}
	return view
}
