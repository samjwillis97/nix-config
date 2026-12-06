package infer

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// rawItem is the model's item shape before validation.
type rawItem struct {
	Kind       string    `json:"kind"`
	Text       string    `json:"text"`
	Detail     *string   `json:"detail"`
	Quote      string    `json:"quote"`
	Confidence flexFloat `json:"confidence"`
	Reason     *string   `json:"reason"`
	Matches    *string   `json:"matches"`
	Group      *string   `json:"group"`
	Due        *string   `json:"due"`
	Start      *string   `json:"start"`
	End        *string   `json:"end"`
	AllDay     *bool     `json:"all_day"`
	Location   *string   `json:"location"`
}

// flexFloat accepts a JSON number or a number written as a string.
type flexFloat float64

func (f *flexFloat) UnmarshalJSON(data []byte) error {
	data = bytes.TrimSpace(data)
	if len(data) == 0 || bytes.Equal(data, []byte("null")) {
		*f = 0
		return nil
	}
	if data[0] == '"' {
		var text string
		if err := json.Unmarshal(data, &text); err != nil {
			return err
		}
		value, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
		if err != nil {
			return fmt.Errorf("confidence %q is not a number", text)
		}
		*f = flexFloat(value)
		return nil
	}
	var value float64
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	*f = flexFloat(value)
	return nil
}

// parseReply extracts the items array from a model reply, tolerating markdown
// code fences and surrounding prose. An error means the reply is unusable and
// should be retried.
func parseReply(reply string) ([]json.RawMessage, error) {
	object, ok := firstJSONObject(stripCodeFence(reply))
	if !ok {
		return nil, errors.New("reply did not contain a JSON object")
	}

	var payload struct {
		Items *[]json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal([]byte(object), &payload); err != nil {
		return nil, fmt.Errorf("reply is not a valid page items object: %w", err)
	}
	if payload.Items == nil {
		return nil, errors.New(`reply has no "items" array`)
	}
	return *payload.Items, nil
}

// stripCodeFence returns the contents of the first markdown code fence, or the
// reply unchanged when it has none.
func stripCodeFence(reply string) string {
	start := strings.Index(reply, "```")
	if start < 0 {
		return reply
	}
	rest := reply[start+3:]
	if newline := strings.IndexByte(rest, '\n'); newline >= 0 {
		rest = rest[newline+1:]
	}
	if end := strings.Index(rest, "```"); end >= 0 {
		return rest[:end]
	}
	return rest
}

// firstJSONObject returns the first balanced JSON object in text, ignoring
// braces inside JSON strings and their escapes.
func firstJSONObject(text string) (string, bool) {
	start := strings.IndexByte(text, '{')
	if start < 0 {
		return "", false
	}

	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(text); i++ {
		c := text[i]
		if inString {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}

		switch c {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return text[start : i+1], true
			}
		}
	}
	return "", false
}
