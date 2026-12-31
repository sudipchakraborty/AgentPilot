import { all, id, one, run, tx, type Db } from '../db.ts';
import { actionAdapters, type ActionAdapter } from './adapters.ts';
import type { WorkModel } from './models.ts';
import type { Workspace } from '../workspace.ts';
import { advanceSchedule, occurrenceWindow, scheduledKey, WorkerValidationError, type Schedule } from './schedule.ts';

export interface WorkerTransition {
  entity: 'task' | 'run';
  taskId: string;
  runId: string;
  from: string | null;
  to: string;
  at: string;
  detail: string | null;
  workerId?: string;
}

export interface WorkerOptions {
  clock?: () => Date;
  workerId?: string;
  adapters?: Readonly<Record<string, ActionAdapter>>;
  onTransition?: (event: WorkerTransition) => void;
  /** Required for ai_work tasks. Without it they block with setup guidance. */
  ai?: { model: WorkModel; files: Pick<Workspace, 'read' | 'write'> };
}

export interface WorkTask {
  id: string;
  company_id: string;
  department_id: string;
  agent_id: string | null;
  inputs: string;
  capability: string;
  budget_seconds: number;
  state: string;
  approved_at: string | null;
  version: number;
  dependencies: string;
}

export interface WorkRun {
  id: string;
  task_id: string;
  occurrence_key: string;
  task_version: number;
  previous_task_state: string | null;
  assignee_id: string | null;
  executor_id: string | null;
  executor_kind: 'agent' | 'human' | null;
  capability: string | null;
  input_snapshot: string | null;
  scheduled_at: string;
  window_end_at: string | null;
  state: string;
  attempts: number;
  available_at: string;
  worker_id: string | null;
  lease_until: string | null;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  next_action: string | null;
  created_at: string;
}

export interface Claim extends WorkRun {
  state: 'running';
  worker_id: string;
  lease_until: string;
}

const processWorkerId = `worker-${process.pid}-${id()}`;
export const maxAttempts = 3;
const scheduleBatchSize = 32;
const queueBatchSize = 32;
const reusableTaskStates = ['assigned', 'blocked', 'failed', 'verified_complete'];

export const nowOf = (options: WorkerOptions = {}) => (options.clock?.() ?? new Date()).toISOString();
export const workerIdOf = (options: WorkerOptions = {}) => options.workerId ?? processWorkerId;
export const adapterOf = (capability: string, options: WorkerOptions): ActionAdapter | undefined => {
  const adapters = options.adapters ?? actionAdapters;
  return Object.hasOwn(adapters, capability) ? adapters[capability] : undefined;
};
const after = (now: string, milliseconds: number) => new Date(Date.parse(now) + milliseconds).toISOString();

function publish(options: WorkerOptions, event: Omit<WorkerTransition, 'workerId'>) {
  options.onTransition?.({ ...event, workerId: workerIdOf(options) });
}

/** @brief Update task workflow and emit a transition in the caller's transaction. */
export function changeTask(db: Db, task: WorkTask, occurrence: WorkRun, state: string, now: string,
  options: WorkerOptions, detail: string | null = null) {
  if (task.state === state || task.state === 'cancelled') return;
  run(db, 'UPDATE tasks SET state=?,updated_at=? WHERE id=?', state, now, task.id);
  publish(options, { entity: 'task', taskId: task.id, runId: occurrence.id, from: task.state, to: state, at: now, detail });
}

