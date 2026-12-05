package pipeline

import (
	"math"
	"strings"
	"unicode"
)

// calendarWords are words whose change alters the date or time an item
// resolves to, so a change to one of them is never treated as OCR noise.
var calendarWords = map[string]bool{
	"monday": true, "tuesday": true, "wednesday": true, "thursday": true,
	"friday": true, "saturday": true, "sunday": true,
	"mon": true, "tue": true, "tues": true, "wed": true, "thu": true,
	"thur": true, "thurs": true, "fri": true, "sat": true, "sun": true,
	"january": true, "february": true, "march": true, "april": true,
	"may": true, "june": true, "july": true, "august": true,
	"september": true, "october": true, "november": true, "december": true,
	"jan": true, "feb": true, "mar": true, "apr": true, "jun": true,
	"jul": true, "aug": true, "sep": true, "sept": true, "oct": true,
	"nov": true, "dec": true,
	"today": true, "tomorrow": true, "tonight": true, "next": true,
	"last": true, "week": true, "weekend": true,
	"am": true, "pm": true, "noon": true, "midnight": true,
}

// ocrTolerance is the share of the changed characters that may differ between
// the words removed and the words added before the change is treated as a real
// edit rather than a different reading of the same handwriting.
const ocrTolerance = 0.25

// pageChanged reports whether newText holds something the model has not seen
// in oldText. Re-syncing a notebook makes OPC read the handwriting again, and
// the new reading often differs slightly (a dropped bullet, "recent claims"
// read as "recentclaims", "devices" as "daices"); sending such a page to the
// model again would turn old notes into new tasks and events.
//
// Words are compared lower-cased with punctuation removed. Text that was only
// removed is not a change, because there is nothing new to extract. Words that
// were added with no matching removal are a change. When words were both
// removed and added, the two groups are compared as one string and count as
// the same handwriting only if they are nearly identical, contain no digit,
// and contain no day, month, or time word.
func pageChanged(oldText, newText string) bool {
	added, removed := diffWords(pageWords(oldText), pageWords(newText))
	if len(added) == 0 {
		return false
	}
	if len(removed) == 0 {
		return true
	}
	addedJoined, removedJoined := strings.Join(added, ""), strings.Join(removed, "")
	if addedJoined == removedJoined {
		return false // the same letters and digits, only spaced differently
	}
	if strings.IndexFunc(addedJoined+removedJoined, unicode.IsDigit) >= 0 {
		return true
	}
	for _, words := range [][]string{added, removed} {
		for _, word := range words {
			if calendarWords[word] {
				return true
			}
		}
	}
	longest := math.Max(float64(len([]rune(addedJoined))), float64(len([]rune(removedJoined))))
	return editDistance(addedJoined, removedJoined) > int(math.Ceil(ocrTolerance*longest))
}

// pageWords lower-cases text, splits it on whitespace and removes everything
// that is not a letter or a digit from each word, dropping words left empty.
func pageWords(text string) []string {
	var words []string
	for _, field := range strings.Fields(strings.ToLower(text)) {
		word := strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				return r
			}
			return -1
		}, field)
		if word != "" {
			words = append(words, word)
		}
	}
	return words
}

// diffWords returns the words only in newWords and the words only in oldWords,
// based on their longest common subsequence.
func diffWords(oldWords, newWords []string) (added, removed []string) {
	m, n := len(oldWords), len(newWords)
	lcs := make([][]int, m+1)
	for i := range lcs {
		lcs[i] = make([]int, n+1)
	}
	for i := m - 1; i >= 0; i-- {
		for j := n - 1; j >= 0; j-- {
			if oldWords[i] == newWords[j] {
				lcs[i][j] = lcs[i+1][j+1] + 1
			} else {
				lcs[i][j] = max(lcs[i+1][j], lcs[i][j+1])
			}
		}
	}
	i, j := 0, 0
	for i < m && j < n {
		switch {
		case oldWords[i] == newWords[j]:
			i++
			j++
		case lcs[i+1][j] >= lcs[i][j+1]:
			removed = append(removed, oldWords[i])
			i++
		default:
			added = append(added, newWords[j])
			j++
		}
	}
	removed = append(removed, oldWords[i:]...)
	added = append(added, newWords[j:]...)
	return added, removed
}

// editDistance is the Levenshtein distance between a and b in runes.
func editDistance(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	prev := make([]int, len(rb)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		cur := make([]int, len(rb)+1)
		cur[0] = i
		for j := 1; j <= len(rb); j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev = cur
	}
	return prev[len(rb)]
}
