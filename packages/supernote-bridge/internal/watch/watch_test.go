package watch

import "testing"

func TestMatchesFolderPrefixesOnPathSegments(t *testing.T) {
	filter := NewFilter([]string{"/NOTE"}, nil)

	tests := []struct {
		name string
		path string
		want bool
	}{
		{"event path without leading slash", "NOTE/Note/DAILY.note", true},
		{"list_files path with leading slash", "/NOTE/Note/PERSONAL.note", true},
		{"deeply nested notebook", "/NOTE/Note/Projects/WORK.note", true},
		{"not a note", "/NOTE/Note/DAILY.pdf", false},
		{"similar segment is not a prefix", "/NOTES/Note/DAILY.note", false},
		{"outside the folder", "/DOCUMENT/DAILY.note", false},
		{"old outbox root copy", "/NOTE/Supernote Bridge.note", false},
		{"old outbox nested copy", "/NOTE/Note/Supernote Bridge.note", false},
		{"root is not a notebook", "/", false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := filter.Matches(test.path); got != test.want {
				t.Errorf("Matches(%q) = %v, want %v", test.path, got, test.want)
			}
		})
	}
}

func TestMatchesDeeperPrefixAndExcludes(t *testing.T) {
	filter := NewFilter([]string{"/NOTE/Note"}, []string{"/NOTE/Note/Archive", "/NOTE/Note/OLD.note"})

	for _, path := range []string{
		"/NOTE/Note/DAILY.note",
		"NOTE/Note/Projects/WORK.note",
	} {
		if !filter.Matches(path) {
			t.Errorf("Matches(%q) = false, want true", path)
		}
	}
	for _, path := range []string{
		"/NOTE/Note/Archive/OLD.note",
		"/NOTE/Note/Archive/DEEP.note",
		"/NOTE/Note/OLD.note",
		"/NOTE/Other/DAILY.note",
	} {
		if filter.Matches(path) {
			t.Errorf("Matches(%q) = true, want false", path)
		}
	}
}

func TestNormalize(t *testing.T) {
	tests := map[string]string{
		"":                        "",
		"NOTE/Note/DAILY.note":    "/NOTE/Note/DAILY.note",
		"/NOTE/Note/DAILY.note":   "/NOTE/Note/DAILY.note",
		"//NOTE//Note/DAILY.note": "/NOTE/Note/DAILY.note",
		"/NOTE/Note/":             "/NOTE/Note",
		"/":                       "/",
	}
	for input, want := range tests {
		if got := Normalize(input); got != want {
			t.Errorf("Normalize(%q) = %q, want %q", input, got, want)
		}
	}
}
