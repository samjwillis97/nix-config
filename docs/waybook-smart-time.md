# Smart time & duration parsing (2026-12-22)

## Libraries

- **chrono-node 2.10.3** (2026-10-12; 5.39M/wk; MIT; zero deps; ESM+CJS; TS types). 203.8 kB min / 48.1 kB gzip root; `chrono-node/en` ≈13.7 kB gzip. **No duration parsing:** tested `"for 2 hours"` → now+2h, `"for 90m"` → now+90m, `"Call at 3 for 30 minutes"` → two datetime tokens; `"Table for 2"` → none. IANA zone names unreliable (`Europe/Paris` wrong; numeric offset or `CET` works). `forwardDate` rolls passed times to tomorrow; `"next Friday"` on Tue Dec 22 → Jan 1 (ambiguous).
- **parse-duration 2.2.0** (2026-12-17; 1.77M/wk; MIT; ESM+TS; 903 B gzip). Parses `2 hours`, `90m`, `1h30m`, `2h 30m`, `1.5h`. Never feed full prose: bare numbers become ms (`"Table for 2"` → 2) and digit runs match. Gate with a unit-requiring regex and pass only the span. **@sapphire/duration 2.0.0** (Nov 2026; 1.3 kB gzip; 28.8k/wk; TS) is a viable alternative.
- **ms 2.1.3** (2020) single-unit, stale. **tinyduration 3.4.1** ISO-8601 only. **sherlockjs 1.4.2** (2021; CJS; 4.1 kB gzip) whole-sentence event parser, unmaintained, no TS/ESM. **sugar-date 2.0.6** (2018; 22 kB gzip) legacy. **@js-temporal/polyfill 0.5.1** (2025; 3 MB) arithmetic, not parsing. Watch-only 2026 newcomers: `@chatwoot/natural-date` 0.1.0 (Nov 30; 7.7 kB gzip; 17.8k/wk; as-you-type suggestions; `date-fns` peer), `calendo` 0.2.5, `@whenis/core` 0.7.0.

## What the leaders do

- **Todoist:** highlights the matched date phrase inline as you type. Click the highlight or press Delete/Backspace after it highlights to disregard; the phrase becomes plain task-name text. Commit strips accepted date/time into the due-date field.
- **Fantastical:** parses live with a draggable preview; supports natural sentences and `/calendar`; quotes escape ambiguous title words (`"Prepare for Wacky Wednesday" on Tuesday at 9pm`). Accepted tokens are stripped from the title.
- **Things 3:** not inline in the title. Natural language lives in the When/Deadline popovers (`tues 8am`, `17d from jul9`) with suggestions; Return commits. Title stays untouched — best model if false positives are unacceptable.
- **Amie:** docs show `Call mom tomorrow 3pm for 30 min`; changelog shows `watch football 9pm 2h`. Duration is a first-class field alongside start/end, recurrence, priority, labels. Docs confirm grammar, not styling.

## Recommendation

Pin `chrono-node@2.10.3` (import `chrono-node/en`) + `parse-duration@2.2.0`. Pipeline: detect duration spans with a unit-requiring regex → blank them with spaces (preserve indices) → `chrono.parse(raw, ref, {forwardDate:true})` → merge adjacent date/time+duration. Duration alone sets an estimate, not a due date; with a time it sets `end = start + durationMs`. Add `@date-fns/tz` only for IANA resolution.

## Data/UI contract

```ts
type TokenKind =
  | "date"
  | "time"
  | "datetime"
  | "duration"
  | "recurrence"
  | "location";
interface SmartToken {
  id: string;
  kind: TokenKind;
  span: { start: number; end: number }; // UTF-16, end-exclusive
  raw: string;
  resolved?: {
    dueAt?: string;
    dueLocal?: string;
    timeZone?: string;
    floating?: boolean;
    durationMs?: number;
    endAt?: string;
  };
  confidence: "certain" | "ambiguous";
  status: "active" | "dismissed";
}
```

- **Raw text is canonical.** Never rewrite the editable string during parsing. Decorate via CSS Custom Highlight API or a pointer-events-none mirror — no DOM spans while typing (preserves caret, IME, undo, mobile). Accepted tokens later render as read-only metadata chips.
- **Commit:** `title = collapseWhitespace(strip(raw, activeTokens))`; keep `sourceText = raw`; dismissed tokens stay verbatim. `"Dinner at 7:30pm for 90m"` → title `"Dinner"`, due 7:30pm, end 9pm.
- **Dismiss:** clicking a token or Backspace/Delete at its edge calls `dismiss(id)` (status only). Key dismissals as `kind:start:end:raw`; editing those characters re-enables parsing. Click opens an edit popover with "Clear".
- **Paint:** date/time/datetime/recurrence in semantic blue; duration blue-violet or blue with a timer glyph; ambiguous at lower emphasis with dotted underline and `≈`. Pair color with icon and `aria-live` summary.
- **Explain values:** tooltip/popover shows resolved local time (`Wed, Dec 23, 9:15 AM · Europe/Paris`, `Ends 10:45 AM`), zone, floating/fixed status. Ambiguous tokens (`next Friday`) offer 2–3 candidates; never guess silently.
- **Resolution:** pass `{instant: now, timezone: offsetMinutes(zone, now)}` (not an IANA name); store `dueAt` UTC + `dueLocal` + IANA zone + `floating`. Treat DST gaps/overlaps as ambiguous.
