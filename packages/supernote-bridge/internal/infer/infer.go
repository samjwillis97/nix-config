// Package infer extracts tasks and calendar events from the OCR text of one
// handwritten notebook page with a language model, then validates the model's
// reply. It makes no network calls itself; callers supply a Completer.
package infer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Completer performs one structured-output language model call.
type Completer interface {
	Complete(ctx context.Context, system, user string, schema json.RawMessage, schemaName string) (string, error)
}

// Existing is an item already extracted from the page. Kind is "task" or
// "event".
type Existing struct {
	ID   string
	Kind string
	Text string
}

// Request is one page extraction request.
type Request struct {
	PageText string
	Today    time.Time      // the date the page is being read; only the date part is used. Relative dates resolve from it
	Loc      *time.Location // the owner's timezone, such as Australia/Sydney
	Existing []Existing
	Notebook string   // notebook file name, such as DAILY.note; a hint for the task group
	Groups   []string // available task group titles
}

// Item is one extracted task or event.
type Item struct {
	Kind       string     // "task" or "event"
	Text       string     // short, clean title written by the model
	Detail     string     // optional extra context
	Quote      string     // the handwritten line(s) the item came from, verbatim
	Confidence float64    // 0..1 as stated by the model
	Reason     string     // the model's one-sentence explanation of its confidence; may be empty
	Matches    string     // ID of an Existing item this is a reworded version of, or ""
	Group      string     // optional task group title chosen from the available groups; empty when ungrouped
	Due        *time.Time // tasks only; date or time if the page states one
	DueHasTime bool
	Start, End time.Time // events only; End zero means a default of one hour for timed events, or the same day for all-day
	AllDay     bool
	Location   string
}

// Rejected is a model item that failed validation.
type Rejected struct {
	Raw    json.RawMessage
	Reason string
}

// Result is the validated extraction.
type Result struct {
	Items    []Item
	Rejected []Rejected
	Reply    string // the model reply that was parsed, for debug logging
}

// Extract asks the model for the page's tasks and events and validates its
// reply. Invalid items are reported in Result.Rejected. A reply that is not
// parseable or not in the expected shape is retried once; a second failure is
// returned as an error that does not contain the page text.
func Extract(ctx context.Context, c Completer, req Request) (Result, error) {
	if req.Loc == nil {
		return Result{}, errors.New("infer: request location is required")
	}

	user := buildUserPrompt(req)
	reply, err := c.Complete(ctx, SystemPrompt, user, Schema(), SchemaName)
	if err != nil {
		return Result{}, fmt.Errorf("infer: complete: %w", err)
	}

	rawItems, parseErr := parseReply(reply)
	if parseErr != nil {
		retryUser := user + "\n\nYour previous reply was rejected: " + parseErr.Error() +
			"\nReturn only the JSON object matching the schema."
		reply, err = c.Complete(ctx, SystemPrompt, retryUser, Schema(), SchemaName)
		if err != nil {
			return Result{}, fmt.Errorf("infer: complete after retry: %w", err)
		}
		rawItems, parseErr = parseReply(reply)
		if parseErr != nil {
			return Result{}, fmt.Errorf("infer: parse model reply after retry: %w", parseErr)
		}
	}

	result := validateItems(rawItems, req)
	result.Reply = reply
	return result, nil
}

// referenceDate returns today's calendar date at midnight in the request's
// location. Only Today's date part is used, as the request documents.
func referenceDate(req Request) time.Time {
	date := req.Today
	return time.Date(date.Year(), date.Month(), date.Day(), 0, 0, 0, 0, req.Loc)
}
