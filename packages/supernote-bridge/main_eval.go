package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/infer"
	"github.com/samjwillis97/nix-config/packages/supernote-bridge/internal/llm"
)

// evalCaseFile is a labelled extraction regression set read from a private
// path at run time. None of it is compiled into the binary.
type evalCaseFile struct {
	Notebook string     `json:"notebook"`
	Groups   []string   `json:"groups"`
	Cases    []evalCase `json:"cases"`
}

type evalCase struct {
	Name     string         `json:"name"`
	Date     string         `json:"date"`
	Text     string         `json:"text"`
	Expected []evalExpected `json:"expected"`
	No       []string       `json:"no"`
	// Strict makes every extracted item that is not an expected item a false
	// positive. Non-strict cases only count items matching a No pattern.
	Strict bool `json:"strict"`
}

type evalExpected struct {
	Kind  string `json:"kind"`
	Quote string `json:"quote"`
}

type evalCaseResult struct {
	Case           evalCase
	Pass           bool
	Error          error
	Reply          string
	Rejected       []string
	Matches        []evalMatch
	FalsePositives []evalItem
	FalseNegatives []evalExpected
}

type evalMatch struct {
	Expected   evalExpected
	Confidence float64
	Found      bool
}

type evalItem struct {
	Kind       string
	Quote      string
	Confidence float64
	Reason     string
}

type evalSummary struct {
	Cases          int
	Passed         int
	Expected       int
	Found          int
	FalsePositives int
	FalseNegatives int
	HighConfidence int
}

// runEval checks one labelled extraction case file against a live
// OpenAI-compatible endpoint. The case file stays outside the repository.
func runEval(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string, logger *slog.Logger) int {
	fs := flag.NewFlagSet("eval", flag.ContinueOnError)
	fs.SetOutput(stderr)
	casesPath := fs.String("cases", "", "path to a labelled extraction case file")
	baseURL := fs.String("base-url", getenv("SUPERNOTE_BRIDGE_LLM_BASE_URL"), "OpenAI-compatible base URL")
	model := fs.String("model", getenv("SUPERNOTE_BRIDGE_LLM_MODEL"), "model name")
	apiKeyFile := fs.String("api-key-file", getenv("SUPERNOTE_BRIDGE_LLM_API_KEY_FILE"), "file containing the API key; empty for no key")
	apiKeyEnv := fs.String("api-key-env", "SUPERNOTE_BRIDGE_LLM_API_KEY", "environment variable containing the API key when -api-key-file is empty")
	structuredOutput := fs.String("structured-output", defaultEvalStructuredOutput(getenv), "structured output mode: none, json_object, or json_schema")
	timezone := fs.String("timezone", defaultEvalTimezone(getenv), "timezone for relative dates")
	verbose := fs.Bool("verbose", false, "print raw model replies and rejection reasons for failing cases")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if strings.TrimSpace(*casesPath) == "" {
		fmt.Fprintln(stderr, "supernote-bridge eval: --cases is required")
		return 2
	}
	if strings.TrimSpace(*baseURL) == "" {
		fmt.Fprintln(stderr, "supernote-bridge eval: --base-url or SUPERNOTE_BRIDGE_LLM_BASE_URL is required")
		return 2
	}
	if strings.TrimSpace(*model) == "" {
		fmt.Fprintln(stderr, "supernote-bridge eval: --model or SUPERNOTE_BRIDGE_LLM_MODEL is required")
		return 2
	}
	loc, err := time.LoadLocation(strings.TrimSpace(*timezone))
	if err != nil {
		fmt.Fprintf(stderr, "supernote-bridge eval: timezone %q: %v\n", *timezone, err)
		return 2
	}
	mode, err := evalMode(*structuredOutput)
	if err != nil {
		fmt.Fprintln(stderr, "supernote-bridge eval:", err)
		return 2
	}
	key, err := evalAPIKey(*apiKeyFile, *apiKeyEnv, getenv)
	if err != nil {
		fmt.Fprintln(stderr, "supernote-bridge eval:", err)
		return 1
	}

	file, err := readEvalCases(*casesPath, loc)
	if err != nil {
		fmt.Fprintln(stderr, "supernote-bridge eval:", err)
		return 1
	}
	client := llm.NewClient(*baseURL, *model, key, mode, &http.Client{Timeout: 180 * time.Second})
	if err := runEvalCases(ctx, file, client, loc, stdout, *verbose); err != nil {
		logger.Error("supernote-bridge eval failed", "error", err)
		return 1
	}
	return 0
}

