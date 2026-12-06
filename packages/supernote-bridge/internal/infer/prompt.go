package infer

import (
	"fmt"
	"strings"
)

// SystemPrompt is the constant system instruction sent with every extraction.
const SystemPrompt = `You extract tasks and calendar events from the OCR text of one handwritten notebook page.

The page is ordinary notes: bullets, sentences, meeting notes and to-do-ish lines. Most lines are not tasks or events. Extract only items the writer clearly intends to do or attend. Questions to ask someone, ideas, notes and reflections are not tasks. Never invent items.

For each item:
- quote must copy the exact source line or lines from the page text, verbatim, without paraphrase or cleanup. If you cannot quote it, do not return the item.
- text is a short, clean title in the writer's sense, not a copy of the whole quote.
- detail is optional extra context stated on the page.
- confidence is between 0 and 1. Set it low when you are unsure.
- reason is one short sentence explaining the confidence. When confidence is below 0.9, say what is unclear, such as the date, the time, or whether the writer intends it.
- matches is the ID of an existing item from the user message when this item is a reworded or corrected version of it; otherwise use null. Never reuse an ID for a different item.
- group is a task group title from the available groups in the user message, or null. The notebook name is a hint: a notebook named WORK.note strongly suggests Work, and PERSONAL.note strongly suggests Personal, but a notebook like DAILY.note mixes work and personal notes. Choose from the item's content, and use null when unsure. Events use null.

Resolve relative dates ("Thursday", "next week", "tomorrow") from today's date stated in the user message. A page is written over several days, so assume a line was written today unless the page states its own date. A bare weekday means the next occurrence of that weekday after today, not today itself. Give times in 24-hour local time with no timezone or offset. Omit any date, time, end or location that the page does not state; do not guess. An event with no stated time is all_day.

Use kind "task" for something the writer intends to do, with due only when the page states a date or time for it. Use kind "event" for something the writer intends to attend, with start and optional end.

If there is nothing to extract, return {"items": []}.

Output only JSON matching the provided schema. Do not wrap it in markdown and do not add commentary.`

// buildUserPrompt states today's date as a weekday and date, the timezone,
// the items already extracted from the page, and the page text itself.
func buildUserPrompt(req Request) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Today: %s\n", referenceDate(req).Format("Monday 2006-01-02"))
	fmt.Fprintf(&b, "Timezone: %s\n", req.Loc.String())
	b.WriteString("All dates and times are local to this timezone.\n")
	notebook := strings.TrimSpace(req.Notebook)
	if notebook == "" {
		notebook = "(unknown)"
	}
	fmt.Fprintf(&b, "Notebook: %s\n", notebook)
	groups := "(none)"
	if len(req.Groups) > 0 {
		groups = strings.Join(req.Groups, ", ")
	}
	fmt.Fprintf(&b, "Available task groups: %s\n\n", groups)

	b.WriteString("Existing items already extracted from this page:\n")
	if len(req.Existing) == 0 {
		b.WriteString("(none)\n")
	} else {
		for _, existing := range req.Existing {
			fmt.Fprintf(&b, "- ID %s (%s): %s\n", existing.ID, existing.Kind, singleLine(existing.Text))
		}
	}

	b.WriteString("\nPage text (OCR of the handwritten page):\n<page>\n")
	b.WriteString(req.PageText)
	if !strings.HasSuffix(req.PageText, "\n") {
		b.WriteString("\n")
	}
	b.WriteString("</page>\n\n")
	b.WriteString("Extract the tasks and events from this page. If an item is a reworded or corrected version of an existing item, set matches to that item's ID.\n")
	return b.String()
}

func singleLine(text string) string {
	return strings.Join(strings.Fields(text), " ")
}
