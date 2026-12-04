import { all } from './db.ts';
import { bad } from './model.ts';
import type { Task, Viewer } from './model.ts';
import type { Office } from './office.ts';

export const metricDefinitions = {
  assigned: 'Distinct tasks assigned to this agent during the selected period, including cancelled tasks.',
  executed: 'Distinct tasks with a started run attributed to this agent in the period. Retry attempts do not add tasks.',
  agent_executed: 'Distinct tasks actually executed by this agent in the period.',
  human_executed: 'Distinct tasks assigned to this agent with manual evidence submitted by a human during the period.',
  eligible_completion: 'Distinct assignments in the period, excluding currently cancelled tasks.',
  completion_verified: 'Eligible assignments with a verified run credited to the assignee by the end of the selected period.',
  verified_completion_rate: 'Completion-verified assignments divided by eligible assignments.',
  verified: 'Distinct tasks with a review approved during the period, credited to the historical assignee.',
  on_time_rate: 'Verified tasks finished by their deadline divided by verified tasks with a deadline.',
  average_finish_seconds: 'Average seconds from assignment to end of execution for verified tasks with both timestamps.',
  failures: 'Terminal failed run occurrences ending during the period.',
  retries: 'Attempts beyond the first that started during the period.',
  blocked_seconds: 'Seconds spent blocked during the selected period, attributed to the then-current assignee.',
  cancelled: 'Distinct assignments from the period with a cancelled workflow state.',
};

type Snapshot = Omit<Task, 'prompt'>;
type History = { task_id: string; version: number; snapshot: string };
type Transition = { entity_id: string; at: string; before_json: string; after_json: string; action: string };

function localDay(instant: number, zone: string): string {
  const pieces = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(instant));
  const value = (part: string) => pieces.find(piece => piece.type === part)?.value;
  return [value('year'), value('month'), value('day')].join('-');
}