func defaultEvalStructuredOutput(getenv func(string) string) string {
	if value := strings.TrimSpace(getenv("SUPERNOTE_BRIDGE_LLM_STRUCTURED_OUTPUT")); value != "" {
		return value
	}
	return string(llm.ModeNone)
}

func defaultEvalTimezone(getenv func(string) string) string {
	if value := strings.TrimSpace(getenv("SUPERNOTE_BRIDGE_TIMEZONE")); value != "" {
		return value
	}
	return "Australia/Sydney"
}

func evalMode(value string) (llm.Mode, error) {
	switch mode := llm.Mode(strings.TrimSpace(value)); mode {
	case llm.ModeNone, llm.ModeJSONObject, llm.ModeJSONSchema:
		return mode, nil
	default:
		return "", fmt.Errorf("structured output must be none, json_object, or json_schema, got %q", value)
	}
}

func evalAPIKey(path, envName string, getenv func(string) string) (string, error) {
	if strings.TrimSpace(path) != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return "", fmt.Errorf("read API key file: %w", err)
		}
		return strings.TrimSpace(string(data)), nil
	}
	if strings.TrimSpace(envName) == "" {
		return "", nil
	}
	return strings.TrimSpace(getenv(envName)), nil
}

func readEvalCases(path string, loc *time.Location) (evalCaseFile, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return evalCaseFile{}, fmt.Errorf("read cases: %w", err)
	}
	var file evalCaseFile
	if err := json.Unmarshal(data, &file); err != nil {
		return evalCaseFile{}, fmt.Errorf("parse cases: %w", err)
	}
	if len(file.Cases) == 0 {
		return evalCaseFile{}, errors.New("cases file has no cases")
	}
	seen := make(map[string]bool, len(file.Cases))
	for i := range file.Cases {
		c := &file.Cases[i]
		if strings.TrimSpace(c.Name) == "" {
			c.Name = fmt.Sprintf("case-%d", i+1)
		}
		if seen[c.Name] {
			return evalCaseFile{}, fmt.Errorf("duplicate case name %q", c.Name)
		}
		seen[c.Name] = true
		if strings.TrimSpace(c.Text) == "" {
			return evalCaseFile{}, fmt.Errorf("case %q has no page text", c.Name)
		}
		if _, err := time.ParseInLocation("2006-01-02", strings.TrimSpace(c.Date), loc); err != nil {
			return evalCaseFile{}, fmt.Errorf("case %q date %q: %w", c.Name, c.Date, err)
		}
		for _, expected := range c.Expected {
			if expected.Kind != "task" && expected.Kind != "event" {
				return evalCaseFile{}, fmt.Errorf("case %q expected kind %q is not task or event", c.Name, expected.Kind)
			}
			if strings.TrimSpace(expected.Quote) == "" {
				return evalCaseFile{}, fmt.Errorf("case %q has an expected item without a quote", c.Name)
			}
		}
		for _, quote := range c.No {
			if strings.TrimSpace(quote) == "" {
				return evalCaseFile{}, fmt.Errorf("case %q has an empty No pattern", c.Name)
			}
		}
	}
	return file, nil
}

func runEvalCases(ctx context.Context, file evalCaseFile, completer infer.Completer, loc *time.Location, out io.Writer, verbose bool) error {
	var summary evalSummary
	summary.Cases = len(file.Cases)
	for _, c := range file.Cases {
		if err := ctx.Err(); err != nil {
			return err
		}
		result := evaluateCase(ctx, c, file.Notebook, file.Groups, completer, loc)
		summary.Expected += len(result.Matches)
		for _, match := range result.Matches {
			if match.Found {
				summary.Found++
				if match.Confidence >= 0.7 {
					summary.HighConfidence++
				}
			}
		}
		summary.FalsePositives += len(result.FalsePositives)
		summary.FalseNegatives += len(result.FalseNegatives)
		if result.Pass {
			summary.Passed++
		}
		printEvalCase(out, result)
		if verbose && !result.Pass {
			for _, reason := range result.Rejected {
				fmt.Fprintf(out, "  rejected: %s\n", reason)
			}
			if result.Reply != "" {
				fmt.Fprintf(out, "  model reply: %s\n", evalTruncate(result.Reply))
			}
		}
	}
	fmt.Fprintf(out, "\nsummary: %d/%d cases passed; expected items %d/%d found; false positives %d; false negatives %d; expected items at or above 0.7: %d/%d\n",
		summary.Passed, summary.Cases, summary.Found, summary.Expected,
		summary.FalsePositives, summary.FalseNegatives, summary.HighConfidence, summary.Expected)
	return nil
}

