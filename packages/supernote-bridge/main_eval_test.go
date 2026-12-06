package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
	_ "time/tzdata"
)

type evalFakeCompleter struct {
	replies []string
	calls   int
}

func (f *evalFakeCompleter) Complete(_ context.Context, _, _ string, _ json.RawMessage, _ string) (string, error) {
	index := f.calls
	f.calls++
	if index < len(f.replies) {
		return f.replies[index], nil
	}
	return `{"items":[]}`, nil
}

func evalTaskReply(quote string, confidence float64) string {
	data, err := json.Marshal(map[string]any{"items": []any{
		map[string]any{
			"kind": "task", "text": "Synthetic task", "quote": quote,
			"confidence": confidence,
		},
	}})
	if err != nil {
		panic(err)
	}
	return string(data)
}

func TestRunEvalCasesScoresPassFalsePositiveAndFalseNegative(t *testing.T) {
	loc, err := time.LoadLocation("Australia/Sydney")
	if err != nil {
		t.Fatalf("load location: %v", err)
	}
	file := evalCaseFile{
		Notebook: "DAILY.note",
		Groups:   []string{"Work", "Personal"},
		Cases: []evalCase{
			{
				Name: "pass", Date: "2026-12-06",
				Text:     "Call the plumber tomorrow\nA note about the weather",
				Expected: []evalExpected{{Kind: "task", Quote: "Call the plumber tomorrow"}},
				No:       []string{"A note about the weather"},
				Strict:   true,
			},
			{
				Name: "extra", Date: "2026-12-06",
				Text:   "Plan the garden\nA note about the weather",
				No:     []string{"A note about the weather"},
				Strict: true,
			},
			{
				Name: "missing", Date: "2026-12-06",
				Text:     "Call the plumber tomorrow",
				Expected: []evalExpected{{Kind: "task", Quote: "Call the plumber tomorrow"}},
				Strict:   true,
			},
		},
	}
	fake := &evalFakeCompleter{replies: []string{
		evalTaskReply("Call the plumber tomorrow", 0.9),
		evalTaskReply("Plan the garden", 0.9),
		`{"items":[]}`,
	}}

	var out bytes.Buffer
	if err := runEvalCases(context.Background(), file, fake, loc, &out, false); err != nil {
		t.Fatalf("runEvalCases: %v", err)
	}
	text := out.String()
	for _, want := range []string{
		"PASS pass",
		"FAIL extra",
		"FAIL missing",
		"false positives 1",
		"false negatives 1",
		"expected items at or above 0.7: 1/2",
		"1/3 cases passed",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("output does not contain %q:\n%s", want, text)
		}
	}

	var verboseOut bytes.Buffer
	verboseFake := &evalFakeCompleter{replies: []string{
		evalTaskReply("Call the plumber tomorrow", 0.9),
		evalTaskReply("Plan the garden", 0.9),
		`{"items":[]}`,
	}}
	if err := runEvalCases(context.Background(), file, verboseFake, loc, &verboseOut, true); err != nil {
		t.Fatalf("runEvalCases verbose: %v", err)
	}
	if !strings.Contains(verboseOut.String(), "model reply:") {
		t.Errorf("verbose output does not include the model reply:\n%s", verboseOut.String())
	}
}

func TestEvalQuoteMatchesPrefixAndWhitespace(t *testing.T) {
	tests := []struct {
		name string
		a, b string
		want bool
	}{
		{name: "exact", a: "Call the plumber", b: "call the  plumber", want: true},
		{name: "prefix", a: "Question for a colleague: why this design?", b: "Question for a colleague:", want: true},
		{name: "different", a: "Call the plumber", b: "Plan the garden", want: false},
		{name: "empty", a: "", b: "Call the plumber", want: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := evalQuoteMatches(test.a, test.b); got != test.want {
				t.Errorf("evalQuoteMatches(%q, %q) = %v, want %v", test.a, test.b, got, test.want)
			}
		})
	}
}

func TestReadEvalCasesRejectsBadKind(t *testing.T) {
	path := t.TempDir() + "/cases.json"
	data := `{"cases":[{"name":"bad","date":"2026-12-06","text":"x","expected":[{"kind":"note","quote":"x"}]}]}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatalf("write case file: %v", err)
	}
	if _, err := readEvalCases(path, time.UTC); err == nil || !strings.Contains(err.Error(), "not task or event") {
		t.Fatalf("readEvalCases() error = %v, want bad kind", err)
	}
}
