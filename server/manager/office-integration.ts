import { one } from '../db.ts';
import { conflict, requireRole, workRoles, type Body, type Viewer } from '../model.ts';
import type { Office } from '../office.ts';
import { queueNow } from '../work-control.ts';
import type { ManagerAction, ManagerScope } from './types.ts';

/** Expose only the records required to resolve Manager commands for the authenticated viewer. */
export function managerScope(office: Office, viewer: Viewer): ManagerScope {
  const { timezone } = office.company(viewer);
  return {
    userId: viewer.id, companyId: viewer.company_id, departmentId: viewer.department_id, role: viewer.role, timezone,
    departments: office.departments(viewer).map(({ id, name, archived }) => ({ id, name, archived })),
    agents: office.agents(viewer).map(({ id, name, department_id, archived, enabled, capabilities }) => (
      { id, name, department_id, archived, enabled, capabilities })),
    tasks: office.tasks(viewer).map(({ id, title, state, department_id, agent_id, version }) => (
      { id, title, state, department_id, agent_id, version })),
  };
}

type SaveSchedule = (viewer: Viewer, taskId: string, input: Body) => unknown;

function handover(office: Office, viewer: Viewer, action: Extract<ManagerAction, { type: 'reassign_task' }>) {
  const task = office.task(viewer, action.task_id);
  const evidence = one<{ count: number }>(office.db, 'SELECT COUNT(*) AS count FROM evidence WHERE task_id=?', task.id)?.count ?? 0;
  const previous = one<{ error: string | null; next_action: string | null; review_note: string | null }>(office.db,
    `SELECT error,next_action,review_note FROM runs WHERE task_id=? AND state IN ('blocked','failed')
      ORDER BY scheduled_at DESC,id LIMIT 1`, task.id);
  const recordedBlockers = [previous?.review_note, previous?.error].filter(Boolean).join('\n');
  const blockers = recordedBlockers || (task.state === 'blocked' ? 'The task was blocked. Review the run history and current criteria.' : '');
  return office.reassign(viewer, task.id, {
    agent_id: action.agent_id,
    expected_version: action.expected_version,
    completed: evidence ? `${evidence} existing evidence ${evidence === 1 ? 'record is' : 'records are'} attached to this handover.` : 'No evidence was recorded before this handover.',
    remaining: previous?.next_action || 'Review any prior work against the task acceptance criteria and complete outstanding steps.',
    blockers: blockers.slice(0, 30_000),
  });
}

/** Execute the typed action through the same authorized Office operations used by forms and routes. */
export function executeManagerAction(office: Office, viewer: Viewer, action: ManagerAction, saveSchedule: SaveSchedule): unknown {
  switch (action.type) {
    case 'create_company': return office.createCompany(viewer, { name: action.name });
    case 'create_department': return office.saveDepartment(viewer, { name: action.name });
    case 'create_agent': return office.saveAgent(viewer, { name: action.name, department_id: action.department_id });
    case 'assign_task': {
      const task = office.saveTask(viewer, {
      title: action.title, department_id: action.department_id, agent_id: action.agent_id,
      objective: action.objective ?? action.title, acceptance: action.acceptance, prompt: action.prompt, due_at: action.due_at,
      capability: action.capability, inputs: action.inputs,
      });
      if (action.capability === 'ai_work') queueNow(office, viewer, task.id, task.version);
      return task;
    }
    case 'assign_existing_task': return office.saveTask(viewer, { agent_id: action.agent_id, expected_version: action.expected_version }, action.task_id);
    case 'edit_task': return office.saveTask(viewer, { prompt: action.prompt, expected_version: action.expected_version }, action.task_id);
    case 'reassign_task': return handover(office, viewer, action);
    case 'set_schedule': {
      requireRole(viewer, workRoles);
      const task = office.task(viewer, action.task_id);
      if (task.version !== action.expected_version) conflict('Version conflict. Review the current task and build a new proposal.');
      return saveSchedule(viewer, task.id, action.schedule);
    }
  }
}
