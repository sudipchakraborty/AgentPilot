import { all, id, one, run, tx } from './db.ts';
import { bad, bodyOf, canSee, conflict, enumOf, found, HttpError, instantOf, intOf, listOf,
  requireRole, stringOf, workRoles } from './model.ts';
import type { Body, Json, Task, TaskRow, Viewer } from './model.ts';
import { Organization } from './organization.ts';
import { notify } from './notifications.ts';
import { sha256 } from './workspace.ts';

const taskSelect = `SELECT t.*,v.prompt FROM tasks t JOIN task_versions v ON v.task_id=t.id AND v.version=t.version`;
const activeStates = ['queued', 'running'];
type Version = { version: number; prompt: string; snapshot: string; actor_id: string; created_at: string };
type RunRow = {
  id: string; task_id: string; assignee_id: string | null; executor_id: string | null; state: string;
  task_version: number; scheduled_at: string; executor_kind: 'agent' | 'human' | null; error: string | null; next_action: string | null;
  started_at: string | null; finished_at: string | null; reviewed_at: string | null; attempts: number;
};
type EvidenceRow = { id: string; run_id: string; task_id: string; kind: string; label: string; data: string; checksum: string; created_at: string };
type Artifact = { id: string; task_id: string; run_id: string; filename: string; checksum: string; size_bytes: number; created_at: string };
type Draft = { id: string; task_id: string; run_id: string; source_id: string; subject: string; body: string; state: string; updated_at: string; version: number };
const decodeTask = (row: TaskRow): Task => ({ ...row, dependencies: JSON.parse(row.dependencies) as string[], inputs: JSON.parse(row.inputs) as Task['inputs'] });
const decodeEvidence = (row: EvidenceRow) => ({ ...row, data: JSON.parse(row.data) as Json });
const decodeSchedule = (row: Body) => ({ ...row, weekdays: JSON.parse(String(row.weekdays)) as number[] });
const summary = (task: Task) => ({ version: task.version, state: task.state, agent_id: task.agent_id, priority: task.priority, capability: task.capability });

/** Manage task state, authoring, persisted workspace files and evidence review. */
export class Office extends Organization {
  tasks(viewer: Viewer): Task[] {
    return all<TaskRow>(this.db, taskSelect + ' WHERE t.company_id=? AND (? IS NULL OR t.department_id=?) ORDER BY t.updated_at DESC,t.id',
      viewer.company_id, viewer.department_id, viewer.department_id).map(decodeTask);
  }

  task(viewer: Viewer, taskId: string): Task {
    const row = one<TaskRow>(this.db, taskSelect + ' WHERE t.id=? AND t.company_id=?', taskId, viewer.company_id);
    return decodeTask(found(row && canSee(viewer, row.company_id, row.department_id) ? row : undefined, 'Task'));
  }

  private sameVersion(input: Body, task: Task): void {
    if (input.expected_version !== task.version) conflict('Version conflict. Reload the task and review the current edits.');
  }

  private editable(task: Task): void {
    if (activeStates.includes(task.state) || one(this.db,
      "SELECT id FROM runs WHERE task_id=? AND state IN ('queued','running','retrying')", task.id)) {
      conflict('Cancel or finish active runs before editing this task.');
    }
    if (task.state === 'awaiting_review') conflict('Review the current evidence before editing this task.');
    if (task.state === 'cancelled') conflict('A cancelled task is kept for history.');
  }

  private departmentWritable(viewer: Viewer, departmentId: string): void {
    if (this.department(viewer, departmentId).archived) conflict('Restore the department before changing work.');
  }

  private assignee(viewer: Viewer, value: unknown, departmentId: string): string | null {
    if (value === null || value === undefined || value === '') return null;
    const agent = this.agent(viewer, stringOf(value, 'Assignee'));
    if (agent.department_id !== departmentId || agent.archived || !agent.enabled) bad('Choose an enabled agent in the task department.');
    return agent.id;
  }

  private checkDependencies(viewer: Viewer, taskId: string, departmentId: string, dependencies: string[]): void {
    const visited = new Set<string>();
    const pending = [...dependencies];
    while (pending.length) {
      const next = pending.pop()!;
      if (next === taskId) bad('Task dependencies must be acyclic.');
      if (visited.has(next)) continue;
      visited.add(next);
      const dependency = this.task(viewer, next);
      if (dependency.department_id !== departmentId) bad('Dependencies must belong to the task department.');
      pending.push(...dependency.dependencies);
    }
  }

