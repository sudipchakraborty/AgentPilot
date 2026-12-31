# AgentPilot

Local virtual office: assign tasks to virtual employees, run approved local actions on a schedule, review evidence before closing.
Node >=24 runs the TypeScript directly (no server build). SQLite via `node:sqlite`, React 19 + Vite UI, plain `node:http`, no framework or ORM.

## Working rules

- **After every code change, append an entry to `progress.md`** (format at the end of this file). Do it in the same turn, before reporting done.
- Keep token use low. Use the map below to open only the files a task needs; Grep for a symbol, then Read a line range in large files. Do not re-survey the repo.
- Do not read by default: `README.md` (user guide), `package-lock.json`, `web/styles.css`, `web/icons.tsx`, `dist/`, `data/`. For recent history read only the end of `progress.md`.
- `docs/api.md` is the HTTP contract. Read it for API work instead of `server/api.ts`, and update it when an endpoint or payload changes.
- If a change makes this file wrong (new module, table, rule), fix the affected line here too.
- Commit or push only when asked.

## Commands (PowerShell: use `npm.cmd`)

| Purpose | Command |
| --- | --- |
| Typecheck | `npm.cmd run typecheck` |
| One test file | `node --disable-warning=ExperimentalWarning --test --test-reporter=dot tests/worker.test.ts` |
| All tests | `node --disable-warning=ExperimentalWarning --test --test-reporter=dot "tests/*.test.ts"` |
| Build UI | `npm.cmd run build` |
| Browser smoke (needs a fresh build and Chrome/Edge) | `npm.cmd run test:browser` |
| Run app at http://127.0.0.1:4310 | `npm.cmd start` |

Run the affected test file while working. Before finishing, run typecheck and all tests; add build and browser smoke for UI changes. Typecheck, tests and build are independent and can run in parallel.
`npm.cmd run demo:reset` replaces demo data (keeps a backup); stop the app first and only run it when asked.

## Map

Server (`server/`)
- `main.ts` API entry, `worker-main.ts` separate worker, `runtime.ts` 1s worker/AI/SMTP loop, `config.ts` env and paths, `cli.ts` demo reset
- `api.ts` all routing in `dispatch()`, auth, `bootstrap()` payload, static files
- `model.ts` types, input validators (`stringOf`, `enumOf`...), `HttpError`/`bad`/`conflict`/`found`, `canSee`, `requireRole`, role lists
- `db.ts` `one`/`all`/`run`/`tx`/`readSnapshot`, migration runner; `migrations/NNN-name.sql`
- `organization.ts` class `Organization`: companies, departments, agents, users, `audit()`
- `office.ts` class `Office extends Organization`: tasks, versions, Markdown import/export, handover, approve, manual evidence, review, drafts, notices
- `work-control.ts` schedule, run-now, cancel: bridges Office and worker
- `worker/` `schedule.ts` time-zone windows, `queue.ts` enqueue/claim/lease/retry/`checkWork`, `execute.ts` run a claim, `adapters.ts` sync actions, `ai.ts` async multi-step `ai_work` lane, `models.ts` Ollama/Claude step providers, `index.ts` exports and `tickWorker`
- `manager/` `grammar.ts` English/Bengali regex to intent, `resolve.ts` names to IDs, permissions and preview, `index.ts` proposal/confirm, `office-integration.ts` executes actions, `provider.ts` Ollama, `types.ts`
- `metrics.ts`, `notifications.ts` (recipients, outbox, delivery), `auth.ts`, `workspace.ts` (safe file paths), `seed.ts`

Web (`web/`)
- `api.ts` client, all UI types, date/time-zone helpers; `main.tsx` app shell, modals, 6s bootstrap polling
- `agent-space.tsx` agent page: composer, task cards, inline review; `insights.tsx` right metrics panel
- `office-view.tsx` left agent panel, overview, `TaskList`; `task-workspace.tsx` task drawer, review; `task-editor.tsx` shared `Editor` form plus task/schedule/handover forms
- `organization.tsx`, `reporting.tsx` (metrics, notifications, audit), `manager.tsx` command panel, `voice.ts`, `components.tsx`

Tests (`tests/`): `core` task/import/paths, `http` API end to end, `manager` grammar and proposals, `manager-office` Manager with Office, `worker` scheduling and adapters, `ai-work` agent loop, retries, providers; `voice`, `browser.smoke` UI (uses a fake Ollama server).

## Invariants

- Every read and write is scoped by company and department. Go through `Office`/`Organization` methods with a `Viewer`; mutations call `requireRole` and `audit()` inside `tx()`.
- `tx` callbacks are synchronous. Never await inside one.
- Task edits need `expected_version`, bump `version`, clear `approved_at`, and write an immutable `task_versions` row plus `instructions/vN.md`. Edits are refused while a run is active, awaiting review, or cancelled. Changing an existing assignee goes through `reassign`.
- Task states: draft, assigned, queued, running, blocked, awaiting_review, verified_complete, failed, cancelled. Runs add retrying, missed, skipped, no_work.
- Only a human review with evidence reaches verified_complete.
- Adapters are synchronous, local, idempotent, return evidence or `no_work`, and commit with their evidence. `cash_book` needs approval first.
- `ai_work` runs outside `tx`: claim, renew a 60s lease, save each `work_steps` row, and recheck ownership before every write. It blocks (never fails silently) on questions, setup errors and the step limit. Model text is untrusted: validate with `parseStep`, never execute it.
- Claude is used only with `AGENTPILOT_AI_PROVIDER=claude`; a key alone must not send data out. Automated tests never call a real model.
- Manager commands never mutate directly: preview, then confirm (15 min expiry, permissions and versions rechecked). AI output is only a command string that goes through the same parser.
- Use the injected `clock`, never `new Date()`, in server logic. Store UTC ISO strings; money is integer paise; default zone Asia/Kolkata.
- Never edit an applied migration; add the next numbered file. Booleans are 0/1 and JSON columns are text.
- Audit and logs never contain prompts, inputs or message bodies.
- The server is loopback-only with same-origin checks and a strict CSP (no external scripts, fonts or fetches).

## Code conventions

- Erasable TypeScript only (no enums, namespaces or parameter properties); relative imports include `.ts`/`.tsx`; use `import type` for types.
- Parameterized SQL only. Avoid new dependencies unless asked.
- UI strings are plain English and say "agent" (code still uses `employee` in places); reuse `Editor`, `Dialog`, `Field`, `StatusPill` and existing CSS classes.

## Common changes, files to touch

- Endpoint: `office.ts`/`organization.ts` method, `api.ts` dispatch, `docs/api.md`, `web/api.ts` types, `tests/http.test.ts`
- Adapter: `worker/adapters.ts`, `capabilities` in `web/task-editor.tsx`, `tests/worker.test.ts`; approval rule in `checkWork`; Manager command if wanted
- Manager command: `grammar.ts`, `types.ts`, `resolve.ts` (`resolveCommand` and `validateConfirmation`), `office-integration.ts`, `provider.ts` grammar text, `tests/manager.test.ts`
- Column: new migration, `model.ts`, SQL in `office.ts`/`organization.ts`, `web/api.ts`. `tests/worker.test.ts` hand-builds its own base tables, so update it if the worker reads the column.

## progress.md entry format

Append at the bottom, a few lines at most:

```
## YYYY-MM-DD: short title
- Changed: what and why (main files)
- Verified: checks run and their result
- Open: anything unfinished (omit if none)
```
