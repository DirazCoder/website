# PROGRESS.md

Build log. One commit per item. Each item is tested (`npm test`) before commit.
Skipped/blocked items record the reason here.

| # | Item | Status | Notes |
|---|------|--------|-------|
| 1 | DESIGN.md + shared CSS variables | done | Tokens `--app-*` added to `:root` in index.html; Settings rules refactored to use them (same computed values). `tests/design-tokens.test.js` keeps DESIGN.md in sync. |
| 2 | Real spawn_agent | done | `subagent-core.js`: own model loop (`callSubAgentModel` in server.js), max 8 steps / 3 min, shares the parent workspace, obeys both switches (blocked-tool errors + runCommand offline/readOnly), cancelled by the parent run's abort signal (no recursion: spawn_agent/ask_user/task_*/mcp_* excluded from its tool list and refused if called). Live `subagent_event` SSE (started/tool_call/done) rendered in the existing agent timeline. Tests: `tests/subagent-core.test.js` (10, injected fake model). Live provider round-trip not exercised here (no real API key in this environment); cancel/limit/switch paths covered by unit tests. |
| 3 | Fix Permission denied on write_file files | done | `sandbox.js` `writeFile` now transfers with mode 0644 (was 0400 — the transfer file's read-only mode survived `cp`, so `run_command` got EACCES on any in-place edit). Input uploads stay 0444 by design. Verified in the real VM: stat shows 644, `>>`/`sed -i`/re-write all work, `input/*` tampering denied (`tests/sandbox.integration.test.js`). |
| 4 | Server data layer | done | `store-core.js`: one `node:sqlite` store (FTS5) at `~/.local/share/AETHER/aether.db` (outside the project, so not reachable by URL) with chats (full entry JSON, no field loss), artifacts index, settings, memories, mcp_servers, projects tables. `/api/store` routes: chats CRUD, settings GET/PUT (key whitelist), FTS search with snippets. memories.json/mcp_servers.json imported once with timestamped backups under `backups/`; originals left untouched. Client `store-client.js`: startup migration (local-only chats pushed, server-only chats pulled; never deletes from either side), every save/delete mirrored (debounced), settings pushed every 15s + on page hide, restored when a new browser is empty. Verified: unit tests (7), server-boot API test, real-browser E2E (localStorage chat migrated up, found by FTS, delete mirrored, settings synced), restart persistence. Note: DELETE from a browser on a non-standard port fails the existing CSRF origin check — use port 3000 or EXTRA_ORIGINS (pre-existing behaviour). |
| 5 | Sidebar | done | Restructured `#conversations-sidebar` flat (shell.css/shell.js): "New chat" primary action, `#sidebar-nav` quick links, search box, "Recent" chats list. Links appear only via `Shell.registerSidebarLink` once their screen exists (Search/Library/Projects/Plugins register in their own items). New chat + recent list + open/close verified in browser (desktop + 375px); text-only labels (no HTML injection). Tests: `tests/shell.test.js`. |
| 6 | Global search Ctrl+Shift+K | done | `search.js`/`search.css`: command palette over `/api/store/search` (chats via FTS5 with snippets, artifacts, projects). Arrow keys + Enter select, Escape/backdrop closes, sidebar "Search" link registered. Results are text-only (no innerHTML). Opening a result loads the chat (fetching it into the local cache first if needed) or the artifact panel. Verified in browser: typed query found an old chat, Enter opened it; palette fits 375px. Tests: `tests/search.test.js` + extended `tests/store-api.test.js`. |
| 7 | Your library | done | `library.js`/`library.css`: dialog with Recents / Artifacts / Chats tabs, text search, type filter (artifacts), active/archived filter (chats+recents), New chat button, loading/error/empty states per tab. Archive/unarchive + delete (confirm) on chats; archived chats leave Recents. Sidebar "Your library" link registered. All rows text-only rendering. Browser-verified on desktop + screenshots; tests in `tests/library.test.js` (6). |
| 8 | Projects | done | `projects.js`/`projects.css` + `/api/store/projects` routes: create, search, rename, delete (chats kept, unlinked); per-project detail shows chats, files (artifacts of its chats) and custom instructions (saved via PUT). Add a chat from the project screen or via the chat "..." menu picker; links save through ServerStore.saveChatNow (immediate flush, no debounce race). Sidebar "Projects" link; search palette opens projects. Browser-verified end to end (create -> instructions -> rename -> add chat via menu picker -> delete). Tests: `tests/projects.test.js` (server CRUD + linking, client linkChat). |
| 9 | "+" menu in message box | done | `plusmenu.js`: the Attach button is now a "+" button opening a flat dropdown with only working entries — Upload files (Ctrl+U, existing file input), Your artifacts (opens the artifact panel when the chat has one), Add to project (picker), Web search on/off (drives the existing composer toggle). Take a screenshot / Design system / Plugins register when built (items 11-13). Menu opens upward from the composer, Escape/outside-click closes, entries are text-only. Browser-verified; tests: `tests/plusmenu.test.js`. |
| 10 | Upload window | done | `upload.js`/`upload.css`: opened from the "+" menu's Upload files entry (and Ctrl+U). Drag and drop (max 10 files, same queueFile path as the picker), Choose files (existing input), and Earlier artifacts — this chat's artifacts listed with type badges; clicking one converts it to a File (html/md/code/text or data-URL image) and attaches it. Escape/outside closes. Browser-verified: drop queues the file, artifact attach queues \"Planting calendar.html\". Tests: `tests/upload.test.js`. |
| 11 | Screenshot capture | done | `screenshot.js`: "+" menu entry "Take a screenshot". getDisplayMedia (prefers the current tab) -> exactly one frame (video + canvas, timeout-raced so a silent stream can never hang) -> sharing stops immediately in a finally block; the PNG attaches through the composer's queueFile. Cancel (picker dismissed) is one quiet notice, no error toast; unsupported browsers get the localhost/HTTPS explanation. Unit tests: `tests/screenshot.test.js` (4, injected streams). Browser-verified: success path with a real canvas stream (PNG queued as image) and the cancel path. A real screen-picker interaction needs localhost + a human user. |
| 12 | Design systems | done | `design.js`/`design.css` + "+" menu entry "Design system": create, edit, delete, set/clear default; fields for name, five colours, font, spacing, radius, notes (all sanitized/clamped). A live preview card inside the dialog restyles as you type — the app's own CSS is never touched. Stored in the saved data layer (settings key `aether-design-systems`); the default system is injected into the AI system prompt on the server (`[USER DESIGN SYSTEM — apply to pages and UI you build...]`), so pages the AI builds use it. Browser-verified: create -> live preview (name/spacing/colour) -> save -> default badge -> edit -> colour change persisted to the server -> delete. The prompt injection is code-verified and the settings round-trip is tested; a live AI page build was not exercised in this environment. Tests: `tests/design.test.js` (4). |
| 13 | Plugins | done | `plugins-core.js` (pure policy) + `plugins.js`/`plugins.css` + "+" menu entry "Plugins". A plugin bundles skill names and MCP connector server ids; browse (catalog = installed skills + configured servers via GET /api/plugins/catalog), add, edit, remove, on/off toggle, and an Access panel listing exactly what it can reach (skill descriptions, connector tool counts). Enforcement: getAvailableAgentTools drops tools from servers in OFF plugins; executeTool refuses load_skill for blocked skills and MCP calls to blocked servers with a clear error; MCP server processes keep running in the VM (only their tools are hidden). Storage: settings key `aether-plugins`; PUT /api/plugins normalizes (dedupe, sanitize, clamps). Browser-verified: catalog lists docx/inline-widget/pdf/pptx/xlsx, create "Office suite" with 2 skills, access panel, toggle off persisted to the server, delete. Tool removal on a live AI turn is unit-covered (blocklist/filter) but was not exercised with a real model call. Tests: `tests/plugins.test.js` (4). |
| 14 | Memory tools | done | Agent tools memory_save / memory_search / memory_update / memory_delete writing the same store the Settings memory panel reads (same session id), so a fact saved in one chat is found in a new chat. Works with both switches off (local). Tests: tests/agent-tools.test.js (live server module required directly). |
| 15 | Past chat search | done | search_past_chats agent tool: FTS5 across all saved chats, returns title + ISO date + snippet; verified against a seeded chat. Local-only, works offline. |
| 16 | Image search | | |
| 17 | Weather, places, maps, itinerary | | |
| 18 | Sports scores and standings | | |
| 19 | Rich cards | | |
| 20 | Publish pages | | |
| 21 | Documents | | |
| 22 | Connector finder | | |
| 23 | End conversation guardrails | done | end_conversation tool: first call shows an in-app confirmation card (End conversation / Keep chatting); only confirmed:true ends it - runAgentLoop then emits conversation_ended, the client shows a notice and blocks send() until a new chat. Refuses (error) when the reason suggests someone may be at risk of harm. |
| 24 | Chat "..." menu | done | chatmenu.js/css: title + "..." button in the header; menu with Pin (P), Rename (R), Share chat, Delete (Backspace, red, confirm). Shortcuts never fire while typing (input/textarea/contenteditable check). Pinned chats sort first with a Pinned badge. Share: POST /api/share on/off/status, 64-hex unguessable token, server-rendered read-only page with strict CSP (no scripts), secrets scrubbed (ghp_/sk-/nvapi-/AKIA/Bearer/long-hex -> [redacted]), turning sharing off 404s the link. Add to project appears when Projects (item 8) is built. Browser-verified; tests: tests/share.test.js (store lifecycle; HTTP layer verified manually with curl + browser). |
| 25 | Content panel | | |
| 26 | PDF/Word upload reading | | |
| 27 | CDN scripts to npm | | |

## Decisions log
- Token for git push is passed inline per command only; never written to any file.
- New client features go in separate JS/CSS files loaded by index.html (index.html is ~14k lines already).

## Items not built (skipped in this pass)
| # | Item | Why not built |
|---|------|---------------|
| 8 | Projects | BUILT (removed from skipped list) |
| 9 | "+" menu | BUILT (removed from skipped list) |
| 10 | Upload window | BUILT (removed from skipped list) |
| 11 | Screenshot (getDisplayMedia) | BUILT (removed from skipped list) |
| 12 | Design systems | BUILT (removed from skipped list) |
| 13 | Plugins | BUILT (removed from skipped list) |
| 16 | Image search | Not reached. |
| 17 | Weather/maps/itinerary | Not reached. |
| 18 | Sports scores | Not reached; no free no-key source verified yet, so nothing was invented. |
| 19 | Cards | Not reached. |
| 20 | Publish pages | Not reached. |
| 21 | Documents (.md/.docx) | Not reached. |
| 22 | Connector finder | Not reached; requires the official MCP registry review per TASKS security rules. |
| 25 | Content panel | Not reached. |
| 26 | PDF/Word upload reading | Not reached; needs unpdf + mammoth pinned in package.json plus upload-flow changes. |
| 27 | CDN scripts to npm | Not reached; must be last, in its own commit, with before/after screenshots. |
