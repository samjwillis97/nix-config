package state

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Review statuses. A review starts pending, is closed by a user decision, or
// is closed by a newer version that supersedes it.
const (
	ReviewStatusPending          = "pending"
	ReviewStatusApproved         = "approved"
	ReviewStatusChangesRequested = "changes_requested"
	ReviewStatusSuperseded       = "superseded"
)

// Request statuses. A request starts open, is claimed by one agent, and then
// closes as done or failed.
const (
	RequestStatusOpen    = "open"
	RequestStatusClaimed = "claimed"
	RequestStatusDone    = "done"
	RequestStatusFailed  = "failed"
)

// Request scopes. Wiki requests are created by the bridge itself on a timer;
// they name no device file or page.
const (
	RequestScopePage     = "page"
	RequestScopeNotebook = "notebook"
	RequestScopeWiki     = "wiki"
)

const (
	// A wiki request that stays open or claimed for this long is treated as
	// an abandoned agent run, so it cannot block every later weekly run.
	wikiRequestAbandonAfter     = 6 * 24 * time.Hour
	wikiRequestSupersededReason = "superseded by the next weekly wiki run"
)

// Review is one document version awaiting, or closed by, a user decision.
type Review struct {
	ID           string
	Title        string
	FilePath     string
	FileID       string
	Version      int
	Origin       string
	Notes        string
	Status       string
	DecisionNote string
	SupersedesID string
	SupersededBy string
	CreatedAt    time.Time
	UpdatedAt    time.Time
	DecidedAt    time.Time
}

// Request is one page or notebook sent by the device to an agent.
type Request struct {
	ID            string
	DevicePath    string
	OPCPath       string
	FileID        string
	Scope         string
	Page          int
	Instruction   string
	Status        string
	ClaimedBy     string
	ClaimedAt     time.Time
	Result        string
	FailureReason string
	CreatedAt     time.Time
	UpdatedAt     time.Time
	ClosedAt      time.Time
}

func newAgentID(prefix string) (string, error) {
	var raw [12]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", fmt.Errorf("generate id: %w", err)
	}
	return prefix + hex.EncodeToString(raw[:]), nil
}

func validReviewStatus(status string) bool {
	switch status {
	case ReviewStatusPending, ReviewStatusApproved, ReviewStatusChangesRequested, ReviewStatusSuperseded:
		return true
	default:
		return false
	}
}

func validRequestStatus(status string) bool {
	switch status {
	case RequestStatusOpen, RequestStatusClaimed, RequestStatusDone, RequestStatusFailed:
		return true
	default:
		return false
	}
}

func validRequestScope(scope string) bool {
	return scope == RequestScopePage || scope == RequestScopeNotebook || scope == RequestScopeWiki
}

func validateReview(review Review) error {
	if review.ID == "" {
		return errors.New("review id is empty")
	}
	if strings.TrimSpace(review.Title) == "" {
		return errors.New("review title is empty")
	}
	if !strings.HasPrefix(review.FilePath, "/") {
		return fmt.Errorf("review %q file path must be an absolute OPC path", review.ID)
	}
	if strings.TrimSpace(review.FileID) == "" {
		return fmt.Errorf("review %q file id is empty", review.ID)
	}
	if review.Version < 1 {
		return fmt.Errorf("review %q version must be at least 1", review.ID)
	}
	if strings.TrimSpace(review.Origin) == "" {
		return fmt.Errorf("review %q origin is empty", review.ID)
	}
	if review.Status != ReviewStatusPending {
		return fmt.Errorf("new review %q must be pending", review.ID)
	}
	return nil
}

