package opc

import (
	"encoding/json"
	"fmt"
	"strings"
)

// toolResultPayload returns the JSON payload of a tool result. Structured
// content is preferred; a text block carrying the JSON envelope is the
// fallback for servers that leave structuredContent empty.
func toolResultPayload(name string, result *toolResult) (json.RawMessage, error) {
	if !isNull(result.StructuredContent) {
		return result.StructuredContent, nil
	}
	text := strings.TrimSpace(result.text())
	if text == "" {
		return nil, fmt.Errorf("opc: %s: empty result", name)
	}
	return []byte(text), nil
}

// toolFailure returns the error for a failed tool result together with the
// server's structured error details, including details carried in a JSON text
// block when structuredContent is absent.
func (c *Client) toolFailure(name string, result *toolResult) (error, errorDetails) {
	err := c.toolError(name, result)
	if err == nil {
		return nil, errorDetails{}
	}
	details := c.errorDetails(result.StructuredContent)
	if !details.failed && isNull(result.StructuredContent) {
		details = c.errorDetails([]byte(strings.TrimSpace(result.text())))
	}
	return err, details
}

func errorTextContains(text string, substrings ...string) bool {
	text = strings.ToLower(text)
	for _, substring := range substrings {
		if strings.Contains(text, substring) {
			return true
		}
	}
	return false
}