  /** Create a versioned task or edit it using its expected revision as a compare-and-swap. */
  saveTask(viewer: Viewer, input: Body, taskId?: string): Task {
    requireRole(viewer, workRoles);
    return tx(this.db, () => {
      const before = taskId ? this.task(viewer, taskId) : undefined;
      if (before) {
        this.sameVersion(input, before);
        this.editable(before);
        if (input.department_id !== undefined && input.department_id !== before.department_id) bad('The task department is fixed.');
        if (before.agent_id && input.agent_id !== undefined && input.agent_id !== before.agent_id) bad('Use handover to change the assignee.');
      }
      const departmentId = stringOf(before?.department_id ?? input.department_id, 'Department');
      this.departmentWritable(viewer, departmentId);
      const agentId = input.agent_id === undefined && before?.agent_id ? before.agent_id : this.assignee(viewer, input.agent_id, departmentId);
      const requester = before?.requester_id ?? (input.requester_id ? this.user(viewer, stringOf(input.requester_id, 'Requester')).id : viewer.id);
      if (!before && !canSee(requester === viewer.id ? viewer : this.user(viewer, requester), viewer.company_id, departmentId)) {
        bad('Requester requires access to the task department.');
      }
      const key = before?.id ?? id();
      const dependencies = listOf(input.dependencies ?? before?.dependencies ?? [], 'Dependencies');
      this.checkDependencies(viewer, key, departmentId, dependencies);
      const now = this.now();
      const rawInputs = input.inputs === undefined ? before?.inputs ?? {} : bodyOf(input.inputs, 'Inputs');
      const inputs = JSON.stringify(rawInputs);
      if (inputs.length > 60_000) bad('Inputs are limited to 60,000 JSON characters.');
      const task: Task = {
        id: key, company_id: viewer.company_id, department_id: departmentId, agent_id: agentId,
        requester_id: requester, owner_id: before?.owner_id ?? viewer.id,
        title: stringOf(input.title ?? before?.title, 'Task title').trim(),
        objective: stringOf(input.objective ?? before?.objective ?? '', 'Objective', 30_000, false),
        inputs: rawInputs as Task['inputs'],
        acceptance: stringOf(input.acceptance ?? before?.acceptance ?? '', 'Acceptance criteria', 30_000, false),
        priority: enumOf(input.priority ?? before?.priority ?? 'normal', ['low', 'normal', 'high', 'urgent'], 'priority'),
        capability: stringOf(input.capability ?? before?.capability ?? 'manual', 'Capability', 80).trim(),
        budget_seconds: intOf(input.budget_seconds ?? before?.budget_seconds ?? (input.capability === 'ai_work' ? 900 : 60), 1, 86_400, 'Time budget'),
        due_at: input.due_at === undefined ? before?.due_at ?? null : input.due_at === null || input.due_at === '' ? null : instantOf(input.due_at, 'Deadline'),
        assigned_at: before?.assigned_at ?? (agentId ? now : null),
        state: agentId ? 'assigned' : 'draft', approved_at: null, version: (before?.version ?? 0) + 1,
        dependencies, output_requirements: stringOf(input.output_requirements ?? before?.output_requirements ?? '', 'Output requirements', 30_000, false),
        created_at: before?.created_at ?? now, updated_at: now, prompt: stringOf(input.prompt ?? before?.prompt ?? '', 'Prompt', 130_000, false),
      };
      run(this.db, `INSERT INTO tasks (id,company_id,department_id,agent_id,requester_id,owner_id,title,objective,inputs,acceptance,
        priority,capability,budget_seconds,due_at,assigned_at,state,approved_at,version,dependencies,output_requirements,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET agent_id=excluded.agent_id,
        title=excluded.title,objective=excluded.objective,inputs=excluded.inputs,acceptance=excluded.acceptance,priority=excluded.priority,
        capability=excluded.capability,budget_seconds=excluded.budget_seconds,due_at=excluded.due_at,assigned_at=excluded.assigned_at,
        state=excluded.state,approved_at=NULL,version=excluded.version,dependencies=excluded.dependencies,
        output_requirements=excluded.output_requirements,updated_at=excluded.updated_at`,
      key, task.company_id, departmentId, agentId, requester, task.owner_id, task.title, task.objective, inputs, task.acceptance,
      task.priority, task.capability, task.budget_seconds, task.due_at, task.assigned_at, task.state, task.approved_at, task.version,
      JSON.stringify(dependencies), task.output_requirements, task.created_at, now);
      this.writeVersion(viewer, task);
      this.audit(viewer, before ? 'task.updated' : 'task.created', key, task, before ? summary(before) : {}, summary(task), now);
      if (agentId && !before?.agent_id) this.taskNotice(task, 'assigned', key + ':assigned:' + task.version, now);
      return task;
    });
  }

