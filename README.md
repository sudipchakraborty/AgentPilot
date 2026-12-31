# AgentPilot

AgentPilot is a local virtual office for assigning work to virtual employees, scheduling approved actions, and reviewing the evidence before closing a task. Each company has one designated Manager agent. The human Owner controls its organization, accounts and policies.

## Start on Windows

Install Node.js 24 or later. Run these commands from the repository in PowerShell.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd start
```

Open [AgentPilot](http://127.0.0.1:4310). `powershell.exe -ExecutionPolicy Bypass -File .\Run-AgentPilot.ps1` performs the dependency check, build and startup in one command. The server binds to loopback and starts the worker by default. For a separate worker process, set `AGENTPILOT_EMBED_WORKER=0` before starting the server and run `npm.cmd run worker` in a second PowerShell window. The right panel shows worker status and upcoming work.

Startup creates `data/demo/office.sqlite` and `data/demo/workspace/`. Demo mode offers six sample human roles, the Purchase, Embedded Systems, Software, AI and R&D departments, and the virtual employees Nandini and Oishi. Stop the demo API and worker before running `npm.cmd run demo:reset`. The command moves the previous demo folder to a uniquely named backup and creates a new demo. Live data uses `data/live/`. To use another data root or port, copy `.env.example` to `.env` and edit it.

For a private local office, set `AGENTPILOT_MODE=live`, `AGENTPILOT_OWNER_EMAIL`, `AGENTPILOT_OWNER_PASSWORD` (at least 12 characters), and optionally `AGENTPILOT_COMPANY_NAME` before the first live startup. The Owner can add accounts and set department scope. Initial credentials are hashed in SQLite and can be removed from `.env` after initialization. Live mode requires a local sign-in. The repository ignores local credentials, databases and generated files.

## Your office at a glance

- **Left panel:** create agents, search or filter them, and select one. It collapses to a strip of avatars.
- **Middle:** the selected agent's profile, a box to give it a task or a command, and one collapsible card per task. A card shows progress, the result, and what to do next.
- **Right panel:** metrics for the selected agent, or for the whole office on other pages. It collapses too.

## Connect an AI model

Agents need a text model to do written work on their own. Copy `.env.example` to `.env`, choose one option, then restart AgentPilot. **Office systems** in the right panel shows the connected model.

| Option | Settings | Where task text goes |
| --- | --- | --- |
| Ollama, free and local | Install [Ollama](https://ollama.com), pull a model (`ollama pull qwen3:4b` is a tested starting point for a 16 GB computer), then set `AGENTPILOT_OLLAMA_MODEL` to its name | Stays on this computer |
| Claude API, paid per use | `AGENTPILOT_AI_PROVIDER=claude`, then run `ant auth login` or set `ANTHROPIC_API_KEY` ([ant CLI](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)) | Sent to Anthropic |

The default Claude model is `claude-opus-5-6`, which requires 30-day data retention. Set `AGENTPILOT_CLAUDE_MODEL` to use another. If a request is declined by a safety check, the API may answer with a fallback Claude model.

How an agent works on an AI task:

1. It receives its role and instructions, the company instructions, the task, approved results of the tasks it depends on, and any reviewer feedback.
2. It writes in parts until the result is done, up to 12 parts per run. Each part is saved, so a retry or restart continues from there.
3. If it needs information, it stops and asks. Answer on the task card and it continues.
4. Finished work waits for a person. Approve it, or send it back with feedback and the agent redoes it.

Each worker handles one AI task at a time and the rest wait in order. Agents only write text: they cannot browse, send email or run programs. Results can contain mistakes, so check them before approving. Tasks without the AI capability work as before.

## Roles

| Role | Scope | Actions |
| --- | --- | --- |
| Owner | Company | Create companies, manage company settings, accounts, policies, departments, capabilities and work |
| Admin | Company | Manage company settings, lower-privilege accounts, departments, capabilities and work |
| Manager | Company or configured department | Create/edit employees, assign/edit/reassign tasks, approve execution and review evidence within scope |
| Department Lead | Assigned department | Manage employees and tasks, approve execution and review evidence within the department |
| Viewer | Company or configured department | Read scoped tasks, work evidence and reports |
| Auditor | Company or configured department | Read scoped tasks, work evidence, reports and audit entries |
| Worker | Task department and granted adapter capability | Claim queued occurrences and execute an approved, typed local action |

An Owner or Admin can grant adapter capabilities. Agents created by an Owner or Admin can do manual and AI written work by default. Managers and Department Leads can create agents with the manual capability. The requester and task owner receive enabled transition notices only while they have access. Additional recipients must be explicitly configured and have access to the same task. Owners and Admins can preview recipients in Settings.

## Demo walkthrough

1. In **Overview**, enter `create company Harbour Office`. Inspect the preview and confirm. Open the new workspace from **File → Open Workspace**. In that workspace, confirm `create department Finance` and `create agent Tara in Finance`.
2. Reopen the demo company. Preview and confirm `assign Check receipts to Nandini in Purchase`, then `update Check receipts prompt to Compare the receipt dates and attach a checklist.`. Select Nandini from the Purchase folder to see the assignment and saved prompt. Open the version history to see previous text. Use **File → Export** to edit the versioned Markdown, then review/import it from the task editor. A stale export produces a conflict.
3. For manual work, upload the output file from the task workspace. Review its checksummed evidence. Reject a review with a note to block the task, then hand it over to Oishi. The handover records the original prompt, evidence references, completed work, remaining steps and blockers under the same task ID.
4. Enter `add ₹15 chai expense to Office Cash Book`. Confirm the assignment, select **Approve execution**, and run the task. Open the ledger readback. The adapter writes integer paise, records UTC and an explicit Asia/Kolkata timestamp, and updates monthly totals for the scoped Cash Book. Review the evidence to mark the task Verified Complete. Repeating execution for the same approved version produces no additional entry.
5. Enter `draft reply for email demo-supply-001`, or use the seeded assignment for Oishi. Run the task, open the editable reply draft, check the source ID, and approve or reject the run review. The customer reply remains a local draft. Repeated source events produce one draft per source in its department.
6. Open the notifications and confirmation outbox. The demo shows preview messages and authorized recipients. Switch to the Software Viewer to see the Software scope and read-only editing controls.

### Supported Manager commands

```text
status Nandini
ask Nandini to draft a vendor checklist
Nandini কে বলো একটি চেকলিস্ট লেখো
assign existing Check receipts to Nandini in Purchase
reassign Check receipts to Oishi in Purchase
schedule Check receipts weekends 06:00–07:00
schedule Check receipts once 2026-12-05T06:00
Purchase বিভাগে Tara নামে এজেন্ট তৈরি করো
Nandini এর অবস্থা দেখাও
```

The `assign existing` form assigns an unassigned draft. Name collisions require a scoped department or an exact `#ID`. Status queries are read-only. Mutation proposals are tied to the user and workspace, expire after 15 minutes, and require explicit confirmation. Writable task text stays separate from typed action inputs and server-side permissions.