func validateRequest(request Request) error {
	if request.ID == "" {
		return errors.New("request id is empty")
	}
	if !validRequestScope(request.Scope) {
		return fmt.Errorf("request %q has invalid scope %q", request.ID, request.Scope)
	}
	if request.Scope == RequestScopeWiki {
		if strings.TrimSpace(request.DevicePath) != "" || request.OPCPath != "" || request.FileID != "" {
			return fmt.Errorf("request %q wiki scope must not name a device file", request.ID)
		}
		if request.Page != 0 {
			return fmt.Errorf("request %q wiki scope must not set a page", request.ID)
		}
	} else {
		if strings.TrimSpace(request.DevicePath) == "" {
			return errors.New("request device path is empty")
		}
		if !strings.HasPrefix(request.OPCPath, "/") {
			return fmt.Errorf("request %q OPC path must be absolute", request.ID)
		}
	}
	if request.Scope == RequestScopePage && request.Page < 1 {
		return fmt.Errorf("request %q page scope requires a page of at least 1", request.ID)
	}
	if request.Scope == RequestScopeNotebook && request.Page != 0 {
		return fmt.Errorf("request %q notebook scope must not set a page", request.ID)
	}
	if request.Status != RequestStatusOpen {
		return fmt.Errorf("new request %q must be open", request.ID)
	}
	return nil
}

// CreateReview inserts a review. When review.SupersedesID names an open review,
// both the old review's supersede and the new insert happen in one transaction:
// the old review must be pending or changes_requested, and the new version must
// be greater than the old one. The review.created event and every subscriber's
// delivery row are inserted in the same transaction, so an event can never be
// sent for a review that was rolled back.
func (s *Store) CreateReview(ctx context.Context, review Review) (Review, error) {
	if review.ID == "" {
		id, err := newAgentID("rev_")
		if err != nil {
			return Review{}, err
		}
		review.ID = id
	}
	if review.Status == "" {
		review.Status = ReviewStatusPending
	}
	if err := validateReview(review); err != nil {
		return Review{}, err
	}
	review.DecidedAt = time.Time{}
	review.SupersededBy = ""

	err := s.Tx(ctx, func(tx *Tx) error {
		if review.SupersedesID != "" {
			old, err := tx.Review(ctx, review.SupersedesID)
			if err != nil {
				return err
			}
			if old.Status != ReviewStatusPending && old.Status != ReviewStatusChangesRequested {
				return fmt.Errorf("%w: review %q is %s", ErrConflict, old.ID, old.Status)
			}
			if review.Version <= old.Version {
				return fmt.Errorf("%w: review %q version %d must be greater than %d",
					ErrConflict, old.ID, review.Version, old.Version)
			}

			now := tx.now()
			result, err := tx.q.ExecContext(ctx,
				`UPDATE reviews
				 SET status = ?, superseded_by = ?, updated_at = ?
				 WHERE id = ? AND status IN (?, ?)`,
				ReviewStatusSuperseded, review.ID, formatTime(now), old.ID,
				ReviewStatusPending, ReviewStatusChangesRequested)
			if err != nil {
				return fmt.Errorf("supersede review %q: %w", old.ID, err)
			}
			affected, err := result.RowsAffected()
			if err != nil {
				return fmt.Errorf("supersede review %q: %w", old.ID, err)
			}
			if affected == 0 {
				return fmt.Errorf("%w: review %q is no longer open", ErrConflict, old.ID)
			}
		}

		now := tx.now()
		review.CreatedAt = now
		review.UpdatedAt = now
		if err := tx.insertReview(ctx, review); err != nil {
			return err
		}
		return tx.enqueueWebhook(ctx, WebhookReviewCreated, "review", review.ID, review.Status)
	})
	if err != nil {
		return Review{}, err
	}
	return review, nil
}

func (d *data) insertReview(ctx context.Context, review Review) error {
	_, err := d.q.ExecContext(ctx,
		`INSERT INTO reviews (
			id, title, file_path, file_id, version, origin, notes, status,
			decision_note, supersedes_id, superseded_by, created_at, updated_at, decided_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', ?, ?, '')`,
		review.ID, review.Title, review.FilePath, review.FileID, review.Version,
		review.Origin, review.Notes, review.Status, review.SupersedesID,
		formatTime(review.CreatedAt), formatTime(review.UpdatedAt))
	if err != nil {
		return fmt.Errorf("insert review %q: %w", review.ID, err)
	}
	return nil
}