  private writeVersion(viewer: Viewer, task: Task): void {
    const { prompt, ...snapshot } = task;
    run(this.db, 'INSERT INTO task_versions VALUES (?,?,?,?,?,?)', task.id, task.version, prompt, JSON.stringify(snapshot), viewer.id, task.updated_at);
    const folder = this.taskFolder(task);
    // Immutable version paths avoid replacing any file being reviewed outside the app.
    this.workspace.write([...folder, 'instructions', 'v' + task.version + '.md'], this.formatPrompt(task));
    this.workspace.folder([...folder, 'outputs']);
  }

  private taskFolder(task: Task) { return [task.company_id, task.department_id, task.id]; }

  private promptText(task: Task) {
    return { objective: task.objective, acceptance: task.acceptance, output_requirements: task.output_requirements, prompt: task.prompt };
  }

  private formatPrompt(task: Task): string {
    const { prompt, ...fields } = this.promptText(task);
    const metadata = { format: 'agentpilot/task@1', task_id: task.id, version: task.version, base_sha256: sha256(JSON.stringify(this.promptText(task))), ...fields };
    return '<!-- AgentPilot task\n' + JSON.stringify(metadata, null, 2).replaceAll('-->', '--\\u003e') + '\n-->\n' + prompt;
  }

  exportPrompt(viewer: Viewer, taskId: string): string {
    return this.formatPrompt(this.task(viewer, taskId));
  }

  /** Validate a Markdown import against the current task with no mutation. */
  previewImport(viewer: Viewer, taskId: string, markdown: unknown) {
    requireRole(viewer, workRoles);
    const task = this.task(viewer, taskId);
    this.editable(task);
    const doc = stringOf(markdown, 'Markdown', 280_000).replaceAll('\r\n', '\n');
    const match = /^<!-- AgentPilot task\n([\s\S]+?)\n-->\n([\s\S]*)$/.exec(doc);
    if (!match) return bad('Import a versioned AgentPilot Markdown export.');
    let metadata: Body;
    try { metadata = bodyOf(JSON.parse(match[1]), 'Import metadata'); }
    catch { return bad('The import metadata is invalid. Keep the JSON header intact.'); }
    if (metadata.format !== 'agentpilot/task@1' || metadata.task_id !== task.id) bad('This export belongs to a different task or format.');
    if (metadata.version !== task.version || metadata.base_sha256 !== sha256(JSON.stringify(this.promptText(task)))) {
      conflict('Import conflict. Export the latest revision and merge your edits before importing.');
    }
    const edits = {
      objective: stringOf(metadata.objective, 'Objective', 30_000, false),
      acceptance: stringOf(metadata.acceptance, 'Acceptance criteria', 30_000, false),
      output_requirements: stringOf(metadata.output_requirements, 'Output requirements', 30_000, false),
      prompt: stringOf(match[2], 'Prompt', 130_000, false),
    };
    return { ...edits, expected_version: task.version, base_version: task.version,
      changed: JSON.stringify(edits) !== JSON.stringify(this.promptText(task)) };
  }

  importPrompt(viewer: Viewer, taskId: string, markdown: unknown): Task {
    return tx(this.db, () => {
      const preview = this.previewImport(viewer, taskId, markdown);
      return preview.changed ? this.saveTask(viewer, preview, taskId) : this.task(viewer, taskId);
    });
  }

