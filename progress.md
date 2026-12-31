# AgentPilot progress

## 2026-12-04

- The initial repository contained only the project README. The supplied implementation brief defines one virtual office served by a local Node application.
- The implementation uses React, TypeScript and SQLite migrations. The API owns organization scope and authorization, the worker owns scheduled execution, and the Manager converts supported requests into typed proposals. The demo uses its own database and workspace.
- Added the company and department hierarchy, virtual employee profiles, human roles, local sign-in, and demo role switching. Server-side authorization covers task operations, Manager proposals, artifacts, metrics, audit and notification views.
- Task changes create immutable database revisions and versioned Markdown files in the stable workspace folder. Import validates the task ID, baseline checksum and revision before showing the reviewed changes. Handovers keep the task ID and retain evidence references, original instructions and work notes.
- The scheduler separates occurrences from attempts, records missed and skipped windows, and uses atomic claims, fenced leases, bounded use of local adapters, retry backoff, and durable heartbeats. Scheduled manual work creates a reminder with zero execution attempts.
- Added the scoped Office Cash Book and simulated email adapters. Cash Book updates use integer paise, a Kolkata timestamp and a monthly-total readback. Reply drafts retain the source ID, support versioned editing and require review. Each adapter commits its local result and evidence together. Cash Book execution and reply-draft review pin the displayed revision.
- Manager parses supported Bengali and English commands, clarifies scoped name collisions, and persists expiring proposals for confirmation. The optional loopback Ollama translator uses the same validation. Speech uses an opt-in browser recognizer and editable transcript.
- Added run evidence, review history, scoped agent metrics and the notification outbox. Review confirmations deduplicate per verified transition even when a later poll finds no work. Demo email notices have local previews. SMTP remains opt-in in live mode.
- The Windows launcher builds and starts one office. Demo reset moves the prior demo to a backup and recreates the fixtures. The local data folders and credentials are ignored by Git.

### Verification

| Command or check | Result |
| --- | --- |
| `npm.cmd run typecheck` | Passed |
| `npm.cmd test` | 37 passed, including injected-clock scheduling, concurrent SQLite claims, adapter deduplication, scoped evidence, import conflicts, and recipient routing |
| `npm.cmd run build` | Passed |
| `npm.cmd run test:browser` | 1 passed in installed Chrome, covering mocked Bengali speech, microphone denial and typing, Manager confirmation, workspace reopening, Nandini's versioned assignment and blocked-task handover with artifact download |
| Windows launcher and isolated demo reset | The demo served on loopback with an online worker. A browser render was checked. Reset recreated the demo, retained a backup and preserved the live fixture folder. |

The manual physical microphone check remains unrun. Speech, Ollama and SMTP tests used injected providers; live Ollama inference and SMTP delivery remain unverified. The demo workflows use local records and preview notices.

### Release check

- Verified the running demo on Windows in Chrome. The Manager overview loaded and the worker showed online.
- Before publishing to `origin/main`, reran the typecheck, all 37 automated tests, the production build, and the Chrome smoke test. `npm.cmd audit --audit-level=high` reported zero vulnerabilities.
- Reviewed the files for publication and removed a trailing blank line flagged by Git. Local credentials, data, dependencies, and build artifacts stay out of the commit.

## 2026-12-31: Claude Code takes over from Codex

- Changed: added `CLAUDE.md` with working rules, a file map, invariants and common change recipes. No application code changed.
- Verified: typecheck passed, 37 automated tests passed, build passed, browser smoke test passed.
- Open, found while reading the code and not fixed:
  - The audit log dialog never shows before/after values. `web/reporting.tsx` reads `before_summary`/`after_summary`; the API returns `before_json`/`after_json`.
  - The schedule form allows a 10 second polling interval, but the server minimum is 15 (`web/task-editor.tsx`, `server/worker/schedule.ts`).
  - Agent instructions, Manager instructions and task prompts are stored but not used during execution. Only the `cash_book` and `email_draft` adapters run, and the reply draft body is fixed text.

## 2026-12-31: Audit log and polling interval fixes

- Changed: the audit log dialog now shows before/after values (`web/reporting.tsx`), and the schedule form uses the server's 15 second polling minimum (`web/task-editor.tsx`). This closes the first two open items in the entry above. The browser smoke test covers both.
- Verified: typecheck, 37 automated tests, build and browser smoke test passed.

## 2026-12-31: Three-panel office and agents that do the work

- Changed: collapsible agent panel (left), agent space with a task/command box and collapsible task cards (middle), collapsible metrics (right). Main files: `web/agent-space.tsx`, `web/insights.tsx`, `web/office-view.tsx`, `web/main.tsx`.
- Changed: new `ai_work` capability. Agents work in saved steps until done, ask when blocked, retry after failures, redo rejected work with feedback, and read approved results of dependencies. Main files: `server/worker/ai.ts`, `server/worker/models.ts`, `server/migrations/005-ai-work.sql`.
- Changed: model providers are local Ollama or opt-in Claude (added `@anthropic-ai/sdk`). New command `ask NAME to REQUEST`. This closes the open item about unused instructions and prompts.
- Verified: typecheck, 45 automated tests, build and browser smoke test passed. Desktop and phone layouts checked in screenshots.
- Open: no real model has been run yet. Ollama is not installed on this computer and no Claude credentials were used, so tests use fake models. Agents only write text; they have no web, email or file tools. A task blocked by an unfinished dependency must be started again by a person.

## 2026-12-31: First runs with real local models

- Changed: documentation only. The README now suggests `qwen3:4b` as a starting model.
- Verified: `ai_work` ran end to end through Ollama on a 16 GB computer without a graphics card, each time in one attempt and ending in awaiting_review. Results were checked against answers worked out by hand. This closes the "no real model" open item above.
  - `gemma3:4b`: quotation comparison in 53s, wrong totals and wrong supplier.
  - `qwen3:4b`: same comparison in 254s and a stationery reorder list in 283s, both correct. About 4.8 GB of memory in use.
  - `qwen3:8b`: ran out of free memory before answering a short test prompt, so it was never used for a task.
- Open: only two tasks were tried with `qwen3:4b`. Its completion notes made untrue claims in both, although the output was right, so reviewers should check the output and not rely on the note.
