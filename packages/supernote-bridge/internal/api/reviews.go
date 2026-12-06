package api

import (
	"fmt"
	"net/http"
	"path"
	"strings"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

type createReviewInput struct {
	Title      string `json:"title"`
	FilePath   string `json:"file_path"`
	FileID     string `json:"file_id"`
	Version    int    `json:"version"`
	Origin     string `json:"origin"`
	Notes      string `json:"notes"`
	Supersedes string `json:"supersedes"`
}

type decideReviewInput struct {
	Decision string `json:"decision"`
	Note     string `json:"note"`
}

func (s *Server) handleGetReview(w http.ResponseWriter, r *http.Request) {
	id := trimmed(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "review id is required")
		return
	}
	review, err := s.store.Review(r.Context(), id)
	if err != nil {
		s.storeFailure(w, err, "review not found", "review conflict")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"review": newReviewView(review)})
}

func (s *Server) handleListReviews(w http.ResponseWriter, r *http.Request) {
	status := trimmed(r.URL.Query().Get("status"))
	if status != "" && !validReviewStatus(status) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid review status %q", status))
		return
	}
	reviews, err := s.store.Reviews(r.Context(), status)
	if err != nil {
		s.storeFailure(w, err, "reviews not found", "review conflict")
		return
	}
	views := make([]reviewView, 0, len(reviews))
	for _, review := range reviews {
		views = append(views, newReviewView(review))
	}
	writeJSON(w, http.StatusOK, map[string]any{"reviews": views})
}

func (s *Server) handleCreateReview(w http.ResponseWriter, r *http.Request) {
	var input createReviewInput
	if !decodeJSON(w, r, &input) {
		return
	}

	input.Title = trimmed(input.Title)
	input.FilePath = trimmed(input.FilePath)
	input.FileID = trimmed(input.FileID)
	input.Origin = trimmed(input.Origin)
	input.Notes = trimmed(input.Notes)
	input.Supersedes = trimmed(input.Supersedes)
	if !validateReviewInput(w, input) {
		return
	}
	filePath, err := normalizeOPCPath(input.FilePath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	review, err := s.store.CreateReview(r.Context(), state.Review{
		Title:        input.Title,
		FilePath:     filePath,
		FileID:       input.FileID,
		Version:      input.Version,
		Origin:       input.Origin,
		Notes:        input.Notes,
		Status:       state.ReviewStatusPending,
		SupersedesID: input.Supersedes,
	})
	if err != nil {
		s.storeFailure(w, err, "review to supersede was not found", "review cannot be superseded")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"review": newReviewView(review)})
}

func validateReviewInput(w http.ResponseWriter, input createReviewInput) bool {
	if input.Title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return false
	}
	if input.FilePath == "" {
		writeError(w, http.StatusBadRequest, "file_path is required")
		return false
	}
	if input.FileID == "" {
		writeError(w, http.StatusBadRequest, "file_id is required")
		return false
	}
	if input.Version < 1 {
		writeError(w, http.StatusBadRequest, "version must be at least 1")
		return false
	}
	if input.Origin == "" {
		writeError(w, http.StatusBadRequest, "origin is required")
		return false
	}
	if !validateLength(w, "title", input.Title, maxTitleLength) ||
		!validateLength(w, "file_path", input.FilePath, maxPathLength) ||
		!validateLength(w, "file_id", input.FileID, maxFileIDLength) ||
		!validateLength(w, "origin", input.Origin, maxOriginLength) ||
		!validateLength(w, "notes", input.Notes, maxTextLength) ||
		!validateLength(w, "supersedes", input.Supersedes, maxFileIDLength) {
		return false
	}
	return true
}

func (s *Server) handleDecideReview(w http.ResponseWriter, r *http.Request) {
	id := trimmed(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "review id is required")
		return
	}
	var input decideReviewInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.Decision = trimmed(input.Decision)
	input.Note = trimmed(input.Note)
	if input.Decision != state.ReviewStatusApproved && input.Decision != state.ReviewStatusChangesRequested {
		writeError(w, http.StatusBadRequest, `decision must be "approved" or "changes_requested"`)
		return
	}
	if !validateLength(w, "note", input.Note, maxTextLength) {
		return
	}

	review, err := s.store.DecideReview(r.Context(), id, input.Decision, input.Note)
	if err != nil {
		s.storeFailure(w, err, "review not found", "review is no longer pending")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"review": newReviewView(review)})
}

func validReviewStatus(status string) bool {
	switch status {
	case state.ReviewStatusPending, state.ReviewStatusApproved,
		state.ReviewStatusChangesRequested, state.ReviewStatusSuperseded:
		return true
	default:
		return false
	}
}

func normalizeOPCPath(value string) (string, error) {
	for _, segment := range strings.Split(value, "/") {
		if segment == ".." {
			return "", fmt.Errorf("file_path must not contain ..")
		}
	}
	cleaned := path.Clean(value)
	if !strings.HasPrefix(cleaned, "/") {
		return "", fmt.Errorf("file_path must be an absolute OPC path")
	}
	return cleaned, nil
}
