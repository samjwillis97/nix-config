---
name: supernote-agent
description: Runs the Supernote review and request loop against the bridge API. Use when an agent must upload an EPUB for the user to review, check or revise a review decision, or pick up a page or notebook request from the user's Supernote device.
---

# Working the Supernote agent loop

The bridge API is at `$SUPERNOTE_BRIDGE_API_URL` (no trailing slash) and accepts `Authorization: Bearer $SUPERNOTE_BRIDGE_AGENT_TOKEN`. Never print the token, put it in a URL, commit it, or include it in an uploaded document. The OPC MCP server is separate; use its tools for documents and the bridge API only for review/request state.

## Your identity

Every review `origin` and request `agent` field carries one identity string. The receiver uses it to route a decision back to the agent that registered the review and to check that a request is closed by the agent that claimed it. Use exactly one form for the whole loop:

- In Amp: your thread URL, `https://ampcode.com/threads/T-...`.
- In OpenCode: `opencode:session:$OPENCODE_SESSION_ID`.

Any other value is free text that no receiver routes a decision to.

## Upload a document

Create the target folder once if needed:

```text
create_folder {"path": "/INBOX/Agent"}
```

`upload_document` renders text; it does not take a binary EPUB. Give it Markdown or HTML as `content`:

```json
{
  "content": "# Title\n\nBody...",
  "directory_path": "/INBOX/Agent",
  "file_name": "book v1.epub",
  "format": "epub",
  "title": "Book",
  "overwrite": false
}
```

The response contains `file.file_id` and `file.path`. Use those values in the review registration.

## Review loop

### 1. Register

```http
POST $SUPERNOTE_BRIDGE_API_URL/api/v1/reviews
Content-Type: application/json

{
  "title": "Book",
  "file_path": "/INBOX/Agent/book v1.epub",
  "file_id": "1234",
  "version": 1,
  "origin": "<your identity>",
  "notes": "What the user should look at"
}
```

`origin` is your identity; see [Your identity](#your-identity). The response is `{"review": {...}}`; keep its `id`.

### 2. Read the decision

```http
GET $SUPERNOTE_BRIDGE_API_URL/api/v1/reviews/<review-id>
```

The status is `pending`, `approved`, `changes_requested`, or `superseded`. Check when the user prompts you or on a later turn; do not block a turn polling.

### 3. Revise on changes_requested

1. Read `decision_note` from the review.
2. List the EPUB's digests with `list_digests`, paging with `limit` and `offset` (`limit: 200`, then increase `offset` by `limit` until `offset >= total`). Do not pass `file_id`: EPUB digests carry no `fileId`.
3. Match each digest's `sourcePath` against the review's `file_path` with the leading slash removed. For example, review file `/INBOX/Agent/book v1.epub` matches digest `sourcePath: "INBOX/Agent/book v1.epub"`. Skip digests for other documents.
4. For each matching digest read `content` (the highlighted passage), `comment` (the user's typed comment, which may be empty), and `handwriting.transcript` (the user's handwritten note on the highlight). EPUB digests have no page number; use the passage and path to locate them. Notebook digests do carry `fileId`; EPUB digests do not.

   ```text
   list_digests {"limit": 200, "offset": 0}
   ```

5. Revise the document. Margin writing outside a highlight is not available to agents: OPC stores it in a `.mark` sidecar file and does not transcribe it. If the user wants a margin note read, they must highlight a passage and write on that highlight.
6. Upload a new file name, for example `book v2.epub`, to `/INBOX/Agent/` (new file, `overwrite: false`). Do not overwrite `book v1.epub` or reuse its name: v1's digests stay attached to v1's `sourcePath`.
7. Register a new review with `"version": 2` and `"supersedes": "<old review id>"`. The old review becomes `superseded` and the new one starts `pending`.

The bridge rejects a supersede unless the old review is `pending` or `changes_requested` and the new version is greater.

### 4. Stop on approved

Approval closes the review. Do not iterate on annotations after approval: the user treats annotations on an approved review as minor.

## Request loop

### 1. Find and claim

```http
GET $SUPERNOTE_BRIDGE_API_URL/api/v1/requests?status=open
POST $SUPERNOTE_BRIDGE_API_URL/api/v1/requests/<request-id>/claim
{"agent": "<your identity>"}
```

A 409 means another agent claimed it; choose another. A request has `device_path`, `opc_path`, `file_id`, `scope` (`page` or `notebook`), `page` (1-based, page scope only), and `instruction`.

### 2. Read the source

Use `file_id`. If it is empty, call `list_files` on the parent folder of `opc_path` and match the exact path.

- Page scope: `get_notebook_transcript` `{"file_id": "<id>", "start_index": <page-1>, "end_index": <page-1>}`. Its indexes are 0-based; the request page is 1-based.
- Notebook scope: `get_notebook_transcript` `{"file_id": "<id>"}`.

### 3. Do the work and close

Upload the result to `/INBOX/Agent/` as in [Upload a document](#upload-a-document). Then register it as a review with `origin` set to your identity, so a decision on it comes back to you.

```http
POST $SUPERNOTE_BRIDGE_API_URL/api/v1/requests/<request-id>/done
{"agent": "<your identity>", "result": "/INBOX/Agent/result.epub"}
```

If the work cannot be completed:

```http
POST $SUPERNOTE_BRIDGE_API_URL/api/v1/requests/<request-id>/failed
{"agent": "<your identity>", "reason": "What blocked it"}
```

Only the agent string used at claim time can close the request.

## Verifying a webhook

Subscribers receive a small event and fetch the item themselves with the agent token. The event body is:

```json
{
  "id": "evt_...",
  "type": "review.created",
  "time": "2026-12-06T12:00:00Z",
  "item": { "id": "rev_...", "kind": "review", "status": "pending" }
}
```

Event types are `request.created`, `review.created`, `review.decided`, `request.claimed`, `request.completed`, and `request.failed`. `review.decided` carries `approved` or `changes_requested` in `item.status`. Event bodies never contain instructions, notes, or document text.

An incoming webhook must carry `X-Supernote-Bridge-Signature`, `X-Supernote-Bridge-Timestamp`, and `Idempotency-Key`; without them the event cannot be verified or deduplicated.

Verify before acting:

1. Read `X-Supernote-Bridge-Timestamp` and the raw request body.
2. Compute HMAC-SHA256 over the exact bytes `<timestamp>.<raw body>` with the subscriber secret.
3. Compare it in constant time with `X-Supernote-Bridge-Signature` (`sha256=<hex>`), and reject a timestamp outside a small clock-skew window such as five minutes.
4. Deduplicate with `Idempotency-Key` (the event `id`); delivery is at least once.
5. Fetch the item with `GET /api/v1/reviews/<item.id>` or `GET /api/v1/requests/<item.id>` and the agent token.

Do not use the webhook body as the item detail; it deliberately omits it.