## Providers

- **Text commands** work offline through the included English and Bengali grammar. For optional AI translation, run a local Ollama model and set `AGENTPILOT_OLLAMA_URL=http://127.0.0.1:11434` and `AGENTPILOT_OLLAMA_MODEL` to the installed model name. Select the AI provider explicitly in the Manager panel. The fallback sends the submitted command text to Ollama when the local grammar cannot parse it. The returned command goes through the same parser, scope checks and confirmation. [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
- **Voice** uses the browser's Web Speech recognition adapter. Allow recognition in the Manager interface, select English (India) or Bengali (India), and hold the talk button. Supported browsers may need network access to their speech provider. Browser microphone permission and the opt-in control are both required. Review or edit the resulting transcript before previewing a command. The typed command field is available if voice is unsupported, denied, or offline. [Web Speech API specification](https://webaudio.github.io/web-speech-api/)
- **Email confirmations** are local previews in demo mode and queue as pending in live mode with SMTP disabled. To opt in on a live workspace, configure the `AGENTPILOT_SMTP_*` variables in `.env` and start the worker. Use TLS settings supported by your mail server. The worker rechecks recipient permissions before delivery, uses a stable message ID, and retries pre-submission failures. If a connection fails after submission may have occurred, the outbox marks the delivery uncertain for review. Messages contain a generic event summary and a prompt to open AgentPilot. Customer reply drafts use a distinct review flow.

## Scheduling and evidence

- Assignment time, deadline, schedule window, run starts and finishes, and review time are stored independently. Instants are UTC. The office displays the company time zone. An individual schedule can use another named IANA time zone.
- Use Run now for an on-demand adapter run, a one-time window, daily hours, selected weekdays, or bounded continuous polling. One-time windows default to 15 minutes. Recurring windows can cross midnight. Weekday selection refers to the day the window opens. Continuous polling has a minimum 15-second interval and keeps a durable next-run cursor.
- The queue has one active occurrence per task, and claims are atomic under SQLite. Each claim has a time-budget lease. An expired lease is recovered on restart. Retry attempts stay under the original occurrence, up to three attempts with backoff, while the window remains open. Pausing cancels the active claim and blocks new scheduled occurrences. Resuming a recurring schedule starts from the current wall clock.
- A closed window records a missed occurrence. After extended downtime, the scheduler records the oldest missed window then advances to the current or next eligible window. An occurrence overlapping active work or pending review records a skip. A poll with no matching source or an already recorded ledger operation records no work.
- A scheduled manual task records a reminder with zero execution attempts. Manual work requires a file attachment. Adapter work requires a durable readback before review. Unsupported adapters, missing approvals or capabilities, unavailable assignees, and unresolved dependencies can block work with an action shown in the run history.
- Metrics support department, agent and local date filters. Definitions and denominators appear alongside the report. Run history records the historical assignee and actual executor. Verified completion and on-time rates show no data when their denominators are empty.

## Storage and source

```text
server/migrations/                           versioned SQLite schema
server/worker/                               scheduler, queue and local action adapters
server/manager/                              grammar, proposal service and local AI adapter
web/                                        React workspace and speech adapter
tests/                                      automated acceptance coverage
data/<mode>/office.sqlite                    assignments, versions, runs, review, audit and outbox
data/<mode>/workspace/<company>/<dept>/<task>/
  instructions/v<number>.md                 revision-specific editable export
  outputs/<artifact-id>                      authorized output bytes
```

Folders use stable IDs. For Codex edits, copy an exported revision, preserve its task ID, version and baseline checksum, then review and import that file in the task editor. The database is authoritative for saved instructions, review and execution state. Copy the database and workspace together with the app and worker stopped when backing up.

See [HTTP contract](docs/api.md) for endpoints and [progress.md](progress.md) for implementation and verification notes.

## Verify

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run test:browser
```

The browser smoke test starts its own isolated demo workspace and uses an installed Chromium browser. It accepts `AGENTPILOT_BROWSER_PATH` when the executable is in a custom location.

For a physical microphone check, open the local app in a browser with speech recognition. Allow browser recognition, then hold the talk button and grant microphone access. Say a supported Bengali or English command. Release, inspect and edit the transcript, preview, and confirm only if the proposal is correct. Repeat with microphone access denied and confirm that typing still works. Automated speech tests inject a recognizer and cover both transcript and permission-error paths.