// Review returns one review by ID. A missing review wraps ErrNotFound.
func (d *data) Review(ctx context.Context, id string) (Review, error) {
	review, err := scanReview(d.q.QueryRowContext(ctx,
		`SELECT id, title, file_path, file_id, version, origin, notes, status,
			decision_note, supersedes_id, superseded_by, created_at, updated_at, decided_at
		 FROM reviews WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Review{}, fmt.Errorf("review %q: %w", id, ErrNotFound)
	}
	if err != nil {
		return Review{}, fmt.Errorf("read review %q: %w", id, err)
	}
	return review, nil
}

// Reviews returns reviews with the given status, or every review when status
// is empty, ordered by creation time.
func (d *data) Reviews(ctx context.Context, status string) ([]Review, error) {
	if status != "" && !validReviewStatus(status) {
		return nil, fmt.Errorf("invalid review status %q", status)
	}
	statement := `SELECT id, title, file_path, file_id, version, origin, notes, status,
		decision_note, supersedes_id, superseded_by, created_at, updated_at, decided_at
		FROM reviews`
	var args []any
	if status != "" {
		statement += ` WHERE status = ?`
		args = append(args, status)
	}
	statement += ` ORDER BY created_at, id`

	rows, err := d.q.QueryContext(ctx, statement, args...)
	if err != nil {
		return nil, fmt.Errorf("list %q reviews: %w", status, err)
	}
	defer func() { _ = rows.Close() }()

	var reviews []Review
	for rows.Next() {
		review, err := scanReview(rows)
		if err != nil {
			return nil, fmt.Errorf("list %q reviews: %w", status, err)
		}
		reviews = append(reviews, review)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list %q reviews: %w", status, err)
	}
	return reviews, nil
}

// DecideReview records a user decision for a pending review. It returns
// ErrConflict when the review has already been decided or superseded. The
// review.decided event commits with the status change.
func (s *Store) DecideReview(ctx context.Context, id, decision, note string) (Review, error) {
	if decision != ReviewStatusApproved && decision != ReviewStatusChangesRequested {
		return Review{}, fmt.Errorf("invalid review decision %q", decision)
	}
	var review Review
	err := s.Tx(ctx, func(tx *Tx) error {
		now := tx.now()
		result, err := tx.q.ExecContext(ctx,
			`UPDATE reviews
			 SET status = ?, decision_note = ?, updated_at = ?, decided_at = ?
			 WHERE id = ? AND status = ?`,
			decision, note, formatTime(now), formatTime(now), id, ReviewStatusPending)
		if err != nil {
			return fmt.Errorf("decide review %q: %w", id, err)
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("decide review %q: %w", id, err)
		}
		if affected == 0 {
			current, err := tx.Review(ctx, id)
			if err != nil {
				return err
			}
			return fmt.Errorf("%w: review %q is %s", ErrConflict, id, current.Status)
		}
		if review, err = tx.Review(ctx, id); err != nil {
			return err
		}
		return tx.enqueueWebhook(ctx, WebhookReviewDecided, "review", review.ID, review.Status)
	})
	if err != nil {
		return Review{}, err
	}
	return review, nil
}

// CreateRequest inserts an open request and its request.created event in one
// transaction.
func (s *Store) CreateRequest(ctx context.Context, request Request) (Request, error) {
	if request.ID == "" {
		id, err := newAgentID("req_")
		if err != nil {
			return Request{}, err
		}
		request.ID = id
	}
	if request.Status == "" {
		request.Status = RequestStatusOpen
	}
	if err := validateRequest(request); err != nil {
		return Request{}, err
	}
	request.ClaimedBy = ""
	request.ClaimedAt = time.Time{}
	request.Result = ""
	request.FailureReason = ""
	request.ClosedAt = time.Time{}

	err := s.Tx(ctx, func(tx *Tx) error {
		return tx.insertRequest(ctx, &request)
	})
	if err != nil {
		return Request{}, err
	}
	return request, nil
}

// CreateWikiRequest inserts an open wiki request unless one is already open or
// claimed and less than six days old. The returned request is the existing
// active request when created is false. An older active request is marked
// failed and replaced, so an agent thread that died mid-run cannot block every
// later weekly run. The check, abandonment, and insert share one transaction.
func (s *Store) CreateWikiRequest(ctx context.Context, instruction string) (Request, bool, error) {
	request := Request{
		Scope:       RequestScopeWiki,
		Instruction: strings.TrimSpace(instruction),
		Status:      RequestStatusOpen,
	}
	created := false
	err := s.Tx(ctx, func(tx *Tx) error {
		active, ok, err := tx.activeRequestByScope(ctx, RequestScopeWiki)
		if err != nil {
			return err
		}
		if ok {
			if tx.now().Sub(active.CreatedAt) <= wikiRequestAbandonAfter {
				request = active
				return nil
			}
			if err := tx.abandonWikiRequest(ctx, active, wikiRequestSupersededReason); err != nil {
				return err
			}
		}
		id, err := newAgentID("req_")
		if err != nil {
			return err
		}
		request.ID = id
		request.ClaimedBy = ""
		request.ClaimedAt = time.Time{}
		request.Result = ""
		request.FailureReason = ""
		request.ClosedAt = time.Time{}
		if err := validateRequest(request); err != nil {
			return err
		}
		if err := tx.insertRequest(ctx, &request); err != nil {
			return err
		}
		created = true
		return nil
	})
	if err != nil {
		return Request{}, false, err
	}
	return request, created, nil
}

// abandonWikiRequest closes an open or claimed wiki request as failed without
// requiring the original claimer, which may be gone. Its request.failed event
// commits with the status change.
func (d *data) abandonWikiRequest(ctx context.Context, request Request, reason string) error {
	now := d.now()
	result, err := d.q.ExecContext(ctx,
		`UPDATE requests
		 SET status = ?, failure_reason = ?, closed_at = ?, updated_at = ?
		 WHERE id = ? AND status IN (?, ?)`,
		RequestStatusFailed, reason, formatTime(now), formatTime(now),
		request.ID, RequestStatusOpen, RequestStatusClaimed)
	if err != nil {
		return fmt.Errorf("abandon wiki request %q: %w", request.ID, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("abandon wiki request %q: %w", request.ID, err)
	}
	if affected == 0 {
		return fmt.Errorf("%w: wiki request %q is no longer active", ErrConflict, request.ID)
	}
	return d.enqueueWebhook(ctx, WebhookRequestFailed, "request", request.ID, RequestStatusFailed)
}

func (d *data) insertRequest(ctx context.Context, request *Request) error {
	now := d.now()
	request.CreatedAt = now
	request.UpdatedAt = now
	if _, err := d.q.ExecContext(ctx,
		`INSERT INTO requests (
			id, device_path, opc_path, file_id, scope, page, instruction, status,
			claimed_by, claimed_at, result, failure_reason, created_at, updated_at, closed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '', ?, ?, '')`,
		request.ID, request.DevicePath, request.OPCPath, request.FileID,
		request.Scope, request.Page, request.Instruction, request.Status,
		formatTime(request.CreatedAt), formatTime(request.UpdatedAt)); err != nil {
		return fmt.Errorf("insert request %q: %w", request.ID, err)
	}
	return d.enqueueWebhook(ctx, WebhookRequestCreated, "request", request.ID, request.Status)
}

// activeRequestByScope returns an open or claimed request for scope, oldest
// first. The boolean is false when no such request exists.
func (d *data) activeRequestByScope(ctx context.Context, scope string) (Request, bool, error) {
	request, err := scanRequest(d.q.QueryRowContext(ctx,
		`SELECT id, device_path, opc_path, file_id, scope, page, instruction, status,
			claimed_by, claimed_at, result, failure_reason, created_at, updated_at, closed_at
		 FROM requests WHERE scope = ? AND status IN (?, ?)
		 ORDER BY created_at, id LIMIT 1`, scope, RequestStatusOpen, RequestStatusClaimed))
	if errors.Is(err, sql.ErrNoRows) {
		return Request{}, false, nil
	}
	if err != nil {
		return Request{}, false, fmt.Errorf("read active %s request: %w", scope, err)
	}
	return request, true, nil
}

// Request returns one request by ID. A missing request wraps ErrNotFound.
func (d *data) Request(ctx context.Context, id string) (Request, error) {
	request, err := scanRequest(d.q.QueryRowContext(ctx,
		`SELECT id, device_path, opc_path, file_id, scope, page, instruction, status,
			claimed_by, claimed_at, result, failure_reason, created_at, updated_at, closed_at
		 FROM requests WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Request{}, fmt.Errorf("request %q: %w", id, ErrNotFound)
	}
	if err != nil {
		return Request{}, fmt.Errorf("read request %q: %w", id, err)
	}
	return request, nil
}

// Requests returns requests with the given status, or every request when
// status is empty, ordered by creation time.
func (d *data) Requests(ctx context.Context, status string) ([]Request, error) {
	if status != "" && !validRequestStatus(status) {
		return nil, fmt.Errorf("invalid request status %q", status)
	}
	statement := `SELECT id, device_path, opc_path, file_id, scope, page, instruction, status,
		claimed_by, claimed_at, result, failure_reason, created_at, updated_at, closed_at
		FROM requests`
	var args []any
	if status != "" {
		statement += ` WHERE status = ?`
		args = append(args, status)
	}
	statement += ` ORDER BY created_at, id`

	rows, err := d.q.QueryContext(ctx, statement, args...)
	if err != nil {
		return nil, fmt.Errorf("list %q requests: %w", status, err)
	}
	defer func() { _ = rows.Close() }()

	var requests []Request
	for rows.Next() {
		request, err := scanRequest(rows)
		if err != nil {
			return nil, fmt.Errorf("list %q requests: %w", status, err)
		}
		requests = append(requests, request)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list %q requests: %w", status, err)
	}
	return requests, nil
}

// ClaimRequest atomically moves an open request to claimed by agent. A second
// claimer gets ErrConflict, never a shared claim. The request.claimed event
// commits with the update.
func (s *Store) ClaimRequest(ctx context.Context, id, agent string) (Request, error) {
	agent = strings.TrimSpace(agent)
	if agent == "" {
		return Request{}, errors.New("request claimer is empty")
	}
	var request Request
	err := s.Tx(ctx, func(tx *Tx) error {
		now := tx.now()
		result, err := tx.q.ExecContext(ctx,
			`UPDATE requests
			 SET status = ?, claimed_by = ?, claimed_at = ?, updated_at = ?
			 WHERE id = ? AND status = ?`,
			RequestStatusClaimed, agent, formatTime(now), formatTime(now), id, RequestStatusOpen)
		if err != nil {
			return fmt.Errorf("claim request %q: %w", id, err)
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("claim request %q: %w", id, err)
		}
		if affected == 0 {
			current, err := tx.Request(ctx, id)
			if err != nil {
				return err
			}
			return fmt.Errorf("%w: request %q is %s", ErrConflict, id, current.Status)
		}
		if request, err = tx.Request(ctx, id); err != nil {
			return err
		}
		return tx.enqueueWebhook(ctx, WebhookRequestClaimed, "request", request.ID, request.Status)
	})
	if err != nil {
		return Request{}, err
	}
	return request, nil
}

// CompleteRequest closes a claimed request as done. Only the agent that
// claimed the request can complete it. The request.completed event commits
// with the status change.
func (s *Store) CompleteRequest(ctx context.Context, id, agent, result string) (Request, error) {
	result = strings.TrimSpace(result)
	if result == "" {
		return Request{}, errors.New("request result is empty")
	}
	return s.finishRequest(ctx, id, agent, RequestStatusDone, "result", result, WebhookRequestCompleted)
}

// FailRequest closes a claimed request as failed. Only the agent that claimed
// the request can fail it. The request.failed event commits with the status
// change.
func (s *Store) FailRequest(ctx context.Context, id, agent, reason string) (Request, error) {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		return Request{}, errors.New("request failure reason is empty")
	}
	return s.finishRequest(ctx, id, agent, RequestStatusFailed, "failure_reason", reason, WebhookRequestFailed)
}

