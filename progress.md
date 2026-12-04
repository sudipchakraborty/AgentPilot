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
