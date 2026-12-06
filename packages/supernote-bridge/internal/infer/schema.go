package infer

import "encoding/json"

// SchemaName is the name of the JSON schema passed to Completer.
const SchemaName = "page_items"

// Schema returns the JSON schema for a page extraction reply. It is strict:
// every property is required and additional properties are refused, with
// nullable types for the optional values.
func Schema() json.RawMessage {
	return json.RawMessage(pageItemsSchema)
}

const pageItemsSchema = `{
  "type": "object",
  "properties": {
    "items": {
      "type": "array",
      "description": "Tasks and events the writer clearly intends to do or attend. Empty when there are none.",
      "items": {
        "type": "object",
        "properties": {
          "kind": {
            "type": "string",
            "enum": ["task", "event"],
            "description": "task for something the writer intends to do, event for something they intend to attend."
          },
          "text": {
            "type": "string",
            "description": "Short, clean title for the item."
          },
          "detail": {
            "type": ["string", "null"],
            "description": "Optional extra context stated on the page."
          },
          "quote": {
            "type": "string",
            "description": "The exact handwritten line or lines, copied verbatim from the page text."
          },
          "confidence": {
            "type": "number",
            "description": "How sure you are that this is a real item the writer intends, from 0 to 1."
          },
          "reason": {
            "type": "string",
            "description": "One short sentence explaining the confidence. When confidence is below 0.9, say what is unclear."
          },
          "matches": {
            "type": ["string", "null"],
            "description": "ID of an existing item this is a reworded or corrected version of, or null."
          },
          "group": {
            "type": ["string", "null"],
            "description": "Task group title from the available groups in the user message, or null when unsure, for an event, or when ungrouped."
          },
          "due": {
            "type": ["string", "null"],
            "description": "Task due date as YYYY-MM-DD, or YYYY-MM-DDTHH:MM when a time is stated; null when not stated."
          },
          "start": {
            "type": ["string", "null"],
            "description": "Event start as YYYY-MM-DDTHH:MM, or YYYY-MM-DD when all_day; null for tasks."
          },
          "end": {
            "type": ["string", "null"],
            "description": "Event end in the same format as start, or null when not stated."
          },
          "all_day": {
            "type": ["boolean", "null"],
            "description": "True for an all-day event, false for a timed event, null for tasks."
          },
          "location": {
            "type": ["string", "null"],
            "description": "Event location when stated on the page, otherwise null."
          }
        },
        "required": ["kind", "text", "detail", "quote", "confidence", "reason", "matches", "group", "due", "start", "end", "all_day", "location"],
        "additionalProperties": false
      }
    }
  },
  "required": ["items"],
  "additionalProperties": false
}`