func (s *Store) finishRequest(
	ctx context.Context,
	id, agent, status, column, detail, eventType string,
) (Request, error) {
	agent = strings.TrimSpace(agent)
	if agent == "" {
		return Request{}, errors.New("request agent is empty")
	}
	var request Request
	err := s.Tx(ctx, func(tx *Tx) error {
		now := tx.now()
		statement := fmt.Sprintf(
			`UPDATE requests
			 SET status = ?, %s = ?, closed_at = ?, updated_at = ?
			 WHERE id = ? AND status = ? AND claimed_by = ?`, column)
		result, err := tx.q.ExecContext(ctx, statement,
			status, detail, formatTime(now), formatTime(now), id, RequestStatusClaimed, agent)
		if err != nil {
			return fmt.Errorf("finish request %q: %w", id, err)
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("finish request %q: %w", id, err)
		}
		if affected == 0 {
			current, err := tx.Request(ctx, id)
			if err != nil {
				return err
			}
			if current.Status != RequestStatusClaimed {
				return fmt.Errorf("%w: request %q is %s", ErrConflict, id, current.Status)
			}
			return fmt.Errorf("%w: request %q is claimed by another agent", ErrConflict, id)
		}
		if request, err = tx.Request(ctx, id); err != nil {
			return err
		}
		return tx.enqueueWebhook(ctx, eventType, "request", request.ID, request.Status)
	})
	if err != nil {
		return Request{}, err
	}
	return request, nil
}

