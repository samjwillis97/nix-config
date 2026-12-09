---
name: wiki-steward
description: Runs the weekly fix pass over the Supernote OPC wiki. Use when a bridge request has scope wiki: verify that every page's cited notes support its claims, repair misfiling, create missing topic and project pages, and clear wiki lint issues in place.
---

# Stewarding the Supernote OPC wiki

The wiki is an LLM-compiled Markdown knowledge base over the user's Supernote
notes. The compiler files notes onto pages, and agents read and edit it through
the Supernote OPC MCP tools. The bridge starts this pass weekly with a request
whose `scope` is `wiki`: it has no device path, file, or page.

## Work the bridge request

The bridge API is at `$SUPERNOTE_BRIDGE_API_URL` (no trailing slash) and accepts
`Authorization: Bearer $SUPERNOTE_BRIDGE_AGENT_TOKEN`. Never print the token,
put it in a URL, commit it, or include it in an uploaded document.

```http
GET $SUPERNOTE_BRIDGE_API_URL/api/v1/requests/<request-id>
POST $SUPERNOTE_BRIDGE_API_URL/api/v1/requests/<request-id>/claim
{"agent": "<your identity>"}
```

`agent` is your identity: your thread URL in Amp, `opencode:session:$OPENCODE_SESSION_ID` in OpenCode. Only the string used at claim time can close the request.

If the request is not `open`, stop; another agent owns it. A 409 from the claim
means the same thing. When the pass ends, close it:

```http
POST $SUPERNOTE_BRIDGE_API_URL/api/v1/requests/<request-id>/done
{"agent": "<your identity>", "result": "<short summary of what changed>"}
```

Use `.../failed` with a short reason if the pass could not run. The `result` is
required, but it is the only routine report. Keep it to a few sentences.

## This is fix mode

Apply fixes yourself. There is no page cap and no confidence threshold: limits
only leave work for the user. Do not ask for approval for ordinary edits and do
not turn the pass into a list of suggestions.

Hard boundaries:

- Never edit a page whose state is `locked` or `protected_prose`. OPC rejects
  those writes anyway; leave the page and work around it where possible.
- Never invent a fact. Every claim on a page must come from a cited note. If no
  note supports a claim, remove the claim rather than guessing.
- Never delete or merge pages. OPC has no tool for either. Rewrite pages and
  create the correct pages instead.
- Never create Supernote or OPC tasks. The compiler reads tasks as wiki sources,
  so a task created by an agent can be compiled back into the wiki as a note.
- Do not edit the bridge state beyond claiming and closing the request.

## Survey first

Use the wiki tools in this order:

1. `get_wiki_status` for the current build state and any running or failed
   compilation.
2. `get_wiki_index` to see the page tree the compiler maintains.
3. `list_wiki_pages` to page through every page and its metadata.
4. `list_wiki_lint_issues` for `stale_source`, `orphan_page`, `broken_link`,
   and any other reported issue.

Use `read_wiki_page` on the pages you will change. Use `search_wiki` before
creating a page, so an existing topic page is extended rather than duplicated.

## Misfiling is the main problem

The `DAILY` notebook mixes personal and work notes, and the compiler cites whole
note pages rather than individual lines. A general note, for example one about
AI agents, can therefore end up on a work project page whose page cites the
whole daily note.

For every page you touch:

1. Read the page and each note it cites. Use `read_wiki_page` for the page, then
   `list_files` and `get_notebook_transcript` (or the read tool for a document)
   for the note pages and files. If a file ID is empty, find the exact path from
   the parent folder with `list_files`.
2. Check that the cited note actually supports the page's claim, not merely that
   the note is cited. A note can support one claim on a page and not another.
3. When a note is misfiled, create the topic or project page where its claims
   belong, then rewrite the old page without the wrong claims. Create new topic
   pages whenever needed; do not force a claim onto an unrelated page because no
   page exists yet.
4. Preserve the valid claims and their citations when rewriting. Add a wikilink
   from the new page to related pages and from those pages back to it.

When creating a page, give it a stable, descriptive title and cite the notes that
support every claim on it. Use `upsert_wiki_page` without `expected_version` for
a new page.

When changing an existing page, pass the `version` returned by
`read_wiki_page` as `expected_version`. On a version conflict, re-read the page
and reapply the change; never overwrite a newer revision blind.

## What OPC does to the wiki

These behaviours come from OPC's source (allenporter/supernote 0.30.0,
`supernote/server/components/wiki/service.py` and `compiler.py`). They decide
which fixes last:

- The compiler rewrites `auto` pages and re-adds their source references, so
  deleting a citation from an `auto` page does not stick. The lasting fix is a
  correct page for the compiler to file future notes on. Rewriting that page's
  claims, and creating the right page, does last.
- Lint reopens a `resolved` issue while the condition persists. A `dismissed`
  issue stays suppressed. Dismiss deliberately, only when the remaining state is
  correct.
- `orphan_page` ignores links from `index` and `log` pages, and the compiler
  maintains `index`. To fix an orphan, add a wikilink from a related content
  page. If nothing is related, dismiss the issue; standalone pages are fine.
- For a `broken_link`, repoint the link to an existing page, or create the
  missing page from cited notes. Do not leave a link to a page that cannot exist
  because no note supports it.
- An agent upsert of a page keeps it `auto`, so no page gets locked against the
  compiler. Do not try to change a page's state to make an edit stick.

## Clear each lint issue

Work through the list from `list_wiki_lint_issues`, calling
`resolve_wiki_lint_issue` for each issue you actually fixed or dismissed:

- `stale_source`: the page cites a deleted task or source. When the page's claims
  still hold (for example, the tasks were completed and the sync cleared them),
  dismiss the issue. When a claim came only from the deleted source, remove that
  claim and its citation instead. Do not dismiss a claim you have not checked.
- `orphan_page`: follow the orphan rule above. Add a link from a genuinely
  related content page, or dismiss when the page is legitimately standalone.
- `broken_link`: repoint to an existing page or create the missing page from
  cited notes, then resolve the issue.
- Any other issue: make the wiki correct first, then resolve the issue. If the
  page is `locked` or `protected_prose`, leave the page alone and dismiss only
  when the reported condition is already harmless.

## Finish the pass

Re-read the pages you changed, and confirm the lint list is clear of issues you
fixed. Then complete the bridge request with a short summary such as:

```text
Fixed 3 misfiled claims, created the "AI agent workflows" topic page, and
cleared 2 stale-source and 1 orphan issue.
```

Stay quiet when nothing needed fixing. Complete the request with a result such
as `No changes needed.` and do not upload anything.

Only when something truly needs the user's decision, upload one review EPUB to
`/INBOX/Agent` and register it with the bridge, following the review loop in
the `supernote-agent` skill. The review is for a decision the agent cannot make
on its own, not for routine fixes or a report of completed work.