  /** Reassign the same task, preserving the original prompt and evidence links in the handover. */
  reassign(viewer: Viewer, taskId: string, input: Body): Task {
    requireRole(viewer, workRoles);
    return tx(this.db, () => {
      const before = this.task(viewer, taskId);
      this.sameVersion(input, before);
      this.editable(before);
      this.departmentWritable(viewer, before.department_id);
      const agent = this.assignee(viewer, input.agent_id, before.department_id);
      if (!agent || agent === before.agent_id) return bad('Choose a different assignee.');
      const completed = stringOf(input.completed ?? '', 'Completed work', 30_000, false);
      const remaining = stringOf(input.remaining ?? '', 'Remaining work', 30_000, false);
      const blockers = stringOf(input.blockers ?? '', 'Blockers', 30_000, false);
      const evidence = all<{ id: string }>(this.db, 'SELECT id FROM evidence WHERE task_id=? ORDER BY created_at,id', taskId).map(row => row.id);
      const now = this.now();
      const task: Task = { ...before, agent_id: agent, assigned_at: now, state: 'assigned', approved_at: null, version: before.version + 1, updated_at: now };
      run(this.db, 'UPDATE tasks SET agent_id=?,assigned_at=?,state=?,approved_at=NULL,version=?,updated_at=? WHERE id=?',
        agent, now, task.state, task.version, now, task.id);
      run(this.db, 'INSERT INTO handovers VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        id(), taskId, before.agent_id, agent, completed, remaining, blockers, before.prompt, JSON.stringify(evidence), viewer.id, now);
      this.writeVersion(viewer, task);
      this.audit(viewer, 'task.reassigned', taskId, task, summary(before), summary(task), now);
      this.taskNotice(task, 'assigned', taskId + ':assigned:' + task.version, now);
      return task;
    });
  }

  taskNotice(task: Pick<Task,'id'|'company_id'|'department_id'|'requester_id'|'owner_id'>, event: string, key: string, at: string): void {
    notify(this.db, task, event, key, at, this.demo);
  }

  detail(viewer: Viewer, taskId: string) {
    const task = this.task(viewer, taskId);
    const schedule = one<Body>(this.db, 'SELECT * FROM schedules WHERE task_id=?', taskId);
    const runs = all<RunRow>(this.db, 'SELECT * FROM runs WHERE task_id=? ORDER BY scheduled_at DESC,id', taskId);
    const attempts = all<Body>(this.db, 'SELECT a.* FROM run_attempts a JOIN runs r ON r.id=a.run_id WHERE r.task_id=? ORDER BY a.attempt', taskId);
    return {
      task,
      versions: all<Version>(this.db, 'SELECT version,prompt,snapshot,actor_id,created_at FROM task_versions WHERE task_id=? ORDER BY version DESC', taskId)
        .map(version => ({ ...version, snapshot: JSON.parse(version.snapshot) as Body })),
      handovers: all<Body>(this.db, 'SELECT * FROM handovers WHERE task_id=? ORDER BY created_at DESC', taskId)
        .map(handover => ({ ...handover, evidence_ids: JSON.parse(String(handover.evidence_ids)) as string[] })),
      schedule: schedule ? decodeSchedule(schedule) : null,
      runs: runs.map(item => ({ ...item, attempts_detail: attempts.filter(attempt => attempt.run_id === item.id) })),
      steps: all<Body>(this.db, 'SELECT id,run_id,task_version,status,output,note,created_at FROM work_steps WHERE task_id=? ORDER BY rowid', taskId),
      evidence: all<EvidenceRow>(this.db, 'SELECT * FROM evidence WHERE task_id=? ORDER BY created_at DESC,id', taskId).map(decodeEvidence),
      artifacts: all<Artifact>(this.db, 'SELECT * FROM artifacts WHERE task_id=? ORDER BY created_at DESC,id', taskId),
      drafts: all<Draft>(this.db, 'SELECT * FROM reply_drafts WHERE task_id=? ORDER BY created_at DESC,id', taskId),
    };
  }

  scopedWork(viewer: Viewer) {
    const scope = ' WHERE t.company_id=? AND (? IS NULL OR t.department_id=?)';
    const args = [viewer.company_id, viewer.department_id, viewer.department_id] as const;
    return {
      schedules: all<Body>(this.db, 'SELECT s.* FROM schedules s JOIN tasks t ON t.id=s.task_id' + scope, ...args).map(decodeSchedule),
      runs: all<RunRow>(this.db, 'SELECT r.* FROM runs r JOIN tasks t ON t.id=r.task_id' + scope + ' ORDER BY r.scheduled_at DESC,r.id', ...args),
      evidence: all<EvidenceRow>(this.db, 'SELECT e.* FROM evidence e JOIN tasks t ON t.id=e.task_id' + scope + ' ORDER BY e.created_at DESC,e.id', ...args).map(decodeEvidence),
      drafts: all<Draft>(this.db, 'SELECT d.* FROM reply_drafts d JOIN tasks t ON t.id=d.task_id' + scope + ' ORDER BY d.created_at DESC,d.id', ...args),
    };
  }

  /** Record authorization for the current task revision. A review remains a separate decision. */
  approve(viewer: Viewer, taskId: string, expectedVersion: unknown): Task {
    requireRole(viewer, workRoles);
    return tx(this.db, () => {
      const task = this.task(viewer, taskId);
      this.sameVersion({ expected_version: expectedVersion }, task);
      this.departmentWritable(viewer, task.department_id);
      if (!task.agent_id || !['assigned', 'blocked', 'failed', 'verified_complete'].includes(task.state)) conflict('Assign the task before approving execution.');
      if (task.approved_at) return task;
      const now = this.now();
      run(this.db, 'UPDATE tasks SET approved_at=?,updated_at=? WHERE id=?', now, now, task.id);
      this.audit(viewer, 'task.execution_approved', task.id, task, { approved: false }, { approved: true, version: task.version }, now);
      return this.task(viewer, taskId);
    });
  }

  /** Submit human work to review with a checksummed attachment and actor attribution. */
  submitManual(viewer: Viewer, taskId: string, input: Body) {
    requireRole(viewer, workRoles);
    return tx(this.db, () => {
      const task = this.task(viewer, taskId);
      this.departmentWritable(viewer, task.department_id);
      const newReminder = task.state === 'verified_complete' && one(this.db, `SELECT r.id FROM runs r JOIN schedules s ON s.task_id=r.task_id
        WHERE r.task_id=? AND r.state='no_work' AND r.capability='manual' AND s.paused=0 AND s.mode<>'manual'
        AND r.scheduled_at>(SELECT MAX(done.scheduled_at) FROM runs done WHERE done.task_id=r.task_id AND done.state='verified_complete')
        LIMIT 1`, task.id);
      if (task.capability !== 'manual' || !task.agent_id || (!['assigned','blocked','failed'].includes(task.state) && !newReminder)) {
        return conflict('Assign a manual task before submitting evidence.');
      }
      this.editable(task);
      const filename = stringOf(input.filename, 'File name', 180);
      if (/[\\/\r\n<>:"|?*]/.test(filename) || filename === '.' || filename === '..') bad('Use a plain evidence file name.');
      const encoded = stringOf(input.content_base64, 'Evidence file', 2_800_000);
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return bad('Invalid evidence encoding.');
      const data = Buffer.from(encoded, 'base64');
      if (!data.length || data.length > 2_000_000 || data.toString('base64') !== encoded) return bad('Select a file up to 2 MB.');
      const key = id();
      const runId = id();
      const now = this.now();
      const digest = sha256(data);
      this.workspace.write([...this.taskFolder(task), 'outputs', key], data);
      run(this.db, `INSERT INTO runs (id,task_id,occurrence_key,task_version,assignee_id,executor_id,executor_kind,
        capability,scheduled_at,available_at,state,created_at,started_at,finished_at,attempts) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      runId, taskId, 'manual-evidence:' + runId, task.version, task.agent_id, viewer.id, 'human', 'manual',
      now, now, 'awaiting_review', now, now, now, 1);
      run(this.db, 'INSERT INTO artifacts VALUES (?,?,?,?,?,?,?)', key, taskId, runId, filename, digest, data.length, now);
      run(this.db, 'INSERT INTO evidence VALUES (?,?,?,?,?,?,?,?)', id(), runId, taskId, 'artifact', filename,
        JSON.stringify({ artifact_id: key, filename, size_bytes: data.length }), digest, now);
      run(this.db, "UPDATE tasks SET state='awaiting_review',updated_at=? WHERE id=?", now, taskId);
      this.audit(viewer, 'task.manual_evidence', task.id, task, { state: task.state }, { state: 'awaiting_review', artifact_id: key, run_id: runId }, now);
      this.taskNotice(task, 'awaiting_review', runId + ':awaiting_review', now);
      return this.detail(viewer, taskId);
    });
  }

  artifact(viewer: Viewer, artifactId: string) {
    const file = found(one<Artifact>(this.db, `SELECT a.* FROM artifacts a JOIN tasks t ON t.id=a.task_id
      WHERE a.id=? AND t.company_id=? AND (? IS NULL OR t.department_id=?)`,
    artifactId, viewer.company_id, viewer.department_id, viewer.department_id), 'Artifact');
    const task = this.task(viewer, file.task_id);
    const data = this.workspace.read([...this.taskFolder(task), 'outputs', file.id]);
    if (sha256(data) !== file.checksum) conflict('The evidence file checksum has changed.');
    return { ...file, data };
  }

  /** Record a final review only when evidence exists for the current run and task version. */
  review(viewer: Viewer, runId: string, input: Body) {
    requireRole(viewer, workRoles);
    return tx(this.db, () => {
      const item = found(one<RunRow>(this.db, `SELECT r.* FROM runs r JOIN tasks t ON t.id=r.task_id
        WHERE r.id=? AND t.company_id=? AND (? IS NULL OR t.department_id=?)`,
      runId, viewer.company_id, viewer.department_id, viewer.department_id), 'Run');
      const task = this.task(viewer, item.task_id);
      this.departmentWritable(viewer, task.department_id);
      const decision = enumOf(input.decision, ['approve', 'reject'], 'decision');
      const next = decision === 'approve' ? 'verified_complete' : 'blocked';
      if (item.state === next && item.reviewed_at) return item;
      if (item.state !== 'awaiting_review' || task.state !== 'awaiting_review' || item.task_version !== task.version) {
        return conflict('Only evidence for the current task revision can be reviewed.');
      }
      const note = stringOf(input.note ?? '', 'Review note', 10_000, false);
      const evidence = all<EvidenceRow>(this.db, 'SELECT * FROM evidence WHERE run_id=? AND task_id=?', runId, task.id);
      if (decision === 'approve' && !evidence.length) conflict('Add verifiable evidence before approving.');
      if (decision === 'approve') {
        const draft = one<Draft>(this.db, 'SELECT * FROM reply_drafts WHERE task_id=? AND run_id=?', task.id, runId);
        if (draft && input.expected_draft_version !== draft.version) conflict('The reply draft revision differs from the review. Reload and review the current draft.');
        for (const entry of evidence) {
          if (entry.kind === 'artifact') this.artifact(viewer, JSON.parse(entry.data).artifact_id as string);
        }
      }
      const now = this.now();
      run(this.db, 'UPDATE runs SET state=?,reviewer_id=?,reviewed_at=?,review_note=?,next_action=? WHERE id=?',
        next, viewer.id, now, note, decision === 'approve' ? null : 'Address reviewer feedback and submit new evidence.', runId);
      run(this.db, 'UPDATE tasks SET state=?,updated_at=? WHERE id=?', next, now, task.id);
      run(this.db, 'UPDATE reply_drafts SET state=?,updated_at=? WHERE task_id=? AND run_id=? AND state=?',
        decision === 'approve' ? 'approved' : 'rejected', now, task.id, runId, 'pending_review');
      this.audit(viewer, 'run.reviewed', runId, task, { state: item.state }, { state: next, decision, evidence_count: evidence.length }, now);
      this.audit(viewer, 'task.reviewed', task.id, task, { state: task.state }, { state: next, run_id: runId, agent_id: task.agent_id }, now);
      this.taskNotice(task, next, runId + ':' + next, now);
      return found(one<RunRow>(this.db, 'SELECT * FROM runs WHERE id=?', runId), 'Run');
    });
  }

  editDraft(viewer: Viewer, draftId: string, input: Body): Draft {
    requireRole(viewer, workRoles);
    return tx(this.db, () => {
      const draft = found(one<Draft>(this.db, `SELECT d.* FROM reply_drafts d JOIN tasks t ON t.id=d.task_id
        WHERE d.id=? AND t.company_id=? AND (? IS NULL OR t.department_id=?)`,
      draftId, viewer.company_id, viewer.department_id, viewer.department_id), 'Reply draft');
      const task = this.task(viewer, draft.task_id);
      this.departmentWritable(viewer, task.department_id);
      if (draft.state !== 'pending_review') conflict('Only pending reply drafts can be edited.');
      if (input.expected_version !== draft.version) conflict('The reply draft changed. Reload before editing.');
      const now = this.now();
      run(this.db, 'UPDATE reply_drafts SET body=?,subject=?,updated_at=?,version=version+1 WHERE id=?', stringOf(input.body, 'Draft body', 32_000),
        stringOf(input.subject ?? draft.subject, 'Draft subject', 300), now, draftId);
      this.audit(viewer, 'reply_draft.edited', draftId, task, { state: draft.state }, { state: draft.state }, now);
      return found(one<Draft>(this.db, 'SELECT * FROM reply_drafts WHERE id=?', draftId), 'Reply draft');
    });
  }

  scopedAudit(viewer: Viewer) {
    requireRole(viewer, ['owner', 'admin', 'manager', 'lead', 'auditor']);
    return all(this.db, `SELECT * FROM audit WHERE company_id=? AND (? IS NULL OR department_id=?) ORDER BY at DESC LIMIT 500`,
      viewer.company_id, viewer.department_id, viewer.department_id);
  }

  /** Capture worker transitions without writing prompts, inputs or private payloads to audit. */
  workerTransition(event: { entity: 'task' | 'run'; taskId: string; runId: string; from: string | null; to: string; at: string; workerId?: string }): void {
    const task = one<TaskRow>(this.db, 'SELECT * FROM tasks WHERE id=?', event.taskId);
    if (!task) return;
    this.audit(event.workerId ?? 'execution-worker', event.entity + '.' + event.to,
      event.entity === 'task' ? task.id : event.runId, task, { state: event.from }, { state: event.to, agent_id: task.agent_id }, event.at);
    const occurrence = event.entity === 'task' && one<{ state: string }>(this.db, 'SELECT state FROM runs WHERE id=?', event.runId);
    if (occurrence && occurrence.state === event.to && event.to !== 'verified_complete') {
      this.taskNotice(task, event.to, event.runId + ':' + event.to, event.at);
    }
  }

  /** Read the company's notice and outbox views with task scope applied independently. */
  notices(viewer: Viewer) {
    const notifications = all(this.db, `SELECT n.* FROM notifications n JOIN tasks t ON t.id=n.task_id
      WHERE n.recipient_id=? AND t.company_id=? AND (? IS NULL OR t.department_id=?) ORDER BY n.created_at DESC,n.id`,
    viewer.id, viewer.company_id, viewer.department_id, viewer.department_id);
    const outbox = all(this.db, `SELECT o.*,n.task_id,n.recipient_id,n.event,n.created_at,u.email AS recipient_email,
        'AgentPilot task update' AS subject,n.message || char(10) || 'Open AgentPilot to review the task.' AS body
      FROM outbox o JOIN notifications n ON n.id=o.notification_id JOIN tasks t ON t.id=n.task_id JOIN users u ON u.id=n.recipient_id
      WHERE t.company_id=? AND (? IS NULL OR t.department_id=?) AND (?=1 OR n.recipient_id=?) ORDER BY n.created_at DESC,n.id`,
    viewer.company_id, viewer.department_id, viewer.department_id, Number(['owner','admin'].includes(viewer.role)), viewer.id);
    return { notifications, outbox };
  }

  markNotice(viewer: Viewer, noticeId: string): void {
    tx(this.db, () => {
      const notice = found(one<{ task_id: string; read_at: string | null }>(this.db,
        'SELECT task_id,read_at FROM notifications WHERE id=? AND recipient_id=?', noticeId, viewer.id), 'Notification');
      const task = this.task(viewer, notice.task_id);
      if (notice.read_at) return;
      run(this.db, 'UPDATE notifications SET read_at=? WHERE id=?', this.now(), noticeId);
      this.audit(viewer, 'notification.read', noticeId, task, { read: false }, { read: true });
    });
  }
}