func evaluateCase(ctx context.Context, c evalCase, notebook string, groups []string, completer infer.Completer, loc *time.Location) evalCaseResult {
	result := evalCaseResult{Case: c}
	today, _ := time.ParseInLocation("2006-01-02", strings.TrimSpace(c.Date), loc)
	extraction, err := infer.Extract(ctx, completer, infer.Request{
		PageText: c.Text,
		Today:    today,
		Loc:      loc,
		Notebook: notebook,
		Groups:   groups,
	})
	if err != nil {
		result.Error = err
		for _, expected := range c.Expected {
			result.FalseNegatives = append(result.FalseNegatives, expected)
		}
		result.Matches = make([]evalMatch, len(c.Expected))
		for i, expected := range c.Expected {
			result.Matches[i] = evalMatch{Expected: expected}
		}
		return result
	}
	result.Reply = extraction.Reply
	for _, rejected := range extraction.Rejected {
		result.Rejected = append(result.Rejected, rejected.Reason)
	}

	items := make([]evalItem, 0, len(extraction.Items))
	for _, item := range extraction.Items {
		items = append(items, evalItem{
			Kind:       item.Kind,
			Quote:      item.Quote,
			Confidence: item.Confidence,
			Reason:     item.Reason,
		})
	}

	used := make([]bool, len(items))
	result.Matches = make([]evalMatch, len(c.Expected))
	for i, expected := range c.Expected {
		match := evalMatch{Expected: expected}
		for j, item := range items {
			if used[j] || item.Kind != expected.Kind || !evalQuoteMatches(item.Quote, expected.Quote) {
				continue
			}
			used[j] = true
			match.Found = true
			match.Confidence = item.Confidence
			break
		}
		result.Matches[i] = match
		if !match.Found {
			result.FalseNegatives = append(result.FalseNegatives, expected)
		}
	}

	for j, item := range items {
		if used[j] {
			continue
		}
		switch {
		case c.Strict:
			result.FalsePositives = append(result.FalsePositives, item)
		case evalMatchesAny(item.Quote, c.No):
			result.FalsePositives = append(result.FalsePositives, item)
		}
	}
	result.Pass = result.Error == nil && len(result.FalsePositives) == 0 && len(result.FalseNegatives) == 0
	return result
}

func printEvalCase(out io.Writer, result evalCaseResult) {
	status := "FAIL"
	if result.Pass {
		status = "PASS"
	}
	high := 0
	for _, match := range result.Matches {
		if match.Found && match.Confidence >= 0.7 {
			high++
		}
	}
	fmt.Fprintf(out, "%s %s (%s): expected %d/%d found, false positives %d, false negatives %d, expected at or above 0.7: %d/%d\n",
		status, result.Case.Name, result.Case.Date, len(result.Matches)-len(result.FalseNegatives), len(result.Matches),
		len(result.FalsePositives), len(result.FalseNegatives), high, len(result.Matches))
	if result.Error != nil {
		fmt.Fprintf(out, "  error: %v\n", result.Error)
	}
	for _, match := range result.Matches {
		if match.Found {
			fmt.Fprintf(out, "  %s %.2f: %s\n", match.Expected.Kind, match.Confidence, evalTruncate(match.Expected.Quote))
			continue
		}
		fmt.Fprintf(out, "  %s missing: %s\n", match.Expected.Kind, evalTruncate(match.Expected.Quote))
	}
	for _, item := range result.FalsePositives {
		fmt.Fprintf(out, "  false positive %s %.2f: %s\n", item.Kind, item.Confidence, evalTruncate(item.Quote))
		if item.Reason != "" {
			fmt.Fprintf(out, "    reason: %s\n", evalTruncate(item.Reason))
		}
	}
}

func evalMatchesAny(quote string, patterns []string) bool {
	for _, pattern := range patterns {
		if evalQuoteMatches(quote, pattern) {
			return true
		}
	}
	return false
}

// evalQuoteMatches accepts the model's verbatim OCR quote and a labelled line
// when either normalised text contains the other. Labels may be prefixes of a
// wrapped line, and the model may or may not include the surrounding words.
func evalQuoteMatches(a, b string) bool {
	na, nb := evalNormalize(a), evalNormalize(b)
	if na == "" || nb == "" {
		return false
	}
	return strings.Contains(na, nb) || strings.Contains(nb, na)
}

func evalNormalize(text string) string {
	return strings.ToLower(strings.Join(strings.Fields(text), " "))
}

func evalTruncate(text string) string {
	const limit = 100
	text = strings.Join(strings.Fields(text), " ")
	if len(text) <= limit {
		return text
	}
	return text[:limit] + "..."
}
