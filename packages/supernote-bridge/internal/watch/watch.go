// Package watch decides which OPC files are notebooks the bridge processes.
package watch

import (
	"path"
	"strings"
)

// OutboxName is the name of the old proposal notebook. Copies may still exist
// in OPC after the bridge stopped writing it, so they must never be read as
// input.
const OutboxName = "Supernote Bridge.note"

// Filter matches notebook paths under a set of folder prefixes, minus exact
// files or folders, and always excludes the old outbox notebook.
type Filter struct {
	prefixes [][]string
	excludes [][]string
}

// NewFilter builds a filter from path prefixes and excludes. Leading and
// trailing slashes are ignored, so "/NOTE", "NOTE" and "/NOTE/" are equivalent.
func NewFilter(prefixes, excludes []string) Filter {
	return Filter{
		prefixes: pathSegments(prefixes),
		excludes: pathSegments(excludes),
	}
}

// Normalize returns an absolute, cleaned OPC path. Event payloads omit the
// leading slash, while list_files and the configuration use one; both forms
// normalize to the same string.
func Normalize(filePath string) string {
	filePath = strings.TrimSpace(filePath)
	if filePath == "" {
		return ""
	}
	return path.Clean("/" + strings.TrimPrefix(filePath, "/"))
}

// Matches reports whether filePath is a .note file under one of the watched
// prefixes, is not excluded, and is not the old outbox notebook.
func (f Filter) Matches(filePath string) bool {
	normalized := Normalize(filePath)
	if normalized == "" || normalized == "/" {
		return false
	}
	base := path.Base(normalized)
	if base == OutboxName {
		return false
	}
	if !strings.EqualFold(path.Ext(base), ".note") {
		return false
	}
	segments := splitSegments(normalized)
	return hasAnyPrefix(segments, f.prefixes) && !hasAnyPrefix(segments, f.excludes)
}

func pathSegments(paths []string) [][]string {
	var segments [][]string
	for _, value := range paths {
		normalized := Normalize(value)
		if normalized == "" {
			continue
		}
		segments = append(segments, splitSegments(normalized))
	}
	return segments
}

func splitSegments(normalized string) []string {
	trimmed := strings.Trim(normalized, "/")
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "/")
}

func hasAnyPrefix(path []string, prefixes [][]string) bool {
	for _, prefix := range prefixes {
		if hasPrefix(path, prefix) {
			return true
		}
	}
	return false
}

func hasPrefix(path, prefix []string) bool {
	if len(prefix) > len(path) {
		return false
	}
	for i := range prefix {
		if path[i] != prefix[i] {
			return false
		}
	}
	return true
}
