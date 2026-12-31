# HTTP contract

All structured bodies use JSON. Mutations use same-origin requests. Bootstrap returns a demo user list when demo mode is active. Supply `x-demo-user` and optionally `x-company-id` for authorized demo identities. Live mode uses a session cookie.

- GET `/api/bootstrap` returns `{demo, users, accounts, companies, viewer, company, departments, agents, tasks, schedules, runs, evidence, drafts, notifications, outbox, metrics, worker, settings}`. `providers` is `{ai,work,smtp}`, where `work` is the label of the agents' model or null. When logged out it returns `{demo:false,viewer:null}`. Records use snake_case fields. `tasks` includes current `prompt`, arrays `dependencies`, `agents` includes capabilities array. `schedules` includes weekdays array. `viewer` includes id, name, role, department_id. `users` lists fixture identities in demo mode and `accounts` lists the company accounts for Owner/Admin settings.
- POST `/api/login` accepts `{email,password}`. POST `/api/logout` ends the session.
- POST `/api/companies` accepts `{name,timezone?}`. PATCH `/api/company` accepts `{name?,timezone?,manager_name?,manager_instructions?}`.
- POST `/api/departments`, PATCH `/api/departments/:id` accept `{name,archived?}`. Agent equivalents at `/api/agents` accept `{name,department_id,role?,capabilities?,instructions?,availability?,enabled?,archived?}`.
- POST `/api/users`, PATCH `/api/users/:id` accept `{name,email,role,department_id?,password?}`. Role values are owner, admin, manager, lead, viewer, auditor.
- POST `/api/tasks`, PATCH `/api/tasks/:id` accept `{title,department_id,agent_id?,requester_id?,objective?,inputs?,acceptance?,priority?,capability?,budget_seconds?,due_at?,dependencies?,output_requirements?,prompt?,expected_version?}`. Update requires expected_version. Inputs is an object. Draft is implicit without an assignee. Capability values with a worker are ai_work (default budget 900 seconds), cash_book and email_draft.
- GET `/api/tasks/:id` returns `{task,versions,handovers,schedule,runs,steps,evidence,artifacts,drafts}`. `steps` are saved parts of AI work: `{id,run_id,task_version,status,output,note,created_at}` with status continue, done or blocked.
- POST `/api/tasks/:id/reassign` accepts `{agent_id,expected_version,completed,remaining,blockers}`. Original prompt and evidence references are captured automatically.
- POST `/api/tasks/:id/approve` and `/run` accept `{expected_version}`. POST `/api/tasks/:id/cancel` is body-free. PUT `/api/tasks/:id/schedule` takes the schedule below. POST `/api/tasks/:id/manual` takes `{filename,content_base64}` and creates a run awaiting review.
- POST `/api/runs/:id/review` accepts `{decision:"approve"|"reject",note?,expected_draft_version?}`. Approving a run with a reply draft requires the displayed draft version. PATCH `/api/drafts/:id` accepts `{body,subject?,expected_version}`.
- GET `/api/tasks/:id/export` returns versioned Markdown. POST `/api/tasks/:id/import/preview` accepts `{markdown}`, returns `{prompt,expected_version,base_version,changed}`. POST `/api/tasks/:id/import` accepts `{markdown}` and validates again before saving.
- GET `/api/artifacts/:id` streams the authorized file as an attachment.
- POST `/api/demo/incoming` accepts `{department_id,source_id,sender,subject,body}` in demo mode.
- PUT `/api/settings/notifications` accepts `{events,recipient_ids}`. POST `/api/settings/notifications/preview` accepts `{task_id,recipient_ids?}`. POST `/api/notifications/:id/read` marks the caller's notice read.
- GET `/api/metrics?from=YYYY-MM-DD&to=YYYY-MM-DD&department_id=&agent_id=` returns `{definitions,rows}`. GET `/api/audit` returns scoped audit entries.
- POST `/api/commands/preview` accepts `{text,provider?}`. POST `/api/commands/confirm` accepts `{id}`.

Schedule fields are `mode` (manual, once, daily, weekdays, continuous), `timezone`, `run_at` (ISO), `start_time` and `end_time` (HH:mm), `weekdays` (0 Sunday through 6 Saturday), `interval_seconds`, `paused`, and `next_run_at` (computed UTC). Date instants use ISO strings in API requests and UTC in storage. Errors return `{error}` and the appropriate HTTP status.