function dayBoundary(value: string, zone: string, inclusive: boolean): number {
  const utc = Date.parse(value + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== value) {
    return bad('Metrics dates must be valid calendar dates (YYYY-MM-DD).');
  }
  let low = utc - 86_400_000;
  let high = utc + 2 * 86_400_000;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const day = localDay(middle, zone);
    if (day < value || (inclusive && day === value)) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Compute metrics from immutable assignments, run attempts and reviewed evidence. */
export function metrics(office: Office, viewer: Viewer, filters: { from?: string; to?: string; department_id?: string; agent_id?: string } = {}) {
  if (filters.department_id) office.department(viewer, filters.department_id);
  if (filters.agent_id) office.agent(viewer, filters.agent_id);
  const zone = office.company(viewer).timezone;
  const from = filters.from ? dayBoundary(filters.from, zone, false) : -Infinity;
  const to = filters.to ? dayBoundary(filters.to, zone, true) : Infinity;
  if (from >= to) bad('The metrics start date must be on or before the end date.');
  const inRange = (value: string | null) => value !== null && Date.parse(value) >= from && Date.parse(value) < to;
  const tasks = office.tasks(viewer);
  const taskById = new Map(tasks.map(task => [task.id, task]));
  const history = all<History>(office.db, `SELECT v.task_id,v.version,v.snapshot FROM task_versions v JOIN tasks t ON t.id=v.task_id
    WHERE t.company_id=? AND (? IS NULL OR t.department_id=?) ORDER BY v.version`, viewer.company_id, viewer.department_id, viewer.department_id);
  const versions = new Map(history.map(item => [item.task_id + ':' + item.version, JSON.parse(item.snapshot) as Snapshot]));
  const assignments = [...versions.values()];
  const runs = office.scopedWork(viewer).runs;
  const attempts = all<{ run_id: string; started_at: string }>(office.db, `SELECT a.run_id,a.started_at FROM run_attempts a
    JOIN runs r ON r.id=a.run_id JOIN tasks t ON t.id=r.task_id WHERE t.company_id=? AND (? IS NULL OR t.department_id=?) AND a.attempt>1`,
  viewer.company_id, viewer.department_id, viewer.department_id);
  const audit = all<Transition>(office.db, `SELECT entity_id,at,before_json,after_json,action FROM audit
    WHERE company_id=? AND (? IS NULL OR department_id=?) ORDER BY at,rowid`, viewer.company_id, viewer.department_id, viewer.department_id);
  const blocked = new Map<string, { start: number; agent: string | null }>();
  const blockedTime = new Map<string, number>();
  const addBlocked = (agent: string | null, start: number, end: number) => {
    if (!agent) return;
    const time = Math.max(0, Math.min(to, end) - Math.max(from, start)) / 1000;
    blockedTime.set(agent, (blockedTime.get(agent) ?? 0) + time);
  };
  for (const entry of audit) {
    if (!taskById.has(entry.entity_id)) continue;
    const after = JSON.parse(entry.after_json) as { state?: string; agent_id?: string };
    if (!after.state) continue;
    const before = JSON.parse(entry.before_json) as { state?: string; agent_id?: string };
    const at = Date.parse(entry.at);
    const previous = blocked.get(entry.entity_id);
    if (after.state === 'blocked' && !previous) {
      const historical = assignments.filter(item => item.id === entry.entity_id && item.assigned_at && item.assigned_at <= entry.at).at(-1);
      blocked.set(entry.entity_id, { start: at, agent: after.agent_id ?? before.agent_id ?? historical?.agent_id ?? null });
    } else if (after.state !== 'blocked' && previous) {
      addBlocked(previous.agent, previous.start, at);
      blocked.delete(entry.entity_id);
    }
  }
  for (const entry of blocked.values()) addBlocked(entry.agent, entry.start, office.clock().getTime());
  const rows = office.agents(viewer)
    .filter(agent => (!filters.department_id || filters.department_id === agent.department_id) && (!filters.agent_id || filters.agent_id === agent.id))
    .map(agent => {
      const assigned = new Set(assignments.filter(item => item.agent_id === agent.id && inRange(item.assigned_at)).map(item => item.id));
      const eligible = new Set([...assigned].filter(taskId => taskById.get(taskId)?.state !== 'cancelled'));
      const credited = runs.filter(item => item.assignee_id === agent.id);
      const verified = credited.filter(item => item.state === 'verified_complete' && inRange(item.reviewed_at));
      const distinctVerified = new Map<string, typeof verified[number]>();
      for (const item of verified) {
        const previous = distinctVerified.get(item.task_id);
        if (!previous || item.reviewed_at! > previous.reviewed_at!) distinctVerified.set(item.task_id, item);
      }
      const completed = new Set(credited.filter(item => item.state === 'verified_complete' && item.reviewed_at &&
        Date.parse(item.reviewed_at) < to && eligible.has(item.task_id))
        .filter(item => inRange(versions.get(item.task_id + ':' + item.task_version)?.assigned_at ?? null)).map(item => item.task_id));
      const verifiedVersions = [...distinctVerified.values()].map(item => ({
        item, version: versions.get(item.task_id + ':' + item.task_version),
      }));
      const dueVerified = verifiedVersions.filter(({ item, version }) => item.finished_at && version?.due_at);
      const onTime = dueVerified.filter(({ item, version }) => item.finished_at! <= version!.due_at!).length;
      const finishes = verifiedVersions.filter(({ item, version }) => item.finished_at && version?.assigned_at)
        .map(({ item, version }) => Math.max(0, (Date.parse(item.finished_at!) - Date.parse(version!.assigned_at!)) / 1000));
      const execution = runs.filter(item => (item.executor_id === agent.id || (item.executor_kind === 'human' && item.assignee_id === agent.id))
        && inRange(item.started_at));
      const retryRuns = new Set(attempts.filter(item => inRange(item.started_at)).map(item => item.run_id));
      const relevant = credited.filter(item => inRange(item.scheduled_at) || inRange(item.started_at) || inRange(item.finished_at) ||
        inRange(item.reviewed_at) || retryRuns.has(item.id));
      const runIds = new Set([...relevant, ...execution].map(item => item.id));
      return {
        agent_id: agent.id, agent_name: agent.name, department_id: agent.department_id, assigned: assigned.size,
        executed: new Set(execution.map(item => item.task_id)).size,
        agent_executed: new Set(execution.filter(item => item.executor_kind === 'agent').map(item => item.task_id)).size,
        human_executed: new Set(execution.filter(item => item.executor_kind === 'human').map(item => item.task_id)).size,
        verified: distinctVerified.size, completion_verified: completed.size, eligible_completion: eligible.size,
        verified_completion_rate: eligible.size ? completed.size / eligible.size : null,
        on_time: onTime, due_verified: dueVerified.length, on_time_rate: dueVerified.length ? onTime / dueVerified.length : null,
        average_finish_seconds: finishes.length ? finishes.reduce((sum, duration) => sum + duration, 0) / finishes.length : null,
        failures: credited.filter(item => item.state === 'failed' && inRange(item.finished_at)).length,
        retries: attempts.filter(item => runIds.has(item.run_id) && inRange(item.started_at)).length,
        blocked_seconds: blockedTime.get(agent.id) ?? 0, cancelled: assigned.size - eligible.size,
        run_ids: [...runIds], task_ids: [...new Set([...assigned, ...relevant.map(item => item.task_id)])],
      };
    });
  return { definitions: metricDefinitions, rows };
}
