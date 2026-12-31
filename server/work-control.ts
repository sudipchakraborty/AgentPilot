import { one, run, tx } from './db.ts';
import { conflict, requireRole, workRoles } from './model.ts';
import type { Body, Task, Viewer } from './model.ts';
import type { Office } from './office.ts';
import { cancelTaskRuns, enqueueManual, setSchedule } from './worker/index.ts';
import type { WorkerOptions, WorkModel } from './worker/index.ts';

/** Pass only the transition writer and clock into the reusable execution worker. */
export function workerOptions(office: Office, workerId?: string, model?: WorkModel): WorkerOptions {
  return { workerId, ai: model && { model, files: office.workspace }, clock: office.clock, onTransition: event => office.workerTransition(event) };
}

function activeDepartment(office: Office, viewer: Viewer, taskId: string): Task {
  requireRole(viewer, workRoles);
  const task = office.task(viewer, taskId);
  if (office.department(viewer, task.department_id).archived) conflict('Restore the department before changing work.');
  return task;
}

/** Save a task schedule and audit the mode and pause state. */
export function saveSchedule(office: Office, viewer: Viewer, taskId: string, input: Body) {
  return tx(office.db, () => {
    const task = activeDepartment(office, viewer, taskId);
    if (task.state === 'cancelled') conflict('A cancelled task cannot be scheduled.');
    const before = one<{ mode: string; paused: number; timezone: string }>(office.db, 'SELECT mode,paused,timezone FROM schedules WHERE task_id=?', taskId);
    const schedule = setSchedule(office.db, taskId, { ...input, timezone: input.timezone ?? before?.timezone ?? office.company(viewer).timezone }, office.now());
    if (schedule.paused) {
      const active = one<{ previous_task_state: string | null }>(office.db,
        "SELECT previous_task_state FROM runs WHERE task_id=? AND state IN ('queued','running','retrying')", taskId);
      cancelTaskRuns(office.db, taskId, office.now(), workerOptions(office));
      if (active && ['queued','running'].includes(task.state)) {
        const state = active.previous_task_state ?? 'assigned';
        run(office.db, 'UPDATE tasks SET state=?,updated_at=? WHERE id=?', state, office.now(), taskId);
        office.audit(viewer, 'task.paused', taskId, task, { state: task.state }, { state, agent_id: task.agent_id });
      }
    }
    office.audit(viewer, 'schedule.updated', taskId, task, before ?? {}, { mode: schedule.mode, paused: schedule.paused, next_run_at: schedule.next_run_at });
    return { ...schedule, weekdays: JSON.parse(schedule.weekdays) as number[] };
  });
}

/** Queue a scoped task without bypassing worker-side approval and capability checks. */
export function queueNow(office: Office, viewer: Viewer, taskId: string, expectedVersion: unknown) {
  return tx(office.db, () => {
    const task = activeDepartment(office, viewer, taskId);
    if (expectedVersion !== task.version) conflict('Version conflict. Reload before queuing this task.');
    const occurrence = enqueueManual(office.db, task.id, office.now(), workerOptions(office));
    office.audit(viewer, 'run.requested', occurrence.id, task, {}, { task_id: task.id, state: occurrence.state });
    return occurrence;
  });
}

/** Cancel the task and any owned claim while retaining evidence and history. */
export function cancelWork(office: Office, viewer: Viewer, taskId: string) {
  return tx(office.db, () => {
    const task = activeDepartment(office, viewer, taskId);
    if (task.state === 'cancelled') return task;
    if (task.state === 'verified_complete') conflict('A verified task is part of the completed record.');
    const now = office.now();
    cancelTaskRuns(office.db, taskId, now, workerOptions(office));
    run(office.db, "UPDATE schedules SET paused=1,updated_at=? WHERE task_id=?", now, taskId);
    run(office.db, "UPDATE runs SET state='cancelled',next_action='The task was cancelled before review.' WHERE task_id=? AND state='awaiting_review'", taskId);
    run(office.db, "UPDATE reply_drafts SET state='rejected',updated_at=? WHERE task_id=? AND state='pending_review'", now, taskId);
    run(office.db, "UPDATE tasks SET state='cancelled',updated_at=? WHERE id=?", now, taskId);
    office.audit(viewer, 'task.cancelled', taskId, task, { state: task.state }, { state: 'cancelled', agent_id: task.agent_id }, now);
    office.taskNotice(task, 'cancelled', taskId + ':cancelled', now);
    return office.task(viewer, taskId);
  });
}
