package api

import (
	"fmt"
	"net/http"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/state"
)

type createRequestInput struct {
	DevicePath  string `json:"device_path"`
	Scope       string `json:"scope"`
	Page        int    `json:"page"`
	Instruction string `json:"instruction"`
}

type claimRequestInput struct {
	Agent string `json:"agent"`
}

type completeRequestInput struct {
	Agent  string `json:"agent"`
	Result string `json:"result"`
}

type failRequestInput struct {
	Agent  string `json:"agent"`
	Reason string `json:"reason"`
}

func (s *Server) handleGetRequest(w http.ResponseWriter, r *http.Request) {
	id := trimmed(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "request id is required")
		return
	}
	request, err := s.store.Request(r.Context(), id)
	if err != nil {
		s.storeFailure(w, err, "request not found", "request conflict")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"request": newRequestView(request)})
}

func (s *Server) handleListRequests(w http.ResponseWriter, r *http.Request) {
	status := trimmed(r.URL.Query().Get("status"))
	if status != "" && !validRequestStatus(status) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid request status %q", status))
		return
	}
	requests, err := s.store.Requests(r.Context(), status)
	if err != nil {
		s.storeFailure(w, err, "requests not found", "request conflict")
		return
	}
	views := make([]requestView, 0, len(requests))
	for _, request := range requests {
		views = append(views, newRequestView(request))
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": views})
}

func (s *Server) handleCreateRequest(w http.ResponseWriter, r *http.Request) {
	var input createRequestInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.DevicePath = trimmed(input.DevicePath)
	input.Scope = trimmed(input.Scope)
	input.Instruction = trimmed(input.Instruction)
	switch input.Scope {
	case state.RequestScopePage, state.RequestScopeNotebook:
		if input.DevicePath == "" {
			writeError(w, http.StatusBadRequest, "device_path is required")
			return
		}
	case state.RequestScopeWiki:
		if input.DevicePath != "" {
			writeError(w, http.StatusBadRequest, "device_path must be omitted for wiki scope")
			return
		}
		if input.Page != 0 {
			writeError(w, http.StatusBadRequest, "page must be omitted for wiki scope")
			return
		}
	default:
		writeError(w, http.StatusBadRequest, `scope must be "page", "notebook", or "wiki"`)
		return
	}
	if input.Scope == state.RequestScopePage && input.Page < 1 {
		writeError(w, http.StatusBadRequest, "page must be at least 1 for page scope")
		return
	}
	if input.Scope == state.RequestScopeNotebook && input.Page != 0 {
		writeError(w, http.StatusBadRequest, "page must be omitted for notebook scope")
		return
	}
	if !validateLength(w, "device_path", input.DevicePath, maxPathLength) ||
		!validateLength(w, "instruction", input.Instruction, maxTextLength) {
		return
	}

	request := state.Request{
		DevicePath:  input.DevicePath,
		Scope:       input.Scope,
		Page:        input.Page,
		Instruction: input.Instruction,
		Status:      state.RequestStatusOpen,
	}
	if input.Scope != state.RequestScopeWiki {
		opcPath, err := DeviceToOPC(input.DevicePath)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		request.OPCPath = opcPath
		request.FileID = s.resolveFile(r.Context(), opcPath)
	}
	request, err := s.store.CreateRequest(r.Context(), request)
	if err != nil {
		s.storeFailure(w, err, "request not found", "request conflict")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"request": newRequestView(request)})
}

func (s *Server) handleClaimRequest(w http.ResponseWriter, r *http.Request) {
	id := trimmed(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "request id is required")
		return
	}
	var input claimRequestInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.Agent = trimmed(input.Agent)
	if input.Agent == "" {
		writeError(w, http.StatusBadRequest, "agent is required")
		return
	}
	if !validateLength(w, "agent", input.Agent, maxAgentLength) {
		return
	}

	request, err := s.store.ClaimRequest(r.Context(), id, input.Agent)
	if err != nil {
		s.storeFailure(w, err, "request not found", "request is already claimed or closed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"request": newRequestView(request)})
}

func (s *Server) handleCompleteRequest(w http.ResponseWriter, r *http.Request) {
	id := trimmed(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "request id is required")
		return
	}
	var input completeRequestInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.Agent = trimmed(input.Agent)
	input.Result = trimmed(input.Result)
	if input.Agent == "" {
		writeError(w, http.StatusBadRequest, "agent is required")
		return
	}
	if input.Result == "" {
		writeError(w, http.StatusBadRequest, "result is required")
		return
	}
	if !validateLength(w, "agent", input.Agent, maxAgentLength) ||
		!validateLength(w, "result", input.Result, maxTextLength) {
		return
	}

	request, err := s.store.CompleteRequest(r.Context(), id, input.Agent, input.Result)
	if err != nil {
		s.storeFailure(w, err, "request not found", "request is not claimed by this agent")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"request": newRequestView(request)})
}

func (s *Server) handleFailRequest(w http.ResponseWriter, r *http.Request) {
	id := trimmed(r.PathValue("id"))
	if id == "" {
		writeError(w, http.StatusBadRequest, "request id is required")
		return
	}
	var input failRequestInput
	if !decodeJSON(w, r, &input) {
		return
	}
	input.Agent = trimmed(input.Agent)
	input.Reason = trimmed(input.Reason)
	if input.Agent == "" {
		writeError(w, http.StatusBadRequest, "agent is required")
		return
	}
	if input.Reason == "" {
		writeError(w, http.StatusBadRequest, "reason is required")
		return
	}
	if !validateLength(w, "agent", input.Agent, maxAgentLength) ||
		!validateLength(w, "reason", input.Reason, maxTextLength) {
		return
	}

	request, err := s.store.FailRequest(r.Context(), id, input.Agent, input.Reason)
	if err != nil {
		s.storeFailure(w, err, "request not found", "request is not claimed by this agent")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"request": newRequestView(request)})
}

func validRequestStatus(status string) bool {
	switch status {
	case state.RequestStatusOpen, state.RequestStatusClaimed,
		state.RequestStatusDone, state.RequestStatusFailed:
		return true
	default:
		return false
	}
}
