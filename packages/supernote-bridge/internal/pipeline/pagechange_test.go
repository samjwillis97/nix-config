package pipeline

import "testing"

func TestPageChanged(t *testing.T) {
	const base = "call vet thursday 2pm\nbuy milk and eggs\nsend invoice to ali"
	cases := []struct {
		name string
		old  string
		new  string
		want bool
	}{
		// A different reading of the same handwriting is not a change.
		{"identical", base, base, false},
		{"punctuation and bullets", "- buy milk, eggs", "buy milk eggs", false},
		{"one letter misread", base, "call vet thursday 2pm\nbuy milk and eggs\nsend invoce to ali", false},
		{"words run together", base, "call vet thursday 2pm\nbuy milk and eggs\nsendinvoice to ali", false},
		{"real misreading devices", "claims on devices today", "claims on daices today", false},
		{"real spacing recent claims", "list of recent claims", "list of recentclaims", false},
		{"time spaced differently", "call vet thursday 2pm", "call vet thursday 2 pm", false},
		{"real spacing a lot", "alot of work", "a lot of work", false},
		{"text removed", base, "call vet thursday 2pm\nsend invoice to ali", false},

		// Anything new, or any change that alters a date, time or number, is.
		{"line added", base, base + "\nbook dentist", true},
		{"word replaced", base, "call vet thursday 2pm\nbuy bread and eggs\nsend invoice to ali", true},
		{"day changed", base, "call vet friday 2pm\nbuy milk and eggs\nsend invoice to ali", true},
		{"time changed", base, "call vet thursday 3pm\nbuy milk and eggs\nsend invoice to ali", true},
		{"quantity changed", "buy 2 eggs", "buy 3 eggs", true},
		{"short name replaced", "call ali", "call tom", true},
		{"added after removal", "tell tiff and johan", "tell tiff q3", true},
	}
	for _, tc := range cases {
		if got := pageChanged(tc.old, tc.new); got != tc.want {
			t.Errorf("%s: pageChanged = %v, want %v", tc.name, got, tc.want)
		}
	}
}