func scanReview(row rowScanner) (Review, error) {
	var review Review
	var createdAt, updatedAt, decidedAt string
	err := row.Scan(
		&review.ID, &review.Title, &review.FilePath, &review.FileID, &review.Version,
		&review.Origin, &review.Notes, &review.Status, &review.DecisionNote,
		&review.SupersedesID, &review.SupersededBy, &createdAt, &updatedAt, &decidedAt,
	)
	if err != nil {
		return Review{}, err
	}
	if review.CreatedAt, err = parseTime("review created_at", createdAt); err != nil {
		return Review{}, err
	}
	if review.UpdatedAt, err = parseTime("review updated_at", updatedAt); err != nil {
		return Review{}, err
	}
	if decidedAt != "" {
		if review.DecidedAt, err = parseTime("review decided_at", decidedAt); err != nil {
			return Review{}, err
		}
	}
	return review, nil
}

func scanRequest(row rowScanner) (Request, error) {
	var request Request
	var claimedAt, createdAt, updatedAt, closedAt string
	err := row.Scan(
		&request.ID, &request.DevicePath, &request.OPCPath, &request.FileID,
		&request.Scope, &request.Page, &request.Instruction, &request.Status,
		&request.ClaimedBy, &claimedAt, &request.Result, &request.FailureReason,
		&createdAt, &updatedAt, &closedAt,
	)
	if err != nil {
		return Request{}, err
	}
	if request.CreatedAt, err = parseTime("request created_at", createdAt); err != nil {
		return Request{}, err
	}
	if request.UpdatedAt, err = parseTime("request updated_at", updatedAt); err != nil {
		return Request{}, err
	}
	if claimedAt != "" {
		if request.ClaimedAt, err = parseTime("request claimed_at", claimedAt); err != nil {
			return Request{}, err
		}
	}
	if closedAt != "" {
		if request.ClosedAt, err = parseTime("request closed_at", closedAt); err != nil {
			return Request{}, err
		}
	}
	return request, nil
}
