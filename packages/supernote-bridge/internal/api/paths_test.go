package api

import "testing"

// TestDeviceToOPC covers every explicit device folder mapping in both its
// canonical and case-varied forms, plus paths that are already OPC paths.
func TestDeviceToOPC(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    string
		wantErr bool
	}{
		{name: "note", input: "/storage/emulated/0/Note/DAILY.note", want: "/NOTE/Note/DAILY.note"},
		{name: "note lowercase", input: "/storage/emulated/0/note/DAILY.note", want: "/NOTE/Note/DAILY.note"},
		{name: "nested note", input: "/storage/emulated/0/Note/Projects/WORK.note", want: "/NOTE/Note/Projects/WORK.note"},
		{name: "document", input: "/storage/emulated/0/Document/Book.pdf", want: "/DOCUMENT/Document/Book.pdf"},
		{name: "inbox", input: "/storage/emulated/0/INBOX/Agent/Book v1.epub", want: "/INBOX/Agent/Book v1.epub"},
		{name: "export", input: "/storage/emulated/0/EXPORT/DAILY.note", want: "/EXPORT/DAILY.note"},
		{name: "screenshot", input: "/storage/emulated/0/Screenshot/shot.png", want: "/SCREENSHOT/shot.png"},
		{name: "mystyle", input: "/storage/emulated/0/MyStyle/style", want: "/NOTE/MyStyle/style"},
		{name: "user folder", input: "/storage/emulated/0/Projects/plan.note", want: "/Projects/plan.note"},
		{name: "already OPC", input: "/NOTE/Note/DAILY.note", want: "/NOTE/Note/DAILY.note"},
		{name: "already OPC inbox", input: "/INBOX/Agent/Book.epub", want: "/INBOX/Agent/Book.epub"},
		{name: "empty", input: "", wantErr: true},
		{name: "device root", input: "/storage/emulated/0", wantErr: true},
		{name: "relative", input: "Note/DAILY.note", wantErr: true},
		{name: "traversal", input: "/storage/emulated/0/Note/../Document/Book.pdf", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := DeviceToOPC(tt.input)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("DeviceToOPC(%q) = %q, want an error", tt.input, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("DeviceToOPC(%q): %v", tt.input, err)
			}
			if got != tt.want {
				t.Fatalf("DeviceToOPC(%q) = %q, want %q", tt.input, got, tt.want)
			}
		})
	}
}
