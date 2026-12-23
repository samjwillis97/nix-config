# Waybook: Cloudflare + local-first CRDT + agents (verified Dec 2026)

> [!NOTE]
> **Historical architecture note.** The live implementation uses Cloudflare Workers Static Assets + a hibernatable SQLite Durable Object blind relay, but diverged on the sync engine and MCP model: Waybook ships a **field-level patch log** (`src/syncEngine.ts` + `src/tripPatch.ts`) instead of **Loro / `loro-protocol`**, and uses a **local stdio MCP server + SSE bridge** (`server/mcp.ts`, `nix run .#waybook-mcp`) rather than a remote OAuth MCP Worker. See [`../README.md`](../README.md).

## Verified state

- **WebMCP** is a W3C WebML CG draft, not a standard yet. Chrome 149–162 and Edge 150 run origin trials through 30 Mar 2027; Brave ships it by default in Nightly (stable ~5 Jan 2027); Opera ships it; ChatGPT desktop's built-in browser calls page tools today. The API is still moving: `navigator.modelContext` was removed in Chrome 152 in favour of `document.modelContext`, and the 18 Dec 2026 draft moves `registerTool` to `window.toolManager` with `naturalLanguageProperties`. Feature-detect `document.modelContext ?? window.toolManager` and keep tool registration behind a thin adapter. OpenCode/Claude Code have no native WebMCP client; they reach page tools only through Chrome DevTools MCP or Playwright MCP with the browser WebMCP flag on.
- **Cloudflare**: use Workers Static Assets, not Pages — Cloudflare recommends Workers for new projects, static asset requests are free, and the same Worker can host `/ws` and Durable Objects (Pages needs a separate Worker for DOs). DOs are free-tier eligible with SQLite storage; paid is $5/mo minimum, then $0.15/M requests, $12.50/M GB-s, $0.20/GB-month SQLite. Use hibernatable WebSockets; idle DOs then cost nothing.
- **CRDT**: Loro fits Waybook best. It is the only mature engine with native MovableTree (cycle-free concurrent moves), MovableList, and Fugue rich text. Yjs needs delete+insert for moves (concurrent moves duplicate/lose items) and has no tree; Automerge still models moves as delete+reinsert (native move not shipped). Cost: Loro WASM is ~1.08 MB gzip vs Yjs ~24 KB JS and Automerge ~1.14 MB gzip; a 1 MB cached asset is acceptable for a trip-planning app. Loro's `loro-protocol` v1 already defines room multiplexing, version-vector diff sync, ACKs, and 256 KB fragmentation (DO WebSocket frames cap at 1 MB).

## Blueprint

1. **One action layer.** Define every mutation once (`trip.create`, `day.addEntry`, `entry.setText`, `place.move`, `trip.share`), each a JSON-Schema'd command that validates input and runs one Loro transaction. UI buttons, WebMCP tools, and MCP tools call this same layer — never separate code paths. Mark destructive actions `consequentialHint`.
2. **Local data.** Each document is a Loro doc in IndexedDB (`docId` + snapshot). Edits apply locally first and enqueue update bytes. Display sync state per peer.
3. **Blind relay.** One DO per doc (`idFromName(docId)`), SQLite-backed, speaking `loro-protocol` over hibernatable WebSockets. Client encrypts updates/snapshots with a per-doc AES-GCM key; DO stores and fans out ciphertext only. Compaction: append updates, fold to encrypted snapshot at a size threshold. Server sees room metadata and sizes, not trip contents.
4. **Sharing.** Invite link carries doc id plus key in the URL fragment (never sent to Cloudflare). Agent pairing gives a one-time code that transfers the same key plus a scoped doc token.
5. **Agent endpoints.** Add an OAuth 2.1 remote MCP Worker (`workers-oauth-provider`; Streamable HTTP; dynamic client registration) exposing the same action layer. Pairing binds an MCP token to one doc and one key grant.

## Three agent patterns

- **A — WebMCP in the live tab.** Page registers action tools; agent calls the user's open tab. Best UX and security: live UI, no key export, sees exactly what the user sees. Requires an open tab and WebMCP-capable agent/browser field-detect; OpenCode/Claude Code need the Playwright/CDP bridge today.
- **B — Remote MCP + DO relay.** Works with OpenCode/Claude Code today. If the DO is a _CRDT replica_, it must decrypt updates and run Loro server-side: functional, works with tab closed, but Cloudflare sees plaintext in memory — not blind E2E. If the DO is an _RPC tunnel_, it stays blind and executes in the open tab; tab must stay open.
- **C — Local bridge/extension.** Local stdio MCP server holds the key and a Loro replica (or extension drives the tab). Full local trust, works offline and with every MCP client, but requires installing a companion and an online machine.

## Recommendation

Ship the action layer and Loro app first. Register WebMCP tools from the same layer (cheap, future-proofs the tab). For OpenCode/Claude Code, ship **B as a blind RPC tunnel to the open tab** (remote MCP + OAuth + pairing), keeping E2E intact. Add **C** (local replica bridge) when users need agents to work with the tab closed. Only then offer an optional server-side replica mode with explicit trust disclosure.