function insertRun(db: Db, task: WorkTask, key: string, scheduled: string, end: string | null, now: string, state: string,
  options: WorkerOptions, error: string | null = null, nextAction: string | null = null): WorkRun {
  const runId = id();
  run(db, `INSERT INTO runs(id,task_id,occurrence_key,task_version,previous_task_state,assignee_id,capability,input_snapshot,
    scheduled_at,window_end_at,available_at,state,finished_at,error,next_action,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, runId, task.id, key, task.version, task.state, task.agent_id,
  task.capability, task.inputs, scheduled, end, now, state, state === 'queued' ? null : now, error, nextAction, now);
  publish(options, { entity: 'run', taskId: task.id, runId, from: null, to: state, at: now, detail: error });
  return one<WorkRun>(db, 'SELECT * FROM runs WHERE id=?', runId)!;
}

function activeRun(db: Db, taskId: string): WorkRun | undefined {
  return one<WorkRun>(db, `SELECT * FROM runs WHERE task_id=? AND state IN ('queued','running','retrying')`, taskId);
}

/** @brief Enqueue a human-triggered execution, returning the existing active run on a repeated click. */
export function enqueueManual(db: Db, taskId: string, now: string, options: WorkerOptions = {}): WorkRun {
  return tx(db, () => {
    const task = one<WorkTask>(db, 'SELECT * FROM tasks WHERE id=?', taskId);
    if (!task) throw new WorkerValidationError('Task not found.', 404);
    if (task.capability === 'manual') {
      throw new WorkerValidationError('This is manual work. Submit an output file as evidence for review.', 409);
    }
    const active = activeRun(db, taskId);
    if (active) return active;
    if (!task.agent_id || !reusableTaskStates.includes(task.state)) {
      throw new WorkerValidationError('Assign this task and resolve any pending review before running it.', 409);
    }
    const occurrence = insertRun(db, task, `${taskId}:manual:${id()}`, now, null, now, 'queued', options);
    changeTask(db, task, occurrence, 'queued', now, options);
    return occurrence;
  });
}

/** @brief Finalize an attempt and either close its occurrence or requeue it with backoff. */
export function finishRun(db: Db, occurrence: WorkRun, state: string, now: string, options: WorkerOptions,
  attemptState = state, error: string | null = null, nextAction: string | null = null, availableAt = now) {
  run(db, `UPDATE runs SET state=?,error=?,next_action=?,available_at=?,finished_at=?,lease_until=NULL
    WHERE id=?`, state, error, nextAction, availableAt, state === 'retrying' ? null : now, occurrence.id);
  if (occurrence.state === 'running') {
    run(db, `UPDATE run_attempts SET state=?,finished_at=?,error=? WHERE run_id=? AND attempt=? AND state='running'`,
      attemptState, now, error, occurrence.id, occurrence.attempts);
  }
  publish(options, { entity: 'run', taskId: occurrence.task_id, runId: occurrence.id, from: occurrence.state, to: state, at: now, detail: error });
}

/** @brief Record a failed attempt and retry the same occurrence when it still has time and attempts. */
export function failClaim(db: Db, task: WorkTask, occurrence: WorkRun, now: string, options: WorkerOptions, timedOut: boolean,
  reason = 'The local action failed before saving valid evidence.') {
  const error = timedOut ? 'The execution lease expired or exceeded its time budget.' : reason;
  const availableAt = after(now, 5_000 * 2 ** (occurrence.attempts - 1));
  const retry = occurrence.attempts < maxAttempts && (!occurrence.window_end_at || availableAt < occurrence.window_end_at);
  const next = retry ? `The worker will retry at ${availableAt}.` : 'Review the run history and queue a new occurrence when ready.';
  finishRun(db, occurrence, retry ? 'retrying' : 'failed', now, options, timedOut ? 'timed_out' : 'failed', error, next, availableAt);
  changeTask(db, task, occurrence, retry ? 'queued' : 'failed', now, options, error);
}

/** @brief Cancel queued work and invalidate active claims before they can write action results. */
export function cancelTaskRuns(db: Db, taskId: string, now: string, options: WorkerOptions = {}): void {
  tx(db, () => {
    const active = activeRun(db, taskId);
    if (active) finishRun(db, active, 'cancelled', now, options, 'cancelled', 'Execution cancelled.', 'Assign or queue new work if needed.');
  });
}

function queueDueSchedules(db: Db, now: string, options: WorkerOptions) {
  const due = all<Schedule>(db, `SELECT s.* FROM schedules s JOIN tasks t ON t.id=s.task_id JOIN departments d ON d.id=t.department_id
    WHERE s.paused=0 AND s.next_run_at<=? AND d.archived=0 AND t.state NOT IN ('draft','cancelled')
    ORDER BY s.next_run_at,s.task_id LIMIT ?`, now, scheduleBatchSize);
  for (const schedule of due) {
    const task = one<WorkTask>(db, 'SELECT * FROM tasks WHERE id=?', schedule.task_id)!;
    const scheduled = schedule.next_run_at!;
    const { end, next } = occurrenceWindow(schedule, scheduled, now);
    advanceSchedule(db, task.id, next, now);
    const key = scheduledKey(task.id, scheduled);
    if (one(db, 'SELECT id FROM runs WHERE occurrence_key=?', key)) continue;
    if (end <= now) {
      insertRun(db, task, key, scheduled, end, now, 'missed', options, 'The worker did not start before the window closed.',
        'Check worker health or queue the task manually.');
      continue;
    }
    if (!reusableTaskStates.includes(task.state) || activeRun(db, task.id)) {
      insertRun(db, task, key, scheduled, end, now, 'skipped', options, 'Another occurrence is active or awaiting review.',
        'Complete or review the outstanding run.');
      continue;
    }
    if (task.capability === 'manual') {
      insertRun(db, task, key, scheduled, end, now, 'no_work', options, 'Manual work is due.',
        'Complete the manual work and submit an output file for review.');
      continue;
    }
    const occurrence = insertRun(db, task, key, scheduled, end, now, 'queued', options);
    changeTask(db, task, occurrence, 'queued', now, options);
  }
}

/** @brief Record a worker heartbeat, recover timed-out leases and enqueue due schedule occurrences. */
export function maintainQueue(db: Db, options: WorkerOptions = {}) {
  const now = nowOf(options);
  tx(db, () => {
    run(db, `INSERT INTO worker_heartbeats(worker_id,observed_at) VALUES (?,?)
      ON CONFLICT(worker_id) DO UPDATE SET observed_at=excluded.observed_at`, workerIdOf(options), now);
    const expired = all<WorkRun>(db, `SELECT * FROM runs WHERE state='running' AND lease_until<=?
      ORDER BY lease_until LIMIT ?`, now, queueBatchSize);
    for (const occurrence of expired) {
      const task = one<WorkTask>(db, 'SELECT * FROM tasks WHERE id=?', occurrence.task_id)!;
      failClaim(db, task, occurrence, now, options, true);
    }
    queueDueSchedules(db, now, options);
  });
}

/** @brief Preserve company and department capability grants at the action boundary. */
export function checkWork(db: Db, task: WorkTask, occurrence: WorkRun, options: WorkerOptions): [string, string] | undefined {
  if (task.state === 'cancelled' || task.state === 'draft') return ['This task is no longer assigned.', 'Assign the task before running it.'];
  if (task.version !== occurrence.task_version || task.agent_id !== occurrence.assignee_id) {
    return ['Task version or assignee changed before execution.', 'Queue a new run for the current task version.'];
  }
  if (task.capability === 'ai_work') {
    if (!options.ai) return ['No AI model is connected.', 'Set up Ollama or Claude in .env (see README), restart AgentPilot, then start the task again.'];
  } else if (!adapterOf(task.capability, options)) {
    return task.capability === 'manual'
      ? ['This task requires manual work.', 'Submit an output file as evidence for review.']
      : ['The requested worker capability has no allowed adapter.', 'Choose an available workflow or mark the task as manual.'];
  }
  const agent = one<{ availability: string; capabilities: string }>(db, `SELECT a.availability,a.capabilities
    FROM agents a JOIN departments d ON d.id=a.department_id AND d.company_id=a.company_id
    WHERE a.id=? AND a.company_id=? AND a.department_id=? AND a.enabled=1 AND a.archived=0 AND d.archived=0`,
  task.agent_id, task.company_id, task.department_id);
  if (!agent) return ['The assigned agent is outside this scope or is disabled.', 'Choose an enabled agent in the task department.'];
  if (!JSON.parse(agent.capabilities).includes(task.capability)) {
    return ['The assigned agent lacks this capability grant.', 'Choose an agent authorized for this workflow.'];
  }
  if (agent.availability !== 'available') return ['The assigned agent is busy or offline.', 'Wait for availability or reassign the task.'];
  const dependencies: string[] = JSON.parse(task.dependencies);
  for (const dependency of dependencies) {
    const required = one<{ state: string }>(db, 'SELECT state FROM tasks WHERE id=? AND company_id=? AND department_id=?',
      dependency, task.company_id, task.department_id);
    if (required?.state !== 'verified_complete') {
      return ['A required dependency is still pending.', 'Verify the dependency, then queue this task again.'];
    }
  }
  if (task.capability === 'cash_book' && !task.approved_at) {
    return ['Cash Book approval is required before executing.', 'Ask an authorized reviewer to approve this task version.'];
  }
}

/** @brief Atomically claim a ready occurrence and fence its lease. Slow AI work has its own lane. */
export function claimNextRun(db: Db, options: WorkerOptions = {}, lane: 'local' | 'ai' = 'local'): Claim | undefined {
  const now = nowOf(options);
  return tx(db, () => {
    const ready = all<WorkRun>(db, `SELECT * FROM runs WHERE state IN ('queued','retrying') AND available_at<=?
      AND (capability IS 'ai_work')=? ORDER BY available_at,created_at,id LIMIT ?`, now, Number(lane === 'ai'), queueBatchSize);
    for (const occurrence of ready) {
      const task = one<WorkTask>(db, 'SELECT * FROM tasks WHERE id=?', occurrence.task_id)!;
      if (occurrence.window_end_at && occurrence.window_end_at <= now) {
        const reason = 'The execution window closed before the worker could start.';
        const state = occurrence.attempts > 0 ? 'failed' : 'missed';
        finishRun(db, occurrence, state, now, options, state, reason, 'Check worker health or queue the task manually.');
        changeTask(db, task, occurrence, state === 'missed' ? occurrence.previous_task_state ?? 'assigned' : 'failed', now, options, reason);
        continue;
      }
      const blocked = checkWork(db, task, occurrence, options);
      if (blocked) {
        finishRun(db, occurrence, 'blocked', now, options, 'blocked', ...blocked);
        changeTask(db, task, occurrence, 'blocked', now, options, blocked[0]);
        continue;
      }
      const workerId = workerIdOf(options);
      const budgetEnd = after(now, task.budget_seconds * 1000);
      const lease = occurrence.window_end_at && occurrence.window_end_at < budgetEnd ? occurrence.window_end_at : budgetEnd;
      const attempt = occurrence.attempts + 1;
      run(db, `UPDATE runs SET state='running',attempts=?,executor_id=?,executor_kind='agent',worker_id=?,lease_until=?,
        started_at=COALESCE(started_at,?),error=NULL,next_action=NULL WHERE id=?`, attempt, task.agent_id, workerId, lease, now, occurrence.id);
      run(db, `INSERT INTO run_attempts(id,run_id,attempt,state,worker_id,started_at) VALUES (?,?,?,'running',?,?)`,
        id(), occurrence.id, attempt, workerId, now);
      publish(options, { entity: 'run', taskId: task.id, runId: occurrence.id, from: occurrence.state, to: 'running', at: now, detail: null });
      changeTask(db, task, occurrence, 'running', now, options);
      return one<Claim>(db, 'SELECT * FROM runs WHERE id=?', occurrence.id)!;
    }
  });
}

/** @brief Read online status from the newest durable heartbeat without renewing it. */
export function readWorkerHeartbeat(db: Db, now: string, thresholdSeconds = 15) {
  const latest = one<{ worker_id: string; observed_at: string }>(db,
    'SELECT worker_id,observed_at FROM worker_heartbeats ORDER BY observed_at DESC LIMIT 1');
  if (!latest) return;
  return { ...latest, online: Date.parse(now) - Date.parse(latest.observed_at) <= thresholdSeconds * 1000 };
}
